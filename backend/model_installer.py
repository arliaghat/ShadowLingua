import logging
import threading

from huggingface_hub import snapshot_download
from huggingface_hub.utils import disable_progress_bars

from .config import MODEL_ROOT
from .local_services import TRANSLATION_REPO, WHISPER_REPO, models_ready

logger = logging.getLogger("shadowlingua.models")
_state_lock = threading.Lock()
_state: dict[str, str | None] = {"status": "idle", "error": None}
MODEL_REVISIONS = {
    WHISPER_REPO: "536b0662742c02347bc0e980a01041f333bce120",
    TRANSLATION_REPO: "f8d333a098d19b4fd9a8b18f94170487ad3f821d",
}


def installation_status() -> dict[str, str | None]:
    with _state_lock:
        status = _state["status"]
        error = _state["error"]
    if all(models_ready().values()):
        return {"status": "ready", "error": None}
    return {"status": status, "error": error}


def install_models() -> None:
    disable_progress_bars()
    MODEL_ROOT.mkdir(parents=True, exist_ok=True)
    for repository in (WHISPER_REPO, TRANSLATION_REPO):
        model_path = MODEL_ROOT / repository.replace("/", "--")
        if (model_path / ".shadowlingua-ready").is_file():
            continue
        model_path.mkdir(parents=True, exist_ok=True)
        logger.info("Downloading model %s into %s", repository, model_path)
        snapshot_download(
            repository,
            revision=MODEL_REVISIONS[repository],
            local_dir=str(model_path),
        )
        (model_path / ".shadowlingua-ready").write_text("complete\n", encoding="ascii")


def begin_installation() -> bool:
    with _state_lock:
        if _state["status"] == "downloading" or all(models_ready().values()):
            return False
        _state["status"] = "downloading"
        _state["error"] = None
        return True


def run_installation() -> None:
    try:
        install_models()
    except Exception as error:
        logger.exception("Offline model download failed.")
        with _state_lock:
            _state["status"] = "failed"
            _state["error"] = str(error)
        return
    with _state_lock:
        _state["status"] = "ready"
        _state["error"] = None
