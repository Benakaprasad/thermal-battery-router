"""Shared OSMnx shade/pitstop enrichment and on-demand live area graph loader."""

from __future__ import annotations

from collections import OrderedDict
import math
import threading
import time
from typing import Any

import networkx as nx
import osmnx as ox
from shapely.geometry import Point, mapping
from shapely.ops import unary_union
from shapely.strtree import STRtree

OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api",
    "https://overpass.kumi.systems/api",
]

HIGHWAY_SHADE_BASE = {
    "footway": 0.46,
    "path": 0.48,
    "pedestrian": 0.42,
    "living_street": 0.38,
    "residential": 0.32,
    "service": 0.28,
    "unclassified": 0.26,
    "tertiary": 0.18,
    "tertiary_link": 0.16,
    "secondary": 0.12,
    "secondary_link": 0.12,
    "primary": 0.08,
    "primary_link": 0.08,
    "trunk": 0.05,
}

_LIVE_AREA_CACHE: OrderedDict[str, dict[str, Any]] = OrderedDict()
_LIVE_AREAS_BY_ID: dict[str, dict[str, Any]] = {}
_LIVE_AREA_LOCK = threading.Lock()
_MAX_LIVE_AREAS = 8


def get_live_area_by_id(area_id: str) -> dict[str, Any] | None:
    with _LIVE_AREA_LOCK:
        return _LIVE_AREAS_BY_ID.get(area_id)


def _clean_str(val: Any, default: str = "") -> str:
    if val is None:
        return default
    if isinstance(val, list):
        return str(val[0]) if val else default
    text = str(val).strip()
    return "" if text.lower() in ("nan", "none") else text


def _base_shade_for_highway(highway_val: Any) -> float:
    hw = _clean_str(highway_val, "residential").lower()
    return HIGHWAY_SHADE_BASE.get(hw, 0.25)


def build_shade_index(gdf: Any) -> STRtree | None:
    if gdf is None or gdf.empty:
        return None

    buffered = []
    for _, row in gdf.iterrows():
        leisure = _clean_str(row.get("leisure")).lower()
        natural = _clean_str(row.get("natural")).lower()
        landuse = _clean_str(row.get("landuse")).lower()
        if (
            leisure in ("park", "garden")
            or natural in ("wood", "tree_row", "water")
            or landuse in ("forest", "grass", "recreation_ground")
        ):
            geom = row.geometry
            if geom is not None and not geom.is_empty:
                buffered.append(geom.buffer(0.0007))

    if not buffered:
        return None
    merged = unary_union(buffered)
    geoms = list(merged.geoms) if hasattr(merged, "geoms") else [merged]
    return STRtree(geoms)


def enrich_graph_edges(G: nx.MultiDiGraph, shade_tree: STRtree | None) -> None:
    ox.bearing.add_edge_bearings(G)

    for u, v, _, data in G.edges(keys=True, data=True):
        hw = _clean_str(data.get("highway"), "residential")
        name = _clean_str(data.get("name"), "")
        if not name:
            name = f"{hw.replace('_', ' ').title()} Lane"
        data["street_name"] = name
        data["highway_clean"] = hw

        base_shade = _base_shade_for_highway(hw)
        canopy_bonus = 0.0
        if shade_tree is not None:
            geom = data.get("geometry")
            if geom is None:
                u_node = G.nodes[u]
                v_node = G.nodes[v]
                mid = Point((u_node["x"] + v_node["x"]) / 2, (u_node["y"] + v_node["y"]) / 2)
                hits = shade_tree.query(mid)
            else:
                hits = shade_tree.query(geom)
            if len(hits) > 0:
                canopy_bonus = 0.38

        data["shade_score"] = round(min(0.90, max(0.05, base_shade + canopy_bonus)), 3)


def enrich_pitstop_seating(props: dict[str, Any], osm_row: Any | None = None) -> dict[str, Any]:
    """Attach inferred or OSM-tagged seating availability metadata cleanly without mutating original dict."""
    if "has_seating" in props and "seating_label" in props:
        return props

    cat = str(props.get("category", ""))
    bench_tag = _clean_str(osm_row.get("bench") if osm_row is not None else "").lower()
    seating_tag = _clean_str(osm_row.get("seating") if osm_row is not None else "").lower()

    if bench_tag == "yes" or seating_tag in ("yes", "both", "indoor", "outdoor"):
        has_seating = True
        seating_label = "Seats tagged in OSM"
    elif cat == "clinic":
        has_seating = True
        seating_label = "Seated clinic waiting bay likely"
    elif cat == "shaded_park":
        has_seating = True
        seating_label = "Park benches likely"
    elif cat == "metro_ac":
        has_seating = True
        seating_label = "Concourse benches likely"
    elif cat == "ac_pharmacy":
        has_seating = False
        seating_label = "AC shelter · 1-2 chairs / standing"
    else:
        has_seating = False
        seating_label = "Standing water refill point"

    return {**props, "has_seating": has_seating, "seating_label": seating_label}


