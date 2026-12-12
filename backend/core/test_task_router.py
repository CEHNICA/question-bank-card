"""JEV task routing: preview limits, response parsing, and the safe route policy."""

from __future__ import annotations

import base64
import io
from unittest import mock

from django.test import SimpleTestCase
from PIL import Image

from . import readers, task_router


class PreviewTests(SimpleTestCase):
    def test_preview_is_jpeg_within_jev_limits(self):
        image = Image.new("RGB", (3000, 1690), "white")
        image_format, data = task_router._preview(image)
        self.assertEqual(image_format, "jpg")
        decoded = Image.open(io.BytesIO(base64.b64decode(data)))
        self.assertLessEqual(max(decoded.size), task_router.IMAGE_MAX_SIDE)
        self.assertGreaterEqual(min(decoded.size), task_router.IMAGE_MIN_SIDE)

    def test_tiny_preview_is_scaled_up_to_the_minimum(self):
        image = Image.new("RGB", (120, 80), "white")
        image_format, data = task_router._preview(image)
        decoded = Image.open(io.BytesIO(base64.b64decode(data)))
        self.assertEqual(image_format, "jpg")
        self.assertGreaterEqual(min(decoded.size), task_router.IMAGE_MIN_SIDE)

    def test_long_thin_strip_is_padded_without_exceeding_the_long_side(self):
        image = Image.new("RGB", (2400, 80), "white")
        _image_format, data = task_router._preview(image)
        decoded = Image.open(io.BytesIO(base64.b64decode(data)))
        self.assertLessEqual(max(decoded.size), task_router.IMAGE_MAX_SIDE)
        self.assertGreaterEqual(min(decoded.size), task_router.IMAGE_MIN_SIDE)

    def test_small_paste_is_not_sent_to_jev(self):
        self.assertFalse(task_router.is_routing_candidate(Image.new("RGB", (800, 360), "white")))
        self.assertTrue(task_router.is_routing_candidate(Image.new("RGB", (1400, 800), "white")))
        self.assertTrue(task_router.is_routing_candidate(Image.new("RGB", (1080, 2400), "white")))


class DecideTests(SimpleTestCase):
    def _response(self, route="vision_multi", confidence=0.47, multiple=1.0, spread=0.86, strong=0.92):
        return mock.Mock(
            status_code=200,
            json=lambda: {
                "model": "jev-1.14",
                "answers": {
                    "route": {
                        "type": "choice",
                        "choice": route,
                        "confidence": confidence,
                        "probabilities": {"vision_single": 0.0, "vision_multi": 0.6, "mineru": 0.39, "manual": 0.01},
                    },
                    "multiple_questions": {"type": "noul", "noul": multiple},
                    "two_page_spread": {"type": "noul", "noul": spread},
                    "needs_strong_reader": {"type": "noul", "noul": strong},
                },
                "usage": {"input_tokens": 4177},
            },
        )

    def test_decide_parses_typed_answers(self):
        image = Image.new("RGB", (900, 500), "white")
        with (
            mock.patch.dict("os.environ", {"QB_TASK_ROUTER": "1"}),
            mock.patch.object(task_router.credential_settings, "reveal_saved_key", return_value="key"),
            mock.patch.object(task_router.requests, "post", return_value=self._response()) as post,
        ):
            decision = task_router.decide(image)
        self.assertEqual(decision["route"], "vision_multi")
        self.assertAlmostEqual(decision["confidence"], 0.47)
        self.assertAlmostEqual(decision["multiple_questions"], 1.0)
        self.assertAlmostEqual(decision["two_page_spread"], 0.86)
        self.assertAlmostEqual(decision["needs_strong_reader"], 0.92)
        self.assertEqual(decision["input_tokens"], 4177)
        sent = post.call_args
        self.assertEqual(sent.kwargs["headers"]["TypeSafe-Danger-Zone-Images"], "true")
        self.assertEqual(sent.kwargs["json"]["model"], "jev-1.14")
        self.assertIn("assets", sent.kwargs["json"])

    def test_decide_returns_none_without_a_key(self):
        image = Image.new("RGB", (900, 500), "white")
        with (
            mock.patch.dict("os.environ", {"QB_TASK_ROUTER": "1"}),
            mock.patch.object(task_router.credential_settings, "reveal_saved_key", return_value=""),
            mock.patch.object(task_router.requests, "post") as post,
        ):
            self.assertIsNone(task_router.decide(image))
        post.assert_not_called()

    def test_decide_returns_none_on_http_error(self):
        image = Image.new("RGB", (900, 500), "white")
        with (
            mock.patch.dict("os.environ", {"QB_TASK_ROUTER": "1"}),
            mock.patch.object(task_router.credential_settings, "reveal_saved_key", return_value="key"),
            mock.patch.object(task_router.requests, "post", return_value=mock.Mock(status_code=403)),
        ):
            self.assertIsNone(task_router.decide(image))


