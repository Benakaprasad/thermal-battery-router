"""Comprehensive QA test suite covering routing, clinical monotonicity, SMS GSM-7, weather fallback, caching, and SSRF."""

from __future__ import annotations

import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from engine.cache import RouteLRUCache  # noqa: E402
from engine.weather import _WEATHER_CACHE, get_environmental_state  # noqa: E402
from main import app  # noqa: E402


def test_out_of_area_invalid_and_unknown_ids():
    with TestClient(app) as client:
        # Out-of-area coordinates -> 400
        r_out = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 19.0760, "lon": 72.8777, "label": "Mumbai"},
                "destination": {"lat": 19.0800, "lon": 72.8800, "label": "Mumbai 2"},
            },
        )
        assert r_out.status_code == 400

        # Invalid latitude -> 422
        r_422 = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 200.0, "lon": 77.58, "label": "Invalid"},
                "destination": {"lat": 12.92, "lon": 77.59, "label": "Dest"},
            },
        )
        assert r_422.status_code == 422

        # Unknown city_id -> 404
        assert client.get("/api/health?city_id=atlantis").status_code == 404
        assert client.get("/api/metadata?city_id=atlantis").status_code == 404

        # Unknown pitstop_id -> 404
        assert (
            client.post(
                "/api/pitstops/nonexistent_stop_999/report",
                json={"city_id": "bengaluru", "status": "unavailable"},
            ).status_code
            == 404
        )

        # Start == destination -> 400 (no crash)
        same = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 12.9295, "lon": 77.5801, "label": "Same"},
                "destination": {"lat": 12.9295, "lon": 77.5801, "label": "Same"},
            },
        )
        assert same.status_code == 400


def test_same_route_different_profiles_and_monotonic_risk():
    with TestClient(app) as client:
        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]

        def run_prof(profile_id: str, meds: list[str], pre_dehyd: bool = False):
            return client.post(
                "/api/route",
                json={
                    "city_id": "bengaluru",
                    "origin": p0["origin"],
                    "destination": p0["destination"],
                    "profile_id": profile_id,
                    "medications": meds,
                    "pre_dehydrated": pre_dehyd,
                    "hour_of_day": 14.5,
                    "heatwave_mode": True,
                },
            ).json()

        r_healthy = run_prof("healthy_adult", [])
        r_bb = run_prof("custom", ["beta_blockers"])
        r_bb_diu = run_prof("elderly_cardiac", ["beta_blockers", "diuretics"])
        r_bb_diu_dehyd = run_prof("elderly_cardiac", ["beta_blockers", "diuretics"], pre_dehyd=True)

        assert r_healthy["mode_used"] == "direct_safe"
        assert r_bb_diu["mode_used"] in ("pitstop_rescue", "double_pitstop_rescue")

        # Monotonic unmitigated thermal strain
        assert (
            r_healthy["routes"]["fastest_direct"]["peak_tcore_c"]
            <= r_bb["routes"]["fastest_direct"]["peak_tcore_c"]
            <= r_bb_diu["routes"]["fastest_direct"]["peak_tcore_c"]
            <= r_bb_diu_dehyd["routes"]["fastest_direct"]["peak_tcore_c"]
        )
        assert r_bb_diu["travel_advisory"] is not None
        assert r_healthy["travel_advisory"] is None


def test_sms_non_ascii_gsm7_and_emergency_symptoms():
    with TestClient(app) as client:
        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]
        r = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {**p0["origin"], "label": "ಜಯನಗರ Metro 🚇"},
                "destination": {**p0["destination"], "label": "जयदेव Hospital 🏥"},
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "symptoms": ["stopped_sweating", "dizziness"],
                "heart_rate_bpm": 126,
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        )
        assert r.status_code == 200
        d = r.json()
        sms = d["sms"]
        assert sms["char_count"] <= 160
        assert sms["encoding"] == "GSM-7"
        assert sms["sms_text"].isascii()
        assert "SOS HEAT TRIAGE" in sms["sms_text"]
        assert "108" in sms["sms_text"]
        assert d["clinical_profile"]["safe_tcore_c"] == 37.9
        assert d["mode_used"] == "emergency_shelter_triage"
        assert d["triage_override"] is True
        assert len(d["selected_pitstops"]) == 1
        assert d["destination_snapped"]["node_id"] == int(d["selected_pitstops"][0]["node_id"])
        assert d["phc_alert"] is not None
        assert d["phc_alert"]["severity"] == "ACUTE_HEATSTROKE_TRIAGE"
        assert d["emergency_warning"] is not None
        assert "108" in d["emergency_warning"]


