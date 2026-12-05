"""Comprehensive QA test suite covering Elderly+Meds & Athlete Watch profiles, Family Alerts, Est. T_mrt, weather fallback, caching, and SSRF."""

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
        r_out = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 19.0760, "lon": 72.8777, "label": "Mumbai"},
                "destination": {"lat": 19.0800, "lon": 72.8800, "label": "Mumbai 2"},
            },
        )
        assert r_out.status_code == 400

        r_422 = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 200.0, "lon": 77.58, "label": "Invalid"},
                "destination": {"lat": 12.92, "lon": 77.59, "label": "Dest"},
            },
        )
        assert r_422.status_code == 422

        assert client.get("/api/health?city_id=atlantis").status_code == 404
        assert client.get("/api/metadata?city_id=atlantis").status_code == 404

        assert (
            client.post(
                "/api/pitstops/nonexistent_stop_999/report",
                json={"city_id": "bengaluru", "status": "unavailable"},
            ).status_code
            == 404
        )

        same = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": 12.9295, "lon": 77.5801, "label": "Same"},
                "destination": {"lat": 12.9295, "lon": 77.5801, "label": "Same"},
            },
        )
        assert same.status_code == 400


def test_elderly_meds_vs_athlete_watch_profiles():
    with TestClient(app) as client:
        meta = client.get("/api/metadata?city_id=bengaluru").json()
        profile_ids = [p["id"] for p in meta["profiles"]]
        assert profile_ids == ["elderly_cardiac", "athlete_runner"]
        p0 = meta["presets"][0]

        def run_prof(profile_id: str, meds: list[str], pre_dehyd: bool = False, hr: int | None = None):
            return client.post(
                "/api/route",
                json={
                    "city_id": "bengaluru",
                    "origin": p0["origin"],
                    "destination": p0["destination"],
                    "profile_id": profile_id,
                    "medications": meds,
                    "pre_dehydrated": pre_dehyd,
                    "heart_rate_bpm": hr,
                    "hour_of_day": 14.5,
                    "heatwave_mode": True,
                },
            ).json()

        r_athlete_normal = run_prof("athlete_runner", [], hr=145)
        r_elderly_nomed = run_prof("elderly_cardiac", [])
        r_bb_diu = run_prof("elderly_cardiac", ["beta_blockers", "diuretics"])
        r_bb_diu_dehyd = run_prof("elderly_cardiac", ["beta_blockers", "diuretics"], pre_dehyd=True)

        # Normal aerobic run at 145 bpm must NOT falsely abort to emergency triage
        assert r_athlete_normal["triage_override"] is False
        assert r_athlete_normal["clinical_profile"]["hr_severe_bpm"] == 175
        assert r_athlete_normal["clinical_profile"]["preferred_pitstops"][0] == "water_kiosk"

        # Elderly + meds needs pitstop rescue & escalates thermal load monotonically
        assert r_bb_diu["mode_used"] in ("pitstop_rescue", "double_pitstop_rescue")
        assert (
            r_elderly_nomed["routes"]["fastest_direct"]["peak_tcore_c"]
            <= r_bb_diu["routes"]["fastest_direct"]["peak_tcore_c"]
            <= r_bb_diu_dehyd["routes"]["fastest_direct"]["peak_tcore_c"]
        )
        assert r_bb_diu["travel_advisory"] is not None

        # Athlete critical HR >= 175 triggers emergency shelter triage + family alert
        r_athlete_crit = run_prof("athlete_runner", [], hr=178)
        assert r_athlete_crit["mode_used"] == "emergency_shelter_triage"
        assert r_athlete_crit["triage_override"] is True
        assert r_athlete_crit["emergency_reason"] == "severe_heart_rate"
        assert r_athlete_crit["family_alert"]["severity"] == "EMERGENCY_FAMILY_TRIAGE"


