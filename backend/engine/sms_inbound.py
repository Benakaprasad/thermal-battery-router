"""Two-way inbound 2G SMS parser, fuzzy landmark resolver, session disambiguator, and rate limiter."""

from __future__ import annotations

from difflib import SequenceMatcher
import hashlib
import re
import threading
import time
from typing import Any

from engine.sms_compiler import _to_gsm_ascii

PROFILE_CODE_MAP = {
    "H": ("healthy_adult", []),
    "HEALTHY": ("healthy_adult", []),
    "E": ("elderly_cardiac", ["beta_blockers", "diuretics"]),
    "ELDERLY": ("elderly_cardiac", ["beta_blockers", "diuretics"]),
    "CARDIAC": ("elderly_cardiac", ["beta_blockers", "diuretics"]),
    "P": ("pregnant_trimester", []),
    "PREGNANT": ("pregnant_trimester", []),
    "W": ("outdoor_worker", ["anticholinergics_ssri"]),
    "WORKER": ("outdoor_worker", ["anticholinergics_ssri"]),
    "OUTDOOR": ("outdoor_worker", ["anticholinergics_ssri"]),
}

_ABBREVS = {
    "HOSP": "HOSPITAL",
    "CIR": "CIRCLE",
    "STN": "STATION",
    "RD": "ROAD",
    "MTR": "METRO",
}

_SESSION_LOCK = threading.Lock()
_PENDING_SESSIONS: dict[str, dict[str, Any]] = {}
_RATE_WINDOW: dict[str, list[float]] = {}
_MAX_REQ_PER_MIN = 12
_SESSION_TTL_S = 300.0


def hash_sender(raw_sender: str) -> str:
    """Hash phone number one-way so raw numbers are never retained in memory or logs."""
    cleaned = re.sub(r"\s+", "", raw_sender or "demo_user")
    return hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:16]


def check_sender_rate_limit(sender_hash: str, max_per_min: int = _MAX_REQ_PER_MIN) -> bool:
    now = time.time()
    with _SESSION_LOCK:
        hits = [t for t in _RATE_WINDOW.get(sender_hash, []) if (now - t) < 60.0]
        if len(hits) >= max_per_min:
            _RATE_WINDOW[sender_hash] = hits
            return False
        hits.append(now)
        _RATE_WINDOW[sender_hash] = hits
        return True


def _normalize_place(text: str) -> str:
    ascii_text = _to_gsm_ascii(text).upper()
    tokens = []
    for tok in re.split(r"[^A-Z0-9]+", ascii_text):
        if not tok:
            continue
        tokens.append(_ABBREVS.get(tok, tok))
    return " ".join(tokens)


