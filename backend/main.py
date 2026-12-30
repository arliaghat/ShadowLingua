import asyncio
import hmac
import json
import logging
import math
import os
import re
import secrets
import shutil
import tempfile
import time
from pathlib import Path
from typing import Literal

from dotenv import load_dotenv
from fastapi import (
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    Form,
    Header,
    HTTPException,
    Request,
    Response,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.middleware.cors import CORSMiddleware

from .azure_adapters import (
    cloud_is_configured,
    transcribe_and_translate_with_azure,
)
from .config import MAX_UPLOAD_BYTES, TEMP_ROOT
from .errors import (
    CloudConfigurationError,
    CloudProcessingError,
    ModelsNotReadyError,
    UnsupportedLanguageError,
)
from .model_installer import begin_installation, installation_status, run_installation
from .live_captions import (
    cache_chunk,
    transcribe_live_chunk,
    translate_live_segments,
)
from .local_services import (
    load_translation_model,
    load_whisper,
    models_ready,
    transcribe_and_translate,
)
from .release_config import WEB_ORIGIN

CONFIG_DIR = Path(os.environ.get("SHADOWLINGUA_CONFIG_DIR", Path(__file__).parent))
load_dotenv(CONFIG_DIR / ".env")
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("shadowlingua.api")
MAX_LIVE_CHUNK_BYTES = 1_000_000
MAX_LIVE_CHUNK_SECONDS = 10
LIVE_QUEUE_SIZE = 1
LOCAL_ORIGIN = re.compile(r"https?://(localhost|127\.0\.0\.1)(:\d+)?")
CLIENT_HEADER_NAME = "X-ShadowLingua-Client"
CLIENT_HEADER_VALUE = "web-app"
API_TOKEN = secrets.token_urlsafe(32)


def _is_allowed_origin(origin: str) -> bool:
    return bool(LOCAL_ORIGIN.fullmatch(origin)) or (
        bool(WEB_ORIGIN) and origin == WEB_ORIGIN
    )


def _require_web_client(client_header: str) -> None:
    if client_header != CLIENT_HEADER_VALUE:
        raise HTTPException(403, "Request must come from the ShadowLingua web app.")


def _is_valid_api_token(token: str) -> bool:
    return hmac.compare_digest(token.encode("utf-8"), API_TOKEN.encode("utf-8"))


def _require_api_token(authorization: str) -> None:
    scheme, separator, token = authorization.partition(" ")
    if (
        scheme.lower() != "bearer"
        or not separator
        or not _is_valid_api_token(token)
    ):
        raise HTTPException(401, "A valid companion session is required.")


def _authenticate_request(
    request: Request,
    authorization: str = Header("", alias="Authorization"),
    client_header: str = Header("", alias=CLIENT_HEADER_NAME),
) -> None:
    if not _is_allowed_origin(request.headers.get("origin", "")):
        raise HTTPException(403, "Request origin is not allowed.")
    _require_web_client(client_header)
    _require_api_token(authorization)


def _enqueue_latest_live_chunk(
    queue: asyncio.Queue[tuple[dict[str, object], bytes]],
    chunk: tuple[dict[str, object], bytes],
) -> bool:
    replaced_pending = False
    if queue.full():
        try:
            queue.get_nowait()
        except asyncio.QueueEmpty:
            pass
        else:
            queue.task_done()
            replaced_pending = True
    queue.put_nowait(chunk)
    return replaced_pending


app = FastAPI(title="ShadowLingua local caption service", version="0.2.2")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[WEB_ORIGIN] if WEB_ORIGIN else [],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", CLIENT_HEADER_NAME, "Authorization"],
    allow_private_network=True,
)


@app.post("/api/auth/session")
def create_auth_session(
    request: Request,
    response: Response,
    client_header: str = Header("", alias=CLIENT_HEADER_NAME),
) -> dict[str, str]:
    if not _is_allowed_origin(request.headers.get("origin", "")):
        raise HTTPException(403, "Request origin is not allowed.")
    _require_web_client(client_header)
    response.headers["Cache-Control"] = "no-store"
    return {"access_token": API_TOKEN}


@app.get("/api/health")
def health(
    _: None = Depends(_authenticate_request),
) -> dict[str, object]:
    readiness = models_ready()
    return {
        "status": "ok",
        "offline_models": readiness,
        "offline_ready": all(readiness.values()),
        "cloud_configured": cloud_is_configured(),
        "model_installation": installation_status(),
    }


