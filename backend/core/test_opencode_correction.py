"""题有据 × OpenCode 集成单元测试。"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import MagicMock, patch

from django.test import TestCase, override_settings

from . import library, library_onenote, opencode_correction, tiyouju_protocol
from .models import PublishedQuestion


def _make_question(**extras) -> PublishedQuestion:
    return PublishedQuestion.objects.create(
        source_filename="2026年高一数学.pdf",
        number=7,
        question_type="free_response",
        version=1,
        content={
            "stem": "计算 $1+2+3$。",
            "options": {},
            "answer": "6",
            "analysis": "",
            "source_filename": "2026年高一数学.pdf",
        },
        content_hash="b" * 64,
        extras=extras,
    )


def _hrefs(page_xml: str) -> list[str]:
    """取出 OneNote 页面 XML 里所有链接的 href。"""
    root = ET.fromstring(page_xml)
    hrefs: list[str] = []
    for node in root.iter("{http://schemas.microsoft.com/office/onenote/2013/onenote}T"):
        text = node.text or ""
        start = 0
        while True:
            open_at = text.find('<a href="', start)
            if open_at < 0:
                break
            open_at += len('<a href="')
            close_at = text.find('"', open_at)
            hrefs.append(text[open_at:close_at].replace("&amp;", "&"))
            start = close_at
    return hrefs


class ProtocolActionTests(TestCase):
    """tiyouju://ai-correct 的解析与冷启动/同步派发。"""

    def test_parses_question_and_practice(self):
        action = tiyouju_protocol.parse_protocol_action(
            "tiyouju://ai-correct?question=abc-123&practice=20261202-abcdef123456"
        )
        self.assertIsNotNone(action)
        self.assertEqual(action["action"], "ai_correct")
        self.assertEqual(action["question"], "abc-123")
        self.assertEqual(action["practice"], "20261202-abcdef123456")

    def test_practice_is_optional(self):
        action = tiyouju_protocol.parse_protocol_action("tiyouju://ai-correct?question=abc-123")
        self.assertIsNotNone(action)
        self.assertEqual(action["practice"], "")

    def test_requires_question(self):
        self.assertIsNone(tiyouju_protocol.parse_protocol_action("tiyouju://ai-correct?question="))

    def test_other_actions_unaffected(self):
        action = tiyouju_protocol.parse_protocol_action("tiyouju://question/abc-123")
        self.assertEqual(action["action"], "question")
        self.assertEqual(action["q"], "abc-123")

    def test_cold_start_deep_link_roundtrip_preserves_ai_correct(self):
        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(tiyouju_protocol, "_runtime_dirs", return_value=[Path(tmp)]),
                patch.object(tiyouju_protocol, "find_running_port", return_value=None),
            ):
                tiyouju_protocol.dispatch_protocol_action("tiyouju://ai-correct?question=qid-99&practice=prac-1")
                pending = tiyouju_protocol.consume_deep_link()
                self.assertIsNotNone(pending)
                self.assertEqual(pending["action"], "ai_correct")
                self.assertEqual(pending["question"], "qid-99")
                self.assertEqual(pending["practice"], "prac-1")
                self.assertIsNone(tiyouju_protocol.consume_deep_link())

    def test_running_instance_sync_dispatch_completes_without_queuing_duplicate(self):
        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(tiyouju_protocol, "_runtime_dirs", return_value=[Path(tmp)]),
                patch.object(tiyouju_protocol, "find_running_port", return_value=8769),
                patch.object(tiyouju_protocol, "run_ai_correct", return_value=True) as run_mock,
            ):
                tiyouju_protocol.dispatch_protocol_action("tiyouju://ai-correct?question=qid-77", run_ai_sync=True)
                run_mock.assert_called_once()
                self.assertIsNone(tiyouju_protocol.consume_deep_link())

    def test_run_ai_correct_grants_foreground_and_bypasses_http_proxy(self):
        self.assertFalse(
            any(isinstance(h, urllib.request.ProxyHandler) for h in tiyouju_protocol._LOCAL_OPENER.handlers)
        )

        fake_resp = MagicMock()
        fake_resp.__enter__.return_value.read.return_value = json.dumps({"ok": True}).encode("utf-8")
        with (
            patch.object(tiyouju_protocol, "_allow_foreground_activation") as allow_fg,
            patch.object(tiyouju_protocol, "find_running_port", return_value=8768),
            patch.object(tiyouju_protocol._LOCAL_OPENER, "open", return_value=fake_resp) as local_open,
        ):
            ok = tiyouju_protocol.run_ai_correct({"action": "ai_correct", "question": "q1", "practice": "p1"})
        self.assertTrue(ok)
        allow_fg.assert_called_once_with()
        local_open.assert_called_once()
        req = local_open.call_args.args[0]
        self.assertEqual(req.full_url, "http://127.0.0.1:8768/api/opencode/ai-correct")


