"""Google Maps-style turn-by-turn maneuver, junction, & pitstop navigation step generator."""

from __future__ import annotations

import math
from typing import Any

import networkx as nx

_DIRS_8 = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
_DIRS_CARD = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]

_ORDINALS = {
    1: "1st",
    2: "2nd",
    3: "3rd",
    4: "4th",
    5: "5th",
    6: "6th",
    7: "7th",
    8: "8th",
}

_MAJOR_HIGHWAYS = {"trunk", "primary", "secondary", "trunk_link", "primary_link", "secondary_link"}


def _bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Initial compass bearing in degrees [0, 360) from point 1 to point 2."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    y = math.sin(dl) * math.cos(p2)
    x = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _signed_angle_diff(in_bearing: float, out_bearing: float) -> float:
    """Signed turn angle in [-180, 180): + is right, - is left."""
    return ((out_bearing - in_bearing + 180.0) % 360.0) - 180.0


def _compass_word(bearing: float) -> str:
    return _DIRS_8[int(((bearing + 22.5) % 360.0) / 45.0)]


def _compass_card(bearing: float) -> str:
    return _DIRS_CARD[int(((bearing + 22.5) % 360.0) / 45.0)]


def _segment_entry_exit_bearings(
    coords: list[list[float]],
    fallback_bearing: float,
) -> tuple[float, float]:
    """Compute accurate entry and exit bearings from edge polyline geometry."""
    if not coords or len(coords) < 2:
        b = float(fallback_bearing) % 360.0
        return b, b

    lon0, lat0 = coords[0][0], coords[0][1]
    entry_b = float(fallback_bearing) % 360.0
    for pt in coords[1:]:
        if _haversine_m(lat0, lon0, pt[1], pt[0]) >= 3.0 or pt is coords[-1]:
            if abs(pt[0] - lon0) > 1e-7 or abs(pt[1] - lat0) > 1e-7:
                entry_b = _bearing_deg(lat0, lon0, pt[1], pt[0])
                break

    lon1, lat1 = coords[-1][0], coords[-1][1]
    exit_b = entry_b
    for pt in reversed(coords[:-1]):
        if _haversine_m(pt[1], pt[0], lat1, lon1) >= 3.0 or pt is coords[0]:
            if abs(lon1 - pt[0]) > 1e-7 or abs(lat1 - pt[1]) > 1e-7:
                exit_b = _bearing_deg(pt[1], pt[0], lat1, lon1)
                break

    return entry_b, exit_b


def _genuine_road_name(seg: dict[str, Any]) -> str | None:
    """Return real OSM road name or None when unnamed (never invent synthetic names)."""
    raw = str(seg.get("raw_name") or "").strip()
    if raw and raw.lower() not in ("nan", "none"):
        return raw
    street = str(seg.get("street_name") or "").strip()
    if not street or street.lower() in ("nan", "none"):
        return None
    hw = str(seg.get("highway") or "").replace("_", " ").title()
    if hw and street == f"{hw} Lane":
        return None
    if street.endswith(" Lane") and street[:-5].lower() in (
        "residential",
        "footway",
        "path",
        "pedestrian",
        "service",
        "unclassified",
        "living street",
        "tertiary",
        "secondary",
        "primary",
        "trunk",
        "cycleway",
        "steps",
    ):
        return None
    return street


def _is_roundabout_seg(seg: dict[str, Any]) -> bool:
    j = str(seg.get("junction") or "").lower()
    return j in ("roundabout", "circular")


def _outgoing_branches_at_node(
    G: nx.MultiDiGraph | None,
    u: int,
    prev_u: int | None,
    in_bearing: float,
) -> list[tuple[int, float, dict[str, Any]]]:
    """Return outgoing non-u-turn branches at node u with entry bearings."""
    if G is None or u not in G:
        return []
    branches: list[tuple[int, float, dict[str, Any]]] = []
    u_data = G.nodes[u]
    ux, uy = float(u_data["x"]), float(u_data["y"])
    for _, nbr, edata in G.out_edges(u, data=True):
        if prev_u is not None and int(nbr) == int(prev_u):
            continue
        geom = edata.get("geometry")
        if geom is not None:
            pts = [[float(x), float(y)] for x, y in geom.coords]
            b, _ = _segment_entry_exit_bearings(pts, float(edata.get("bearing", 0.0)))
        else:
            n_data = G.nodes[nbr]
            nx_lon, ny_lat = float(n_data["x"]), float(n_data["y"])
            if abs(nx_lon - ux) < 1e-7 and abs(ny_lat - uy) < 1e-7:
                continue
            b = _bearing_deg(uy, ux, ny_lat, nx_lon)
        if abs(_signed_angle_diff(in_bearing, b)) <= 85.0:
            branches.append((int(nbr), b, edata))
    return branches


