"""Open-Meteo weather fetcher with TTL cache, offline fallback, and Astral solar geometry."""

from __future__ import annotations

import json
import math
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

import httpx
from astral import LocationInfo
from astral.sun import azimuth, elevation

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
FALLBACK_PATH = DATA_DIR / "weather_fallback.json"

CITY_WEATHER_PROFILES = {
    "bengaluru": {
        "name": "Bengaluru (Jayanagar / Lalbagh)",
        "lat": 12.9308,
        "lon": 77.5838,
        "heatwave_peak_c": 40.2,
        "heatwave_rh_base": 52.0,
        "heatwave_label": "bengaluru-heatwave-40c-scenario",
    },
    "ahmedabad": {
        "name": "Ahmedabad (Navrangpura / Civil Hospital)",
        "lat": 23.0365,
        "lon": 72.5700,
        "heatwave_peak_c": 43.4,
        "heatwave_rh_base": 38.0,
        "heatwave_label": "ahmedabad-hap-43c-scenario",
    },
}

IST = timezone(timedelta(hours=5, minutes=30))
_WEATHER_CACHE: dict[str, dict[str, Any]] = {}
CACHE_TTL_SECONDS = 900


def _load_fallback(city_id: str) -> dict[str, Any]:
    base = json.loads(FALLBACK_PATH.read_text(encoding="utf-8"))
    cfg = CITY_WEATHER_PROFILES.get(city_id, CITY_WEATHER_PROFILES["bengaluru"])
    return {
        **base,
        "city": cfg["name"],
        "latitude": cfg["lat"],
        "longitude": cfg["lon"],
        "temperature_c": cfg["heatwave_peak_c"] - 2.0,
        "relative_humidity_pct": cfg["heatwave_rh_base"] - 6.0,
    }


def get_base_weather(city_id: str = "bengaluru") -> dict[str, Any]:
    """Fetch live city weather from Open-Meteo or return pre-cached fallback."""
    cfg = CITY_WEATHER_PROFILES.get(city_id, CITY_WEATHER_PROFILES["bengaluru"])
    now = time.time()
    cached = _WEATHER_CACHE.get(city_id)
    if cached is not None and (now - cached["timestamp"] < CACHE_TTL_SECONDS):
        return dict(cached["payload"])

    url = (
        f"https://api.open-meteo.com/v1/forecast"
        f"?latitude={cfg['lat']}&longitude={cfg['lon']}"
        "&current=temperature_2m,relative_humidity_2m,wind_speed_10m"
        "&hourly=shortwave_radiation"
        "&timezone=Asia%2FKolkata"
    )
    try:
        with httpx.Client(timeout=3.0) as client:
            resp = client.get(url)
            resp.raise_for_status()
            data = resp.json()

        current = data.get("current", {})
        hourly = data.get("hourly", {})
        radiations = [r for r in hourly.get("shortwave_radiation", []) if r is not None]
        peak_rad = max(radiations[:24]) if radiations else 850.0

        payload = {
            "city": cfg["name"],
            "latitude": cfg["lat"],
            "longitude": cfg["lon"],
            "temperature_c": float(current.get("temperature_2m", 35.0)),
            "relative_humidity_pct": float(current.get("relative_humidity_2m", 40.0)),
            "wind_speed_mps": round(float(current.get("wind_speed_10m", 7.5)) / 3.6, 2),
            "shortwave_radiation_wm2": float(peak_rad),
            "source": "open-meteo-live",
        }
        _WEATHER_CACHE[city_id] = {"timestamp": now, "payload": payload}
        return dict(payload)
    except Exception:
        fallback = _load_fallback(city_id)
        _WEATHER_CACHE[city_id] = {"timestamp": now, "payload": fallback}
        return dict(fallback)


def get_environmental_state(
    hour_of_day: float = 14.5,
    heatwave_mode: bool = True,
    city_id: str = "bengaluru",
) -> dict[str, Any]:
    """Compute effective ambient temperature, humidity, wind, and solar azimuth/elevation."""
    cfg = CITY_WEATHER_PROFILES.get(city_id, CITY_WEATHER_PROFILES["bengaluru"])
    base = get_base_weather(city_id)

    hour_clamped = max(6.0, min(20.0, float(hour_of_day)))
    whole_hr = int(hour_clamped)
    minute = int(round((hour_clamped - whole_hr) * 60))
    if minute == 60:
        whole_hr += 1
        minute = 0

    loc = LocationInfo(cfg["name"], "India", "Asia/Kolkata", cfg["lat"], cfg["lon"])
    now_ist = datetime.now(IST)
    solar_dt = now_ist.replace(hour=whole_hr, minute=minute, second=0, microsecond=0)

    sun_elev = float(elevation(loc.observer, solar_dt))
    sun_azim = float(azimuth(loc.observer, solar_dt))
    sun_intensity = max(0.0, math.sin(math.radians(max(0.0, sun_elev))))

    diurnal_factor = max(-0.5, math.cos(math.radians((hour_clamped - 14.5) * 15.0)))

    if heatwave_mode:
        peak_c = cfg["heatwave_peak_c"]
        temp_c = round((peak_c - 5.0) + 5.0 * diurnal_factor, 1)
        rh_pct = round(max(22.0, cfg["heatwave_rh_base"] - 14.0 * diurnal_factor), 1)
        wind_mps = 1.8
        peak_rad = 930.0 if city_id == "ahmedabad" else 910.0
        source = cfg["heatwave_label"]
    else:
        base_temp = float(base["temperature_c"])
        temp_c = round(base_temp + 2.5 * (diurnal_factor - 0.5), 1)
        rh_pct = round(float(base["relative_humidity_pct"]), 1)
        wind_mps = float(base["wind_speed_mps"])
        peak_rad = float(base["shortwave_radiation_wm2"])
        source = str(base["source"])

    shortwave_wm2 = round(peak_rad * (0.15 + 0.85 * sun_intensity), 1)

    return {
        "city_id": city_id,
        "city": cfg["name"],
        "hour_of_day": round(hour_clamped, 2),
        "temperature_c": temp_c,
        "relative_humidity_pct": rh_pct,
        "wind_speed_mps": wind_mps,
        "shortwave_radiation_wm2": shortwave_wm2,
        "solar_elevation_deg": round(sun_elev, 1),
        "solar_azimuth_deg": round(sun_azim, 1),
        "sun_intensity": round(sun_intensity, 3),
        "heatwave_mode": heatwave_mode,
        "source": source,
    }
