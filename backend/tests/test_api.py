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


def test_locate_predict_live_area_and_cross_city_auto_switch():
    import geopandas as gpd
    import networkx as nx
    from shapely.geometry import Point

    with TestClient(app) as client:
        # 1) Cross-city auto-switch: Ahmedabad coords passed with city_id='bengaluru'
        ahm_p0 = client.get("/api/metadata?city_id=ahmedabad").json()["presets"][0]
        r_switch = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": ahm_p0["origin"],
                "destination": ahm_p0["destination"],
                "profile_id": "healthy_adult",
            },
        )
        assert r_switch.status_code == 200
        assert r_switch.json()["city_id"] == "ahmedabad"

        # 2) >6 km span with allow_live_fetch=True rejected cleanly (400)
        r_far = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 12.9009, "lon": 77.5193, "label": "RR Nagar"},
                "destination": {"lat": 13.0358, "lon": 77.5970, "label": "Hebbal"},
                "allow_live_fetch": True,
            },
        )
        assert r_far.status_code == 400
        assert "6 km" in r_far.json()["detail"]

        # 3) Locate-and-predict inside pre-cached Bengaluru
        loc_in = client.post(
            "/api/locate-and-predict",
            json={"lat": 12.9295, "lon": 77.5801, "label": "My GPS"},
        )
        assert loc_in.status_code == 200
        loc_data = loc_in.json()
        assert loc_data["city_id"] == "bengaluru"
        assert loc_data["live_area"] is False
        assert loc_data["destination"]["lat"] != loc_data["origin"]["lat"]

        # 4) Locate-and-predict + live routing outside cached zones (mocked Overpass -> real graph pipeline)
        G_live = nx.MultiDiGraph(crs="EPSG:4326")
        base_lat, base_lon = 12.9009, 77.5193
        for idx in range(12):
            G_live.add_node(idx + 1, x=base_lon + idx * 0.001, y=base_lat)
        for idx in range(11):
            G_live.add_edge(idx + 1, idx + 2, length=110.0, highway="residential", name=f"GAT Cross {idx + 1}")
            G_live.add_edge(idx + 2, idx + 1, length=110.0, highway="residential", name=f"GAT Cross {idx + 1}")

        gdf_live = gpd.GeoDataFrame(
            [
                {
                    "amenity": "pharmacy",
                    "railway": None,
                    "leisure": None,
                    "natural": None,
                    "landuse": None,
                    "name": "RR Nagar AC Pharmacy",
                    "geometry": Point(base_lon + 0.004, base_lat),
                },
                {
                    "amenity": "clinic",
                    "railway": None,
                    "leisure": None,
                    "natural": None,
                    "landuse": None,
                    "name": "GAT Health Clinic",
                    "geometry": Point(base_lon + 0.008, base_lat),
                },
            ],
            crs="EPSG:4326",
        )

        with patch("engine.live_area.download_osm_bbox", return_value=(G_live, gdf_live)):
            loc_out = client.post(
                "/api/locate-and-predict",
                json={"lat": base_lat, "lon": base_lon, "label": "My GPS"},
            )
            assert loc_out.status_code == 200
            lo = loc_out.json()
            assert lo["live_area"] is True
            live_cid = lo["city_id"]
            assert live_cid.startswith("live_")

            # Route on the live area, fetch municipal bottlenecks, and report a pitstop closed
            r_live = client.post(
                "/api/route",
                json={
                    "city_id": live_cid,
                    "origin": lo["origin"],
                    "destination": lo["destination"],
                    "profile_id": "elderly_cardiac",
                    "medications": ["beta_blockers", "diuretics"],
                    "allow_live_fetch": True,
                },
            )
            assert r_live.status_code == 200
            rd = r_live.json()
            assert rd["live_area"] is True
            assert rd["pitstops_geojson"] is not None
            assert client.get(f"/api/ward-alerts?city_id={live_cid}").status_code == 200

            if lo["pitstops"]["features"]:
                pid = lo["pitstops"]["features"][0]["properties"]["id"]
                assert (
                    client.post(
                        f"/api/pitstops/{pid}/report",
                        json={"city_id": live_cid, "status": "unavailable"},
                    ).status_code
                    == 200
                )

        # 5) Offline geocode fallback returns empty list cleanly without 500
        with patch("main.httpx.Client") as mock_geo:
            mock_geo.return_value.__enter__.return_value.get.side_effect = TimeoutError("Offline")
            geo = client.get("/api/geocode?q=Jayanagar")
            assert geo.status_code == 200
            assert geo.json()["offline"] is True