def extract_pitstops(G: nx.MultiDiGraph, gdf: Any, city_id: str) -> dict[str, Any]:
    features: list[dict[str, Any]] = []
    if gdf is None or gdf.empty:
        return {"type": "FeatureCollection", "features": features}

    candidates: list[tuple[str, float, bool, bool, str, Any, str]] = []
    for _, row in gdf.iterrows():
        geom = row.geometry
        if geom is None or geom.is_empty:
            continue
        amenity = _clean_str(row.get("amenity")).lower()
        railway = _clean_str(row.get("railway")).lower()
        leisure = _clean_str(row.get("leisure")).lower()
        raw_name = _clean_str(row.get("name"), "")

        if amenity == "pharmacy":
            candidates.append(("ac_pharmacy", 0.65, True, True, "AC Pharmacy", geom, raw_name))
        elif amenity in ("clinic", "hospital"):
            candidates.append(("clinic", 0.65, True, True, "Clinic / Hospital AC", geom, raw_name))
        elif railway == "subway_entrance":
            candidates.append(("metro_ac", 0.60, True, False, "Metro Concourse AC", geom, raw_name))
        elif amenity == "drinking_water":
            candidates.append(("water_kiosk", 0.40, False, True, "Public Water Kiosk", geom, raw_name))
        elif leisure == "park" and raw_name:
            candidates.append(("shaded_park", 0.35, False, False, "Shaded Park Canopy", geom, raw_name))

    if not candidates:
        return {"type": "FeatureCollection", "features": features}

    pts = [geom if geom.geom_type == "Point" else geom.centroid for *_, geom, _ in candidates]
    lons = [float(p.x) for p in pts]
    lats = [float(p.y) for p in pts]
    nearest_nodes = ox.distance.nearest_nodes(G, X=lons, Y=lats)

    seen_nodes: set[tuple[int, str]] = set()
    pitstop_idx = 1

    for (category, drop_c, has_ac, has_water, default_label, _, raw_name), node_id in zip(candidates, nearest_nodes):
        node_int = int(node_id)
        if (node_int, category) in seen_nodes:
            continue
        seen_nodes.add((node_int, category))

        label = raw_name if raw_name else f"{default_label} #{pitstop_idx}"
        node_data = G.nodes[node_int]
        base_props = {
            "id": f"{city_id}_pitstop_{pitstop_idx}",
            "name": label,
            "category": category,
            "category_label": default_label,
            "cooling_drop_c": drop_c,
            "has_ac": has_ac,
            "has_water": has_water,
            "node_id": node_int,
            "lat": round(float(node_data["y"]), 6),
            "lon": round(float(node_data["x"]), 6),
        }
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(Point(float(node_data["x"]), float(node_data["y"]))),
                "properties": enrich_pitstop_seating(base_props),
            }
        )
        pitstop_idx += 1

    return {"type": "FeatureCollection", "features": features}


def download_osm_bbox(
    bbox: tuple[float, float, float, float],
    timeout_s: int = 18,
) -> tuple[nx.MultiDiGraph, Any]:
    """Fetch walkable OSM graph + shade/cooling features across Overpass mirrors."""
    ox.settings.use_cache = True
    ox.settings.log_console = False
    ox.settings.requests_timeout = timeout_s
    ox.settings.overpass_rate_limit = False

    combined_tags = {
        "amenity": ["pharmacy", "drinking_water", "clinic", "hospital"],
        "railway": ["subway_entrance"],
        "leisure": ["park", "garden"],
        "natural": ["wood", "tree_row", "water"],
        "landuse": ["forest", "grass", "recreation_ground"],
    }

    last_err: Exception | None = None
    for endpoint in OVERPASS_ENDPOINTS:
        ox.settings.overpass_url = endpoint
        try:
            G = ox.graph_from_bbox(bbox=bbox, network_type="walk", simplify=True)
            try:
                gdf = ox.features_from_bbox(bbox=bbox, tags=combined_tags)
            except Exception:
                gdf = None
            return G, gdf
        except Exception as exc:
            last_err = exc

    raise ValueError(
        f"Live OpenStreetMap street data is currently unreachable for this location ({last_err}). "
        "Switch to cached Bengaluru/Ahmedabad zones or check your connection."
    )


