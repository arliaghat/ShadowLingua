import os
import threading
import wave
from pathlib import Path
from uuid import uuid4

import httpx

from .errors import CloudConfigurationError, CloudProcessingError


def cloud_is_configured() -> bool:
    return bool(
        os.getenv("AZURE_SPEECH_KEY")
        and os.getenv("AZURE_SPEECH_REGION")
        and os.getenv("AZURE_TRANSLATOR_KEY")
        and os.getenv("AZURE_TRANSLATOR_REGION")
    )


def extract_audio_to_wav(video_path: Path, wav_path: Path) -> float:
    import av

    container = av.open(str(video_path))
    audio_stream = next((stream for stream in container.streams if stream.type == "audio"), None)
    if audio_stream is None:
        container.close()
        raise CloudProcessingError("This video contains no audio stream.")
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    try:
        with wave.open(str(wav_path), "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(16000)
            for frame in container.decode(audio=audio_stream.index):
                for converted in resampler.resample(frame):
                    output.writeframes(converted.to_ndarray().tobytes())
        with wave.open(str(wav_path), "rb") as audio:
            return audio.getnframes() / audio.getframerate()
    finally:
        container.close()


def transcribe_with_azure(wav_path: Path) -> tuple[str, list[dict[str, object]]]:
    if not cloud_is_configured():
        raise CloudConfigurationError(
            "Azure Speech and Translator credentials are not configured in the backend environment."
        )
    try:
        import azure.cognitiveservices.speech as speechsdk
        from azure.cognitiveservices.speech.languageconfig import (
            AutoDetectSourceLanguageConfig,
            AutoDetectSourceLanguageResult,
        )
    except ImportError as error:
        raise CloudConfigurationError(
            "Install the optional Azure Speech SDK to enable Azure processing."
        ) from error

    speech_config = speechsdk.SpeechConfig(
        subscription=os.environ["AZURE_SPEECH_KEY"],
        region=os.environ["AZURE_SPEECH_REGION"],
    )
    auto_detect = AutoDetectSourceLanguageConfig(languages=["en-US", "de-DE"])
    audio_config = speechsdk.audio.AudioConfig(filename=str(wav_path))
    recognizer = speechsdk.SpeechRecognizer(
        speech_config=speech_config,
        auto_detect_source_language_config=auto_detect,
        audio_config=audio_config,
    )
    completed = threading.Event()
    recognized: list[dict[str, object]] = []
    languages: list[str] = []
    errors: list[str] = []

    def on_recognized(event) -> None:
        result = event.result
        if result.reason != speechsdk.ResultReason.RecognizedSpeech or not result.text.strip():
            return
        detected = AutoDetectSourceLanguageResult(result).language
        recognized.append(
            {
                "start": result.offset / 10_000_000,
                "end": (result.offset + result.duration) / 10_000_000,
                "original": result.text.strip(),
            }
        )
        languages.append(detected.split("-")[0].lower())

    def on_canceled(event) -> None:
        details = speechsdk.CancellationDetails(event.result)
        errors.append(details.error_details or str(details.reason))
        completed.set()

    recognizer.recognized.connect(on_recognized)
    recognizer.session_stopped.connect(lambda _: completed.set())
    recognizer.canceled.connect(on_canceled)
    recognizer.start_continuous_recognition_async().get()
    with wave.open(str(wav_path), "rb") as audio:
        timeout = max(90, audio.getnframes() / audio.getframerate() * 3 + 60)
    finished = completed.wait(timeout=timeout)
    recognizer.stop_continuous_recognition_async().get()
    if not finished:
        raise CloudProcessingError("Azure Speech recognition timed out.")
    if errors:
        raise CloudProcessingError(f"Azure Speech recognition failed: {errors[0]}")
    if not recognized or not languages:
        raise CloudProcessingError("Azure Speech did not recognize any English or German speech.")
    source_language = max(set(languages), key=languages.count)
    if source_language not in {"en", "de"}:
        raise CloudProcessingError(f"Azure detected unsupported language '{source_language}'.")
    return source_language, recognized


def translate_with_azure(texts: list[str], source_language: str) -> list[str]:
    if not cloud_is_configured():
        raise CloudConfigurationError("Azure Translator credentials are not configured.")
    endpoint = os.getenv(
        "AZURE_TRANSLATOR_ENDPOINT",
        "https://api.cognitive.microsofttranslator.com",
    ).rstrip("/")
    params = {"api-version": "3.0", "from": source_language, "to": "fa"}
    headers = {
        "Ocp-Apim-Subscription-Key": os.environ["AZURE_TRANSLATOR_KEY"],
        "Ocp-Apim-Subscription-Region": os.environ["AZURE_TRANSLATOR_REGION"],
        "Content-Type": "application/json",
    }
    translated: list[str] = []
    try:
        with httpx.Client(timeout=60) as client:
            for start in range(0, len(texts), 50):
                response = client.post(
                    f"{endpoint}/translate",
                    params=params,
                    headers=headers,
                    json=[{"Text": text} for text in texts[start : start + 50]],
                )
                response.raise_for_status()
                translated.extend(
                    item["translations"][0]["text"] for item in response.json()
                )
    except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as error:
        raise CloudProcessingError(f"Azure Translator request failed: {error}") from error
    return translated


def transcribe_and_translate_with_azure(
    video_path: Path,
    wav_path: Path,
) -> tuple[str, list[dict[str, object]]]:
    extract_audio_to_wav(video_path, wav_path)
    source_language, recognized = transcribe_with_azure(wav_path)
    translations = translate_with_azure(
        [str(segment["original"]) for segment in recognized],
        source_language,
    )
    subtitles = [
        {
            "id": str(uuid4()),
            "start": segment["start"],
            "end": segment["end"],
            "original": segment["original"],
            "translation": translation,
        }
        for segment, translation in zip(recognized, translations, strict=True)
    ]
    return source_language, subtitles