class ProjectInitTests(TestCase):
    """专属 OpenCode 项目的初始化。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_root = Path(self._tmp.name)
        patcher = override_settings(DATA_ROOT=self.data_root)
        patcher.enable()
        self.addCleanup(patcher.disable)

    def test_creates_expected_structure(self):
        root = opencode_correction.ensure_project()
        self.assertEqual(root.name, opencode_correction.PROJECT_DIR_NAME)
        self.assertTrue((root / "AGENTS.md").is_file())
        self.assertTrue((root / "opencode.json").is_file())
        self.assertTrue((root / ".opencode" / "skills" / "tiyouju" / "SKILL.md").is_file())

    def test_opencode_json_defaults_to_free_vision_model(self):
        root = opencode_correction.ensure_project()
        config = json.loads((root / "opencode.json").read_text(encoding="utf-8"))
        self.assertEqual(config["model"], opencode_correction.DEFAULT_MODEL)
        self.assertTrue(config["model"].startswith("opencode/"))
        self.assertTrue(config["model"].endswith("-free"))
        self.assertEqual(config["share"], "disabled")

    def test_repeat_run_keeps_user_edited_config(self):
        root = opencode_correction.ensure_project()
        config_path = root / "opencode.json"
        config = json.loads(config_path.read_text(encoding="utf-8"))
        config["model"] = "some-provider/some-model"
        config_path.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")

        opencode_correction.ensure_project()

        again = json.loads(config_path.read_text(encoding="utf-8"))
        self.assertEqual(again["model"], "some-provider/some-model")

    def test_backfills_missing_permissions_while_preserving_user_overrides(self):
        root = opencode_correction.project_root()
        root.mkdir(parents=True, exist_ok=True)
        config_path = root / "opencode.json"
        # 模拟旧版只写了一小部分 permission、且用户自己调过 bash 与 model 的情况
        config_path.write_text(
            json.dumps(
                {
                    "$schema": "https://opencode.ai/config.json",
                    "model": "minimax-cn-coding-plan/MiniMax-M3",
                    "permission": {"edit": "allow", "bash": "ask", "webfetch": "deny"},
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        opencode_correction.ensure_project()

        updated = json.loads(config_path.read_text(encoding="utf-8"))
        self.assertEqual(updated["model"], "minimax-cn-coding-plan/MiniMax-M3")
        self.assertEqual(updated["permission"]["bash"], "ask")
        self.assertEqual(updated["permission"]["external_directory"], "allow")
        self.assertEqual(updated["permission"]["read"], "allow")
        self.assertEqual(updated["permission"]["skill"], "allow")
        self.assertEqual(updated["permission"]["webfetch"], "deny")

    def test_deploys_existing_skill_without_rebuilding(self):
        root = opencode_correction.ensure_project()
        skill = root / ".opencode" / "skills" / "tiyouju" / "SKILL.md"
        text = skill.read_text(encoding="utf-8")
        self.assertIn("name: tiyouju", text)
        self.assertTrue((root / ".opencode" / "skills" / "tiyouju" / "references").is_dir())
        # OneNote 批改指南必须跟着一起部署，OpenCode 才知道怎么批手写。
        self.assertTrue(
            (root / ".opencode" / "skills" / "tiyouju" / "references" / "onenote-review" / "SKILL.md").is_file()
        )

    def test_agents_md_states_partner_and_heuristic_rules(self):
        root = opencode_correction.ensure_project()
        text = (root / "AGENTS.md").read_text(encoding="utf-8")
        self.assertIn("数学学习项目", text)
        self.assertIn("数学学习伙伴", text)
        self.assertIn("启发式教学", text)
        self.assertIn("不要机械地输出任务报告", text)
        self.assertIn("不擅自修改原始题库", text)
        self.assertIn("默认使用中文交流", text)

    def test_skill_source_supports_installed_programs_dir(self):
        install_skill = self.data_root / "Programs" / "QuestionBankCard" / "skills" / "tiyouju"
        install_skill.mkdir(parents=True)
        (install_skill / "SKILL.md").write_text("---\nname: tiyouju\n---\n", encoding="utf-8")
        with (
            patch.object(opencode_correction, "PROJECT_ROOT", self.data_root / "missing-repo"),
            patch.dict("os.environ", {"LOCALAPPDATA": str(self.data_root)}),
        ):
            found = opencode_correction._skill_source()
        self.assertEqual(found, install_skill)


class PageLinkTests(TestCase):
    """OneNote 页面上的订正链接与多页精确读页。"""

    def setUp(self):
        self.item = _make_question()

    def test_page_xml_contains_correction_link(self):
        xml = library_onenote.build_page_xml(self.item, "第 7 题", None)
        self.assertIn("AI 订正答案（OpenCode）", xml)
        hrefs = _hrefs(xml)
        self.assertIn(f"tiyouju://ai-correct?question={self.item.pk}", hrefs)

    def test_practice_page_link_carries_practice_id(self):
        xml = library_onenote.build_page_xml(self.item, "第 7 题", None, practice_id="20261202-abcdef123456")
        hrefs = _hrefs(xml)
        self.assertIn(f"tiyouju://ai-correct?question={self.item.pk}&practice=20261202-abcdef123456", hrefs)

    def test_query_separator_is_xml_escaped(self):
        xml = library_onenote.build_page_xml(self.item, "第 7 题", None, practice_id="20261202-abcdef123456")
        # & 在 XML 里必须转义，否则 OneNote 会把它当成实体起始符。
        self.assertIn("&amp;practice=", xml)

    def test_existing_backlink_still_present(self):
        xml = library_onenote.build_page_xml(self.item, "第 7 题", None)
        hrefs = _hrefs(xml)
        self.assertIn(f"tiyouju://question/{self.item.pk}", hrefs)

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


class BindingTests(TestCase):
    """一题一会话：绑定依据是题目唯一 ID，而不是 OneNote 页面 ID。"""

    def setUp(self):
        self.item = _make_question()

    def test_save_and_load_round_trip_per_question(self):
        extras = dict(self.item.extras or {})
        extras["onenote"] = {"page_id": "page-a", "practices": [{"page_id": "page-b"}, {"page_id": "page-c"}]}
        self.item.extras = extras
        self.item.save(update_fields=["extras"])

        opencode_correction.save_binding(self.item, "ses_question_1")
        self.item.refresh_from_db(fields=["extras"])

        self.assertEqual(opencode_correction.load_binding(self.item.extras or {}, "page-a"), "ses_question_1")
        self.assertEqual(opencode_correction.load_binding(self.item.extras or {}, "page-b"), "ses_question_1")
        self.assertEqual(opencode_correction.load_binding(self.item.extras or {}, "page-c"), "ses_question_1")
        self.assertEqual(self.item.extras.get("opencode_session_id"), "ses_question_1")

    def test_save_extras_and_republish_preserve_opencode_session_id(self):
        opencode_correction.save_binding(self.item, "ses_lifetime_1")
        self.item.refresh_from_db(fields=["extras"])

        # Sidecar write without opencode_session_id must not erase it
        library.save_extras(self.item, {"tags": ["函数"]})
        self.item.refresh_from_db(fields=["extras"])
        self.assertEqual(self.item.extras.get("opencode_session_id"), "ses_lifetime_1")

        # Republish carried_extras carries opencode_session_id
        carried = library.carried_extras(self.item, self.item.content)
        self.assertEqual(carried.get("opencode_session_id"), "ses_lifetime_1")

    def test_unbind_onenote_clears_onenote_link_but_keeps_question_session_id(self):
        extras = dict(self.item.extras or {})
        extras["onenote"] = {"page_id": "page-a", "url": "onenote:x"}
        self.item.extras = extras
        self.item.save(update_fields=["extras"])
        opencode_correction.save_binding(self.item, "ses_keep")

        resp = self.client.post(f"/api/library/{self.item.pk}/onenote/unbind")
        self.assertEqual(resp.status_code, 200)
        self.item.refresh_from_db(fields=["extras"])
        self.assertNotIn("onenote", self.item.extras)
        self.assertEqual(opencode_correction.load_binding(self.item.extras), "ses_keep")


class OpenOrResumeTests(TestCase):
    """首次点击建会话、再次点击及多练习页始终回同一会话、并发防重。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_root = Path(self._tmp.name)
        patcher = override_settings(DATA_ROOT=self.data_root)
        patcher.enable()
        self.addCleanup(patcher.disable)

        self.item = _make_question()
        extras = dict(self.item.extras or {})
        extras["onenote"] = {"page_id": "page-a", "practices": [{"page_id": "page-a"}, {"page_id": "page-b"}]}
        self.item.extras = extras
        self.item.save(update_fields=["extras"])

    def _patch_opencode(self, *, exists=True, create="ses_new"):
        """把 OpenCode 那一层换成假的，返回各个 mock 供断言。"""
        stack = ExitStack()
        self.addCleanup(stack.close)
        mocks = {
            "ensure_server": stack.enter_context(
                patch.object(opencode_correction, "ensure_server", return_value=("http://127.0.0.1:4097", 4097))
            ),
            "session_exists": stack.enter_context(
                patch.object(opencode_correction, "session_exists", return_value=exists)
            ),
            "create_session": stack.enter_context(
                patch.object(opencode_correction, "create_session", return_value=create)
            ),
            "launch_tui": stack.enter_context(patch.object(opencode_correction, "launch_tui", return_value=True)),
            "send_instruction": stack.enter_context(patch.object(opencode_correction, "send_instruction")),
            "notify_user": stack.enter_context(patch.object(tiyouju_protocol, "notify_user")),
        }
        return mocks

    def test_first_click_creates_session_and_binds_question(self):
        mocks = self._patch_opencode()
        result = opencode_correction.open_or_resume(str(self.item.pk))
        self.assertTrue(result["ok"])
        self.assertEqual(result["action"], "created")
        self.assertEqual(result["session_id"], "ses_new")
        mocks["create_session"].assert_called_once()

        self.item.refresh_from_db(fields=["extras"])
        self.assertEqual(opencode_correction.load_binding(self.item.extras or {}), "ses_new")

    def test_second_click_and_second_practice_page_resume_same_session(self):
        self._patch_opencode()
        opencode_correction.open_or_resume(str(self.item.pk))

        practice_dir = self.data_root / "onenote-practice"
        practice_dir.mkdir(parents=True)
        (practice_dir / "prac-2.json").write_text(
            json.dumps({"pages": {str(self.item.pk): "page-b"}}), encoding="utf-8"
        )

        mocks = self._patch_opencode()
        result = opencode_correction.open_or_resume(str(self.item.pk), practice_id="prac-2")
        self.assertEqual(result["action"], "resumed")
        self.assertEqual(result["session_id"], "ses_new")
        self.assertEqual(result["page_id"], "page-b")
        mocks["create_session"].assert_not_called()
        mocks["send_instruction"].assert_not_called()

    def test_concurrent_double_click_creates_only_one_session(self):
        barrier = threading.Barrier(2)
        results: list[dict] = []
        errors: list[Exception] = []
        created_count = 0
        count_lock = threading.Lock()
        shared_extras: dict = {"onenote": {"page_id": "page-a", "practices": [{"page_id": "page-a"}]}}

        class FakePub:
            def __init__(self, pk, number):
                self.pk = pk
                self.number = number
                self.extras = dict(shared_extras)

            def refresh_from_db(self, fields=None):
                del fields
                self.extras = dict(shared_extras)

        def fake_get(pk):
            return FakePub(pk, self.item.number)

        def fake_save_binding(pub, sid):
            shared_extras["opencode_session_id"] = sid
            shared_extras["onenote"] = {**shared_extras["onenote"], "opencode_session_id": sid}
            pub.extras = dict(shared_extras)
            return True

        def slow_create(_base, _title):
            nonlocal created_count
            time.sleep(0.05)
            with count_lock:
                created_count += 1
                return f"ses_{created_count}"

        mocks = self._patch_opencode()
        mocks["create_session"].side_effect = slow_create

        def worker():
            try:
                barrier.wait(timeout=3)
                results.append(opencode_correction.open_or_resume(str(self.item.pk)))
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        with (
            patch("core.models.PublishedQuestion.objects.get", side_effect=fake_get),
            patch.object(opencode_correction, "save_binding", side_effect=fake_save_binding),
        ):
            t1 = threading.Thread(target=worker)
            t2 = threading.Thread(target=worker)
            t1.start()
            t2.start()
            t1.join(timeout=5)
            t2.join(timeout=5)

        self.assertEqual(errors, [])
        self.assertEqual(len(results), 2)
        self.assertEqual(created_count, 1)
        actions = sorted(r["action"] for r in results)
        self.assertEqual(actions, ["created", "resumed"])
        self.assertEqual(results[0]["session_id"], results[1]["session_id"])

    def test_launch_tui_opens_web_app_without_console(self):
        root = opencode_correction.ensure_project()
        fake_browser = Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction, "_launch_desktop_webview", return_value=False),
            patch.object(opencode_correction, "_find_app_browser", return_value=("edge", fake_browser)),
            patch.object(opencode_correction.subprocess, "Popen") as popen,
        ):
            opencode_correction.launch_tui("http://127.0.0.1:4097", "ses_1")
        args = popen.call_args.args[0]
        kwargs = popen.call_args.kwargs
        encoded = base64.urlsafe_b64encode(b"http://127.0.0.1:4097").decode("ascii").rstrip("=")
        self.assertEqual(args[0], str(fake_browser))
        self.assertEqual(args[1], f"--app=http://127.0.0.1:4097/server/{encoded}/session/ses_1")
        profile_arg = next(a for a in args if a.startswith("--user-data-dir="))
        self.assertFalse(Path(profile_arg.split("=", 1)[1]).is_relative_to(root))
        if os.name == "nt":
            self.assertTrue(kwargs["creationflags"] & getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000))

    def test_launch_tui_falls_back_to_default_browser_then_tui_without_devnull(self):
        root = opencode_correction.ensure_project()
        encoded = base64.urlsafe_b64encode(b"http://127.0.0.1:4097").decode("ascii").rstrip("=")
        expected_url = f"http://127.0.0.1:4097/server/{encoded}/session/ses_1"
        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction, "_launch_desktop_webview", return_value=False),
            patch.object(opencode_correction, "_find_app_browser", return_value=None),
            patch.object(opencode_correction.webbrowser, "open", return_value=True) as wb_open,
            patch.object(opencode_correction.subprocess, "Popen") as popen,
        ):
            opencode_correction.launch_tui("http://127.0.0.1:4097", "ses_1")
        wb_open.assert_called_once_with(expected_url)
        popen.assert_not_called()

        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction, "_launch_desktop_webview", return_value=False),
            patch.object(opencode_correction, "_find_app_browser", return_value=None),
            patch.object(opencode_correction.webbrowser, "open", return_value=False),
            patch.object(opencode_correction.subprocess, "Popen") as popen,
        ):
            opencode_correction.launch_tui("http://127.0.0.1:4097", "ses_1")
        args = popen.call_args.args[0]
        kwargs = popen.call_args.kwargs
        self.assertEqual(
            args, ["C:/bin/opencode.exe", "attach", "http://127.0.0.1:4097", "--dir", str(root), "--session", "ses_1"]
        )
        # 绝不能给 CREATE_NEW_CONSOLE 传入 DEVNULL，否则只会弹空黑框
        self.assertIsNone(kwargs.get("stdin"))
        self.assertIsNone(kwargs.get("stdout"))
        self.assertIsNone(kwargs.get("stderr"))

    def test_open_providers_terminal_never_redirects_stdio_to_devnull(self):
        opencode_correction.ensure_project()
        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction.sys, "platform", "win32"),
            patch.object(opencode_correction.subprocess, "Popen") as popen,
        ):
            result = opencode_correction.open_providers_terminal()
        self.assertTrue(result["ok"])
        self.assertEqual(popen.call_args.args[0], ["C:/bin/opencode.exe", "providers", "login"])
        kwargs = popen.call_args.kwargs
        self.assertIsNone(kwargs.get("stdin"))
        self.assertIsNone(kwargs.get("stdout"))
        self.assertIsNone(kwargs.get("stderr"))

    def test_ensure_server_uses_create_no_window_and_replaces_legacy_detached_server(self):
        root = opencode_correction.ensure_project()
        state_path = opencode_correction._server_state_path(root)
        state_path.write_text(json.dumps({"port": 41111, "started_at": 1.0}), encoding="utf-8")

        fake_proc = MagicMock(pid=98765)
        alive_calls: list[str] = []

        def fake_alive(url: str) -> bool:
            alive_calls.append(url)
            return True

        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction.os, "name", "nt"),
            patch.object(opencode_correction, "_choose_server_port", return_value=42222),
            patch.object(opencode_correction, "_server_alive", side_effect=fake_alive),
            patch.object(opencode_correction, "_has_busy_session", return_value=False),
            patch.object(opencode_correction, "_stop_legacy_server") as stop_legacy,
            patch.object(opencode_correction.subprocess, "Popen", return_value=fake_proc) as popen,
        ):
            base_url, port = opencode_correction.ensure_server()

        stop_legacy.assert_called_once_with(41111)
        self.assertEqual((base_url, port), ("http://127.0.0.1:42222", 42222))
        flags = popen.call_args.kwargs["creationflags"]
        create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        detached_process = getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
        self.assertTrue(flags & create_no_window)
        self.assertFalse(flags & detached_process)
        saved = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["port"], 42222)
        self.assertEqual(saved["pid"], 98765)
        self.assertTrue(saved["window_hidden"])
        self.assertEqual(saved["config_sig"], opencode_correction._project_config_signature(root))

    def test_ensure_server_reloads_idle_server_when_config_changes(self):
        root = opencode_correction.ensure_project()
        state_path = opencode_correction._server_state_path(root)
        state_path.write_text(
            json.dumps({"port": 18768, "started_at": 1.0, "window_hidden": True, "config_sig": "old0000"}),
            encoding="utf-8",
        )
        fake_proc = MagicMock(pid=54321)
        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction, "_choose_server_port", return_value=18768),
            patch.object(opencode_correction, "_server_alive", return_value=True),
            patch.object(opencode_correction, "_has_busy_session", return_value=False),
            patch.object(opencode_correction, "_stop_legacy_server") as stop_legacy,
            patch.object(opencode_correction.subprocess, "Popen", return_value=fake_proc),
        ):
            base_url, port = opencode_correction.ensure_server()

        stop_legacy.assert_called_once_with(18768)
        self.assertEqual((base_url, port), ("http://127.0.0.1:18768", 18768))
        saved = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["config_sig"], opencode_correction._project_config_signature(root))

    def test_choose_server_port_prefers_fixed_port_and_falls_back_when_busy(self):
        fake_sock = MagicMock()
        with (
            patch.object(opencode_correction.socket, "socket", return_value=fake_sock),
            patch.object(opencode_correction, "_free_port", return_value=51234) as free_mock,
        ):
            fake_sock.__enter__.return_value = fake_sock
            self.assertEqual(opencode_correction._choose_server_port(), opencode_correction.PREFERRED_OPENCODE_PORT)
            free_mock.assert_not_called()

            fake_sock.bind.side_effect = OSError("in use")
            self.assertEqual(opencode_correction._choose_server_port(), 51234)
            free_mock.assert_called_once()

    def test_launch_tui_raises_app_window_to_foreground(self):
        opencode_correction.ensure_project()
        fake_browser = Path("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe")
        fake_proc = MagicMock()
        fake_proc.poll.return_value = None
        hwnd_snapshots = [[101], [101], [101, 202]]
        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction, "_launch_desktop_webview", return_value=False),
            patch.object(opencode_correction, "_find_app_browser", return_value=("edge", fake_browser)),
            patch.object(opencode_correction.sys, "platform", "win32"),
            patch.object(opencode_correction.subprocess, "Popen", return_value=fake_proc),
            patch.object(opencode_correction, "_profile_window_hwnds", side_effect=hwnd_snapshots),
            patch.object(opencode_correction, "_raise_foreground_window") as raise_fg,
        ):
            opencode_correction.launch_tui("http://127.0.0.1:18768", "ses_1")
        raise_fg.assert_called_once_with(202)

    def test_has_busy_session_ignores_permission_blocked_sessions(self):
        def fake_http(url, **_kwargs):
            if "/session/status" in url:
                return 200, {"ses_blocked": {"type": "busy"}, "ses_idle": {"type": "idle"}}
            if "/permission" in url:
                return 200, [{"id": "per_1", "sessionID": "ses_blocked"}]
            return 200, {}

        with patch.object(opencode_correction, "_http_json", side_effect=fake_http):
            self.assertFalse(opencode_correction._has_busy_session("http://127.0.0.1:56493"))

        def fake_http_active(url, **_kwargs):
            if "/session/status" in url:
                return 200, {"ses_blocked": {"type": "busy"}, "ses_active": {"type": "busy"}}
            if "/permission" in url:
                return 200, [{"id": "per_1", "sessionID": "ses_blocked"}]
            return 200, {}

        with patch.object(opencode_correction, "_http_json", side_effect=fake_http_active):
            self.assertTrue(opencode_correction._has_busy_session("http://127.0.0.1:56493"))

    def test_create_session_sends_explicit_permission_ruleset(self):
        root = opencode_correction.ensure_project()
        cfg_path = root / "opencode.json"
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        cfg["permission"]["bash"] = "ask"
        cfg_path.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")

        captured = []

        def fake_http(url, **kwargs):
            captured.append((url, kwargs.get("payload")))
            return 200, {"id": "ses_perm_1"}

        with patch.object(opencode_correction, "_http_json", side_effect=fake_http):
            sid = opencode_correction.create_session("http://127.0.0.1:18768", "第 7 题")
        self.assertEqual(sid, "ses_perm_1")
        rules = {r["permission"]: r for r in captured[0][1]["permission"]}
        self.assertEqual(rules["external_directory"]["action"], "allow")
        self.assertEqual(rules["read"]["action"], "allow")
        self.assertEqual(rules["bash"]["action"], "ask")
        self.assertEqual(rules["webfetch"]["action"], "deny")

    def test_launch_tui_prefers_desktop_webview_and_reuses_open_window(self):
        root = opencode_correction.ensure_project()
        state_file = root.parent / ".opencode-window.json"
        fake_proc = MagicMock(pid=7788)
        fake_proc.poll.return_value = None

        def fake_popen(cmd, **_kwargs):
            del cmd
            state_file.write_text(json.dumps({"pid": 7788, "port": 55555, "hwnd": 9090}), encoding="utf-8")
            return fake_proc

        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction.sys, "platform", "win32"),
            patch.object(
                opencode_correction,
                "_desktop_window_command",
                side_effect=lambda lf: [
                    "C:/App/QuestionBankCard.exe",
                    "--internal-role",
                    "opencode-window",
                    "--launch-file",
                    str(lf),
                ],
            ),
            patch.object(opencode_correction.subprocess, "Popen", side_effect=fake_popen) as popen,
            patch.object(opencode_correction, "_raise_foreground_window") as raise_fg,
        ):
            self.assertTrue(opencode_correction.launch_tui("http://127.0.0.1:18768", "ses_1"))
        args = popen.call_args.args[0]
        self.assertIn("--internal-role", args)
        self.assertIn("opencode-window", args)
        launch_cfg = json.loads((root.parent / ".opencode-window-launch.json").read_text(encoding="utf-8"))
        self.assertTrue(launch_cfg["storage_dir"].endswith("webview"))
        raise_fg.assert_called_once_with(9090)

        # 二次点击应直接通过本地窗口 IPC 切会话并置前，不再重复拉新窗口
        fake_resp = MagicMock()
        fake_resp.status = 200
        fake_resp.__enter__.return_value.status = 200
        fake_resp.__enter__.return_value.read.return_value = json.dumps({"ok": True, "hwnd": 9090}).encode("utf-8")
        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction.sys, "platform", "win32"),
            patch.object(opencode_correction._LOCAL_OPENER, "open", return_value=fake_resp) as local_open,
            patch.object(opencode_correction.subprocess, "Popen") as popen2,
            patch.object(opencode_correction, "_raise_foreground_window") as raise_fg2,
        ):
            self.assertTrue(opencode_correction.launch_tui("http://127.0.0.1:18768", "ses_2"))
        popen2.assert_not_called()
        local_open.assert_called_once()
        raise_fg2.assert_called_once_with(9090)

    def test_http_json_bypasses_system_http_proxy(self):
        self.assertFalse(
            any(isinstance(h, urllib.request.ProxyHandler) for h in opencode_correction._LOCAL_OPENER.handlers)
        )
        from http.server import BaseHTTPRequestHandler, HTTPServer

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"ok": true}')

            def log_message(self, format, *args):  # noqa: A002
                del format, args

        server = HTTPServer(("127.0.0.1", 0), Handler)
        port = int(server.server_port)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with patch.dict("os.environ", {"HTTP_PROXY": "http://127.0.0.1:9", "ALL_PROXY": "http://127.0.0.1:9"}):
                status, body = opencode_correction._http_json(f"http://127.0.0.1:{port}/session")
                health_ok = tiyouju_protocol.probe_health(port, timeout=2.0)
        finally:
            server.shutdown()
            server.server_close()
        self.assertEqual(status, 200)
        self.assertEqual(body, {"ok": True})
        self.assertTrue(health_ok)

    def test_deleted_session_is_reported_not_recreated(self):
        self._patch_opencode()
        opencode_correction.open_or_resume(str(self.item.pk))

        mocks = self._patch_opencode(exists=False)
        with self.assertRaises(opencode_correction.OpenCodeError) as ctx:
            opencode_correction.open_or_resume(str(self.item.pk))
        self.assertIn("不存在或被删除", str(ctx.exception))
        mocks["create_session"].assert_not_called()

    def test_missing_page_is_reported(self):
        item = _make_question()
        with self.assertRaises(opencode_correction.OpenCodeError):
            opencode_correction.open_or_resume(str(item.pk))

    def test_unknown_question_is_reported(self):
        with self.assertRaises(opencode_correction.OpenCodeError):
            opencode_correction.open_or_resume("00000000-0000-0000-0000-000000000000")

    def test_instruction_mentions_question_and_page(self):
        text = opencode_correction.build_instruction("qid-1", "page-1")
        self.assertIn("题有据 Skill", text)
        self.assertIn("qid-1", text)
        self.assertIn("page-1", text)
        self.assertIn("帮助我理解和订正", text)

    def test_cloud_disclosure_is_shown_once_before_first_upload(self):
        """第一次把这一页发给模型服务商之前要说清楚，之后不再啰嗦。"""
        self._patch_opencode()
        with patch.object(opencode_correction, "_notify_user") as notify:
            opencode_correction.open_or_resume(str(self.item.pk))
        calls = [call.args[0] for call in notify.call_args_list]
        self.assertTrue(any("模型服务商" in text for text in calls), calls)

        # 第二次点击：回到原会话，不再弹说明，也不重新发内容
        self._patch_opencode()
        with patch.object(opencode_correction, "_notify_user") as notify:
            opencode_correction.open_or_resume(str(self.item.pk))
        self.assertEqual(notify.call_count, 0)


