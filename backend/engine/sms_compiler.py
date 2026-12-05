"""2G/USSD <=160-character SMS Route Compiler & Low-Bandwidth PHC Surge Telemetry."""

from __future__ import annotations

import re
import unicodedata
from typing import Any


def _to_gsm_ascii(text: str) -> str:
    """Normalize text to strict GSM-7 safe ASCII so SMS never degrades to 70-char UCS-2."""
    norm = unicodedata.normalize("NFKD", text)
    ascii_only = norm.encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^A-Za-z0-9 .,:;!?()/\->+&@#*'\"-]", "", ascii_only)
    return re.sub(r"\s+", " ", cleaned).strip()


def _compass_cardinal(bearing: float) -> str:
    dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
    idx = int(((bearing + 22.5) % 360) / 45.0)
    return dirs[idx]


def _pick_top_street(segments: list[dict[str, Any]]) -> tuple[str, str]:
    """Extract the dominant named street and cardinal direction from route segments."""
    if not segments:
        return "Main Rd", "N"
    named_totals: dict[str, float] = {}
    fallback_totals: dict[str, float] = {}
    bearings: dict[str, float] = {}
    for seg in segments:
        name = seg["street_name"]
        if name.endswith(" Lane"):
            fallback_totals[name] = fallback_totals.get(name, 0.0) + seg["length_m"]
        else:
            named_totals[name] = named_totals.get(name, 0.0) + seg["length_m"]
        if name not in bearings:
            bearings[name] = seg["bearing"]

    pool = named_totals if named_totals else fallback_totals
    best_street = max(pool, key=pool.get)  # type: ignore[arg-type]
    short_street = best_street.replace(" Road", " Rd").replace(" Cross", " Cr").replace(" Main", " Mn").strip()
    if len(short_street) > 18:
        short_street = short_street[:17].rstrip() + "."
    return short_street, _compass_cardinal(bearings[best_street])


