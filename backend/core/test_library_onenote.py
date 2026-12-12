"""OneNote 知识库联动单元测试。"""

from __future__ import annotations

import hashlib
import io
import json
import os
import re
import tempfile
import threading
import time
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path
from unittest.mock import patch

from django.test import TestCase
from PIL import Image

from . import library, library_folders, library_onenote, tiyouju_protocol
from .models import PublishedQuestion


def _sample_png_bytes(width: int = 800, height: int = 200) -> bytes:
    """生成用于单元测试的小尺寸 PNG 字节流，避免启动无头浏览器。"""
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color=(255, 255, 255)).save(buf, format="PNG")
    return buf.getvalue()


class OneNoteLinkTests(TestCase):
    """测试 OneNote 创建、打开、手动绑定与解绑逻辑。"""

    def setUp(self):
        # 测试不得改写本机 Windows 注册表的 tiyouju:// 协议关联
        reg_patcher = patch("core.tiyouju_protocol.ensure_registered", return_value=True)
        reg_patcher.start()
        self.addCleanup(reg_patcher.stop)

        library_onenote.clear_section_cache()
        self.item = PublishedQuestion.objects.create(
            source_filename="2026年高三模拟考.pdf",
            number=15,
            question_type="free_response",
            version=1,
            content={
                "stem": "已知函数 $f(x) = x^2 - 2x + 1$，求其单调区间。",
                "options": {},
                "answer": "[1, +\\infty)",
                "analysis": "",
                "source_filename": "2026年高三模拟考.pdf",
            },
            content_hash="a" * 64,
            extras={},
        )

    @patch("core.library_onenote._backfill_page_image")
    @patch("core.library_onenote.shell_open_onenote", return_value=True)
    @patch("core.library_onenote._render_in_background")
    @patch("core.library_onenote.cached_question_image", return_value=None)
    @patch("core.library_onenote.call_bridge")
    def test_create_or_sync_page_success(self, mock_call, _mock_cache, mock_render, mock_shell, mock_backfill):
        """渲染赶不上预算：先文字页打开，图丢后台补。"""
        never_done = threading.Event()
        mock_render.return_value = ({"png": None}, never_done)
        captured_params = {}
        with patch.object(library_onenote, "IMAGE_WAIT_BUDGET_SECONDS", 0.01):
            self._run_create_flow(mock_call, captured_params)

        mock_shell.assert_called_once()
        self.assertNotIn("<one:Image", captured_params.get("pageXml", ""))
        self.assertNotIn("pageId", captured_params)
        time.sleep(0.05)
        mock_backfill.assert_called()

    @patch("core.library_onenote._backfill_page_image")
    @patch("core.library_onenote.shell_open_onenote", return_value=True)
    @patch("core.library_onenote._render_in_background")
    @patch("core.library_onenote.cached_question_image", return_value=None)
    @patch("core.library_onenote.call_bridge")
    def test_create_or_sync_page_waits_for_parallel_render_and_skips_backfill(
        self, mock_call, _mock_cache, mock_render, _mock_shell, mock_backfill
    ):
        """渲染在预算内完成：一次带图建页，不再先出文字后补图。"""
        done = threading.Event()
        done.set()
        mock_render.return_value = ({"png": _sample_png_bytes(400, 120)}, done)
        captured_params = {}
        self._run_create_flow(mock_call, captured_params)

        self.assertIn("<one:Image", captured_params.get("pageXml", ""))
        time.sleep(0.05)
        mock_backfill.assert_not_called()

    @patch("core.library_onenote._ensure_protocol_background")
    @patch("core.library_onenote._refine_open", return_value=True)
    @patch("core.library_onenote.render_question_image")
    @patch("core.library_onenote.call_bridge")
    def test_selected_practice_opens_first_and_reorders_same_group(self, bridge, render, navigate, _protocol):
        render.return_value = _sample_png_bytes()
        existing_note = {"page_id": "original", "url": "onenote:original"}
        second = PublishedQuestion.objects.create(
            source_filename="虚构教辅.pdf",
            number=7,
            question_type="free_response",
            version=1,
            content={"stem": "虚构题 7"},
            extras={"onenote": existing_note},
            content_hash="b" * 64,
        )
        first_ids = [str(self.item.pk), str(second.pk)]
        folder = library_folders.mutate({"action": "create", "name": "虚构练习", "question_ids": [first_ids[0]]})[
            "user_folders"
        ][0]
        library_folders.mutate(
            {"action": "create", "name": "虚构子文件夹", "parent_id": folder["id"], "question_ids": first_ids}
        )
        captured = []

        def fake_bridge(op, **params):
            if op == "list":
                return {"notebooks": [{"kind": "notebook", "id": "practice-notebook", "name": "题有据"}]}
            self.assertEqual(op, "practice_pages")
            captured.append(params)
            ids = [row["id"] for row in params["items"]]
            return {
                "section": "虚构练习分区（已改名）"
                if params["sectionId"] or params["recoverPracticeId"]
                else params["name"],
                "sectionId": "practice-section-id",
                "firstPageId": f"page-{ids[0]}",
                "pages": [
                    {"questionId": qid, "page": {"id": f"page-{qid}", "link": f"onenote:page-{qid}"}} for qid in ids
                ],
            }

        bridge.side_effect = fake_bridge
        url = "/api/library/onenote/practice"
        reversed_ids = list(reversed(first_ids))
        selections = [
            ({"ids": first_ids}, first_ids),
            ({"folder_id": folder["id"], "preferred_ids": [reversed_ids[0], "not-in-folder"]}, reversed_ids),
        ]
        for selection, ids in selections:
            response = self.client.post(url, selection, content_type="application/json", HTTP_X_QB_REQUEST="1")
            self.assertEqual(response.status_code, 200, response.content)
            self.assertEqual([row["id"] for row in captured[-1]["items"]], ids)
            navigate.assert_called_with(f"page-{ids[0]}", f"onenote:page-{ids[0]}")
        self.assertEqual(captured[0]["name"], captured[1]["name"])
        self.assertEqual(captured[0]["sectionId"], "")
        self.assertEqual(captured[1]["sectionId"], "practice-section-id")
        self.assertEqual(
            [row["practicePageId"] for row in captured[1]["items"]], [f"page-{qid}" for qid in reversed_ids]
        )
        # 2026-12-01 用户要求：题面不再写「下一题/上一题」快捷键，只留调整题序的入口。
        first_page_xml = captured[0]["items"][0]["pageXml"]
        self.assertIn("调整本组题序", first_page_xml)
        self.assertNotIn("Ctrl + Page Down", first_page_xml)
        self.assertNotIn("上一题", first_page_xml)
        self.assertIn("onenote:original", captured[0]["items"][1]["pageXml"])
        match = re.search(r"tiyouju://practice/(\d{8}-[0-9a-f]{12})", first_page_xml)
        self.assertIsNotNone(match, "页面应带上日期 + 题组指纹的练习编号")
        token = match.group(1)
        self.assertTrue(token.startswith(f"{library_onenote.datetime.now().astimezone():%Y%m%d}-"))
        self.assertRegex(captured[0]["name"], r"^\d{2}-\d{2} · 2 题$")
        self.assertEqual(
            tiyouju_protocol.parse_protocol_action(f"tiyouju://practice/{token}"),
            {"action": "practice", "practice_id": token},
        )
        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(tiyouju_protocol, "_runtime_dirs", return_value=[Path(temp)]),
        ):
            tiyouju_protocol.dispatch_protocol_action(f"tiyouju://practice/{token}")
            payload = tiyouju_protocol.consume_deep_link()
            self.assertEqual(payload["practice_id"], token)
            self.assertEqual(payload["action"], "practice")
        detail = self.client.get(f"{url}/{token}")
        self.assertEqual([row["id"] for row in detail.json()["items"]], reversed_ids)
        legacy_state = library_onenote._read_practice(token)
        legacy_state.pop("section_id")
        legacy_state.pop("pages")
        library_onenote._save_practice(token, legacy_state)
        legacy_response = self.client.post(
            url, {"ids": reversed_ids, "practice_id": token}, content_type="application/json", HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(legacy_response.status_code, 200, legacy_response.content)
        self.assertEqual(captured[-1]["sectionId"], "")
        self.assertEqual(captured[-1]["recoverPracticeId"], token)
        self.assertEqual(library_onenote._read_practice(token)["section_id"], "practice-section-id")
        self.item.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual(self.item.extras["onenote"]["page_id"], f"page-{self.item.pk}")
        self.assertEqual(self.item.extras["onenote"]["kind"], "practice")
        self.assertEqual(self.item.extras["onenote"]["practices"][0]["page_id"], f"page-{self.item.pk}")
        # 单题笔记仍是默认入口；练习页只进历史，不抢笔记。
        self.assertEqual(second.extras["onenote"]["page_id"], "original")
        self.assertEqual(second.extras["onenote"]["kind"], "note")
        self.assertEqual(second.extras["onenote"]["practices"][0]["page_id"], f"page-{second.pk}")

    def test_warm_practice_skips_listing_and_rerendering_known_pages(self):
        second = PublishedQuestion.objects.create(
            source_filename="虚构教辅.pdf",
            number=16,
            question_type="free_response",
            version=1,
            content={"stem": "虚构题 16"},
            content_hash="c" * 64,
            extras={},
        )
        ids = [str(self.item.pk), str(second.pk)]
        practice_key = library_onenote._practice_key(ids)
        library_onenote._save_practice(
            practice_key,
            {
                "notebook_id": "practice-notebook",
                "notebook": "题有据",
                "ids": ids,
                "section": "12-02 · 2 题",
                "section_id": "practice-section-id",
                "pages": {qid: f"page-{qid}" for qid in ids},
            },
        )
        calls: list[str] = []
        captured: list[dict] = []

        def fake_bridge(op, **params):
            calls.append(op)
            captured.append(params)
            assert op == "practice_pages"
            return {
                "section": "12-02 · 2 题",
                "sectionId": "practice-section-id",
                "firstPageId": f"page-{ids[0]}",
                "pages": [{"questionId": qid, "page": {"id": f"page-{qid}", "link": f"onenote:{qid}"}} for qid in ids],
                "navigation": {"navigated": True, "focused": True, "has_window": True},
            }

        with (
            patch("core.library_onenote.call_bridge", side_effect=fake_bridge),
            patch("core.library_onenote.render_question_image") as render,
            patch("core.library_onenote.build_page_xml") as build,
            patch("core.library_onenote._refine_open") as refine,
            patch("core.library_onenote._ensure_protocol_background"),
        ):
            response = self.client.post(
                "/api/library/onenote/practice", {"ids": ids}, content_type="application/json", HTTP_X_QB_REQUEST="1"
            )

        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(calls, ["practice_pages"], "已保存的练习不应再列一次笔记本")
        render.assert_not_called()
        build.assert_not_called()
        refine.assert_not_called()
        params = captured[-1]
        self.assertTrue(params["navigateFirst"])
        self.assertEqual(params["notebookId"], "practice-notebook")
        self.assertEqual(params["sectionId"], "practice-section-id")
        self.assertTrue(all(item["pageXml"] == "" for item in params["items"]))
        self.assertTrue(all(item["needLink"] for item in params["items"]))

    @patch("core.library_onenote._ensure_desktop_window", return_value=False)
    @patch("core.library_onenote._refine_open", return_value=True)
    @patch("core.library_onenote.build_page_xml", return_value="<one:Page/>")
    @patch("core.library_onenote.render_question_image")
    @patch("core.library_onenote.call_bridge")
    def test_open_practice_bootstraps_notebook_when_none_exists(self, bridge, render, _build, _refine, _ensure):
        """连续做题也不能停在「请先打开笔记本」：先把本机笔记本建出来再写入。"""
        render.return_value = _sample_png_bytes()
        second = PublishedQuestion.objects.create(
            source_filename="虚构教辅.pdf",
            number=8,
            question_type="free_response",
            version=1,
            content={"stem": "虚构题 8"},
            content_hash="c" * 64,
            extras={},
        )
        ids = [str(self.item.pk), str(second.pk)]
        captured = {}

        def fake_bridge(op, **params):
            if op == "list":
                return {"notebooks": []}
            if op == "ensure_ready":
                return {
                    "ready": True,
                    "notebook": {"id": "new-nb", "name": "题有据笔记"},
                    "section": {"id": "new-sec", "name": "题有据"},
                    "fallback": "",
                }
            if op == "practice_pages":
                captured.update(params)
                return {
                    "section": "12-02 · 2 题",
                    "sectionId": "new-practice-sec",
                    "firstPageId": f"page-{ids[0]}",
                    "pages": [
                        {"questionId": qid, "page": {"id": f"page-{qid}", "link": f"onenote:page-{qid}"}} for qid in ids
                    ],
                    "navigation": {"navigated": True, "focused": True, "has_window": True},
                }
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_bridge
        result = library_onenote.open_practice(ids)
        self.assertEqual(captured["notebookId"], "new-nb")
        self.assertEqual(result["section"], "12-02 · 2 题")

    @patch("core.library_onenote._refine_open", return_value=True)
    @patch("core.library_onenote.build_page_xml", return_value="<one:Page/>")
    @patch("core.library_onenote.render_question_image")
    @patch("core.library_onenote.call_bridge")
    def test_open_practice_prefers_the_bootstrapped_notebook(self, bridge, render, _build, _refine):
        """自动建出的笔记本叫「题有据笔记」，连续做题也应优先用它，而不是列表里第一本。"""
        render.return_value = _sample_png_bytes()
        second = PublishedQuestion.objects.create(
            source_filename="虚构教辅.pdf",
            number=9,
            question_type="free_response",
            version=1,
            content={"stem": "虚构题 9"},
            content_hash="e" * 64,
            extras={},
        )
        ids = [str(self.item.pk), str(second.pk)]
        captured = {}

        def fake_bridge(op, **params):
            if op == "list":
                return {
                    "notebooks": [
                        {"kind": "notebook", "id": "other-nb", "name": "Other"},
                        {"kind": "notebook", "id": "tiyouju-nb", "name": "题有据笔记"},
                    ]
                }
            if op == "practice_pages":
                captured.update(params)
                return {
                    "section": "12-02 · 2 题",
                    "sectionId": "sec",
                    "firstPageId": f"page-{ids[0]}",
                    "pages": [
                        {"questionId": qid, "page": {"id": f"page-{qid}", "link": f"onenote:page-{qid}"}} for qid in ids
                    ],
                    "navigation": {"navigated": True, "focused": True, "has_window": True},
                }
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_bridge
        library_onenote.open_practice(ids)
        self.assertEqual(captured["notebookId"], "tiyouju-nb")

    def test_practice_failure_reports_the_reason_in_chinese(self):
        # 桥接脚本的报错是英文；老师需要看到「哪道题、为什么没写进去」。
        self.assertEqual(
            library_onenote._practice_error_text("The source image for this question is unavailable."),
            "题面图没有渲染出来",
        )
        self.assertEqual(
            library_onenote._practice_error_text("CreateNewPage returned no page id"), "OneNote 没有返回新页面"
        )
        unknown = "COM error " + "x" * 200
        text = library_onenote._practice_error_text(unknown)
        self.assertEqual(len(text), 78)
        self.assertTrue(text.endswith("…"))

    @patch("core.library_onenote._ensure_protocol_background")
    @patch("core.library_onenote._refine_open", return_value=True)
    @patch("core.library_onenote.render_question_image")
    @patch("core.library_onenote.call_bridge")
    def test_second_practice_page_links_back_to_the_previous_day(self, bridge, render, _navigate, _protocol):
        render.return_value = _sample_png_bytes()
        second = PublishedQuestion.objects.create(
            source_filename="虚构教辅.pdf",
            number=7,
            question_type="free_response",
            version=1,
            content={"stem": "虚构题 7"},
            content_hash="b" * 64,
            extras={},
        )
        ids = [str(self.item.pk), str(second.pk)]
        old_entry = {
            "date": "2026-11-30",
            "section": "11-30 · 2 题",
            "page_id": "old",
            "url": "onenote:old",
            "attempts": [{"attempt": 1, "date": "2026-11-30", "label": "2026-11-30 练习"}],
        }
        self.item.extras = {
            "onenote": {
                "kind": "practice",
                "page_id": "old",
                "url": "onenote:old",
                "section": "11-30 · 2 题",
                "attempts": old_entry["attempts"],
                "practices": [old_entry],
            }
        }
        self.item.save(update_fields=["extras"])
        captured = {}

        def fake_bridge(op, **params):
            if op == "list":
                return {"notebooks": [{"kind": "notebook", "id": "practice-notebook", "name": "题有据"}]}
            captured.update(params)
            return {
                "section": "12-02 · 2 题",
                "sectionId": "practice-section-id",
                "firstPageId": f"page-{ids[0]}",
                "pages": [{"questionId": qid, "page": {"id": f"page-{qid}", "link": f"onenote:{qid}"}} for qid in ids],
            }

        bridge.side_effect = fake_bridge
        with patch("core.library_onenote._practice_key", return_value="20261202-abcdef123456"):
            response = self.client.post(
                "/api/library/onenote/practice", {"ids": ids}, content_type="application/json", HTTP_X_QB_REQUEST="1"
            )
        self.assertEqual(response.status_code, 200, response.content)
        page_xml = captured["items"][0]["pageXml"]
        self.assertIn("第 2 次", page_xml)
        self.assertIn("上次 11-30", page_xml)
        self.assertIn('href="onenote:old"', page_xml)
        self.item.refresh_from_db()
        self.assertEqual(
            [item["page_id"] for item in self.item.extras["onenote"]["practices"]], ["page-" + ids[0], "old"]
        )

    def test_practice_key_changes_with_the_day(self):
        ids = [str(self.item.pk), "00000000-0000-0000-0000-000000000002"]
        first = library_onenote._practice_key(ids, date(2026, 12, 1))
        second = library_onenote._practice_key(ids, date(2026, 12, 2))
        self.assertTrue(first.startswith("20261201-"))
        self.assertTrue(second.startswith("20261202-"))
        self.assertNotEqual(first, second)
        self.assertTrue(library_onenote._PRACTICE_ID_RE.fullmatch(first))

    def test_page_header_shows_attempt_and_previous_day_without_icons(self):
        xml = library_onenote.build_page_xml(
            self.item,
            "第 15 题",
            _sample_png_bytes(),
            practice_id="20261202-abcdef123456",
            practice_number=2,
            previous_practice={"date": "2026-11-30", "url": "onenote:previous"},
        )
        self.assertIn("第 2 次", xml)
        self.assertIn("上次 11-30", xml)
        self.assertIn('href="onenote:previous"', xml)
        self.assertIn("调整本组题序", xml)
        self.assertNotIn("Ctrl + Page Down", xml)
        first = library_onenote.build_page_xml(
            self.item, "第 15 题", _sample_png_bytes(), practice_id="20261202-abcdef123456", practice_number=1
        )
        self.assertNotIn("第 1 次", first)
        self.assertNotIn("上次", first)

    def test_practice_history_keeps_a_single_note_as_default(self):
        note = {"page_id": "original", "url": "onenote:original", "section": "做题解答", "kind": "note"}
        self.item.extras = {"onenote": note}
        self.item.save(update_fields=["extras"])
        record = library_onenote._record_practice(
            self.item, {"id": "page-new", "link": "onenote:new"}, "第 15 题", "题有据", "12-02 · 2 题", 2
        )
        self.assertEqual(record["page_id"], "original")
        self.assertEqual(record["kind"], "note")
        self.assertEqual(record["practices"][0]["page_id"], "page-new")
        self.assertEqual(record["practices"][0]["count"], 2)

    def test_new_practice_replaces_the_main_page_and_archives_the_old_one(self):
        old = {
            "page_id": "old",
            "url": "onenote:old",
            "section": "11-30 · 2 题",
            "kind": "practice",
            "attempts": [{"attempt": 1, "date": "2026-11-30", "label": "2026-11-30 练习"}],
        }
        self.item.extras = {"onenote": old}
        self.item.save(update_fields=["extras"])
        record = library_onenote._record_practice(
            self.item, {"id": "new", "link": "onenote:new"}, "第 15 题", "题有据", "12-02 · 2 题", 2
        )
        self.assertEqual(record["page_id"], "new")
        self.assertEqual([item["page_id"] for item in record["practices"]], ["new", "old"])
        self.assertEqual(record["practices"][1]["attempts"][0]["date"], "2026-11-30")

    def test_timeline_includes_each_practice_page(self):
        self.item.extras = {
            "onenote": {
                "page_id": "new",
                "url": "onenote:new",
                "section": "12-02 · 2 题",
                "kind": "practice",
                "attempts": [{"attempt": 1, "date": "2026-12-02", "label": "2026-12-02 练习"}],
                "practices": [
                    {
                        "date": "2026-12-02",
                        "section": "12-02 · 2 题",
                        "page_id": "new",
                        "url": "onenote:new",
                        "attempts": [{"date": "2026-12-02"}],
                    },
                    {
                        "date": "2026-11-30",
                        "section": "11-30 · 2 题",
                        "page_id": "old",
                        "url": "onenote:old",
                        "attempts": [{"date": "2026-11-30"}],
                    },
                ],
            }
        }
        self.item.save(update_fields=["extras"])
        data = library_onenote.build_onenote_timeline(str(self.item.pk))
        self.assertEqual(data["question_id"], str(self.item.pk))
        self.assertEqual(data["total_attempts"], 2)
        self.assertEqual({day["date"] for day in data["days"]}, {"2026-12-02", "2026-11-30"})
        self.assertCountEqual([item["label"] for day in data["days"] for item in day["items"]], ["第 2 次", "第 1 次"])
        self.assertCountEqual([item["page_id"] for day in data["days"] for item in day["items"]], ["new", "old"])

    def test_dated_practice_detail_accepts_new_ids(self):
        ids = [str(self.item.pk)]
        key = library_onenote._practice_key(ids, date(2026, 12, 2))
        library_onenote._save_practice(
            key,
            {"notebook_id": "nb", "notebook": "题有据", "ids": ids, "section": "12-02 · 1 题", "date": "2026-12-02"},
        )
        response = self.client.get(f"/api/library/onenote/practice/{key}")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["practice_id"], key)
        self.assertEqual(response.json()["section"], "12-02 · 1 题")
        bad = self.client.get("/api/library/onenote/practice/20261202-abcdef12345g")
        self.assertEqual(bad.status_code, 400)

    def _run_create_flow(self, mock_call, captured_params):
        def fake_call(op, **params):
            if op == "list":
                return {"notebooks": [{"id": "{nb-1}", "name": "math", "sections": 1, "pages": 10}]}
            if op == "hierarchy":
                return {"xml": '<one:Section name="做题解答" ID="{sec-1}"/>'}
            if op == "create_xml":
                captured_params.update(params)
                return {"id": "{page-999}", "link": "onenote:https://d.docs.live.net/fake/math/page-999"}
            if op == "navigate":
                return {"id": params.get("id"), "navigated": True, "focused": True}
            return {}

        mock_call.side_effect = fake_call

        record = library_onenote.create_or_sync_page(self.item)
        self.assertEqual(record["page_id"], "{page-999}")
        self.assertRegex(record["title"], r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")
        self.assertIn("onenote:", record["url"])
        self.assertIn(f"tiyouju://question/{self.item.pk}", captured_params.get("pageXml", ""))

        # 检查数据库是否正确持久化
        refreshed = PublishedQuestion.objects.get(pk=self.item.pk)
        self.assertIn("onenote", refreshed.extras)
        self.assertEqual(refreshed.extras["onenote"]["page_id"], "{page-999}")

        # 检查序列化 JSON 是否包含 onenote 字段
        json_data = library.publication_json(refreshed)
        self.assertIsNotNone(json_data["onenote"])
        self.assertEqual(json_data["onenote"]["page_id"], "{page-999}")

    @patch("core.library_onenote._prewarm_in_background")
    def test_prewarm_view_starts_background_render_only_for_unlinked_uncached_question(self, mock_prewarm):
        url = f"/api/library/{self.item.pk}/onenote/prewarm"
        with patch("core.library_onenote.cached_question_image", return_value=None):
            res = self.client.post(url, HTTP_X_QB_REQUEST="1")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["warming"])
        time.sleep(0.05)
        mock_prewarm.assert_called_once_with(str(self.item.pk))

        with patch("core.library_onenote.cached_question_image", return_value=b"png"):
            cached = self.client.post(url, HTTP_X_QB_REQUEST="1")
        self.assertFalse(cached.json()["warming"])
        self.assertEqual(cached.json()["reason"], "cached")

        self.item.extras = {"onenote": {"page_id": "{p}", "url": "onenote:x"}}
        self.item.save(update_fields=["extras"])
        linked = self.client.post(url, HTTP_X_QB_REQUEST="1")
        self.assertFalse(linked.json()["warming"])
        self.assertEqual(linked.json()["reason"], "linked")

    @patch("core.library_onenote.open_page")
    @patch("core.library_onenote.shell_open_onenote", return_value=True)
    @patch("core.library_onenote.call_bridge")
    def test_existing_link_opens_without_recreate(self, mock_call, mock_shell, mock_open):
        """已有 OneNote 关联时再点创建接口：只打开，绝不 create_xml 覆盖原页。"""
        self.item.extras = {
            "onenote": {
                "page_id": "{page-old}",
                "url": "onenote:https://d.docs.live.net/fake/old",
                "title": "2026-11-15 12:00:00",
            }
        }
        self.item.save(update_fields=["extras"])

        record = library_onenote.create_or_sync_page(self.item)
        self.assertEqual(record["page_id"], "{page-old}")
        mock_shell.assert_called_once_with("onenote:https://d.docs.live.net/fake/old")
        mock_open.assert_called_once()
        mock_call.assert_not_called()

    def test_latex_to_plain_and_build_page_xml(self):
        """验证纯文本兜底去 LaTeX 符号转换与 XML 拼装结果。"""
        plain = library_onenote.latex_to_plain(r"已知 $AB=\sqrt{2}$，$\triangle DEF$ 与 $\frac{1}{2}$")
        self.assertNotIn("$", plain)
        self.assertIn("√2", plain)
        self.assertIn("△", plain)
        self.assertIn("(1)/(2)", plain)

        title = library_onenote._page_title(self.item)
        self.assertRegex(title, r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")
        self.assertNotIn("[题有据]", title)

        page_title = "2026-11-15 15:54:32"
        xml_with_img = library_onenote.build_page_xml(self.item, page_title, _sample_png_bytes(1600, 400))
        self.assertIn('<one:Image format="png">', xml_with_img)
        self.assertIn("<one:Data>", xml_with_img)
        self.assertIn(f"tiyouju://question/{self.item.pk}", xml_with_img)
        self.assertNotIn("$f(x)", xml_with_img)
        self.assertNotIn("shadingColor", xml_with_img)
        self.assertNotIn("<one:Table", xml_with_img)
        self.assertNotIn("我的解答", xml_with_img)
        self.assertIn(page_title, xml_with_img)
        self.assertIn("在题有据中打开此题", xml_with_img)
        self.assertNotIn("题目 ID：", xml_with_img)
        self.assertIn("复制题目 ID", xml_with_img)
        self.assertIn(f"tiyouju://copy/{self.item.pk}", xml_with_img)
        ET.fromstring(xml_with_img)

        self.item.source_filename = "微信图片_2025-10-10_000922_951 等 4 张照片"
        self.assertRegex(library_onenote._page_title(self.item), r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")
        photo_xml = library_onenote.build_page_xml(self.item, "2026-11-15 15:54:32", None)
        self.assertNotIn("微信图片", photo_xml)
        self.item.source_filename = "2026年高三模拟考.pdf"

        xml_fallback = library_onenote.build_page_xml(self.item, "兜底页", None)
        self.assertNotIn("<one:Image", xml_fallback)
        self.assertNotIn("$", xml_fallback)
        self.assertIn("题面图生成失败", xml_fallback)
        self.assertNotIn("我的解答", xml_fallback)
        self.assertNotIn("shadingColor", xml_fallback)

    def test_read_page_note_supports_bound_secondary_page_and_rejects_foreign_page(self):
        self.item.extras = {"onenote": {"page_id": "page-main", "practices": [{"page_id": "page-prac-2"}]}}
        self.item.save(update_fields=["extras"])

        with patch.object(
            library_onenote,
            "call_bridge",
            return_value={"id": "page-prac-2", "title": "练习2", "text": "step 2", "blocks": ["step 2"]},
        ) as bridge:
            res = library_onenote.read_page_note(self.item, include_images=False, page_id="page-prac-2")
        bridge.assert_called_once_with("page", id="page-prac-2", timeout_seconds=20)
        self.assertEqual(res["page_id"], "page-prac-2")

        with self.assertRaises(library_onenote.OneNoteError):
            library_onenote.read_page_note(self.item, include_images=False, page_id="page-other-question")

    def test_new_notes_and_attempts_only_link_back_to_tiyouju(self):
        practice_id = "20261202-abcdef123456"
        backlink = f"tiyouju://question/{self.item.pk}"
        practice = library_onenote.build_page_xml(self.item, "第 15 题", None, practice_id=practice_id)
        retry = library_onenote.build_attempt_outline_xml(self.item, None, x=25, y=100, header_label="第 2 刷")
        for document in (practice, retry):
            with self.subTest(document=document):
                ET.fromstring(document)
                self.assertIn(backlink, document)
                self.assertIn(f"tiyouju://copy/{self.item.pk}", document)
                self.assertIn("复制题目 ID", document)
                self.assertNotIn("题目 ID：", document)
                self.assertNotIn("tiyouju://ai-correct", document)
                self.assertNotIn("AI 订正答案（OpenCode）", document)
        self.assertIn(f"tiyouju://practice/{practice_id}", practice)

    def test_onenote_bridge_does_not_force_zoom_by_sendkeys(self):
        bridge_text = (Path(__file__).with_name("onenote_bridge.ps1")).read_text(encoding="utf-8-sig")
        self.assertIn("function Set-OneNoteQuestionViewport(", bridge_text)
        self.assertNotIn("Set-OneNoteZoomByKeyboard", bridge_text)
        self.assertNotIn("SendKeys", bridge_text)
        self.assertNotIn("{SUBTRACT}", bridge_text)
        self.assertNotIn("{ADD}", bridge_text)
        self.assertNotIn("{F11}", bridge_text)
        self.assertIn("function Enable-OneNoteFullScreen(", bridge_text)

    def test_legacy_opencode_links_do_not_dispatch(self):
        uri = f"tiyouju://ai-correct?question={self.item.pk}"
        with patch.object(tiyouju_protocol, "queue_deep_link") as queue:
            self.assertIsNone(tiyouju_protocol.dispatch_protocol_action(uri))
        queue.assert_not_called()
        self.assertEqual(self.client.post("/api/opencode/ai-correct").status_code, 404)

    def test_tiyouju_protocol_parsing_and_ports(self):
        """验证 tiyouju:// URI 解析、目标 URL 生成与环境变量端口优先级。"""
        qid = "8762746b-08d4-4896-bd3d-9a2440536872"
        self.assertEqual(tiyouju_protocol.parse_question_id(f"tiyouju://question/{qid}"), qid)
        self.assertEqual(tiyouju_protocol.parse_question_id(f"tiyouju://question/{qid}/"), qid)
        self.assertIsNone(tiyouju_protocol.parse_question_id("https://example.com/123"))
        self.assertEqual(
            tiyouju_protocol.parse_protocol_action(f"tiyouju://copy/{qid}"), {"action": "copy_locator", "q": qid}
        )
        self.assertIsNone(tiyouju_protocol.parse_protocol_action("tiyouju://copy/not-a-uuid"))
        self.assertEqual(tiyouju_protocol.question_short_id(qid), library.short_id_for(qid))
        self.assertEqual(tiyouju_protocol.build_target_url(8769, qid), f"http://127.0.0.1:8769/eagle?q={qid}")
        self.assertEqual(
            tiyouju_protocol.extract_uri_from_argv(["--tiyouju-uri", f"tiyouju://question/{qid}"]),
            f"tiyouju://question/{qid}",
        )
        self.assertEqual(
            tiyouju_protocol.extract_uri_from_argv([f"tiyouju://question/{qid}"]), f"tiyouju://question/{qid}"
        )

        with patch.dict(os.environ, {"TIYOUJU_PORT": "9876"}, clear=False):
            ports = tiyouju_protocol.candidate_ports()
            self.assertEqual(ports[0], 9876)

        with (
            patch.object(tiyouju_protocol, "FROZEN", True),
            patch.object(tiyouju_protocol.sys, "executable", r"C:\Apps\QuestionBankCard.exe"),
        ):
            self.assertEqual(
                tiyouju_protocol.build_command_line(), r'"C:\Apps\QuestionBankCard.exe" --tiyouju-uri "%1"'
            )

        with patch.object(tiyouju_protocol, "FROZEN", False):
            cmd = tiyouju_protocol.build_command_line()
            self.assertIn("--tiyouju-uri", cmd)
            self.assertTrue(
                "app_launcher.pyw" in cmd or "app_window.py" in cmd, f"源码版协议应注册窗口启动器，实际: {cmd}"
            )
            self.assertNotIn("tiyouju_protocol.py", cmd)

        tiyouju_protocol.queue_deep_link(qid)
        pending = tiyouju_protocol.consume_deep_link()
        self.assertEqual(pending["q"], qid)
        self.assertIsNone(tiyouju_protocol.consume_deep_link())

        with (
            patch.object(tiyouju_protocol, "copy_text_to_clipboard", return_value=True) as copy_text,
            patch.object(tiyouju_protocol, "queue_deep_link") as queue,
        ):
            action = tiyouju_protocol.dispatch_protocol_action(f"tiyouju://copy/{qid}")
        self.assertEqual(action, {"action": "copy_locator", "q": qid})
        copy_text.assert_called_once_with("Q-8762746b")
        queued = queue.call_args.args[0]
        self.assertEqual(queued["action"], "copy_locator")
        self.assertEqual(queued["q"], qid)
        self.assertEqual(queued["short_id"], "Q-8762746b")
        self.assertTrue(queued["copied"])

        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(tiyouju_protocol, "_runtime_dirs", return_value=[Path(temp)]),
        ):
            tiyouju_protocol.queue_deep_link(queued)
            pending = tiyouju_protocol.consume_deep_link()
        self.assertEqual(pending["action"], "copy_locator")
        self.assertEqual(pending["short_id"], "Q-8762746b")
        self.assertTrue(pending["copied"])

        # 复制提示只在点击后短时间内有效；过期文件不再在下次打开时弹一次。
        with (
            tempfile.TemporaryDirectory() as temp,
            patch.object(tiyouju_protocol, "_runtime_dirs", return_value=[Path(temp)]),
        ):
            stale = {**queued, "ts": time.time() - tiyouju_protocol.COPY_DEEP_LINK_MAX_AGE_SECONDS - 1}
            (Path(temp) / tiyouju_protocol.DEEP_LINK_NAME).write_text(json.dumps(stale), encoding="utf-8")
            self.assertIsNone(tiyouju_protocol.consume_deep_link())

    def test_open_external_uses_the_default_browser(self):
        with patch("core.library_onenote.os.startfile", create=True) as opened:
            response = self.client.post(
                "/api/open-external",
                data=json.dumps({"url": "https://community.tiyouju.com/"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
        self.assertEqual(response.status_code, 200)
        opened.assert_called_once_with("https://community.tiyouju.com/")

    def test_open_external_rejects_non_web_addresses(self):
        with patch("core.library_onenote.os.startfile", create=True) as opened:
            response = self.client.post(
                "/api/open-external",
                data=json.dumps({"url": "onenote:https://d.docs.live.net/fake"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
        self.assertEqual(response.status_code, 400)
        opened.assert_not_called()

    @patch("core.library_onenote.shell_open_onenote", return_value=False)
    @patch("core.library_onenote.call_bridge")
    def test_open_page_calls_navigate(self, mock_call, _mock_shell):
        """测试打开已关联 OneNote 页面时触发 navigate。"""
        self.item.extras = {
            "onenote": {
                "url": "onenote:https://d.docs.live.net/fake/page-1",
                "page_id": "{page-1}",
                "title": "已关联笔记",
            }
        }
        self.item.save(update_fields=["extras"])

        mock_call.return_value = {"id": "{page-1}", "navigated": True, "focused": True}

        result = library_onenote.open_page(self.item, wait=True)
        self.assertTrue(result["ok"])
        mock_call.assert_called_with("navigate", id="{page-1}", timeout_seconds=12)
        _mock_shell.assert_not_called()

    @patch("core.library_onenote.shell_open_onenote", return_value=True)
    @patch("core.library_onenote.call_bridge")
    def test_open_page_shell_opens_when_not_focused(self, mock_call, mock_shell):
        """COM 切了页但没抢到前台时，再用协议链接补一次。"""
        self.item.extras = {
            "onenote": {
                "url": "onenote:https://d.docs.live.net/fake/page-2",
                "page_id": "{page-2}",
                "title": "已关联笔记",
            }
        }
        self.item.save(update_fields=["extras"])
        mock_call.return_value = {"id": "{page-2}", "navigated": True, "focused": False}

        library_onenote._refine_open("{page-2}", "onenote:https://d.docs.live.net/fake/page-2")
        mock_shell.assert_called_once_with("onenote:https://d.docs.live.net/fake/page-2")

    def test_open_page_returns_immediately_by_default(self):
        """默认打开接口立刻返回，不堵在 COM 上。"""
        self.item.extras = {"onenote": {"url": "onenote:https://d.docs.live.net/fake/page-3", "page_id": "{page-3}"}}
        self.item.save(update_fields=["extras"])
        called = threading.Event()

        def mark(*_args, **_kwargs):
            called.set()

        with patch("core.library_onenote._refine_open", side_effect=mark):
            result = library_onenote.open_page(self.item)
        self.assertTrue(result["ok"])
        self.assertTrue(result["deferred"])
        self.assertTrue(called.wait(1.0))

    def test_open_page_unlinked_raises_error(self):
        """未关联题目调用 open_page 应抛出 OneNoteError。"""
        with self.assertRaises(library_onenote.OneNoteError):
            library_onenote.open_page(self.item)

    def test_unbind_api(self):
        """测试解除关联 API（手动绑定接口已按需求下线）。"""
        self.item.extras = {
            "onenote": {"url": "onenote:https://example.com/page", "page_id": "{page-1}", "title": "手工笔记"}
        }
        self.item.save(update_fields=["extras"])

        unbind_url = f"/api/library/{self.item.id}/onenote/unbind"
        resp_unbind = self.client.post(unbind_url)
        self.assertEqual(resp_unbind.status_code, 200)

        self.item.refresh_from_db()
        self.assertNotIn("onenote", self.item.extras)

    def test_manual_bind_api_removed(self):
        """手动绑定接口已下线，请求应返回 404。"""
        bind_url = f"/api/library/{self.item.id}/onenote/bind"
        resp = self.client.post(
            bind_url, data=json.dumps({"url": "onenote:https://example.com/page"}), content_type="application/json"
        )
        self.assertEqual(resp.status_code, 404)

    def test_carried_extras_preserves_onenote(self):
        """题目重新发布生成新版本时，原 OneNote 关联不应丢失。"""
        self.item.extras = {"onenote": {"url": "onenote:https://d.docs.live.net/test", "page_id": "{p-1}"}}
        carried = library.carried_extras(self.item, self.item.content)
        self.assertIn("onenote", carried)
        self.assertEqual(carried["onenote"]["page_id"], "{p-1}")

    @patch("core.library_onenote.call_bridge")
    def test_resolve_target_section_skips_recycle_bin_and_prefers_question_section(self, mock_call):
        """解析目标分区时应跳过回收站分区并优先选择试题相关分区。"""

        def fake_call(op, **params):
            if op == "list":
                return {"notebooks": [{"id": "{nb-math}", "name": "math"}]}
            if op == "hierarchy":
                return {
                    "xml": (
                        '<one:Notebook name="math" ID="{nb-math}">'
                        '<one:SectionGroup name="OneNote_RecycleBin" isRecycleBin="true">'
                        '<one:Section name="删除的页面" ID="{sec-trash}" isInRecycleBin="true" isDeletedPages="true"/>'
                        "</one:SectionGroup>"
                        '<one:Section name="课本观点" ID="{sec-1}"/>'
                        '<one:Section name="数学试题" ID="{sec-math}"/>'
                        "</one:Notebook>"
                    )
                }
            return {}

        mock_call.side_effect = fake_call

        nb_id, sec_id, nb_name, sec_name = library_onenote.resolve_target_section()
        self.assertEqual(nb_id, "{nb-math}")
        self.assertEqual(nb_name, "math")
        self.assertEqual(sec_id, "{sec-math}")
        self.assertEqual(sec_name, "数学试题")

    @patch("core.library_onenote.time.sleep")
    @patch("core.library_onenote._ensure_desktop_window", return_value=True)
    @patch("core.library_onenote.call_bridge")
    def test_empty_notebooks_retry_after_window_is_ready(self, bridge, ensure, _sleep):
        bridge.side_effect = [
            {"notebooks": []},
            {"notebooks": [{"id": "{fake-nb}", "name": "题有据"}]},
            {"xml": '<one:Notebook><one:Section name="试题" ID="{fake-sec}"/></one:Notebook>'},
        ]
        self.assertEqual(library_onenote.resolve_target_section()[:2], ("{fake-nb}", "{fake-sec}"))
        ensure.assert_called_once()

    @patch("core.library_onenote.time.sleep")
    @patch("core.library_onenote._ensure_desktop_window", return_value=True)
    @patch("core.library_onenote.call_bridge")
    def test_empty_notebooks_bootstraps_a_local_notebook(self, bridge, ensure, _sleep):
        """新机器没有任何笔记本时，应让桥接创建本机笔记本与分区，而不是只报错。"""
        captured = {}

        def fake_call(op, **params):
            if op == "list":
                return {"notebooks": []}
            if op == "ensure_ready":
                captured.update(params)
                return {
                    "ready": True,
                    "notebook": {"id": "{nb-new}", "name": "题有据笔记"},
                    "section": {"id": "{sec-new}", "name": "题有据"},
                    "fallback": "",
                }
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_call
        self.assertEqual(library_onenote.resolve_target_section(), ("{nb-new}", "{sec-new}", "题有据笔记", "题有据"))
        self.assertTrue(captured["notebookPath"].endswith(library_onenote.ONENOTE_NOTEBOOK_FOLDER))
        self.assertEqual(captured["notebookName"], library_onenote.PRACTICE_NOTEBOOK_NAME)
        self.assertEqual(captured["sectionName"], library_onenote.ONENOTE_SECTION_NAME)
        self.assertEqual(captured["notebookId"], "")
        ensure.assert_called_once()

    @patch("core.library_onenote.call_bridge")
    def test_list_com_failure_still_bootstraps(self, bridge):
        """第一次 list 因 OneNote 还在启动而失败时，也要继续走初始化，而不是直接报错。"""

        def fake_call(op, **params):
            if op == "list":
                raise library_onenote.OneNoteError("Retrieving the COM class factory failed with 0x80080005")
            if op == "ensure_ready":
                return {
                    "ready": True,
                    "notebook": {"id": "{nb-new}", "name": "题有据笔记"},
                    "section": {"id": "{sec-new}", "name": "题有据"},
                }
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_call
        self.assertEqual(library_onenote.resolve_target_section(), ("{nb-new}", "{sec-new}", "题有据笔记", "题有据"))

    @patch("core.library_onenote._ensure_desktop_window", return_value=False)
    @patch("core.library_onenote.call_bridge")
    def test_empty_notebooks_explains_com_unavailable(self, bridge, _ensure):
        def fake_call(op, **params):
            if op == "list":
                return {"notebooks": []}
            if op == "ensure_ready":
                return {"ready": False, "state": "com_unavailable", "error": "0x80080005"}
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_call
        with self.assertRaisesRegex(library_onenote.OneNoteError, "COM"):
            library_onenote.resolve_target_section()

    @patch("core.library_onenote._ensure_desktop_window", return_value=False)
    @patch("core.library_onenote.call_bridge")
    def test_empty_notebooks_explains_desktop_requirement_and_shared_notes(self, bridge, _ensure):
        def fake_call(op, **params):
            if op == "list":
                return {"notebooks": []}
            if op == "ensure_ready":
                return {"ready": False, "state": "no_notebook"}
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_call
        with self.assertRaisesRegex(library_onenote.OneNoteError, "作者笔记"):
            library_onenote.resolve_target_section()

    @patch("core.library_onenote.call_bridge")
    def test_existing_notebook_without_writable_section_bootstraps_section(self, bridge):
        """笔记本在，但只有回收站分区时，也应自动建分区而不是让老师手动建。"""
        captured = {}

        def fake_call(op, **params):
            if op == "list":
                return {"notebooks": [{"id": "{nb-math}", "name": "math", "kind": "notebook"}]}
            if op == "hierarchy":
                return {
                    "xml": (
                        '<one:Notebook name="math" ID="{nb-math}">'
                        '<one:SectionGroup name="OneNote_RecycleBin" isRecycleBin="true">'
                        '<one:Section name="删除的页面" ID="{sec-trash}" isInRecycleBin="true" isDeletedPages="true"/>'
                        "</one:SectionGroup>"
                        "</one:Notebook>"
                    )
                }
            if op == "ensure_ready":
                captured.update(params)
                return {
                    "ready": True,
                    "notebook": {"id": "{nb-math}", "name": "math"},
                    "section": {"id": "{sec-new}", "name": "题有据"},
                }
            raise AssertionError(f"unexpected bridge op: {op}")

        bridge.side_effect = fake_call
        self.assertEqual(library_onenote.resolve_target_section(), ("{nb-math}", "{sec-new}", "math", "题有据"))
        self.assertEqual(captured["notebookId"], "{nb-math}")

    @patch("core.library_onenote.subprocess.run")
    @patch("core.library_onenote.get_bridge_script")
    def test_call_bridge_uses_create_no_window_and_hidden_flags(self, mock_script, mock_run):
        """调用 PowerShell 桥接时必须隐藏窗口并传入 CREATE_NO_WINDOW，防止桌面端闪出蓝框。"""
        mock_script.return_value = library_onenote.BUNDLED_BRIDGE_PATH

        def fake_run(cmd, **kwargs):
            resp_path = cmd[-1]
            with open(resp_path, "w", encoding="utf-8") as f:
                json.dump({"ok": True, "data": {"notebooks": []}}, f)
            return type("Completed", (), {"returncode": 0, "stdout": "", "stderr": ""})()

        mock_run.side_effect = fake_run

        data = library_onenote.call_bridge("list")
        self.assertEqual(data, {"notebooks": []})
        mock_run.assert_called_once()
        cmd = mock_run.call_args.args[0]
        kwargs = mock_run.call_args.kwargs
        self.assertEqual(kwargs.get("creationflags"), library_onenote.CREATE_NO_WINDOW)
        self.assertIn("-NonInteractive", cmd)
        idx = cmd.index("-WindowStyle")
        self.assertEqual(cmd[idx + 1], "Hidden")

    def test_get_bridge_script_resolves_frozen_meipass(self):
        """打包冻结模式下应能通过 sys._MEIPASS 命中随包分发的 onenote_bridge.ps1，而非回退旧脚本。"""
        with tempfile.TemporaryDirectory() as tmp:
            frozen_root = Path(tmp) / "bundle_internal"
            frozen_script = frozen_root / "backend" / "core" / "onenote_bridge.ps1"
            frozen_script.parent.mkdir(parents=True)
            frozen_script.write_text("# frozen bridge", encoding="utf-8")
            missing = Path(tmp) / "missing_bridge.ps1"
            with (
                patch.dict(os.environ, {"TIYOUJU_ONENOTE_BRIDGE": ""}, clear=False),
                patch.object(library_onenote, "BUNDLED_BRIDGE_PATH", missing),
                patch.object(library_onenote.sys, "_MEIPASS", str(frozen_root), create=True),
            ):
                resolved = library_onenote.get_bridge_script()
            self.assertEqual(resolved.resolve(), frozen_script.resolve())

    def test_onenote_open_view_supports_synchronous_wait(self):
        """前端传 wait=1 时，打开接口应同步等待唤起完成，避免等待进度条提前消失。"""
        self.item.extras = {"onenote": {"url": "onenote:https://d.docs.live.net/fake/page-wait", "page_id": "{page-w}"}}
        self.item.save(update_fields=["extras"])

        with patch("core.library_onenote.open_page", return_value={"ok": True, "deferred": False}) as mock_open:
            resp = self.client.post(f"/api/library/{self.item.id}/onenote/open?wait=1")
        self.assertEqual(resp.status_code, 200)
        self.assertFalse(resp.json()["deferred"])
        mock_open.assert_called_once_with(self.item, wait=True)

        with patch("core.library_onenote.open_page", return_value={"ok": True, "deferred": True}) as mock_open_async:
            resp_default = self.client.post(f"/api/library/{self.item.id}/onenote/open")
        self.assertEqual(resp_default.status_code, 200)
        mock_open_async.assert_called_once_with(self.item, wait=False)

    @patch("core.library_onenote.os.startfile", create=True)
    @patch("core.library_onenote._ensure_desktop_window", return_value=True)
    def test_shell_open_ensures_desktop_window_first(self, mock_ensure, mock_startfile):
        """通过系统协议打开 OneNote 链接前应先确保桌面主窗口已存在，避免 /hyperlink 卡成无头进程。"""
        ok = library_onenote.shell_open_onenote("onenote:https://d.docs.live.net/fake/page-shell")
        self.assertTrue(ok)
        mock_ensure.assert_called_once()
        mock_startfile.assert_called_once_with("onenote:https://d.docs.live.net/fake/page-shell")

    @patch("core.library_onenote.shell_open_onenote", return_value=False)
    @patch("core.library_onenote.call_bridge")
    def test_refine_open_returns_false_when_no_window_and_shell_fails(self, mock_call, mock_shell):
        """没有可见窗口且协议兜底也失败时，不得假报已成功打开。"""
        mock_call.return_value = {"id": "{page-none}", "navigated": True, "focused": False, "has_window": False}
        ok = library_onenote._refine_open("{page-none}", "onenote:https://d.docs.live.net/fake/page-none")
        self.assertFalse(ok)
        mock_shell.assert_called_once_with("onenote:https://d.docs.live.net/fake/page-none")

    def test_compute_page_right_edge_scans_outline_and_ink_drawing(self):
        """XML 边界扫描应同时考虑 Outline、InkDrawing（含缺失 Size 兜底）与 Image 的最右侧坐标。"""
        sample_xml = (
            '<?xml version="1.0"?>'
            '<one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="{p1}">'
            '<one:Outline objectID="{o1}"><one:Position x="36.0" y="86.0" z="0"/>'
            '<one:Size width="520.0" height="200.0" isSetByUser="true"/></one:Outline>'
            '<one:InkDrawing objectID="{ink1}"><one:Position x="620.5" y="140.0" z="1"/>'
            '<one:Size width="180.0" height="90.0"/></one:InkDrawing>'
            "</one:Page>"
        )
        self.assertEqual(library_onenote.compute_page_right_edge(sample_xml), 800.5)

        ink_no_size = (
            '<?xml version="1.0"?>'
            '<one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="{p2}">'
            '<one:InkDrawing objectID="{ink2}"><one:Position x="700.0" y="120.0" z="1"/></one:InkDrawing>'
            "</one:Page>"
        )
        self.assertEqual(
            library_onenote.compute_page_right_edge(ink_no_size), 700.0 + library_onenote.FALLBACK_INK_WIDTH_PT
        )

    @patch("core.library_onenote.cached_question_image")
    @patch("core.library_onenote.call_bridge")
    def test_start_attempt_appends_to_right_safe_zone_and_updates_timeline(self, mock_call, mock_cache):
        """发起二刷应扫描现有 XML 最大横坐标，在右侧安全区追加 Outline 并写回对象级深链与时间轴。"""
        mock_cache.return_value = _sample_png_bytes(1000, 300)
        self.item.extras = {
            "onenote": {
                "page_id": "{page-multi}",
                "url": "onenote:https://d.docs.live.net/fake/page-multi",
                "title": "2026-11-20 09:00:00",
                "attempts": [
                    {
                        "attempt": 1,
                        "created_at": "2026-11-20T09:00:00+08:00",
                        "date": "2026-11-20",
                        "label": "第 1 刷 · 2026-11-20 09:00",
                        "outline_id": "{ol-1}",
                        "focus_object_id": "{oe-1}",
                        "object_url": "onenote:https://d.docs.live.net/fake/page-multi&object-id={ol-1}",
                        "x": 36.0,
                        "y": 86.0,
                    }
                ],
            }
        }
        self.item.save(update_fields=["extras"])

        captured = {}

        def fake_bridge(op, **params):
            if op == "page":
                return {
                    "id": "{page-multi}",
                    "xml": (
                        '<?xml version="1.0"?>'
                        '<one:Page xmlns:one="http://schemas.microsoft.com/office/onenote/2013/onenote" ID="{page-multi}">'
                        '<one:Outline objectID="{ol-1}"><one:Position x="36.0" y="86.0" z="0"/>'
                        '<one:Size width="540.0" height="240.0" isSetByUser="true"/></one:Outline>'
                        '<one:InkDrawing objectID="{ink-1}"><one:Position x="580.0" y="210.0" z="1"/>'
                        '<one:Size width="140.0" height="80.0"/></one:InkDrawing>'
                        "</one:Page>"
                    ),
                }
            if op == "append_outline":
                captured.update(params)
                return {
                    "id": "{page-multi}",
                    "outlineId": "{ol-2}",
                    "focusObjectId": "{oe-2}",
                    "objectUrl": "onenote:https://d.docs.live.net/fake/page-multi&object-id={ol-2}",
                    "navigated": True,
                    "focused": True,
                }
            if op == "navigate":
                captured["nav"] = params
                return {"id": params.get("id"), "objectId": params.get("objectId"), "navigated": True, "focused": True}
            return {}

        mock_call.side_effect = fake_bridge

        resp = self.client.post(f"/api/library/{self.item.id}/onenote/attempt")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["ok"])
        attempts = body["onenote"]["attempts"]
        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[1]["attempt"], 2)
        expected_x = 580.0 + 140.0 + library_onenote.SAFE_HORIZONTAL_GAP_PT
        self.assertEqual(attempts[1]["x"], expected_x)
        self.assertEqual(attempts[1]["outline_id"], "{ol-2}")
        self.assertEqual(attempts[1]["focus_object_id"], "{oe-2}")
        self.assertIn(f'x="{expected_x:.1f}"', captured["outlineXml"])
        self.assertIn("重做", captured["outlineXml"])

        # 点击第 1 条记录历史节点应精确传 object_id 跳转到 {oe-1}
        resp_open = self.client.post(
            f"/api/library/{self.item.id}/onenote/open?wait=1",
            data=json.dumps({"object_id": "{oe-1}"}),
            content_type="application/json",
        )
        self.assertEqual(resp_open.status_code, 200)
        self.assertEqual(captured["nav"]["objectId"], "{oe-1}")

        # 时间轴接口仍向后兼容
        tl_resp = self.client.get("/api/library/onenote/timeline")
        self.assertEqual(tl_resp.status_code, 200)
        tl = tl_resp.json()
        self.assertTrue(tl["ok"])
        self.assertEqual(tl["total_attempts"], 2)
        self.assertEqual(tl["total_questions"], 1)
        self.assertEqual(tl["days"][-1]["date"], "2026-11-20")

    @patch("core.library_onenote._ensure_desktop_window", return_value=True)
    @patch("core.library_onenote.call_bridge")
    def test_export_page_step_images_crops_whitespace_and_compresses(self, mock_call, mock_win):
        """验证 OneNote 默认静默导出 PDF（不唤起/置前窗口），并在渲染后自动裁掉多余白边。"""
        import pymupdf
        from PIL import Image

        def fake_publish(op, **params):
            self.assertEqual(op, "publish")
            self.assertFalse(params.get("ensureWindow"))
            self.assertTrue(params.get("silent"))
            self.assertEqual(params.get("format"), 3)
            dest = Path(params["dest"])
            doc = pymupdf.open()
            page = doc.new_page(width=600, height=800)
            page.draw_rect(pymupdf.Rect(80, 120, 260, 220), color=(0, 0, 0), fill=(0, 0, 0))
            doc.save(str(dest))
            doc.close()
            return {"dest": str(dest), "exists": True, "bytes": dest.stat().st_size, "publishFormat": 3}

        mock_call.side_effect = fake_publish
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "steps"
            paths = library_onenote.export_page_step_images("{page-crop}", out_dir, max_pages=3)
            mock_win.assert_not_called()
            self.assertEqual(len(paths), 1)
            self.assertTrue(paths[0].is_file())
            with Image.open(paths[0]) as cropped:
                # 原本 ~1250x1667 的白纸页应被自动裁剪到只比黑框略大（远小于整页高 1667）
                self.assertLess(cropped.width, 600)
                self.assertLess(cropped.height, 450)

    @patch("core.library_onenote.call_bridge")
    def test_complete_note_export_never_silently_truncates_pages(self, mock_call):
        import pymupdf

        def fake_publish(_op, **params):
            with pymupdf.open() as doc:
                for _ in range(4):
                    page = doc.new_page(width=120, height=160)
                    page.draw_rect(pymupdf.Rect(10, 10, 80, 80), fill=(0, 0, 0))
                doc.save(params["dest"])
            return {"exists": True}

        mock_call.side_effect = fake_publish
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(library_onenote.OneNoteError, "无法完整附带"):
                library_onenote.export_page_step_images(
                    "{fictional-page}", Path(tmp), max_pages=3, require_complete=True
                )
            self.assertEqual(list(Path(tmp).glob("*.png")), [])
            paths = library_onenote.export_page_step_images(
                "{fictional-page}", Path(tmp), max_pages=12, require_complete=True
            )
            self.assertEqual(len(paths), 4)

    @patch("core.library_onenote.export_page_step_images")
    @patch("core.library_onenote.call_bridge")
    def test_list_linked_notes_and_read_page_note_are_read_only(self, mock_call, mock_export):
        """OneNote 只读列表与读取接口应返回文字块、手写图路径并在导出图片失败时优雅降级。"""
        with tempfile.TemporaryDirectory() as tmp_root:
            img_path = Path(tmp_root) / "cache" / "onenote_read" / str(self.item.id) / "onenote-step-1.png"
            img_path.parent.mkdir(parents=True, exist_ok=True)
            img_path.write_bytes(_sample_png_bytes(300, 120))
            source_image = Path(tmp_root) / "library" / str(self.item.id) / "crop.png"
            source_image.parent.mkdir(parents=True, exist_ok=True)
            source_image.write_bytes(_sample_png_bytes(300, 120))
            mock_export.return_value = [img_path]
            mock_call.return_value = {
                "id": "{page-ro}",
                "title": "2026-11-27 10:00:00",
                "text": "构造函数求导：f'(x) > 0",
                "blocks": ["构造函数求导：f'(x) > 0", "答案选 B"],
            }

            # 未关联时读笔记返回 400
            empty_resp = self.client.get(f"/api/library/{self.item.id}/onenote/read")
            self.assertEqual(empty_resp.status_code, 400)

            self.item.extras = {
                "onenote": {
                    "page_id": "{page-ro}",
                    "url": "onenote:https://d.docs.live.net/fake/page-ro",
                    "title": "2026-11-27 10:00:00",
                    "notebook_name": "高三数学",
                    "section_name": "导数压轴",
                }
            }
            stem = "已知函数的条件。" * 22
            self.item.content = {**self.item.content, "stem": stem, "options": {"A": "$x>0$", "B": "$x<0$"}}
            self.item.save(update_fields=["extras", "content"])

            list_resp = self.client.get("/api/library/onenote/notes?q=导数")
            self.assertEqual(list_resp.status_code, 200)
            list_body = list_resp.json()
            self.assertTrue(list_body["ok"])
            self.assertEqual(list_body["total"], 1)
            self.assertEqual(list_body["items"][0]["onenote"]["notebook_name"], "高三数学")

            bad_doc_resp = self.client.get("/api/library/onenote/notes?document=not-a-uuid")
            self.assertEqual(bad_doc_resp.status_code, 400)

            with self.settings(DATA_ROOT=Path(tmp_root)):
                read_resp = self.client.get(f"/api/library/{self.item.id}/onenote/read?max_pages=2")
            self.assertEqual(read_resp.status_code, 200)
            read_body = read_resp.json()
            self.assertTrue(read_body["ok"])
            self.assertIn("构造函数求导", read_body["text"])
            self.assertEqual(len(read_body["blocks"]), 2)
            self.assertEqual(read_body["image_paths"], [str(img_path)])
            self.assertEqual(read_body["image_warning"], "")
            self.assertEqual(read_body["stem"], stem)
            self.assertEqual(read_body["options"], {"A": "$x>0$", "B": "$x<0$"})
            self.assertEqual(read_body["question_image_paths"], [str(source_image)])

            # 图片导出失败时仍保留文字结果并附 image_warning
            mock_export.side_effect = library_onenote.OneNoteError("未安装桌面版 OneNote")
            with self.settings(DATA_ROOT=Path(tmp_root)):
                fallback_resp = self.client.get(f"/api/library/{self.item.id}/onenote/read")
            self.assertEqual(fallback_resp.status_code, 200)
            fallback_body = fallback_resp.json()
            self.assertTrue(fallback_body["ok"])
            self.assertIn("构造函数求导", fallback_body["text"])
            self.assertEqual(fallback_body["image_paths"], [])
            self.assertIn("未安装桌面版 OneNote", fallback_body["image_warning"])

    @patch("core.library_onenote.call_bridge", return_value={"navigated": True, "focused": True})
    def test_open_page_and_notes_list_track_recent_activity_and_days_filter(self, _mock_bridge):
        """打开旧笔记更新 last_opened_at/last_active_at 且不篡改历史 updated_at，notes 接口支持按最近活跃排序与 days 过滤。"""
        from datetime import timedelta

        from django.utils import timezone

        old_iso = (timezone.now() - timedelta(days=40)).isoformat()
        recent_iso = (timezone.now() - timedelta(days=2)).isoformat()
        self.item.extras = {
            "onenote": {
                "page_id": "{page-old-note}",
                "url": "onenote:old",
                "title": "2026-10-20 12:00:00",
                "updated_at": old_iso,
            }
        }
        self.item.save(update_fields=["extras"])

        # 再造一道 2 天前新建但从未再打开的题
        pub2 = PublishedQuestion.objects.create(
            source_filename=self.item.source_filename,
            number=2,
            question_type="single_choice",
            version=1,
            content={"stem": "虚构数列求通项"},
            content_hash="c" * 64,
            extras={"onenote": {"page_id": "{page-2d}", "url": "onenote:2d", "updated_at": recent_iso}},
        )

        # 未重新打开时，近 7 天只命中 pub2
        resp_before = self.client.get("/api/library/onenote/notes?days=7").json()
        self.assertEqual(resp_before["total"], 1)
        self.assertEqual(resp_before["items"][0]["publication_id"], str(pub2.pk))

        # 打开 self.item：last_active_at / last_opened_at 更新为当下，但原 updated_at 保留
        opened = library_onenote.open_page(self.item, wait=True)
        self.assertTrue(opened["ok"])
        self.item.refresh_from_db()
        note_rec = self.item.extras["onenote"]
        self.assertEqual(note_rec["updated_at"], old_iso)
        self.assertTrue(note_rec.get("last_opened_at"))
        self.assertTrue(note_rec.get("last_active_at"))

        # 打开之后，近 7 天命中两道且刚打开的 self.item 排在第一位
        resp_after = self.client.get("/api/library/onenote/notes?days=7").json()
        self.assertEqual(resp_after["total"], 2)
        self.assertEqual(resp_after["items"][0]["publication_id"], str(self.item.pk))
        self.assertTrue(resp_after["items"][0]["onenote"]["last_active_at"])

    def test_render_question_image_falls_back_on_unexpected_render_exceptions(self):
        """无头浏览器渲染超时/进程报错时应记日志并退回 None，避免整批建页崩掉。"""
        import subprocess

        for exc in (
            TimeoutError("cdp"),
            OSError("io"),
            RuntimeError("edge"),
            ValueError("png"),
            subprocess.TimeoutExpired("edge", 5),
        ):
            with self.subTest(exc=type(exc).__name__):
                with (
                    patch("core.library_onenote.cached_question_image", return_value=None),
                    patch("core.library_clipboard._collect", return_value=({"stem": "x"}, [])),
                    patch("core.library_clipboard._render_question_png", side_effect=exc),
                ):
                    self.assertIsNone(library_onenote.render_question_image(self.item))

    def test_build_page_xml_strips_illegal_xml_control_characters(self):
        """降级文字 XML 与标题必须剔除 XML 1.0 非法控制字符。"""
        self.item.content = {
            **self.item.content,
            "stem": "含\x00空字节与\x0b垂直制表\x0c换页与\x1f分隔 ]]> $x^2$",
            "options": {"A": "选项\x00A", "B": "选项\x0cB"},
        }
        self.item.save(update_fields=["content"])
        xml_text = library_onenote.build_page_xml(
            self.item, "第 15 题\x00\x0c", None, practice_id="20261202-abcdef123456"
        )
        root = ET.fromstring(xml_text)
        self.assertEqual(root.attrib["ID"], library_onenote.PAGE_ID_PLACEHOLDER)
        self.assertNotIn("\x00", xml_text)
        self.assertNotIn("\x0b", xml_text)
        self.assertNotIn("\x0c", xml_text)

    def test_source_image_png_verifies_sha256_size_and_complete_crop_set(self):
        """原图裁片哈希不符、尺寸不匹配或缺任一裁片时应拒绝复用半残截图。"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pub_dir = root / "library" / str(self.item.pk)
            pub_dir.mkdir(parents=True)
            png1 = _sample_png_bytes(120, 60)
            png2 = _sample_png_bytes(120, 80)
            (pub_dir / "question-1.png").write_bytes(png1)
            (pub_dir / "question-2.png").write_bytes(png2)
            sha1 = hashlib.sha256(png1).hexdigest()
            sha2 = hashlib.sha256(png2).hexdigest()

            with self.settings(DATA_ROOT=root):
                self.item.content = {
                    "body_mode": "source_image",
                    "question_images": [
                        {"file": "question-1.png", "image_sha256": sha1, "width": 120, "height": 60},
                        {"file": "question-2.png", "image_sha256": sha2, "width": 120, "height": 80},
                    ],
                }
                self.assertIsNotNone(library_onenote._source_image_png(self.item))

                # 哈希被篡改 -> None
                self.item.content["question_images"][0]["image_sha256"] = "0" * 64
                self.assertIsNone(library_onenote._source_image_png(self.item))

                # 尺寸不一致 -> None
                self.item.content["question_images"][0]["image_sha256"] = sha1
                self.item.content["question_images"][0]["width"] = 999
                self.assertIsNone(library_onenote._source_image_png(self.item))

                # 第 2 张裁片缺失 -> 整题返回 None，不静默只拼第 1 张
                self.item.content["question_images"][0]["width"] = 120
                (pub_dir / "question-2.png").unlink()
                self.assertIsNone(library_onenote._source_image_png(self.item))

    @patch("core.library_onenote._ensure_protocol_background")
    @patch("core.library_onenote._refine_open", return_value=True)
    @patch("core.library_onenote.render_question_image")
    @patch("core.library_onenote.call_bridge")
    def test_open_practice_recovers_deleted_section_and_skips_premature_state_save(
        self, bridge, render, _navigate, _protocol
    ):
        """首次建页失败不残留毒状态；旧练习分区被删并重开新分区时，重试应落回新 sectionId。"""
        render.return_value = _sample_png_bytes()
        second = PublishedQuestion.objects.create(
            source_filename="虚构教辅.pdf",
            number=17,
            question_type="free_response",
            version=1,
            content={"stem": "虚构题 17"},
            content_hash="d" * 64,
            extras={},
        )
        ids = [str(self.item.pk), str(second.pk)]
        practice_key = library_onenote._practice_key(ids)

        # 1) 首次实践分区桥接失败，本地不得留下未成功的 state 文件
        def fail_first(op, **params):
            if op == "list":
                return {"notebooks": [{"kind": "notebook", "id": "ro-nb", "name": "只读笔记本"}]}
            raise library_onenote.OneNoteError("The selected OneNote notebook is unavailable or read-only.")

        bridge.side_effect = fail_first
        with self.assertRaises(library_onenote.OneNoteError):
            library_onenote.open_practice(ids)
        self.assertIsNone(library_onenote._read_practice(practice_key))

        # 2) 已存在旧 state（分区被用户删入回收站）-> 桥接返回新 sectionId 与缺失页 error -> 重试复用新 sectionId
        library_onenote._save_practice(
            practice_key,
            {
                "notebook_id": "nb-1",
                "notebook": "题有据",
                "ids": ids,
                "section": "12-02 · 2 题",
                "section_id": "deleted-sec-id",
                "pages": {qid: f"old-page-{qid}" for qid in ids},
            },
        )
        seen_section_ids: list[str] = []

        def recover_bridge(op, **params):
            assert op == "practice_pages"
            seen_section_ids.append(params["sectionId"])
            if len(seen_section_ids) == 1:
                return {
                    "section": "12-02 · 2 题",
                    "sectionId": "recreated-sec-id",
                    "firstPageId": "",
                    "pages": [],
                    "errors": [
                        {"questionId": qid, "error": "The source image for this question is unavailable."}
                        for qid in ids
                    ],
                }
            return {
                "section": "12-02 · 2 题",
                "sectionId": "recreated-sec-id",
                "firstPageId": f"new-page-{ids[0]}",
                "pages": [
                    {"questionId": qid, "page": {"id": f"new-page-{qid}", "link": f"onenote:{qid}"}} for qid in ids
                ],
                "navigation": {"navigated": True, "focused": True, "has_window": True},
            }

        bridge.side_effect = recover_bridge
        res = library_onenote.open_practice(ids)
        self.assertTrue(res["ok"])
        self.assertEqual(seen_section_ids, ["deleted-sec-id", "recreated-sec-id"])
        updated_state = library_onenote._read_practice(practice_key)
        self.assertEqual(updated_state["section_id"], "recreated-sec-id")
        self.assertEqual(updated_state["pages"], {qid: f"new-page-{qid}" for qid in ids})

    def test_list_linked_notes_reads_notebook_and_section_aliases(self):
        """列表与关键词检索应兼容 _new_page_record/_record_practice 写入的 notebook/section 键。"""
        self.item.extras = {
            "onenote": {
                "page_id": "{page-alias}",
                "url": "onenote:alias",
                "title": "第 15 题",
                "notebook": "题有据总本",
                "section": "12-02 · 4 题",
            }
        }
        self.item.save(update_fields=["extras"])
        data = library_onenote.list_linked_notes(query="题有据总本")
        self.assertEqual(data["total"], 1)
        note_meta = data["items"][0]["onenote"]
        self.assertEqual(note_meta["notebook_name"], "题有据总本")
        self.assertEqual(note_meta["section_name"], "12-02 · 4 题")

    @patch("core.library_onenote.call_bridge")
    def test_start_attempt_translates_com_missing_page_error(self, mock_call):
        """原 OneNote 页不存在抛出 0x80042005 时应给出清晰中文提示。"""
        self.item.extras = {"onenote": {"page_id": "{gone}", "url": "onenote:gone"}}
        self.item.save(update_fields=["extras"])
        mock_call.side_effect = library_onenote.OneNoteError(
            "使用“2”个参数调用“GetPageContent”时发生异常:“异常来自 HRESULT:0x80042005”"
        )
        with self.assertRaisesRegex(library_onenote.OneNoteError, "未在 OneNote 中找到该题原页面"):
            library_onenote.start_attempt(self.item)
