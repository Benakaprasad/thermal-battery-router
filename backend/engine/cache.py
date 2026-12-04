"""Thread-safe bounded LRU + TTL cache for routed Thermal-Battery responses."""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from typing import Any


class RouteLRUCache:
    """Bounded in-memory LRU cache with TTL and hit/miss telemetry."""

    def __init__(self, max_size: int = 512, ttl_seconds: int = 900) -> None:
        self._max_size = max_size
        self._ttl = ttl_seconds
        self._lock = threading.Lock()
        self._store: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
        self.hits = 0
        self.misses = 0

    @staticmethod
    def make_key(
        orig_lat: float,
        orig_lon: float,
        dest_lat: float,
        dest_lon: float,
        profile_id: str,
        medications: list[str] | None,
        hour_of_day: float,
        heatwave_mode: bool,
    ) -> str:
        meds_key = ",".join(sorted(medications or []))
        return (
            f"{round(orig_lat, 5)}:{round(orig_lon, 5)}->"
            f"{round(dest_lat, 5)}:{round(dest_lon, 5)}|"
            f"{profile_id}|{meds_key}|{round(hour_of_day, 2)}|{int(heatwave_mode)}"
        )

    def get(self, key: str) -> dict[str, Any] | None:
        now = time.time()
        with self._lock:
            item = self._store.get(key)
            if item is None:
                self.misses += 1
                return None
            ts, payload = item
            if now - ts > self._ttl:
                del self._store[key]
                self.misses += 1
                return None
            self._store.move_to_end(key)
            self.hits += 1
            return payload

    def set(self, key: str, value: dict[str, Any]) -> None:
        with self._lock:
            self._store[key] = (time.time(), value)
            self._store.move_to_end(key)
            while len(self._store) > self._max_size:
                self._store.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._store.clear()

    def stats(self) -> dict[str, Any]:
        with self._lock:
            return {
                "entries": len(self._store),
                "max_size": self._max_size,
                "hits": self.hits,
                "misses": self.misses,
            }
