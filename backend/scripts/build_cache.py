"""One-time offline cache builder for walkable street graphs & cooling pitstops (Bengaluru & Ahmedabad)."""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import osmnx as ox

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from engine.live_area import (  # noqa: E402
    build_shade_index,
    download_osm_bbox,
    enrich_graph_edges,
    extract_pitstops,
)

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


def build_city(city_id: str) -> None:
    cfg = CITY_CONFIGS[city_id]
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    G, gdf = download_osm_bbox(cfg["bbox"], timeout_s=60)
    print(f"Downloaded graph & features in {time.time() - t0:.1f}s.")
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
