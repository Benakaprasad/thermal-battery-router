"""Automated verification tests for multi-city routing, pitstop reporting, HR recalibration, and persistence."""

import sys
from pathlib import Path

from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from main import app  # noqa: E402


def test_multicity_health_and_metadata():
    with TestClient(app) as client:
        r = client.get("/api/health?city_id=bengaluru")
        assert r.status_code == 200
        body = r.json()
        assert "bengaluru" in body["cities_loaded"]
        assert "ahmedabad" in body["cities_loaded"]

        ahm_meta = client.get("/api/metadata?city_id=ahmedabad").json()
        assert ahm_meta["active_city"] == "ahmedabad"
        assert len(ahm_meta["presets"]) >= 2
        assert ahm_meta["environment"]["temperature_c"] >= 40.0


def test_pitstop_rescue_blacklist_reroute_and_hr_recalibration():
    with TestClient(app) as client:
        preset = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]

        # 1. Baseline elderly cardiac rescue
        r1 = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": preset["origin"],
                "destination": preset["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        ).json()
        assert r1["mode_used"] in ("pitstop_rescue", "double_pitstop_rescue")
        first_stop_id = r1["selected_pitstops"][0]["id"]

        # 2. Report first pitstop closed / water empty -> must blacklist and pick an alternate or escalate
        rep = client.post(
            f"/api/pitstops/{first_stop_id}/report",
            json={"city_id": "bengaluru", "status": "unavailable", "reason": "Water empty"},
        )
        assert rep.status_code == 200

        r2 = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": preset["origin"],
                "destination": preset["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        ).json()
        if r2["selected_pitstops"]:
            assert r2["selected_pitstops"][0]["id"] != first_stop_id

        # Restore pitstop availability cleanly
        client.post(
            f"/api/pitstops/{first_stop_id}/report",
            json={"city_id": "bengaluru", "status": "available"},
        )

        # 3. Elevated pulse + dizziness tightens safe_tcore_c to 37.9C
        r_hr = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": preset["origin"],
                "destination": preset["destination"],
                "profile_id": "healthy_adult",
                "heart_rate_bpm": 124,
                "symptoms": ["dizziness"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        ).json()
        assert r_hr["clinical_profile"]["safe_tcore_c"] == 37.9


def test_ahmedabad_routing_and_corridors_crud():
    with TestClient(app) as client:
        ahm_preset = client.get("/api/metadata?city_id=ahmedabad").json()["presets"][0]
        r = client.post(
            "/api/route",
            json={
                "city_id": "ahmedabad",
                "origin": ahm_preset["origin"],
                "destination": ahm_preset["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        )
        assert r.status_code == 200
        d = r.json()
        assert d["city_id"] == "ahmedabad"
        assert d["sms"]["char_count"] <= 160

        created = client.post(
            "/api/corridors",
            json={
                "city_id": "ahmedabad",
                "name": "AHM Test Corridor",
                "origin": ahm_preset["origin"],
                "destination": ahm_preset["destination"],
            },
        ).json()
        cid = created["id"]
        assert client.delete(f"/api/corridors/{cid}").status_code == 200
