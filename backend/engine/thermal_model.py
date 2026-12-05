"""Clinical pharmacological thermoregulation & meter-by-meter Core Temp simulation."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import networkx as nx

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
MEDICATIONS_PATH = DATA_DIR / "medications.json"

BASELINE_TCORE_C = 37.0


def load_clinical_catalog() -> dict[str, Any]:
    return json.loads(MEDICATIONS_PATH.read_text(encoding="utf-8"))


@dataclass(frozen=True)
class ClinicalProfile:
    profile_id: str
    profile_label: str
    medications: tuple[str, ...]
    medication_names: tuple[str, ...]
    cooling_efficiency: float
    safe_tcore_c: float
    walk_speed_mps: float
    dehydration_multiplier: float
    insulin_carrier: bool
    pre_dehydrated: bool
    heart_rate_bpm: int | None
    symptoms: tuple[str, ...]
    start_tcore_c: float
    preferred_pitstops: tuple[str, ...]
    requires_ac: bool
    mechanisms: tuple[str, ...]
    metabolic_load: float = 1.0
    hr_severe_bpm: int = 130
    hr_stress_bpm: int = 115


def resolve_clinical_profile(
    profile_id: str,
    medication_ids: list[str] | None = None,
    pre_dehydrated: bool = False,
    heart_rate_bpm: int | None = None,
    symptoms: list[str] | None = None,
) -> ClinicalProfile:
    """Resolve Elderly+Meds or Watch-Connected Athlete profile into thermal physiology coefficients."""
    catalog = load_clinical_catalog()
    profiles_by_id = {p["id"]: p for p in catalog["profiles"]}
    meds_by_id = {m["id"]: m for m in catalog["medications"]}

    prof = profiles_by_id.get(profile_id, profiles_by_id["elderly_cardiac"])
    selected_med_ids = list(dict.fromkeys(medication_ids if medication_ids is not None else prof["default_medications"]))
    selected_symptoms = list(dict.fromkeys(symptoms or []))

    cooling_eff = float(prof["base_cooling_efficiency"])
    safe_cap = float(prof["base_safe_tcore_c"])
    dehyd_mult = float(prof["dehydration_multiplier"])
    walk_speed = float(prof["walk_speed_mps"])
    metabolic_load = float(prof.get("metabolic_load", 1.0))
    hr_severe = int(prof.get("hr_severe_bpm", 130))
    hr_stress = int(prof.get("hr_stress_bpm", 115))
    med_names: list[str] = []
    mechanisms: list[str] = []
    insulin_carrier = False

    for mid in selected_med_ids:
        med = meds_by_id.get(mid)
        if not med:
            continue
        med_names.append(med["name"])
        mechanisms.append(f"{med['name']}: {med['cdc_mechanism']}")
        cooling_eff *= float(med["cooling_factor"])
        safe_cap = min(safe_cap, float(med["safe_tcore_cap_c"]))
        dehyd_mult = max(dehyd_mult, float(med["dehydration_factor"]))
        if mid == "insulin_carrier":
            insulin_carrier = True

    if prof["id"] == "elderly_cardiac" and "beta_blockers" in selected_med_ids:
        # Beta-blockers blunt compensatory tachycardia, so even 108-120 bpm signals critical strain
        hr_severe = 120
        hr_stress = 108

    start_tcore = BASELINE_TCORE_C
    if pre_dehydrated:
        start_tcore += 0.25
        cooling_eff *= 0.90
        dehyd_mult *= 1.25
        mechanisms.append("Pre-Activity Dehydration / Fasting: +0.25C baseline T_core & reduced sweat reserve.")

    if prof["id"] == "athlete_runner":
        mechanisms.append(
            f"Exertional Metabolic Load ({metabolic_load:.2f}x at ~{walk_speed * 3.6:.1f} km/h): "
            f"Watch HR zones calibrated for runners (Strain >= {hr_stress} bpm, Emergency >= {hr_severe} bpm)."
        )
        if heart_rate_bpm is not None and heart_rate_bpm >= hr_stress:
            hr_penalty = max(0.76, 1.0 - (heart_rate_bpm - hr_stress) * 0.007)
            cooling_eff *= hr_penalty
            safe_cap = min(safe_cap, 38.2 if heart_rate_bpm >= hr_severe else 38.4)
            mechanisms.append(
                f"Watch Exertional Strain ({heart_rate_bpm} bpm): Thermal ceiling tightened to {safe_cap:.1f}C."
            )
    elif heart_rate_bpm is not None and heart_rate_bpm >= 105:
        hr_penalty = max(0.76, 1.0 - (heart_rate_bpm - 100) * 0.004)
        cooling_eff *= hr_penalty
        if heart_rate_bpm >= hr_severe:
            safe_cap = min(safe_cap, 37.9)
        else:
            safe_cap = min(safe_cap, 38.0 if heart_rate_bpm >= hr_stress else 38.1)
        mechanisms.append(
            f"Elevated Pulse ({heart_rate_bpm} bpm): Cardiovascular thermal strain narrows safe T_core ceiling to {safe_cap:.1f}C."
        )

    if "dizziness" in selected_symptoms:
        safe_cap = min(safe_cap, 37.9)
        walk_speed *= 0.88
        mechanisms.append("Symptom (Dizziness / Lightheadedness): Early heat exhaustion sign; ceiling tightened to 37.9C.")

    if "stopped_sweating" in selected_symptoms:
        cooling_eff *= 0.78
        safe_cap = min(safe_cap, 37.9)
        mechanisms.append("Symptom (Anhidrosis / Stopped Sweating): Evaporative cooling failure; urgent AC pitstop required.")

    # Determine profile-specific ideal cooling point categories
    if prof["id"] == "athlete_runner" and not insulin_carrier and not selected_symptoms:
        preferred_pitstops = ("water_kiosk", "shaded_park", "ac_pharmacy", "metro_ac", "clinic")
        requires_ac = False
    elif insulin_carrier or "beta_blockers" in selected_med_ids or "anticholinergics_ssri" in selected_med_ids or prof["id"] == "elderly_cardiac":
        preferred_pitstops = ("ac_pharmacy", "clinic", "metro_ac", "water_kiosk", "shaded_park")
        requires_ac = True
    elif "diuretics" in selected_med_ids or pre_dehydrated:
        preferred_pitstops = ("water_kiosk", "shaded_park", "ac_pharmacy", "metro_ac", "clinic")
        requires_ac = False
    else:
        preferred_pitstops = ("shaded_park", "water_kiosk", "metro_ac", "ac_pharmacy", "clinic")
        requires_ac = False

    cooling_eff = round(max(0.45, min(1.0, cooling_eff)), 3)
    return ClinicalProfile(
        profile_id=prof["id"],
        profile_label=prof["label"],
        medications=tuple(selected_med_ids),
        medication_names=tuple(med_names),
        cooling_efficiency=cooling_eff,
        safe_tcore_c=round(safe_cap, 2),
        walk_speed_mps=round(walk_speed, 2),
        dehydration_multiplier=round(dehyd_mult, 2),
        insulin_carrier=insulin_carrier,
        pre_dehydrated=pre_dehydrated,
        heart_rate_bpm=heart_rate_bpm,
        symptoms=tuple(selected_symptoms),
        start_tcore_c=round(start_tcore, 2),
        preferred_pitstops=preferred_pitstops,
        requires_ac=requires_ac,
        mechanisms=tuple(mechanisms),
        metabolic_load=metabolic_load,
        hr_severe_bpm=hr_severe,
        hr_stress_bpm=hr_stress,
    )


def compute_edge_effective_shade(
    static_shade: float,
    bearing_deg: float,
    solar_azimuth_deg: float,
    sun_intensity: float,
) -> float:
    """Adjust static tree/park shade with solar street-canyon alignment."""
    # Streets perpendicular to sun rays get lateral building shade; aligned streets get full sun down corridor
    angle_diff = math.radians(bearing_deg - solar_azimuth_deg)
    alignment = abs(math.cos(angle_diff))
    canyon_shade_bonus = (1.0 - alignment) * 0.22 * sun_intensity
    return min(0.92, max(0.05, static_shade + canyon_shade_bonus))


def compute_edge_thermal_rate_per_min(
    eff_shade: float,
    env: dict[str, Any],
    profile: ClinicalProfile,
) -> float:
    """Return net core temperature rise rate (deg C / min) for a given edge shade and clinical profile."""
    temp_c = float(env["temperature_c"])
    rh_pct = float(env["relative_humidity_pct"])
    wind_mps = float(env["wind_speed_mps"])
    shortwave = float(env["shortwave_radiation_wm2"])
    sun_intensity = float(env["sun_intensity"])

    # Apparent ambient + wet-bulb thermal drive
    heat_drive = max(0.0, (temp_c - 26.0) * 0.0018 + max(0.0, rh_pct - 35.0) * 0.0004)
    sun_exposure = (1.0 - eff_shade) * sun_intensity
    # Direct solar radiation creates sharp thermal divergence between exposed asphalt and shaded avenues
    solar_drive = sun_exposure * (shortwave / 900.0) * 0.140

    gain_rate = (0.032 * profile.metabolic_load) + heat_drive + solar_drive

    # Evaporative + vasodilatory cooling capacity attenuated by medication cooling_efficiency & high humidity
    humidity_attenuation = max(0.42, 1.0 - max(0.0, rh_pct - 40.0) * 0.005)
    base_cool_rate = (0.056 + min(0.016, wind_mps * 0.005)) * humidity_attenuation
    cool_rate = profile.cooling_efficiency * base_cool_rate

    net_rate = gain_rate - cool_rate
    # Keep a low floor so sunny vs. shaded edges never collapse onto the same clamped rate
    floor_rate = 0.003 if temp_c >= 30.0 else 0.001
    return max(floor_rate, net_rate)


def compute_edge_metrics(
    edge_data: dict[str, Any],
    env: dict[str, Any],
    profile: ClinicalProfile,
) -> tuple[float, float, float]:
    """Return (delta_tcore_c, thermal_cost_weight, effective_shade) for a single graph edge."""
    length_m = float(edge_data.get("length", 25.0))
    static_shade = float(edge_data.get("shade_score", 0.25))
    bearing = float(edge_data.get("bearing", 0.0))

    eff_shade = compute_edge_effective_shade(
        static_shade=static_shade,
        bearing_deg=bearing,
        solar_azimuth_deg=float(env["solar_azimuth_deg"]),
        sun_intensity=float(env["sun_intensity"]),
    )
    rate_per_min = compute_edge_thermal_rate_per_min(eff_shade, env, profile)
    walk_min = (length_m / profile.walk_speed_mps) / 60.0
    delta_tcore = rate_per_min * walk_min

    # Strongly prefer shaded corridors over exposed asphalt while preventing extreme >2x detours
    thermal_cost = (delta_tcore * 6500.0) + (length_m * 0.14)
    return delta_tcore, thermal_cost, eff_shade


def simulate_path_telemetry(
    G: nx.MultiDiGraph,
    node_path: list[int],
    env: dict[str, Any],
    profile: ClinicalProfile,
    start_tcore_c: float = BASELINE_TCORE_C,
    start_distance_m: float = 0.0,
    start_elapsed_min: float = 0.0,
    start_dehydration_pct: float = 0.0,
) -> dict[str, Any]:
    """Simulate meter-by-meter T_core and dehydration along a node path."""
    if not node_path or len(node_path) < 2:
        return {
            "distance_m": round(start_distance_m, 1),
            "duration_min": round(start_elapsed_min, 1),
            "peak_tcore_c": round(start_tcore_c, 2),
            "end_tcore_c": round(start_tcore_c, 2),
            "end_dehydration_pct": round(start_dehydration_pct, 2),
            "breached": start_tcore_c > profile.safe_tcore_c,
            "breach_point": None,
            "series": [],
            "coords": [],
            "avg_shade": 0.5,
            "hottest_segment": None,
            "street_segments": [],
        }

    tcore = start_tcore_c
    dist_m = start_distance_m
    elapsed_min = start_elapsed_min
    dehyd_pct = start_dehydration_pct
    peak_tcore = start_tcore_c
    breach_point: dict[str, Any] | None = None

    first_node = G.nodes[node_path[0]]
    coords: list[list[float]] = [[round(float(first_node["x"]), 6), round(float(first_node["y"]), 6)]]
    series: list[dict[str, Any]] = [
        {
            "distance_m": round(dist_m, 1),
            "elapsed_min": round(elapsed_min, 1),
            "tcore_c": round(tcore, 3),
            "dehydration_pct": round(dehyd_pct, 2),
        }
    ]

    weighted_shade_sum = 0.0
    weighted_tmrt_sum = 0.0
    peak_tmrt = float(env["temperature_c"])
    segment_length_sum = 0.0
    peak_stress_rate = 0.0
    hottest_segment: dict[str, Any] | None = None
    street_segments: list[dict[str, Any]] = []

    temp_c = float(env["temperature_c"])
    sun_intensity = float(env["sun_intensity"])
    shortwave = float(env["shortwave_radiation_wm2"])

    for u, v in zip(node_path[:-1], node_path[1:]):
        edge_dict = G.get_edge_data(u, v)
        if not edge_dict:
            continue
        # Pick the edge key with minimum length when parallel edges exist
        best_edge = min(edge_dict.values(), key=lambda d: float(d.get("length", 50.0)))

        length_m = float(best_edge.get("length", 25.0))
        delta_t, _, eff_shade = compute_edge_metrics(best_edge, env, profile)
        est_tmrt = round(temp_c + (1.0 - eff_shade) * sun_intensity * (shortwave / 900.0) * 18.0, 1)
        walk_min = (length_m / profile.walk_speed_mps) / 60.0
        stress_rate = delta_t / max(0.05, walk_min)
        peak_stress_rate = max(peak_stress_rate, stress_rate)
        peak_tmrt = max(peak_tmrt, est_tmrt)

        # Dehydration rises ~0.045% per minute in heat, scaled by diuretics/outdoor load
        sun_bonus = 1.0 + (1.0 - eff_shade) * 0.45
        delta_dehyd = walk_min * 0.042 * profile.dehydration_multiplier * sun_bonus

        prev_tcore = tcore
        tcore += delta_t
        dist_m += length_m
        elapsed_min += walk_min
        dehyd_pct += delta_dehyd
        peak_tcore = max(peak_tcore, tcore)

        weighted_shade_sum += eff_shade * length_m
        weighted_tmrt_sum += est_tmrt * length_m
        segment_length_sum += length_m

        u_node_pos = G.nodes[u]
        ux, uy = round(float(u_node_pos["x"]), 6), round(float(u_node_pos["y"]), 6)
        v_node = G.nodes[v]
        vx, vy = round(float(v_node["x"]), 6), round(float(v_node["y"]), 6)

        geom = best_edge.get("geometry")
        if geom is not None:
            geom_coords = [[round(float(x), 6), round(float(y), 6)] for x, y in geom.coords]
            if len(geom_coords) > 1:
                edge_coords = geom_coords
                coords.extend(geom_coords[1:])
            else:
                edge_coords = [[ux, uy], [vx, vy]]
                coords.append([vx, vy])
        else:
            edge_coords = [[ux, uy], [vx, vy]]
            coords.append([vx, vy])

        street_name = str(best_edge.get("street_name", "Street"))
        raw_name_val = best_edge.get("name", "")
        if isinstance(raw_name_val, list):
            raw_name = str(raw_name_val[0] if raw_name_val else "")
        else:
            raw_name = str(raw_name_val or "")
        bearing = float(best_edge.get("bearing", 0.0))
        highway = str(best_edge.get("highway_clean", best_edge.get("highway", "")) or "")
        junction = str(best_edge.get("junction", "") or "")
        street_segments.append(
            {
                "u": int(u),
                "v": int(v),
                "street_name": street_name,
                "raw_name": raw_name,
                "highway": highway,
                "junction": junction,
                "length_m": round(length_m, 1),
                "bearing": round(bearing, 1),
                "eff_shade": round(eff_shade, 2),
                "est_tmrt_c": est_tmrt,
                "delta_tcore_c": round(delta_t, 4),
                "lat": vy,
                "lon": vx,
                "edge_coords": edge_coords,
            }
        )

        # Track hottest 100m-scale segment for municipal ROI
        rate_per_100m = (delta_t / max(10.0, length_m)) * 100.0
        if hottest_segment is None or rate_per_100m > hottest_segment["heat_gain_per_100m"]:
            hottest_segment = {
                "street_name": street_name,
                "length_m": round(length_m, 1),
                "shade_pct": round(eff_shade * 100),
                "heat_gain_per_100m": round(rate_per_100m, 3),
                "lat": vy,
                "lon": vx,
            }

        if breach_point is None and tcore > profile.safe_tcore_c:
            # Interpolate exact breach meter along this edge
            frac = (profile.safe_tcore_c - prev_tcore) / max(1e-6, delta_t)
            frac = max(0.0, min(1.0, frac))
            u_node = G.nodes[u]
            breach_lat = float(u_node["y"]) + frac * (float(v_node["y"]) - float(u_node["y"]))
            breach_lon = float(u_node["x"]) + frac * (float(v_node["x"]) - float(u_node["x"]))
            breach_m = (dist_m - length_m) + frac * length_m
            breach_point = {
                "distance_m": round(breach_m, 1),
                "elapsed_min": round((elapsed_min - walk_min) + frac * walk_min, 1),
                "tcore_c": round(profile.safe_tcore_c, 2),
                "lat": round(breach_lat, 6),
                "lon": round(breach_lon, 6),
                "street_name": street_name,
            }

        series.append(
            {
                "distance_m": round(dist_m, 1),
                "elapsed_min": round(elapsed_min, 1),
                "tcore_c": round(tcore, 3),
                "dehydration_pct": round(dehyd_pct, 2),
            }
        )

    avg_shade = (weighted_shade_sum / segment_length_sum) if segment_length_sum > 0 else 0.5
    avg_tmrt = (weighted_tmrt_sum / segment_length_sum) if segment_length_sum > 0 else temp_c
    return {
        "distance_m": round(dist_m, 1),
        "duration_min": round(elapsed_min, 1),
        "peak_tcore_c": round(peak_tcore, 2),
        "end_tcore_c": round(tcore, 2),
        "end_dehydration_pct": round(dehyd_pct, 2),
        "breached": breach_point is not None or peak_tcore > profile.safe_tcore_c,
        "breach_point": breach_point,
        "series": series,
        "coords": coords,
        "avg_shade": round(avg_shade, 3),
        "avg_tmrt_c": round(avg_tmrt, 1),
        "peak_tmrt_c": round(peak_tmrt, 1),
        "peak_stress_rate_c_per_min": round(peak_stress_rate, 4),
        "hottest_segment": hottest_segment,
        "street_segments": street_segments,
        "leg_segments": [street_segments],
    }