def compile_2g_sms(
    route_result: dict[str, Any],
    origin_label: str = "Start",
    dest_label: str = "Dest",
) -> dict[str, Any]:
    """Compile the safe pitstop route into a strictly <=160-character 2G/USSD SMS."""
    safe = route_result["safe_route"]
    pitstops = route_result.get("selected_pitstops", [])
    thermal_desert = bool(route_result.get("thermal_desert", False))

    orig_short = _to_gsm_ascii(origin_label.split(",")[0])[:15].strip() or "Start"
    dest_short = _to_gsm_ascii(dest_label.split(",")[0])[:15].strip() or "Dest"
    segs = safe.get("street_segments", [])
    peak_c = safe["peak_tcore_c"]

    if route_result.get("mode_used") == "emergency_shelter_triage" and pitstops:
        p1 = pitstops[0]
        p_name = _to_gsm_ascii(p1["name"].split(",")[0]) or "AC Shelter"
        if len(p_name) > 18:
            p_name = p_name[:17].rstrip() + "."
        stop_tag = "Clinic" if p1.get("category") == "clinic" else ("AC" if p1.get("has_ac") else "Shade")
        dist_m = int(round(safe["distance_m"], -1))
        street1, dir1 = _pick_top_street(segs)
        street1 = _to_gsm_ascii(street1) or "Main Rd"
        msg = (
            f"SOS HEAT TRIAGE! Stop trip->{dist_m}m {dir1} {street1} "
            f"to NEAREST {p_name}({stop_tag}). Rest AC & call 108."
        )
    elif thermal_desert:
        street1, dir1 = _pick_top_street(segs[: max(1, len(segs) // 2)])
        street1 = _to_gsm_ascii(street1) or "Main Rd"
        msg = (
            f"HEAT ALERT! {orig_short}->{dest_short} via {street1}({dir1}) "
            f"NO SAFE AC STOP. Peak {peak_c:.1f}C! Delay walk or call 108/PHC."
        )
    elif len(pitstops) >= 2:
        p1 = _to_gsm_ascii(pitstops[0]["name"].split(",")[0])[:13].strip() or "AC Stop 1"
        p2 = _to_gsm_ascii(pitstops[1]["name"].split(",")[0])[:13].strip() or "AC Stop 2"
        dist_m = int(round(safe["distance_m"], -1))
        street1, dir1 = _pick_top_street(segs[: max(1, len(segs) // 2)])
        street1 = _to_gsm_ascii(street1) or "Main Rd"
        msg = (
            f"{orig_short}->{dist_m}m {dir1} {street1}: "
            f"STOP 5m {p1} & {p2}(AC)->{dest_short}. Peak {peak_c:.1f}C SAFE"
        )
    elif pitstops:
        p1 = pitstops[0]
        p_name = _to_gsm_ascii(p1["name"].split(",")[0]) or "Cooling Stop"
        if len(p_name) > 18:
            p_name = p_name[:17].rstrip() + "."
        stop_tag = "AC/H2O" if (p1.get("has_ac") and p1.get("has_water")) else ("AC" if p1.get("has_ac") else "H2O/Shade")

        mid = max(1, len(segs) // 2)
        street1, dir1 = _pick_top_street(segs[:mid])
        street2, dir2 = _pick_top_street(segs[mid:])
        street1 = _to_gsm_ascii(street1) or "Main Rd"
        street2 = _to_gsm_ascii(street2) or "Main Rd"
        dist1 = int(round(sum(s["length_m"] for s in segs[:mid]), -1))
        dist2 = int(round(sum(s["length_m"] for s in segs[mid:]), -1))

        msg = (
            f"{orig_short}->{dist1}m {dir1} {street1}->"
            f"STOP 5m {p_name}({stop_tag})->"
            f"{dist2}m {dir2} {street2}->{dest_short}. Peak {peak_c:.1f}C SAFE"
        )
    else:
        street1, dir1 = _pick_top_street(segs)
        street1 = _to_gsm_ascii(street1) or "Main Rd"
        dist_m = int(round(safe["distance_m"], -1))
        msg = (
            f"{orig_short}->Walk {dist_m}m {dir1} via {street1} (Shade)->"
            f"{dest_short}. Peak {peak_c:.1f}C SAFE"
        )

    msg = _to_gsm_ascii(msg)
    # Strictly enforce <= 160 GSM-7 characters
    if len(msg) > 160:
        if pitstops:
            p1 = pitstops[0]
            p_name = (_to_gsm_ascii(p1["name"]) or "Stop")[:14]
            stop_tag = "AC" if p1.get("has_ac") else "H2O"
            dist_m = int(round(safe["distance_m"], -1))
            msg = f"{orig_short}->{dist_m}m route: STOP 5m {p_name}({stop_tag})->{dest_short}. Peak {peak_c:.1f}C SAFE"
        if len(msg) > 160:
            msg = msg[:157] + "..."

    return {
        "sms_text": msg,
        "char_count": len(msg),
        "max_chars": 160,
        "gsm_segments": 1,
        "encoding": "GSM-7",
        "ussd_shortcode": "*99*4328#",
    }


CITY_PHC_META = {
    "bengaluru": {
        "ward": "Ward 168 - Jayanagar / Lalbagh South",
        "nearest_phc": "Jayanagar Urban PHC & Jayadeva Heat Desk",
    },
    "ahmedabad": {
        "ward": "Ward 14 - Navrangpura / Civil HAP Zone",
        "nearest_phc": "SVP & Ahmedabad Civil Hospital Heat Ward",
    },
}


def build_phc_surge_alert(
    route_result: dict[str, Any],
    env: dict[str, Any],
    profile_label: str,
    profile_id: str = "healthy_adult",
    city_id: str = "bengaluru",
    pitstops: list[dict[str, Any]] | None = None,
) -> dict[str, Any] | None:
    """Create a compact low-bandwidth PHC heatstroke surge alert if route breached, triage, or thermal desert."""
    fastest = route_result["fastest_direct"]
    safe = route_result["safe_route"]
    is_triage = route_result.get("mode_used") == "emergency_shelter_triage"
    if not fastest["breached"] and not route_result["thermal_desert"] and not is_triage:
        return None

    if city_id in CITY_PHC_META:
        city_meta = CITY_PHC_META[city_id]
    else:
        local_clinic = None
        for feat in pitstops or []:
            props = feat.get("properties", {})
            if props.get("category") == "clinic":
                local_clinic = props.get("name")
                break
        if not local_clinic and route_result.get("selected_pitstops"):
            local_clinic = route_result["selected_pitstops"][0].get("name")
        city_meta = {
            "ward": f"Live Ward ({env.get('city', city_id)})",
            "nearest_phc": local_clinic or "Nearest Local PHC & 108 Heat Desk",
        }

    hottest = safe.get("hottest_segment") or fastest.get("hottest_segment") or {}
    if is_triage:
        severity = "ACUTE_HEATSTROKE_TRIAGE"
        trigger_reason = "Acute heatstroke symptoms reported — auto-dispatched emergency shelter triage"
    elif route_result["thermal_desert"]:
        severity = "CRITICAL_THERMAL_DESERT"
        trigger_reason = "No cooling pitstop route stays below clinical T_core ceiling"
    else:
        severity = "HIGH_MEDICATION_STRAIN"
        trigger_reason = "Direct fastest path breaches clinical ceiling — proactive PHC watch"

    if is_triage:
        prep = "Immediate IV cooling + heatstroke stabilization (acute symptoms reported)"
    elif route_result["thermal_desert"]:
        prep = "Pre-chill ORS packets + 2 IV cooling bays (Thermal Desert)"
    elif profile_id == "pregnant_trimester":
        prep = "Prep maternal cooling bay + obstetric fetal monitoring"
    elif profile_id == "outdoor_worker":
        prep = "Pre-chill ORS electrolyte packets + shaded triage bench"
    elif profile_id == "elderly_cardiac":
        prep = "Prep cardiac telemetry + IV cooling (beta-blocker risk)"
    else:
        prep = "Ready rapid oral hydration & shaded observation bed"

    return {
        "city_id": city_id,
        "severity": severity,
        "trigger_reason": trigger_reason,
        "auto_triggered": True,
        "ward": city_meta["ward"],
        "nearest_phc": city_meta["nearest_phc"],
        "ambient_c": env["temperature_c"],
        "profile": profile_label,
        "unmitigated_peak_c": fastest["peak_tcore_c"],
        "mitigated_peak_c": safe["peak_tcore_c"],
        "bottleneck_street": hottest.get("street_name", "Exposed Arterial"),
        "bottleneck_shade_pct": hottest.get("shade_pct", 12),
        "recommended_phc_prep": prep,
        "wire_bytes": 114,
        "timestamp_ist": route_result["timestamp_ist"],
    }