def _inspect_junction_context(
    G: nx.MultiDiGraph | None,
    node_u: int,
    curr_highway: str,
) -> dict[str, Any]:
    """Inspect real OSM intersection degree and major-road crossing metadata."""
    if G is None or node_u not in G:
        return {
            "junction_degree": None,
            "is_complex_junction": False,
            "crosses_major_road": curr_highway in _MAJOR_HIGHWAYS,
            "crossing_caution": None,
        }

    neighbors = set(G.successors(node_u)) | set(G.predecessors(node_u))
    deg = len(neighbors)
    touches_major = curr_highway in _MAJOR_HIGHWAYS
    for _, _, edata in G.out_edges(node_u, data=True):
        hw = str(edata.get("highway_clean", edata.get("highway", "")) or "").lower()
        if hw in _MAJOR_HIGHWAYS:
            touches_major = True
            break
    if not touches_major:
        for _, _, edata in G.in_edges(node_u, data=True):
            hw = str(edata.get("highway_clean", edata.get("highway", "")) or "").lower()
            if hw in _MAJOR_HIGHWAYS:
                touches_major = True
                break

    is_complex = deg >= 3
    caution: str | None = None
    if touches_major and deg >= 3:
        caution = "Approaching a multi-way major road junction. Proceed with caution."
    elif is_complex and deg >= 4:
        caution = "Approaching a multi-way junction. Proceed with caution."
    elif touches_major:
        caution = "Approaching a major road crossing. Verify traffic before crossing."

    return {
        "junction_degree": deg,
        "is_complex_junction": is_complex,
        "crosses_major_road": touches_major,
        "crossing_caution": caution,
    }


def _classify_maneuver(
    G: nx.MultiDiGraph | None,
    prev_seg: dict[str, Any],
    curr_seg: dict[str, Any],
    in_bearing: float,
    out_bearing: float,
) -> tuple[str, float]:
    """Determine maneuver type and signed turn angle from topology and geometry."""
    angle = _signed_angle_diff(in_bearing, out_bearing)
    abs_ang = abs(angle)

    prev_hw = str(prev_seg.get("highway") or "").lower()
    curr_hw = str(curr_seg.get("highway") or "").lower()
    prev_road = _genuine_road_name(prev_seg)
    curr_road = _genuine_road_name(curr_seg)

    if abs_ang >= 155.0:
        return "UTURN", round(angle, 1)

    if abs_ang >= 115.0:
        return ("SHARP_RIGHT" if angle > 0 else "SHARP_LEFT"), round(angle, 1)

    if abs_ang >= 45.0:
        return ("TURN_RIGHT" if angle > 0 else "TURN_LEFT"), round(angle, 1)

    u_node = int(curr_seg.get("u", -1))
    prev_u = int(prev_seg.get("u", -1))
    branches = _outgoing_branches_at_node(G, u_node, prev_u, in_bearing)

    major_roads = {"trunk", "primary", "secondary", "tertiary"}
    minor_roads = {"primary_link", "secondary_link", "tertiary_link", "service", "footway", "path"}
    if (
        prev_hw in minor_roads
        and curr_hw in major_roads
        and 8.0 <= abs_ang < 48.0
        and G is not None
        and u_node in G
        and G.in_degree(u_node) >= 2
    ):
        return "MERGE", round(angle, 1)

    if len(branches) >= 2:
        sorted_b = sorted(branches, key=lambda item: _signed_angle_diff(in_bearing, item[1]))
        leftmost_b = _signed_angle_diff(in_bearing, sorted_b[0][1])
        rightmost_b = _signed_angle_diff(in_bearing, sorted_b[-1][1])
        spread = rightmost_b - leftmost_b
        if spread >= 14.0:
            chosen_diff = angle
            is_left_choice = abs(chosen_diff - leftmost_b) < abs(chosen_diff - rightmost_b)
            if prev_road and curr_road and prev_road == curr_road and abs_ang < 32.0:
                return ("KEEP_LEFT" if is_left_choice else "KEEP_RIGHT"), round(angle, 1)
            if 10.0 <= abs_ang < 45.0 and curr_road != prev_road:
                return ("FORK_LEFT" if is_left_choice else "FORK_RIGHT"), round(angle, 1)

    if abs_ang >= 18.0:
        return ("SLIGHT_RIGHT" if angle > 0 else "SLIGHT_LEFT"), round(angle, 1)

    return "STRAIGHT", round(angle, 1)