class SendInstructionTests(TestCase):
    """订正指令发出去之后，成败必须说得清。"""

    def _mock_http(self, *, status_entry=None, messages=None, session_id="ses_1"):
        def fake(url, **_kwargs):
            if "/prompt_async" in url:
                return 204, {}
            if "/session/status" in url:
                return 200, ({session_id: status_entry} if status_entry else {})
            if "/message" in url:
                return 200, (messages or [])
            return 200, {}

        return patch.object(opencode_correction, "_http_json", side_effect=fake)

    def test_directory_query_pins_the_project(self):
        query = opencode_correction._directory_query()
        self.assertTrue(query.startswith("?directory="))
        decoded = urllib.parse.unquote(query)
        self.assertTrue(decoded.endswith(opencode_correction.PROJECT_DIR_NAME))
        self.assertEqual(decoded, "?directory=" + str(opencode_correction.project_root()))

    def test_free_quota_failure_is_reported_in_plain_words(self):
        entry = {
            "type": "retry",
            "message": "Free usage exceeded, subscribe to Go",
            "action": {"reason": "free_tier_limit", "provider": "opencode"},
        }
        with self._mock_http(status_entry=entry):
            with self.assertRaises(opencode_correction.OpenCodeError) as ctx:
                opencode_correction.send_instruction("http://127.0.0.1:1", "ses_1", "订正")
        self.assertIn("免费模型额度用完了", str(ctx.exception))

    def test_invalid_key_failure_is_reported_in_plain_words(self):
        entry = {"type": "retry", "message": "invalid api key (2049)"}
        with self._mock_http(status_entry=entry):
            with self.assertRaises(opencode_correction.OpenCodeError) as ctx:
                opencode_correction.send_instruction("http://127.0.0.1:1", "ses_1", "订正")
        self.assertIn("密钥无效", str(ctx.exception))

    def test_model_not_found_is_reported(self):
        entry = {"type": "error", "message": "Model not found: opencode/does-not-exist"}
        with self._mock_http(status_entry=entry):
            with self.assertRaises(opencode_correction.OpenCodeError) as ctx:
                opencode_correction.send_instruction("http://127.0.0.1:1", "ses_1", "订正")
        self.assertIn("已经不存在", str(ctx.exception))

    def test_successful_reply_raises_nothing(self):
        messages = [
            {"info": {"id": "msg_u", "role": "user"}, "parts": [{"type": "text", "text": "订正"}]},
            {
                "info": {"id": "msg_a", "role": "assistant", "parentID": "msg_u"},
                "parts": [{"type": "text", "text": "第一步算错了"}],
            },
        ]
        with self._mock_http(messages=messages):
            opencode_correction.send_instruction("http://127.0.0.1:1", "ses_1", "订正")

    def test_sending_uses_the_non_blocking_endpoint(self):
        """同步接口在模型报错时不返回，会把调用方吊死，所以必须走 prompt_async。"""
        seen = []

        def fake(url, **_kwargs):
            seen.append(url)
            if "/prompt_async" in url:
                return 204, {}
            if "/session/status" in url:
                return 200, {"ses_1": {"type": "error", "message": "boom"}}
            return 200, []

        with patch.object(opencode_correction, "_http_json", side_effect=fake):
            with self.assertRaises(opencode_correction.OpenCodeError):
                opencode_correction.send_instruction("http://127.0.0.1:1", "ses_1", "订正")
        self.assertTrue(any("/prompt_async" in url for url in seen))
        self.assertFalse(any(url.endswith("/message") for url in seen))

    def test_sending_with_model_includes_structured_provider_and_model(self):
        captured = []

        def fake(url, **kwargs):
            if "/prompt_async" in url:
                captured.append(kwargs.get("payload"))
                return 204, {}
            if "/message" in url:
                return 200, [
                    {"info": {"id": "msg_u", "role": "user"}, "parts": [{"type": "text", "text": "订正"}]},
                    {
                        "info": {"id": "msg_a", "role": "assistant", "parentID": "msg_u"},
                        "parts": [{"type": "text", "text": "ok"}],
                    },
                ]
            return 200, {}

        with patch.object(opencode_correction, "_http_json", side_effect=fake):
            opencode_correction.send_instruction(
                "http://127.0.0.1:1", "ses_1", "订正", model="opencode/deepseek-v4.1-flash-free"
            )
        self.assertEqual(captured[0]["model"], {"providerID": "opencode", "modelID": "deepseek-v4.1-flash-free"})


