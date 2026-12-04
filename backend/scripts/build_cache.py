"""One-time offline cache builder for walkable street graphs & cooling pitstops (Bengaluru & Ahmedabad)."""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path
from typing import Any

import networkx as nx
import osmnx as ox
from shapely.geometry import Point, mapping
from shapely.ops import unary_union
from shapely.strtree import STRtree

CITY_CONFIGS = {
    "bengaluru": {
        "label": "Bengaluru (Jayanagar / Lalbagh)",
        "bbox": (77.5680, 12.9130, 77.6040, 12.9530),  # (west, south, east, north)
        "graph_file": "bengaluru_walk.graphml",
        "pitstops_file": "cooling_pitstops.geojson",
    },
    "ahmedabad": {
        "label": "Ahmedabad (Navrangpura / Civil Hospital)",
        "bbox": (72.5530, 23.0200, 72.5870, 23.0530),  # ~3.5 km x 3.6 km Heat Action Plan zone
        "graph_file": "ahmedabad_walk.graphml",
        "pitstops_file": "ahmedabad_pitstops.geojson",
    },
}

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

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


def _download_with_mirrors(bbox: tuple[float, float, float, float]) -> tuple[nx.MultiDiGraph, Any]:
    ox.settings.use_cache = True
    ox.settings.log_console = False
    ox.settings.requests_timeout = 60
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
            t0 = time.time()
            print(f"Fetching street graph from {endpoint}...")
            G = ox.graph_from_bbox(bbox=bbox, network_type="walk", simplify=True)
            print(f"  Graph fetched in {time.time() - t0:.1f}s ({G.number_of_nodes()} nodes).")

            t1 = time.time()
            print("Fetching shade polygons & cooling pitstops in single Overpass query...")
            gdf = ox.features_from_bbox(bbox=bbox, tags=combined_tags)
            print(f"  Features fetched in {time.time() - t1:.1f}s ({len(gdf)} rows).")
            return G, gdf
        except Exception as exc:
            print(f"[warn] Mirror {endpoint} failed: {exc}")
            last_err = exc

    raise RuntimeError(f"All Overpass mirrors failed: {last_err}")


def build_shade_index(gdf: Any) -> STRtree | None:
    if gdf is None or gdf.empty:
        return None

    buffered = []
    for _, row in gdf.iterrows():
        leisure = _clean_str(row.get("leisure")).lower()
        natural = _clean_str(row.get("natural")).lower()
        landuse = _clean_str(row.get("landuse")).lower()
        if leisure in ("park", "garden") or natural in ("wood", "tree_row", "water") or landuse in ("forest", "grass", "recreation_ground"):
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
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(Point(float(node_data["x"]), float(node_data["y"]))),
                "properties": {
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
                },
            }
        )
        pitstop_idx += 1

    return {"type": "FeatureCollection", "features": features}


def build_city(city_id: str) -> None:
    cfg = CITY_CONFIGS[city_id]
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    G, gdf = _download_with_mirrors(cfg["bbox"])
    G = ox.truncate.largest_component(G, strongly=True)
    print(f"[{city_id}] Connected walk component: {G.number_of_nodes()} nodes, {G.number_of_edges()} edges.")

    shade_tree = build_shade_index(gdf)
    enrich_graph_edges(G, shade_tree)
    pitstops_fc = extract_pitstops(G, gdf, city_id=city_id)
    print(f"[{city_id}] Extracted {len(pitstops_fc['features'])} unique snapped cooling pitstops.")

    graph_path = DATA_DIR / cfg["graph_file"]
    pitstops_path = DATA_DIR / cfg["pitstops_file"]
    ox.save_graphml(G, filepath=graph_path)
    pitstops_path.write_text(json.dumps(pitstops_fc, indent=2), encoding="utf-8")
    print(f"Saved:\n  - {graph_path}\n  - {pitstops_path}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--city", choices=list(CITY_CONFIGS.keys()), default="bengaluru")
    args = parser.parse_args()
    build_city(args.city)


if __name__ == "__main__":
    main()
