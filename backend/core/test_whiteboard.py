"""Tests for built-in offline whiteboard storage & restrained Companion Learning Agent."""

from __future__ import annotations

import base64
import io
import json
import tempfile
from pathlib import Path
from unittest import mock

from django.test import TestCase, override_settings
from PIL import Image

from . import library_whiteboard
from .models import Paper, PublishedQuestion, Question, WhiteboardBoard


def _sample_png_data_url(width: int = 120, height: int = 80, color=(255, 255, 255)) -> str:
    img = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class WhiteboardTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._override = override_settings(DATA_ROOT=Path(self._tmp.name))
        self._override.enable()
        self.addCleanup(self._override.disable)

        self.paper = Paper.objects.create(filename="测试数学卷.pdf", status="done")
        self.question = Question.objects.create(
            paper=self.paper,
            number=1,
            stem="解方程：$2x + 3 = 7$。",
            question_type="free_response",
            state="approved",
        )
        self.pub = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.question,
            source_filename=self.paper.filename,
            number=1,
            question_type="free_response",
            content={
                "stem": "解方程：$2x + 3 = 7$。",
                "options": {},
                "figures": [],
                "answer": "$x = 2$",
                "analysis": "移项得 $2x = 4$，两边同除以 $2$ 得 $x = 2$。",
            },
            content_hash="a" * 64,
            version=1,
            status=PublishedQuestion.Status.PUBLISHED,
        )
        self.hdr = {"HTTP_X_QB_REQUEST": "1"}

    def test_whiteboard_page_and_vendor_assets_served(self) -> None:
        page = self.client.get("/whiteboard")
        self.assertEqual(page.status_code, 200)
        html = page.content.decode("utf-8")
        self.assertIn("js-draw.bundle.js", html)
        self.assertIn("whiteboard-companion.js", html)
        self.assertIn("wbCompanionPanel", html)

        js_resp = self.client.get("/vendor/js-draw/js-draw.bundle.js")
        self.assertEqual(js_resp.status_code, 200)
        js_bytes = b"".join(js_resp.streaming_content)
        js_resp.close()
        self.assertGreater(len(js_bytes), 100_000)

        css_resp = self.client.get("/vendor/js-draw/Editor.css")
        self.assertEqual(css_resp.status_code, 200)
        css_resp.close()

        bad_resp = self.client.get("/vendor/js-draw/../../secret.txt")
        self.assertEqual(bad_resp.status_code, 404)

    def test_board_crud_svg_sanitization_and_anti_spoiler_payload(self) -> None:
        # Missing guard header is rejected
        blocked = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk)}),
            content_type="application/json",
        )
        self.assertEqual(blocked.status_code, 403)

        created = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk), "paper_style": "dot"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(created.status_code, 201)
        body = created.json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["created"])
        board_id = body["board"]["id"]
        # Visible content strips answer/analysis; reference_solution holds them separately
        q_payload = body["board"]["question"]
        self.assertNotIn("answer", q_payload["content"])
        self.assertNotIn("analysis", q_payload["content"])
        self.assertTrue(q_payload["has_reference_solution"])
        self.assertEqual(q_payload["reference_solution"]["answer"], "$x = 2$")

        # ensure_latest reuses existing board
        reused = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk), "ensure_latest": True}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(reused.status_code, 200)
        self.assertFalse(reused.json()["created"])
        self.assertEqual(reused.json()["board"]["id"], board_id)

        # Save SVG (with injected script tag stripped) + PNG preview
        dirty_svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="alert(1)">'
            '<script>alert("xss")</script><path d="M0 0 L10 10" stroke="#000"/></svg>'
        )
        saved = self.client.put(
            f"/api/whiteboards/{board_id}",
            data=json.dumps(
                {
                    "svg": dirty_svg,
                    "preview_data_url": _sample_png_data_url(),
                    "paper_style": "ruled",
                    "stroke_count": 7,
                }
            ),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["board"]["stroke_count"], 7)
        self.assertTrue(saved.json()["board"]["has_preview"])

        loaded = self.client.get(f"/api/whiteboards/{board_id}").json()
        self.assertNotIn("<script", loaded["board"]["svg"].lower())
        self.assertNotIn("onload=", loaded["board"]["svg"].lower())
        self.assertIn("<path", loaded["board"]["svg"])

        preview = self.client.get(f"/api/whiteboards/{board_id}/preview.png")
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview["Content-Type"], "image/png")

        # Save snapshot as question solution image
        sol_resp = self.client.post(
            f"/api/whiteboards/{board_id}/save-solution-image",
            data=json.dumps({"snapshot_data_url": _sample_png_data_url(300, 200, (240, 248, 244))}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(sol_resp.status_code, 200)
        self.assertTrue(sol_resp.json()["ok"])
        self.assertIn("figure", sol_resp.json())

        # Delete removes DB row and disk folder
        folder = Path(self._tmp.name) / "whiteboards" / board_id
        self.assertTrue(folder.is_dir())
        deleted = self.client.delete(f"/api/whiteboards/{board_id}", **self.hdr)
        self.assertEqual(deleted.status_code, 200)
        self.assertFalse(WhiteboardBoard.objects.filter(pk=board_id).exists())
        self.assertFalse(folder.exists())

    def test_companion_restraint_and_socratic_checks(self) -> None:
        board = WhiteboardBoard.objects.create(publication=self.pub, title="草稿 1")

        # 1. Auto check with zero signal skips without touching model
        with mock.patch.object(library_whiteboard, "_invoke_companion_model") as invoke_mock:
            skipped = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_pause",
                        "hint_level": 1,
                        "telemetry": {"stroke_count": 0, "stroke_delta": 0, "idle_seconds": 5, "recent_erases": 0},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(skipped.status_code, 200)
            self.assertTrue(skipped.json()["skipped"])
            invoke_mock.assert_not_called()

        # 2. Auto check when on_track is strictly clamped to silent
        ready_status = {
            "ok": True,
            "api_ready": True,
            "vision_ready": True,
            "supports_images": True,
            "provider": "modelscope",
            "provider_label": "魔搭",
            "model": "Qwen-VL",
            "reason": "",
        }
        on_track_reply = json.dumps(
            {
                "should_speak": True,  # Even if LLM forgets restraint, backend enforces silence!
                "status": "on_track",
                "urgency": "gentle",
                "detected_stage": "化简推导",
                "progress_percent": 60,
                "headline": "思路顺畅，继续推进",
                "suggestion": "不错，继续往下算。",
                "next_hint_level": 2,
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(on_track_reply, {"model": "Qwen-VL"})
            ),
        ):
            res = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_pause",
                        "hint_level": 1,
                        "snapshot_data_url": _sample_png_data_url(),
                        "telemetry": {"stroke_count": 8, "stroke_delta": 8, "idle_seconds": 32, "recent_erases": 0},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            ).json()
            self.assertTrue(res["ok"])
            self.assertFalse(res["result"]["should_speak"])
            self.assertEqual(res["result"]["urgency"], "silent")

        # 3. Auto check spotting minor_slip speaks once, and duplicate headline is suppressed on repeat
        slip_reply = json.dumps(
            {
                "should_speak": True,
                "status": "minor_slip",
                "urgency": "gentle",
                "detected_stage": "移项化简",
                "progress_percent": 50,
                "headline": "第 1 步移项符号值得再核对",
                "suggestion": "把 $+3$ 移到等号右边时，记得变号再算一次 $7 - 3$ 哦。",
                "next_hint_level": 2,
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(slip_reply, {"model": "Qwen-VL"})
            ) as call_mock,
        ):
            first = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_erase",
                        "hint_level": 1,
                        "snapshot_data_url": _sample_png_data_url(),
                        "telemetry": {"stroke_count": 10, "stroke_delta": 2, "idle_seconds": 6, "recent_erases": 3},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            ).json()
            self.assertTrue(first["result"]["should_speak"])
            self.assertEqual(first["result"]["urgency"], "gentle")
            # Prompt includes hidden judge reference answer with anti-spoiler rule
            sent_prompt = call_mock.call_args[0][0]
            self.assertIn("隐藏裁判参考", sent_prompt)
            self.assertIn("$x = 2$", sent_prompt)

            repeat = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_pause",
                        "hint_level": 1,
                        "snapshot_data_url": _sample_png_data_url(),
                        "telemetry": {"stroke_count": 14, "stroke_delta": 4, "idle_seconds": 35, "recent_erases": 0},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            ).json()
            self.assertFalse(repeat["result"]["should_speak"])
            self.assertEqual(repeat["result"]["urgency"], "silent")

        # 4. Unconfigured API returns clean 503 with api_ready=False
        not_ready = {
            "ok": True,
            "api_ready": False,
            "vision_ready": False,
            "supports_images": False,
            "provider": "",
            "provider_label": "",
            "model": "",
            "reason": "尚未配置 API",
        }
        with mock.patch.object(library_whiteboard, "companion_status_payload", return_value=not_ready):
            unavail = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps({"trigger": "manual_check", "hint_level": 1}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(unavail.status_code, 503)
            self.assertFalse(unavail.json()["api_ready"])

    def test_companion_prefers_settings_reasoning_engine(self) -> None:
        reasoning_cfg = {
            "version": 1,
            "provider": "opencode_go",
            "model": "gemini-4-argon",
            "base_url": "https://opencode.ai/zen/go/v1",
            "supports_images": True,
            "thinking": False,
            "reasoning_effort": "high",
            "verified": True,
            "resolved_model": "gemini-4-argon",
            "source": "agent",
            "key_configured": True,
            "ready": True,
        }
        answer_unready = {
            "api_ready": False,
            "supports_images": False,
            "provider": "modelscope",
            "model": "",
        }
        with (
            mock.patch.object(library_whiteboard.intake_agent_settings, "load", return_value=reasoning_cfg),
            mock.patch.object(library_whiteboard.library_ai_settings, "public_status", return_value=answer_unready),
        ):
            status = library_whiteboard.companion_status_payload()
            self.assertTrue(status["api_ready"])
            self.assertTrue(status["vision_ready"])
            self.assertEqual(status["source"], "reasoning")
            self.assertEqual(status["source_label"], "推理引擎")
            self.assertEqual(status["model"], "gemini-4-argon")

            with mock.patch.object(
                library_whiteboard.library_ai_settings,
                "_request",
                return_value=('{"should_speak": true, "headline": "ok"}', {"model": "gemini-4-argon"}),
            ) as req_mock:
                library_whiteboard._invoke_companion_model("hello", ["data:image/png;base64,abc"])
                req_mock.assert_called_once()
                args, kwargs = req_mock.call_args
                self.assertEqual(args[0]["provider"], "opencode_go")
                self.assertEqual(args[0]["model"], "gemini-4-argon")
                self.assertEqual(args[3], 2400)
                self.assertTrue(kwargs["explicit_api"])
                self.assertTrue(kwargs["standalone"])

        # Thinking reasoning models receive 8000-token headroom to avoid mid-thought truncation.
        thinking_cfg = {**reasoning_cfg, "model": "MiniMax-M3.1", "provider": "minimax", "thinking": True}
        with (
            mock.patch.object(library_whiteboard.intake_agent_settings, "load", return_value=thinking_cfg),
            mock.patch.object(
                library_whiteboard.library_ai_settings,
                "_request",
                return_value=('{"should_speak": true, "headline": "ok"}', {"model": "MiniMax-M3.1"}),
            ) as req_mock,
        ):
            library_whiteboard._invoke_companion_model("hello", [])
            self.assertEqual(req_mock.call_args[0][3], 8000)

    def test_standalone_whiteboard_serializes_siblings_without_circular_reference(self):
        res = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": None, "ensure_latest": False, "paper_style": "blank"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(res.status_code, 201, res.content)
        payload = res.json()
        self.assertTrue(payload["ok"])
        board = payload["board"]
        self.assertIsNone(board["publication_id"])
        self.assertEqual(len(board["siblings"]), 1)
        self.assertEqual(board["siblings"][0]["id"], board["id"])