def _format_distance_phrase(distance_m: float) -> str:
    rounded = int(round(distance_m / 5.0) * 5) if distance_m >= 25 else max(5, int(round(distance_m)))
    return f"{rounded} metres"


def _format_step_instruction(
    maneuver_type: str,
    road_name: str | None,
    distance_m: float,
    direction_bearing: float,
    roundabout_exit: int | None = None,
    pitstop_target_name: str | None = None,
) -> tuple[str, str]:
    """Return (full_instruction, short_instruction) for UI banner & voice TTS."""
    dist_phrase = _format_distance_phrase(distance_m)
    onto = f" onto {road_name}" if road_name else ""
    on_road = f" on {road_name}" if road_name else ""
    toward = f" towards {pitstop_target_name}" if pitstop_target_name else ""

    if maneuver_type == "DEPART":
        compass = _compass_word(direction_bearing)
        short = f"Head {compass}{on_road}"
        if pitstop_target_name and not road_name:
            short = f"Head {compass} towards {pitstop_target_name}"
        full = f"Start moving {compass}{on_road} for {dist_phrase}"
        return full, short

    if maneuver_type == "STRAIGHT":
        short = f"Continue straight{onto}" if road_name else "Continue straight"
        full = f"Continue straight{onto} for {dist_phrase}"
        return full, short

    if maneuver_type == "ROUNDABOUT":
        ord_str = _ORDINALS.get(roundabout_exit or 1, f"{roundabout_exit}th")
        short = f"Take the {ord_str} exit at the roundabout{onto}"
        full = f"Enter the roundabout and take the {ord_str} exit{onto}"
        return full, short

    mapping = {
        "TURN_LEFT": "Turn left",
        "TURN_RIGHT": "Turn right",
        "SLIGHT_LEFT": "Turn slight left",
        "SLIGHT_RIGHT": "Turn slight right",
        "SHARP_LEFT": "Make a sharp left",
        "SHARP_RIGHT": "Make a sharp right",
        "UTURN": "Make a U-turn",
        "KEEP_LEFT": "Keep left",
        "KEEP_RIGHT": "Keep right",
        "FORK_LEFT": "Take the left fork",
        "FORK_RIGHT": "Take the right fork",
        "MERGE": "Merge",
    }
    verb = mapping.get(maneuver_type, "Continue")
    if maneuver_type == "UTURN" and not road_name:
        short = "Make a U-turn when possible"
    elif maneuver_type in ("KEEP_LEFT", "KEEP_RIGHT") and road_name:
        short = f"{verb} to stay on {road_name}{toward}"
    else:
        short = f"{verb}{onto}{toward}"
    full = f"{short} and continue for {dist_phrase}"
    return full, short


def _thermal_risk_label(est_tmrt_c: float, shade_pct: int) -> str:
    if est_tmrt_c >= 50.0 or shade_pct <= 15:
        return "high"
    if est_tmrt_c >= 43.0 or shade_pct <= 35:
        return "elevated"
    return "low"


