"""Lightweight SQLite store for PHC surge alerts, custom corridors, and crowdsourced pitstop status."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
DB_PATH = DATA_DIR / "telemetry.db"

_LOCK = threading.Lock()


def _connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db(seed_alert: dict[str, Any] | None = None) -> None:
    with _LOCK:
        with _connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS phc_alerts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    city_id TEXT NOT NULL DEFAULT 'bengaluru',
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
                    city_id TEXT NOT NULL DEFAULT 'bengaluru',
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
                    pitstop_id TEXT PRIMARY KEY,
                    city_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS phc_config (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                )
                """
            )
            # Migrate older custom_corridors & phc_alerts schemas if missing city_id
            cols = [r["name"] for r in conn.execute("PRAGMA table_info(custom_corridors)").fetchall()]
            if "city_id" not in cols:
                conn.execute("ALTER TABLE custom_corridors ADD COLUMN city_id TEXT NOT NULL DEFAULT 'bengaluru'")
            alert_cols = [r["name"] for r in conn.execute("PRAGMA table_info(phc_alerts)").fetchall()]
            if "city_id" not in alert_cols:
                conn.execute("ALTER TABLE phc_alerts ADD COLUMN city_id TEXT NOT NULL DEFAULT 'bengaluru'")

            count = conn.execute("SELECT COUNT(*) FROM phc_alerts").fetchone()[0]
            if count == 0 and seed_alert is not None:
                conn.execute(
                    "INSERT INTO phc_alerts (city_id, created_at, severity, payload_json) VALUES (?, ?, ?, ?)",
                    (seed_alert.get("city_id", "bengaluru"), time.time(), seed_alert["severity"], json.dumps(seed_alert)),
                )
            conn.commit()


def record_phc_alert(alert: dict[str, Any], cooldown_seconds: float = 300.0) -> tuple[bool, dict[str, Any]]:
    """Persist masked PHC surge alert with cooldown; return (is_new, full_dispatch_alert)."""
    city_id = str(alert.get("city_id", "bengaluru"))
    severity = str(alert["severity"])
    street = str(alert.get("bottleneck_street", ""))
    profile = str(alert.get("profile", ""))
    now = time.time()

    with _LOCK:
        with _connect() as conn:
            # Skip duplicate alerts for identical ward/severity/street/profile within cooldown window
            recent_rows = conn.execute(
                "SELECT id, created_at, payload_json FROM phc_alerts WHERE city_id = ? AND severity = ? ORDER BY id DESC LIMIT 5",
                (city_id, severity),
            ).fetchall()
            for r in recent_rows:
                if (now - float(r["created_at"])) <= cooldown_seconds:
                    prev = json.loads(r["payload_json"])
                    if prev.get("bottleneck_street") == street and prev.get("profile") == profile:
                        return False, {**alert, "recorded_at": float(r["created_at"])}

            masked = str(alert.get("contact_masked", ""))
            stored = {
                **alert,
                "patient_phone": masked if alert.get("patient_phone") else "",
                "emergency_contact": masked if alert.get("emergency_contact") else "",
                "recorded_at": now,
            }
            conn.execute(
                "INSERT INTO phc_alerts (city_id, created_at, severity, payload_json) VALUES (?, ?, ?, ?)",
                (city_id, now, severity, json.dumps(stored)),
            )
            conn.execute(
                """
                DELETE FROM phc_alerts
                WHERE id NOT IN (SELECT id FROM phc_alerts ORDER BY id DESC LIMIT 50)
                """
            )
            conn.commit()
    return True, {**alert, "recorded_at": now}


def get_phc_webhook_config() -> dict[str, Any]:
    with _LOCK:
        with _connect() as conn:
            rows = conn.execute("SELECT key, value FROM phc_config").fetchall()
            cfg = {r["key"]: r["value"] for r in rows}
    return {
        "webhook_url": cfg.get("webhook_url", ""),
        "auto_dispatch_enabled": cfg.get("auto_dispatch_enabled", "1") == "1",
        "last_dispatch_status": cfg.get("last_dispatch_status", ""),
    }


def set_phc_webhook_config(webhook_url: str, auto_dispatch_enabled: bool = True) -> dict[str, Any]:
    with _LOCK:
        with _connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO phc_config (key, value) VALUES ('webhook_url', ?)",
                (webhook_url.strip(),),
            )
            conn.execute(
                "INSERT OR REPLACE INTO phc_config (key, value) VALUES ('auto_dispatch_enabled', ?)",
                ("1" if auto_dispatch_enabled else "0",),
            )
            conn.commit()
    return get_phc_webhook_config()


def set_last_dispatch_status(status_text: str) -> None:
    with _LOCK:
        with _connect() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO phc_config (key, value) VALUES ('last_dispatch_status', ?)",
                (status_text[:160],),
            )
            conn.commit()


def list_phc_alerts(limit: int = 10, city_id: str | None = None) -> list[dict[str, Any]]:
    with _LOCK:
        with _connect() as conn:
            if city_id:
                rows = conn.execute(
                    "SELECT payload_json FROM phc_alerts WHERE city_id = ? ORDER BY id DESC LIMIT ?",
                    (city_id, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT payload_json FROM phc_alerts ORDER BY id DESC LIMIT ?", (limit,)
                ).fetchall()
            return [json.loads(r["payload_json"]) for r in rows]


def list_corridors(city_id: str | None = None) -> list[dict[str, Any]]:
    with _LOCK:
        with _connect() as conn:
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


def save_corridor(corridor: dict[str, Any]) -> dict[str, Any]:
    city_id = corridor.get("city_id", "bengaluru")
    with _LOCK:
        with _connect() as conn:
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
        with _connect() as conn:
            cur = conn.execute("DELETE FROM custom_corridors WHERE id = ?", (corridor_id,))
            conn.commit()
            return cur.rowcount > 0


def set_pitstop_status(
    pitstop_id: str,
    city_id: str,
    status: str,
    reason: str = "",
) -> dict[str, Any]:
    """Mark a cooling pitstop as 'unavailable' (closed/empty) or 'available'."""
    norm_status = "unavailable" if status == "unavailable" else "available"
    now = time.time()
    with _LOCK:
        with _connect() as conn:
            if norm_status == "available":
                conn.execute("DELETE FROM pitstop_status WHERE pitstop_id = ?", (pitstop_id,))
            else:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO pitstop_status (pitstop_id, city_id, status, reason, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (pitstop_id, city_id, norm_status, reason or "Reported closed / dry", now),
                )
            conn.commit()
    return {
        "pitstop_id": pitstop_id,
        "city_id": city_id,
        "status": norm_status,
        "reason": reason if norm_status == "unavailable" else "",
        "updated_at": now,
    }


def get_unavailable_pitstops(city_id: str | None = None) -> dict[str, dict[str, Any]]:
    with _LOCK:
        with _connect() as conn:
            if city_id:
                rows = conn.execute(
                    "SELECT * FROM pitstop_status WHERE city_id = ? AND status = 'unavailable'",
                    (city_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM pitstop_status WHERE status = 'unavailable'"
                ).fetchall()
            return {
                r["pitstop_id"]: {
                    "status": r["status"],
                    "reason": r["reason"],
                    "updated_at": r["updated_at"],
                }
                for r in rows
            }
