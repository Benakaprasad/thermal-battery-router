"""FastAPI backend for Medication & Smartwatch-Aware Human Thermal-Battery & Pitstop Routing."""

from __future__ import annotations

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
from fastapi import BackgroundTasks, FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from engine.cache import RouteLRUCache
from engine.tts_service import (
    DEFAULT_NEURAL_VOICE_ID,
    get_neural_voices_catalog,
    synthesize_neural_mp3,
)
from engine.family_alerts import build_family_alert, hash_contact, mask_phone, sanitize_phone
from engine.family_store import (
    delete_corridor,
    get_family_alert_config,
    get_unavailable_pitstops,
    init_db,
    list_corridors,
    list_family_alerts,
    record_family_alert,
    record_sos_incident_once,
    save_corridor,
    set_family_alert_config,
    set_last_dispatch_status,
    set_pitstop_status,
    update_sos_incident,
)
from engine.live_area import (
    enrich_pitstop_seating,
    get_live_area_by_id,
    get_or_build_live_area,
    predict_destination_near,
)
from engine.pitstop_router import MAX_COVERAGE_RADIUS_M, _haversine_m, route_thermal_battery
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

    init_db()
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
    profile_id: str = Field(default="elderly_cardiac")
    medications: list[str] | None = Field(default=None)
    pre_dehydrated: bool = Field(default=False)
    heart_rate_bpm: int | None = Field(default=None, ge=40, le=220)
    symptoms: list[str] | None = Field(default=None)
    hour_of_day: float = Field(default=14.5, ge=0.0, le=23.75)
    heatwave_mode: bool = Field(default=True)
    allow_live_fetch: bool = Field(default=False)
    pitstop_minutes: float = Field(default=5.0, ge=2.0, le=10.0)
    family_name: str = Field(default="", max_length=48)
    family_phone: str = Field(default="", max_length=24)
    patient_phone: str = Field(default="", max_length=24)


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


class FamilyWebhookConfigRequest(BaseModel):
    family_name: str = Field(default="", max_length=48)
    family_phone: str = Field(default="", max_length=24)
    webhook_url: str = Field(default="", max_length=300)
    auto_dispatch_enabled: bool = Field(default=True)


class NeuralTtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=420)
    voice_id: str = Field(default=DEFAULT_NEURAL_VOICE_ID, max_length=64)
    rate: float = Field(default=0.98, ge=0.7, le=1.35)


