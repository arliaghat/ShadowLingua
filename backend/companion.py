import logging
import os
import platform
from pathlib import Path


def _data_directory() -> Path:
    operating_system = platform.system()
    if operating_system == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif operating_system == "Darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    return base / "ShadowLingua"


def main() -> None:
    data_dir = _data_directory()
    model_dir = data_dir / "models"
    temp_dir = data_dir / "temporary"
    log_dir = data_dir / "logs"
    for directory in (model_dir, temp_dir, log_dir, data_dir):
        directory.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("SHADOWLINGUA_MODEL_DIR", str(model_dir))
    os.environ.setdefault("SHADOWLINGUA_TEMP_DIR", str(temp_dir))
    os.environ.setdefault("SHADOWLINGUA_CONFIG_DIR", str(data_dir))
    logging.basicConfig(
        filename=log_dir / "companion.log",
        encoding="utf-8",
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )

    import uvicorn
    from .main import app

    port = int(os.environ.get("SHADOWLINGUA_PORT", "8000"))
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=port,
        access_log=False,
        log_config=None,
    )
