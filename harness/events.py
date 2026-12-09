from __future__ import annotations

import itertools
import json
import queue
import threading
import time
from typing import Any, Dict, List, Optional


class EventBus:
    """Thread-safe pub/sub bus for typed Agent Harness events."""

    def __init__(self, max_history: int = 400) -> None:
        self._lock = threading.Lock()
        self._subscribers: List[queue.Queue] = []
        self._history: List[Dict[str, Any]] = []
        self._max_history = max_history
        self._seq = itertools.count(1)

    def emit(self, event_type: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        event = {
            "id": next(self._seq),
            "type": event_type,
            "ts": round(time.time(), 3),
            "payload": payload,
        }
        with self._lock:
            self._history.append(event)
            if len(self._history) > self._max_history:
                self._history = self._history[-self._max_history :]
            dead: List[queue.Queue] = []
            for sub in self._subscribers:
                try:
                    sub.put_nowait(event)
                except queue.Full:
                    dead.append(sub)
            for d in dead:
                self._subscribers.remove(d)
        return event

    def clear_history(self) -> None:
        with self._lock:
            self._history.clear()

    def get_history(self) -> List[Dict[str, Any]]:
        with self._lock:
            return list(self._history)

    def subscribe(self, replay: bool = False) -> queue.Queue:
        q: queue.Queue = queue.Queue(maxsize=500)
        with self._lock:
            if replay:
                for ev in self._history:
                    try:
                        q.put_nowait(ev)
                    except queue.Full:
                        break
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q: queue.Queue) -> None:
        with self._lock:
            if q in self._subscribers:
                self._subscribers.remove(q)


def format_sse(event: Dict[str, Any]) -> bytes:
    data = json.dumps(event, ensure_ascii=False)
    return f"id: {event['id']}\nevent: {event['type']}\ndata: {data}\n\n".encode("utf-8")