@app.websocket("/api/live-captions")
async def live_captions(websocket: WebSocket) -> None:
    origin = websocket.headers.get("origin", "")
    token = websocket.query_params.get("access_token", "")
    if not _is_allowed_origin(origin) or not _is_valid_api_token(token):
        await websocket.close(code=1008)
        return
    await websocket.accept()
    generation = 0
    sample_rate: int | None = None
    pending_chunk: dict[str, object] | None = None
    queue: asyncio.Queue[tuple[dict[str, object], bytes]] = asyncio.Queue(
        maxsize=LIVE_QUEUE_SIZE
    )
    send_lock = asyncio.Lock()
    warmup: asyncio.Task[None] | None = None

    async def send(payload: dict[str, object]) -> None:
        async with send_lock:
            await websocket.send_json(payload)

    async def warm_local_models() -> None:
        await asyncio.to_thread(load_whisper)
        await asyncio.to_thread(load_translation_model)
        await send({"type": "status", "status": "ready"})

    async def process_queue() -> None:
        nonlocal generation
        while True:
            metadata, pcm = await queue.get()
            try:
                chunk_generation = int(metadata["generation"])
                if chunk_generation != generation:
                    continue
                if warmup is not None:
                    await warmup
                if chunk_generation != generation:
                    continue

                started_at = time.perf_counter()
                await send(
                    {
                        "type": "status",
                        "status": "transcribing",
                        "generation": chunk_generation,
                    }
                )
                language, segments, cache_key, cache_hit = await asyncio.to_thread(
                    transcribe_live_chunk,
                    pcm,
                    int(metadata["sample_rate"]),
                    float(metadata["overlap_seconds"]),
                    bool(metadata["final_chunk"]),
                )
                transcription_ms = round((time.perf_counter() - started_at) * 1000)
                if chunk_generation != generation:
                    continue

                playback_rate = float(metadata["playback_rate"])
                chunk_start = float(metadata["start_time"])
                chunk_id = str(metadata["chunk_id"])

                def map_segment(index: int, segment: dict[str, object]) -> dict[str, object]:
                    audio_start = float(segment["audio_start"])
                    audio_end = float(segment["audio_end"])
                    return {
                        "id": f"{chunk_id}-{index}",
                        "start": max(0, chunk_start + audio_start * playback_rate),
                        "end": max(0, chunk_start + audio_end * playback_rate),
                        "audio_end": audio_end,
                        "original": str(segment["original"]),
                        "translation": str(segment["translation"]),
                        "status": str(segment["status"]),
                    }

                partial_captions = []
                for index, segment in enumerate(segments):
                    partial = map_segment(index, segment)
                    partial["status"] = (
                        "pending" if segment["status"] == "final" else "interim"
                    )
                    partial["translation"] = ""
                    partial_captions.append(partial)
                await send(
                    {
                        "type": "partial",
                        "generation": chunk_generation,
                        "chunk_id": chunk_id,
                        "chunk_start": chunk_start,
                        "language": language,
                        "captions": partial_captions,
                        "cache_hit": cache_hit,
                    }
                )
                if chunk_generation != generation:
                    continue

                translation_started_at = time.perf_counter()
                if cache_hit:
                    translated_segments = segments
                else:
                    translated_segments = await asyncio.to_thread(
                        translate_live_segments,
                        language,
                        segments,
                    )
                translation_ms = round(
                    (time.perf_counter() - translation_started_at) * 1000
                )
                if chunk_generation != generation:
                    continue

                cache_chunk(
                    cache_key,
                    {"language": language, "segments": translated_segments},
                )
                final_captions = [
                    map_segment(index, segment)
                    for index, segment in enumerate(translated_segments)
                    if segment["status"] == "final"
                    and str(segment["translation"]).strip()
                ]
                if final_captions:
                    await send(
                        {
                            "type": "final",
                            "generation": chunk_generation,
                            "chunk_id": chunk_id,
                            "chunk_start": chunk_start,
                            "language": language,
                            "captions": final_captions,
                            "cache_hit": cache_hit,
                            "transcription_ms": transcription_ms,
                            "translation_ms": translation_ms,
                        }
                    )
                else:
                    await send(
                        {
                            "type": "chunk_done",
                            "generation": chunk_generation,
                            "chunk_id": chunk_id,
                            "language": language,
                            "cache_hit": cache_hit,
                            "transcription_ms": transcription_ms,
                        }
                    )
            except UnsupportedLanguageError as error:
                await send(
                    {
                        "type": "unsupported_language",
                        "generation": int(metadata["generation"]),
                        "chunk_id": str(metadata["chunk_id"]),
                        "message": str(error),
                    }
                )
            except (ValueError, ModelsNotReadyError) as error:
                await send(
                    {
                        "type": "error",
                        "generation": int(metadata["generation"]),
                        "chunk_id": str(metadata["chunk_id"]),
                        "message": str(error),
                    }
                )
            except asyncio.CancelledError:
                raise
            except WebSocketDisconnect:
                raise
            except Exception:
                logger.exception("Live caption chunk processing failed.")
                await send(
                    {
                        "type": "error",
                        "generation": int(metadata["generation"]),
                        "chunk_id": str(metadata["chunk_id"]),
                        "message": "A live caption chunk failed. See backend logs.",
                    }
                )
            finally:
                queue.task_done()

    worker = asyncio.create_task(process_queue())
    try:
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                break
            text = message.get("text")
            if text is not None:
                try:
                    control = json.loads(text)
                except json.JSONDecodeError:
                    await send({"type": "error", "message": "Invalid live caption control message."})
                    continue
                if not isinstance(control, dict):
                    await send({"type": "error", "message": "Live caption control must be an object."})
                    continue

                if control.get("type") == "start":
                    if not all(models_ready().values()):
                        await send(
                            {
                                "type": "error",
                                "message": "Offline Whisper and Persian translation models are required for Live Captions.",
                            }
                        )
                        continue
                    requested_rate = control.get("sample_rate")
                    requested_generation = control.get("generation", 0)
                    if (
                        not isinstance(requested_rate, int)
                        or isinstance(requested_rate, bool)
                        or not 8_000 <= requested_rate <= 96_000
                        or not isinstance(requested_generation, int)
                        or isinstance(requested_generation, bool)
                        or requested_generation < 0
                    ):
                        await send({"type": "error", "message": "Invalid live audio sample rate."})
                        continue
                    sample_rate = requested_rate
                    generation = requested_generation
                    if warmup is None:
                        warmup = asyncio.create_task(warm_local_models())
                    await send(
                        {
                            "type": "status",
                            "status": "warming",
                            "message": "Loading offline models while video playback continues.",
                        }
                    )
                elif control.get("type") == "seek":
                    next_generation = control.get("generation")
                    if not isinstance(next_generation, int) or next_generation <= generation:
                        continue
                    generation = next_generation
                    pending_chunk = None
                    while not queue.empty():
                        try:
                            queue.get_nowait()
                            queue.task_done()
                        except asyncio.QueueEmpty:
                            break
                    await send(
                        {
                            "type": "status",
                            "status": "listening",
                            "generation": generation,
                        }
                    )
                elif control.get("type") == "chunk":
                    if sample_rate is None:
                        await send({"type": "error", "message": "Start the live audio stream first."})
                        continue
                    try:
                        chunk_generation = control["generation"]
                        chunk_id = control["chunk_id"]
                        chunk_rate = control["sample_rate"]
                        start_time = control["start_time"]
                        playback_rate = control["playback_rate"]
                        overlap_seconds = control["overlap_seconds"]
                        final_chunk = control["final_chunk"]
                        duration_seconds = control["duration_seconds"]
                        numeric_values = (
                            start_time,
                            playback_rate,
                            overlap_seconds,
                            duration_seconds,
                        )
                        if (
                            not isinstance(chunk_generation, int)
                            or isinstance(chunk_generation, bool)
                            or not isinstance(chunk_id, str)
                            or len(chunk_id) > 80
                            or not isinstance(chunk_rate, int)
                            or isinstance(chunk_rate, bool)
                            or chunk_rate != sample_rate
                            or not isinstance(final_chunk, bool)
                            or not all(
                                isinstance(value, (int, float)) and math.isfinite(value)
                                for value in numeric_values
                            )
                            or not 0 < playback_rate <= 2.5
                            or start_time < 0
                            or not 0 <= overlap_seconds <= 2
                            or not 0.35 <= duration_seconds <= MAX_LIVE_CHUNK_SECONDS
                            or duration_seconds * chunk_rate * 4 > MAX_LIVE_CHUNK_BYTES
                        ):
                            raise ValueError("Invalid live audio chunk metadata.")
                        pending_chunk = {
                            "generation": chunk_generation,
                            "chunk_id": chunk_id,
                            "sample_rate": chunk_rate,
                            "start_time": float(start_time),
                            "playback_rate": float(playback_rate),
                            "overlap_seconds": float(overlap_seconds),
                            "duration_seconds": float(duration_seconds),
                            "final_chunk": final_chunk,
                        }
                    except (KeyError, TypeError, ValueError) as error:
                        pending_chunk = None
                        await send({"type": "error", "message": str(error)})
                elif control.get("type") == "stop":
                    await queue.join()
                    await send({"type": "status", "status": "stopped"})
                    break
                else:
                    await send({"type": "error", "message": "Unknown live caption control message."})
            elif message.get("bytes") is not None:
                pcm = message["bytes"]
                metadata = pending_chunk
                pending_chunk = None
                if metadata is None:
                    await send({"type": "error", "message": "Audio data arrived without chunk metadata."})
                    continue
                if len(pcm) > MAX_LIVE_CHUNK_BYTES or len(pcm) % 4:
                    await send({"type": "error", "message": "Live audio chunk size is invalid."})
                    continue
                expected_samples = (
                    float(metadata["duration_seconds"]) * int(metadata["sample_rate"])
                )
                if abs(len(pcm) / 4 - expected_samples) > int(
                    int(metadata["sample_rate"]) * 0.1
                ):
                    await send({"type": "error", "message": "Live audio duration does not match its metadata."})
                    continue
                if int(metadata["generation"]) != generation:
                    continue
                if _enqueue_latest_live_chunk(queue, (metadata, pcm)):
                    await send(
                        {
                            "type": "backpressure",
                            "generation": generation,
                            "message": "Local processing is behind; skipped an older waiting chunk to reduce delay.",
                        }
                    )
    except WebSocketDisconnect:
        pass
    finally:
        generation += 1
        worker.cancel()
        if warmup is not None and not warmup.done():
            warmup.cancel()
        try:
            await worker
        except asyncio.CancelledError:
            pass
        except WebSocketDisconnect:
            pass
        except RuntimeError:
            logger.debug("Live caption worker stopped after its WebSocket closed.")
        if warmup is not None:
            try:
                await warmup
            except asyncio.CancelledError:
                pass
            except Exception:
                logger.exception("Live caption model warm-up failed during shutdown.")


