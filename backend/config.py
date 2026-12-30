import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
MODEL_ROOT = Path(os.environ.get("SHADOWLINGUA_MODEL_DIR", PROJECT_ROOT / ".models"))
HF_CACHE = MODEL_ROOT / "huggingface"
TEMP_ROOT = Path(
    os.environ.get("SHADOWLINGUA_TEMP_DIR", PROJECT_ROOT / ".tmp" / "transcriptions")
)
MAX_UPLOAD_BYTES = 1024 * 1024 * 1024

MODEL_ROOT.mkdir(parents=True, exist_ok=True)
TEMP_ROOT.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("HF_HOME", str(HF_CACHE))
os.environ.setdefault("HF_HUB_CACHE", str(HF_CACHE / "hub"))
