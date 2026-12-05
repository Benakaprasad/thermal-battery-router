"""State-space Thermal-Battery Pitstop Router (Fastest vs. Coolest Direct vs. Pitstop Rescue)."""

from __future__ import annotations

from datetime import datetime, timezone, timedelta
import math
from typing import Any

import networkx as nx
import osmnx as ox

from engine.live_area import enrich_pitstop_seating
from engine.navigation import build_navigation_steps
from engine.thermal_model import (
    BASELINE_TCORE_C,
    ClinicalProfile,
    compute_edge_metrics,
    simulate_path_telemetry,
)

IST = timezone(timedelta(hours=5, minutes=30))
COVERAGE_CENTER = (12.9330, 77.5860)
MAX_COVERAGE_RADIUS_M = 4500.0


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def _collapse_walk_segments(street_segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
    steps: list[dict[str, Any]] = []
    for seg in street_segments:
        name = seg["street_name"]
        card = dirs[int(((seg["bearing"] + 22.5) % 360) / 45.0)]
        shade_pct = int(round(seg["eff_shade"] * 100))
        if steps and steps[-1]["street_name"] == name:
            prev = steps[-1]
            total_m = prev["distance_m"] + seg["length_m"]
            prev["shade_pct"] = int(
                round((prev["shade_pct"] * prev["distance_m"] + shade_pct * seg["length_m"]) / max(1.0, total_m))
            )
            prev["distance_m"] = round(total_m, 1)
        else:
            steps.append(
                {
                    "type": "walk",
                    "street_name": name,
                    "direction": card,
                    "distance_m": round(seg["length_m"], 1),
                    "shade_pct": shade_pct,
                }
            )
    return [s for s in steps if s["distance_m"] >= 15.0] or steps


def _build_turn_steps(
    street_segments: list[dict[str, Any]],
    pitstops: list[dict[str, Any]],
    terminal_stop: bool = False,
    stop_duration_min: float = 5.0,
    leg_segments: list[list[dict[str, Any]]] | None = None,
) -> list[dict[str, Any]]:
    """Build full turn-by-turn walk steps from origin -> cooling pitstop(s) -> destination."""
    if leg_segments and any(leg_segments):
        out: list[dict[str, Any]] = []
        for idx, segs in enumerate(leg_segments):
            leg_walk = _collapse_walk_segments(segs) if segs else []
            out.extend(leg_walk)
            if idx < len(pitstops):
                p = pitstops[idx]
                out.append(
                    {
                        "type": "pitstop",
                        "street_name": p["name"],
                        "direction": (
                            f"EMERGENCY SHELTER ({p['category_label']})"
                            if terminal_stop
                            else p["category_label"]
                        ),
                        "distance_m": 0,
                        "cooling_drop_c": p["cooling_drop_c"],
                        "duration_min": round(stop_duration_min, 1),
                    }
                )
        return out

    walk_steps = _collapse_walk_segments(street_segments) if street_segments else []
    if not pitstops:
        return walk_steps

    if terminal_stop:
        p = pitstops[0]
        return list(walk_steps) + [
            {
                "type": "pitstop",
                "street_name": p["name"],
                "direction": f"EMERGENCY SHELTER ({p['category_label']})",
                "distance_m": 0,
                "cooling_drop_c": p["cooling_drop_c"],
                "duration_min": round(stop_duration_min, 1),
            }
        ]

    if not walk_steps:
        return []

    out = list(walk_steps)
    total_stops = len(pitstops)
    for idx, p in enumerate(pitstops):
        insert_at = max(1, int(round(((idx + 1) / (total_stops + 1)) * len(out))))
        out.insert(
            min(len(out), insert_at + idx),
            {
                "type": "pitstop",
                "street_name": p["name"],
                "direction": p["category_label"],
                "distance_m": 0,
                "cooling_drop_c": p["cooling_drop_c"],
                "duration_min": round(stop_duration_min, 1),
            },
        )
    return out


def _build_weighted_digraph(
    G: nx.MultiDiGraph,
    env: dict[str, Any],
    profile: ClinicalProfile,
) -> nx.DiGraph:
    """Build a lightweight DiGraph with dynamic thermal_cost & length edge weights."""
    DG = nx.DiGraph()
    for u, v, data in G.edges(data=True):
        length_m = float(data.get("length", 25.0))
        _, thermal_cost, _ = compute_edge_metrics(data, env, profile)
        if DG.has_edge(u, v):
            if thermal_cost < DG[u][v]["thermal_cost"]:
                DG[u][v]["thermal_cost"] = thermal_cost
                DG[u][v]["length"] = min(DG[u][v]["length"], length_m)
        else:
            DG.add_edge(u, v, thermal_cost=thermal_cost, length=length_m)
    return DG


def _merge_two_legs(
    leg1: dict[str, Any],
    leg2: dict[str, Any],
    pitstop_props: dict[str, Any],
    stop_duration_min: float = 5.0,
) -> dict[str, Any]:
    """Merge leg1 telemetry, 5-minute cooling pitstop dip, and leg2 telemetry into one route object."""
    coords = list(leg1["coords"])
    if leg2["coords"]:
        coords.extend(leg2["coords"][1:] if len(leg2["coords"]) > 1 else leg2["coords"])

    # Insert an explicit end-of-pitstop recovery point at the exact same distance_m
    recovery_point = {
        "distance_m": round(leg1["distance_m"], 1),
        "elapsed_min": round(leg1["duration_min"] + stop_duration_min, 1),
        "tcore_c": round(leg2["series"][0]["tcore_c"], 3) if leg2["series"] else round(leg1["end_tcore_c"], 3),
        "dehydration_pct": round(leg2["series"][0]["dehydration_pct"], 2) if leg2["series"] else round(leg1["end_dehydration_pct"], 2),
        "is_pitstop": True,
        "pitstop_name": pitstop_props["name"],
    }

    series = list(leg1["series"]) + [recovery_point] + list(leg2["series"][1:])
    peak_tcore = max(leg1["peak_tcore_c"], leg2["peak_tcore_c"])

    total_len = leg1["distance_m"] + (leg2["distance_m"] - leg1["distance_m"])
    w1 = leg1["distance_m"] / max(1.0, total_len)
    w2 = 1.0 - w1
    avg_shade = round(leg1["avg_shade"] * w1 + leg2["avg_shade"] * w2, 3)

    breach_point = leg1["breach_point"] or leg2["breach_point"]
    hottest = leg1["hottest_segment"]
    if leg2["hottest_segment"] and (
        hottest is None or leg2["hottest_segment"]["heat_gain_per_100m"] > hottest["heat_gain_per_100m"]
    ):
        hottest = leg2["hottest_segment"]

    all_segs = list(leg1["street_segments"]) + list(leg2["street_segments"])
    tmrt_len = sum(max(1.0, float(s.get("length_m", 1.0))) for s in all_segs)
    if all_segs and any("est_tmrt_c" in s for s in all_segs):
        avg_tmrt = round(
            sum(float(s.get("est_tmrt_c", 0.0)) * max(1.0, float(s.get("length_m", 1.0))) for s in all_segs)
            / max(1.0, tmrt_len),
            1,
        )
        peak_tmrt = round(max(float(s.get("est_tmrt_c", 0.0)) for s in all_segs), 1)
    else:
        avg_tmrt = round(leg1.get("avg_tmrt_c", 0.0) * w1 + leg2.get("avg_tmrt_c", 0.0) * w2, 1)
        peak_tmrt = round(max(leg1.get("peak_tmrt_c", 0.0), leg2.get("peak_tmrt_c", 0.0)), 1)
    peak_stress_rate = round(
        max(
            float(leg1.get("peak_stress_rate_c_per_min", 0.0)),
            float(leg2.get("peak_stress_rate_c_per_min", 0.0)),
        ),
        4,
    )

    leg_segments = list(leg1.get("leg_segments") or [leg1.get("street_segments", [])]) + list(
        leg2.get("leg_segments") or [leg2.get("street_segments", [])]
    )

    return {
        "distance_m": leg2["distance_m"],
        "duration_min": leg2["duration_min"],
        "peak_tcore_c": round(peak_tcore, 2),
        "end_tcore_c": leg2["end_tcore_c"],
        "end_dehydration_pct": leg2["end_dehydration_pct"],
        "breached": leg1["breached"] or leg2["breached"],
        "breach_point": breach_point,
        "series": series,
        "coords": coords,
        "avg_shade": avg_shade,
        "avg_tmrt_c": avg_tmrt,
        "peak_tmrt_c": peak_tmrt,
        "peak_stress_rate_c_per_min": peak_stress_rate,
        "hottest_segment": hottest,
        "street_segments": all_segs,
        "leg_segments": leg_segments,
    }


def _evaluate_pitstop_drop(
    pitstop: dict[str, Any],
    profile: ClinicalProfile,
    stop_duration_min: float = 5.0,
) -> tuple[float, float]:
    """Return (tcore_drop_c, dehydration_recovery_pct) tailored to pitstop type, stay duration & profile."""
    drop_c = float(pitstop.get("cooling_drop_c", 0.45))
    has_ac = bool(pitstop.get("has_ac"))
    has_water = bool(pitstop.get("has_water"))

    if has_ac:
        # AC shelters achieve strong convective reset even when sweating is pharmacologically impaired
        drop_c = max(drop_c, 0.70 if profile.requires_ac else 0.60)
    elif profile.requires_ac:
        # Impaired sweating/vasodilation gets less benefit from non-AC outdoor shade
        drop_c = round(drop_c * 0.72, 2)
    elif has_water:
        # Outdoor worker / diuretics benefit strongly from rapid cold hydration
        drop_c = max(drop_c, 0.48)

    time_scale = min(1.35, max(0.65, stop_duration_min / 5.0))
    drop_c = round(drop_c * time_scale, 2)
    dehyd_drop = (0.40 if has_water else 0.05) * time_scale
    return drop_c, dehyd_drop


def _pitstop_preference_score(pitstop: dict[str, Any], profile: ClinicalProfile) -> tuple[int, str]:
    """Rank pitstop suitability for the specific clinical profile and return clinical rationale."""
    cat = str(pitstop.get("category", ""))
    prefs = profile.preferred_pitstops
    pref_idx = prefs.index(cat) if cat in prefs else len(prefs)

    if profile.insulin_carrier and pitstop.get("has_ac"):
        rationale = "AC shelter protects insulin potency (<30°C) & restores thermal margin."
    elif "beta_blockers" in profile.medications or "anticholinergics_ssri" in profile.medications or profile.profile_id == "elderly_cardiac":
        if pitstop.get("has_ac"):
            rationale = "AC shelter required: medications/elderly reserve blunt sweating in high heat."
        else:
            rationale = "Fallback shade/water stop; AC shelter unavailable on this stretch."
    elif profile.profile_id == "athlete_runner":
        if pitstop.get("has_water"):
            rationale = "Hydration + shade stop offsets high exertional running heat load."
        else:
            rationale = "Shaded cooling stop lowers exertional T_core along run corridor."
    elif "diuretics" in profile.medications or profile.pre_dehydrated:
        if pitstop.get("has_water"):
            rationale = "Hydration + shade pitstop offsets rapid sweat & diuretic fluid loss."
        else:
            rationale = "Cooling reset stop reduces cumulative heat strain."
    else:
        rationale = "Optimal shaded cooling pitstop along corridor."

    if pitstop.get("seating_label"):
        rationale = f"{rationale} ({pitstop['seating_label']})."
    return pref_idx, rationale


def _select_emergency_triage_shelter(
    G: nx.MultiDiGraph,
    DG: nx.DiGraph,
    orig_node: int,
    active_pitstops: list[dict[str, Any]],
    env: dict[str, Any],
    profile: ClinicalProfile,
    stop_duration_min: float = 5.0,
) -> tuple[dict[str, Any], list[dict[str, Any]], int, bool] | None:
    """Override user destination during acute heatstroke symptoms and find nearest reachable AC/medical shelter."""
    if not active_pitstops:
        return None

    dist_m_from_orig, paths_len = nx.single_source_dijkstra(DG, orig_node, cutoff=3000.0, weight="length")
    best: tuple[float, int, dict[str, Any], list[int]] | None = None

    for feat in active_pitstops:
        props = feat["properties"]
        p_node = int(props["node_id"])
        if p_node not in paths_len:
            continue
        cat = str(props.get("category", ""))
        # Strongly prioritize medical clinics and AC pharmacies within quick reach; never walk far just for water
        if cat == "clinic":
            penalty = 0.0
        elif cat == "ac_pharmacy":
            penalty = 100.0
        elif props.get("has_ac"):
            penalty = 200.0
        else:
            penalty = 700.0

        score = dist_m_from_orig[p_node] + penalty
        if best is None or score < best[0]:
            best = (score, p_node, props, paths_len[p_node])

    if best is None:
        return None

    _, target_node, target_props, triage_nodes = best
    triage_tel = simulate_path_telemetry(G, triage_nodes, env, profile, start_tcore_c=profile.start_tcore_c)
    drop_c, _ = _evaluate_pitstop_drop(target_props, profile, stop_duration_min=stop_duration_min)
    enriched = {
        **target_props,
        "cooling_drop_c": drop_c,
        "pitstop_rationale": (
            "EMERGENCY SHELTER OVERRIDE: Original journey cancelled due to acute cardiac/heat strain. "
            "Shortest path to nearest AC/medical shelter—stop moving, cool down & alert family."
        ),
    }
    return triage_tel, [enriched], target_node, bool(triage_tel["breached"])


def route_thermal_battery(
    G: nx.MultiDiGraph,
    pitstops: list[dict[str, Any]],
    origin: tuple[float, float],
    destination: tuple[float, float],
    env: dict[str, Any],
    profile: ClinicalProfile,
    coverage_center: tuple[float, float] = COVERAGE_CENTER,
    coverage_radius_m: float = MAX_COVERAGE_RADIUS_M,
    unavailable_pitstop_ids: set[str] | None = None,
    stop_duration_min: float = 5.0,
    dest_label: str = "your destination",
) -> dict[str, Any]:
    """Compute Fastest, Coolest Direct, and Pitstop-Rescue routes with Thermal Desert detection."""
    orig_lat, orig_lon = origin
    dest_lat, dest_lon = destination
    stay_min = max(2.0, min(10.0, float(stop_duration_min)))

    if (
        _haversine_m(orig_lat, orig_lon, *coverage_center) > coverage_radius_m
        or _haversine_m(dest_lat, dest_lon, *coverage_center) > coverage_radius_m
    ):
        raise ValueError(
            "Selected pins are outside the cached city neighborhood coverage area (4.2 km zone)."
        )

    blocked = unavailable_pitstop_ids or set()
    active_pitstops = [
        {**feat, "properties": enrich_pitstop_seating(feat["properties"])}
        for feat in pitstops
        if feat["properties"]["id"] not in blocked
    ]

    orig_node = int(ox.distance.nearest_nodes(G, orig_lon, orig_lat))
    dest_node = int(ox.distance.nearest_nodes(G, dest_lon, dest_lat))

    orig_snap_m = _haversine_m(orig_lat, orig_lon, float(G.nodes[orig_node]["y"]), float(G.nodes[orig_node]["x"]))
    dest_snap_m = _haversine_m(dest_lat, dest_lon, float(G.nodes[dest_node]["y"]), float(G.nodes[dest_node]["x"]))
    if orig_snap_m > 600.0 or dest_snap_m > 600.0:
        raise ValueError(
            "Selected point is too far (>600m) from the nearest walkable street in the cached network."
        )

    if orig_node == dest_node:
        raise ValueError("Origin and destination snap to the same street intersection. Choose points further apart.")

    DG = _build_weighted_digraph(G, env, profile)

    try:
        fastest_nodes = nx.shortest_path(DG, orig_node, dest_node, weight="length")
        coolest_nodes = nx.shortest_path(DG, orig_node, dest_node, weight="thermal_cost")
    except nx.NetworkXNoPath as exc:
        raise ValueError("No walkable path exists between these two points (disconnected street island).") from exc

    fastest_tel = simulate_path_telemetry(G, fastest_nodes, env, profile, start_tcore_c=profile.start_tcore_c)
    coolest_tel = simulate_path_telemetry(G, coolest_nodes, env, profile, start_tcore_c=profile.start_tcore_c)

    direct_cost = sum(DG[u][v]["thermal_cost"] for u, v in zip(coolest_nodes[:-1], coolest_nodes[1:]))

    pitstop_tel: dict[str, Any] | None = None
    selected_pitstops: list[dict[str, Any]] = []
    mode_used = "coolest_direct_safe"
    thermal_desert = False
    effective_dest_node = dest_node
    emergency_reason: str | None = None

    acute_symptoms = ("stopped_sweating" in profile.symptoms) or ("dizziness" in profile.symptoms)
    hr_severe_limit = int(getattr(profile, "hr_severe_bpm", 130))
    hr_stress_limit = int(getattr(profile, "hr_stress_bpm", 115))
    stress_rate_limit = 0.032 if profile.profile_id == "athlete_runner" else 0.025
    hr_emergency = profile.heart_rate_bpm is not None and profile.heart_rate_bpm >= hr_severe_limit
    stress_hr_emergency = (
        profile.heart_rate_bpm is not None
        and profile.heart_rate_bpm >= hr_stress_limit
        and fastest_tel["breached"]
        and fastest_tel.get("peak_stress_rate_c_per_min", 0.0) >= stress_rate_limit
    )

    if acute_symptoms or hr_emergency or stress_hr_emergency:
        if acute_symptoms:
            emergency_reason = "symptoms"
        elif hr_emergency:
            emergency_reason = "severe_heart_rate"
        else:
            emergency_reason = "hr_and_thermal_stress"

        triage = _select_emergency_triage_shelter(
            G, DG, orig_node, active_pitstops, env, profile, stop_duration_min=stay_min
        )
        if triage is not None:
            pitstop_tel, selected_pitstops, effective_dest_node, thermal_desert = triage
            mode_used = "emergency_shelter_triage"
        else:
            pitstop_tel = coolest_tel
            mode_used = "thermal_desert_alert"
            thermal_desert = True
    elif not coolest_tel["breached"]:
        # Coolest direct route already stays safely below clinical limit
        pitstop_tel = coolest_tel
        mode_used = "direct_safe"
    else:
        # Search all pre-cached cooling pitstops using two single-source Dijkstra trees
        dist_from_orig, paths_from_orig = nx.single_source_dijkstra(
            DG, orig_node, cutoff=direct_cost * 1.9, weight="thermal_cost"
        )
        DG_rev = DG.reverse(copy=False)
        dist_to_dest, paths_to_dest = nx.single_source_dijkstra(
            DG_rev, dest_node, cutoff=direct_cost * 1.9, weight="thermal_cost"
        )

        best_safe_candidate: tuple[tuple[int, float, float], dict[str, Any], dict[str, Any]] | None = None
        best_fallback_candidate: tuple[tuple[float, float], dict[str, Any], dict[str, Any]] | None = None
        safe_leg1_candidates: list[tuple[float, dict[str, Any], dict[str, Any], float, float]] = []

        # Pre-filter and rank available pitstops by combined thermal cost + clinical preference
        ranked_pitstops: list[tuple[float, dict[str, Any]]] = []
        for feat in active_pitstops:
            props = feat["properties"]
            p_node = int(props["node_id"])
            if p_node in (orig_node, dest_node):
                continue
            if p_node not in paths_from_orig or p_node not in paths_to_dest:
                continue
            total_cost = dist_from_orig[p_node] + dist_to_dest[p_node]
            if total_cost > direct_cost * 2.0:
                continue
            pref_idx, _ = _pitstop_preference_score(props, profile)
            # Nudge preferred pitstop category slightly up in the top-35 candidate pool
            ranked_pitstops.append((total_cost * (1.0 + pref_idx * 0.08), props))

        ranked_pitstops.sort(key=lambda item: item[0])

        for _, props in ranked_pitstops[:35]:
            p_node = int(props["node_id"])

            leg1 = simulate_path_telemetry(G, paths_from_orig[p_node], env, profile, start_tcore_c=profile.start_tcore_c)
            if leg1["breached"]:
                continue  # Would breach BEFORE reaching this pitstop

            drop_c, dehyd_drop = _evaluate_pitstop_drop(props, profile, stop_duration_min=stay_min)
            post_tcore = max(36.9, leg1["end_tcore_c"] - drop_c)
            post_dehyd = max(0.0, leg1["end_dehydration_pct"] - dehyd_drop)

            leg2_nodes = list(reversed(paths_to_dest[p_node]))
            leg2 = simulate_path_telemetry(
                G,
                leg2_nodes,
                env,
                profile,
                start_tcore_c=post_tcore,
                start_distance_m=leg1["distance_m"],
                start_elapsed_min=leg1["duration_min"] + stay_min,
                start_dehydration_pct=post_dehyd,
            )

            pref_idx, rationale = _pitstop_preference_score(props, profile)
            enriched_props = {**props, "cooling_drop_c": drop_c, "pitstop_rationale": rationale}
            merged = _merge_two_legs(leg1, leg2, enriched_props, stop_duration_min=stay_min)
            ac_priority = 0 if (profile.requires_ac and props.get("has_ac")) else 1

            if not merged["breached"]:
                # Prioritize AC when clinically required, then category preference, then peak T_core & distance
                rank = (ac_priority, pref_idx, round(merged["peak_tcore_c"], 2), merged["distance_m"])
                if best_safe_candidate is None or rank < best_safe_candidate[0]:
                    best_safe_candidate = (rank, merged, enriched_props)
            else:
                safe_leg1_candidates.append((merged["peak_tcore_c"], leg1, enriched_props, post_tcore, post_dehyd))
                fb_rank = (merged["peak_tcore_c"], merged["distance_m"])
                if best_fallback_candidate is None or fb_rank < best_fallback_candidate[0]:
                    best_fallback_candidate = (fb_rank, merged, enriched_props)

        if best_safe_candidate is not None:
            _, pitstop_tel, best_props = best_safe_candidate
            selected_pitstops = [best_props]
            mode_used = "pitstop_rescue"
        else:
            # Try a fast 2-stop rescue among top 3 first-leg pitstops & top 8 second-leg pitstops
            safe_leg1_candidates.sort(key=lambda item: item[0])
            second_leg_pool = [props for _, props in ranked_pitstops[:12]]
            two_stop_best = None
            for _, leg1, p1_props, post1_tcore, post1_dehyd in safe_leg1_candidates[:3]:
                p1_node = int(p1_props["node_id"])
                for p2_props in second_leg_pool:
                    p2_node = int(p2_props["node_id"])
                    if p2_node in (orig_node, dest_node, p1_node) or p2_node not in paths_to_dest:
                        continue
                    # Enforce forward progress along origin -> destination (never backtrack toward start)
                    if dist_to_dest[p2_node] >= dist_to_dest[p1_node]:
                        continue
                    try:
                        mid_nodes = nx.shortest_path(DG, p1_node, p2_node, weight="thermal_cost")
                    except nx.NetworkXNoPath:
                        continue
                    leg_mid = simulate_path_telemetry(
                        G,
                        mid_nodes,
                        env,
                        profile,
                        start_tcore_c=post1_tcore,
                        start_distance_m=leg1["distance_m"],
                        start_elapsed_min=leg1["duration_min"] + stay_min,
                        start_dehydration_pct=post1_dehyd,
                    )
                    if leg_mid["breached"]:
                        continue
                    drop2_c, dehyd2_drop = _evaluate_pitstop_drop(p2_props, profile, stop_duration_min=stay_min)
                    post2_tcore = max(36.9, leg_mid["end_tcore_c"] - drop2_c)
                    post2_dehyd = max(0.0, leg_mid["end_dehydration_pct"] - dehyd2_drop)
                    leg_end = simulate_path_telemetry(
                        G,
                        list(reversed(paths_to_dest[p2_node])),
                        env,
                        profile,
                        start_tcore_c=post2_tcore,
                        start_distance_m=leg_mid["distance_m"],
                        start_elapsed_min=leg_mid["duration_min"] + stay_min,
                        start_dehydration_pct=post2_dehyd,
                    )
                    pref2_idx, rat2 = _pitstop_preference_score(p2_props, profile)
                    enriched_p2 = {**p2_props, "cooling_drop_c": drop2_c, "pitstop_rationale": rat2}
                    merged_12 = _merge_two_legs(leg1, leg_mid, p1_props, stop_duration_min=stay_min)
                    merged_all = _merge_two_legs(merged_12, leg_end, enriched_p2, stop_duration_min=stay_min)
                    if not merged_all["breached"]:
                        pref1_idx, _ = _pitstop_preference_score(p1_props, profile)
                        ac_fails = (
                            (0 if p1_props.get("has_ac") else 1) + (0 if p2_props.get("has_ac") else 1)
                            if profile.requires_ac
                            else 0
                        )
                        rank = (ac_fails, pref1_idx + pref2_idx, round(merged_all["peak_tcore_c"], 2), merged_all["distance_m"])
                        if two_stop_best is None or rank < two_stop_best[0]:
                            two_stop_best = (rank, merged_all, [p1_props, enriched_p2])

            if two_stop_best is not None:
                _, pitstop_tel, selected_pitstops = two_stop_best
                mode_used = "double_pitstop_rescue"
            elif best_fallback_candidate is not None:
                _, pitstop_tel, best_props = best_fallback_candidate
                selected_pitstops = [best_props]
                mode_used = "thermal_desert_alert"
                thermal_desert = True
            else:
                pitstop_tel = coolest_tel
                mode_used = "thermal_desert_alert"
                thermal_desert = True

    safe_leg_segs = pitstop_tel.get("leg_segments") or [pitstop_tel.get("street_segments", [])]
    is_triage_mode = mode_used == "emergency_shelter_triage"
    safe_nav_steps = build_navigation_steps(
        G=G,
        leg_segments=safe_leg_segs,
        pitstops=selected_pitstops,
        walk_speed_mps=profile.walk_speed_mps,
        terminal_stop=is_triage_mode,
        stop_duration_min=stay_min,
        dest_label=dest_label,
    )
    fastest_nav_steps = build_navigation_steps(
        G=G,
        leg_segments=fastest_tel.get("leg_segments") or [fastest_tel.get("street_segments", [])],
        pitstops=[],
        walk_speed_mps=profile.walk_speed_mps,
        terminal_stop=False,
        stop_duration_min=stay_min,
        dest_label=dest_label,
    )
    coolest_nav_steps = build_navigation_steps(
        G=G,
        leg_segments=coolest_tel.get("leg_segments") or [coolest_tel.get("street_segments", [])],
        pitstops=[],
        walk_speed_mps=profile.walk_speed_mps,
        terminal_stop=False,
        stop_duration_min=stay_min,
        dest_label=dest_label,
    )

    fastest_tel_out = {**fastest_tel, "navigation_steps": fastest_nav_steps}
    coolest_tel_out = {**coolest_tel, "navigation_steps": coolest_nav_steps}
    safe_tel_out = {**pitstop_tel, "navigation_steps": safe_nav_steps}

    return {
        "timestamp_ist": datetime.now(IST).isoformat(timespec="seconds"),
        "origin_snapped": {
            "node_id": orig_node,
            "lat": round(float(G.nodes[orig_node]["y"]), 6),
            "lon": round(float(G.nodes[orig_node]["x"]), 6),
        },
        "destination_snapped": {
            "node_id": effective_dest_node,
            "lat": round(float(G.nodes[effective_dest_node]["y"]), 6),
            "lon": round(float(G.nodes[effective_dest_node]["x"]), 6),
        },
        "mode_used": mode_used,
        "triage_override": is_triage_mode,
        "emergency_reason": emergency_reason,
        "stop_duration_min": round(stay_min, 1),
        "thermal_desert": thermal_desert,
        "selected_pitstops": selected_pitstops,
        "turn_steps": _build_turn_steps(
            pitstop_tel.get("street_segments", []),
            selected_pitstops,
            terminal_stop=is_triage_mode,
            stop_duration_min=stay_min,
            leg_segments=safe_leg_segs,
        ),
        "navigation_steps": safe_nav_steps,
        "fastest_direct": fastest_tel_out,
        "coolest_direct": coolest_tel_out,
        "safe_route": safe_tel_out,
    }