class SetupWizardTests(TestCase):
    """AI 助手入口的 OpenCode 五步检测与首次绑定向导接口。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.data_root = Path(self._tmp.name)
        patcher = override_settings(DATA_ROOT=self.data_root)
        patcher.enable()
        self.addCleanup(patcher.disable)

    def test_setup_views_require_localhost_and_header(self):
        self.assertEqual(self.client.get("/api/opencode/setup").status_code, 403)
        self.assertEqual(
            self.client.get("/api/opencode/setup", HTTP_X_QB_REQUEST="1", REMOTE_ADDR="192.168.1.9").status_code, 403
        )

    def test_wizard_full_flow_init_model_verify_and_bind(self):
        def fake_http(url, **_kwargs):
            if "/skill" in url:
                return 200, [{"name": "tiyouju"}, {"name": "tiyouju-onenote-review"}, {"name": "eli5"}]
            return 200, {}

        with (
            patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"),
            patch.object(opencode_correction, "_run_opencode_cli", return_value="1.18.33"),
            patch.object(opencode_correction, "ensure_server", return_value=("http://127.0.0.1:4097", 4097)),
            patch.object(opencode_correction, "_http_json", side_effect=fake_http),
            patch.object(tiyouju_protocol, "ensure_registered", return_value=True),
            patch.object(tiyouju_protocol, "is_registered", return_value=True),
            patch.object(opencode_correction.shutil, "which", return_value=None),
            patch.dict("os.environ", {"LOCALAPPDATA": str(self.data_root)}),
        ):
            r_init = self.client.post("/api/opencode/setup/init", HTTP_X_QB_REQUEST="1")
            self.assertEqual(r_init.status_code, 200)
            self.assertTrue(r_init.json()["setup"]["project_ready"])

            r_model = self.client.post(
                "/api/opencode/setup/model",
                data=json.dumps({"model": "opencode/deepseek-v4.1-flash-free"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
            self.assertEqual(r_model.status_code, 200)
            self.assertEqual(r_model.json()["setup"]["model"], "opencode/deepseek-v4.1-flash-free")
            # Re-check permissions preserved inside opencode.json
            cfg = json.loads((opencode_correction.project_root() / "opencode.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg["share"], "disabled")
            self.assertEqual(cfg["permission"]["webfetch"], "deny")

            r_skill = self.client.post("/api/opencode/setup/verify-skill", HTTP_X_QB_REQUEST="1")
            self.assertEqual(r_skill.status_code, 200)
            self.assertTrue(r_skill.json()["setup"]["skill_verified"])
            self.assertIn("tiyouju", r_skill.json()["setup"]["verified_skills"])

            r_bind = self.client.post("/api/opencode/setup/bind", HTTP_X_QB_REQUEST="1")
            self.assertEqual(r_bind.status_code, 200)
            self.assertTrue(r_bind.json()["setup"]["bound"])

    def test_invalid_model_string_is_rejected(self):
        r = self.client.post(
            "/api/opencode/setup/model",
            data=json.dumps({"model": "bad model string!"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(r.status_code, 400)

    def test_fast_status_preserves_cached_discovered_models_after_refresh(self):
        opencode_correction.ensure_project()
        verbose_dump = (
            "opencode/nemotron-3.5-super-vl-free\n"
            '{"name":"Nemotron 3.5 Super VL Free","providerID":"opencode","capabilities":{"input":{"image":true}},"cost":{"input":0,"output":0}}\n'
            "minimax-cn-coding-plan/MiniMax-M3\n"
            '{"name":"MiniMax M3","providerID":"minimax-cn-coding-plan","capabilities":{"input":{"image":true}},"cost":{"input":0,"output":0}}\n'
        )
        with patch.object(opencode_correction, "_opencode_exe", return_value="C:/bin/opencode.exe"):
            with patch.object(opencode_correction, "_run_opencode_cli", return_value=verbose_dump):
                refreshed = opencode_correction.inspect_setup_status(fast=False)
            self.assertTrue(refreshed["models_refreshed"])
            self.assertIn("minimax-cn-coding-plan/MiniMax-M3", [m["id"] for m in refreshed["vision_models"]])
            self.assertIn("minimax-cn-coding-plan", refreshed["connected_providers"])

            # 后续快速刷新页面时不再重跑 CLI，仍能保留之前发现的可切换模型清单
            with patch.object(opencode_correction, "_run_opencode_cli") as cli_mock:
                cached = opencode_correction.inspect_setup_status(fast=True)
            cli_mock.assert_not_called()
            self.assertIn("minimax-cn-coding-plan/MiniMax-M3", [m["id"] for m in cached["vision_models"]])
            self.assertIn("minimax-cn-coding-plan", cached["connected_providers"])

    def test_webui_model_switch_in_leveldb_syncs_to_project_and_survives_reopen(self):
        root = opencode_correction.ensure_project()
        ldb_dir = root.parent / ".browser-profile" / "edge" / "Default" / "Local Storage" / "leveldb"
        ldb_dir.mkdir(parents=True, exist_ok=True)
        log_file = ldb_dir / "000003.log"

        payload_ds = json.dumps(
            {
                "user": [{"modelID": "deepseek-v4.1-flash-free", "providerID": "opencode", "visibility": "show"}],
                "recent": [{"modelID": "deepseek-v4.1-flash-free", "providerID": "opencode"}],
            }
        ).encode("utf-8")
        log_file.write_bytes(b"prefix_http://127.0.0.1:18768\x00\x01opencode.global.dat:model\x80\x01" + payload_ds)

        status = opencode_correction.inspect_setup_status(fast=True)
        self.assertEqual(status["model"], "opencode/deepseek-v4.1-flash-free")
        self.assertEqual(opencode_correction.read_project_model(), "opencode/deepseek-v4.1-flash-free")

        # 老师在设置页主动切回 MiMo 时，如果浏览器只是写了无关 tab 记录、没换模型，不会被旧记录盖回
        opencode_correction.set_project_model("opencode/mimo-v2.6-flash-free")
        raw_now = log_file.read_bytes()
        log_file.write_bytes(raw_now + b"\x01opencode.window.browser.dat:tabs\x05\x01[]")
        self.assertEqual(opencode_correction.inspect_setup_status(fast=True)["model"], "opencode/mimo-v2.6-flash-free")

        # 若老师在 OpenCode 窗口里再次点选 DeepSeek，日志末尾追加了新的 model 记录，应再次同步为 DeepSeek
        raw_now = log_file.read_bytes()
        log_file.write_bytes(raw_now + b"\x00\x01opencode.global.dat:model\x80\x01" + payload_ds + b"\x01tail")
        self.assertEqual(
            opencode_correction.inspect_setup_status(fast=True)["model"], "opencode/deepseek-v4.1-flash-free"
        )

    def test_ebwebview_leveldb_model_switch_syncs_to_project(self):
        root = opencode_correction.ensure_project()
        ldb_dir = root.parent / ".browser-profile" / "webview" / "EBWebView" / "Default" / "Local Storage" / "leveldb"
        ldb_dir.mkdir(parents=True, exist_ok=True)
        payload = json.dumps({"recent": [{"modelID": "MiniMax-M3", "providerID": "minimax-cn-coding-plan"}]}).encode(
            "utf-8"
        )
        (ldb_dir / "000003.log").write_bytes(b"\x01opencode.global.dat:model\x80\x01" + payload)
        status = opencode_correction.inspect_setup_status(fast=True)
        self.assertEqual(status["model"], "minimax-cn-coding-plan/MiniMax-M3")

    def test_live_session_message_syncs_model_before_browser_flushes_leveldb(self):
        root = opencode_correction.ensure_project()
        opencode_correction._server_state_path(root).write_text(json.dumps({"port": 18768}), encoding="utf-8")
        future_ms = (time.time() + 10.0) * 1000.0

        def fake_http(url, **_kwargs):
            if url.endswith("/message" + opencode_correction._directory_query()):
                return 200, [
                    {
                        "info": {
                            "id": "msg_auto",
                            "role": "user",
                            "time": {"created": future_ms - 500},
                            "model": {"providerID": "opencode", "modelID": "nemotron-3.5-super-vl-free"},
                        },
                        "parts": [{"type": "text", "text": "请使用题有据 Skill 及现有 OneNote 批改指南，读取题目..."}],
                    },
                    {
                        "info": {
                            "id": "msg_user_2",
                            "role": "user",
                            "time": {"created": future_ms},
                            "model": {"providerID": "opencode", "modelID": "deepseek-v4.1-flash-free"},
                        },
                        "parts": [{"type": "text", "text": "按 DeepSeek 再帮我讲解一遍"}],
                    },
                ]
            if "/session" in url:
                return 200, [{"id": "ses_1", "time": {"updated": future_ms}}]
            return 200, {}

        with patch.object(opencode_correction, "_http_json", side_effect=fake_http):
            synced = opencode_correction._sync_live_session_model(root, "http://127.0.0.1:18768")
        self.assertEqual(synced, "opencode/deepseek-v4.1-flash-free")
        self.assertEqual(opencode_correction.read_project_model(), "opencode/deepseek-v4.1-flash-free")


class EndpointTests(TestCase):
    """OneNote 链接回调的本机接口。"""

    def setUp(self):
        self.item = _make_question()

    def test_reports_failure_with_reason(self):
        request = type("R", (), {"method": "POST", "body": json.dumps({"question": "x"}).encode()})()
        with patch.object(
            opencode_correction, "open_or_resume", side_effect=opencode_correction.OpenCodeError("OpenCode 没装")
        ):
            response = opencode_correction.ai_correct_view(request)
        self.assertEqual(response.status_code, 200)
        payload = json.loads(response.content)
        self.assertFalse(payload["ok"])
        self.assertIn("OpenCode 没装", payload["error"])

    def test_requires_question_id(self):
        request = type("R", (), {"method": "POST", "body": b"{}"})()
        response = opencode_correction.ai_correct_view(request)
        self.assertEqual(response.status_code, 400)
