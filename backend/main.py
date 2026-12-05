"""FastAPI backend for Medication-Aware Human Thermal-Battery & Pitstop Routing."""

from __future__ import annotations

import hmac
import ipaddress
import json
import os
import socket
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
import osmnx as ox
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from engine.cache import RouteLRUCache
from engine.live_area import get_live_area_by_id, get_or_build_live_area, predict_destination_near
from engine.phc_store import (
    delete_corridor,
    get_phc_webhook_config,
    get_unavailable_pitstops,
    init_db,
    list_corridors,
    list_phc_alerts,
    record_phc_alert,
    save_corridor,
    set_last_dispatch_status,
    set_phc_webhook_config,
    set_pitstop_status,
)
from engine.pitstop_router import MAX_COVERAGE_RADIUS_M, _haversine_m, route_thermal_battery
from engine.sms_compiler import build_phc_surge_alert, compile_2g_sms, compile_emergency_sos_sms, sanitize_phone
from engine.sms_inbound import (
    build_landmark_index,
    check_sender_rate_limit,
    format_sms_reply,
    hash_sender,
    parse_inbound_command,
    pop_pending_disambiguation,
    resolve_place_candidates,
    save_pending_disambiguation,
)
from engine.thermal_model import load_clinical_catalog, resolve_clinical_profile
from engine.weather import get_environmental_state

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
FRONTEND_DIST = BASE_DIR.parent / "frontend" / "dist"
PRESETS_PATH = DATA_DIR / "presets.json"

CITY_DEFS = {
    "bengaluru": {
        "id": "bengaluru",
        "label": "Bengaluru (Jayanagar / Lalbagh)",
        "center": (12.9308, 77.5838),
        "graph_path": DATA_DIR / "bengaluru_walk.graphml",
        "pitstops_path": DATA_DIR / "cooling_pitstops.geojson",
    },
    "ahmedabad": {
        "id": "ahmedabad",
        "label": "Ahmedabad (Navrangpura / Civil)",
        "center": (23.0365, 72.5700),
        "graph_path": DATA_DIR / "ahmedabad_walk.graphml",
        "pitstops_path": DATA_DIR / "ahmedabad_pitstops.geojson",
    },
}

STATE: dict[str, Any] = {
    "cities": {},
    "presets_by_city": {},
    "route_cache": RouteLRUCache(max_size=512, ttl_seconds=900),
}


def _compute_static_bottlenecks(G: Any) -> list[dict[str, Any]]:
    """Identify top exposed 100m-scale street blocks for municipal tree/water-kiosk ROI."""
    seen: set[str] = set()
    candidates: list[dict[str, Any]] = []
    for u, _, data in G.edges(data=True):
        shade = float(data.get("shade_score", 0.3))
        length_m = float(data.get("length", 40.0))
        name = str(data.get("street_name", "Unnamed Road"))
        hw = str(data.get("highway_clean", "road"))
        if length_m < 45.0 or shade > 0.22 or "Lane" in name or name in seen:
            continue
        seen.add(name)
        u_node = G.nodes[u]
        candidates.append(
            {
                "street_name": name,
                "highway": hw,
                "segment_length_m": round(length_m),
                "shade_pct": round(shade * 100),
                "recommended_action": "Plant 8 avenue trees + 1 BBMP/AMC water kiosk"
                if shade < 0.14
                else "Install shaded bus/pedestrian canopy",
                "est_tcore_reduction_c": round(0.35 + (0.25 - shade), 2),
                "lat": round(float(u_node["y"]), 6),
                "lon": round(float(u_node["x"]), 6),
            }
        )
    candidates.sort(key=lambda item: (item["shade_pct"], -item["segment_length_m"]))
    return candidates[:5]


def _get_city(city_id: str) -> dict[str, Any]:
    city = STATE["cities"].get(city_id) or get_live_area_by_id(city_id)
    if city is None:
        raise HTTPException(
            status_code=404,
            detail=f"Unknown city_id '{city_id}'. Available: {list(STATE['cities'].keys())}",
        )
    return city