def test_emergency_symptoms_and_family_triage():
    with TestClient(app) as client:
        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]
        r = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {**p0["origin"], "label": "Jayanagar Metro"},
                "destination": {**p0["destination"], "label": "BMTC Hospital"},
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "symptoms": ["stopped_sweating", "dizziness"],
                "heart_rate_bpm": 124,
                "hour_of_day": 14.5,
                "heatwave_mode": True,
                "family_name": "Meera (Daughter)",
                "family_phone": "+91 99001-12233",
                "patient_phone": "+91 98450-12345",
            },
        )
        assert r.status_code == 200
        d = r.json()
        assert d["clinical_profile"]["safe_tcore_c"] == 37.9
        assert d["mode_used"] == "emergency_shelter_triage"
        assert d["triage_override"] is True
        assert len(d["selected_pitstops"]) == 1
        assert d["destination_snapped"]["node_id"] == int(d["selected_pitstops"][0]["node_id"])

        fam = d["family_alert"]
        assert fam is not None
        assert fam["severity"] == "EMERGENCY_FAMILY_TRIAGE"
        assert fam["family_member_name"] == "Meera (Daughter)"
        assert fam["family_phone"] == "+919900112233"
        assert fam["tel_href"] == "tel:+919900112233"
        assert "maps.google.com/?q=" in fam["patient_location"]["maps_url"]
        assert fam["nearest_safe_stop"]["name"] == d["selected_pitstops"][0]["name"]
        assert "Meera (Daughter)" in d["emergency_warning"]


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


def test_pitstop_blacklist_and_cache_invalidation():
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
                "/api/family-alerts/dispatch",
                json={"webhook_url": bad_url, "city_id": "bengaluru", "alert_payload": {"severity": "WATCH"}},
            )
            assert resp.status_code == 400, f"SSRF not blocked for {bad_url}"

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
        ahm_p0 = client.get("/api/metadata?city_id=ahmedabad").json()["presets"][0]
        r_switch = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": ahm_p0["origin"],
                "destination": ahm_p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": [],
            },
        )
        assert r_switch.status_code == 200
        assert r_switch.json()["city_id"] == "ahmedabad"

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

        loc_in = client.post(
            "/api/locate-and-predict",
            json={"lat": 12.9295, "lon": 77.5801, "label": "My GPS"},
        )
        assert loc_in.status_code == 200
        loc_data = loc_in.json()
        assert loc_data["city_id"] == "bengaluru"
        assert loc_data["live_area"] is False
        assert loc_data["destination"]["lat"] != loc_data["origin"]["lat"]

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
            assert client.get(f"/api/family-alerts?city_id={live_cid}").status_code == 200

            if lo["pitstops"]["features"]:
                pid = lo["pitstops"]["features"][0]["properties"]["id"]
                assert (
                    client.post(
                        f"/api/pitstops/{pid}/report",
                        json={"city_id": live_cid, "status": "unavailable"},
                    ).status_code
                    == 200
                )

        with patch("main.httpx.Client") as mock_geo:
            mock_geo.return_value.__enter__.return_value.get.side_effect = TimeoutError("Offline")
            geo = client.get("/api/geocode?q=Jayanagar")
            assert geo.status_code == 200
            assert geo.json()["offline"] is True


