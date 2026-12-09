from __future__ import annotations

import json
import mimetypes
import os
import queue
import threading
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from harness.events import EventBus, format_sse
from harness.ollama_client import OllamaClient


ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


class HeliosShellRuntime:
    """Clean, zero-mock runtime shell ready to connect to local Ollama & future Harness core."""

    def __init__(self) -> None:
        self.bus = EventBus()
        self.ollama = OllamaClient()
        self._run_lock = threading.Lock()
        self._cancel_event: Optional[threading.Event] = None
        self._chat_history: List[Dict[str, str]] = []

    def stop_active_run(self) -> None:
        with self._run_lock:
            if self._cancel_event:
                self._cancel_event.set()

    def start_chat(self, body: Dict[str, Any]) -> str:
        self.stop_active_run()
        run_id = f"run-{uuid.uuid4().hex[:8]}"
        cancel_ev = threading.Event()
        with self._run_lock:
            self._cancel_event = cancel_ev

        prompt = (body.get("prompt") or "").strip()
        model = body.get("model") or "qwen3.8:27b"
        num_ctx = int(body.get("num_ctx") or 32768)
        think_mode = body.get("think_mode") or "auto"

        def worker() -> None:
            res = self.ollama.stream_chat_to_bus(
                bus=self.bus,
                run_id=run_id,
                model=model,
                prompt=prompt,
                history=self._chat_history[-10:],
                num_ctx=num_ctx,
                think_mode=think_mode,
                cancel_event=cancel_ev,
            )
            if res.get("assistant_text"):
                self._chat_history.append({"role": "user", "content": prompt})
                self._chat_history.append({"role": "assistant", "content": res["assistant_text"]})

        t = threading.Thread(target=worker, daemon=True)
        t.start()
        return run_id


def make_handler(runtime: HeliosShellRuntime):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            if os.environ.get("HARN_VERBOSE"):
                super().log_message(format, *args)

        def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
            raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _read_json(self) -> Dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            return json.loads(self.rfile.read(length).decode("utf-8"))

        def do_GET(self) -> None:
            path = urlparse(self.path).path

            if path == "/api/events":
                self._handle_sse()
                return
            if path == "/api/ollama/status":
                self._send_json(runtime.ollama.check_status())
                return

            rel = "index.html" if path in ("/", "") else path.lstrip("/")
            target = (WEB_DIR / rel).resolve()
            if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND, "File not found")
                return
            content = target.read_bytes()
            if target.suffix in (".js", ".mjs"):
                ctype = "text/javascript"
            else:
                ctype, _ = mimetypes.guess_type(str(target))
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", f"{ctype or 'application/octet-stream'}; charset=utf-8")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(content)

        def do_POST(self) -> None:
            path = urlparse(self.path).path
            try:
                body = self._read_json()
            except Exception as exc:
                self._send_json({"error": f"Invalid JSON: {exc}"}, HTTPStatus.BAD_REQUEST)
                return

            if path == "/api/run":
                prompt = (body.get("prompt") or "").strip()
                if not prompt:
                    self._send_json({"error": "Empty prompt"}, HTTPStatus.BAD_REQUEST)
                    return
                run_id = runtime.start_chat(body)
                self._send_json({"ok": True, "run_id": run_id})
                return
            if path == "/api/stop":
                runtime.stop_active_run()
                self._send_json({"ok": True})
                return
            if path == "/api/clear":
                runtime.stop_active_run()
                runtime.bus.clear_history()
                runtime._chat_history.clear()
                self._send_json({"ok": True})
                return

            self.send_error(HTTPStatus.NOT_FOUND, "Unknown endpoint")

        def _handle_sse(self) -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()

            sub = runtime.bus.subscribe(replay=True)
            try:
                self.wfile.write(b": connected\n\n")
                self.wfile.flush()
                while True:
                    try:
                        ev = sub.get(timeout=15.0)
                        self.wfile.write(format_sse(ev))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                runtime.bus.unsubscribe(sub)

    return Handler


def run_server(host: str = "127.0.0.1", port: int = 8787) -> None:
    runtime = HeliosShellRuntime()
    server = ReusableThreadingHTTPServer((host, port), make_handler(runtime))
    print(f"\033[1;33mH.E.L.I.O.S.\033[0m running at \033[4mhttp://{host}:{port}\033[0m")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down H.E.L.I.O.S.…")
        runtime.stop_active_run()
        server.server_close()