class RoutePlanTests(SimpleTestCase):
    def test_multi_question_page_uses_a_strong_reader_without_mineru(self):
        plan = task_router.route_plan(
            {
                "route": "vision_multi",
                "confidence": 0.47,
                "multiple_questions": 1.0,
                "two_page_spread": 0.86,
                "needs_strong_reader": 0.92,
            },
            single_image=True,
            allow_cloud=True,
            cloud_ready=False,
        )
        self.assertEqual(plan["mode"], "vision_direct")
        self.assertTrue(plan["strong_reader"])

    def test_single_image_spread_is_not_sent_to_mineru(self):
        plan = task_router.route_plan(
            {
                "route": "vision_multi",
                "confidence": 0.47,
                "multiple_questions": 1.0,
                "two_page_spread": 0.86,
                "needs_strong_reader": 0.92,
            },
            single_image=True,
            allow_cloud=True,
            cloud_ready=True,
        )
        # MinerU receives this as one page and can lose a whole side; direct
        # vision with per-panel reads is the safer path for a single spread.
        self.assertEqual(plan["mode"], "vision_direct")
        self.assertTrue(plan["strong_reader"])

    def test_without_mineru_a_clear_multi_image_uses_the_strong_reader(self):
        plan = task_router.route_plan(
            {
                "route": "mineru",
                "confidence": 0.39,
                "multiple_questions": 1.0,
                "two_page_spread": 0.8,
                "needs_strong_reader": 0.9,
            },
            single_image=True,
            allow_cloud=True,
            cloud_ready=False,
        )
        self.assertEqual(plan["mode"], "vision_direct")
        self.assertTrue(plan["strong_reader"])

    def test_confident_mineru_route_requires_cloud_readiness(self):
        decision = {
            "route": "mineru",
            "confidence": 0.8,
            "multiple_questions": 0.8,
            "two_page_spread": 0.2,
            "needs_strong_reader": 0.4,
        }
        self.assertEqual(
            task_router.route_plan(decision, single_image=True, allow_cloud=True, cloud_ready=True)["mode"], "mineru"
        )
        # MinerU is not ready: a multi-question photo can still be read directly,
        # but it must use the stronger reader instead of silently returning one card.
        fallback = task_router.route_plan(decision, single_image=True, allow_cloud=True, cloud_ready=False)
        self.assertEqual(fallback["mode"], "vision_direct")
        self.assertTrue(fallback["strong_reader"])

    def test_single_question_route_keeps_the_normal_reader(self):
        plan = task_router.route_plan(
            {
                "route": "vision_single",
                "confidence": 0.92,
                "multiple_questions": 0.05,
                "two_page_spread": 0.0,
                "needs_strong_reader": 0.1,
            },
            single_image=True,
            allow_cloud=True,
            cloud_ready=True,
        )
        self.assertEqual(plan["mode"], "vision_direct")
        self.assertFalse(plan["strong_reader"])

    def test_multipage_documents_are_not_routed_as_a_single_image(self):
        plan = task_router.route_plan(
            {
                "route": "vision_multi",
                "confidence": 0.9,
                "multiple_questions": 1.0,
                "two_page_spread": 1.0,
                "needs_strong_reader": 0.9,
            },
            single_image=False,
            allow_cloud=True,
            cloud_ready=True,
        )
        self.assertEqual(plan, {})


class OptionAuditTests(SimpleTestCase):
    def test_audit_parses_per_card_option_counts(self):
        image = Image.new("RGB", (1200, 800), "white")
        response = mock.Mock(
            status_code=200,
            json=lambda: {
                "answers": {
                    "q0": {
                        "type": "choice",
                        "choice": "three",
                        "confidence": 0.8,
                        "probabilities": {"three": 0.9, "four": 0.05, "unknown": 0.05},
                    }
                }
            },
        )
        with (
            mock.patch.dict("os.environ", {"QB_TASK_ROUTER": "1"}),
            mock.patch.object(task_router.credential_settings, "reveal_saved_key", return_value="key"),
            mock.patch.object(task_router.requests, "post", return_value=response) as post,
        ):
            result = task_router.audit_options(image, [{"key": "card-1", "stem": "第1题", "option_count": 4}])
        self.assertEqual(result["card-1"]["choice"], "three")
        self.assertAlmostEqual(result["card-1"]["probability"], 0.9)
        sent = post.call_args.kwargs["json"]
        self.assertEqual(sent["model"], "jev-1.14")
        self.assertIn("q0", sent["questions"])


class ReaderOverrideTests(SimpleTestCase):
    def test_using_engine_temporarily_overrides_the_primary_reader(self):
        engine = readers.Engine("minimax", "MiniMax-M3")
        with mock.patch.object(readers, "primary_readiness", return_value={"engine": None}):
            self.assertIsNone(readers.primary_engine())
            with readers.using_engine(engine):
                self.assertIs(readers.primary_engine(), engine)
            self.assertIsNone(readers.primary_engine())