def get_or_build_live_area(
    points: list[tuple[float, float]],
    pad_m: float = 850.0,
) -> dict[str, Any]:
    """Build or retrieve a cached dynamic OSM graph + pitstops around arbitrary coordinates."""
    lats = [p[0] for p in points]
    lons = [p[1] for p in points]
    mid_lat = (min(lats) + max(lats)) / 2.0
    mid_lon = (min(lons) + max(lons)) / 2.0

    lat_pad = pad_m / 111320.0
    cos_lat = max(0.25, math.cos(math.radians(mid_lat)))
    lon_pad = pad_m / (111320.0 * cos_lat)

    south = min(lats) - lat_pad
    north = max(lats) + lat_pad
    west = min(lons) - lon_pad
    east = max(lons) + lon_pad

    # Ensure at least ~1.4 km radius for pitstops around a single GPS locate call
    min_half_lat = 1250.0 / 111320.0
    min_half_lon = 1250.0 / (111320.0 * cos_lat)
    if (north - south) < min_half_lat * 2:
        south = mid_lat - min_half_lat
        north = mid_lat + min_half_lat
    if (east - west) < min_half_lon * 2:
        west = mid_lon - min_half_lon
        east = mid_lon + min_half_lon

    cache_key = f"live:{round(mid_lat, 2)}:{round(mid_lon, 2)}:{round((north - south) * 111.0, 1)}"
    with _LIVE_AREA_LOCK:
        if cache_key in _LIVE_AREA_CACHE:
            _LIVE_AREA_CACHE.move_to_end(cache_key)
            return _LIVE_AREA_CACHE[cache_key]

    t0 = time.perf_counter()
    G, gdf = download_osm_bbox((west, south, east, north), timeout_s=18)
    if G.number_of_nodes() < 10:
        raise ValueError("Too few walkable streets mapped in OpenStreetMap near these coordinates.")

    G = ox.truncate.largest_component(G, strongly=True)
    shade_tree = build_shade_index(gdf)
    enrich_graph_edges(G, shade_tree)
    area_id = f"live_{abs(hash(cache_key)) % 100000}"
    pitstops_fc = extract_pitstops(G, gdf, city_id=area_id)

    bundle = {
        "id": area_id,
        "label": f"Live OSM Area ({mid_lat:.3f}, {mid_lon:.3f})",
        "center": (mid_lat, mid_lon),
        "radius_m": max(4500.0, ((north - south) * 111320.0) * 0.75),
        "graph": G,
        "pitstops_fc": pitstops_fc,
        "fetch_ms": round((time.perf_counter() - t0) * 1000.0, 1),
    }
    with _LIVE_AREA_LOCK:
        _LIVE_AREA_CACHE[cache_key] = bundle
        _LIVE_AREAS_BY_ID[area_id] = bundle
        _LIVE_AREA_CACHE.move_to_end(cache_key)
        while len(_LIVE_AREA_CACHE) > _MAX_LIVE_AREAS:
            _, evicted = _LIVE_AREA_CACHE.popitem(last=False)
            _LIVE_AREAS_BY_ID.pop(evicted["id"], None)
    return bundle


def predict_destination_near(
    G: nx.MultiDiGraph,
    pitstops_fc: dict[str, Any],
    orig_lat: float,
    orig_lon: float,
) -> dict[str, Any]:
    """Given a user's current position, auto-predict a nearby realistic walking destination (600m-1400m)."""
    orig_node = int(ox.distance.nearest_nodes(G, orig_lon, orig_lat))
    lengths = nx.single_source_dijkstra_path_length(G, orig_node, cutoff=1600.0, weight="length")

    # Prefer a clinic, transit hub, park, or pharmacy 600m-1350m away so the route exercises thermal & pitstop logic
    best_poi: tuple[tuple[int, float], dict[str, Any]] | None = None
    cat_priority = {"clinic": 0, "metro_ac": 1, "ac_pharmacy": 2, "shaded_park": 3, "water_kiosk": 4}
    for feat in pitstops_fc.get("features", []):
        props = feat["properties"]
        p_node = int(props["node_id"])
        dist_m = lengths.get(p_node)
        if dist_m is None or dist_m < 550.0 or dist_m > 1400.0:
            continue
        score = (cat_priority.get(props["category"], 5), abs(dist_m - 950.0))
        if best_poi is None or score < best_poi[0]:
            best_poi = (score, props)

    if best_poi is not None:
        p = best_poi[1]
        return {
            "lat": float(p["lat"]),
            "lon": float(p["lon"]),
            "label": str(p["name"])[:45],
        }

    # Otherwise pick the street intersection closest to ~900m walk away
    reachable = [(abs(d - 900.0), nid, d) for nid, d in lengths.items() if nid != orig_node and d >= 250.0]
    if not reachable:
        raise ValueError("No nearby walkable intersections found around your GPS position.")
    _, target_nid, target_d = min(reachable, key=lambda x: x[0])
    nd = G.nodes[target_nid]
    return {
        "lat": round(float(nd["y"]), 6),
        "lon": round(float(nd["x"]), 6),
        "label": f"Auto Walk Target ({int(round(target_d))}m)",
    }