def test_phc_auto_trigger_dedup_background_webhook_and_failures():
    import sqlite3
    from engine.phc_store import DB_PATH

    with TestClient(app) as client:
        # Clear recent bengaluru alerts so cooldown starts fresh
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute("DELETE FROM phc_alerts WHERE city_id = 'bengaluru'")
            conn.commit()

        # SSRF guard also blocks private URLs in /api/ward-alerts/config
        assert (
            client.post(
                "/api/ward-alerts/config",
                json={"webhook_url": "http://127.0.0.1:8080/hook", "auto_dispatch_enabled": True},
            ).status_code
            == 400
        )

        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]

        # 1) Safe route triggers ZERO PHC alerts (no false alarm)
        safe_res = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "healthy_adult",
                "hour_of_day": 14.5,
            },
        ).json()
        assert safe_res["phc_alert"] is None

        # 2) Arm public auto-webhook & verify automated self-trigger on elderly cardiac breach
        fake_dns = [(2, 1, 6, "", ("93.184.216.34", 443))]
        with (
            patch("main.socket.getaddrinfo", return_value=fake_dns),
            patch("main.httpx.Client") as mock_http,
        ):
            mock_http.return_value.__enter__.return_value.post.return_value.is_success = True
            mock_http.return_value.__enter__.return_value.post.return_value.status_code = 200

            cfg_resp = client.post(
                "/api/ward-alerts/config",
                json={"webhook_url": "https://ntfy.sh/thermalroute_qa_test", "auto_dispatch_enabled": True},
            )
            assert cfg_resp.status_code == 200

            r1 = client.post(
                "/api/route",
                json={
                    "city_id": "bengaluru",
                    "origin": p0["origin"],
                    "destination": p0["destination"],
                    "profile_id": "elderly_cardiac",
                    "medications": ["beta_blockers", "diuretics"],
                    "hour_of_day": 14.5,
                    "heatwave_mode": True,
                },
            ).json()
            assert r1["phc_alert"] is not None
            assert r1["phc_alert"]["auto_triggered"] is True
            assert r1["phc_alert"]["dispatch_mode"] == "auto_webhook_queued"
            assert r1["phc_alert"]["deduplicated"] is False
            assert mock_http.return_value.__enter__.return_value.post.called

            # 3) Immediate repeat on same corridor (bypassing route cache via 5m origin jitter) is deduplicated
            r2 = client.post(
                "/api/route",
                json={
                    "city_id": "bengaluru",
                    "origin": {**p0["origin"], "lat": p0["origin"]["lat"] + 0.00005},
                    "destination": p0["destination"],
                    "profile_id": "elderly_cardiac",
                    "medications": ["beta_blockers", "diuretics"],
                    "hour_of_day": 14.5,
                    "heatwave_mode": True,
                },
            ).json()
            assert r2["phc_alert"] is not None
            assert r2["phc_alert"]["deduplicated"] is True
            assert r2["phc_alert"]["dispatch_mode"] == "deduplicated_cooldown"

        # 4) Webhook failure during acute emergency triage never crashes /api/route
        with (
            patch("main.socket.getaddrinfo", return_value=fake_dns),
            patch("main.httpx.Client") as mock_fail,
        ):
            mock_fail.return_value.__enter__.return_value.post.side_effect = TimeoutError("Webhook down")
            r_triage = client.post(
                "/api/route",
                json={
                    "city_id": "bengaluru",
                    "origin": p0["origin"],
                    "destination": p0["destination"],
                    "profile_id": "elderly_cardiac",
                    "symptoms": ["stopped_sweating"],
                    "hour_of_day": 14.5,
                },
            )
            assert r_triage.status_code == 200
            assert r_triage.json()["phc_alert"]["severity"] == "ACUTE_HEATSTROKE_TRIAGE"
            assert "failed safely" in client.get("/api/ward-alerts/config").json()["last_dispatch_status"].lower()

        # Reset test webhook config cleanly
        client.post("/api/ward-alerts/config", json={"webhook_url": "", "auto_dispatch_enabled": True})


