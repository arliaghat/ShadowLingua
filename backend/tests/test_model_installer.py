import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.main import API_TOKEN, _is_allowed_origin, app
from backend.model_installer import install_models


class ModelDownloadTests(unittest.TestCase):
    def test_downloads_missing_model_and_marks_it_ready(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            model_root = Path(temporary_directory)
            whisper_path = model_root / "Systran--faster-whisper-small"
            whisper_path.mkdir()
            (whisper_path / ".shadowlingua-ready").write_text(
                "complete\n",
                encoding="ascii",
            )

            with (
                patch("backend.model_installer.MODEL_ROOT", model_root),
                patch("backend.model_installer.disable_progress_bars") as disable_progress,
                patch("backend.model_installer.snapshot_download") as download,
            ):
                install_models()

            disable_progress.assert_called_once_with()
            download.assert_called_once_with(
                "facebook/nllb-200-distilled-600M",
                revision="f8d333a098d19b4fd9a8b18f94170487ad3f821d",
                local_dir=str(model_root / "facebook--nllb-200-distilled-600M"),
            )
            self.assertTrue(
                (
                    model_root
                    / "facebook--nllb-200-distilled-600M"
                    / ".shadowlingua-ready"
                ).is_file()
            )


class ModelInstallEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_model_install_requires_the_app_request_header(self) -> None:
        response = self.client.post("/api/models/install")

        self.assertEqual(response.status_code, 403)

    def test_model_install_requires_a_bearer_token(self) -> None:
        with patch("backend.main.begin_installation") as begin_installation:
            response = self.client.post(
                "/api/models/install",
                headers={
                    "Origin": "http://localhost:5173",
                    "X-ShadowLingua-Client": "web-app",
                },
            )

        self.assertEqual(response.status_code, 401)
        begin_installation.assert_not_called()

    def test_authorized_model_install_is_queued(self) -> None:
        with (
            patch("backend.main.begin_installation", return_value=True),
            patch(
                "backend.main.installation_status",
                return_value={"status": "downloading", "error": None},
            ),
            patch("backend.main.run_installation") as install,
        ):
            response = self.client.post(
                "/api/models/install",
                headers={
                    "Origin": "http://localhost:5173",
                    "X-ShadowLingua-Client": "web-app",
                    "Authorization": f"Bearer {API_TOKEN}",
                },
            )

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json(), {"status": "downloading", "error": None})
        install.assert_called_once_with()

    def test_private_network_preflight_is_allowed_for_local_web_origins(self) -> None:
        response = self.client.options(
            "/api/models/install",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "authorization,x-shadowlingua-client",
                "Access-Control-Request-Private-Network": "true",
            },
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.headers.get("access-control-allow-private-network"),
            "true",
        )
        self.assertIn(
            "authorization",
            response.headers.get("access-control-allow-headers", "").lower(),
        )

    def test_untrusted_origin_does_not_get_private_network_permission(self) -> None:
        response = self.client.options(
            "/api/models/install",
            headers={
                "Origin": "https://untrusted.example",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Private-Network": "true",
            },
        )

        self.assertEqual(response.status_code, 400)
        self.assertNotIn("access-control-allow-origin", response.headers)

    def test_release_web_origin_is_allowed_only_when_configured(self) -> None:
        with patch("backend.main.WEB_ORIGIN", "https://shadowlingua.github.io"):
            self.assertTrue(_is_allowed_origin("https://shadowlingua.github.io"))
            self.assertFalse(_is_allowed_origin("https://untrusted.example"))


if __name__ == "__main__":
    unittest.main()
