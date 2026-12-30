from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from .config import MODEL_ROOT
from .errors import ModelsNotReadyError, UnsupportedLanguageError

WHISPER_REPO = "Systran/faster-whisper-small"
TRANSLATION_REPO = "facebook/nllb-200-distilled-600M"
NLLB_LANGUAGE_CODES = {"en": "eng_Latn", "de": "deu_Latn"}


def cached_model_path(repository: str) -> str | None:
    model_path = MODEL_ROOT / repository.replace("/", "--")
    if (model_path / ".shadowlingua-ready").is_file():
        return str(model_path)
    return None


def models_ready() -> dict[str, bool]:
    return {
        "whisper": cached_model_path(WHISPER_REPO) is not None,
        "translation": cached_model_path(TRANSLATION_REPO) is not None,
    }


@lru_cache(maxsize=1)
def load_whisper():
    from faster_whisper import WhisperModel

    model_path = cached_model_path(WHISPER_REPO)
    if model_path is None:
        raise ModelsNotReadyError("The approved faster-whisper model is not downloaded yet.")
    return WhisperModel(model_path, device="cpu", compute_type="int8")


@lru_cache(maxsize=1)
def load_translation_model():
    import torch
    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

    model_path = cached_model_path(TRANSLATION_REPO)
    if model_path is None:
        raise ModelsNotReadyError("The approved NLLB translation model is not downloaded yet.")
    tokenizer = AutoTokenizer.from_pretrained(model_path, local_files_only=True)
    model = AutoModelForSeq2SeqLM.from_pretrained(model_path, local_files_only=True)
    model.to("cpu")
    model.eval()
    return torch, tokenizer, model


def translate_to_persian(
    texts: list[str],
    source_language: str,
    *,
    num_beams: int = 3,
    max_new_tokens: int = 160,
) -> list[str]:
    if source_language not in NLLB_LANGUAGE_CODES:
        raise UnsupportedLanguageError(f"Translation is not configured for language '{source_language}'.")
    torch, tokenizer, model = load_translation_model()
    tokenizer.src_lang = NLLB_LANGUAGE_CODES[source_language]
    target_id = tokenizer.convert_tokens_to_ids("pes_Arab")
    translated: list[str] = []
    for start in range(0, len(texts), 8):
        batch = tokenizer(
            texts[start : start + 8],
            return_tensors="pt",
            padding=True,
            truncation=True,
            max_length=512,
        )
        with torch.inference_mode():
            token_ids = model.generate(
                **batch,
                forced_bos_token_id=target_id,
                max_new_tokens=max_new_tokens,
                num_beams=num_beams,
            )
        translated.extend(tokenizer.batch_decode(token_ids, skip_special_tokens=True))
    return translated


def transcribe_and_translate(video_path: Path) -> tuple[str, list[dict[str, object]]]:
    model = load_whisper()
    segments, info = model.transcribe(
        str(video_path),
        task="transcribe",
        language=None,
        beam_size=5,
        vad_filter=True,
    )
    source_language = info.language
    if source_language not in NLLB_LANGUAGE_CODES:
        raise UnsupportedLanguageError(
            f"Detected '{source_language}' (confidence {info.language_probability:.0%}); "
            "this pipeline supports English and German only."
        )
    recognized = [
        (float(segment.start), float(segment.end), segment.text.strip())
        for segment in segments
        if segment.text.strip() and float(segment.end) > float(segment.start)
    ]
    if not recognized:
        raise UnsupportedLanguageError("No speech segments were recognized in this video.")
    translations = translate_to_persian([text for _, _, text in recognized], source_language)
    subtitles = [
        {
            "id": str(uuid4()),
            "start": start,
            "end": end,
            "original": original,
            "translation": translation,
        }
        for (start, end, original), translation in zip(recognized, translations, strict=True)
    ]
    return source_language, subtitles
