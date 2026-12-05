"""SQLite persistence for Family Safety Alerts, webhook config, custom corridors & pitstops."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DB_PATH = DATA_DIR / "telemetry.db"
_LOCK = threading.Lock()

# Process-local fallback if disk SQLite is temporarily read-only or out of space
_MEM_ALERTS: list[dict[str, Any]] = []
_MEM_CONFIG: dict[str, str] = {
    "family_name": "",
    "family_phone": "",
    "webhook_url": "",
    "auto_dispatch_enabled": "1",
    "last_dispatch_status": "",
}
_MEM_PITSTOPS: dict[str, dict[str, Any]] = {}
_MEM_SOS_INCIDENTS: dict[str, dict[str, Any]] = {}


def _db_conn() -> closing[sqlite3.Connection]:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=15000")
    except sqlite3.Error:
        pass
    return closing(conn)


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS family_alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            city_id TEXT NOT NULL,
            created_at REAL NOT NULL,
            severity TEXT NOT NULL,
            payload_json TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS custom_corridors (
            id TEXT PRIMARY KEY,
            city_id TEXT NOT NULL,
            name TEXT NOT NULL,
            subtitle TEXT NOT NULL,
            origin_json TEXT NOT NULL,
            destination_json TEXT NOT NULL,
            recommended_hour REAL NOT NULL,
            created_at REAL NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS pitstop_status (
            pitstop_id TEXT NOT NULL,
            city_id TEXT NOT NULL,
            status TEXT NOT NULL,
            reason TEXT NOT NULL,
            updated_at REAL NOT NULL,
            PRIMARY KEY (pitstop_id, city_id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS family_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS sos_incidents (
            incident_id TEXT PRIMARY KEY,
            created_at REAL NOT NULL,
            status TEXT NOT NULL,
            payload_json TEXT NOT NULL
        )
        """
    )


def init_db() -> None:
    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                conn.commit()
        except sqlite3.Error:
            pass


def get_unavailable_pitstops(city_id: str) -> dict[str, dict[str, Any]]:
    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                rows = conn.execute(
                    "SELECT pitstop_id, status, reason, updated_at FROM pitstop_status WHERE city_id = ? AND status IN ('unavailable', 'no_seats', 'crowded')",
                    (city_id,),
                ).fetchall()
                return {
                    r["pitstop_id"]: {
                        "status": r["status"],
                        "reason": r["reason"],
                        "updated_at": r["updated_at"],
                    }
                    for r in rows
                }
        except sqlite3.Error:
            return {
                k[0]: v
                for k, v in _MEM_PITSTOPS.items()
                if k[1] == city_id and v.get("status") in ("unavailable", "no_seats", "crowded")
            }


