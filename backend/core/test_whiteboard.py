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

from . import library_ai_settings, library_solutions, library_whiteboard
from .models import (
    LibraryTag,
    LibraryTagAssignment,
    LibraryTagSuggestion,
    Paper,
    PublishedQuestion,
    Question,
    WhiteboardBoard,
)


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
            paper=self.paper, number=1, stem="解方程：$2x + 3 = 7$。", question_type="free_response", state="approved"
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
            "/api/whiteboards", data=json.dumps({"publication_id": str(self.pub.pk)}), content_type="application/json"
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
        answer_unready = {"api_ready": False, "supports_images": False, "provider": "modelscope", "model": ""}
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

    def test_autonomous_companion_actions_diff_pins_and_working_memory(self):
        board = WhiteboardBoard.objects.create(publication=self.pub, title="自主伴学测试")
        ready_status = {
            "ok": True,
            "api_ready": True,
            "vision_ready": True,
            "supports_images": True,
            "provider": "minimax",
            "provider_label": "MiniMax",
            "model": "MiniMax-VL",
            "reason": "",
        }
        img1 = _sample_png_data_url()
        # Slightly different PNG bytes for before/after diff check
        buf = io.BytesIO()
        Image.new("RGB", (320, 200), (245, 250, 248)).save(buf, format="PNG")
        img2 = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")

        # 1. spot_pin with self-schedule + working memory + before/after diff
        pin_reply = json.dumps(
            {
                "action": "spot_pin",
                "should_speak": True,
                "status": "minor_slip",
                "urgency": "nudge",
                "detected_stage": "移项化简",
                "progress_percent": 45,
                "headline": "移项符号再核对一下",
                "suggestion": "左边移到右边时 $+3$ 需要变号哦。",
                "pin": {"x": 420, "y": 310, "note": "这里移项符号再瞄一眼？"},
                "next_check_in_seconds": 18,
                "wake_on": ["erase_burst", "stroke_stop"],
                "memory": {
                    "student_approach": "先移项再配方法",
                    "holding_back": "暂未检验分母非零",
                    "mood": "谨慎试探",
                },
                "next_hint_level": 2,
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(pin_reply, {"model": "MiniMax-VL"})
            ) as call_mock,
        ):
            resp = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_watch",
                        "hint_level": 1,
                        "snapshot_data_url": img2,
                        "previous_snapshot_data_url": img1,
                        "telemetry": {"stroke_count": 10, "stroke_delta": 5, "idle_seconds": 6, "recent_erases": 0},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(resp.status_code, 200, resp.content)
            body = resp.json()
            self.assertTrue(body["used_diff"])
            self.assertEqual(len(call_mock.call_args[0][1]), 2, "Before & After snapshots are both sent to VLM")
            res = body["result"]
            self.assertEqual(res["action"], "spot_pin")
            self.assertEqual(res["pin"], {"x": 420.0, "y": 310.0, "note": "这里移项符号再瞄一眼？"})
            self.assertEqual(res["next_check_in_seconds"], 18)
            self.assertEqual(res["wake_on"], ["erase_burst", "stroke_stop"])
            self.assertNotIn("memory", res, "Internal scratchpad memory stays private on backend")

        board.refresh_from_db()
        self.assertEqual(board.companion_state["memory"]["student_approach"], "先移项再配方法")

        # 2. Next turn injects prior memory into prompt, and quiet_nod stays silent with short nod
        nod_reply = json.dumps(
            {
                "action": "quiet_nod",
                "should_speak": False,
                "status": "on_track",
                "urgency": "silent",
                "detected_stage": "化简完成",
                "progress_percent": 75,
                "headline": "移项已修正很稳",
                "suggestion": "",
                "next_check_in_seconds": 90,
                "wake_on": ["erase_burst", "long_pause"],
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(nod_reply, {"model": "MiniMax-VL"})
            ) as call_mock2,
        ):
            resp2 = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_watch",
                        "hint_level": 1,
                        "snapshot_data_url": img2,
                        "telemetry": {"stroke_count": 16, "stroke_delta": 6, "idle_seconds": 5, "recent_erases": 0},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(resp2.status_code, 200)
            prompt_sent = call_mock2.call_args[0][0]
            self.assertIn("先移项再配方法", prompt_sent)
            self.assertIn("暂未检验分母非零", prompt_sent)
            res2 = resp2.json()["result"]
            self.assertEqual(res2["action"], "quiet_nod")
            self.assertFalse(res2["should_speak"])
            self.assertIsNone(res2["pin"])
            self.assertEqual(res2["next_check_in_seconds"], 90)

        # 3. celebrate_wrap speaks clearly on completion even in auto_watch
        done_reply = json.dumps(
            {
                "action": "celebrate_wrap",
                "should_speak": True,
                "status": "completed",
                "urgency": "gentle",
                "detected_stage": "已完成",
                "progress_percent": 100,
                "headline": "推导完整，答案正确",
                "suggestion": "整套配方法一气呵成，结果正确！可以存为本题解析图或继续下一题。",
                "next_check_in_seconds": 180,
                "wake_on": [],
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(done_reply, {"model": "MiniMax-VL"})
            ),
        ):
            resp3 = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "auto_watch",
                        "hint_level": 1,
                        "snapshot_data_url": img2,
                        "telemetry": {"stroke_count": 22, "stroke_delta": 6, "idle_seconds": 6, "recent_erases": 0},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(resp3.status_code, 200)
            res3 = resp3.json()["result"]
            self.assertEqual(res3["action"], "celebrate_wrap")
            self.assertTrue(res3["should_speak"])
            self.assertEqual(res3["progress_percent"], 100)

    def test_mark_question_placed_and_filter_answer_figures(self) -> None:
        self.pub.content = {
            **self.pub.content,
            "figures": [
                {"file": "figure-1.png", "layout": "block", "position": "stem"},
                {"file": "figure-2.png", "layout": "block", "position": "answer"},
            ],
        }
        self.pub.save(update_fields=["content"])
        folder = Path(self._tmp.name) / "library" / str(self.pub.pk)
        folder.mkdir(parents=True, exist_ok=True)
        for fname in ("figure-1.png", "figure-2.png"):
            Image.new("RGB", (80, 60), (255, 255, 255)).save(folder / fname, format="PNG")

        created = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk), "paper_style": "blank"}),
            content_type="application/json",
            **self.hdr,
        ).json()
        board_id = created["board"]["id"]
        visible_figs = created["board"]["question"]["content"]["figures"]
        self.assertEqual([f["file"] for f in visible_figs], ["figure-1.png"])

        saved = self.client.put(
            f"/api/whiteboards/{board_id}",
            data=json.dumps(
                {
                    "svg": '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>',
                    "stroke_count": 0,
                    "mark_question_placed": True,
                }
            ),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertTrue(saved.json()["board"]["companion_state"]["question_placed"])
        loaded = self.client.get(f"/api/whiteboards/{board_id}").json()
        self.assertTrue(loaded["board"]["companion_state"]["question_placed"])

    def test_dual_brain_settings_and_question_mark_gesture_relay(self) -> None:
        board = WhiteboardBoard.objects.create(publication=self.pub, title="双脑问号页")

        # 1. Companion settings GET & PUT (default lively persona, partial persona switch without wiping dual_mode)
        get_resp = self.client.get("/api/whiteboards/companion/settings")
        self.assertEqual(get_resp.status_code, 200)
        get_body = get_resp.json()
        self.assertEqual(get_body["settings"]["dual_mode"], "dual")
        self.assertEqual(get_body["settings"]["persona"], "lively")
        self.assertEqual([p["key"] for p in get_body["personas"]], ["lively", "gentle", "mentor", "minimal"])

        put_resp = self.client.put(
            "/api/whiteboards/companion/settings",
            data=json.dumps({"persona": "gentle"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(put_resp.status_code, 200)
        self.assertEqual(put_resp.json()["settings"]["persona"], "gentle")
        self.assertEqual(put_resp.json()["settings"]["dual_mode"], "dual")
        self.assertEqual(put_resp.json()["status"]["persona"], "gentle")
        self.assertEqual(put_resp.json()["status"]["persona_label"], "温柔学姐")

        # Reset back to default lively for the gesture test below
        self.client.put(
            "/api/whiteboards/companion/settings",
            data=json.dumps({"dual_mode": "dual", "fast_mode": "auto", "persona": "lively"}),
            content_type="application/json",
            **self.hdr,
        )

        # 2. Fast Brain responds quickly to drawn `?` gesture (and strips any accidental internal prefix)
        ready_status = {
            "ok": True,
            "api_ready": True,
            "vision_ready": True,
            "supports_images": True,
            "provider": "minimax",
            "provider_label": "MiniMax",
            "model": "MiniMax-M3.1-Flash",
            "reason": "",
            "dual_mode": "dual",
            "fast_mode": "auto",
            "persona": "lively",
            "persona_label": "活泼同桌",
            "fast_brain": {
                "ready": True,
                "provider": "minimax",
                "provider_label": "MiniMax",
                "model": "MiniMax-M3",
                "supports_images": True,
                "mode_label": "自动快脑（看图模型极速档）",
            },
            "deep_brain": {
                "ready": True,
                "provider": "minimax",
                "provider_label": "MiniMax",
                "model": "MiniMax-M3.1-Flash",
                "source_label": "推理引擎",
                "supports_images": True,
            },
        }
        fast_reply_json = json.dumps(
            {
                "action": "soft_whisper",
                "should_speak": True,
                "status": "stuck",
                "urgency": "gentle",
                "detected_stage": "审题中",
                "progress_percent": 15,
                "headline": "收到问号",
                "suggestion": "⚡ 快脑：诶这题有点复杂，我先仔细思考一下哈…",
                "need_deep": True,
                "deep_focus": "核对移项变号并给第一步方向",
                "next_check_in_seconds": 45,
                "wake_on": ["erase_burst", "long_pause"],
                "next_hint_level": 1,  # Even if LLM returns 1 on Lv.1, backend must bump to 2!
            },
            ensure_ascii=False,
        )
        img = _sample_png_data_url(300, 200, (255, 255, 255))
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(fast_reply_json, {"model": "MiniMax-M3"})
            ) as fast_mock,
        ):
            r_fast = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "gesture_question",
                        "hint_level": 1,
                        "brain": "fast",
                        "gesture": {"kind": "question_mark", "x": 360, "y": 420},
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 2, "stroke_delta": 2, "idle_seconds": 1},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_fast.status_code, 200)
            body_fast = r_fast.json()
            self.assertEqual(body_fast["brain"], "fast")
            self.assertTrue(body_fast["result"]["need_deep"])
            self.assertEqual(body_fast["result"]["next_hint_level"], 2)
            # Accidental internal prefix is stripped before reaching UI
            self.assertEqual(body_fast["result"]["suggestion"], "诶这题有点复杂，我先仔细思考一下哈…")
            sent_fast_prompt = fast_mock.call_args[0][0]
            self.assertIn("活泼数学同桌", sent_fast_prompt)
            self.assertIn("严禁出现「快脑」「慢脑」「推理脑」「外脑」", sent_fast_prompt)
            self.assertIn("几乎还没动笔", sent_fast_prompt)
            self.assertIn("(360.0, 420.0)", sent_fast_prompt)
            self.assertEqual(fast_mock.call_args.kwargs.get("brain"), "fast")

        # Fast handoff must not pollute persisted tips before Deep Brain completes
        board.refresh_from_db()
        self.assertEqual(len(board.companion_state.get("tips") or []), 0)

        # 3. Deep Brain receives persona + holding line + gesture coords and auto-anchors pin near `?`
        deep_reply_json = json.dumps(
            {
                "action": "soft_whisper",
                "should_speak": True,
                "status": "stuck",
                "urgency": "gentle",
                "detected_stage": "列式求解",
                "progress_percent": 30,
                "headline": "先把常数项移到右边",
                "suggestion": "把 $+3$ 移到等号右边变成 $-3$，先算 $2x$ 等于多少。",
                "next_check_in_seconds": 40,
                "wake_on": ["stroke_stop", "long_pause"],
                "next_hint_level": 1,
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard,
                "_invoke_companion_model",
                return_value=(deep_reply_json, {"model": "MiniMax-M3.1-Flash"}),
            ) as deep_mock,
        ):
            r_deep = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "gesture_question",
                        "hint_level": 1,
                        "brain": "deep",
                        "fast_reply": "诶这题有点复杂，我先仔细思考一下哈…",
                        "gesture": {"kind": "question_mark", "x": 360, "y": 420},
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 2, "stroke_delta": 2, "idle_seconds": 2},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_deep.status_code, 200)
            body_deep = r_deep.json()
            self.assertEqual(body_deep["brain"], "deep")
            self.assertEqual(body_deep["result"]["action"], "spot_pin")
            self.assertEqual(body_deep["result"]["pin"]["x"], 360.0)
            self.assertEqual(body_deep["result"]["pin"]["y"], 420.0)
            self.assertEqual(body_deep["result"]["next_hint_level"], 2)
            sent_deep_prompt = deep_mock.call_args[0][0]
            self.assertIn("活泼数学同桌", sent_deep_prompt)
            self.assertIn("过渡话", sent_deep_prompt)
            self.assertIn("(360.0, 420.0)", sent_deep_prompt)

    def test_talkact_blackboard_speak_first_stale_guard_and_custom_persona(self) -> None:
        board = WhiteboardBoard.objects.create(publication=self.pub, title="专业双脑黑板测试")

        # 1. Humanizer preserves LaTeX while stripping bold, bullets, quotes, internal prefixes & casual trailing '。'
        raw = "「⚡ 快脑：**先别慌**，把 $+3$ 移过去变成 $2x = 7 - 3$ 哦。」"
        cleaned = library_whiteboard._humanize_companion_reply(raw, casual=True)
        self.assertEqual(cleaned, "先别慌，把 $+3$ 移过去变成 $2x = 7 - 3$ 哦。")
        casual_clean = library_whiteboard._humanize_companion_reply("“怎么啦，卡在这儿了吗。”", casual=True)
        self.assertEqual(casual_clean, "怎么啦，卡在这儿了吗")

        # 2. Custom persona validation & persistence
        bad_custom = self.client.put(
            "/api/whiteboards/companion/settings",
            data=json.dumps({"persona": "custom", "custom_persona_name": "毒舌学长", "custom_persona_prompt": ""}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(bad_custom.status_code, 400)
        ok_custom = self.client.put(
            "/api/whiteboards/companion/settings",
            data=json.dumps(
                {
                    "persona": "custom",
                    "custom_persona_name": "毒舌学长",
                    "custom_persona_prompt": "高数满分的傲娇学长，嘴硬心软，爱吐槽但每次都精准点醒。",
                }
            ),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(ok_custom.status_code, 200)
        self.assertEqual(ok_custom.json()["status"]["persona"], "custom")
        self.assertEqual(ok_custom.json()["status"]["persona_label"], "毒舌学长")

        ready_status = {
            "ok": True,
            "api_ready": True,
            "vision_ready": True,
            "supports_images": True,
            "provider": "minimax",
            "provider_label": "MiniMax",
            "model": "MiniMax-M3.1-Flash",
            "reason": "",
            "dual_mode": "dual",
            "fast_mode": "auto",
            "persona": "custom",
            "persona_label": "毒舌学长",
            "fast_brain": {
                "ready": True,
                "provider": "minimax",
                "provider_label": "MiniMax",
                "model": "MiniMax-M3",
                "supports_images": True,
                "mode_label": "自动快脑",
            },
            "deep_brain": {
                "ready": True,
                "provider": "minimax",
                "provider_label": "MiniMax",
                "model": "MiniMax-M3.1-Flash",
                "source_label": "推理引擎",
                "supports_images": True,
            },
        }
        img = _sample_png_data_url(300, 200, (255, 255, 255))

        # 3. TalkAct Speak-First plain-text `@think:` protocol (zero JSON form drag!)
        speak_first_raw = "这方程还要我出马？行吧，我先瞄一眼你写到哪儿了。\n@think: 检查移项符号是否出错"
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard, "_invoke_companion_model", return_value=(speak_first_raw, {"model": "MiniMax-M3"})
            ) as fast_mock,
        ):
            r1 = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "hint_step",
                        "hint_level": 1,
                        "brain": "fast",
                        "turn_id": 5,
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 6, "stroke_delta": 6, "idle_seconds": 3},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r1.status_code, 200)
            res1 = r1.json()["result"]
            self.assertEqual(res1["suggestion"], "这方程还要我出马？行吧，我先瞄一眼你写到哪儿了")
            self.assertTrue(res1["need_deep"])
            self.assertEqual(res1["deep_focus"], "检查移项符号是否出错")
            self.assertTrue(res1["thinking_caption"])
            self.assertIn("毒舌学长", fast_mock.call_args[0][0])

        # 4. Deep Brain writes State Digest + clean transcript into SharedBlackboard
        deep_digest_json = json.dumps(
            {
                "action": "soft_whisper",
                "should_speak": True,
                "status": "minor_slip",
                "urgency": "gentle",
                "detected_stage": "移项",
                "progress_percent": 40,
                "headline": "移项忘了变号",
                "suggestion": "喂，把 $+3$ 移到右边怎么还写着加号呀，赶紧改成 $7 - 3$ 算算看。",
                "digest": {
                    "canvas_summary": "学生写了 2x = 7 + 3",
                    "student_approach": "直接移项求解一元一次方程",
                    "verified_facts": "移项时 +3 漏了变号，应为 2x = 7 - 3 = 4",
                    "holding_back": "暂不直接说出最终答案 x = 2",
                    "next_step_clue": "算出 7 - 3 后两边同除以 2",
                },
                "next_check_in_seconds": 30,
                "wake_on": ["stroke_stop"],
                "next_hint_level": 2,
            },
            ensure_ascii=False,
        )
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard,
                "_invoke_companion_model",
                return_value=(deep_digest_json, {"model": "MiniMax-M3.1-Flash"}),
            ) as deep_mock,
        ):
            r2 = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "hint_step",
                        "hint_level": 1,
                        "brain": "deep",
                        "turn_id": 5,
                        "deep_focus": "检查移项符号是否出错",
                        "fast_reply": res1["suggestion"],
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 6, "stroke_delta": 0, "idle_seconds": 4},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r2.status_code, 200)
            self.assertIn("检查移项符号是否出错", deep_mock.call_args[0][0])
            self.assertNotIn("digest", r2.json()["result"])

        # 5. Next Fast Brain turn automatically receives BOTH Slow Brain's digest AND clean transcript (zero stalling lines!)
        board.refresh_from_db()
        bb = board.companion_state["blackboard"]
        self.assertEqual(bb["digest"]["verified_facts"], "移项时 +3 漏了变号，应为 2x = 7 - 3 = 4")
        self.assertEqual(len(bb["transcript"]), 1)
        self.assertNotIn("先瞄一眼", bb["transcript"][0]["text"])

        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard,
                "_invoke_companion_model",
                return_value=("对喽，两边再同除以 $2$ 就出来了！", {"model": "MiniMax-M3"}),
            ) as fast_followup_mock,
        ):
            r3 = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "user_question",
                        "hint_level": 2,
                        "brain": "fast",
                        "turn_id": 6,
                        "user_message": "改完变成 2x = 4 了，下一步直接除 2 对吧？",
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 9, "stroke_delta": 3, "idle_seconds": 1},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r3.status_code, 200)
            self.assertFalse(r3.json()["result"]["need_deep"])
            followup_prompt = fast_followup_mock.call_args[0][0]
            self.assertIn("移项时 +3 漏了变号", followup_prompt)
            self.assertIn("把 $+3$ 移到右边怎么还写着加号呀", followup_prompt)

        # 6. Stale Turn Guard: an older deep pass (turn_id=5 < latest_turn_id=6) is dropped without touching model or DB
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(library_whiteboard, "_invoke_companion_model") as stale_mock,
        ):
            r_stale = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "hint_step",
                        "hint_level": 1,
                        "brain": "deep",
                        "turn_id": 5,
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 6, "stroke_delta": 0, "idle_seconds": 2},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_stale.status_code, 200)
            self.assertTrue(r_stale.json()["skipped"])
            self.assertEqual(r_stale.json()["reason"], "stale_turn")
            stale_mock.assert_not_called()

        # 7. MiniMax M3.1 auto fast brain pairs with zero-thinking MiniMax-M3 & truncation hands off cleanly
        self.assertTrue(library_ai_settings._is_minimax_m31("MiniMax-M3.1-Flash-Preview"))
        self.assertTrue(library_ai_settings._is_minimax_m31("MiniMax-M3.1-Flash"))
        self.assertFalse(library_ai_settings._is_minimax_m31("MiniMax-M3"))

        fast_cfg, mode_label = library_whiteboard._resolve_fast_brain_config(
            {
                "provider": "minimax",
                "model": "MiniMax-M3.1-Flash-Preview",
                "resolved_model": "MiniMax-M3.1-Flash",
                "base_url": "https://api.minimax.cn/v1",
                "supports_images": True,
            }
        )
        self.assertIsNotNone(fast_cfg)
        assert fast_cfg is not None
        self.assertEqual(fast_cfg["model"], "MiniMax-M3")
        self.assertFalse(fast_cfg["thinking"])
        self.assertIn("MiniMax-M3", mode_label)

        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=ready_status),
            mock.patch.object(
                library_whiteboard,
                "_invoke_companion_model",
                side_effect=library_ai_settings.TruncationError("答案超过本次长度限制"),
            ),
        ):
            r_trunc = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "hint_step",
                        "hint_level": 1,
                        "brain": "fast",
                        "turn_id": 7,
                        "snapshot_data_url": img,
                        "telemetry": {"stroke_count": 3},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
        self.assertEqual(r_trunc.status_code, 200, r_trunc.content)
        trunc_res = r_trunc.json()["result"]
        self.assertTrue(trunc_res["need_deep"])
        self.assertTrue(trunc_res["thinking_caption"])
        self.assertTrue(trunc_res["suggestion"])

    def test_silent_background_prethink_caches_across_siblings_and_feeds_fast_brain(self) -> None:
        # Equip the published question with saved human solution, AI recommended answer, formal tag,
        # AI recommended candidate tag, and teacher note to verify Slow Brain read-only dossier access.
        self.pub.note = "高一易错移项题"
        self.pub.extras = {
            **(self.pub.extras or {}),
            "ai_answer": {"answer": "x = 2（AI初稿）", "analysis": "AI建议先移项再除系数2。"},
        }
        self.pub.save(update_fields=["note", "extras"])
        library_solutions.save(
            self.pub,
            {
                "answer": "x = 2（教师核定）",
                "analysis": "两边同减 3 得 2x = 4，再除以 2。",
                "base_revision": None,
                "sync_library": True,
            },
        )
        self.pub.refresh_from_db()
        tag_k = LibraryTag.objects.create(name="一元一次方程", kind=LibraryTag.Kind.KNOWLEDGE)
        LibraryTagAssignment.objects.create(publication=self.pub, tag=tag_k, scope={"whole": True})
        LibraryTagSuggestion.objects.create(
            publication=self.pub,
            status=LibraryTagSuggestion.Status.PENDING,
            suggestions=[
                {"name": "移项变号法", "kind": "method", "rationale": "将常数项移到等号右侧"},
                {"name": "被拒标签", "kind": "knowledge", "decision": "rejected"},
            ],
        )

        board = WhiteboardBoard.objects.create(publication=self.pub, title="静默预思考测试")
        sibling = WhiteboardBoard.objects.create(publication=self.pub, title="重做页 2")
        standalone = WhiteboardBoard.objects.create(publication=None, title="空白草稿")
        dual_status = {
            "ok": True,
            "api_ready": True,
            "vision_ready": True,
            "supports_images": True,
            "provider": "minimax",
            "provider_label": "MiniMax",
            "model": "MiniMax-M3.1-Flash",
            "dual_mode": "dual",
            "fast_mode": "auto",
            "persona": "lively",
            "persona_label": "活泼同桌",
            "fast_brain": {"ready": True, "provider": "minimax", "model": "MiniMax-M3", "supports_images": True},
            "deep_brain": {
                "ready": True,
                "provider": "minimax",
                "model": "MiniMax-M3.1-Flash",
                "supports_images": True,
            },
            "reason": "",
        }
        prethink_json = json.dumps(
            {
                "problem_structure": "一元一次方程 2x + 3 = 7，目标是分离未知数 x。",
                "verified_solution": "移项得 2x = 4，除以 2 得唯一解 x = 2（严格保密）。",
                "common_traps": "移项时容易忘记 +3 变号成 -3。",
                "hint_lv1": "先想想怎么把常数项集中到等号右边，只留含 x 的项在左边。",
                "hint_lv2": "两边同时减去 3，化简成 2x = ? 的形式。",
                "hint_lv3": "重点核对 +3 移项后的符号有没有变成减号。",
            },
            ensure_ascii=False,
        )

        # 1. Standalone board skips prethink cleanly
        r_none = self.client.post(
            f"/api/whiteboards/{standalone.pk}/companion/prethink",
            data="{}",
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(r_none.status_code, 200)
        self.assertTrue(r_none.json()["skipped"])
        self.assertEqual(r_none.json()["reason"], "no_question")

        # 2. First open triggers silent Slow-Brain prethink & stores in DB without adding tips/transcript
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=dual_status),
            mock.patch.object(
                library_whiteboard,
                "_invoke_companion_model",
                return_value=(prethink_json, {"model": "MiniMax-M3.1-Flash"}),
            ) as pre_mock,
        ):
            r_pre = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/prethink",
                data="{}",
                content_type="application/json",
                **self.hdr,
            )
        self.assertEqual(r_pre.status_code, 200, r_pre.content)
        body = r_pre.json()
        self.assertTrue(body["ready"])
        self.assertFalse(body["cached"])
        self.assertTrue(body["silent"])
        self.assertNotIn("verified_solution", body)
        pre_mock.assert_called_once()
        self.assertEqual(pre_mock.call_args.kwargs.get("brain"), "deep")
        pre_prompt = pre_mock.call_args[0][0]
        # Verify Slow Brain received saved human answer, AI recommended answer, formal tag, AI suggested tag, and note
        self.assertIn("x = 2（教师核定）", pre_prompt)
        self.assertIn("x = 2（AI初稿）", pre_prompt)
        self.assertIn("一元一次方程（知识点）", pre_prompt)
        self.assertIn("移项变号法（解题方法）", pre_prompt)
        self.assertNotIn("被拒标签", pre_prompt)
        self.assertIn("高一易错移项题", pre_prompt)

        # DB holds full dossier, zero tips/transcript spoken
        board.refresh_from_db()
        bb = board.companion_state["blackboard"]
        self.assertIn("唯一解 x = 2", bb["prethink"]["verified_solution"])
        self.assertEqual(bb["transcript"], [])
        self.assertEqual(board.companion_state.get("tips", []), [])

        # 3. GET /api/whiteboards/<id> exposes ready flag ONLY (never leaks secret verified_solution to browser!)
        detail = self.client.get(f"/api/whiteboards/{board.pk}")
        self.assertEqual(detail.status_code, 200)
        pub_pre = detail.json()["board"]["companion_state"]["blackboard"]["prethink"]
        self.assertEqual(pub_pre["ready"], True)
        self.assertNotIn("verified_solution", pub_pre)

        # 4. Sibling board for the same question reuses cached prethink with ZERO LLM calls
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=dual_status),
            mock.patch.object(library_whiteboard, "_invoke_companion_model") as sib_mock,
        ):
            r_sib = self.client.post(
                f"/api/whiteboards/{sibling.pk}/companion/prethink",
                data="{}",
                content_type="application/json",
                **self.hdr,
            )
        self.assertEqual(r_sib.status_code, 200)
        self.assertTrue(r_sib.json()["ready"])
        self.assertTrue(r_sib.json()["cached"])
        sib_mock.assert_not_called()

        # 5. Fast Brain on hint_step Lv.1 reads prethink dossier and replies in 1 pass without waking Slow Brain
        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=dual_status),
            mock.patch.object(
                library_whiteboard,
                "_invoke_companion_model",
                return_value=("嘿，先把常数项挪到等号右边，只留含 $x$ 的项在左边试试看～", {"model": "MiniMax-M3"}),
            ) as fast_mock,
        ):
            r_fast = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "hint_step",
                        "hint_level": 1,
                        "brain": "fast",
                        "turn_id": 1,
                        "snapshot_data_url": _sample_png_data_url(),
                        "telemetry": {"stroke_count": 2, "idle_seconds": 8},
                    }
                ),
                content_type="application/json",
                **self.hdr,
            )
        self.assertEqual(r_fast.status_code, 200, r_fast.content)
        fast_body = r_fast.json()
        self.assertTrue(fast_body["used_prethink"])
        self.assertFalse(fast_body["result"]["need_deep"])
        sent_prompt = fast_mock.call_args[0][0]
        self.assertIn("慢脑后台预思考底稿", sent_prompt)
        self.assertIn("不要附 `@think`", sent_prompt)

    def test_clean_headline_slip_directive_and_sse_streaming(self) -> None:
        """Headline never cuts mid-clause/mid-LaTeX, @slip flags minor_slip, and SSE streams live deltas."""
        # 1. Clean headline: never slices "别着急，我们接着写：先把..." to dangling "先把" or splits $...$
        h1 = library_whiteboard._make_clean_headline(
            "别着急，我们接着写：先把第二、三式分别整理成 $y\\ge \\frac{x-2}{2}$ 和 $y\\le \\frac32-\\frac{x}{3}$。"
        )
        self.assertEqual(h1, "别着急，我们接着写")
        self.assertNotIn("先把", h1)

        h2 = library_whiteboard._make_clean_headline("你写的 $1+1=3$ 算式本身不对哦，再瞄一眼吧")
        self.assertIn("$1+1=3$", h2)
        self.assertEqual(h2.count("$") % 2, 0)

        # 2. @slip directive sets minor_slip + nudge and never leaks @slip to user text
        parsed_slip = library_whiteboard._parse_fast_directive_reply(
            "诶等等，画布上写的 $1+1=3$ 算错啦，先检查一下再继续～\n@slip", hint_level=1, trigger="auto_pause"
        )
        self.assertEqual(parsed_slip["status"], "minor_slip")
        self.assertEqual(parsed_slip["urgency"], "nudge")
        self.assertTrue(parsed_slip["should_speak"])
        self.assertNotIn("@slip", parsed_slip["suggestion"])
        self.assertIn("$1+1=3$", parsed_slip["suggestion"])

        # 3. _FastDirectiveStreamFilter streams spoken chunks and suppresses @silent/@slip/@think
        f_slip = library_whiteboard._FastDirectiveStreamFilter()
        out_parts = [f_slip.feed(c) for c in ("你写的 ", "$1+1=3$", " 不太对哦", "\n", "@slip")]
        out_parts.append(f_slip.flush())
        self.assertEqual("".join(out_parts), "你写的 $1+1=3$ 不太对哦")

        f_silent = library_whiteboard._FastDirectiveStreamFilter()
        self.assertEqual(f_silent.feed("@silent") + f_silent.flush(), "")

        # 4. _JsonSuggestionStreamExtractor incrementally unescapes Deep Brain suggestion field
        ext = library_whiteboard._JsonSuggestionStreamExtractor()
        chunks = [
            '{"action":"soft_whisper","should_speak":true,"sug',
            'gestion":"把 $+3$ 移项得 ',
            '$2x = 4$\\n接着除以 $2$。",',
            '"digest":{"canvas_summary":"ok"}}',
        ]
        extracted = "".join(ext.feed(c) for c in chunks)
        self.assertEqual(extracted, "把 $+3$ 移项得 $2x = 4$\n接着除以 $2$。")

        # 5. End-to-end SSE streaming endpoint emits start -> delta -> done & persists tip
        board = WhiteboardBoard.objects.create(publication=self.pub, title="流式测试草稿")
        dual_status = {
            "ok": True,
            "api_ready": True,
            "vision_ready": True,
            "supports_images": True,
            "provider": "minimax",
            "provider_label": "MiniMax",
            "model": "MiniMax-M3.1-Flash",
            "reason": "",
            "dual_mode": "dual",
            "fast_mode": "auto",
            "fast_brain": {
                "ready": True,
                "provider": "minimax",
                "provider_label": "MiniMax",
                "model": "MiniMax-M3",
                "supports_images": True,
                "mode_label": "同源极速",
            },
            "deep_brain": {
                "ready": True,
                "provider": "minimax",
                "provider_label": "MiniMax",
                "model": "MiniMax-M3.1-Flash",
                "supports_images": True,
            },
        }

        def _fake_stream(_prompt, _images, *, brain="fast"):
            self.assertEqual(brain, "fast")
            yield ("content", "诶，画布上 ")
            yield ("content", "$1+1=3$ ")
            yield ("content", "算错啦，再算一遍吧～\n")
            yield ("content", "@slip")
            yield (
                "done",
                {"text": "诶，画布上 $1+1=3$ 算错啦，再算一遍吧～\n@slip", "model": "MiniMax-M3", "thinking": False},
            )

        with (
            mock.patch.object(library_whiteboard, "companion_status_payload", return_value=dual_status),
            mock.patch.object(library_whiteboard, "_invoke_companion_model_stream", side_effect=_fake_stream),
        ):
            resp = self.client.post(
                f"/api/whiteboards/{board.pk}/companion/check",
                data=json.dumps(
                    {
                        "trigger": "user_question",
                        "hint_level": 2,
                        "brain": "fast",
                        "stream": True,
                        "turn_id": 1,
                        "user_message": "你看我写得对不对",
                        "snapshot_data_url": _sample_png_data_url(),
                        "telemetry": {"stroke_count": 6, "stroke_delta": 6, "idle_seconds": 4},
                    }
                ),
                content_type="application/json",
                HTTP_ACCEPT_ENCODING="gzip",
                **self.hdr,
            )
            self.assertEqual(resp.status_code, 200)
            self.assertTrue(resp["Content-Type"].startswith("text/event-stream"))
            self.assertNotIn("Content-Encoding", resp)
            sse_text = b"".join(resp.streaming_content).decode("utf-8")
        events: list[tuple[str, dict]] = []
        for block in sse_text.strip().split("\n\n"):
            ev_name = ""
            ev_data = ""
            for line in block.splitlines():
                if line.startswith("event:"):
                    ev_name = line[6:].strip()
                elif line.startswith("data:"):
                    ev_data = line[5:].strip()
            if ev_name and ev_data:
                events.append((ev_name, json.loads(ev_data)))

        deltas = [d["text"] for name, d in events if name == "delta"]
        self.assertGreaterEqual(len(deltas), 2)
        self.assertEqual("".join(deltas), "诶，画布上 $1+1=3$ 算错啦，再算一遍吧～")
        done_events = [d for name, d in events if name == "done"]
        self.assertEqual(len(done_events), 1)
        self.assertEqual(done_events[0]["result"]["status"], "minor_slip")
        self.assertEqual(done_events[0]["result"]["urgency"], "nudge")
        self.assertNotIn("@slip", done_events[0]["result"]["suggestion"])
        board.refresh_from_db()
        self.assertEqual(len(board.companion_state["tips"]), 1)
        self.assertEqual(board.companion_state["tips"][0]["status"], "minor_slip")
