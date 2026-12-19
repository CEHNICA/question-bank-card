"""Safety-incident regressions: 审核节点 503 不能报成「上游繁忙或超时」。

Issue #126：上游返回 503 + ``Content safety screening is temporarily unavailable``
时，用户看到的是「独立 API 上游暂时繁忙或超时」，既以为额度用尽，也不知道是哪家
服务商在报错；白板题图还是原分辨率 PNG 直发，进一步抬高审核压力。
"""

from __future__ import annotations

import base64
import io
import os
import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase
from PIL import Image

from . import library_ai_settings as service, library_whiteboard

CONFIG = {
    "provider": "minimax",
    "model": "DeepSeek-V4.1-Flash-1214",
    "base_url": "https://api.minimaxi.com/v1",
    "supports_images": True,
    "thinking": True,
    "reasoning_effort": "low",
    "mode": "api",
}


def _response(status: int, payload: dict):
    response = mock.Mock(status_code=status)
    response.json.return_value = payload
    response.headers = {}
    return response


class ModerationFailureMessageTests(SimpleTestCase):
    def test_503_with_safety_detail_is_its_own_error_and_blames_nobody_else(self):
        error = service._transient_failure(CONFIG, 503, "Content safety screening is temporarily unavailable")
        self.assertIsInstance(error, service.ModerationUnavailableError)
        self.assertIsInstance(error, service.TransientServiceError)
        text = str(error)
        self.assertIn("MiniMax", text)
        self.assertIn("DeepSeek-V4.1-Flash-1214", text)
        self.assertIn("审核", text)
        self.assertIn("与额度、与本题耗时都无关", text)
        self.assertNotIn("繁忙或超时", text)

    def test_plain_503_keeps_transient_wording_but_names_the_service(self):
        error = service._transient_failure(CONFIG, 503, "Service Unavailable")
        self.assertIsInstance(error, service.TransientServiceError)
        self.assertNotIsInstance(error, service.ModerationUnavailableError)
        text = str(error)
        self.assertIn("繁忙或超时", text)
        self.assertIn("MiniMax", text)

    def test_moderation_keywords_cover_common_vendor_wordings(self):
        for detail in (
            "content safety screening is temporarily unavailable",
            "moderation_unavailable",
            "The safety system is overloaded",
            "内容安全审核服务暂时不可用",
        ):
            with self.subTest(detail=detail):
                self.assertTrue(service._looks_like_moderation_unavailable(detail), detail)
        self.assertFalse(service._looks_like_moderation_unavailable("Bad Gateway"))

    def test_non_safety_5xx_detail_is_not_mistaken_for_moderation(self):
        self.assertFalse(service._looks_like_moderation_unavailable("upstream connect error or disconnect"))


class RequestMappingTests(SimpleTestCase):
    def _call(self, response):
        with (
            mock.patch.object(service, "_acquire_pool_key", return_value="offline-key"),
            mock.patch.object(service.requests, "post", return_value=response),
        ):
            return service._request(CONFIG, "题干", [], 400, standalone=True)

    def test_http_503_safety_body_raises_moderation_error(self):
        response = _response(503, {"error": {"message": "Content safety screening is temporarily unavailable"}})
        with self.assertRaises(service.ModerationUnavailableError) as raised:
            self._call(response)
        text = str(raised.exception)
        self.assertIn("HTTP 503", text)
        self.assertIn("MiniMax", text)

    def test_http_503_plain_body_still_transient(self):
        response = _response(503, {"error": {"message": "Service Unavailable"}})
        with self.assertRaises(service.TransientServiceError) as raised:
            self._call(response)
        self.assertNotIsInstance(raised.exception, service.ModerationUnavailableError)

    def test_200_with_moderation_error_payload_is_classified(self):
        response = _response(200, {"error": {"message": "moderation service unavailable"}})
        with self.assertRaises(service.ModerationUnavailableError):
            self._call(response)


class ModerationRetryTests(SimpleTestCase):
    def test_one_short_backoff_retry_on_moderation_failure(self):
        failure = service.ModerationUnavailableError("审核节点挂了")
        config = dict(CONFIG)
        with (
            mock.patch.object(service, "_request", side_effect=[failure, ("ok", {"model": "m"})]) as request,
            mock.patch.object(service.time, "sleep") as sleep,
        ):
            text, _evidence = service._request_once_with_rate_limit(config, "p", [], 100)
        self.assertEqual(text, "ok")
        self.assertEqual(request.call_count, 2)
        sleep.assert_called_once_with(service.MODERATION_RETRY_DELAY)

    def test_second_moderation_failure_surfaces_instead_of_looping(self):
        failure = service.ModerationUnavailableError("审核节点挂了")
        config = dict(CONFIG)
        with (
            mock.patch.object(service, "_request", side_effect=[failure, failure]),
            mock.patch.object(service.time, "sleep") as sleep,
        ):
            with self.assertRaises(service.ModerationUnavailableError):
                service._request_once_with_rate_limit(config, "p", [], 100)
        self.assertEqual(sleep.call_count, 1)


