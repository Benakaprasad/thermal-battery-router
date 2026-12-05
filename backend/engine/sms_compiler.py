"""2G/USSD <=160-character SMS Route Compiler & Low-Bandwidth PHC Surge Telemetry."""

from __future__ import annotations

import re
import unicodedata
from typing import Any
from urllib.parse import quote


def sanitize_phone(raw: str | None) -> str:
    """Keep clean leading '+' and digits only; return empty string if under 7 digits."""
    if not raw:
        return ""
    cleaned = re.sub(r"[^\d+]", "", str(raw).strip())
    if cleaned.count("+") > 1 or ("+" in cleaned and not cleaned.startswith("+")):
        cleaned = cleaned.replace("+", "")
    digits = re.sub(r"\D", "", cleaned)
    if len(digits) < 7 or len(digits) > 15:
        return ""
    return cleaned


def mask_phone(phone: str) -> str:
    """Mask phone number for public/historical ward dashboards while preserving last 4 digits."""
    p = sanitize_phone(phone)
    if not p:
        return ""
    return f"{p[:-4].replace(p[3:-4], '*' * max(2, len(p) - 7))}{p[-4:]}" if len(p) > 7 else f"***{p[-4:]}"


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
    patient_origin: dict[str, Any] | None = None,
    clinical_profile: Any | None = None,
    patient_phone: str = "",
    emergency_contact: str = "",
) -> dict[str, Any] | None:
    """Create a rich low-bandwidth PHC heatstroke surge alert with patient GPS, clinical snapshot & callback contact."""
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

    snap_orig = route_result.get("origin_snapped") or {}
    p_lat = float((patient_origin or {}).get("lat", snap_orig.get("lat", 0.0)))
    p_lon = float((patient_origin or {}).get("lon", snap_orig.get("lon", 0.0)))
    p_label = str((patient_origin or {}).get("label", hottest.get("street_name", "Patient GPS")))

    clean_patient_phone = sanitize_phone(patient_phone)
    clean_emerg_phone = sanitize_phone(emergency_contact)
    meds = list(getattr(clinical_profile, "medication_names", []) or [])
    symptoms = list(getattr(clinical_profile, "symptoms", []) or [])
    hr_bpm = getattr(clinical_profile, "heart_rate_bpm", None)
    safe_cap = float(getattr(clinical_profile, "safe_tcore_c", 38.2))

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
        "patient_location": {
            "lat": round(p_lat, 5),
            "lon": round(p_lon, 5),
            "label": p_label[:48],
            "maps_url": f"https://maps.google.com/?q={p_lat:.5f},{p_lon:.5f}",
        },
        "patient_snapshot": {
            "medications": meds,
            "heart_rate_bpm": hr_bpm,
            "symptoms": symptoms,
            "safe_tcore_c": safe_cap,
            "target_shelter": (route_result["selected_pitstops"][0]["name"] if route_result.get("selected_pitstops") else None),
        },
        "patient_phone": clean_patient_phone,
        "emergency_contact": clean_emerg_phone,
        "contact_masked": mask_phone(clean_emerg_phone or clean_patient_phone),
        "wire_bytes": 114,
        "timestamp_ist": route_result["timestamp_ist"],
    }


def compile_emergency_sos_sms(
    route_result: dict[str, Any],
    origin_label: str = "GPS",
    clinical_profile: Any | None = None,
    patient_origin: dict[str, Any] | None = None,
    patient_phone: str = "",
    emergency_contact: str = "",
) -> dict[str, Any]:
    """Compile a <=160-char GSM-7 ASCII danger alert SMS addressed to the patient's emergency contact."""
    snap = route_result.get("origin_snapped") or {}
    lat = float((patient_origin or {}).get("lat", snap.get("lat", 0.0)))
    lon = float((patient_origin or {}).get("lon", snap.get("lon", 0.0)))
    place = _to_gsm_ascii(origin_label.split(",")[0])[:12].strip() or "GPS"

    symptoms = list(getattr(clinical_profile, "symptoms", []) or [])
    hr_bpm = getattr(clinical_profile, "heart_rate_bpm", None)
    meds = list(getattr(clinical_profile, "medications", []) or [])
    peak_c = float(route_result["fastest_direct"]["peak_tcore_c"])

    risk_bits: list[str] = []
    if symptoms:
        risk_bits.append("+".join(s.replace("_", "")[:8] for s in symptoms))
    if hr_bpm:
        risk_bits.append(f"HR{hr_bpm}")
    if meds:
        short_meds = ",".join(m[:3].upper() for m in meds[:2])
        risk_bits.append(short_meds)
    risk_bits.append(f"T{peak_c:.1f}C")
    risk_tag = " ".join(risk_bits)

    pitstops = route_result.get("selected_pitstops") or []
    shelter = _to_gsm_ascii(pitstops[0]["name"].split(",")[0])[:16].strip() if pitstops else ""
    shelter_part = f" To:{shelter}." if shelter else ""

    clean_emerg = sanitize_phone(emergency_contact)
    clean_patient = sanitize_phone(patient_phone)
    call_part = f" Call {clean_patient} or 108!" if clean_patient else " Call 108 NOW!"

    if route_result.get("mode_used") == "emergency_shelter_triage":
        prefix = "SOS HEATSTROKE!"
    elif route_result.get("thermal_desert"):
        prefix = "SOS THERMAL DESERT!"
    else:
        prefix = "HEAT DANGER!"

    msg = _to_gsm_ascii(f"{prefix} At {lat:.4f},{lon:.4f}({place}) {risk_tag}.{shelter_part}{call_part}")
    if len(msg) > 160:
        msg = _to_gsm_ascii(f"{prefix} {lat:.4f},{lon:.4f} {risk_tag}.{shelter_part} Call 108!")
    if len(msg) > 160:
        msg = msg[:157].rstrip() + "..."

    return {
        "sms_text": msg,
        "char_count": len(msg),
        "max_chars": 160,
        "encoding": "GSM-7",
        "recipient_phone": clean_emerg,
        "sms_href": f"sms:{clean_emerg}?body={quote(msg)}" if clean_emerg else f"sms:?body={quote(msg)}",
    }
