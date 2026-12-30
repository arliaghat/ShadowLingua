import os
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.companion import _data_directory


class CompanionDataDirectoryTests(unittest.TestCase):
    def test_uses_local_app_data_on_windows(self) -> None:
        with (
            patch("backend.companion.platform.system", return_value="Windows"),
            patch.dict(os.environ, {"LOCALAPPDATA": "C:\\Users\\Test\\AppData\\Local"}),
        ):
            self.assertEqual(
                _data_directory(),
                Path("C:\\Users\\Test\\AppData\\Local\\ShadowLingua"),
            )

    def test_uses_application_support_on_macos(self) -> None:
        with patch("backend.companion.platform.system", return_value="Darwin"):
            self.assertEqual(
                _data_directory(),
                Path.home() / "Library" / "Application Support" / "ShadowLingua",
            )

    def test_respects_xdg_data_home_on_linux(self) -> None:
        with (
            patch("backend.companion.platform.system", return_value="Linux"),
            patch.dict(os.environ, {"XDG_DATA_HOME": "/home/test/.local/share"}),
        ):
            self.assertEqual(
                _data_directory(),
                Path("/home/test/.local/share/ShadowLingua"),
            )


if __name__ == "__main__":
    unittest.main()