def build_navigation_steps(
    G: nx.MultiDiGraph | None,
    leg_segments: list[list[dict[str, Any]]],
    pitstops: list[dict[str, Any]],
    walk_speed_mps: float = 1.1,
    terminal_stop: bool = False,
    stop_duration_min: float = 5.0,
    dest_label: str = "your destination",
) -> list[dict[str, Any]]:
    """Generate structured turn-by-turn steps across all walking legs and cooling pitstops."""
    steps: list[dict[str, Any]] = []
    cum_dist_m = 0.0
    step_idx = 0

    clean_dest = str(dest_label or "").strip()
    if clean_dest.lower() in ("", "pin", "custom dest", "dest", "destination"):
        clean_dest = "your destination"

    for leg_idx, raw_segs in enumerate(leg_segments):
        segs = [s for s in raw_segs if s]
        if not segs:
            continue

        target_pitstop = pitstops[leg_idx] if leg_idx < len(pitstops) else None
        is_last_leg = leg_idx == len(leg_segments) - 1

        enriched_edges: list[dict[str, Any]] = []
        for seg in segs:
            coords = seg.get("edge_coords") or [[seg["lon"], seg["lat"]]]
            entry_b, exit_b = _segment_entry_exit_bearings(coords, float(seg.get("bearing", 0.0)))
            enriched_edges.append(
                {
                    **seg,
                    "_coords": coords,
                    "_entry_b": entry_b,
                    "_exit_b": exit_b,
                    "_road": _genuine_road_name(seg),
                    "_is_rb": _is_roundabout_seg(seg),
                }
            )

        leg_steps: list[dict[str, Any]] = []
        i = 0
        while i < len(enriched_edges):
            e = enriched_edges[i]

            if e["_is_rb"]:
                rb_start = e
                rb_coords = list(e["_coords"])
                rb_len = float(e["length_m"])
                rb_shade_num = float(e["eff_shade"]) * rb_len
                rb_tmrt_num = float(e.get("est_tmrt_c", 40.0)) * rb_len
                exits_passed = 0
                j = i
                while j < len(enriched_edges) and enriched_edges[j]["_is_rb"]:
                    cur = enriched_edges[j]
                    if j > i:
                        rb_len += float(cur["length_m"])
                        rb_shade_num += float(cur["eff_shade"]) * float(cur["length_m"])
                        rb_tmrt_num += float(cur.get("est_tmrt_c", 40.0)) * float(cur["length_m"])
                        if len(cur["_coords"]) > 1:
                            rb_coords.extend(cur["_coords"][1:])
                    if G is not None and int(cur["v"]) in G:
                        for _, _, odata in G.out_edges(int(cur["v"]), data=True):
                            oj = str(odata.get("junction") or "").lower()
                            if oj not in ("roundabout", "circular"):
                                exits_passed += 1
                                break
                    j += 1

                exit_seg = enriched_edges[j] if j < len(enriched_edges) else None
                exit_road = exit_seg["_road"] if exit_seg else rb_start["_road"]
                exit_num = max(1, exits_passed)
                dur_s = rb_len / max(0.4, walk_speed_mps)
                shade_pct = int(round((rb_shade_num / max(1.0, rb_len)) * 100))
                est_tmrt = round(rb_tmrt_num / max(1.0, rb_len), 1)
                full_inst, short_inst = _format_step_instruction(
                    "ROUNDABOUT",
                    exit_road,
                    rb_len,
                    rb_start["_entry_b"],
                    roundabout_exit=exit_num,
                )
                jctx = _inspect_junction_context(G, int(rb_start.get("u", -1)), str(rb_start.get("highway") or ""))
                leg_steps.append(
                    {
                        "maneuver_type": "ROUNDABOUT",
                        "instruction": full_inst,
                        "short_instruction": short_inst,
                        "road_name": exit_road,
                        "street_name": exit_road or rb_start["street_name"],
                        "direction": _compass_card(rb_start["_entry_b"]),
                        "turn_angle_deg": 0.0,
                        "roundabout_exit": exit_num,
                        "start_location": {"lat": round(rb_coords[0][1], 6), "lon": round(rb_coords[0][0], 6)},
                        "end_location": {"lat": round(rb_coords[-1][1], 6), "lon": round(rb_coords[-1][0], 6)},
                        "distance_m": round(rb_len, 1),
                        "duration_s": round(dur_s, 1),
                        "shade_pct": shade_pct,
                        "est_tmrt_c": est_tmrt,
                        "thermal_risk": _thermal_risk_label(est_tmrt, shade_pct),
                        "highway": str(rb_start.get("highway") or ""),
                        **jctx,
                        "geometry": rb_coords,
                        "_exit_b": enriched_edges[j - 1]["_exit_b"],
                        "_raw": enriched_edges[j - 1],
                    }
                )
                i = j
                continue

            if not leg_steps:
                maneuver = "DEPART"
                turn_angle = 0.0
            else:
                prev_raw = leg_steps[-1]["_raw"]
                prev_exit_b = leg_steps[-1]["_exit_b"]
                maneuver, turn_angle = _classify_maneuver(G, prev_raw, e, prev_exit_b, e["_entry_b"])

            road_name = e["_road"]
            can_coalesce = False
            if leg_steps and maneuver == "STRAIGHT" and leg_steps[-1]["maneuver_type"] != "ROUNDABOUT":
                prev_road = leg_steps[-1]["road_name"]
                if prev_road == road_name:
                    can_coalesce = True
                elif prev_road is None and road_name is None and abs(turn_angle) < 18.0:
                    can_coalesce = True

            if can_coalesce:
                prev_step = leg_steps[-1]
                old_len = prev_step["distance_m"]
                add_len = float(e["length_m"])
                new_len = old_len + add_len
                prev_step["shade_pct"] = int(
                    round((prev_step["shade_pct"] * old_len + (float(e["eff_shade"]) * 100.0) * add_len) / max(1.0, new_len))
                )
                prev_step["est_tmrt_c"] = round(
                    (prev_step["est_tmrt_c"] * old_len + float(e.get("est_tmrt_c", 40.0)) * add_len) / max(1.0, new_len),
                    1,
                )
                prev_step["distance_m"] = round(new_len, 1)
                prev_step["duration_s"] = round(new_len / max(0.4, walk_speed_mps), 1)
                prev_step["thermal_risk"] = _thermal_risk_label(prev_step["est_tmrt_c"], prev_step["shade_pct"])
                if len(e["_coords"]) > 1:
                    prev_step["geometry"].extend(e["_coords"][1:])
                else:
                    prev_step["geometry"].append([e["lon"], e["lat"]])
                prev_step["end_location"] = {
                    "lat": round(prev_step["geometry"][-1][1], 6),
                    "lon": round(prev_step["geometry"][-1][0], 6),
                }
                prev_step["_exit_b"] = e["_exit_b"]
                prev_step["_raw"] = e
                full_inst, short_inst = _format_step_instruction(
                    prev_step["maneuver_type"],
                    prev_step["road_name"],
                    prev_step["distance_m"],
                    e["_entry_b"],
                )
                prev_step["instruction"] = full_inst
                prev_step["short_instruction"] = short_inst
            else:
                len_m = float(e["length_m"])
                dur_s = len_m / max(0.4, walk_speed_mps)
                shade_pct = int(round(float(e["eff_shade"]) * 100))
                est_tmrt = round(float(e.get("est_tmrt_c", 40.0)), 1)
                coords = list(e["_coords"])
                full_inst, short_inst = _format_step_instruction(
                    maneuver,
                    road_name,
                    len_m,
                    e["_entry_b"],
                )
                jctx = _inspect_junction_context(G, int(e.get("u", -1)), str(e.get("highway") or ""))
                leg_steps.append(
                    {
                        "maneuver_type": maneuver,
                        "instruction": full_inst,
                        "short_instruction": short_inst,
                        "road_name": road_name,
                        "street_name": road_name or e["street_name"],
                        "direction": _compass_card(e["_entry_b"]),
                        "turn_angle_deg": turn_angle,
                        "roundabout_exit": None,
                        "start_location": {"lat": round(coords[0][1], 6), "lon": round(coords[0][0], 6)},
                        "end_location": {"lat": round(coords[-1][1], 6), "lon": round(coords[-1][0], 6)},
                        "distance_m": round(len_m, 1),
                        "duration_s": round(dur_s, 1),
                        "shade_pct": shade_pct,
                        "est_tmrt_c": est_tmrt,
                        "thermal_risk": _thermal_risk_label(est_tmrt, shade_pct),
                        "highway": str(e.get("highway") or ""),
                        **jctx,
                        "geometry": coords,
                        "_exit_b": e["_exit_b"],
                        "_raw": e,
                    }
                )
            i += 1

        if target_pitstop and leg_steps:
            last_s = leg_steps[-1]
            p_name = str(target_pitstop.get("name") or "cooling pitstop")
            if last_s["maneuver_type"] in (
                "TURN_LEFT",
                "TURN_RIGHT",
                "SLIGHT_LEFT",
                "SLIGHT_RIGHT",
                "SHARP_LEFT",
                "SHARP_RIGHT",
                "FORK_LEFT",
                "FORK_RIGHT",
            ):
                full_inst, short_inst = _format_step_instruction(
                    last_s["maneuver_type"],
                    last_s["road_name"],
                    last_s["distance_m"],
                    0.0,
                    pitstop_target_name=p_name,
                )
                last_s["instruction"] = full_inst
                last_s["short_instruction"] = short_inst

        for ls in leg_steps:
            ls.pop("_exit_b", None)
            ls.pop("_raw", None)
            dist = ls["distance_m"]
            steps.append(
                {
                    "step_id": f"step_{step_idx}",
                    "index": step_idx,
                    "leg_index": leg_idx,
                    "type": "walk",
                    **ls,
                    "cumulative_start_m": round(cum_dist_m, 1),
                    "cumulative_end_m": round(cum_dist_m + dist, 1),
                    "pitstop": None,
                }
            )
            cum_dist_m += dist
            step_idx += 1

        if target_pitstop is not None:
            p_lat = float(target_pitstop.get("lat", steps[-1]["end_location"]["lat"] if steps else 0.0))
            p_lon = float(target_pitstop.get("lon", steps[-1]["end_location"]["lon"] if steps else 0.0))
            p_name = str(target_pitstop.get("name") or "Cooling Pitstop")
            stay_min = round(stop_duration_min, 1)
            if terminal_stop:
                inst = (
                    f"You have arrived at the emergency cooling shelter: {p_name}. "
                    "Stop moving, cool down, and seek help if needed."
                )
                short = f"Emergency Shelter: {p_name}"
            else:
                inst = (
                    f"You have arrived at your cooling stop: {p_name}. "
                    f"Rest for {int(round(stay_min))} minutes to cool down and hydrate."
                )
                short = f"Cooling Stop ({int(round(stay_min))}m): {p_name}"
            steps.append(
                {
                    "step_id": f"pitstop_{leg_idx}",
                    "index": step_idx,
                    "leg_index": leg_idx,
                    "type": "pitstop",
                    "maneuver_type": "ARRIVE" if terminal_stop else "PITSTOP",
                    "instruction": inst,
                    "short_instruction": short,
                    "road_name": p_name,
                    "street_name": p_name,
                    "direction": (
                        f"EMERGENCY SHELTER ({target_pitstop.get('category_label', 'AC Shelter')})"
                        if terminal_stop
                        else str(target_pitstop.get("category_label", "Cooling Stop"))
                    ),
                    "turn_angle_deg": 0.0,
                    "roundabout_exit": None,
                    "start_location": {"lat": round(p_lat, 6), "lon": round(p_lon, 6)},
                    "end_location": {"lat": round(p_lat, 6), "lon": round(p_lon, 6)},
                    "distance_m": 0.0,
                    "duration_s": round(stay_min * 60.0, 1),
                    "cumulative_start_m": round(cum_dist_m, 1),
                    "cumulative_end_m": round(cum_dist_m, 1),
                    "shade_pct": 100,
                    "est_tmrt_c": 25.0 if target_pitstop.get("has_ac") else 32.0,
                    "thermal_risk": "cooling",
                    "highway": "",
                    "junction_degree": None,
                    "is_complex_junction": False,
                    "crosses_major_road": False,
                    "crossing_caution": None,
                    "geometry": [[round(p_lon, 6), round(p_lat, 6)]],
                    "pitstop": target_pitstop,
                    "cooling_drop_c": target_pitstop.get("cooling_drop_c", 0.5),
                    "duration_min": stay_min,
                }
            )
            step_idx += 1

        if is_last_leg and not terminal_stop and steps:
            end_loc = steps[-1]["end_location"]
            steps.append(
                {
                    "step_id": "arrive_dest",
                    "index": step_idx,
                    "leg_index": leg_idx,
                    "type": "arrive",
                    "maneuver_type": "ARRIVE",
                    "instruction": f"You have reached {clean_dest}.",
                    "short_instruction": f"Arrive at {clean_dest}",
                    "road_name": clean_dest if clean_dest != "your destination" else None,
                    "street_name": clean_dest,
                    "direction": "ARRIVE",
                    "turn_angle_deg": 0.0,
                    "roundabout_exit": None,
                    "start_location": end_loc,
                    "end_location": end_loc,
                    "distance_m": 0.0,
                    "duration_s": 0.0,
                    "cumulative_start_m": round(cum_dist_m, 1),
                    "cumulative_end_m": round(cum_dist_m, 1),
                    "shade_pct": steps[-1]["shade_pct"],
                    "est_tmrt_c": steps[-1]["est_tmrt_c"],
                    "thermal_risk": "low",
                    "highway": "",
                    "junction_degree": None,
                    "is_complex_junction": False,
                    "crosses_major_road": False,
                    "crossing_caution": None,
                    "geometry": [[end_loc["lon"], end_loc["lat"]]],
                    "pitstop": None,
                }
            )
            step_idx += 1

    return steps

