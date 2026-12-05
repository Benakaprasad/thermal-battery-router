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


def get_base_weather(
    city_id: str = "bengaluru",
    lat: float | None = None,
    lon: float | None = None,
) -> dict[str, Any]:
    """Fetch live city or coordinate weather from Open-Meteo or return pre-cached fallback."""
    cfg = CITY_WEATHER_PROFILES.get(city_id, CITY_WEATHER_PROFILES["bengaluru"])
    use_custom_coords = (
        lat is not None
        and lon is not None
        and (abs(lat - cfg["lat"]) > 0.08 or abs(lon - cfg["lon"]) > 0.08)
    )
    target_lat = float(lat) if use_custom_coords else cfg["lat"]
    target_lon = float(lon) if use_custom_coords else cfg["lon"]
    target_name = f"Live Location ({target_lat:.3f}, {target_lon:.3f})" if use_custom_coords else cfg["name"]
    cache_key = f"loc:{target_lat:.2f},{target_lon:.2f}" if use_custom_coords else city_id

    now = time.time()
    cached = _WEATHER_CACHE.get(cache_key)
    if cached is not None and (now - cached["timestamp"] < CACHE_TTL_SECONDS):
        return dict(cached["payload"])

    url = (
        f"https://api.open-meteo.com/v1/forecast"
        f"?latitude={target_lat}&longitude={target_lon}"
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
        radiations = [float(r) for r in hourly.get("shortwave_radiation", []) if isinstance(r, (int, float)) and math.isfinite(r)]
        peak_rad = max(radiations[:24]) if radiations else 850.0

        raw_temp = current.get("temperature_2m")
        raw_rh = current.get("relative_humidity_2m")
        raw_wind = current.get("wind_speed_10m")
        if raw_temp is None or raw_rh is None:
            raise ValueError("Incomplete Open-Meteo weather fields")

        payload = {
            "city": target_name,
            "latitude": target_lat,
            "longitude": target_lon,
            "temperature_c": float(raw_temp),
            "relative_humidity_pct": max(5.0, min(100.0, float(raw_rh))),
            "wind_speed_mps": round(max(0.0, float(raw_wind if raw_wind is not None else 7.5)) / 3.6, 2),
            "shortwave_radiation_wm2": float(peak_rad),
            "source": "open-meteo-live",
            "fallback_used": False,
        }
        _WEATHER_CACHE[cache_key] = {"timestamp": now, "payload": payload}
        return dict(payload)
    except Exception:
        fallback = _load_fallback(city_id)
        fallback["city"] = target_name
        fallback["latitude"] = target_lat
        fallback["longitude"] = target_lon
        fallback["fallback_used"] = True
        _WEATHER_CACHE[cache_key] = {"timestamp": now, "payload": fallback}
        return dict(fallback)


def get_environmental_state(
    hour_of_day: float = 14.5,
    heatwave_mode: bool = True,
    city_id: str = "bengaluru",
    lat: float | None = None,
    lon: float | None = None,
) -> dict[str, Any]:
    """Compute effective ambient temperature, humidity, wind, and solar azimuth/elevation."""
    cfg = CITY_WEATHER_PROFILES.get(city_id, CITY_WEATHER_PROFILES["bengaluru"])
    base = get_base_weather(city_id, lat=lat, lon=lon)
    eff_lat = float(base.get("latitude", cfg["lat"]))
    eff_lon = float(base.get("longitude", cfg["lon"]))
    eff_name = str(base.get("city", cfg["name"]))

    hour_clamped = max(0.0, min(23.75, float(hour_of_day)))
    whole_hr = int(hour_clamped)
    minute = int(round((hour_clamped - whole_hr) * 60))
    if minute == 60:
        whole_hr = min(23, whole_hr + 1)
        minute = 0

    loc = LocationInfo(eff_name, "India", "Asia/Kolkata", eff_lat, eff_lon)
    now_ist = datetime.now(IST)
    solar_dt = now_ist.replace(hour=whole_hr, minute=minute, second=0, microsecond=0)

    sun_elev = float(elevation(loc.observer, solar_dt))
    sun_azim = float(azimuth(loc.observer, solar_dt))
    # Sun below horizon -> zero solar radiation load
    sun_intensity = max(0.0, math.sin(math.radians(sun_elev))) if sun_elev > 0.0 else 0.0

    diurnal_factor = max(-0.8, math.cos(math.radians((hour_clamped - 14.5) * 15.0)))

    if heatwave_mode:
        peak_c = cfg["heatwave_peak_c"]
        temp_c = round((peak_c - 5.0) + 5.0 * diurnal_factor, 1)
        rh_pct = round(max(22.0, min(95.0, cfg["heatwave_rh_base"] - 14.0 * diurnal_factor)), 1)
        wind_mps = 1.8
        peak_rad = 930.0 if city_id == "ahmedabad" else 910.0
        source = cfg["heatwave_label"]
        fallback_used = False
    else:
        base_temp = float(base["temperature_c"])
        temp_c = round(base_temp + 2.5 * (diurnal_factor - 0.5), 1)
        rh_pct = round(float(base["relative_humidity_pct"]), 1)
        wind_mps = float(base["wind_speed_mps"])
        peak_rad = float(base["shortwave_radiation_wm2"])
        source = str(base["source"])
        fallback_used = bool(base.get("fallback_used", False))

    shortwave_wm2 = round(peak_rad * (0.0 if sun_intensity <= 0.0 else (0.15 + 0.85 * sun_intensity)), 1)

    return {
        "city_id": city_id,
        "city": eff_name,
        "hour_of_day": round(hour_clamped, 2),
        "temperature_c": temp_c,
        "relative_humidity_pct": rh_pct,
        "wind_speed_mps": wind_mps,
        "shortwave_radiation_wm2": shortwave_wm2,
        "solar_elevation_deg": round(sun_elev, 1),
        "solar_azimuth_deg": round(sun_azim, 1),
        "sun_intensity": round(sun_intensity, 3),
        "heatwave_mode": heatwave_mode,
        "fallback_used": fallback_used,
        "source": source,
    }
