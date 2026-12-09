from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

from harness.events import EventBus


DEFAULT_OLLAMA_HOST = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")


class OllamaClient:
    """Zero-dependency streaming Ollama client with telemetry & thinking extraction."""

    def __init__(self, host: str = DEFAULT_OLLAMA_HOST) -> None:
        self.host = host.rstrip("/")
        # Bypass system HTTP proxies so localhost Ollama is always reached directly
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def check_status(self, timeout: float = 2.0) -> Dict[str, Any]:
        url = f"{self.host}/api/tags"
        try:
            req = urllib.request.Request(url, method="GET")
            with self._opener.open(req, timeout=timeout) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            raw_models = data.get("models", [])
            models = [
                {
                    "name": m.get("name", ""),
                    "size_gb": round(m.get("size", 0) / (1024 ** 3), 1),
                    "parameter_size": (m.get("details") or {}).get("parameter_size", ""),
                    "quantization": (m.get("details") or {}).get("quantization_level", ""),
                }
                for m in raw_models
            ]
            preferred = self._pick_preferred(models)
            return {
                "online": True,
                "host": self.host,
                "models": models,
                "preferred_model": preferred,
                "error": None,
            }
        except Exception as exc:
            return {
                "online": False,
                "host": self.host,
                "models": [],
                "preferred_model": "qwen3.8:27b",
                "error": str(exc),
            }

    @staticmethod
    def _pick_preferred(models: List[Dict[str, Any]]) -> str:
        if not models:
            return "qwen3.8:27b"
        for m in models:
            n = m["name"].lower()
            if "qwen" in n and "27b" in n:
                return m["name"]
        for m in models:
            if "qwen" in m["name"].lower():
                return m["name"]
        return models[0]["name"]

    def stream_chat_to_bus(
        self,
        bus: EventBus,
        run_id: str,
        model: str,
        prompt: str,
        history: List[Dict[str, str]],
        num_ctx: int = 32768,
        think_mode: str = "auto",
        cancel_event: Optional[threading.Event] = None,
    ) -> Dict[str, Any]:
        """Stream a real Ollama /api/chat response onto the Harness EventBus."""
        system_prompt = (
            "You are H.E.L.I.O.S. (Hyper-Engineered Local Intelligence & Orchestration System), "
            "a composed, concise, highly capable personal local AI running directly on the user's machine."
        )
        messages = [{"role": "system", "content": system_prompt}]
        messages.extend(history)
        messages.append({"role": "user", "content": prompt})

        step_id = f"{run_id}-step-1"
        t0 = time.time()

        bus.emit(
            "run_started",
            {
                "run_id": run_id,
                "mode": "live_ollama",
                "model": model,
                "num_ctx": num_ctx,
                "prompt": prompt,
                "think_mode": think_mode,
                "workspace": os.getcwd(),
            },
        )
        bus.emit(
            "step_started",
            {
                "run_id": run_id,
                "step_id": step_id,
                "step_num": 1,
                "title": "Live Ollama Inference",
            },
        )
        bus.emit(
            "llm_phase_changed",
            {
                "run_id": run_id,
                "step_id": step_id,
                "phase": "prefilling",
                "detail": f"Prefilling prompt on {model} (num_ctx={num_ctx})…",
            },
        )

        body: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "stream": True,
            "keep_alive": "15m",
            "options": {
                "num_ctx": num_ctx,
                "temperature": 0.2,
            },
        }
        if think_mode == "on":
            body["think"] = True
        elif think_mode == "off":
            body["think"] = False

        req = urllib.request.Request(
            f"{self.host}/api/chat",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        in_think_tag = False
        think_buf = ""
        text_buf = ""
        first_token_at: Optional[float] = None
        phase = "prefilling"
        eval_count = 0
        prompt_eval_count = 0
        eval_duration_ns = 0
        prompt_eval_duration_ns = 0

        try:
            with self._opener.open(req, timeout=180) as resp:
                for raw_line in resp:
                    if cancel_event and cancel_event.is_set():
                        break
                    line = raw_line.decode("utf-8").strip()
                    if not line:
                        continue
                    chunk = json.loads(line)
                    msg = chunk.get("message") or {}
                    native_think = msg.get("thinking") or ""
                    content = msg.get("content") or ""

                    if native_think:
                        if first_token_at is None:
                            first_token_at = time.time()
                        if phase != "thinking":
                            phase = "thinking"
                            bus.emit(
                                "llm_phase_changed",
                                {
                                    "run_id": run_id,
                                    "step_id": step_id,
                                    "phase": "thinking",
                                    "detail": "Reasoning…",
                                },
                            )
                        think_buf += native_think
                        bus.emit(
                            "thinking_delta",
                            {"run_id": run_id, "step_id": step_id, "delta": native_think},
                        )

                    if content:
                        if first_token_at is None:
                            first_token_at = time.time()
                        # Handle inline <think>...</think> tags for models emitting inline thinking
                        rem = content
                        while rem:
                            if not in_think_tag and "<think>" in rem:
                                before, after = rem.split("<think>", 1)
                                if before:
                                    if phase != "responding":
                                        phase = "responding"
                                        bus.emit(
                                            "llm_phase_changed",
                                            {
                                                "run_id": run_id,
                                                "step_id": step_id,
                                                "phase": "responding",
                                                "detail": "Generating response…",
                                            },
                                        )
                                    text_buf += before
                                    bus.emit(
                                        "text_delta",
                                        {"run_id": run_id, "step_id": step_id, "delta": before},
                                    )
                                in_think_tag = True
                                phase = "thinking"
                                bus.emit(
                                    "llm_phase_changed",
                                    {
                                        "run_id": run_id,
                                        "step_id": step_id,
                                        "phase": "thinking",
                                        "detail": "Reasoning…",
                                    },
                                )
                                rem = after
                            elif in_think_tag and "</think>" in rem:
                                t_part, after = rem.split("</think>", 1)
                                if t_part:
                                    think_buf += t_part
                                    bus.emit(
                                        "thinking_delta",
                                        {"run_id": run_id, "step_id": step_id, "delta": t_part},
                                    )
                                in_think_tag = False
                                rem = after
                            elif in_think_tag:
                                think_buf += rem
                                bus.emit(
                                    "thinking_delta",
                                    {"run_id": run_id, "step_id": step_id, "delta": rem},
                                )
                                rem = ""
                            else:
                                if phase != "responding":
                                    phase = "responding"
                                    bus.emit(
                                        "llm_phase_changed",
                                        {
                                            "run_id": run_id,
                                            "step_id": step_id,
                                            "phase": "responding",
                                            "detail": "Generating response…",
                                        },
                                    )
                                text_buf += rem
                                bus.emit(
                                    "text_delta",
                                    {"run_id": run_id, "step_id": step_id, "delta": rem},
                                )
                                rem = ""

                    if chunk.get("done"):
                        eval_count = int(chunk.get("eval_count") or 0)
                        prompt_eval_count = int(chunk.get("prompt_eval_count") or 0)
                        eval_duration_ns = int(chunk.get("eval_duration") or 0)
                        prompt_eval_duration_ns = int(chunk.get("prompt_eval_duration") or 0)
                        break

            elapsed = round(time.time() - t0, 2)
            decode_tps = (
                round(eval_count / (eval_duration_ns / 1e9), 1)
                if eval_duration_ns > 0
                else 0.0
            )
            prefill_s = round(prompt_eval_duration_ns / 1e9, 2) if prompt_eval_duration_ns > 0 else round((first_token_at or time.time()) - t0, 2)
            kv_hit = prefill_s < 1.2 and prompt_eval_count > 0

            bus.emit(
                "context_metrics_updated",
                {
                    "run_id": run_id,
                    "num_ctx": num_ctx,
                    "sys_tools": min(prompt_eval_count, 180),
                    "history": max(0, prompt_eval_count - 180),
                    "tool_out": 0,
                    "total_used": prompt_eval_count + eval_count,
                    "prefill_s": prefill_s,
                    "decode_tps": decode_tps,
                    "kv_cache": "HIT" if kv_hit else "MISS",
                    "think_ratio": round(
                        len(think_buf) / max(1, len(think_buf) + len(text_buf)), 2
                    ),
                },
            )
            bus.emit(
                "trace_recorded",
                {
                    "run_id": run_id,
                    "step_id": step_id,
                    "step_num": 1,
                    "label": "Live Ollama /api/chat",
                    "prefill_ms": int(prefill_s * 1000),
                    "decode_ms": int(eval_duration_ns / 1e6) if eval_duration_ns else int(elapsed * 1000),
                    "tool_ms": 0,
                    "kv_cache": "HIT" if kv_hit else "MISS",
                    "prompt_tokens": prompt_eval_count,
                    "completion_tokens": eval_count,
                    "raw_request": body,
                },
            )
            bus.emit(
                "run_finished",
                {
                    "run_id": run_id,
                    "status": "cancelled" if (cancel_event and cancel_event.is_set()) else "completed",
                    "elapsed_s": elapsed,
                    "steps": 1,
                    "summary": text_buf.strip(),
                },
            )
            return {"assistant_text": text_buf, "thinking": think_buf}

        except Exception as exc:
            bus.emit(
                "guard_triggered",
                {
                    "run_id": run_id,
                    "kind": "ollama_error",
                    "title": "Ollama 连接失败",
                    "detail": (
                        f"无法请求 {self.host}/api/chat（{exc}）。"
                        "请确认已运行 `ollama serve` 且模型名称正确，或切换到右上角 Harness Demo 体验完整交互。"
                    ),
                },
            )
            bus.emit(
                "run_finished",
                {
                    "run_id": run_id,
                    "status": "error",
                    "elapsed_s": round(time.time() - t0, 2),
                    "steps": 1,
                    "summary": str(exc),
                },
            )
            return {"assistant_text": "", "error": str(exc)}