def set_pitstop_status(pitstop_id: str, city_id: str, status: str, reason: str = "") -> dict[str, Any]:
    now = time.time()
    clean_status = status if status in ("unavailable", "no_seats", "crowded") else "available"
    entry = {
        "pitstop_id": pitstop_id,
        "city_id": city_id,
        "status": clean_status,
        "reason": reason,
        "updated_at": now,
    }
    with _LOCK:
        if clean_status == "available":
            _MEM_PITSTOPS.pop((pitstop_id, city_id), None)
        else:
            _MEM_PITSTOPS[(pitstop_id, city_id)] = entry
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                if clean_status == "available":
                    conn.execute(
                        "DELETE FROM pitstop_status WHERE pitstop_id = ? AND city_id = ?",
                        (pitstop_id, city_id),
                    )
                else:
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO pitstop_status (pitstop_id, city_id, status, reason, updated_at)
                        VALUES (?, ?, ?, ?, ?)
                        """,
                        (pitstop_id, city_id, clean_status, reason, now),
                    )
                conn.commit()
        except sqlite3.Error:
            pass
    return entry


def record_family_alert(alert: dict[str, Any], cooldown_seconds: float = 180.0) -> tuple[bool, dict[str, Any]]:
    """Persist a Closest Family Member alert unless an identical trigger fired within cooldown_seconds."""
    now = time.time()
    city_id = str(alert.get("city_id", "bengaluru"))
    severity = str(alert.get("severity", "HEAT_EXPOSURE_WATCH"))
    street = str(alert.get("bottleneck_street", ""))
    profile = str(alert.get("profile", ""))
    stored = {**alert, "recorded_at": now}

    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                recent_rows = conn.execute(
                    "SELECT id, created_at, payload_json FROM family_alerts WHERE city_id = ? AND severity = ? ORDER BY id DESC LIMIT 5",
                    (city_id, severity),
                ).fetchall()
                for r in recent_rows:
                    if (now - float(r["created_at"])) <= cooldown_seconds:
                        prev = json.loads(r["payload_json"])
                        if prev.get("bottleneck_street") == street and prev.get("profile") == profile:
                            return False, {**alert, "recorded_at": float(r["created_at"])}

                conn.execute(
                    "INSERT INTO family_alerts (city_id, created_at, severity, payload_json) VALUES (?, ?, ?, ?)",
                    (city_id, now, severity, json.dumps(stored)),
                )
                conn.execute(
                    """
                    DELETE FROM family_alerts
                    WHERE id NOT IN (SELECT id FROM family_alerts ORDER BY id DESC LIMIT 50)
                    """
                )
                conn.commit()
        except sqlite3.Error:
            for prev in _MEM_ALERTS[:5]:
                if (
                    prev.get("city_id") == city_id
                    and prev.get("severity") == severity
                    and prev.get("bottleneck_street") == street
                    and prev.get("profile") == profile
                    and (now - float(prev.get("recorded_at", 0.0))) <= cooldown_seconds
                ):
                    return False, {**alert, "recorded_at": float(prev.get("recorded_at", now))}
            _MEM_ALERTS.insert(0, stored)
            del _MEM_ALERTS[50:]
    return True, stored


def get_family_alert_config() -> dict[str, Any]:
    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                rows = conn.execute("SELECT key, value FROM family_config").fetchall()
                cfg = {r["key"]: r["value"] for r in rows}
        except sqlite3.Error:
            cfg = dict(_MEM_CONFIG)
    return {
        "family_name": cfg.get("family_name", ""),
        "family_phone": cfg.get("family_phone", ""),
        "webhook_url": cfg.get("webhook_url", ""),
        "auto_dispatch_enabled": cfg.get("auto_dispatch_enabled", "1") == "1",
        "last_dispatch_status": cfg.get("last_dispatch_status", ""),
    }


def set_family_alert_config(
    webhook_url: str,
    auto_dispatch_enabled: bool = True,
    family_name: str = "",
    family_phone: str = "",
) -> dict[str, Any]:
    updates = {
        "webhook_url": webhook_url.strip(),
        "auto_dispatch_enabled": "1" if auto_dispatch_enabled else "0",
        "family_name": family_name.strip()[:48],
        "family_phone": family_phone.strip()[:24],
    }
    with _LOCK:
        _MEM_CONFIG.update(updates)
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                for k, v in updates.items():
                    conn.execute("INSERT OR REPLACE INTO family_config (key, value) VALUES (?, ?)", (k, v))
                conn.commit()
        except sqlite3.Error:
            pass
    return get_family_alert_config()


def set_last_dispatch_status(status_text: str) -> None:
    with _LOCK:
        _MEM_CONFIG["last_dispatch_status"] = status_text[:160]
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                conn.execute(
                    "INSERT OR REPLACE INTO family_config (key, value) VALUES ('last_dispatch_status', ?)",
                    (status_text[:160],),
                )
                conn.commit()
        except sqlite3.Error:
            pass


def list_family_alerts(limit: int = 10, city_id: str | None = None) -> list[dict[str, Any]]:
    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                if city_id:
                    rows = conn.execute(
                        "SELECT payload_json FROM family_alerts WHERE city_id = ? ORDER BY id DESC LIMIT ?",
                        (city_id, limit),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT payload_json FROM family_alerts ORDER BY id DESC LIMIT ?", (limit,)
                    ).fetchall()
                return [json.loads(r["payload_json"]) for r in rows]
        except sqlite3.Error:
            items = [a for a in _MEM_ALERTS if not city_id or a.get("city_id") == city_id]
            return items[:limit]


def list_corridors(city_id: str | None = None) -> list[dict[str, Any]]:
    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                if city_id:
                    rows = conn.execute(
                        "SELECT * FROM custom_corridors WHERE city_id = ? ORDER BY created_at DESC",
                        (city_id,),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM custom_corridors ORDER BY created_at DESC"
                    ).fetchall()
                return [
                    {
                        "id": r["id"],
                        "city_id": r["city_id"],
                        "name": r["name"],
                        "subtitle": r["subtitle"],
                        "origin": json.loads(r["origin_json"]),
                        "destination": json.loads(r["destination_json"]),
                        "recommended_hour": r["recommended_hour"],
                        "isCustom": True,
                    }
                    for r in rows
                ]
        except sqlite3.Error:
            return []


def save_corridor(corridor: dict[str, Any]) -> dict[str, Any]:
    city_id = corridor.get("city_id", "bengaluru")
    with _LOCK:
        with _db_conn() as conn:
            _ensure_schema(conn)
            conn.execute(
                """
                INSERT OR REPLACE INTO custom_corridors
                (id, city_id, name, subtitle, origin_json, destination_json, recommended_hour, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    corridor["id"],
                    city_id,
                    corridor["name"],
                    corridor["subtitle"],
                    json.dumps(corridor["origin"]),
                    json.dumps(corridor["destination"]),
                    float(corridor.get("recommended_hour", 14.5)),
                    time.time(),
                ),
            )
            conn.commit()
    return {**corridor, "city_id": city_id, "isCustom": True}


