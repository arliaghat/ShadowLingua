import copy
import hashlib
import json
from collections import OrderedDict
from threading import Lock
from typing import Any

import av
import numpy as np

from .errors import UnsupportedLanguageError
from .local_services import load_whisper, translate_to_persian

TARGET_SAMPLE_RATE = 16_000
MAX_CACHED_CHUNKS = 128
_chunk_cache: OrderedDict[str, dict[str, Any]] = OrderedDict()
_cache_lock = Lock()


def _cache_key(
    pcm: bytes,
    sample_rate: int,
    overlap_seconds: float,
    final_chunk: bool,
) -> str:
    metadata = json.dumps(
        [sample_rate, round(overlap_seconds, 3), final_chunk],
        separators=(",", ":"),
    ).encode("ascii")
    return hashlib.sha256(metadata + pcm).hexdigest()


def _resample_audio(audio: np.ndarray, sample_rate: int) -> np.ndarray:
    if sample_rate == TARGET_SAMPLE_RATE:
        return audio

    frame = av.AudioFrame.from_ndarray(
        np.ascontiguousarray(audio.reshape(1, -1)),
        format="fltp",
        layout="mono",
    )
    frame.sample_rate = sample_rate
    resampler = av.AudioResampler(
        format="fltp",
        layout="mono",
        rate=TARGET_SAMPLE_RATE,
    )
    frames = resampler.resample(frame) + resampler.resample(None)
    if not frames:
        return np.empty(0, dtype=np.float32)
    return np.concatenate([item.to_ndarray().reshape(-1) for item in frames])


def get_cached_chunk(key: str) -> dict[str, Any] | None:
    with _cache_lock:
        result = _chunk_cache.get(key)
        if result is None:
            return None
        _chunk_cache.move_to_end(key)
        return copy.deepcopy(result)


def cache_chunk(key: str, result: dict[str, Any]) -> None:
    with _cache_lock:
        _chunk_cache[key] = copy.deepcopy(result)
        _chunk_cache.move_to_end(key)
        while len(_chunk_cache) > MAX_CACHED_CHUNKS:
            _chunk_cache.popitem(last=False)


def transcribe_live_chunk(
    pcm: bytes,
    sample_rate: int,
    overlap_seconds: float,
    final_chunk: bool,
) -> tuple[str, list[dict[str, Any]], str, bool]:
    if sample_rate < 8_000 or sample_rate > 96_000:
        raise ValueError("The live audio sample rate is outside the supported range.")
    if not pcm or len(pcm) % 4:
        raise ValueError("Live audio must contain complete 32-bit float samples.")
    if overlap_seconds < 0 or overlap_seconds > 2:
        raise ValueError("The live audio overlap is invalid.")

    key = _cache_key(pcm, sample_rate, overlap_seconds, final_chunk)
    cached = get_cached_chunk(key)
    if cached is not None:
        return (
            str(cached["language"]),
            cached["segments"],
            key,
            True,
        )

    audio = np.frombuffer(pcm, dtype="<f4").astype(np.float32, copy=False)
    if not np.isfinite(audio).all() or np.max(np.abs(audio), initial=0) > 5:
        raise ValueError("Live audio contains invalid sample values.")
    audio = _resample_audio(audio, sample_rate)
    if audio.size < int(TARGET_SAMPLE_RATE * 0.35):
        raise ValueError("The live audio chunk is too short to transcribe reliably.")

    segments, info = load_whisper().transcribe(
        audio,
        task="transcribe",
        language=None,
        beam_size=1,
        best_of=1,
        temperature=0,
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 350, "speech_pad_ms": 120},
    )
    language = info.language
    if language not in {"en", "de"}:
        raise UnsupportedLanguageError(
            f"Detected '{language}' ({info.language_probability:.0%} confidence); "
            "Live Captions currently supports English and German speech."
        )

    duration = audio.size / TARGET_SAMPLE_RATE
    finalized_before = duration - max(overlap_seconds, 0.4)
    recognized: list[dict[str, Any]] = []
    for segment in segments:
        original = segment.text.strip()
        start = float(segment.start)
        end = float(segment.end)
        if not original or end <= start:
            continue
        recognized.append(
            {
                "audio_start": start,
                "audio_end": end,
                "original": original,
                "translation": "",
                "status": (
                    "final"
                    if final_chunk or end <= finalized_before
                    else "interim"
                ),
            }
        )
    return language, recognized, key, False


def translate_live_segments(
    language: str,
    segments: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    final_indices = [
        index
        for index, segment in enumerate(segments)
        if segment["status"] == "final"
    ]
    if not final_indices:
        return segments

    translations = translate_to_persian(
        [str(segments[index]["original"]) for index in final_indices],
        language,
        num_beams=2,
        max_new_tokens=96,
    )
    translated = copy.deepcopy(segments)
    for index, translation in zip(final_indices, translations, strict=True):
        translated[index]["translation"] = translation
    return translated
