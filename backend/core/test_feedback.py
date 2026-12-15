"""Tests for local feedback inbox storage, reminder threshold, annotation, zip export, and author send."""

from __future__ import annotations

import base64
import io
import json
import tempfile
import zipfile
from pathlib import Path
from unittest import mock

from django.test import TestCase, override_settings
from PIL import Image

from . import feedback, library_transfer


def _png_data_url(width: int = 32, height: int = 24, color: str = "navy") -> str:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class FeedbackInboxTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_root = Path(self._tmp.name) / "data"
        self.data_root.mkdir(parents=True, exist_ok=True)

    def _headers(self) -> dict[str, str]:
        return {"HTTP_X_QB_REQUEST": "1"}

    def test_feedback_dir_excluded_from_backups(self) -> None:
        self.assertIn("feedback", library_transfer.SKIP_DIRECTORIES)

    def test_shortcut_and_threshold_validation(self) -> None:
        self.assertEqual(feedback.normalize_shortcut("alt+shift+f"), "Alt+Shift+F")
        self.assertEqual(feedback.normalize_shortcut("f9"), "F9")
        self.assertEqual(feedback.normalize_shortcut("ctrl+alt+k"), "Ctrl+Alt+K")
        for bad in ("F", "Shift+A", "Ctrl+C", "Ctrl+S", "Win+Shift+S", "F5", "F11"):
            with self.assertRaises(feedback.FeedbackError, msg=f"should reject {bad}"):
                feedback.normalize_shortcut(bad)
        self.assertEqual(feedback.normalize_threshold(3), 3)
        self.assertEqual(feedback.normalize_threshold(0), 0)
        with self.assertRaises(feedback.FeedbackError):
            feedback.normalize_threshold(1)

    def test_capture_accumulation_triggers_reminder_once_at_threshold(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            # Default threshold is 3
            r1 = self.client.post(
                "/api/feedback/items",
                data=json.dumps(
                    {"image_data_url": _png_data_url(color="red"), "page_path": "/eagle", "scene": "题库工作台"}
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(r1.status_code, 201)
            self.assertFalse(r1.json()["should_remind"])
            self.assertEqual(r1.json()["count"], 1)

            r2 = self.client.post(
                "/api/feedback/items",
                data=json.dumps(
                    {"image_data_url": _png_data_url(color="green"), "page_path": "/", "scene": "录入与核对"}
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(r2.status_code, 201)
            self.assertFalse(r2.json()["should_remind"])
            self.assertEqual(r2.json()["count"], 2)

            # 3rd capture triggers reminder
            r3 = self.client.post(
                "/api/feedback/items",
                data=json.dumps(
                    {"image_data_url": _png_data_url(color="blue"), "page_path": "/eagle", "scene": "题库工作台"}
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(r3.status_code, 201)
            self.assertTrue(r3.json()["should_remind"])
            self.assertEqual(r3.json()["count"], 3)

            # 4th capture should NOT nag again within the same cycle
            r4 = self.client.post(
                "/api/feedback/items",
                data=json.dumps({"image_data_url": _png_data_url(color="purple"), "page_path": "/eagle"}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(r4.status_code, 201)
            self.assertFalse(r4.json()["should_remind"])
            self.assertEqual(r4.json()["count"], 4)

    def test_annotate_preserves_original_and_can_reset(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            created = feedback.add_item(data_url=_png_data_url(40, 30, "white"), scene="题库工作台")
            item_id = created["added_item"]["id"]
            orig_bytes = feedback.resolve_item_image_path(item_id).read_bytes()

            updated = feedback.update_item(
                item_id, {"caption": "这里公式被截断了", "image_data_url": _png_data_url(40, 30, "crimson")}
            )
            self.assertTrue(updated["item"]["annotated"])
            self.assertTrue(updated["item"]["has_original"])
            self.assertEqual(updated["item"]["caption"], "这里公式被截断了")
            self.assertNotEqual(feedback.resolve_item_image_path(item_id).read_bytes(), orig_bytes)
            self.assertEqual(feedback.resolve_item_image_path(item_id, original=True).read_bytes(), orig_bytes)

            # Reset restores exact original image bytes
            reset = feedback.update_item(item_id, {"reset_image": True})
            self.assertFalse(reset["item"]["annotated"])
            self.assertEqual(feedback.resolve_item_image_path(item_id).read_bytes(), orig_bytes)

    def test_export_bundle_contains_markdown_and_selected_images(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            a = feedback.add_item(data_url=_png_data_url(30, 20, "teal"), scene="题库工作台", page_path="/eagle")
            b = feedback.add_item(data_url=_png_data_url(30, 20, "gold"), scene="白板", page_path="/whiteboard")
            feedback.update_item(a["added_item"]["id"], {"caption": "筛选条挤在一起"})
            feedback.update_item(b["added_item"]["id"], {"selected": False})

            resp = self.client.post(
                "/api/feedback/export",
                data=json.dumps({"category": "bug", "message": "导出给同事看一下这个问题", "contact": "张老师"}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp["Content-Type"], "application/zip")
            with zipfile.ZipFile(io.BytesIO(resp.content), "r") as zf:
                names = zf.namelist()
                self.assertIn("反馈说明.md", names)
                img_names = [n for n in names if n.startswith("images/")]
                self.assertEqual(len(img_names), 1)
                md = zf.read("反馈说明.md").decode("utf-8")
                self.assertIn("导出给同事看一下这个问题", md)
                self.assertIn("筛选条挤在一起", md)
                self.assertIn("张老师", md)

    def test_send_to_author_clears_sent_items_and_records_history(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            first = feedback.add_item(
                data_url=_png_data_url(64, 48, "emerald" if False else "green"), scene="题库工作台"
            )
            second = feedback.add_item(data_url=_png_data_url(64, 48, "orange"), scene="白板")
            id1 = first["added_item"]["id"]
            id2 = second["added_item"]["id"]
            feedback.update_item(id2, {"selected": False})

            captured: dict = {}

            def fake_post(url: str, payload: dict, *, timeout: float = 25.0):
                captured["url"] = url
                captured["payload"] = payload
                return 201, {"ok": True, "id": "FB-20261213-ABC123", "notified": True}

            with mock.patch.object(feedback, "_post_remote_json", side_effect=fake_post):
                resp = self.client.post(
                    "/api/feedback/send",
                    data=json.dumps(
                        {
                            "category": "suggestion",
                            "message": "希望题库筛选栏支持快捷键清除条件",
                            "contact": "wx:teacher_wang",
                        }
                    ),
                    content_type="application/json",
                    **self._headers(),
                )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["remote_id"], "FB-20261213-ABC123")
            self.assertEqual(body["sent_image_count"], 1)
            self.assertEqual(body["count"], 1)
            self.assertEqual(body["items"][0]["id"], id2)
            self.assertEqual(body["draft"]["message"], "")
            self.assertEqual(body["history"][0]["remote_id"], "FB-20261213-ABC123")
            self.assertEqual(captured["url"], feedback.DEFAULT_FEEDBACK_ENDPOINT)
            self.assertEqual(len(captured["payload"]["images"]), 1)
            self.assertTrue(captured["payload"]["images"][0]["data_url"].startswith("data:image/"))

    def test_send_failure_keeps_inbox_intact(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            feedback.add_item(data_url=_png_data_url(), scene="题库工作台")
            with mock.patch.object(feedback, "_post_remote_json", return_value=(429, {"error": "频率限制"})):
                resp = self.client.post(
                    "/api/feedback/send",
                    data=json.dumps({"message": "测试限流保护"}),
                    content_type="application/json",
                    **self._headers(),
                )
            self.assertEqual(resp.status_code, 429)
            state = feedback.get_state()
            self.assertEqual(state["count"], 1)

    def test_guard_rejects_requests_without_custom_header(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            resp = self.client.post(
                "/api/feedback/settings", data=json.dumps({"button_visible": False}), content_type="application/json"
            )
            self.assertEqual(resp.status_code, 403)

    def test_button_visible_defaults_to_false_and_preserves_explicit_true(self) -> None:
        with override_settings(DATA_ROOT=self.data_root):
            fresh = feedback.get_state()
            self.assertIs(fresh["prefs"]["button_visible"], False)
            # Old state missing button_visible falls back to False
            sanitized_missing = feedback._sanitize_state({"prefs": {"shortcut_enabled": True}})
            self.assertIs(sanitized_missing["prefs"]["button_visible"], False)
            # Explicit True saved by a user who opted in is preserved
            sanitized_opt_in = feedback._sanitize_state({"prefs": {"button_visible": True}})
            self.assertIs(sanitized_opt_in["prefs"]["button_visible"], True)
