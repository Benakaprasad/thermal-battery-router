"""Neural Text-to-Speech synthesis service with pronunciation normalization and LRU caching."""

from __future__ import annotations

import asyncio
import re
from collections import OrderedDict
from threading import Lock
from typing import Any

try:
    import edge_tts
except Exception:  # pragma: no cover - fallback when edge-tts is unavailable
    edge_tts = None  # type: ignore[assignment]

DEFAULT_NEURAL_VOICE_ID = "en-IN-NeerjaExpressiveNeural"

NEURAL_VOICES: list[dict[str, str]] = [
    {
        "id": "en-IN-NeerjaExpressiveNeural",
        "label": "Neerja — Natural Indian English (Recommended)",
        "locale": "en-IN",
        "gender": "Female",
        "style": "Warm, smooth, conversational",
    },
    {
        "id": "en-IN-NeerjaNeural",
        "label": "Neerja Calm — Clear Indian English",
        "locale": "en-IN",
        "gender": "Female",
        "style": "Calm, steady navigation",
    },
    {
        "id": "en-IN-PrabhatNeural",
        "label": "Prabhat — Natural Indian English",
        "locale": "en-IN",
        "gender": "Male",
        "style": "Clear, reassuring",
    },
    {
        "id": "en-US-AvaNeural",
        "label": "Ava — Natural US English",
        "locale": "en-US",
        "gender": "Female",
        "style": "Human-like, expressive",
    },
    {
        "id": "en-US-AndrewNeural",
        "label": "Andrew — Natural US English",
        "locale": "en-US",
        "gender": "Male",
        "style": "Calm, warm tone",
    },
    {
        "id": "en-GB-SoniaNeural",
        "label": "Sonia — Clear UK English",
        "locale": "en-GB",
        "gender": "Female",
        "style": "Crisp navigation pronunciation",
    },
]

_ALLOWED_VOICE_IDS = {v["id"] for v in NEURAL_VOICES}

_AUDIO_CACHE: OrderedDict[tuple[str, str, str], bytes] = OrderedDict()
_AUDIO_CACHE_LOCK = Lock()
_MAX_AUDIO_CACHE_ITEMS = 256


def normalize_tts_text(text: str) -> str:
    """Expand street abbreviations and polish pacing for natural human-like speech."""
    s = " ".join(str(text or "").strip().split())
    if not s:
        return ""

    # Common Indian & global road acronyms / abbreviations (preserve sentence periods)
    s = re.sub(r"\bMG\s+(?:Rd|Road)\b", "M.G. Road", s, flags=re.IGNORECASE)
    s = re.sub(r"\bBMTC\b", "B.M.T.C.", s)
    s = re.sub(r"\bAC\b", "air-conditioned", s)
    s = re.sub(r"\bRd\b\.?(?=\s+[a-z]|$)", "Road", s)
    s = re.sub(r"\bRd\b", "Road", s)
    s = re.sub(r"\bAve\b\.?(?=\s+[a-z]|$)", "Avenue", s)
    s = re.sub(r"\bAve\b", "Avenue", s)
    s = re.sub(r"\bBlvd\b\.?(?=\s+[a-z]|$)", "Boulevard", s)
    s = re.sub(r"\bBlvd\b", "Boulevard", s)
    s = re.sub(r"\bLn\b\.?(?=\s+[a-z]|$)", "Lane", s)
    s = re.sub(r"\bLn\b", "Lane", s)
    s = re.sub(r"\bHwy\b\.?(?=\s+[a-z]|$)", "Highway", s)
    s = re.sub(r"\bHwy\b", "Highway", s)
    s = re.sub(r"\bJct\b\.?(?=\s+[a-z]|$)", "Junction", s)
    s = re.sub(r"\bJct\b", "Junction", s)
    s = re.sub(r"\bSt\.?\b(?=\s*[,.!?]|$)", "Street", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*°C\b", r"\1 degrees Celsius", s)
    s = re.sub(r"(\d+(?:\.\d+)?)\s*km\b", r"\1 kilometres", s)
    s = re.sub(r"(\d+)\s*m\b", r"\1 metres", s)
    s = re.sub(r"\bT_core\b", "core body temperature", s)
    return s


def _rate_to_edge_str(rate: float) -> str:
    clamped = max(0.7, min(1.35, float(rate)))
    pct = int(round((clamped - 1.0) * 100))
    return f"{pct:+d}%"


def get_neural_voices_catalog() -> dict[str, Any]:
    return {
        "default_voice_id": DEFAULT_NEURAL_VOICE_ID,
        "available": edge_tts is not None,
        "voices": NEURAL_VOICES,
    }


async def synthesize_neural_mp3(
    text: str,
    voice_id: str = DEFAULT_NEURAL_VOICE_ID,
    rate: float = 0.98,
    timeout_s: float = 3.5,
) -> bytes:
    """Synthesize natural MP3 audio using Edge Neural TTS with LRU caching."""
    clean_text = normalize_tts_text(text)[:420]
    if not clean_text:
        raise ValueError("TTS text cannot be empty.")

    selected_voice = voice_id if voice_id in _ALLOWED_VOICE_IDS else DEFAULT_NEURAL_VOICE_ID
    rate_str = _rate_to_edge_str(rate)
    cache_key = (selected_voice, rate_str, clean_text)

    with _AUDIO_CACHE_LOCK:
        cached = _AUDIO_CACHE.get(cache_key)
        if cached is not None:
            _AUDIO_CACHE.move_to_end(cache_key)
            return cached

    if edge_tts is None:
        raise RuntimeError("edge-tts package is not installed.")

    async def _stream_bytes() -> bytes:
        comm = edge_tts.Communicate(clean_text, selected_voice, rate=rate_str)
        chunks: list[bytes] = []
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                chunks.append(chunk["data"])
        audio_bytes = b"".join(chunks)
        if not audio_bytes:
            raise RuntimeError("Neural TTS returned empty audio.")
        return audio_bytes

    audio_bytes = await asyncio.wait_for(_stream_bytes(), timeout=timeout_s)

    with _AUDIO_CACHE_LOCK:
        _AUDIO_CACHE[cache_key] = audio_bytes
        _AUDIO_CACHE.move_to_end(cache_key)
        while len(_AUDIO_CACHE) > _MAX_AUDIO_CACHE_ITEMS:
            _AUDIO_CACHE.popitem(last=False)

    return audio_bytes
