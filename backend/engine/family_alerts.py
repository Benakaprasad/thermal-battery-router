"""Closest Family Member Emergency Escalation & Biometric Heat Alert Builder."""

from __future__ import annotations

import hashlib
import re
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
    """Mask phone number for alert history while preserving last 4 digits."""
    p = sanitize_phone(phone)
    if not p:
        return ""
    return f"{p[:-4].replace(p[3:-4], '*' * max(2, len(p) - 7))}{p[-4:]}" if len(p) > 7 else f"***{p[-4:]}"


def hash_contact(raw: str) -> str:
    return hashlib.sha256((raw or "").encode("utf-8")).hexdigest()[:16]


def build_family_alert(
    route_result: dict[str, Any],
    env: dict[str, Any],
    profile_label: str,
    profile_id: str = "elderly_cardiac",
    city_id: str = "bengaluru",
    patient_origin: dict[str, Any] | None = None,
    clinical_profile: Any | None = None,
    family_name: str = "",
    family_phone: str = "",
    patient_phone: str = "",
) -> dict[str, Any] | None:
    """Build an automated Closest Family Member safety & pickup alert when heat or HR thresholds trigger."""
    fastest = route_result["fastest_direct"]
    safe = route_result["safe_route"]
    is_triage = route_result.get("mode_used") == "emergency_shelter_triage"
    e_reason = route_result.get("emergency_reason")
    if not fastest["breached"] and not route_result["thermal_desert"] and not is_triage:
        return None

    hottest = safe.get("hottest_segment") or fastest.get("hottest_segment") or {}
    hr_bpm = getattr(clinical_profile, "heart_rate_bpm", None)
    meds = list(getattr(clinical_profile, "medication_names", []) or [])
    symptoms = list(getattr(clinical_profile, "symptoms", []) or [])
    safe_cap = float(getattr(clinical_profile, "safe_tcore_c", 38.2))

    if is_triage:
        severity = "EMERGENCY_FAMILY_TRIAGE"
        if e_reason == "severe_heart_rate":
            trigger_reason = f"Watch/Pulse critical alert ({hr_bpm} bpm) — nearest AC shelter override activated"
        elif e_reason == "hr_and_thermal_stress":
            trigger_reason = (
                f"Elevated pulse ({hr_bpm} bpm) combined with rapid radiant heat rise — immediate shelter override"
            )
        else:
            trigger_reason = "Acute heatstroke symptoms reported (dizziness / stopped sweating)"
    elif route_result["thermal_desert"]:
        severity = "CRITICAL_NO_SAFE_STOP"
        trigger_reason = "Even with cooling stops, predicted core temperature exceeds safe threshold"
    else:
        severity = "HEAT_EXPOSURE_WATCH"
        trigger_reason = "Direct fastest path exceeds safe T_core ceiling — pitstop recovery route activated"

    pitstops = route_result.get("selected_pitstops") or []
    nearest_stop = None
    if pitstops:
        p0 = pitstops[0]
        nearest_stop = {
            "name": p0.get("name", "Cooling Shelter"),
            "category_label": p0.get("category_label", "Cooling Stop"),
            "lat": p0.get("lat"),
            "lon": p0.get("lon"),
            "seating_label": p0.get("seating_label", ""),
            "maps_url": (
                f"https://maps.google.com/?q={float(p0['lat']):.5f},{float(p0['lon']):.5f}"
                if p0.get("lat") is not None and p0.get("lon") is not None
                else ""
            ),
        }

    if is_triage:
        action = (
            f"Call right now & pick up / meet at nearest shelter: {nearest_stop['name']}."
            if nearest_stop
            else "Call immediately and arrange urgent AC pickup or call 108."
        )
    elif route_result["thermal_desert"]:
        action = "Advise halting outdoor trip immediately or arrange shaded/AC vehicle pickup."
    elif profile_id == "athlete_runner":
        action = "Monitor smartwatch heart rate; confirm hydration & shaded rest stop completion."
    else:
        action = (
            f"Check in to confirm cooling rest at {nearest_stop['name']} (medication thermal watch)."
            if nearest_stop
            else "Check in during peak heat hours and verify indoor rest."
        )

    snap_orig = route_result.get("origin_snapped") or {}
    p_lat = float((patient_origin or {}).get("lat", snap_orig.get("lat", 0.0)))
    p_lon = float((patient_origin or {}).get("lon", snap_orig.get("lon", 0.0)))
    p_label = str((patient_origin or {}).get("label", hottest.get("street_name", "Live GPS")))
    maps_url = f"https://maps.google.com/?q={p_lat:.5f},{p_lon:.5f}"

    clean_family_name = (family_name or "").strip()[:48] or "Closest Family Member"
    clean_family_phone = sanitize_phone(family_phone)
    clean_patient_phone = sanitize_phone(patient_phone)

    meds_summary = ", ".join(meds) if meds else ("None (Watch-Monitored Runner)" if profile_id == "athlete_runner" else "None")
    hr_summary = f"{hr_bpm} bpm" if hr_bpm is not None else "Not connected"
    sym_summary = ", ".join(s.replace("_", " ") for s in symptoms) if symptoms else "None"
    shelter_line = f"Heading to: {nearest_stop['name']} ({nearest_stop['category_label']}). " if nearest_stop else ""

    share_message = (
        f"[ThermalRoute {severity}] Hi {clean_family_name}, {profile_label} needs heat-safety check-in. "
        f"Trigger: {trigger_reason}. Live GPS: {p_label} ({p_lat:.5f}, {p_lon:.5f}) {maps_url} | "
        f"{shelter_line}Peak T_core: {fastest['peak_tcore_c']}C -> {safe['peak_tcore_c']}C | "
        f"Watch HR: {hr_summary} | Meds: {meds_summary} | Symptoms: {sym_summary}. {action}"
    )

    sms_href = (
        f"sms:{clean_family_phone}?body={quote(share_message)}"
        if clean_family_phone
        else f"sms:?body={quote(share_message)}"
    )
    tel_href = f"tel:{clean_family_phone}" if clean_family_phone else "tel:108"

    return {
        "city_id": city_id,
        "severity": severity,
        "trigger_reason": trigger_reason,
        "auto_triggered": True,
        "family_member_name": clean_family_name,
        "family_phone": clean_family_phone,
        "patient_phone": clean_patient_phone,
        "contact_masked": mask_phone(clean_family_phone or clean_patient_phone),
        "ambient_c": env["temperature_c"],
        "profile": profile_label,
        "profile_id": profile_id,
        "unmitigated_peak_c": fastest["peak_tcore_c"],
        "mitigated_peak_c": safe["peak_tcore_c"],
        "bottleneck_street": hottest.get("street_name", "Exposed Arterial"),
        "bottleneck_shade_pct": hottest.get("shade_pct", 12),
        "recommended_action": action,
        "nearest_safe_stop": nearest_stop,
        "patient_location": {
            "lat": round(p_lat, 5),
            "lon": round(p_lon, 5),
            "label": p_label[:48],
            "maps_url": maps_url,
        },
        "patient_snapshot": {
            "medications": meds,
            "heart_rate_bpm": hr_bpm,
            "symptoms": symptoms,
            "safe_tcore_c": safe_cap,
            "target_shelter": nearest_stop["name"] if nearest_stop else None,
        },
        "share_message": share_message,
        "sms_href": sms_href,
        "tel_href": tel_href,
        "timestamp_ist": route_result["timestamp_ist"],
    }