def test_family_auto_trigger_dedup_background_webhook_and_failures():
    import sqlite3
    from engine.family_store import DB_PATH

    with TestClient(app) as client:
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute("DELETE FROM family_alerts WHERE city_id = 'bengaluru'")
            conn.commit()

        assert (
            client.post(
                "/api/family-alerts/config",
                json={"webhook_url": "http://127.0.0.1:8080/hook", "auto_dispatch_enabled": True},
            ).status_code
            == 400
        )

        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]

        safe_res = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": [],
                "hour_of_day": 14.5,
            },
        ).json()
        assert safe_res["family_alert"] is None

        fake_dns = [(2, 1, 6, "", ("93.184.216.34", 443))]
        with (
            patch("main.socket.getaddrinfo", return_value=fake_dns),
            patch("main.httpx.Client") as mock_http,
        ):
            mock_http.return_value.__enter__.return_value.post.return_value.is_success = True
            mock_http.return_value.__enter__.return_value.post.return_value.status_code = 200

            cfg_resp = client.post(
                "/api/family-alerts/config",
                json={
                    "family_name": "Arjun (Son)",
                    "family_phone": "+919845099887",
                    "webhook_url": "https://ntfy.sh/thermalroute_family_qa",
                    "auto_dispatch_enabled": True,
                },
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
            assert r1["family_alert"] is not None
            assert r1["family_alert"]["family_member_name"] == "Arjun (Son)"
            assert r1["family_alert"]["dispatch_mode"] == "auto_family_webhook_queued"
            assert r1["family_alert"]["deduplicated"] is False
            assert mock_http.return_value.__enter__.return_value.post.called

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
            assert r2["family_alert"] is not None
            assert r2["family_alert"]["deduplicated"] is True
            assert r2["family_alert"]["dispatch_mode"] == "deduplicated_cooldown"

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
            assert r_triage.json()["family_alert"]["severity"] == "EMERGENCY_FAMILY_TRIAGE"
            assert "failed" in client.get("/api/family-alerts/config").json()["last_dispatch_status"].lower()

        client.post(
            "/api/family-alerts/config",
            json={"family_name": "", "family_phone": "", "webhook_url": "", "auto_dispatch_enabled": True},
        )


def test_hr_stress_emergency_reroute_seating_tmrt_and_sqlite_resilience():
    import sqlite3

    with TestClient(app) as client:
        p0 = client.get("/api/metadata?city_id=bengaluru").json()["presets"][0]

        stops = client.get("/api/pitstops?city_id=bengaluru").json()["features"]
        assert "has_seating" in stops[0]["properties"]
        assert "seating_label" in stops[0]["properties"]

        r3 = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "pitstop_minutes": 3.0,
            },
        ).json()
        r8 = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "pitstop_minutes": 8.0,
            },
        ).json()
        assert r3["stop_duration_min"] == 3.0
        assert r8["stop_duration_min"] == 8.0
        assert r8["selected_pitstops"][0]["cooling_drop_c"] > r3["selected_pitstops"][0]["cooling_drop_c"]

        fast_segs = r8["routes"]["fastest_direct"]["thermal_segments_geojson"]["features"]
        safe_segs = r8["routes"]["safe_route"]["thermal_segments_geojson"]["features"]
        assert len(fast_segs) > 0 and len(safe_segs) > 0
        env_temp = r8["environment"]["temperature_c"]
        assert all(f["properties"]["est_tmrt_c"] >= env_temp for f in fast_segs)
        assert r8["routes"]["safe_route"]["avg_tmrt_c"] <= r8["routes"]["fastest_direct"]["avg_tmrt_c"]

        s0_id = r3["selected_pitstops"][0]["id"]
        assert (
            client.post(
                f"/api/pitstops/{s0_id}/report",
                json={"city_id": "bengaluru", "status": "no_seats", "reason": "Full"},
            ).status_code
            == 200
        )
        r_seat = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
            },
        ).json()
        if r_seat["selected_pitstops"]:
            assert r_seat["selected_pitstops"][0]["id"] != s0_id
        client.post(f"/api/pitstops/{s0_id}/report", json={"city_id": "bengaluru", "status": "available"})

        # Elderly on Beta-Blockers triggers strict 120 bpm severe cardiac triage
        r_hr = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers"],
                "heart_rate_bpm": 124,
                "hour_of_day": 14.5,
            },
        ).json()
        assert r_hr["mode_used"] == "emergency_shelter_triage"
        assert r_hr["triage_override"] is True
        assert r_hr["emergency_reason"] == "severe_heart_rate"
        assert "124 bpm" in r_hr["emergency_warning"]
        assert r_hr["family_alert"]["severity"] == "EMERGENCY_FAMILY_TRIAGE"

        # SQLite write failure falls back to in-memory cleanly without HTTP 500
        with patch("engine.family_store.sqlite3.connect", side_effect=sqlite3.OperationalError("unable to open database file")):
            r_resilient = client.post(
                "/api/route",
                json={
                    "city_id": "bengaluru",
                    "origin": p0["origin"],
                    "destination": p0["destination"],
                    "profile_id": "elderly_cardiac",
                    "medications": ["beta_blockers", "diuretics", "anticholinergics_ssri", "insulin_carrier"],
                    "hour_of_day": 14.5,
                },
            )
            assert r_resilient.status_code == 200
            assert r_resilient.json()["family_alert"] is not None