class SosLocationPayload(BaseModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    label: str = Field(default="GPS Location", max_length=80)
    is_last_known: bool = Field(default=False)
    accuracy_m: float | None = Field(default=None, ge=0.0, le=5000.0)
    timestamp_iso: str = Field(default="", max_length=48)


class SosHeartRatePayload(BaseModel):
    bpm: int = Field(..., ge=30, le=240)
    timestamp_iso: str = Field(default="", max_length=48)
    source: str = Field(default="manual_simulation", max_length=32)
    reliable: bool = Field(default=True)
    sensor_name: str = Field(default="", max_length=64)


class SosTriggerRequest(BaseModel):
    incident_id: str = Field(..., min_length=4, max_length=80)
    city_id: str = Field(default="bengaluru", max_length=64)
    user_name: str = Field(default="", max_length=64)
    emergency_contact_name: str = Field(default="", max_length=64)
    emergency_contact_phone: str = Field(default="", max_length=32)
    emergency_contact_relationship: str = Field(default="", max_length=32)
    share_location_allowed: bool = Field(default=True)
    trigger_type: str = Field(default="automatic_timeout", max_length=32)
    alert_reason: str = Field(default="Heat-stress SOS triggered", max_length=240)
    thermal_risk_level: str = Field(default="HIGH", max_length=24)
    estimated_proxy_temp_c: float | None = Field(default=None, ge=34.0, le=44.0)
    location: SosLocationPayload | None = None
    heart_rate: SosHeartRatePayload | None = None
    incident_timestamp_iso: str = Field(default="", max_length=48)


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
        props = enrich_pitstop_seating({
            **feat["properties"],
            "status": status_info["status"] if status_info else "available",
            "unavailable_reason": status_info["reason"] if status_info else "",
        })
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
    contact_hash = hash_contact(f"{req.family_name}|{sanitize_phone(req.family_phone)}|{sanitize_phone(req.patient_phone)}")
    cache_key = cache.make_key(
        req.origin.lat,
        req.origin.lon,
        req.destination.lat,
        req.destination.lon,
        f"{cid}:{profile.profile_id}:d{int(req.pre_dehydrated)}:hr{req.heart_rate_bpm or 0}:{sym_key}:u{len(unavailable)}:pm{req.pitstop_minutes}:c{contact_hash[:6]}",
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
            stop_duration_min=req.pitstop_minutes,
            dest_label=req.destination.label,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cfg = get_family_alert_config()
    eff_family_name = req.family_name.strip() or cfg.get("family_name", "")
    eff_family_phone = sanitize_phone(req.family_phone) or sanitize_phone(cfg.get("family_phone", ""))
    patient_orig_dict = {"lat": req.origin.lat, "lon": req.origin.lon, "label": req.origin.label}

    family_alert = build_family_alert(
        routed,
        env,
        profile.profile_label,
        profile_id=profile.profile_id,
        city_id=cid,
        patient_origin=patient_orig_dict,
        clinical_profile=profile,
        family_name=eff_family_name,
        family_phone=eff_family_phone,
        patient_phone=req.patient_phone,
    )

    if family_alert is not None:
        is_new_alert, saved_alert = record_family_alert(family_alert)
        family_alert["deduplicated"] = not is_new_alert

        target_hook = cfg["webhook_url"] or os.environ.get("FAMILY_WEBHOOK_URL", "").strip()
        should_send = bool(
            cfg["auto_dispatch_enabled"]
            and target_hook
            and (is_new_alert or family_alert["severity"] == "EMERGENCY_FAMILY_TRIAGE")
        )
        if should_send:
            try:
                valid_hook = _validate_public_webhook_url(target_hook)
                background_tasks.add_task(_run_auto_webhook_dispatch, valid_hook, cid, saved_alert)
                family_alert["dispatch_mode"] = "auto_family_webhook_queued"
            except HTTPException:
                family_alert["dispatch_mode"] = "auto_family_alert"
        else:
            family_alert["dispatch_mode"] = "auto_family_alert" if is_new_alert else "deduplicated_cooldown"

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

    def _to_thermal_segments_geojson(tel: dict[str, Any], role: str) -> dict[str, Any]:
        features = []
        for seg in tel.get("street_segments", []):
            ec = seg.get("edge_coords")
            if not ec or len(ec) < 2:
                continue
            features.append(
                {
                    "type": "Feature",
                    "geometry": {"type": "LineString", "coordinates": ec},
                    "properties": {
                        "role": role,
                        "street_name": seg.get("street_name", "Street"),
                        "est_tmrt_c": float(seg.get("est_tmrt_c", env["temperature_c"])),
                        "shade_pct": int(round(float(seg.get("eff_shade", 0.3)) * 100)),
                    },
                }
            )
        return {"type": "FeatureCollection", "features": features}

    emergency_warning: str | None = None
    e_reason = routed.get("emergency_reason")
    family_label = (family_alert or {}).get("family_member_name") or "Closest Family Member"
    if e_reason in ("symptoms", "severe_heart_rate", "hr_and_thermal_stress") or "stopped_sweating" in profile.symptoms or "dizziness" in profile.symptoms:
        shelter_name = routed["selected_pitstops"][0]["name"] if routed["selected_pitstops"] else "nearest AC shelter"
        if e_reason in ("severe_heart_rate", "hr_and_thermal_stress"):
            trigger_desc = (
                f"Critical watch/pulse alert ({profile.heart_rate_bpm} bpm)"
                if e_reason == "severe_heart_rate"
                else f"High pulse ({profile.heart_rate_bpm} bpm) + rapid thermal stress rate"
            )
            emergency_warning = (
                f"URGENT CARDIAC/HEAT TRIAGE: {trigger_desc}. Original destination cancelled — "
                f"rerouted straight to nearest AC/medical shelter ({shelter_name}). Stop, cool down & alert {family_label}."
            )
        elif routed.get("triage_override"):
            emergency_warning = (
                f"URGENT HEATSTROKE TRIAGE: Acute symptoms reported. Original destination cancelled — "
                f"routed straight to nearest AC shelter ({shelter_name}). Rest immediately & alert {family_label}."
            )
        else:
            emergency_warning = (
                "URGENT: Acute heat-exhaustion symptoms reported (dizziness / stopped sweating). "
                f"Stop moving immediately, move into AC shade, and alert {family_label} or call 108."
            )
    elif routed["thermal_desert"]:
        emergency_warning = (
            f"NO SAFE COOLING ROUTE: Even with pitstops, predicted T_core exceeds safe threshold. "
            f"Delay outdoor trip or alert {family_label} for pickup."
        )

    travel_advisory: str | None = None
    if emergency_warning is None and env["temperature_c"] >= 40.0 and (
        profile.requires_ac or profile.cooling_efficiency < 0.85 or profile.profile_id == "athlete_runner"
    ):
        travel_advisory = (
            "PREVENTIVE HEAT ADVISORY: High midday solar load. Stay hydrated, strictly take scheduled cooling stops, "
            "and keep Smartwatch HR + Closest Family Alert active."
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
        "emergency_reason": routed.get("emergency_reason"),
        "stop_duration_min": routed.get("stop_duration_min", 5.0),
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
            "metabolic_load": profile.metabolic_load,
            "hr_severe_bpm": profile.hr_severe_bpm,
            "hr_stress_bpm": profile.hr_stress_bpm,
            "mechanisms": list(profile.mechanisms),
        },
        "mode_used": routed["mode_used"],
        "thermal_desert": routed["thermal_desert"],
        "selected_pitstops": routed["selected_pitstops"],
        "turn_steps": routed["turn_steps"],
        "navigation_steps": routed.get("navigation_steps", []),
        "origin_snapped": routed["origin_snapped"],
        "destination_snapped": routed["destination_snapped"],
        "routes": {
            "fastest_direct": {
                **routed["fastest_direct"],
                "geojson": _to_geojson_line(routed["fastest_direct"], "fastest_direct"),
                "thermal_segments_geojson": _to_thermal_segments_geojson(routed["fastest_direct"], "fastest_direct"),
            },
            "coolest_direct": {
                **routed["coolest_direct"],
                "geojson": _to_geojson_line(routed["coolest_direct"], "coolest_direct"),
            },
            "safe_route": {
                **routed["safe_route"],
                "geojson": _to_geojson_line(routed["safe_route"], "safe_route"),
                "thermal_segments_geojson": _to_thermal_segments_geojson(routed["safe_route"], "safe_route"),
            },
        },
        "family_alert": family_alert,
    }
    cache.set(cache_key, payload)
    return payload


def _post_family_webhook(url: str, city_id: str, alert_payload: dict[str, Any]) -> dict[str, Any]:
    loc = alert_payload.get("patient_location") or {}
    snap = alert_payload.get("patient_snapshot") or {}
    meds_str = ", ".join(snap.get("medications") or []) or "None"
    sym_str = ", ".join(snap.get("symptoms") or []) or "None"
    hr_str = f"{snap['heart_rate_bpm']} bpm" if snap.get("heart_rate_bpm") else "N/A"
    fam_name = alert_payload.get("family_member_name") or "Family"
    fam_tel = alert_payload.get("family_phone") or alert_payload.get("patient_phone") or "N/A"
    loc_line = (
        f"Loc: {loc.get('label', 'GPS')} ({loc.get('lat', '?')}, {loc.get('lon', '?')}) {loc.get('maps_url', '')}"
        if loc
        else "Loc: N/A"
    )
    summary = (
        f"[ThermalRoute FAMILY ALERT for {fam_name} ({fam_tel}) - {city_id.upper()}] "
        f"{alert_payload.get('severity', 'ALERT')}: "
        f"{alert_payload.get('profile', 'Walker/Runner')} | "
        f"{loc_line} | Meds: {meds_str} | Watch HR: {hr_str} | Symptoms: {sym_str} | "
        f"T_core {alert_payload.get('unmitigated_peak_c', '?')}C->{alert_payload.get('mitigated_peak_c', '?')}C | "
        f"Action: {alert_payload.get('recommended_action', 'Check in immediately')}"
    )
    body = {"content": summary, "text": summary, "family_alert": alert_payload}
    with httpx.Client(timeout=4.0) as client:
        resp = client.post(url, json=body)
        return {"dispatched": resp.is_success, "status_code": resp.status_code, "message": summary}


def _run_auto_webhook_dispatch(url: str, city_id: str, alert_payload: dict[str, Any]) -> None:
    try:
        res = _post_family_webhook(url, city_id, alert_payload)
        set_last_dispatch_status(
            f"Auto-notified family ({alert_payload.get('severity', 'ALERT')}, HTTP {res['status_code']})"
        )
    except Exception as exc:
        set_last_dispatch_status(f"Family push dispatch failed: {exc}")


@app.get("/api/family-alerts")
def family_alerts(city_id: str = "bengaluru") -> dict[str, Any]:
    city = _get_city(city_id)
    return {
        "city_id": city["id"],
        "alerts": list_family_alerts(limit=10, city_id=city["id"]),
        "auto_config": get_family_alert_config(),
    }


@app.get("/api/family-alerts/config")
def get_family_config_route() -> dict[str, Any]:
    return get_family_alert_config()


@app.post("/api/family-alerts/config")
def update_family_config_route(req: FamilyWebhookConfigRequest) -> dict[str, Any]:
    cleaned = req.webhook_url.strip()
    if cleaned:
        cleaned = _validate_public_webhook_url(cleaned)
    res = set_family_alert_config(
        cleaned,
        req.auto_dispatch_enabled,
        family_name=req.family_name,
        family_phone=sanitize_phone(req.family_phone) or req.family_phone,
    )
    STATE["route_cache"].clear()
    return res


@app.post("/api/family-alerts/dispatch")
def dispatch_family_webhook(req: WebhookDispatchRequest) -> dict[str, Any]:
    """Send an instant HTTP POST notification to the Closest Family Member's configured webhook URL."""
    url = _validate_public_webhook_url(req.webhook_url)
    _get_city(req.city_id)
    try:
        return _post_family_webhook(url, req.city_id, req.alert_payload)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Family webhook dispatch failed: {exc}") from exc


@app.get("/api/emergency-facilities")
def get_emergency_facilities(
    city_id: str = "bengaluru",
    lat: float | None = None,
    lon: float | None = None,
    limit: int = 5,
) -> dict[str, Any]:
    """Return verified hospitals/clinics/AC shelters from cached city or live OSM GeoJSON."""
    city = _get_city(city_id)
    features = list((city.get("pitstops_fc") or {}).get("features", []))
    ref_lat = lat if lat is not None else city["center"][0]
    ref_lon = lon if lon is not None else city["center"][1]

    candidates = []
    for feat in features:
        props = dict(feat.get("properties") or {})
        cat = str(props.get("category", "")).lower()
        if cat not in ("clinic", "ac_pharmacy", "metro_ac"):
            continue
        p_lat = props.get("lat")
        p_lon = props.get("lon")
        if p_lat is None or p_lon is None:
            coords = (feat.get("geometry") or {}).get("coordinates") or []
            if len(coords) >= 2:
                p_lon, p_lat = coords[0], coords[1]
            else:
                continue
        dist_m = _haversine_m(float(ref_lat), float(ref_lon), float(p_lat), float(p_lon))
        is_medical = cat == "clinic"
        candidates.append(
            {
                "id": props.get("id", ""),
                "name": props.get("name", "Emergency Shelter"),
                "category": cat,
                "category_label": props.get("category_label", "Medical / AC Facility"),
                "is_medical": is_medical,
                "has_ac": bool(props.get("has_ac", True)),
                "has_water": bool(props.get("has_water", False)),
                "lat": float(p_lat),
                "lon": float(p_lon),
                "distance_m": round(dist_m, 1),
                "maps_url": f"https://maps.google.com/?q={float(p_lat):.5f},{float(p_lon):.5f}",
            }
        )

    # Sort medical clinics/hospitals first when reasonably close, then nearest verified AC shelter
    candidates.sort(key=lambda item: (0 if item["is_medical"] else 1, item["distance_m"]))
    capped = candidates[: max(1, min(12, limit))]
    return {
        "city_id": city["id"],
        "verified_source": True,
        "facilities": capped,
    }


def _post_sos_webhook(validated_url: str, body: dict[str, Any]) -> Any:
    with httpx.Client(timeout=4.5) as client:
        return client.post(validated_url, json=body)


@app.post("/api/sos/trigger")
def trigger_thermal_sos(req: SosTriggerRequest) -> dict[str, Any]:
    """Validate, deduplicate, record, and dispatch a 30-second Thermal SOS emergency notification."""
    from datetime import datetime, timezone
    from urllib.parse import quote

    clean_phone = sanitize_phone(req.emergency_contact_phone)
    clean_contact_name = (req.emergency_contact_name or "").strip()[:64]
    if not clean_contact_name or not clean_phone:
        raise HTTPException(
            status_code=400,
            detail="Valid emergency contact name and phone number are required before activating SOS notifications.",
        )

    _get_city(req.city_id)
    person_name = (req.user_name or "").strip()[:64] or "Registered User"
    rel_suffix = f" ({req.emergency_contact_relationship.strip()})" if req.emergency_contact_relationship.strip() else ""
    inc_ts = req.incident_timestamp_iso.strip() or datetime.now(timezone.utc).isoformat()
    is_manual = req.trigger_type == "manual_sos"

    if not req.share_location_allowed:
        loc_text = "Location sharing disabled by user"
        maps_url = ""
    elif req.location is not None:
        tag = "Last known location" if req.location.is_last_known else "Current location"
        acc_str = f" (±{int(round(req.location.accuracy_m))}m)" if req.location.accuracy_m is not None else ""
        loc_text = f"{tag}: {req.location.lat:.5f}, {req.location.lon:.5f}{acc_str}"
        maps_url = f"https://maps.google.com/?q={req.location.lat:.5f},{req.location.lon:.5f}"
    else:
        loc_text = "Unavailable (GPS permission or signal unavailable)"
        maps_url = ""

    if req.heart_rate is not None:
        src_label = (
            f"BLE Smartwatch ({req.heart_rate.sensor_name})"
            if req.heart_rate.source == "ble_sensor" and req.heart_rate.sensor_name
            else ("BLE Smartwatch" if req.heart_rate.source == "ble_sensor" else "Simulated / Manual Input")
        )
        hr_ts = req.heart_rate.timestamp_iso or inc_ts
        hr_line = f"{req.heart_rate.bpm} bpm at {hr_ts} [{src_label}]"
    else:
        hr_line = "Unavailable (no heart-rate monitor connected)"

    proxy_note = (
        f" (Estimated physiological proxy: {req.estimated_proxy_temp_c:.1f}°C — not a clinical core-temp measurement)"
        if req.estimated_proxy_temp_c is not None
        else ""
    )
    trigger_desc = (
        "Manually triggered SOS by the user."
        if is_manual
        else "The user did not respond to the 30-second emergency confirmation."
    )

    alert_message = (
        "THERMAL EMERGENCY ALERT\n"
        "A possible heat-related emergency has been detected.\n"
        f"Person: {person_name}\n"
        f"Alert reason: {req.alert_reason}\n"
        f"Thermal risk: {req.thermal_risk_level}{proxy_note}\n"
        f"Heart rate: {hr_line}\n"
        f"{loc_text}\n"
        + (f"Google Maps location: {maps_url}\n" if maps_url else "Google Maps location: Unavailable\n")
        + f"Time: {inc_ts}\n"
        f"{trigger_desc}\n"
        f"Emergency Contact: {clean_contact_name}{rel_suffix}\n"
        "Please contact the person and arrange emergency assistance."
    )

    sms_href = f"sms:{clean_phone}?body={quote(alert_message)}"
    tel_href = f"tel:{clean_phone}"

    cfg = get_family_alert_config()
    webhook_url = (cfg.get("webhook_url") or "").strip()

    def _run_delivery() -> tuple[str, bool, str, str]:
        if not webhook_url:
            return (
                "ALERT_FAILED",
                False,
                "manual_sms_required",
                "Automated webhook/SMS relay is not configured. Tap Send SMS or Call Contact immediately.",
            )
        try:
            validated = _validate_public_webhook_url(webhook_url)
            body = {
                "content": alert_message,
                "text": alert_message,
                "incident_id": req.incident_id,
                "trigger_type": req.trigger_type,
                "thermal_risk_level": req.thermal_risk_level,
                "maps_url": maps_url,
            }
            resp = _post_sos_webhook(validated, body)
            if resp.is_success:
                return ("ALERT_SENT", True, "webhook", f"Delivered via configured webhook (HTTP {resp.status_code}).")
            return ("ALERT_FAILED", False, "webhook", f"Webhook returned HTTP {resp.status_code}.")
        except Exception as exc:
            return ("ALERT_FAILED", False, "webhook", f"Webhook delivery error: {exc}")

    # Idempotency guard prevents sending duplicate alerts for the same incident_id
    probe_created, prev = record_sos_incident_once(
        req.incident_id,
        "ALERT_SENDING",
        {
            "city_id": req.city_id,
            "trigger_type": req.trigger_type,
            "user_name": person_name,
            "contact_name": clean_contact_name,
            "contact_masked": mask_phone(clean_phone),
            "alert_message": alert_message,
            "maps_url": maps_url,
            "sms_href": sms_href,
            "tel_href": tel_href,
        },
    )
    if not probe_created:
        return {**prev, "duplicate_prevented": True}

    status_val, delivered, channel, detail = _run_delivery()

    # Log to family alert audit feed cleanly (masked phone only)
    record_family_alert(
        {
            "city_id": req.city_id,
            "severity": "SOS_MANUAL" if is_manual else "SOS_AUTO_TIMEOUT",
            "trigger_reason": req.alert_reason,
            "family_member_name": clean_contact_name,
            "contact_masked": mask_phone(clean_phone),
            "profile": person_name,
            "bottleneck_street": req.location.label if req.location else "Location Unavailable",
            "share_message": alert_message,
            "sms_href": sms_href,
            "tel_href": tel_href,
            "patient_location": (
                {
                    "lat": req.location.lat,
                    "lon": req.location.lon,
                    "label": req.location.label,
                    "maps_url": maps_url,
                    "is_last_known": req.location.is_last_known,
                }
                if req.location and req.share_location_allowed
                else None
            ),
        },
        cooldown_seconds=5.0,
    )

    result_payload = {
        "incident_id": req.incident_id,
        "status": status_val,
        "delivered": delivered,
        "delivery_channel": channel,
        "detail": detail,
        "duplicate_prevented": False,
        "trigger_type": req.trigger_type,
        "alert_message": alert_message,
        "maps_url": maps_url,
        "sms_href": sms_href,
        "tel_href": tel_href,
        "contact_name": clean_contact_name,
        "contact_masked": mask_phone(clean_phone),
        "location_shared": req.location.model_dump() if (req.location and req.share_location_allowed) else None,
        "timestamp_iso": inc_ts,
    }
    set_last_dispatch_status(f"SOS {status_val}: {detail}"[:160])
    update_sos_incident(req.incident_id, status_val, result_payload)
    return result_payload


@app.get("/api/tts/voices")
def list_neural_tts_voices() -> dict[str, Any]:
    return get_neural_voices_catalog()


@app.post("/api/tts")
async def synthesize_tts_audio(req: NeuralTtsRequest) -> Response:
    try:
        audio_bytes = await synthesize_neural_mp3(
            text=req.text,
            voice_id=req.voice_id,
            rate=req.rate,
        )
        return Response(
            content=audio_bytes,
            media_type="audio/mpeg",
            headers={"Cache-Control": "public, max-age=3600"},
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Neural TTS unavailable: {exc}") from exc


if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="spa")