def _resolve_area_for_points(
    req_city_id: str,
    orig: tuple[float, float],
    dest: tuple[float, float],
    allow_live_fetch: bool = False,
) -> tuple[dict[str, Any], bool]:
    """Return (city_or_live_bundle, is_live_area) covering both endpoints."""
    selected = _get_city(req_city_id)
    if (
        _haversine_m(*orig, *selected["center"]) <= selected.get("radius_m", MAX_COVERAGE_RADIUS_M)
        and _haversine_m(*dest, *selected["center"]) <= selected.get("radius_m", MAX_COVERAGE_RADIUS_M)
    ):
        return selected, req_city_id.startswith("live_")

    # Auto-switch if points fall inside any other pre-cached city
    for city in STATE["cities"].values():
        if (
            _haversine_m(*orig, *city["center"]) <= MAX_COVERAGE_RADIUS_M
            and _haversine_m(*dest, *city["center"]) <= MAX_COVERAGE_RADIUS_M
        ):
            return city, False

    if not allow_live_fetch:
        return selected, False

    walk_span = _haversine_m(*orig, *dest)
    if walk_span > 6000.0:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Start and destination are {walk_span / 1000:.1f} km apart (max 6 km walking corridor). "
                "Pick a closer destination or tap 'My GPS' to auto-predict a nearby corridor."
            ),
        )

    try:
        live_bundle = get_or_build_live_area([orig, dest])
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return live_bundle, True


def _validate_public_webhook_url(raw_url: str) -> str:
    """Reject non-HTTP(S), loopback, private, and link-local (cloud metadata) targets to prevent SSRF."""
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Webhook URL must be a valid http:// or https:// URL.")
    host = parsed.hostname.lower()
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local"):
        raise HTTPException(status_code=400, detail="Localhost and internal .local webhook targets are blocked.")
    try:
        addr_infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80))
    except socket.gaierror as exc:
        raise HTTPException(status_code=400, detail=f"Webhook hostname could not be resolved: {exc}") from exc
    for info in addr_infos:
        ip_str = info[4][0]
        ip_obj = ipaddress.ip_address(ip_str)
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise HTTPException(
                status_code=400,
                detail=f"Private, loopback, or link-local webhook IP ({ip_str}) is blocked for security.",
            )
    return url


@asynccontextmanager
async def lifespan(_: FastAPI):
    presets_raw = json.loads(PRESETS_PATH.read_text(encoding="utf-8"))
    STATE["presets_by_city"] = presets_raw

    for cid, cdef in CITY_DEFS.items():
        if cdef["graph_path"].exists() and cdef["pitstops_path"].exists():
            G = ox.load_graphml(cdef["graph_path"])
            pitstops_fc = json.loads(cdef["pitstops_path"].read_text(encoding="utf-8"))
            STATE["cities"][cid] = {
                "id": cid,
                "label": cdef["label"],
                "center": cdef["center"],
                "graph": G,
                "pitstops_fc": pitstops_fc,
                "bottlenecks": _compute_static_bottlenecks(G),
            }

    if not STATE["cities"]:
        raise RuntimeError(f"No cached city graphs found in {DATA_DIR}. Run scripts/build_cache.py first.")

    STATE["landmarks"] = build_landmark_index(STATE["presets_by_city"], STATE["cities"])

    bn_city = _get_city("bengaluru")
    seed_alert = {
        "city_id": "bengaluru",
        "severity": "WATCH",
        "ward": "Ward 168 - Jayanagar East / Siddapura",
        "nearest_phc": "Jayanagar Urban PHC & Jayadeva Heat Desk",
        "ambient_c": 40.2,
        "profile": "Elderly Cardiac (Beta-Blockers + Diuretics)",
        "unmitigated_peak_c": 38.7,
        "mitigated_peak_c": 38.0,
        "bottleneck_street": bn_city["bottlenecks"][0]["street_name"] if bn_city["bottlenecks"] else "Outer Ring Road",
        "bottleneck_shade_pct": bn_city["bottlenecks"][0]["shade_pct"] if bn_city["bottlenecks"] else 10,
        "recommended_phc_prep": "ORS stock verified; 2G SMS gateway active",
        "wire_bytes": 114,
        "timestamp_ist": "Pre-seeded Watch",
    }
    init_db(seed_alert=seed_alert)
    yield