def test_navigation_steps_maneuvers_junctions_roundabout_and_pitstop():
    import networkx as nx
    from engine.navigation import build_navigation_steps

    # 1. Verify synthetic multi-maneuver graph yields left/right/roundabout/crossing caution/arrive + pitstop
    g = nx.MultiDiGraph()
    # Path: 1 -> 2 (east), 2 -> 3 (south = right turn onto MG Road primary, plus junction degree=4),
    # 3 -> 4 -> 5 (roundabout exiting to north = left onto Park Street)
    g.add_node(1, y=12.9300, x=77.5800)
    g.add_node(2, y=12.9300, x=77.5815)
    g.add_node(3, y=12.9288, x=77.5815)
    g.add_node(4, y=12.9287, x=77.5818)
    g.add_node(5, y=12.9295, x=77.5820)
    # Extra branches at node 2 to make junction degree >= 4 with major road
    g.add_node(6, y=12.9308, x=77.5815)
    g.add_node(7, y=12.9300, x=77.5825)
    g.add_edge(1, 2, highway="residential", name="1st Cross")
    g.add_edge(2, 3, highway="primary", name="MG Road")
    g.add_edge(2, 6, highway="primary", name="MG Road")
    g.add_edge(2, 7, highway="residential", name="East Cross")
    g.add_edge(3, 4, highway="secondary", junction="roundabout")
    g.add_edge(4, 5, highway="footway", name="Park Street")

    leg1 = [
        {
            "u": 1,
            "v": 2,
            "street_name": "1st Cross",
            "raw_name": "1st Cross",
            "highway": "residential",
            "junction": "",
            "length_m": 160.0,
            "eff_shade": 0.4,
            "est_tmrt_c": 41.0,
            "edge_coords": [[77.5800, 12.9300], [77.5815, 12.9300]],
        },
        {
            "u": 2,
            "v": 3,
            "street_name": "MG Road",
            "raw_name": "MG Road",
            "highway": "primary",
            "junction": "",
            "length_m": 135.0,
            "eff_shade": 0.25,
            "est_tmrt_c": 46.0,
            "edge_coords": [[77.5815, 12.9300], [77.5815, 12.9288]],
        },
    ]
    leg2 = [
        {
            "u": 3,
            "v": 4,
            "street_name": "Roundabout",
            "raw_name": "",
            "highway": "secondary",
            "junction": "roundabout",
            "length_m": 35.0,
            "eff_shade": 0.3,
            "est_tmrt_c": 43.0,
            "edge_coords": [[77.5815, 12.9288], [77.5818, 12.9287]],
        },
        {
            "u": 4,
            "v": 5,
            "street_name": "Park Street",
            "raw_name": "Park Street",
            "highway": "footway",
            "junction": "",
            "length_m": 95.0,
            "eff_shade": 0.8,
            "est_tmrt_c": 37.0,
            "edge_coords": [[77.5818, 12.9287], [77.5820, 12.9295]],
        },
    ]
    pitstops = [{"id": "ps-1", "name": "Metro AC Concourse", "lat": 12.9288, "lon": 77.5815, "cooling_drop_c": 0.42}]
    steps = build_navigation_steps(g, [leg1, leg2], pitstops=pitstops, stop_duration_min=5.0, dest_label="Apollo Clinic")

    maneuvers = [s["maneuver_type"] for s in steps]
    assert maneuvers[0] == "DEPART"
    assert "TURN_RIGHT" in maneuvers
    assert "PITSTOP" in maneuvers
    assert "ROUNDABOUT" in maneuvers
    assert maneuvers[-1] == "ARRIVE"

    turn_right = next(s for s in steps if s["maneuver_type"] == "TURN_RIGHT")
    assert turn_right["road_name"] == "MG Road"
    assert turn_right["crosses_major_road"] is True
    assert turn_right["is_complex_junction"] is True
    assert turn_right["crossing_caution"]

    roundabout = next(s for s in steps if s["maneuver_type"] == "ROUNDABOUT")
    assert roundabout["roundabout_exit"] >= 1
    assert "exit" in roundabout["instruction"].lower()

    arrive = steps[-1]
    assert "Apollo Clinic" in arrive["instruction"]

    # 2. Verify live /api/route response includes full navigation_steps matching backend geometry
    with TestClient(app) as client:
        meta = client.get("/api/metadata?city_id=bengaluru&allow_live_fetch=false").json()
        p0 = meta["presets"][0]
        r = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
            },
        ).json()
        nav_steps = r.get("navigation_steps") or []
        assert len(nav_steps) >= 3
        assert nav_steps[0]["maneuver_type"] == "DEPART"
        assert nav_steps[-1]["maneuver_type"] == "ARRIVE"
        assert all(s.get("instruction") and s.get("start_location") for s in nav_steps)