@app.post("/api/models/install", status_code=202)
def start_model_installation(
    background_tasks: BackgroundTasks,
    _: None = Depends(_authenticate_request),
) -> dict[str, str | None]:
    if not begin_installation():
        return installation_status()
    background_tasks.add_task(run_installation)
    return installation_status()


@app.post("/api/captions")
def generate_captions(
    video: UploadFile = File(...),
    mode: Literal["offline", "cloud", "automatic"] = Form("offline"),
    explicit_cloud_consent: bool = Form(False),
    _: None = Depends(_authenticate_request),
) -> dict[str, object]:
    filename = Path(video.filename or "").name
    suffix = Path(filename).suffix.lower()
    if suffix not in {".mp4", ".webm"}:
        raise HTTPException(415, "Choose an MP4 or WebM video.")
    if mode == "cloud" and not explicit_cloud_consent:
        raise HTTPException(400, "Cloud processing requires explicit per-video consent.")

    temporary_video: Path | None = None
    temporary_wav: Path | None = None
    try:
        handle, temporary_name = tempfile.mkstemp(
            prefix="video-",
            suffix=suffix,
            dir=TEMP_ROOT,
        )
        temporary_video = Path(temporary_name)
        total = 0
        with os.fdopen(handle, "wb") as destination:
            while chunk := video.file.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_UPLOAD_BYTES:
                    raise HTTPException(413, "Video exceeds the 1 GiB local processing limit.")
                destination.write(chunk)
        if total == 0:
            raise HTTPException(400, "The selected video is empty.")

        if mode == "cloud":
            if not cloud_is_configured():
                raise CloudConfigurationError(
                    "Azure credentials are missing; no audio was sent to Azure."
                )
            wav_handle, wav_name = tempfile.mkstemp(
                prefix="audio-",
                suffix=".wav",
                dir=TEMP_ROOT,
            )
            os.close(wav_handle)
            temporary_wav = Path(wav_name)
            language, subtitles = transcribe_and_translate_with_azure(
                temporary_video,
                temporary_wav,
            )
            used_mode = "cloud"
        else:
            readiness = models_ready()
            if not all(readiness.values()):
                raise ModelsNotReadyError(
                    "Offline models are not installed. Automatic mode did not contact cloud services."
                )
            language, subtitles = transcribe_and_translate(temporary_video)
            used_mode = "offline"

        return {
            "source_language": language,
            "mode": used_mode,
            "filename": filename,
            "subtitles": subtitles,
        }
    except HTTPException:
        raise
    except ModelsNotReadyError as error:
        raise HTTPException(
            409,
            {"code": "offline_models_missing", "message": str(error)},
        ) from error
    except UnsupportedLanguageError as error:
        raise HTTPException(
            422,
            {"code": "unsupported_language", "message": str(error)},
        ) from error
    except CloudConfigurationError as error:
        raise HTTPException(
            503,
            {"code": "cloud_not_configured", "message": str(error)},
        ) from error
    except CloudProcessingError as error:
        raise HTTPException(
            502,
            {"code": "cloud_processing_failed", "message": str(error)},
        ) from error
    except Exception as error:
        logger.exception("Caption processing failed for %s", filename)
        raise HTTPException(
            500,
            {"code": "processing_failed", "message": "Caption processing failed. See backend logs."},
        ) from error
    finally:
        video.file.close()
        for path in (temporary_video, temporary_wav):
            if path is not None:
                path.unlink(missing_ok=True)