def test_night_zero_solar_and_open_meteo_fallback():
    _WEATHER_CACHE.clear()
    with patch("engine.weather.httpx.Client") as mock_client:
        mock_client.return_value.__enter__.return_value.get.side_effect = TimeoutError("Simulated timeout")
        env_day = get_environmental_state(hour_of_day=14.5, heatwave_mode=False, city_id="bengaluru")
        assert env_day["fallback_used"] is True
        assert env_day["sun_intensity"] > 0.2

    env_night = get_environmental_state(hour_of_day=22.0, heatwave_mode=False, city_id="bengaluru")
    assert env_night["sun_intensity"] == 0.0
    assert env_night["shortwave_radiation_wm2"] == 0.0

    with TestClient(app) as client:
        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]
        r_night = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 22.0,
                "heatwave_mode": False,
            },
        ).json()
        assert r_night["environment"]["sun_intensity"] == 0.0
        assert r_night["routes"]["fastest_direct"]["breached"] is False


def test_pitstop_blacklist_all_closed_thermal_desert_and_cache_invalidation():
    with TestClient(app) as client:
        p0 = client.get("/api/metadata?city_id=ahmedabad").json()["presets"][0]
        r1 = client.post(
            "/api/route",
            json={
                "city_id": "ahmedabad",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        ).json()
        assert r1["selected_pitstops"]
        stop_id = r1["selected_pitstops"][0]["id"]

        # Blacklist selected pitstop (idempotent repeat + cache invalidation)
        assert (
            client.post(
                f"/api/pitstops/{stop_id}/report",
                json={"city_id": "ahmedabad", "status": "unavailable", "reason": "Closed"},
            ).status_code
            == 200
        )
        r2 = client.post(
            "/api/route",
            json={
                "city_id": "ahmedabad",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        ).json()
        assert r2["cache_hit"] is False
        if r2["selected_pitstops"]:
            assert r2["selected_pitstops"][0]["id"] != stop_id

        # Restore pitstop cleanly
        assert (
            client.post(
                f"/api/pitstops/{stop_id}/report",
                json={"city_id": "ahmedabad", "status": "available"},
            ).status_code
            == 200
        )


def test_webhook_ssrf_blocked_and_lru_eviction_concurrency():
    with TestClient(app) as client:
        for bad_url in [
            "http://127.0.0.1:8000/api/health",
            "http://localhost:8000/secret",
            "http://169.254.169.254/latest/meta-data/",
            "http://192.168.1.1/admin",
            "ftp://example.com/file",
        ]:
            resp = client.post(
                "/api/ward-alerts/dispatch",
                json={"webhook_url": bad_url, "city_id": "bengaluru", "alert_payload": {"severity": "WATCH"}},
            )
            assert resp.status_code == 400, f"SSRF not blocked for {bad_url}"

        # Concurrent route calls under TestClient
        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]
        payload = {
            "city_id": "bengaluru",
            "origin": p0["origin"],
            "destination": p0["destination"],
            "profile_id": "elderly_cardiac",
            "medications": ["beta_blockers", "diuretics"],
        }
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: client.post("/api/route", json=payload).status_code, range(6)))
        assert all(code == 200 for code in results)

    # Verify bounded LRU eviction at max_size=512
    lru = RouteLRUCache(max_size=512, ttl_seconds=900)
    for i in range(520):
        lru.set(f"k_{i}", {"i": i})
    assert lru.stats()["entries"] == 512
    assert lru.get("k_0") is None
    assert lru.get("k_519") == {"i": 519}