app = FastAPI(
    title="Thermal-Battery Pitstop Router API",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def add_process_time_header(request: Request, call_next):
    t0 = time.perf_counter()
    response = await call_next(request)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    response.headers["X-Process-Time-Ms"] = f"{elapsed_ms:.1f}"
    return response


class LatLon(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    label: str = Field(default="Pin", max_length=60)


class RouteRequest(BaseModel):
    city_id: str = Field(default="bengaluru")
    origin: LatLon
    destination: LatLon
    profile_id: str = Field(default="healthy_adult")
    medications: list[str] | None = Field(default=None)
    pre_dehydrated: bool = Field(default=False)
    heart_rate_bpm: int | None = Field(default=None, ge=40, le=220)
    symptoms: list[str] | None = Field(default=None)
    hour_of_day: float = Field(default=14.5, ge=0.0, le=23.75)
    heatwave_mode: bool = Field(default=True)
    allow_live_fetch: bool = Field(default=False)
    patient_phone: str = Field(default="", max_length=24)
    emergency_contact: str = Field(default="", max_length=24)


class LocateRequest(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    label: str = Field(default="My GPS", max_length=60)
    hour_of_day: float = Field(default=14.5, ge=0.0, le=23.75)
    heatwave_mode: bool = Field(default=True)


class CorridorCreateRequest(BaseModel):
    city_id: str = Field(default="bengaluru")
    name: str = Field(..., min_length=2, max_length=60)
    subtitle: str = Field(default="Saved custom walking corridor", max_length=140)
    origin: LatLon
    destination: LatLon
    recommended_hour: float = Field(default=14.5, ge=6.0, le=20.0)


class PitstopReportRequest(BaseModel):
    city_id: str = Field(default="bengaluru")
    status: str = Field(default="unavailable")
    reason: str = Field(default="Reported closed / water empty", max_length=80)


class WebhookDispatchRequest(BaseModel):
    webhook_url: str = Field(..., min_length=8, max_length=300)
    city_id: str = Field(default="bengaluru")
    alert_payload: dict[str, Any]


class PhcWebhookConfigRequest(BaseModel):
    webhook_url: str = Field(default="", max_length=300)
    auto_dispatch_enabled: bool = Field(default=True)


class InboundSmsRequest(BaseModel):
    sender: str = Field(default="demo_2g_phone", max_length=64)
    body: str = Field(..., min_length=1, max_length=240)
    city_id: str | None = Field(default=None)
    hour_of_day: float = Field(default=14.5, ge=0.0, le=23.75)
    heatwave_mode: bool = Field(default=True)


@app.get("/api/health")
def health(city_id: str = "bengaluru") -> dict[str, Any]:
    city = _get_city(city_id)
    G = city["graph"]
    return {
        "status": "ok",
        "active_city": city["id"],
        "cities_loaded": list(STATE["cities"].keys()),
        "graph_nodes": G.number_of_nodes(),
        "graph_edges": G.number_of_edges(),
        "pitstops_cached": len(city["pitstops_fc"]["features"]),
        "route_cache": STATE["route_cache"].stats(),
    }


@app.get("/api/metadata")
def metadata(
    city_id: str = "bengaluru",
    hour_of_day: float = 14.5,
    heatwave_mode: bool = True,
) -> dict[str, Any]:
    city = _get_city(city_id)
    cid = city["id"]
    catalog = load_clinical_catalog()
    env = get_environmental_state(hour_of_day=hour_of_day, heatwave_mode=heatwave_mode, city_id=cid)
    return {
        "cities": [
            {"id": c["id"], "label": c["label"], "center": {"lat": c["center"][0], "lon": c["center"][1]}}
            for c in STATE["cities"].values()
        ],
        "active_city": cid,
        "profiles": catalog["profiles"],
        "medications": catalog["medications"],
        "presets": STATE["presets_by_city"].get(cid, []),
        "custom_corridors": list_corridors(cid),
        "environment": env,
    }


@app.get("/api/pitstops")
def get_pitstops(city_id: str = "bengaluru") -> dict[str, Any]:
    city = _get_city(city_id)
    unavailable = get_unavailable_pitstops(city["id"])
    features = []
    for feat in city["pitstops_fc"]["features"]:
        pid = feat["properties"]["id"]
        status_info = unavailable.get(pid)
        props = {
            **feat["properties"],
            "status": status_info["status"] if status_info else "available",
            "unavailable_reason": status_info["reason"] if status_info else "",
        }
        features.append({**feat, "properties": props})
    return {"type": "FeatureCollection", "features": features}


@app.post("/api/pitstops/{pitstop_id}/report")
def report_pitstop(pitstop_id: str, req: PitstopReportRequest) -> dict[str, Any]:
    city = _get_city(req.city_id)
    valid_ids = {f["properties"]["id"] for f in city["pitstops_fc"]["features"]}
    if pitstop_id not in valid_ids:
        raise HTTPException(status_code=404, detail=f"Pitstop '{pitstop_id}' not found in '{city['id']}'.")
    res = set_pitstop_status(pitstop_id, city["id"], req.status, req.reason)
    STATE["route_cache"].clear()
    return res


@app.get("/api/corridors")
def get_corridors(city_id: str = "bengaluru") -> dict[str, Any]:
    return {"corridors": list_corridors(city_id)}


@app.post("/api/corridors")
def create_corridor(req: CorridorCreateRequest) -> dict[str, Any]:
    corridor = {
        "id": f"custom_{int(time.time() * 1000)}",
        "city_id": req.city_id,
        "name": req.name.strip(),
        "subtitle": req.subtitle.strip(),
        "origin": req.origin.model_dump(),
        "destination": req.destination.model_dump(),
        "recommended_hour": req.recommended_hour,
    }
    return save_corridor(corridor)


@app.delete("/api/corridors/{corridor_id}")
def remove_corridor(corridor_id: str) -> dict[str, Any]:
    deleted = delete_corridor(corridor_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Corridor not found")
    return {"deleted": True, "id": corridor_id}


@app.get("/api/geocode")
def geocode_place(
    q: str,
    lat: float | None = None,
    lon: float | None = None,
) -> dict[str, Any]:
    """Search any neighborhood landmark or street address via OpenStreetMap Nominatim."""
    query = q.strip()
    if len(query) < 2:
        return {"results": []}
    params: dict[str, Any] = {"q": query, "format": "json", "limit": 5, "addressdetails": 1}
    if lat is not None and lon is not None:
        params["viewbox"] = f"{lon - 0.12},{lat + 0.12},{lon + 0.12},{lat - 0.12}"
        params["bounded"] = 0
    try:
        with httpx.Client(timeout=4.0, headers={"User-Agent": "ThermalRoute/1.0"}) as client:
            resp = client.get("https://nominatim.openstreetmap.org/search", params=params)
            resp.raise_for_status()
            rows = resp.json()
        results = []
        for row in rows:
            display = str(row.get("display_name", ""))
            short = display.split(",")[0].strip() or query
            results.append(
                {
                    "label": short[:45],
                    "full_name": display,
                    "lat": round(float(row["lat"]), 6),
                    "lon": round(float(row["lon"]), 6),
                }
            )
        return {"results": results, "offline": False}
    except Exception:
        return {"results": [], "offline": True}


@app.post("/api/locate-and-predict")
def locate_and_predict(req: LocateRequest) -> dict[str, Any]:
    """Locate the user anywhere, load real local streets & cooling stops, and auto-predict a destination."""
    pt = (req.lat, req.lon)
    matched_city: dict[str, Any] | None = None
    is_live = False

    for city in STATE["cities"].values():
        if _haversine_m(*pt, *city["center"]) <= MAX_COVERAGE_RADIUS_M:
            matched_city = city
            break

    if matched_city is None:
        try:
            matched_city = get_or_build_live_area([pt])
            is_live = True
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        dest = predict_destination_near(matched_city["graph"], matched_city["pitstops_fc"], req.lat, req.lon)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    env = get_environmental_state(
        hour_of_day=req.hour_of_day,
        heatwave_mode=req.heatwave_mode,
        city_id=matched_city["id"] if not is_live else "bengaluru",
        lat=req.lat,
        lon=req.lon,
    )
    unavailable = get_unavailable_pitstops(matched_city["id"])
    features = []
    for feat in matched_city["pitstops_fc"]["features"]:
        pid = feat["properties"]["id"]
        st = unavailable.get(pid)
        props = {
            **feat["properties"],
            "status": st["status"] if st else "available",
            "unavailable_reason": st["reason"] if st else "",
        }
        features.append({**feat, "properties": props})

    return {
        "city_id": matched_city["id"],
        "live_area": is_live,
        "origin": {"lat": round(req.lat, 6), "lon": round(req.lon, 6), "label": req.label},
        "destination": dest,
        "pitstops": {"type": "FeatureCollection", "features": features},
        "environment": env,
    }


@app.post("/api/route")
def calculate_route(req: RouteRequest, background_tasks: BackgroundTasks) -> dict[str, Any]:
    area, is_live_area = _resolve_area_for_points(
        req.city_id,
        (req.origin.lat, req.origin.lon),
        (req.destination.lat, req.destination.lon),
        allow_live_fetch=req.allow_live_fetch,
    )
    cid = area["id"]
    G = area["graph"]
    pitstops = area["pitstops_fc"]["features"]
    cache: RouteLRUCache = STATE["route_cache"]
    unavailable = set(get_unavailable_pitstops(cid).keys())

    profile = resolve_clinical_profile(
        req.profile_id,
        req.medications,
        pre_dehydrated=req.pre_dehydrated,
        heart_rate_bpm=req.heart_rate_bpm,
        symptoms=req.symptoms,
    )
    env = get_environmental_state(
        hour_of_day=req.hour_of_day,
        heatwave_mode=req.heatwave_mode,
        city_id=cid if not is_live_area else "bengaluru",
        lat=req.origin.lat,
        lon=req.origin.lon,
    )

    sym_key = ",".join(sorted(profile.symptoms))
    contact_hash = hash_sender(f"{sanitize_phone(req.patient_phone)}|{sanitize_phone(req.emergency_contact)}")
    cache_key = cache.make_key(
        req.origin.lat,
        req.origin.lon,
        req.destination.lat,
        req.destination.lon,
        f"{cid}:{profile.profile_id}:d{int(req.pre_dehydrated)}:hr{req.heart_rate_bpm or 0}:{sym_key}:u{len(unavailable)}:c{contact_hash[:6]}",
        list(profile.medications),
        req.hour_of_day,
        req.heatwave_mode,
    )
    cached = cache.get(cache_key)
    if cached is not None:
        return {**cached, "cache_hit": True}

    try:
        routed = route_thermal_battery(
            G=G,
            pitstops=pitstops,
            origin=(req.origin.lat, req.origin.lon),
            destination=(req.destination.lat, req.destination.lon),
            env=env,
            profile=profile,
            coverage_center=area["center"],
            coverage_radius_m=float(area.get("radius_m", MAX_COVERAGE_RADIUS_M)),
            unavailable_pitstop_ids=unavailable,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    sms = compile_2g_sms(routed, origin_label=req.origin.label, dest_label=req.destination.label)
    patient_orig_dict = {"lat": req.origin.lat, "lon": req.origin.lon, "label": req.origin.label}
    is_danger = bool(
        routed["fastest_direct"]["breached"]
        or routed["thermal_desert"]
        or routed.get("triage_override")
    )
    emergency_sos_sms = (
        compile_emergency_sos_sms(
            routed,
            origin_label=req.origin.label,
            clinical_profile=profile,
            patient_origin=patient_orig_dict,
            patient_phone=req.patient_phone,
            emergency_contact=req.emergency_contact,
        )
        if is_danger
        else None
    )
    phc_alert = build_phc_surge_alert(
        routed,
        env,
        profile.profile_label,
        profile_id=profile.profile_id,
        city_id=cid,
        pitstops=pitstops,
        patient_origin=patient_orig_dict,
        clinical_profile=profile,
        patient_phone=req.patient_phone,
        emergency_contact=req.emergency_contact,
    )

    if phc_alert is not None:
        is_new_alert, saved_alert = record_phc_alert(phc_alert)
        phc_alert["deduplicated"] = not is_new_alert

        cfg = get_phc_webhook_config()
        target_hook = cfg["webhook_url"] or os.environ.get("PHC_WEBHOOK_URL", "").strip()
        should_send = bool(
            cfg["auto_dispatch_enabled"]
            and target_hook
            and (is_new_alert or phc_alert["severity"] == "ACUTE_HEATSTROKE_TRIAGE")
        )
        if should_send:
            try:
                valid_hook = _validate_public_webhook_url(target_hook)
                background_tasks.add_task(_run_auto_webhook_dispatch, valid_hook, cid, saved_alert)
                phc_alert["dispatch_mode"] = "auto_webhook_queued"
            except HTTPException:
                phc_alert["dispatch_mode"] = "auto_ward_queue"
        else:
            phc_alert["dispatch_mode"] = "auto_ward_queue" if is_new_alert else "deduplicated_cooldown"

    def _to_geojson_line(tel: dict[str, Any], role: str) -> dict[str, Any]:
        return {
            "type": "Feature",
            "geometry": {"type": "LineString", "coordinates": tel["coords"]},
            "properties": {
                "role": role,
                "distance_m": tel["distance_m"],
                "duration_min": tel["duration_min"],
                "peak_tcore_c": tel["peak_tcore_c"],
                "breached": tel["breached"],
            },
        }

    emergency_warning: str | None = None
    if "stopped_sweating" in profile.symptoms or "dizziness" in profile.symptoms:
        shelter_name = routed["selected_pitstops"][0]["name"] if routed["selected_pitstops"] else "nearest AC shelter"
        if routed.get("triage_override"):
            emergency_warning = (
                f"URGENT HEATSTROKE TRIAGE: Acute symptoms reported. Original destination cancelled — "
                f"routed directly to nearest AC/medical shelter ({shelter_name}). Stop walking if dizzy & call 108."
            )
        else:
            emergency_warning = (
                "URGENT: Acute heat-exhaustion symptoms reported (dizziness / stopped sweating). "
                "Stop walking immediately, move into AC shade, hydrate if alert, and call 108 or visit the nearest PHC."
            )
    elif routed["thermal_desert"]:
        emergency_warning = (
            "THERMAL DESERT: Even with cooling stops, predicted T_core exceeds your clinical ceiling. "
            "Delay travel until cooler hours or arrange shaded/AC transport."
        )

    travel_advisory: str | None = None
    if emergency_warning is None and env["temperature_c"] >= 40.0 and (
        profile.requires_ac or profile.cooling_efficiency < 0.85
    ):
        travel_advisory = (
            "PREVENTIVE ADVISORY: High midday heat for a vulnerable clinical profile. "
            "Postpone non-essential outdoor trips between 12:00-16:00 IST; if clinic/transit/work travel is unavoidable, strictly take the 5-min AC pitstop."
        )

    payload = {
        "cache_hit": False,
        "city_id": cid,
        "live_area": is_live_area,
        "pitstops_geojson": area["pitstops_fc"] if is_live_area else None,
        "clinical_disclaimer": (
            "Physiological proxy grounded in CDC/NDMA heat-medication guidance—not a certified medical device "
            "and does not model unlisted prescriptions."
        ),
        "emergency_warning": emergency_warning,
        "travel_advisory": travel_advisory,
        "triage_override": routed.get("triage_override", False),
        "environment": env,
        "clinical_profile": {
            "profile_id": profile.profile_id,
            "profile_label": profile.profile_label,
            "medications": list(profile.medications),
            "medication_names": list(profile.medication_names),
            "cooling_efficiency": profile.cooling_efficiency,
            "safe_tcore_c": profile.safe_tcore_c,
            "walk_speed_mps": profile.walk_speed_mps,
            "dehydration_multiplier": profile.dehydration_multiplier,
            "insulin_carrier": profile.insulin_carrier,
            "pre_dehydrated": profile.pre_dehydrated,
            "heart_rate_bpm": profile.heart_rate_bpm,
            "symptoms": list(profile.symptoms),
            "start_tcore_c": profile.start_tcore_c,
            "preferred_pitstops": list(profile.preferred_pitstops),
            "requires_ac": profile.requires_ac,
            "mechanisms": list(profile.mechanisms),
        },
        "mode_used": routed["mode_used"],
        "thermal_desert": routed["thermal_desert"],
        "selected_pitstops": routed["selected_pitstops"],
        "turn_steps": routed["turn_steps"],
        "origin_snapped": routed["origin_snapped"],
        "destination_snapped": routed["destination_snapped"],
        "routes": {
            "fastest_direct": {
                **routed["fastest_direct"],
                "geojson": _to_geojson_line(routed["fastest_direct"], "fastest_direct"),
            },
            "coolest_direct": {
                **routed["coolest_direct"],
                "geojson": _to_geojson_line(routed["coolest_direct"], "coolest_direct"),
            },
            "safe_route": {
                **routed["safe_route"],
                "geojson": _to_geojson_line(routed["safe_route"], "safe_route"),
            },
        },
        "sms": sms,
        "emergency_sos_sms": emergency_sos_sms,
        "phc_alert": phc_alert,
    }
    cache.set(cache_key, payload)
    return payload


def _post_phc_webhook(url: str, city_id: str, alert_payload: dict[str, Any]) -> dict[str, Any]:
    loc = alert_payload.get("patient_location") or {}
    snap = alert_payload.get("patient_snapshot") or {}
    meds_str = ", ".join(snap.get("medications") or []) or "None"
    sym_str = ", ".join(snap.get("symptoms") or []) or "None"
    hr_str = f"{snap['heart_rate_bpm']} bpm" if snap.get("heart_rate_bpm") else "N/A"
    callback = alert_payload.get("emergency_contact") or alert_payload.get("patient_phone") or "Not provided"
    loc_line = (
        f"Loc: {loc.get('label', 'GPS')} ({loc.get('lat', '?')}, {loc.get('lon', '?')}) {loc.get('maps_url', '')}"
        if loc
        else "Loc: N/A"
    )

    summary = (
        f"[PHC HEAT SURGE - {city_id.upper()}] "
        f"{alert_payload.get('severity', 'ALERT')}: "
        f"{alert_payload.get('profile', 'Vulnerable Walker')} | "
        f"{loc_line} | Meds: {meds_str} | HR: {hr_str} | Symptoms: {sym_str} | "
        f"Callback/ICE: {callback} | "
        f"T_core {alert_payload.get('unmitigated_peak_c', '?')}C->{alert_payload.get('mitigated_peak_c', '?')}C | "
        f"Prep: {alert_payload.get('recommended_phc_prep', 'ORS + cooling bay')}"
    )
    body = {"content": summary, "text": summary, "phc_telemetry": alert_payload}
    with httpx.Client(timeout=4.0) as client:
        resp = client.post(url, json=body)
        return {"dispatched": resp.is_success, "status_code": resp.status_code, "message": summary}


def _run_auto_webhook_dispatch(url: str, city_id: str, alert_payload: dict[str, Any]) -> None:
    try:
        res = _post_phc_webhook(url, city_id, alert_payload)
        set_last_dispatch_status(
            f"Auto-sent {alert_payload.get('severity', 'ALERT')} (HTTP {res['status_code']})"
        )
    except Exception as exc:
        set_last_dispatch_status(f"Auto-dispatch failed safely: {exc}")


@app.post("/api/sms/inbound")
def sms_inbound_webhook(
    req: InboundSmsRequest,
    background_tasks: BackgroundTasks,
    request: Request,
) -> dict[str, Any]:
    """Two-way inbound 2G SMS gateway webhook supporting HELP, fuzzy disambiguation, and route replies."""
    expected_secret = os.environ.get("SMS_WEBHOOK_SECRET", "").strip()
    if expected_secret:
        provided = request.headers.get("X-SMS-Webhook-Secret", "")
        if not hmac.compare_digest(provided, expected_secret):
            raise HTTPException(status_code=403, detail="Invalid SMS gateway signature.")

    sender_hash = hash_sender(req.sender)
    if not check_sender_rate_limit(sender_hash):
        raise HTTPException(
            status_code=429,
            detail="Rate limit exceeded for this sender. Please wait 60s before sending another SMS request.",
        )

    cmd = parse_inbound_command(req.body)
    if cmd["kind"] == "help":
        return {
            "status": "help",
            "sender_hash": sender_hash,
            **format_sms_reply(
                "ThermalRoute SMS: Text ROUTE <from>, <to>, <H|E|P|W>. H=Healthy E=Elderly/Meds P=Pregnant W=Worker. "
                "Ex: ROUTE JAYANAGAR METRO, BMTC HOSP, E"
            ),
        }

    if cmd["kind"] == "invalid":
        return {
            "status": "invalid_format",
            "sender_hash": sender_hash,
            **format_sms_reply(
                "Format: ROUTE <from>, <to>, <H|E|P|W>. Send HELP for codes. Ex: ROUTE JAYANAGAR METRO, BMTC HOSP, E"
            ),
        }

    landmarks: list[dict[str, Any]] = STATE.get("landmarks", [])
    from_entry: dict[str, Any] | None = None
    to_entry: dict[str, Any] | None = None

    if cmd["kind"] == "choice":
        sess = pop_pending_disambiguation(sender_hash)
        if not sess or cmd["index"] >= len(sess.get("options", [])):
            return {
                "status": "no_pending_session",
                "sender_hash": sender_hash,
                **format_sms_reply("No pending choice. Send: ROUTE <from>, <to>, <H|E|P|W> or HELP."),
            }
        chosen = sess["options"][cmd["index"]]
        hour_val = float(sess.get("hour_of_day", req.hour_of_day))
        hw_val = bool(sess.get("heatwave_mode", req.heatwave_mode))
        prof_id = str(sess["profile_id"])
        meds = list(sess["medications"])
        prof_code = str(sess["profile_code"])

        if sess["stage"] == "from":
            from_entry = chosen
            to_query = str(sess["to_query"])
            to_match, to_ambig = resolve_place_candidates(to_query, landmarks, city_filter=from_entry["city_id"])
            if to_ambig:
                save_pending_disambiguation(
                    sender_hash,
                    {
                        "stage": "to",
                        "from_entry": from_entry,
                        "options": to_ambig[:2],
                        "profile_id": prof_id,
                        "medications": meds,
                        "profile_code": prof_code,
                        "hour_of_day": hour_val,
                        "heatwave_mode": hw_val,
                    },
                )
                o1, o2 = to_ambig[0]["label"][:24], to_ambig[1]["label"][:24]
                return {
                    "status": "disambiguate",
                    "sender_hash": sender_hash,
                    **format_sms_reply(f"Did you mean Dest: 1 {o1}, 2 {o2}? Reply 1 or 2."),
                }
            if to_match is None:
                return {
                    "status": "not_found",
                    "sender_hash": sender_hash,
                    **format_sms_reply(f"Destination '{to_query[:22]}' not found. Send HELP for landmark format."),
                }
            to_entry = to_match
        else:
            from_entry = sess["from_entry"]
            to_entry = chosen
    else:
        prof_id = cmd["profile_id"]
        meds = cmd["medications"]
        prof_code = cmd["profile_code"]
        hour_val = req.hour_of_day
        hw_val = req.heatwave_mode

        from_match, from_ambig = resolve_place_candidates(cmd["from_query"], landmarks, city_filter=req.city_id)
        if from_ambig:
            save_pending_disambiguation(
                sender_hash,
                {
                    "stage": "from",
                    "to_query": cmd["to_query"],
                    "options": from_ambig[:2],
                    "profile_id": prof_id,
                    "medications": meds,
                    "profile_code": prof_code,
                    "hour_of_day": hour_val,
                    "heatwave_mode": hw_val,
                },
            )
            o1, o2 = from_ambig[0]["label"][:24], from_ambig[1]["label"][:24]
            return {
                "status": "disambiguate",
                "sender_hash": sender_hash,
                **format_sms_reply(f"Did you mean Start: 1 {o1}, 2 {o2}? Reply 1 or 2."),
            }
        if from_match is None:
            return {
                "status": "not_found",
                "sender_hash": sender_hash,
                **format_sms_reply(f"Start '{cmd['from_query'][:24]}' not found. Send HELP for example."),
            }
        from_entry = from_match

        to_match, to_ambig = resolve_place_candidates(cmd["to_query"], landmarks, city_filter=from_entry["city_id"])
        if to_ambig:
            save_pending_disambiguation(
                sender_hash,
                {
                    "stage": "to",
                    "from_entry": from_entry,
                    "options": to_ambig[:2],
                    "profile_id": prof_id,
                    "medications": meds,
                    "profile_code": prof_code,
                    "hour_of_day": hour_val,
                    "heatwave_mode": hw_val,
                },
            )
            o1, o2 = to_ambig[0]["label"][:24], to_ambig[1]["label"][:24]
            return {
                "status": "disambiguate",
                "sender_hash": sender_hash,
                **format_sms_reply(f"Did you mean Dest: 1 {o1}, 2 {o2}? Reply 1 or 2."),
            }
        if to_match is None:
            return {
                "status": "not_found",
                "sender_hash": sender_hash,
                **format_sms_reply(f"Dest '{cmd['to_query'][:24]}' not found in {from_entry['city_id']}."),
            }
        to_entry = to_match

    routed_resp = calculate_route(
        RouteRequest(
            city_id=from_entry["city_id"],
            origin=LatLon(lat=from_entry["lat"], lon=from_entry["lon"], label=from_entry["label"]),
            destination=LatLon(lat=to_entry["lat"], lon=to_entry["lon"], label=to_entry["label"]),
            profile_id=prof_id,
            medications=meds,
            hour_of_day=hour_val,
            heatwave_mode=hw_val,
        ),
        background_tasks=background_tasks,
    )
    sms_text = routed_resp["sms"]["sms_text"]
    if "108" not in sms_text and len(sms_text) + 19 <= 160:
        sms_text = f"{sms_text} Dizzy? Call 108."

    return {
        "status": "routed",
        "sender_hash": sender_hash,
        "city_id": routed_resp["city_id"],
        "profile_code": prof_code,
        "origin": from_entry["label"],
        "destination": to_entry["label"],
        "mode_used": routed_resp["mode_used"],
        "phc_triggered": routed_resp["phc_alert"] is not None,
        **format_sms_reply(sms_text),
    }


@app.get("/api/ward-alerts")
def ward_alerts(city_id: str = "bengaluru") -> dict[str, Any]:
    city = _get_city(city_id)
    bottlenecks = city.get("bottlenecks")
    if bottlenecks is None:
        bottlenecks = _compute_static_bottlenecks(city["graph"])
        city["bottlenecks"] = bottlenecks
    return {
        "city_id": city["id"],
        "alerts": list_phc_alerts(limit=10, city_id=city["id"]),
        "municipal_roi_blocks": bottlenecks,
        "auto_config": get_phc_webhook_config(),
    }


@app.get("/api/ward-alerts/config")
def get_ward_alert_config() -> dict[str, Any]:
    return get_phc_webhook_config()


@app.post("/api/ward-alerts/config")
def update_ward_alert_config(req: PhcWebhookConfigRequest) -> dict[str, Any]:
    cleaned = req.webhook_url.strip()
    if cleaned:
        cleaned = _validate_public_webhook_url(cleaned)
    return set_phc_webhook_config(cleaned, req.auto_dispatch_enabled)


@app.post("/api/ward-alerts/dispatch")
def dispatch_phc_webhook(req: WebhookDispatchRequest) -> dict[str, Any]:
    """Send a real low-bandwidth HTTP POST alert to a validated public PHC / ntfy / Slack / Discord webhook."""
    url = _validate_public_webhook_url(req.webhook_url)
    _get_city(req.city_id)
    try:
        return _post_phc_webhook(url, req.city_id, req.alert_payload)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Webhook dispatch failed: {exc}") from exc


if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="spa")