def build_landmark_index(
    presets_by_city: dict[str, list[dict[str, Any]]],
    cities: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Build searchable landmark catalog from city presets and named cooling stops."""
    entries: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()

    for cid, plist in presets_by_city.items():
        for p in plist:
            for pt in (p["origin"], p["destination"]):
                label = str(pt["label"])
                key = (cid, _normalize_place(label))
                if key not in seen_keys:
                    seen_keys.add(key)
                    entries.append(
                        {
                            "city_id": cid,
                            "label": label,
                            "norm": key[1],
                            "lat": float(pt["lat"]),
                            "lon": float(pt["lon"]),
                            "priority": 2,
                        }
                    )

    for cid, city in cities.items():
        for feat in city["pitstops_fc"]["features"]:
            props = feat["properties"]
            name = str(props["name"])
            if "#" in name:
                continue  # skip unnamed generated labels like 'Water Kiosk #12'
            norm = _normalize_place(name)
            key = (cid, norm)
            if norm and key not in seen_keys:
                seen_keys.add(key)
                entries.append(
                    {
                        "city_id": cid,
                        "label": name,
                        "norm": norm,
                        "lat": float(props["lat"]),
                        "lon": float(props["lon"]),
                        "priority": 1,
                    }
                )
    return entries


def _score_candidate(query_norm: str, entry: dict[str, Any]) -> float:
    cand = entry["norm"]
    if not query_norm or not cand:
        return 0.0
    if query_norm == cand:
        return 1.0 + entry["priority"] * 0.02

    q_tokens = set(query_norm.split())
    c_tokens = set(cand.split())
    overlap = len(q_tokens & c_tokens) / max(1, len(q_tokens))
    seq = SequenceMatcher(None, query_norm, cand).ratio()
    substr_bonus = 0.25 if (query_norm in cand or cand in query_norm) else 0.0
    return min(0.99, (0.45 * overlap + 0.55 * seq + substr_bonus) + entry["priority"] * 0.02)


def resolve_place_candidates(
    query: str,
    landmarks: list[dict[str, Any]],
    city_filter: str | None = None,
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Return (unique_match, ambiguous_top2) using fuzzy + token scoring."""
    q_norm = _normalize_place(query)
    if not q_norm:
        return None, []

    pool = [e for e in landmarks if (city_filter is None or e["city_id"] == city_filter)]
    scored = sorted(
        ((_score_candidate(q_norm, e), e) for e in pool),
        key=lambda item: item[0],
        reverse=True,
    )
    if not scored or scored[0][0] < 0.45:
        return None, []

    top_score, top_entry = scored[0]
    # Exact match or clear winner
    if top_score >= 0.96:
        return top_entry, []

    # Check if user typed a short ambiguous token (e.g., "JAYANAGAR" matching multiple stops)
    if len(scored) >= 2:
        sec_score, sec_entry = scored[1]
        if (top_score - sec_score) < 0.09 and sec_score >= 0.55 and top_entry["norm"] != sec_entry["norm"]:
            return None, [top_entry, sec_entry]

    return top_entry, []


def parse_inbound_command(raw_body: str) -> dict[str, Any]:
    """Parse HELP, numeric choice ('1'/'2'), or 'ROUTE <from>, <to>, <H|E|P|W>'."""
    text = _to_gsm_ascii(raw_body or "").strip()
    upper = text.upper()
    if not text or upper in ("HELP", "?", "INFO", "START"):
        return {"kind": "help"}

    if upper in ("1", "2"):
        return {"kind": "choice", "index": int(upper) - 1}

    # Strip optional ROUTE / R prefix
    cleaned = re.sub(r"^(ROUTE|R)\s+", "", text, flags=re.IGNORECASE).strip()

    # Support comma-separated: "<from>, <to>[, <profile>]" or "<from> > <to>[, <profile>]"
    parts = [p.strip() for p in re.split(r"\s*[,;>]\s*", cleaned) if p.strip()]
    if len(parts) < 2 and " TO " in cleaned.upper():
        left, right = re.split(r"\s+TO\s+", cleaned, maxsplit=1, flags=re.IGNORECASE)
        r_tokens = right.strip().split()
        if len(r_tokens) >= 2 and r_tokens[-1].upper() in PROFILE_CODE_MAP:
            parts = [left.strip(), " ".join(r_tokens[:-1]), r_tokens[-1].upper()]
        else:
            parts = [left.strip(), right.strip()]

    if len(parts) < 2:
        return {"kind": "invalid"}

    from_q = parts[0]
    to_q = parts[1]
    prof_token = parts[2].upper() if len(parts) >= 3 else "H"
    if prof_token not in PROFILE_CODE_MAP:
        # Check if profile was space-appended inside parts[1]
        sub = to_q.split()
        if len(sub) >= 2 and sub[-1].upper() in PROFILE_CODE_MAP:
            prof_token = sub[-1].upper()
            to_q = " ".join(sub[:-1])
        else:
            prof_token = "H"

    profile_id, meds = PROFILE_CODE_MAP[prof_token]
    return {
        "kind": "route",
        "from_query": from_q,
        "to_query": to_q,
        "profile_code": prof_token,
        "profile_id": profile_id,
        "medications": meds,
    }


def save_pending_disambiguation(sender_hash: str, session_data: dict[str, Any]) -> None:
    with _SESSION_LOCK:
        _PENDING_SESSIONS[sender_hash] = {**session_data, "created_at": time.time()}


def pop_pending_disambiguation(sender_hash: str) -> dict[str, Any] | None:
    now = time.time()
    with _SESSION_LOCK:
        sess = _PENDING_SESSIONS.pop(sender_hash, None)
    if sess is None or (now - float(sess["created_at"])) > _SESSION_TTL_S:
        return None
    return sess


def format_sms_reply(text: str) -> dict[str, Any]:
    """Enforce strict <=160-char GSM-7 ASCII payload."""
    clean = _to_gsm_ascii(text)
    if len(clean) > 160:
        clean = clean[:157].rstrip() + "..."
    return {
        "reply_text": clean,
        "char_count": len(clean),
        "max_chars": 160,
        "encoding": "GSM-7",
        "gsm_segments": 1,
    }