def test_neural_tts_voices_catalog_normalization_and_fallback():
    from engine.tts_service import DEFAULT_NEURAL_VOICE_ID, normalize_tts_text

    assert "M.G. Road" in normalize_tts_text("Turn left onto MG Rd.")
    assert "degrees Celsius" in normalize_tts_text("Core temp 38.2°C")
    assert "air-conditioned" in normalize_tts_text("Stop at AC shelter")

    with TestClient(app) as client:
        catalog = client.get("/api/tts/voices")
        assert catalog.status_code == 200
        body = catalog.json()
        assert body["default_voice_id"] == DEFAULT_NEURAL_VOICE_ID
        assert any(v["locale"] == "en-IN" for v in body["voices"])

        # Mocking main.synthesize_neural_mp3 ensures offline/deterministic verification in sandbox
        with patch("main.synthesize_neural_mp3", return_value=b"ID3-FAKE-MP3-DATA"):
            resp = client.post(
                "/api/tts",
                json={"text": "Turn left in 150 metres onto MG Rd.", "voice_id": "en-IN-NeerjaExpressiveNeural", "rate": 0.98},
            )
            assert resp.status_code == 200
            assert resp.headers["content-type"] == "audio/mpeg"
            assert resp.content == b"ID3-FAKE-MP3-DATA"

        # If cloud TTS throws / offline, backend cleanly returns 503 so frontend falls back offline
        with patch("main.synthesize_neural_mp3", side_effect=RuntimeError("Offline")):
            err_resp = client.post("/api/tts", json={"text": "Turn left now"})
            assert err_resp.status_code == 503


