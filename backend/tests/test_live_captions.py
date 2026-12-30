import asyncio
import unittest
from unittest.mock import patch

from backend.main import _enqueue_latest_live_chunk
from backend.live_captions import translate_live_segments


class LiveCaptionTranslationTests(unittest.TestCase):
    def test_translates_only_final_segments_with_live_latency_settings(self) -> None:
        segments = [
            {
                "audio_start": 0.2,
                "audio_end": 1.2,
                "original": "At the left we turn.",
                "translation": "",
                "status": "final",
            },
            {
                "audio_start": 1.3,
                "audio_end": 1.8,
                "original": "And then...",
                "translation": "",
                "status": "interim",
            },
        ]
        with patch(
            "backend.live_captions.translate_to_persian",
            return_value=["در سمت چپ می‌پیچیم."],
        ) as translate:
            translated = translate_live_segments("en", segments)

        translate.assert_called_once_with(
            ["At the left we turn."],
            "en",
            num_beams=2,
            max_new_tokens=96,
        )
        self.assertEqual(translated[0]["translation"], "در سمت چپ می‌پیچیم.")
        self.assertEqual(translated[1]["translation"], "")


class LiveChunkQueueTests(unittest.TestCase):
    def test_keeps_the_newest_pending_chunk_when_processing_falls_behind(self) -> None:
        queue: asyncio.Queue[tuple[dict[str, object], bytes]] = asyncio.Queue(maxsize=1)
        older = ({"chunk_id": "older"}, b"older audio")
        latest = ({"chunk_id": "latest"}, b"latest audio")

        self.assertFalse(_enqueue_latest_live_chunk(queue, older))
        self.assertTrue(_enqueue_latest_live_chunk(queue, latest))

        self.assertEqual(queue.get_nowait(), latest)
        queue.task_done()


if __name__ == "__main__":
    unittest.main()