class HumanizeSidecarMessageTests(SimpleTestCase):
    def test_sidecar_verbatim_message_is_rewritten(self):
        raw = "独立API上游暂时繁忙或超时，Content safety screening is temporarily unavailable. 请稍后再试。"
        text = service.humanize_upstream_message(raw)
        self.assertIn("内容安全审核服务暂时不可用", text)
        self.assertIn("与额度", text)
        self.assertNotIn("Content safety screening", text)

    def test_other_messages_pass_through_untouched(self):
        raw = "独立 API 当前触发并发或速率限制（HTTP 429），请稍后重试。"
        self.assertEqual(service.humanize_upstream_message(raw), raw)
        self.assertEqual(service.humanize_upstream_message(None), "")
        self.assertEqual(service.humanize_upstream_message(""), "")

    def test_moderation_rejection_is_not_repainted_as_outage(self):
        raw = "本题内容审核未通过，请修改题干后再试。"
        self.assertEqual(service.humanize_upstream_message(raw), raw)

    def test_sidecar_already_friendly_message_keeps_provider_and_model(self):
        raw = (
            "NVIDIA NIM · deepseek-ai/deepseek-v3.1 的内容安全审核服务暂时不可用"
            "（HTTP 503：Content safety screening is temporarily unavailable）；"
            "这与额度、与本题耗时都无关，可稍后重试，或临时换一个模型。"
        )
        self.assertEqual(service.humanize_upstream_message(raw), raw)


class CompanionFigureEncodingTests(SimpleTestCase):
    def _make_noise_png(self, width: int, height: int, *, alpha: bool = False) -> Path:
        mode = "RGBA" if alpha else "RGB"
        img = Image.frombytes(mode, (width, height), os.urandom(width * height * len(mode)))
        handle = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
        handle.close()
        img.save(handle.name, format="PNG")
        self.addCleanup(lambda: Path(handle.name).unlink(missing_ok=True))
        return Path(handle.name)

    def test_large_scan_is_downscaled_and_compressed(self):
        path = self._make_noise_png(3000, 2200)
        self.assertGreater(path.stat().st_size, library_whiteboard.MAX_COMPANION_FIGURE_BYTES)
        data_url = library_whiteboard._encode_companion_figure(path)
        self.assertIsNotNone(data_url)
        self.assertTrue(data_url.startswith(("data:image/webp;base64,", "data:image/jpeg;base64,")))
        raw = base64.b64decode(data_url.split(",", 1)[1])
        self.assertLessEqual(len(raw), library_whiteboard.MAX_COMPANION_FIGURE_BYTES)
        with Image.open(io.BytesIO(raw)) as decoded:
            self.assertEqual(max(decoded.size), library_whiteboard.MAX_COMPANION_FIGURE_EDGE)

    def test_small_figure_keeps_its_size(self):
        path = self._make_noise_png(320, 200)
        data_url = library_whiteboard._encode_companion_figure(path)
        raw = base64.b64decode(data_url.split(",", 1)[1])
        with Image.open(io.BytesIO(raw)) as decoded:
            self.assertEqual(decoded.size, (320, 200))

    def test_transparent_png_is_flattened_on_white(self):
        img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        handle = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
        handle.close()
        img.save(handle.name, format="PNG")
        self.addCleanup(lambda: Path(handle.name).unlink(missing_ok=True))
        data_url = library_whiteboard._encode_companion_figure(Path(handle.name))
        raw = base64.b64decode(data_url.split(",", 1)[1])
        with Image.open(io.BytesIO(raw)) as decoded:
            self.assertEqual(decoded.convert("RGB").getpixel((0, 0)), (255, 255, 255))

    def test_broken_file_is_skipped(self):
        handle = tempfile.NamedTemporaryFile(suffix=".png", delete=False)
        handle.write(b"not an image")
        handle.close()
        self.addCleanup(lambda: Path(handle.name).unlink(missing_ok=True))
        self.assertIsNone(library_whiteboard._encode_companion_figure(Path(handle.name)))