def test_sos_trigger_idempotency_validation_webhook_and_facilities():
    import uuid
    from unittest.mock import MagicMock

    ok_id = f"sos-test-ok-{uuid.uuid4().hex[:8]}"
    fail_id = f"sos-test-fail-{uuid.uuid4().hex[:8]}"

    with TestClient(app) as client:
        # 1. Verified emergency facilities lookup returns existing GeoJSON medical/AC shelters with distance_m
        fac = client.get("/api/emergency-facilities?city_id=bengaluru&lat=12.9295&lon=77.5801&limit=4")
        assert fac.status_code == 200
        fac_body = fac.json()
        assert fac_body["verified_source"] is True
        assert len(fac_body["facilities"]) >= 1
        assert all("distance_m" in f and "maps_url" in f for f in fac_body["facilities"])

        # 2. Missing emergency contact phone is rejected with HTTP 400
        bad_sos = client.post(
            "/api/sos/trigger",
            json={
                "incident_id": "sos-test-bad-1",
                "city_id": "bengaluru",
                "emergency_contact_name": "Anita",
                "emergency_contact_phone": "12",
            },
        )
        assert bad_sos.status_code == 400

        # 3. With a valid webhook configured returning HTTP 200 -> ALERT_SENT + idempotent dedup
        mock_cfg = {
            "webhook_url": "https://ntfy.sh/thermal-sos-test",
            "auto_dispatch_enabled": True,
            "family_name": "Anita Rao",
            "family_phone": "+919876543210",
        }
        mock_resp = MagicMock(is_success=True, status_code=200)
        with (
            patch("main.get_family_alert_config", return_value=mock_cfg),
            patch("main._validate_public_webhook_url", side_effect=lambda u: u),
            patch("main._post_sos_webhook", return_value=mock_resp) as mock_post,
        ):
            ok_payload = {
                "incident_id": ok_id,
                "city_id": "bengaluru",
                "user_name": "Ramesh Rao",
                "emergency_contact_name": "Anita Rao",
                "emergency_contact_phone": "+919876543210",
                "emergency_contact_relationship": "Spouse",
                "share_location_allowed": True,
                "trigger_type": "automatic_timeout",
                "alert_reason": "Sustained elevated HR + critical proxy heat load",
                "thermal_risk_level": "CRITICAL",
                "estimated_proxy_temp_c": 38.4,
                "location": {"lat": 12.9295, "lon": 77.5801, "label": "Jayanagar", "is_last_known": False},
                "heart_rate": {"bpm": 126, "source": "ble_sensor", "reliable": True, "sensor_name": "Garmin"},
            }
            r1 = client.post("/api/sos/trigger", json=ok_payload)
            assert r1.status_code == 200
            b1 = r1.json()
            assert b1["status"] == "ALERT_SENT"
            assert b1["delivered"] is True
            assert b1["duplicate_prevented"] is False
            assert "THERMAL EMERGENCY ALERT" in b1["alert_message"]
            assert "https://maps.google.com/?q=12.92950,77.58010" in b1["alert_message"]
            assert mock_post.call_count == 1

            # Re-sending exact same incident_id must prevent duplicate dispatch
            r2 = client.post("/api/sos/trigger", json=ok_payload)
            assert r2.status_code == 200
            assert r2.json()["duplicate_prevented"] is True
            assert mock_post.call_count == 1

        # 4. Webhook error cleanly returns ALERT_FAILED (never falsely reports sent)
        with (
            patch("main.get_family_alert_config", return_value=mock_cfg),
            patch("main._validate_public_webhook_url", side_effect=lambda u: u),
            patch("main._post_sos_webhook", side_effect=RuntimeError("Webhook unreachable")),
        ):
            r_fail = client.post(
                "/api/sos/trigger",
                json={
                    "incident_id": fail_id,
                    "city_id": "bengaluru",
                    "user_name": "Ramesh Rao",
                    "emergency_contact_name": "Anita Rao",
                    "emergency_contact_phone": "+919876543210",
                    "trigger_type": "manual_sos",
                },
            )
            assert r_fail.status_code == 200
            assert r_fail.json()["status"] == "ALERT_FAILED"
            assert r_fail.json()["delivered"] is False