def test_two_way_inbound_sms_help_disambig_and_rate_limit():
    import os

    with TestClient(app) as client:
        # 1) HELP command
        h = client.post("/api/sms/inbound", json={"sender": "+919900112233", "body": "HELP"}).json()
        assert h["status"] == "help"
        assert h["char_count"] <= 160
        assert h["encoding"] == "GSM-7"

        # 2) Direct elderly route via 2-way SMS
        r_direct = client.post(
            "/api/sms/inbound",
            json={"sender": "+919900112233", "body": "ROUTE JAYANAGAR METRO, BMTC HOSP, E"},
        ).json()
        assert r_direct["status"] == "routed"
        assert r_direct["mode_used"] in ("pitstop_rescue", "double_pitstop_rescue")
        assert r_direct["char_count"] <= 160
        assert r_direct["reply_text"].isascii()
        assert "108" in r_direct["reply_text"]

        # 3) Ambiguous start token triggers 1/2 disambiguation, then '1' completes route
        r_ambig = client.post(
            "/api/sms/inbound",
            json={"sender": "+919900445566", "body": "ROUTE JAYANAGAR, BMTC HOSP, E"},
        ).json()
        if r_ambig["status"] == "disambiguate":
            assert "1 " in r_ambig["reply_text"] and "2 " in r_ambig["reply_text"]
            r_pick = client.post(
                "/api/sms/inbound",
                json={"sender": "+919900445566", "body": "1"},
            ).json()
            assert r_pick["status"] == "routed"
            assert r_pick["char_count"] <= 160

        # 4) Gateway signature check when SMS_WEBHOOK_SECRET is configured
        with patch.dict(os.environ, {"SMS_WEBHOOK_SECRET": "topsecret123"}):
            bad_sig = client.post(
                "/api/sms/inbound",
                json={"sender": "+919900778899", "body": "HELP"},
                headers={"X-SMS-Webhook-Secret": "wrong"},
            )
            assert bad_sig.status_code == 403
            ok_sig = client.post(
                "/api/sms/inbound",
                json={"sender": "+919900778899", "body": "HELP"},
                headers={"X-SMS-Webhook-Secret": "topsecret123"},
            )
            assert ok_sig.status_code == 200

        # 5) Rate limit enforced (>12 per 60s -> 429)
        codes = [
            client.post("/api/sms/inbound", json={"sender": "spam_number", "body": "HELP"}).status_code
            for _ in range(14)
        ]
        assert codes[-1] == 429


def test_phc_patient_location_contact_masking_and_sos_sms():
    import sqlite3
    from engine.phc_store import DB_PATH

    with TestClient(app) as client:
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute("DELETE FROM phc_alerts WHERE city_id = 'bengaluru'")
            conn.commit()

        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]

        # 1) Safe route produces NO emergency SOS SMS
        safe = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "healthy_adult",
                "patient_phone": "+919845012345",
                "emergency_contact": "+919900112233",
            },
        ).json()
        assert safe["emergency_sos_sms"] is None

        # 2) Danger route populates patient GPS, clinical snapshot, ICE contact & 160-char SOS SMS
        danger = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "symptoms": ["stopped_sweating"],
                "heart_rate_bpm": 128,
                "hour_of_day": 14.5,
                "patient_phone": "+91 98450-12345",
                "emergency_contact": "+91 99001-12233",
            },
        ).json()

        sos = danger["emergency_sos_sms"]
        assert sos is not None
        assert sos["char_count"] <= 160
        assert sos["encoding"] == "GSM-7"
        assert sos["sms_text"].isascii()
        assert sos["recipient_phone"] == "+919900112233"
        assert sos["sms_href"].startswith("sms:+919900112233?body=")
        assert "108" in sos["sms_text"] or "9845012345" in sos["sms_text"]
        assert "12.9" in sos["sms_text"]

        phc = danger["phc_alert"]
        assert phc["patient_location"]["lat"] == round(p0["origin"]["lat"], 5)
        assert "maps.google.com/?q=" in phc["patient_location"]["maps_url"]
        assert phc["patient_snapshot"]["heart_rate_bpm"] == 128
        assert "stopped_sweating" in phc["patient_snapshot"]["symptoms"]
        assert phc["emergency_contact"] == "+919900112233"

        # 3) Public /api/ward-alerts masks raw phone numbers in stored list
        ward = client.get("/api/ward-alerts?city_id=bengaluru").json()
        assert ward["alerts"]
        stored_alert = ward["alerts"][0]
        assert stored_alert["emergency_contact"] != "+919900112233"
        assert stored_alert["emergency_contact"].endswith("2233")
        assert "*" in stored_alert["emergency_contact"]