def delete_corridor(corridor_id: str) -> bool:
    with _LOCK:
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                cur = conn.execute("DELETE FROM custom_corridors WHERE id = ?", (corridor_id,))
                conn.commit()
                return cur.rowcount > 0
        except sqlite3.Error:
            return False


def record_sos_incident_once(
    incident_id: str,
    status: str,
    payload: dict[str, Any],
) -> tuple[bool, dict[str, Any]]:
    """Persist an SOS incident idempotently so duplicate triggers for one incident are prevented."""
    clean_id = str(incident_id or "").strip()[:80]
    if not clean_id:
        raise ValueError("incident_id is required")
    now = time.time()
    stored = {**payload, "incident_id": clean_id, "status": status, "recorded_at": now}

    with _LOCK:
        if clean_id in _MEM_SOS_INCIDENTS:
            return False, _MEM_SOS_INCIDENTS[clean_id]
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                existing = conn.execute(
                    "SELECT payload_json FROM sos_incidents WHERE incident_id = ?",
                    (clean_id,),
                ).fetchone()
                if existing is not None:
                    prev = json.loads(existing["payload_json"])
                    _MEM_SOS_INCIDENTS[clean_id] = prev
                    return False, prev
                conn.execute(
                    "INSERT INTO sos_incidents (incident_id, created_at, status, payload_json) VALUES (?, ?, ?, ?)",
                    (clean_id, now, status, json.dumps(stored)),
                )
                conn.commit()
        except sqlite3.Error:
            pass
        _MEM_SOS_INCIDENTS[clean_id] = stored
    return True, stored


def update_sos_incident(incident_id: str, status: str, payload: dict[str, Any]) -> None:
    """Update the persisted final status and payload for a recorded SOS incident."""
    clean_id = str(incident_id or "").strip()[:80]
    if not clean_id:
        return
    stored = {**payload, "incident_id": clean_id, "status": status}
    with _LOCK:
        _MEM_SOS_INCIDENTS[clean_id] = stored
        try:
            with _db_conn() as conn:
                _ensure_schema(conn)
                conn.execute(
                    "UPDATE sos_incidents SET status = ?, payload_json = ? WHERE incident_id = ?",
                    (status, json.dumps(stored), clean_id),
                )
                conn.commit()
        except sqlite3.Error:
            pass