def test_elderly_mid_route_emergency_reroute_next_shelter_and_live_gps_sos():
    import uuid
    from unittest.mock import MagicMock

    with TestClient(app) as client:
        meta = client.get("/api/metadata?city_id=bengaluru").json()
        p0 = meta["presets"][0]

        # 1) Start safest pitstop-protected route for elderly beta-blocker/diuretic patient
        safe_res = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": p0["origin"],
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
                "family_name": "Kiran Rao",
                "family_phone": "+919845011223",
            },
        ).json()
        assert safe_res["mode_used"] in ("pitstop_rescue", "double_pitstop_rescue")
        coords = safe_res["routes"]["safe_route"]["coords"]
        assert len(coords) >= 4
        mid_lon, mid_lat = coords[len(coords) // 2]

        # 2) Mid-walk emergency on safest route (tachycardia 124 bpm on beta-blockers + dizziness)
        triage_res = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": mid_lat, "lon": mid_lon, "label": "Live Walker GPS"},
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "heart_rate_bpm": 124,
                "symptoms": ["dizziness"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
                "family_name": "Kiran Rao",
                "family_phone": "+919845011223",
            },
        ).json()
        assert triage_res["mode_used"] == "emergency_shelter_triage"
        assert triage_res["triage_override"] is True
        assert len(triage_res["selected_pitstops"]) == 1
        first_shelter = triage_res["selected_pitstops"][0]
        assert triage_res["navigation_steps"][-1]["maneuver_type"] in ("ARRIVE", "PITSTOP")
        assert triage_res["family_alert"]["severity"] == "EMERGENCY_FAMILY_TRIAGE"
        assert triage_res["family_alert"]["patient_location"]["lat"] == round(mid_lat, 5)
        assert triage_res["family_alert"]["nearest_safe_stop"]["name"] == first_shelter["name"]

        # 3) If nearest triage shelter is full/closed ('no_seats'), emergency triage reroutes to the NEXT shelter cleanly
        assert (
            client.post(
                f"/api/pitstops/{first_shelter['id']}/report",
                json={"city_id": "bengaluru", "status": "no_seats", "reason": "Triage bay full"},
            ).status_code
            == 200
        )
        triage_next = client.post(
            "/api/route",
            json={
                "city_id": "bengaluru",
                "origin": {"lat": mid_lat, "lon": mid_lon, "label": "Live Walker GPS"},
                "destination": p0["destination"],
                "profile_id": "elderly_cardiac",
                "medications": ["beta_blockers", "diuretics"],
                "heart_rate_bpm": 124,
                "symptoms": ["dizziness"],
                "hour_of_day": 14.5,
                "heatwave_mode": True,
            },
        ).json()
        assert triage_next["mode_used"] == "emergency_shelter_triage"
        assert triage_next["selected_pitstops"][0]["id"] != first_shelter["id"]
        client.post(
            f"/api/pitstops/{first_shelter['id']}/report",
            json={"city_id": "bengaluru", "status": "available"},
        )

        # 4) Verify live mid-route coordinates reach emergency SOS dispatch & Closest Family Webhook
        mock_cfg = {
            "webhook_url": "https://ntfy.sh/thermal-elderly-sos",
            "auto_dispatch_enabled": True,
            "family_name": "Kiran Rao",
            "family_phone": "+919845011223",
        }
        mock_resp = MagicMock(is_success=True, status_code=200)
        with (
            patch("main.get_family_alert_config", return_value=mock_cfg),
            patch("main._validate_public_webhook_url", side_effect=lambda u: u),
            patch("main._post_sos_webhook", return_value=mock_resp),
        ):
            sos_resp = client.post(
                "/api/sos/trigger",
                json={
                    "incident_id": f"mid-walk-{uuid.uuid4().hex[:8]}",
                    "city_id": "bengaluru",
                    "user_name": "Lakshmi (Elderly)",
                    "emergency_contact_name": "Kiran Rao",
                    "emergency_contact_phone": "+919845011223",
                    "share_location_allowed": True,
                    "trigger_type": "automatic_timeout",
                    "alert_reason": "Safest-route emergency reroute triggered",
                    "thermal_risk_level": "CRITICAL",
                    "estimated_proxy_temp_c": 38.3,
                    "location": {"lat": mid_lat, "lon": mid_lon, "label": "Live Walker GPS", "is_last_known": False},
                    "heart_rate": {"bpm": 124, "source": "ble_sensor", "reliable": True, "sensor_name": "Pixel Watch"},
                },
            )
            assert sos_resp.status_code == 200
            body = sos_resp.json()
            assert body["status"] == "ALERT_SENT"
            assert body["delivered"] is True
            assert f"{mid_lat:.5f},{mid_lon:.5f}" in body["maps_url"]




