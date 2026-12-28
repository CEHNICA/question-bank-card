"""窗口版启动器与桌面图标工具的离线测试：不联网、不启动真实浏览器或服务。"""

from __future__ import annotations

import ctypes
import io
import itertools
import json
import os
import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import app_window
import create_shortcut
import exit_dialog
import onenote_hotkeys


class DirectSplash:
    """测试用启动画面：直接在当前线程执行。"""

    def __init__(self):
        self.messages = []

    def say(self, text):
        self.messages.append(text)

    def run(self, work):
        return work(self)


def _record(slot, sequence):
    """按剧本返回 IsWindow 的答案，同时记住上一次答案，供桩函数判断。"""
    value = next(sequence, False)
    slot[0] = value
    return value


class OneNotePageHotkeyTests(unittest.TestCase):
    def test_decide_only_switches_inside_onenote_with_ctrl_alt(self):
        decide = onenote_hotkeys.OneNotePageHotkeys.decide
        self.assertEqual(decide(onenote_hotkeys.VK_UP, True, True, "ONENOTE.EXE"), "prev")
        self.assertEqual(decide(onenote_hotkeys.VK_DOWN, True, True, "onenote.exe"), "next")
        self.assertIsNone(decide(onenote_hotkeys.VK_UP, False, True, "onenote.exe"))
        self.assertIsNone(decide(onenote_hotkeys.VK_UP, True, False, "onenote.exe"))
        self.assertIsNone(decide(onenote_hotkeys.VK_UP, True, True, "chrome.exe"))
        self.assertIsNone(decide(0x25, True, True, "onenote.exe"))

    def test_start_is_a_noop_off_windows(self):
        with patch.object(onenote_hotkeys.os, "name", "posix"):
            self.assertFalse(onenote_hotkeys.OneNotePageHotkeys().start())

    def test_send_page_key_releases_alt_before_sending_the_page_key(self):
        hotkeys = onenote_hotkeys.OneNotePageHotkeys()
        user32 = Mock()
        user32.GetAsyncKeyState.side_effect = lambda vk: (
            0x8000 if vk in (onenote_hotkeys.VK_CONTROL, onenote_hotkeys.VK_MENU) else 0
        )
        user32.SendInput.return_value = 1
        hotkeys._user32 = user32
        hotkeys._kernel32 = Mock()
        hotkeys._send_page_key("next")
        self.assertEqual(user32.SendInput.call_count, 3)
        first = user32.SendInput.call_args_list[0].args[1]
        self.assertEqual(
            (first[0].u.ki.wVk, first[0].u.ki.dwFlags), (onenote_hotkeys.VK_MENU, onenote_hotkeys.KEYEVENTF_KEYUP)
        )
        second = user32.SendInput.call_args_list[1].args[1]
        self.assertEqual(
            [(item.u.ki.wVk, item.u.ki.dwFlags) for item in second],
            [(onenote_hotkeys.VK_NEXT, 0), (onenote_hotkeys.VK_NEXT, onenote_hotkeys.KEYEVENTF_KEYUP)],
        )
        third = user32.SendInput.call_args_list[2].args[1]
        self.assertEqual((third[0].u.ki.wVk, third[0].u.ki.dwFlags), (onenote_hotkeys.VK_MENU, 0))


class OwnWindowFullscreenTests(unittest.TestCase):
    def test_fullscreen_state_tracks_toggles_when_creation_option_stays_false(self):
        # pywebview 的 fullscreen 是创建参数；WinForms 切换时不更新它。
        window = SimpleNamespace(fullscreen=False, toggle_fullscreen=Mock())
        api = app_window._OwnWindowApi()
        api.bind(window)

        for expected in (True, False, True, False):
            self.assertEqual(api.toggle_fullscreen(), expected)
            self.assertEqual(api.is_fullscreen(), expected)
            self.assertFalse(window.fullscreen)
        self.assertEqual(window.toggle_fullscreen.call_count, 4)

    def test_initially_fullscreen_window_exits_then_enters(self):
        window = SimpleNamespace(fullscreen=True, toggle_fullscreen=Mock())
        api = app_window._OwnWindowApi()
        api.bind(window)

        self.assertTrue(api.is_fullscreen())
        self.assertFalse(api.toggle_fullscreen())
        self.assertFalse(api.is_fullscreen())
        self.assertTrue(api.toggle_fullscreen())
        self.assertTrue(api.is_fullscreen())

    def test_failed_toggle_keeps_previous_state(self):
        window = SimpleNamespace(fullscreen=False, toggle_fullscreen=Mock(side_effect=RuntimeError("切换失败")))
        api = app_window._OwnWindowApi()
        api.bind(window)

        with self.assertRaisesRegex(RuntimeError, "切换失败"):
            api.toggle_fullscreen()
        self.assertFalse(api.is_fullscreen())

    def test_read_clipboard_image_returns_png_data_url(self):
        from PIL import Image

        api = app_window._OwnWindowApi()
        with patch("PIL.ImageGrab.grabclipboard", return_value=Image.new("RGB", (8, 6), "white")):
            result = api.read_clipboard_image()

        self.assertTrue(result["ok"])
        self.assertTrue(result["data_url"].startswith("data:image/png;base64,"))
        self.assertEqual((result["width"], result["height"]), (8, 6))
        self.assertTrue(result["name"].startswith("剪贴板截图-"))
        self.assertTrue(result["name"].endswith(".png"))

    def test_read_clipboard_image_reports_empty_instead_of_guessing(self):
        api = app_window._OwnWindowApi()
        with patch("PIL.ImageGrab.grabclipboard", return_value=None):
            result = api.read_clipboard_image()
        self.assertEqual(result, {"ok": False, "empty": True})

    def test_read_clipboard_image_is_not_exposed_to_external_pages(self):
        api = app_window._OwnWindowApi()
        api.bind(
            SimpleNamespace(fullscreen=False, toggle_fullscreen=Mock(), get_current_url=lambda: "https://example.com/")
        )
        with patch("PIL.ImageGrab.grabclipboard") as grab:
            result = api.read_clipboard_image()
        self.assertEqual(result, {"ok": False})
        grab.assert_not_called()

    def test_capture_window_screenshot_returns_png_data_url_for_own_window(self):
        from PIL import Image

        api = app_window._OwnWindowApi()
        api.bind(
            SimpleNamespace(
                fullscreen=False,
                toggle_fullscreen=Mock(),
                get_current_url=lambda: "http://127.0.0.1:8765/eagle",
            )
        )
        with (
            patch.object(app_window, "_user32", return_value=object()),
            patch.object(app_window, "_own_window_hwnd", return_value=12345),
            patch.object(app_window, "_window_client_bbox", return_value=(10, 20, 810, 620)),
            patch("PIL.ImageGrab.grab", return_value=Image.new("RGB", (800, 600), "white")) as grab,
        ):
            result = api.capture_window_screenshot()
        self.assertTrue(result["ok"])
        self.assertTrue(result["data_url"].startswith("data:image/png;base64,"))
        self.assertEqual((result["width"], result["height"]), (800, 600))
        self.assertTrue(result["name"].startswith("界面截图-"))
        grab.assert_called_once_with(bbox=(10, 20, 810, 620), all_screens=True)

    def test_capture_window_screenshot_blocks_external_origin(self):
        api = app_window._OwnWindowApi()
        api.bind(
            SimpleNamespace(fullscreen=False, toggle_fullscreen=Mock(), get_current_url=lambda: "https://example.com/")
        )
        with patch("PIL.ImageGrab.grab") as grab:
            result = api.capture_window_screenshot()
        self.assertEqual(result, {"ok": False, "reason": "forbidden_origin"})
        grab.assert_not_called()


class ProtocolUriTests(unittest.TestCase):
    def test_copy_locator_does_not_bring_the_app_forward(self):
        with (
            patch("core.tiyouju_protocol.ensure_registered"),
            patch(
                "core.tiyouju_protocol.dispatch_protocol_action",
                return_value={"action": "copy_locator", "q": "abc"},
            ),
            patch.object(app_window.launcher, "_running_instance") as running,
            patch.object(app_window, "_focus_running_window") as focus,
        ):
            self.assertEqual(app_window._handle_protocol_uri("tiyouju://copy/abc"), 0)
        focus.assert_not_called()
        running.assert_not_called()


class CredentialTests(unittest.TestCase):
    def setUp(self):
        patcher = patch.dict(os.environ, {"MINERU_TOKEN": "", "MINIMAX_API_KEY": ""})
        patcher.start()
        self.addCleanup(patcher.stop)
        preferences = patch.object(
            app_window.launcher,
            "_model_preferences",
            return_value={"primary_engine": "minimax_m3", "checker_engine": "auto", "arbiter_engine": "primary"},
        )
        preferences.start()
        self.addCleanup(preferences.stop)

    def test_ready_needs_both_services_even_if_skipped(self):
        self.assertFalse(app_window.credentials_ready({"mineru_token": "", "minimax_key": ""}))
        self.assertTrue(app_window.credentials_ready({"mineru_token": "m", "minimax_key": "k"}))
        self.assertFalse(app_window.credentials_ready({"mineru_token": "m"}))
        self.assertFalse(app_window.credentials_ready({"minimax_key": "k"}))

    def test_invalid_saved_token_goes_to_console(self):
        with (
            patch.object(app_window, "load_credentials", return_value={"mineru_token": "bad", "minimax_key": "k"}),
            patch.object(app_window.launcher, "_mineru_token_validity", return_value=False),
        ):
            with self.assertRaises(app_window.NeedsConsole):
                app_window.resolve_credentials_quietly()

    def test_invalid_environment_token_falls_back_to_saved(self):
        validity = {"env-bad": False, "saved-good": True}
        with (
            patch.dict(os.environ, {"MINERU_TOKEN": "Bearer env-bad"}),
            patch.object(
                app_window, "load_credentials", return_value={"mineru_token": "saved-good", "minimax_key": "k\\_1"}
            ),
            patch.object(app_window.launcher, "_mineru_token_validity", side_effect=lambda t: validity[t]),
        ):
            self.assertEqual(app_window.resolve_credentials_quietly(), (["saved-good"], ["k_1"]))

    def test_offline_check_does_not_block_start(self):
        with (
            patch.object(app_window, "load_credentials", return_value={"mineru_token": "tok", "minimax_key": "k"}),
            patch.object(app_window.launcher, "_mineru_token_validity", return_value=None),
        ):
            self.assertEqual(app_window.resolve_credentials_quietly(), (["tok"], ["k"]))

    def test_invalid_saved_mineru_account_is_isolated_without_echoing_the_token(self):
        saved = {
            "mineru_token": "good-one",
            "mineru_tokens": ["good-one", "private-bad-token"],
            "minimax_key": "k",
            "minimax_keys": ["k"],
        }
        with (
            patch.object(app_window, "load_credentials", return_value=saved),
            patch.object(app_window.launcher, "_mineru_token_validity", side_effect=[True, False]),
        ):
            self.assertEqual(app_window.resolve_credentials_quietly(), (["good-one"], ["k"]))

    def test_all_invalid_saved_mineru_accounts_require_reconfiguration_without_echo(self):
        saved = {
            "mineru_token": "private-bad-one",
            "mineru_tokens": ["private-bad-one", "private-bad-two"],
            "minimax_key": "k",
        }
        with (
            patch.object(app_window, "load_credentials", return_value=saved),
            patch.object(app_window.launcher, "_mineru_token_validity", return_value=False),
        ):
            with self.assertRaises(app_window.NeedsConsole) as caught:
                app_window.resolve_credentials_quietly()
        self.assertIn("均未通过", str(caught.exception))
        self.assertNotIn("private-bad", str(caught.exception))

    def test_minimax_only_in_environment_is_not_used_silently(self):
        with (
            patch.dict(os.environ, {"MINIMAX_API_KEY": "env-key"}),
            patch.object(app_window, "load_credentials", return_value={"mineru_token": "tok"}),
        ):
            self.assertFalse(app_window.credentials_ready())

    def test_siliconflow_only_saved_credentials_work_when_it_is_primary(self):
        preferences = {"primary_engine": "siliconflow_qwen3", "checker_engine": "auto", "arbiter_engine": "primary"}
        saved = {"mineru_token": "tok", "minimax_key": "", "siliconflow_key": "sf"}
        self.assertTrue(app_window.credentials_ready(saved, preferences))

    def test_quiet_credential_pools_include_all_answer_services(self):
        with patch.object(app_window, "load_credentials", return_value={"doubao_key": "ark-test-key"}):
            pools = app_window.credential_pools_quietly()
        self.assertEqual(pools.get("doubao"), ["ark-test-key"])
        self.assertTrue(set(app_window.provider_catalog.ALL_SERVICES).issubset(pools))


class WindowTests(unittest.TestCase):
    def test_edge_is_preferred_and_profile_stays_outside_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            edge = base / "x86" / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            chrome = base / "pf" / "Google" / "Chrome" / "Application" / "chrome.exe"
            for exe in (edge, chrome):
                exe.parent.mkdir(parents=True)
                exe.write_bytes(b"")
            env = {
                "PROGRAMFILES(X86)": str(base / "x86"),
                "PROGRAMFILES": str(base / "pf"),
                "LOCALAPPDATA": str(base / "local"),
            }
            with patch.dict(os.environ, env), patch.object(app_window, "_registry_app_paths", return_value=[]):
                self.assertEqual(app_window.browser_candidates(), [edge, chrome])
                profile = app_window.window_profile()
            self.assertTrue(str(profile).startswith(str(base / "local")))
            self.assertNotIn(str(app_window.ROOT), str(profile))
            state = json.loads((profile / "Local State").read_text(encoding="utf-8"))
            self.assertIs(state["background_mode"]["enabled"], False)
            command = app_window.window_command(edge, "http://127.0.0.1:8768", profile)
            self.assertIn("--app=http://127.0.0.1:8768", command)
            self.assertIn(f"--user-data-dir={profile}", command)
            self.assertIn("--profile-directory=Default", command)
            # 1.25.90：窗口改成普通浏览器窗口 —— 老师要的是标题栏上那三个按钮
            # （最小化 / 最大化 / 关闭）和能拖边框改大小。--kiosk 整屏无边框，两个都做不到。
            # 也不再传 --start-maximized / --window-size：这款 Edge 的 app 窗口会忽略它们。
            self.assertNotIn("--kiosk", command)
            self.assertNotIn("--start-maximized", command)
            self.assertFalse(any(entry.startswith("--window-size") for entry in command))
            preferences = json.loads((profile / "Default" / "Preferences").read_text(encoding="utf-8"))
            self.assertIs(preferences["credentials_enable_service"], False)
            self.assertIs(preferences["credentials_enable_autosignin"], False)

    def test_the_page_does_not_draw_its_own_window_buttons(self):
        # 1.26.3：宿主窗口是普通的浏览器窗口，标题栏自带最小化 / 最大化 / 关闭。
        # 页面再画一套就是两套并排 —— 老师会不知道该点哪一个（1.25.90 删掉页面按钮
        # 就是这个理由，1.26.0～1.26.2 又加回来，1.26.3 彻底撤掉）。
        index = (app_window.ROOT / "frontend" / "index.html").read_text(encoding="utf-8")
        library = (app_window.ROOT / "frontend" / "library.html").read_text(encoding="utf-8")
        for name, page in (("index", index), ("library", library)):
            self.assertNotIn("windowControls", page, f"{name}.html 不该再有页面自绘的窗口按钮")
            self.assertNotIn("windowClose", page)
            self.assertNotIn("windowMinimize", page)
            self.assertNotIn("windowMaximize", page)
        script = (app_window.ROOT / "frontend" / "browser-interactions.js").read_text(encoding="utf-8")
        self.assertNotIn("/api/window/", script, "页面不该再向启动器要窗口动作")
        styles = (app_window.ROOT / "frontend" / "styles.css").read_text(encoding="utf-8")
        self.assertNotIn(".window-button", styles)

    def test_opening_the_window_starts_the_thread_that_watches_window_controls(self):
        with tempfile.TemporaryDirectory() as tmp:
            browser = Path(tmp) / "msedge.exe"
            browser.parent.mkdir(parents=True, exist_ok=True)
            browser.write_bytes(b"")
            with (
                patch.object(app_window, "browser_candidates", return_value=[browser]),
                patch.object(app_window, "window_profile", return_value=Path(tmp) / "profile"),
                patch.object(app_window.subprocess, "Popen", return_value=Mock()) as popen,
                patch.object(app_window.threading, "Thread") as thread,
            ):
                app_window.open_window("http://127.0.0.1:8768")
            self.assertEqual(popen.call_args.args[0][1], "--app=http://127.0.0.1:8768")
            # 少了这个线程，页面右上角那两个按钮点了没反应，窗口就关不掉了。
            self.assertEqual(thread.call_args.kwargs["target"], app_window.watch_window)

    def test_the_app_window_is_picked_by_title_not_by_size(self):
        # 这些浏览器进程同时还开着「无法更新 Microsoft Edge」之类的小气泡窗、
        # 加载期的空白窗口，甚至还有一个比题有据窗口还大的临时窗口（上一次运行没
        # 退干净时会留下）。按面积取最大的，早就因此挑中过错的窗口：那个窗口随后
        # 自己消失，程序就以为用户已经关了窗，当场停服务退出去，把真正开着、又连着
        # 一个死服务的题有据窗口留在屏幕上 —— 老师看到的就是「点了退出反而白屏」。
        # 标题才靠得住：题有据窗口的标题永远带「题有据」三个字。
        with tempfile.TemporaryDirectory() as tmp:
            import ctypes

            profile = Path(tmp)
            # 气泡窗小、临时窗大、题有据窗口居中：只有标题能把后两者分开。
            windows = {
                1234: ("", (0, 0, 506, 202)),
                5678: ("", (0, 0, 1024, 700)),
                9012: ("题有据 · 逐题核对", (0, 0, 1440, 900)),
                3456: ("", (0, 0, 1600, 1000)),
            }

            class FakeRect(ctypes.Structure):
                _fields_ = [
                    ("left", ctypes.c_long),
                    ("top", ctypes.c_long),
                    ("right", ctypes.c_long),
                    ("bottom", ctypes.c_long),
                ]

            class FakeUser32:
                def IsWindowVisible(self, handle):
                    return handle in windows

                def GetWindowThreadProcessId(self, handle, byref):
                    byref._obj.value = 7
                    return 1

                def GetWindowRect(self, handle, byref):
                    left, top, right, bottom = windows[handle][1]
                    byref._obj.left, byref._obj.top = left, top
                    byref._obj.right, byref._obj.bottom = right, bottom
                    return True

                def GetWindowTextLengthW(self, handle):
                    return len(windows[handle][0])

                def GetWindowTextW(self, handle, buffer, _limit):
                    buffer.value = windows[handle][0]

                def EnumWindows(self, callback, _):
                    # 真实的 EnumWindows 在回调返回 False 时就停。
                    for handle in windows:
                        if not callback(handle, 0):
                            break
                    return True

            fake = FakeUser32()
            with patch.object(app_window, "_browser_pids", return_value={7}):
                self.assertEqual(
                    app_window._app_window(fake, profile), 9012, "按面积取会挑中那个 1600x1000 的空白临时窗"
                )
                # 只认标题时，那个空白窗不算数：宁可等题有据窗口真正出现。
                self.assertEqual(app_window._app_window(fake, profile, require_title=True), 9012)
                # 题目窗口还没加载出标题（标题是网页给的），此时只认标题就找不到 ——
                # 这正是要等的那个阶段，而不是随便抓一个窗口回来。
                del windows[9012]
                self.assertEqual(app_window._app_window(fake, profile, require_title=True), 0)

    def test_the_window_handle_is_cached_instead_of_being_looked_up_every_round(self):
        # 定位一次窗口要起一个 PowerShell 去查进程号，冷启动三五百毫秒。句柄明明
        # 还有效却每一轮都重新定位，守护线程自己就被拖垮了。
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            alive = [False]  # 上一次 IsWindow 的答案
            found = []
            looked_up_while_alive = []
            # 窗口先活十轮再失效：这十轮里如果每轮都重新定位，就是一秒一轮的老毛病。
            alive_sequence = iter([True] * 10 + [False])
            fake_user32 = Mock()
            fake_user32.IsIconic.return_value = False
            fake_user32.IsWindow.side_effect = lambda hwnd: _record(alive, alive_sequence)

            def fake_app_window(user32, profile, **_options):
                if alive[0]:
                    looked_up_while_alive.append(1)
                found.append(1)
                return 4242 if len(found) <= 2 else 0

            clock = itertools.count(0, 1)
            with (
                patch.object(app_window.launcher, "DATA_ROOT", root),
                patch.object(app_window, "_user32", return_value=fake_user32),
                patch.object(app_window, "_app_window", side_effect=fake_app_window),
                patch.object(app_window.time, "sleep") as sleep,
                patch.object(app_window.time, "monotonic", side_effect=lambda: next(clock)),
            ):
                app_window.watch_window(root)

            self.assertEqual(looked_up_while_alive, [], "句柄还有效时不该重新定位")
            # 存下来的句柄每轮都要先问它还活着，而不是直接重新定位。
            self.assertGreaterEqual(fake_user32.IsWindow.call_count, 10)
            self.assertTrue(sleep.call_args_list, "总得让出时间片")

    def test_the_window_is_not_looked_up_every_round_while_it_has_not_appeared(self):
        # 定位一次窗口要起一个 PowerShell 去查进程号，冷启动实测三五百毫秒，比 100ms
        # 的轮询还贵。窗口还没出现时每一轮都去查，守护线程自己就被拖垮了 —— 老师点
        # 一下最小化，还得先等这些 PowerShell 排完队。
        fake_user32 = Mock()
        fake_user32.IsWindow.return_value = False
        lookup = Mock(return_value=0)
        clock = [0.0]

        def advance(seconds):
            clock[0] += seconds

        with (
            patch.object(app_window, "_user32", Mock(return_value=fake_user32)),
            patch.object(app_window, "_app_window", lookup),
            patch.object(app_window, "_WINDOW_GRACE", 3.0),
            patch.object(app_window, "_WINDOW_LOOKUP_BACKOFF", 1.0),
            patch.object(app_window.time, "monotonic", lambda: clock[0]),
            patch.object(app_window.time, "sleep", Mock(side_effect=advance)),
        ):
            app_window.watch_window(Path("profile"), interval=0.1)
        # 3 秒宽限、1 秒退避 → 最多查四次。每一轮都查的话是三十一次。
        self.assertLessEqual(lookup.call_count, 5, "窗口还没出现时，不该每一轮都去重新定位一次")
        self.assertGreaterEqual(lookup.call_count, 3, "宽限期内还是要隔一会儿就找一次，别彻底不找")

    def test_the_window_is_looked_up_again_once_it_is_gone(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            alive = iter([True, False, True, False])
            handles_used = []
            handles = iter([111, 222])
            fake_user32 = Mock()
            fake_user32.IsWindow.side_effect = lambda hwnd: next(alive, False)
            clock = itertools.count(0, 1)
            with (
                patch.object(app_window.launcher, "DATA_ROOT", root),
                patch.object(app_window, "_user32", return_value=fake_user32),
                patch.object(
                    app_window,
                    "_app_window",
                    side_effect=lambda u, p, **kw: handles_used.append(next(handles, 0)) or handles_used[-1],
                ),
                patch.object(app_window.time, "sleep"),
                patch.object(app_window.time, "monotonic", side_effect=lambda: next(clock)),
            ):
                app_window.watch_window(root)

            # 句柄还有效时不找；失效后重新定位（111 -> 222），之后再失效就等宽限期收工。
            self.assertEqual([h for h in handles_used if h], [111, 222])

    def test_password_preferences_change_only_the_dedicated_profile_settings(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            profile = root / "app-profile"
            preferences = profile / "Default" / "Preferences"
            preferences.parent.mkdir(parents=True)
            original = {
                "credentials_enable_service": True,
                "credentials_enable_autosignin": True,
                "appearance": {"theme": "custom"},
                "profile": {"name": "题有据", "exit_type": "Normal"},
            }
            preferences.write_text(json.dumps(original), encoding="utf-8")
            ordinary = root / "ordinary-browser" / "Default" / "Preferences"
            ordinary.parent.mkdir(parents=True)
            ordinary.write_text(json.dumps(original), encoding="utf-8")
            ordinary_bytes = ordinary.read_bytes()
            unrelated = [profile / "Default" / "Login Data", profile / "Default" / "Cookies", root / "credentials.dat"]
            for target in unrelated:
                target.write_bytes(b"never-read-or-change-this-test-fixture")
            actual_read = Path.read_text
            reads = []

            def read_only_preferences(target, *args, **kwargs):
                reads.append(target)
                self.assertEqual(target, preferences)
                return actual_read(target, *args, **kwargs)

            with patch.object(Path, "read_text", read_only_preferences):
                self.assertTrue(app_window._disable_profile_password_saving(profile))
            self.assertEqual(reads, [preferences])
            expected = dict(original, credentials_enable_service=False, credentials_enable_autosignin=False)
            expected["session"] = {"restore_on_startup": 5}
            self.assertEqual(json.loads(preferences.read_text(encoding="utf-8")), expected)
            self.assertEqual(ordinary.read_bytes(), ordinary_bytes)
            for target in unrelated:
                self.assertEqual(target.read_bytes(), b"never-read-or-change-this-test-fixture")
            self.assertEqual(list(preferences.parent.glob(".password-preferences-*")), [])
            with patch.object(app_window.os, "replace") as replace:
                self.assertTrue(app_window._disable_profile_password_saving(profile))
                replace.assert_not_called()

    def test_invalid_password_preferences_are_preserved_without_content_in_logs(self):
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp)
            preferences = profile / "Default" / "Preferences"
            preferences.parent.mkdir()
            original = b'{"unrelated-private-test-value": invalid JSON'
            preferences.write_bytes(original)
            output = io.StringIO()
            with patch("sys.stdout", output):
                self.assertFalse(app_window._disable_profile_password_saving(profile))
            self.assertEqual(preferences.read_bytes(), original)
            self.assertNotIn("private-test-value", output.getvalue())
            self.assertEqual(list(preferences.parent.glob(".password-preferences-*")), [])

    def test_failed_password_preferences_replace_preserves_original_and_removes_temp(self):
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp)
            preferences = profile / "Default" / "Preferences"
            preferences.parent.mkdir()
            original = b'{"credentials_enable_service":true,"appearance":{"theme":"custom"}}'
            preferences.write_bytes(original)
            output = io.StringIO()
            with (
                patch.object(app_window.os, "replace", side_effect=OSError("private failure detail")),
                patch("sys.stdout", output),
            ):
                self.assertFalse(app_window._disable_profile_password_saving(profile))
            self.assertEqual(preferences.read_bytes(), original)
            self.assertNotIn("private failure detail", output.getvalue())
            self.assertEqual(list(preferences.parent.glob(".password-preferences-*")), [])

    def test_no_browser_falls_back_to_default_browser(self):
        with (
            patch.object(app_window, "browser_candidates", return_value=[]),
            patch.object(app_window.webbrowser, "open_new_tab") as opened,
        ):
            self.assertIsNone(app_window.open_window("http://127.0.0.1:8768"))
        opened.assert_called_once_with("http://127.0.0.1:8768")


class MainFlowTests(unittest.TestCase):
    def patches(self, **extra):
        base = {
            "os": SimpleNamespace(name="nt", environ=os.environ),
            "sys": SimpleNamespace(version_info=(3, 12, 0)),
            "_log_stream": Mock(return_value=io.StringIO()),
            "_set_app_id": Mock(),
            "_message": Mock(),
        }
        base.update(extra)
        return [patch.object(app_window, name, value) for name, value in base.items()]

    def run_patched(self, patchers, launcher_patches, arguments=None):
        started = []
        for item in patchers + [patch.object(app_window.launcher, n, v) for n, v in launcher_patches.items()]:
            started.append(item)
            item.start()
        try:
            return app_window.main(arguments)
        finally:
            for item in reversed(started):
                item.stop()

    def test_running_instance_focuses_the_existing_window(self):
        # 1.25.42：已经在运行时先把现有窗口切到前面，不再叠一个新窗口。
        prepare = Mock()
        opened = Mock()
        focused = Mock(return_value=True)
        result = self.run_patched(
            self.patches(focus_existing_window=focused, open_window=opened),
            {"_running_instance": Mock(return_value="http://127.0.0.1:8768"), "_prepare": prepare},
        )
        self.assertEqual(result, 0)
        focused.assert_called_once_with()
        opened.assert_not_called()
        prepare.assert_not_called()

    def test_running_instance_does_not_open_a_second_window(self):
        # 服务还在、一时没找到窗口：不再另开一扇。两扇窗口正是「关掉一个、另一个变空」的来源。
        prepare = Mock()
        opened = Mock()
        owned = Mock()
        message = Mock()
        result = self.run_patched(
            self.patches(
                open_window=opened,
                run_own_window=owned,
                _message=message,
                focus_existing_window=Mock(return_value=False),
                _FOCUS_RETRY_SECONDS=0,
            ),
            {"_running_instance": Mock(return_value="http://127.0.0.1:8768"), "_prepare": prepare},
        )
        self.assertEqual(result, 0)
        opened.assert_not_called()
        owned.assert_not_called()
        prepare.assert_not_called()
        message.assert_called_once()

    def test_the_app_opens_its_own_window_instead_of_edge(self):
        created = {}

        class Shown:
            def __iadd__(self, handler):
                created["shown"] = handler
                return self

        class Loaded:
            def __iadd__(self, handler):
                created["loaded"] = handler
                return self

        class FakeWindow:
            class Closing:
                def __iadd__(self, handler):
                    created["closing"] = handler
                    return self

            events = types.SimpleNamespace(shown=Shown(), closing=Closing(), loaded=Loaded())

        def create_window(title, url, **kwargs):
            created["title"] = title
            created["url"] = url
            created["window"] = kwargs
            return FakeWindow()

        def start(**kwargs):
            created["start"] = kwargs

        fake = types.ModuleType("webview")
        fake.create_window = create_window
        fake.start = start
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.dict(sys.modules, {"webview": fake}),
            patch.object(app_window, "_own_window_storage", return_value=Path(tmp)),
            patch.object(app_window, "OneNotePageHotkeys") as hotkeys,
        ):
            app_window.run_own_window("http://127.0.0.1:9/eagle")
        hotkeys.return_value.start.assert_called_once_with()
        hotkeys.return_value.stop.assert_called_once_with()
        self.assertEqual(created["title"], "题有据")
        self.assertEqual(created["url"], "http://127.0.0.1:9/eagle")
        self.assertTrue(created["window"]["text_select"])
        self.assertIsNotNone(created["window"].get("js_api"))
        self.assertEqual(created["start"]["gui"], "edgechromium")
        self.assertIs(created["start"]["private_mode"], False)
        self.assertEqual(created["start"]["storage_path"], tmp)
        self.assertTrue(callable(created["shown"]))
        self.assertTrue(callable(created["loaded"]))
        self.assertTrue(callable(created["closing"]))
        with patch.object(exit_dialog, "confirm_exit", return_value=False) as confirm:
            self.assertFalse(created["closing"]())
            confirm.assert_called_once_with(None)

        api = created["window"]["js_api"]
        self.assertFalse(api.is_fullscreen())
        window_calls: list[str] = []

        class _FakeFullscreenWindow:
            fullscreen = False

            def toggle_fullscreen(self):
                self.fullscreen = not self.fullscreen
                window_calls.append("toggle")

        api.bind(_FakeFullscreenWindow())
        self.assertTrue(api.toggle_fullscreen())
        self.assertTrue(api.is_fullscreen())
        self.assertFalse(api.toggle_fullscreen())
        self.assertEqual(window_calls, ["toggle", "toggle"])

    def test_the_own_window_never_starts_larger_than_the_work_area(self):
        # 960×640 的兜底在小屏、高缩放的本子上比工作区还大：一开窗底边就钻到任务栏
        # 下面去了。窗口宁可小一点，也不能超出。
        created = {}

        class _Sink:
            def __iadd__(self, handler):
                return self

        class Events:
            shown = _Sink()
            closing = _Sink()
            loaded = _Sink()

        class FakeWindow:
            events = Events()

        def create_window(title, url, **kwargs):
            created["window"] = kwargs
            return FakeWindow()

        fake = types.ModuleType("webview")
        fake.create_window = create_window
        fake.start = lambda **kwargs: None
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.dict(sys.modules, {"webview": fake}),
            patch.object(app_window, "_own_window_storage", return_value=Path(tmp)),
            patch.object(app_window, "_work_area_logical_size", return_value=(1040, 620)),
            patch.object(app_window, "OneNotePageHotkeys"),
        ):
            app_window.run_own_window("http://127.0.0.1:9/eagle")
        self.assertLessEqual(created["window"]["width"], 1040)
        self.assertLessEqual(created["window"]["height"], 620)

    def test_fullscreen_toggle_covers_the_taskbar_then_restores_the_work_area(self):
        # F11 要真的盖住任务栏：进全屏按整块屏幕铺并临时置顶；退出时摘掉置顶，
        # 再收进工作区（底栏和菜单不能被任务栏压住）。
        api = app_window._OwnWindowApi()
        api.bind(SimpleNamespace(fullscreen=False, toggle_fullscreen=Mock()))
        user32 = Mock()
        with (
            patch.object(app_window, "_user32", return_value=user32),
            patch.object(app_window, "_own_window_hwnd", return_value=4242),
            patch.object(app_window, "_monitor_full_bounds", return_value=(0, 0, 1920, 1080)),
            patch.object(app_window, "_clamp_own_window_to_work_area") as clamp,
        ):
            self.assertTrue(api.toggle_fullscreen())
            clamp.assert_not_called()
            # 进全屏后窗口是最大化的，SetWindowPos 改不动它 —— 先退出最大化。
            user32.ShowWindow.assert_called_once_with(4242, app_window._SW_RESTORE)
            user32.SetWindowPos.assert_called_once()
            args = user32.SetWindowPos.call_args.args
            self.assertEqual(args[0], 4242)
            self.assertEqual(args[1].value, ctypes.c_void_p(-1).value, "置顶要用 c_void_p(-1)，传 int -1 会被截断")
            self.assertEqual(args[2:], (0, 0, 1920, 1080, app_window._SWP_SHOWWINDOW))
            user32.SetWindowPos.reset_mock()
            user32.ShowWindow.reset_mock()
            self.assertFalse(api.toggle_fullscreen())
            user32.SetWindowPos.assert_called_once()
            args = user32.SetWindowPos.call_args.args
            self.assertEqual(args[0], 4242)
            self.assertEqual(args[1].value, ctypes.c_void_p(-2).value)
            self.assertEqual(
                args[2:], (0, 0, 0, 0, app_window._SWP_NOMOVE | app_window._SWP_NOSIZE | app_window._SWP_NOACTIVATE)
            )
            clamp.assert_called_once_with(user32, 4242, ignore_zoomed=True)
            user32.ShowWindow.assert_not_called()

    def test_allow_other_app_foreground_releases_topmost_for_a_moment(self):
        # 全屏置顶会盖住 OneNote；打开 OneNote 前必须让出前台。
        api = app_window._OwnWindowApi()
        api.bind(SimpleNamespace(fullscreen=True, toggle_fullscreen=Mock()))
        api._fullscreen = True
        api._fullscreen_topmost = True
        user32 = Mock()
        with (
            patch.object(app_window, "_user32", return_value=user32),
            patch.object(app_window, "_own_window_hwnd", return_value=4242),
            patch.object(app_window, "_set_window_topmost") as topmost,
        ):
            self.assertTrue(api.allow_other_app_foreground())
        topmost.assert_called_once_with(user32, 4242, False)
        self.assertFalse(api._fullscreen_topmost)
        self.assertGreater(api._topmost_release_until, 0)

    def test_clamp_pulls_a_window_that_hangs_below_the_taskbar_back_up(self):
        class FakeUser32:
            def __init__(self, zoomed=False):
                self.zoomed = zoomed
                self.moved = None

            def IsZoomed(self, hwnd):
                return self.zoomed

            def GetWindowRect(self, hwnd, byref):
                byref._obj.left, byref._obj.top = 100, 60
                byref._obj.right, byref._obj.bottom = 1540, 1160
                return True

            def SetWindowPos(self, hwnd, after, x, y, width, height, flags):
                self.moved = (x, y, width, height)
                return True

        with patch.object(app_window, "_monitor_work_area", return_value=(0, 0, 1920, 1032)):
            maximized = FakeUser32(zoomed=True)
            app_window._clamp_own_window_to_work_area(maximized, 7)
            self.assertIsNone(maximized.moved, "最大化的窗口是系统和用户的选择，平时不动它")

            normal = FakeUser32()
            app_window._clamp_own_window_to_work_area(normal, 7)
            self.assertEqual(normal.moved, (100, 0, 1440, 1032))

            fullscreen = FakeUser32(zoomed=True)
            app_window._clamp_own_window_to_work_area(fullscreen, 7, ignore_zoomed=True)
            self.assertEqual(fullscreen.moved, (100, 0, 1440, 1032), "软件全屏退出后也得回到工作区里")

    def test_clamp_uses_the_monitor_the_window_is_on(self):
        # 主屏 1920×1032、第二块屏在右边并且任务栏在工作区里：按主屏算就会把窗口
        # 拉回主屏，老师一拖就发现窗口自己跳走了。
        class FakeUser32:
            def __init__(self):
                self.moved = None

            def IsZoomed(self, hwnd):
                return False

            def GetWindowRect(self, hwnd, byref):
                byref._obj.left, byref._obj.top = 2000, 20
                byref._obj.right, byref._obj.bottom = 3400, 1200
                return True

            def SetWindowPos(self, hwnd, after, x, y, width, height, flags):
                self.moved = (x, y, width, height)
                return True

        user32 = FakeUser32()
        with patch.object(app_window, "_monitor_work_area", return_value=(1920, 0, 3840, 1000)):
            app_window._clamp_own_window_to_work_area(user32, 7)
        self.assertEqual(user32.moved, (2000, 0, 1400, 1000))

    def test_own_window_ignores_an_edge_page_with_the_same_title(self):
        windows = {11: ("题有据 · 题库工作台", 100), 22: ("题有据 · 题库工作台", 200)}
        names = {100: "msedge.exe", 200: "questionbankcard.exe"}

        class FakeUser32:
            def IsWindowVisible(self, handle):
                return handle in windows

            def GetForegroundWindow(self):
                return 11

            def GetWindowThreadProcessId(self, handle, byref):
                byref._obj.value = windows[handle][1]
                return 1

            def GetWindowTextLengthW(self, handle):
                return len(windows[handle][0])

            def GetWindowTextW(self, handle, buffer, _limit):
                buffer.value = windows[handle][0]

            def EnumWindows(self, callback, _):
                for handle in windows:
                    callback(handle, 0)

        with patch.object(app_window, "_process_image_name", side_effect=lambda pid: names[pid]):
            hwnd = app_window._own_window_hwnd(FakeUser32())
        self.assertEqual(hwnd, 22)

    def test_raising_the_own_window_restores_and_foregrounds_it(self):
        user32 = Mock()
        user32.GetForegroundWindow.return_value = 11
        user32.GetWindowThreadProcessId.side_effect = [7, 9]
        user32.AttachThreadInput.return_value = True
        app_window._raise_own_window(user32, 22)
        user32.ShowWindow.assert_called_once_with(22, app_window._SW_RESTORE)
        user32.SetForegroundWindow.assert_called_once_with(22)
        user32.AttachThreadInput.assert_any_call(7, 9, True)
        user32.AttachThreadInput.assert_any_call(7, 9, False)

    def test_a_reattached_window_is_waited_for_without_a_server_handle(self):
        # 判据是窗口句柄本身：窗口还开着就一直陪着，窗口一关立刻收工。
        # 这个进程没有启动服务，所以只需要陪着窗口，不需要别的收尾。
        window = Mock()
        alive = iter([True, True, False])
        fake_user32 = Mock()
        fake_user32.IsWindow.side_effect = lambda hwnd: next(alive, False)
        with (
            patch.object(app_window, "_user32", Mock(return_value=fake_user32)),
            patch.object(app_window, "_app_window", Mock(return_value=1234)),
            patch.object(app_window.time, "sleep", Mock()),
        ):
            app_window.wait_for_reattached_window(window)
        self.assertEqual(
            fake_user32.IsWindow.call_count, 3, "it keeps watching the window instead of returning at once"
        )

    def test_a_reattached_window_that_appears_late_is_still_waited_for(self):
        # Edge 冷启动时窗口可能要过一会儿才出现。这一瞬间找不到，不能当作「没有
        # 窗口」直接返回 —— 返回之后，页面上的最小化/关闭就没���人执行了。
        handed_out = [0, 0, 2468]  # 前两次还没出现
        fake_user32 = Mock()
        fake_user32.IsWindow.return_value = False
        with (
            patch.object(app_window, "_user32", Mock(return_value=fake_user32)),
            patch.object(app_window, "_app_window", Mock(side_effect=lambda u, p, **kw: handed_out.pop(0))),
            patch.object(app_window, "_WINDOW_LOOKUP_BACKOFF", 0),
            patch.object(app_window.time, "sleep", Mock()),
        ):
            app_window.wait_for_reattached_window(Mock())
        self.assertEqual(handed_out, [], "a window that turns up late is waited for, not given up on")

    def test_closing_the_window_stops_at_once_without_its_background_processes(self):
        # 一个题有据窗口背后挂着 8 个 Edge 进程（1 个管窗口 + 崩溃收集器/显卡/工具/
        # 页面），它们比窗口晚退好几句。以前的判据是「这个配置目录下还剩几个进程」，
        # 于是点关闭要陪后台进程一起等，碰上残留就是永远等下去 —— 服务不杀、运行
        # 记录不清，下次重开撞上半死服务，页面就白了。
        # 现在只看窗口：句柄一失效就收工，后台进程退得再慢也不拖住软件。
        window = Mock()
        fake_user32 = Mock()
        fake_user32.IsWindow.side_effect = [True, False]  # 窗口消失的那一刻
        profile_check = Mock(return_value=True)  # 那些后台进程还在
        with (
            patch.object(app_window, "_user32", Mock(return_value=fake_user32)),
            patch.object(app_window, "_app_window", Mock(return_value=1234)),
            patch.object(app_window, "_profile_still_open", profile_check),
            patch.object(app_window, "window_profile", Mock(return_value=Path("profile"))),
            patch.object(app_window.time, "sleep", Mock()),
        ):
            how = app_window.wait_for_window(window, Mock(**{"poll.return_value": None}))
        self.assertEqual(how, "closed")
        profile_check.assert_not_called()

    def test_exit_gives_up_instead_of_waiting_forever_for_stuck_browser_processes(self):
        # 拿不到窗口句柄时只能按配置目录判断。这条路以前没有上限，一个卡住的崩溃
        # 收集器就能让退出永远停在这里。现在有兜底：到点就收手，照样停服务。
        # 「配置目录还在被占用」这件事必须自己 mock 出来 —— 早先这条测试靠
        # 真机上恰好有个带 "profile" 字样的浏览器进程才成立，换台机器就红。
        still_open = Mock(return_value=True)
        with (
            patch.object(app_window, "_user32", Mock(return_value=None)),
            patch.object(app_window, "_CLOSE_BACKSTOP", 5.0),
            patch.object(app_window, "_profile_still_open", still_open),
            patch.object(app_window, "window_profile", Mock(return_value=Path("profile"))),
            patch.object(app_window.time, "sleep", Mock()),
            patch.object(app_window.time, "monotonic", Mock(side_effect=[0.0, 9.9, 10.1])),
        ):
            how = app_window.wait_for_window(Mock(), Mock(**{"poll.return_value": None}))
        self.assertEqual(how, "closed-slow", "a browser that never finishes quitting must not block exit forever")

    def test_first_install_is_handed_to_console(self):
        handoff = Mock(return_value=0)
        mutex = Mock()
        result = self.run_patched(
            self.patches(_needs_install=Mock(return_value=True), _hand_off_to_console=handoff),
            {"_running_instance": Mock(return_value=None), "InstanceMutex": mutex},
        )
        self.assertEqual(result, 0)
        handoff.assert_called_once()
        mutex.assert_not_called()

    def test_configure_argument_only_opens_credential_dialog(self):
        configure = Mock(return_value=True)
        prepare = Mock()
        message = Mock()
        result = self.run_patched(
            self.patches(_configure_credentials=configure, _message=message),
            {"_running_instance": Mock(return_value=None), "_prepare": prepare},
            ["--configure"],
        )
        self.assertEqual(result, 0)
        configure.assert_called_once_with(first_run=False)
        prepare.assert_not_called()
        message.assert_called_once()

    def test_full_start_keeps_secrets_in_worker_and_cleans_up(self):
        environments = {}
        processes = {}

        def fake_start(args, environment, log_name):
            process = Mock()
            process.poll.return_value = None
            processes[log_name] = process
            environments[log_name] = dict(environment)
            return process, io.BytesIO()

        mutex = Mock(acquired=True)
        waited = Mock()
        saved = {
            "mineru_token": "m-token",
            "mineru_tokens": ["m-token", "m-token-2"],
            "minimax_key": "mm-key",
            "minimax_keys": ["mm-key", "mm-key-2"],
            "siliconflow_key": "sf-key",
            "siliconflow_keys": ["sf-key", "sf-key-2"],
        }
        preferences = {
            "primary_engine": "siliconflow_qwen3",
            "checker_engine": "minimax_m3",
            "arbiter_engine": "checker",
        }
        with patch.dict(
            os.environ,
            {
                "MINERU_TOKEN": "",
                "MINIMAX_API_KEY": "",
                "SILICONFLOW_API_KEY": "",
                "MINERU_TOKENS_JSON": '["untrusted"]',
                "MINIMAX_API_KEYS_JSON": '["untrusted"]',
                "SILICONFLOW_API_KEYS_JSON": '["untrusted"]',
                "QB_PRIMARY_ENGINE": "untrusted",
                "QB_CHECKER_ENGINE": "untrusted",
                "QB_ARBITER_ENGINE": "untrusted",
                "QB_MINIMAX_MODEL": "untrusted",
                "QB_SILICONFLOW_MODEL": "untrusted",
                "QB_MODEL_PREFERENCES_FILE": "C:/untrusted.json",
                "QB_PARALLEL": "",
            },
        ):
            result = self.run_patched(
                self.patches(
                    _needs_install=Mock(return_value=False),
                    Splash=DirectSplash,
                    load_credentials=Mock(return_value=saved),
                    run_own_window=waited,
                ),
                {
                    "_running_instance": Mock(return_value=None),
                    "InstanceMutex": Mock(return_value=mutex),
                    "_prepare": Mock(),
                    "_mineru_token_validity": Mock(return_value=True),
                    "load_credentials": Mock(return_value=saved),
                    "_model_preferences": Mock(return_value=preferences),
                    "_available_port": Mock(return_value=8768),
                    "ChildJob": Mock(),
                    "_start": fake_start,
                    "_health": Mock(),
                    "_write_instance": Mock(),
                    "_clear_instance": Mock(),
                },
            )
        self.assertEqual(result, 0)
        worker, web = environments["worker.log"], environments["web.log"]
        self.assertEqual(web["QB_DESKTOP_EXPORT"], "1")
        self.assertNotIn("QB_DESKTOP_EXPORT", worker)
        self.assertEqual(
            (worker["MINERU_TOKEN"], worker["MINIMAX_API_KEY"], worker["SILICONFLOW_API_KEY"]),
            ("m-token", "mm-key", "sf-key"),
        )
        self.assertEqual(json.loads(worker["MINERU_TOKENS_JSON"]), ["m-token", "m-token-2"])
        self.assertEqual(json.loads(worker["MINIMAX_API_KEYS_JSON"]), ["mm-key", "mm-key-2"])
        self.assertEqual(json.loads(worker["SILICONFLOW_API_KEYS_JSON"]), ["sf-key", "sf-key-2"])
        for name in app_window.launcher.SECRET_NAMES:
            self.assertNotIn(name, web)
        self.assertEqual(
            (web["QB_MINERU_POOL_SIZE"], web["QB_MINIMAX_POOL_SIZE"], web["QB_SILICONFLOW_POOL_SIZE"]), ("2", "2", "2")
        )
        # 2 MiniMax accounts x 6 + 2 SiliconFlow accounts x 2 simultaneous requests.
        self.assertEqual(worker["QB_PARALLEL"], "16")
        self.assertEqual(web["QB_PARALLEL"], "16")
        self.assertEqual(web["QB_SILICONFLOW_CONFIGURED"], "1")
        for environment in (worker, web):
            self.assertEqual(environment["QB_CREDENTIAL_HOT_RELOAD"], "1")
            self.assertTrue(Path(environment["QB_CREDENTIAL_FILE"]).is_absolute())
            self.assertEqual(environment["QB_PRIMARY_ENGINE"], "siliconflow_qwen3")
            self.assertEqual(environment["QB_CHECKER_ENGINE"], "minimax_m3")
            self.assertEqual(environment["QB_ARBITER_ENGINE"], "checker")
            self.assertEqual(environment["QB_MINIMAX_MODEL"], "MiniMax-M3")
            self.assertEqual(environment["QB_SILICONFLOW_MODEL"], "Qwen/Qwen3-VL-32B-Instruct")
            self.assertTrue(Path(environment["QB_MODEL_PREFERENCES_FILE"]).is_absolute())
            self.assertNotEqual(environment["QB_MODEL_PREFERENCES_FILE"], "C:/untrusted.json")
        waited.assert_called_once()
        for process in processes.values():
            process.terminate.assert_called_once()
        mutex.close.assert_called_once()

    def test_siliconflow_only_primary_completes_desktop_start(self):
        environments = {}
        processes = {}

        def fake_start(args, environment, log_name):
            process = Mock()
            process.poll.return_value = None
            processes[log_name] = process
            environments[log_name] = dict(environment)
            return process, io.BytesIO()

        mutex = Mock(acquired=True)
        waited = Mock()
        saved = {"mineru_token": "m-token", "siliconflow_key": "sf-key"}
        preferences = {"primary_engine": "siliconflow_qwen3", "checker_engine": "auto", "arbiter_engine": "primary"}
        with patch.dict(os.environ, {"MINERU_TOKEN": "", "MINIMAX_API_KEY": "", "SILICONFLOW_API_KEY": ""}):
            result = self.run_patched(
                self.patches(
                    _needs_install=Mock(return_value=False),
                    Splash=DirectSplash,
                    load_credentials=Mock(return_value=saved),
                    run_own_window=waited,
                ),
                {
                    "_running_instance": Mock(return_value=None),
                    "InstanceMutex": Mock(return_value=mutex),
                    "_prepare": Mock(),
                    "_mineru_token_validity": Mock(return_value=True),
                    "load_credentials": Mock(return_value=saved),
                    "_model_preferences": Mock(return_value=preferences),
                    "_available_port": Mock(return_value=8768),
                    "ChildJob": Mock(),
                    "_start": fake_start,
                    "_health": Mock(),
                    "_write_instance": Mock(),
                    "_clear_instance": Mock(),
                },
            )

        self.assertEqual(result, 0)
        worker, web = environments["worker.log"], environments["web.log"]
        self.assertEqual(worker["MINERU_TOKEN"], "m-token")
        self.assertEqual(worker["SILICONFLOW_API_KEY"], "sf-key")
        self.assertNotIn("MINIMAX_API_KEY", worker)
        self.assertEqual(json.loads(worker["MINERU_TOKENS_JSON"]), ["m-token"])
        self.assertEqual(json.loads(worker["SILICONFLOW_API_KEYS_JSON"]), ["sf-key"])
        for name in app_window.launcher.SECRET_NAMES:
            self.assertNotIn(name, web)
        self.assertEqual(web["QB_MINIMAX_CONFIGURED"], "0")
        self.assertEqual(web["QB_SILICONFLOW_CONFIGURED"], "1")
        self.assertEqual(web["QB_MINIMAX_POOL_SIZE"], "0")
        self.assertEqual(web["QB_SILICONFLOW_POOL_SIZE"], "1")
        self.assertEqual(worker["QB_MINIMAX_CONFIGURED"], "0")
        self.assertEqual(worker["QB_SILICONFLOW_CONFIGURED"], "1")
        self.assertEqual(worker["QB_MINIMAX_POOL_SIZE"], "0")
        self.assertEqual(worker["QB_SILICONFLOW_POOL_SIZE"], "1")
        for environment in (worker, web):
            self.assertEqual(environment["QB_PRIMARY_ENGINE"], "siliconflow_qwen3")
            self.assertEqual(environment["QB_CHECKER_ENGINE"], "auto")
            self.assertEqual(environment["QB_ARBITER_ENGINE"], "primary")
        waited.assert_called_once()
        for process in processes.values():
            process.terminate.assert_called_once()
        mutex.close.assert_called_once()

    def test_missing_credentials_still_open_the_app_without_native_dialog(self):
        environments = {}
        processes = {}

        def fake_start(args, environment, log_name):
            process = Mock()
            process.poll.return_value = None
            processes[log_name] = process
            environments[log_name] = dict(environment)
            return process, io.BytesIO()

        mutex = Mock(acquired=True)
        configure = Mock(return_value=False)
        waited = Mock()
        with patch.dict(os.environ, {"MINERU_TOKEN": "", "MINIMAX_API_KEY": "", "SILICONFLOW_API_KEY": ""}):
            result = self.run_patched(
                self.patches(
                    _needs_install=Mock(return_value=False),
                    Splash=DirectSplash,
                    load_credentials=Mock(return_value={}),
                    _configure_credentials=configure,
                    run_own_window=waited,
                ),
                {
                    "_running_instance": Mock(return_value=None),
                    "InstanceMutex": Mock(return_value=mutex),
                    "_prepare": Mock(),
                    "_model_preferences": Mock(
                        return_value={
                            "primary_engine": "minimax_m3",
                            "checker_engine": "auto",
                            "arbiter_engine": "primary",
                        }
                    ),
                    "_available_port": Mock(return_value=8768),
                    "ChildJob": Mock(),
                    "_start": fake_start,
                    "_health": Mock(),
                    "_write_instance": Mock(),
                    "_clear_instance": Mock(),
                },
            )
        self.assertEqual(result, 0)
        configure.assert_not_called()
        waited.assert_called_once()
        self.assertEqual(environments["web.log"]["QB_MINERU_CONFIGURED"], "0")
        self.assertEqual(environments["web.log"]["QB_MINIMAX_CONFIGURED"], "0")
        for name in app_window.launcher.SECRET_NAMES:
            self.assertNotIn(name, environments["web.log"])
            self.assertNotIn(name, environments["worker.log"])
        mutex.close.assert_called_once()


class ShortcutTests(unittest.TestCase):
    def test_public_brand_is_used_without_changing_internal_launcher(self):
        self.assertEqual(app_window.APP_TITLE, "题有据")
        self.assertEqual(app_window.APP_SUBTITLE, "原卷可追溯的题库整理工具")
        self.assertRegex(app_window._resolve_app_version(), r"^\d+\.\d+(?:\.\d+){0,2}$")
        self.assertEqual(create_shortcut.NAME, "题有据")
        self.assertEqual(create_shortcut.LEGACY_NAME, "题库题卡版")
        self.assertEqual(app_window.CONSOLE_LAUNCHER.name, "启动题有据.cmd")
        self.assertTrue(app_window.CONSOLE_LAUNCHER.is_file())

    def test_shortcut_runs_window_launcher_with_project_python(self):
        spec = create_shortcut.shortcut_spec()
        self.assertTrue(spec["target"].endswith("pythonw.exe"))
        self.assertIn("app_launcher.pyw", spec["arguments"])
        self.assertTrue(spec["icon"].endswith("app.ico,0"))
        self.assertEqual(spec["description"], "题有据 · 原卷可追溯的题库整理工具")

    def test_powershell_quotes_paths(self):
        script = create_shortcut.powershell_script(
            Path("C:/Users/O'Neil/Desktop/题有据.lnk"),
            {"target": "a", "arguments": '"b"', "workdir": "c", "icon": "d,0", "description": "e"},
        )
        self.assertIn("O''Neil", script)
        self.assertIn("题有据.lnk", script)

    def test_rebrand_preserves_legacy_file_without_verified_ownership(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            new_link = folder / "题有据.lnk"
            old_link = folder / "题库题卡版.lnk"
            unrelated = folder / "题库题卡版-我的备份.lnk"
            old_link.write_bytes(b"old")
            unrelated.write_bytes(b"keep")
            create_shortcut.remove_legacy_shortcut(new_link)
            self.assertEqual(old_link.read_bytes(), b"old")
            self.assertTrue(unrelated.exists())

    @unittest.skipUnless(os.name == "nt", "Windows Shell Link only")
    def test_unicode_target_path_survives_real_shell_link(self):
        import pythoncom
        from win32com.shell import shell

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "题有据"
            folder.mkdir()
            target = folder / "pythonw.exe"
            shutil.copy2(sys.executable, target)
            launcher = folder / "app_launcher.pyw"
            launcher.write_text("", encoding="utf-8")
            icon = folder / "app.ico"
            icon.write_bytes(b"")
            link = Path(tmp) / "题有据.lnk"
            spec = {
                "target": str(target),
                "arguments": f'"{launcher}"',
                "workdir": str(folder),
                "icon": f"{icon},0",
                "description": "题有据",
            }

            create_shortcut._write_with_com(link, spec)
            shortcut = pythoncom.CoCreateInstance(
                shell.CLSID_ShellLink, None, pythoncom.CLSCTX_INPROC_SERVER, shell.IID_IShellLink
            )
            shortcut.QueryInterface(pythoncom.IID_IPersistFile).Load(str(link))

            # Windows may expand an 8.3 temporary-directory component when a
            # Shell Link is loaded.  Compare file identity rather than the two
            # equivalent path spellings.
            self.assertTrue(os.path.samefile(shortcut.GetPath(shell.SLGP_RAWPATH)[0], target))
            self.assertEqual(shortcut.GetArguments(), f'"{launcher}"')


if __name__ == "__main__":
    unittest.main()


class BrowserCacheTests(unittest.TestCase):
    """1.25.40：升级后窗口里可能还是上一版的界面。启动时清掉脚本缓存，保留登录与设置。"""

    def test_launch_clears_only_the_browser_caches(self):
        with tempfile.TemporaryDirectory() as folder:
            profile = Path(folder)
            for name in ("Cache", "Code Cache", "GPUCache"):
                (profile / name).mkdir()
            (profile / "Cookies").write_text("keep", encoding="utf-8")
            app_window._CACHE_CLEARED = False
            app_window._clear_stale_cache(profile)
            for name in ("Cache", "Code Cache", "GPUCache"):
                self.assertFalse((profile / name).exists(), name)
            self.assertTrue((profile / "Cookies").is_file(), "不碰 Cookies 和设置")

    def test_window_actions_follow_the_foreground_window(self):
        # 1.25.51：多开过窗口时，守护线程启动时找到的句柄可能是一个缩成一条的旧
        # 窗口；用户点的是当前前台窗口。动作要落在前台那个窗口上。
        # 1.26.3：页面不再自绘窗口按钮，这条动作通道撤掉了 —— 窗口控制回到标题栏，
        # 由浏览器自己做。这里保留"认得出当前前台窗口"的能力（关窗时要用到）。
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            served = [0]
            alive_sequence = iter([True] * 4 + [False])
            fake_user32 = Mock()
            fake_user32.IsIconic.return_value = False
            fake_user32.IsWindow.side_effect = lambda hwnd: next(alive_sequence, False)
            fake_user32.GetForegroundWindow.return_value = 555

            def thread_pid(handle, byref):
                byref._obj.value = 7
                return 1

            fake_user32.GetWindowThreadProcessId.side_effect = thread_pid
            found = []

            def fake_app_window(user32, profile, **_options):
                found.append(1)
                return 4242 if len(found) <= 2 else 0

            clock = itertools.count(0, 1)
            with (
                patch.object(app_window.launcher, "DATA_ROOT", root),
                patch.object(app_window, "_user32", return_value=fake_user32),
                patch.object(app_window, "_app_window", side_effect=fake_app_window),
                patch.object(app_window.time, "sleep"),
                patch.object(app_window.time, "monotonic", side_effect=lambda: next(clock)),
            ):
                app_window.watch_window(root)

            fake_user32.ShowWindow.assert_not_called()

    def test_a_visible_app_window_beats_a_minimised_duplicate(self):
        # 1.25.51：多开过窗口时，进程组里可能同时挂着一个最小化的旧题有据窗口和
        # 正在用的那个。按面积取会挑中旧窗口 —— 点最小化/关闭没反应。
        with tempfile.TemporaryDirectory() as tmp:
            import ctypes

            profile = Path(tmp)
            windows = {
                1111: ("题有据 · 逐题核对", (0, 0, 1600, 1000), True),
                2222: ("题有据 · 正式题库", (0, 0, 1440, 900), False),
                3333: ("", (0, 0, 1800, 1100), False),
            }

            class FakeRect(ctypes.Structure):
                _fields_ = [
                    ("left", ctypes.c_long),
                    ("top", ctypes.c_long),
                    ("right", ctypes.c_long),
                    ("bottom", ctypes.c_long),
                ]

            class FakeUser32:
                def __init__(self):
                    self.foreground = 0

                def IsWindowVisible(self, handle):
                    return handle in windows

                def IsIconic(self, handle):
                    return windows[handle][2]

                def GetForegroundWindow(self):
                    return self.foreground

                def GetWindowThreadProcessId(self, handle, byref):
                    byref._obj.value = 7
                    return 1

                def GetWindowRect(self, handle, byref):
                    left, top, right, bottom = windows[handle][1]
                    byref._obj.left, byref._obj.top = left, top
                    byref._obj.right, byref._obj.bottom = right, bottom
                    return True

                def GetWindowTextLengthW(self, handle):
                    return len(windows[handle][0])

                def GetWindowTextW(self, handle, buffer, _limit):
                    buffer.value = windows[handle][0]

                def EnumWindows(self, callback, _):
                    for handle in windows:
                        if not callback(handle, 0):
                            break
                    return True

            fake = FakeUser32()
            with patch.object(app_window, "_browser_pids", return_value={7}):
                self.assertEqual(app_window._app_window(fake, profile), 2222, "最小化的旧窗口不该被挑中")
                fake.foreground = 1111
                self.assertEqual(app_window._app_window(fake, profile), 1111, "用户正点着的那个前台窗口优先")

    def test_a_window_left_minimized_is_restored_at_startup(self):
        # 1.25.52：上一次运行留下的浏览器窗口可能还是最小化的；启动后要把它恢复
        # 出来，否则点桌面图标只看到任务栏里一个缩成一条的旧窗口。
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            alive_sequence = iter([True] * 3 + [False])
            fake_user32 = Mock()
            fake_user32.IsIconic.return_value = True
            fake_user32.IsWindow.side_effect = lambda hwnd: next(alive_sequence, False)
            found = []

            def fake_app_window(user32, profile, **_options):
                found.append(1)
                return 4242 if len(found) <= 2 else 0

            clock = itertools.count(0, 1)
            with (
                patch.object(app_window.launcher, "DATA_ROOT", root),
                patch.object(app_window, "_user32", return_value=fake_user32),
                patch.object(app_window, "_app_window", side_effect=fake_app_window),
                patch.object(app_window.time, "sleep"),
                patch.object(app_window.time, "monotonic", side_effect=lambda: next(clock)),
            ):
                app_window.watch_window(root)

            fake_user32.ShowWindow.assert_called_with(4242, app_window._SW_RESTORE)
            fake_user32.SetForegroundWindow.assert_called_with(4242)

    def test_watch_window_applies_tug_taskbar_icon(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            alive_sequence = iter([True] * 2 + [False])
            fake_user32 = Mock()
            fake_user32.IsIconic.return_value = False
            fake_user32.IsWindow.side_effect = lambda hwnd: next(alive_sequence, False)
            applied = []
            found = []
            clock = itertools.count(0, 1)

            def fake_app_window(user32, profile, **_options):
                found.append(1)
                return 5150 if len(found) == 1 else 0

            with (
                patch.object(app_window.launcher, "DATA_ROOT", root),
                patch.object(app_window, "_user32", return_value=fake_user32),
                patch.object(app_window, "_app_window", side_effect=fake_app_window),
                patch.object(app_window, "apply_window_icon", side_effect=lambda u, h: applied.append(h)),
                patch.object(app_window.time, "sleep"),
                patch.object(app_window.time, "monotonic", side_effect=lambda: next(clock)),
            ):
                app_window.watch_window(root)
            self.assertIn(5150, applied)

    def test_window_icon_path_prefers_assets_app_ico(self):
        ico = app_window.ASSETS / "app.ico"
        self.assertTrue(ico.is_file(), "仓库 assets/app.ico 必须存在，打包后任务栏才有 TUG")
        self.assertEqual(app_window._window_icon_path(), ico)

    def test_brand_icons_have_transparent_corners(self):
        import io
        import struct

        from PIL import Image

        def _assert_transparent_corners(im: Image.Image, label: str) -> None:
            rgba = im.convert("RGBA")
            w, h = rgba.size
            for x, y in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
                self.assertEqual(rgba.getpixel((x, y))[3], 0, f"{label} ({w}x{h}) 角落 ({x},{y}) 存在不透明白边")
            self.assertEqual(rgba.getpixel((w // 2, h // 2))[3], 255, f"{label} 中心应为不透明")

        ico_bytes = (app_window.ASSETS / "app.ico").read_bytes()
        _, _, count = struct.unpack_from("<HHH", ico_bytes, 0)
        self.assertGreaterEqual(count, 5)
        for idx in range(count):
            _, _, _, _, _, _, size, offset = struct.unpack_from("<BBBBHHII", ico_bytes, 6 + idx * 16)
            with Image.open(io.BytesIO(ico_bytes[offset : offset + size])) as frame:
                _assert_transparent_corners(frame, f"assets/app.ico[{idx}]")

        for rel in (
            "assets/app-icon.png",
            "frontend/app-icon-256.png",
            "frontend/favicon.png",
            "website/public/assets/app-icon.png",
            "community/web/public/app-icon.png",
            "skills/tiyouju/assets/logo.png",
        ):
            with Image.open(app_window.ROOT / rel) as png:
                _assert_transparent_corners(png, rel)

    def test_brand_icons_use_green_check_mark(self):
        """软件、任务栏与全端图标必须是绿底试卷白色对勾的新标识，不能回退成深松绿旧标。"""
        import io
        import struct

        from PIL import Image

        def _assert_green_check_mark(im: Image.Image, label: str) -> None:
            rgba = im.convert("RGBA")
            w, h = rgba.size

            def _near(pixel, expected, tolerance=24) -> bool:
                return all(abs(int(pixel[i]) - expected[i]) <= tolerance for i in range(3))

            top = rgba.getpixel((w // 2, int(h * 0.15)))
            paper = rgba.getpixel((int(w * 0.50), int(h * 0.68)))
            check = rgba.getpixel((int(w * 0.52), int(h * 0.50)))
            self.assertTrue(_near(top, (16, 174, 125)), f"{label} 顶部应为亮绿品牌底，实际 {top}")
            self.assertTrue(_near(paper, (189, 237, 215)), f"{label} 试卷应为浅绿白底，实际 {paper}")
            self.assertTrue(_near(check, (255, 255, 255)), f"{label} 对勾应为白色，实际 {check}")

        for rel in (
            "assets/app-icon.png",
            "frontend/app-icon-256.png",
            "frontend/favicon.png",
            "website/public/assets/app-icon.png",
            "community/web/public/app-icon.png",
            "skills/tiyouju/assets/logo.png",
        ):
            with Image.open(app_window.ROOT / rel) as png:
                _assert_green_check_mark(png, rel)

        ico_bytes = (app_window.ASSETS / "app.ico").read_bytes()
        _, _, count = struct.unpack_from("<HHH", ico_bytes, 0)
        largest = None
        for idx in range(count):
            width, height, _, _, _, _, size, offset = struct.unpack_from("<BBBBHHII", ico_bytes, 6 + idx * 16)
            frame_size = (width or 256, height or 256)
            if largest is None or frame_size[0] > largest[0]:
                largest = (frame_size[0], ico_bytes[offset : offset + size])
        self.assertIsNotNone(largest)
        with Image.open(io.BytesIO(largest[1])) as frame:
            _assert_green_check_mark(frame, "assets/app.ico[256]")

    def test_load_splash_icon_resamples_high_dpi_without_crude_subsample(self):
        captured = {}

        class FakePhotoImage:
            def __init__(self, image, *, master=None):
                captured["size"] = image.size
                captured["mode"] = image.mode
                captured["master"] = master

        with patch("PIL.ImageTk.PhotoImage", FakePhotoImage):
            master = object()
            icon = app_window._load_splash_icon(128, master)
        self.assertIsInstance(icon, FakePhotoImage)
        self.assertEqual(captured, {"size": (128, 128), "mode": "RGBA", "master": master})

    def test_command_matches_profile_handles_slashes_case_and_brackets(self):
        profile = Path(r"C:\Users\Test[User]\AppData\Local\QuestionBankCard\browser-profile-abc")
        markers = app_window._profile_markers(profile)
        self.assertTrue(
            app_window._command_matches_profile(
                r'"msedge.exe" --app=http://127.0.0.1:8768 --user-data-dir=c:/users/test[user]/appdata/local/questionbankcard/browser-profile-abc',
                markers,
            )
        )
        self.assertFalse(
            app_window._command_matches_profile(
                r'"msedge.exe" --user-data-dir=C:\Users\Other\browser-profile-xyz', markers
            )
        )

    def test_watch_window_reapplies_icon_when_browser_resets_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            alive_sequence = iter([True] * 6 + [False])
            fake_user32 = Mock()
            fake_user32.IsIconic.return_value = False
            fake_user32.IsWindow.side_effect = lambda hwnd: next(alive_sequence, False)
            applied: list[int] = []
            refresh_flags = iter([False, True, False])
            ticks = iter([0.0, 0.5, 0.5, 2.5, 2.6, 3.6, 3.6, 4.7, 4.7, 5.8, 5.8, 6.9, 6.9, 8.0])
            found = []

            def fake_app_window(user32, profile, **_options):
                found.append(1)
                return 6161 if len(found) == 1 else 0

            with (
                patch.object(app_window.launcher, "DATA_ROOT", root),
                patch.object(app_window, "_user32", return_value=fake_user32),
                patch.object(app_window, "_app_window", side_effect=fake_app_window),
                patch.object(app_window, "apply_window_icon", side_effect=lambda u, h: applied.append(h)),
                patch.object(
                    app_window, "_window_needs_icon_refresh", side_effect=lambda h: next(refresh_flags, False)
                ),
                patch.object(app_window.time, "sleep"),
                patch.object(app_window.time, "monotonic", side_effect=lambda: next(ticks, 100.0)),
            ):
                app_window.watch_window(root)

            # 首次捕获（1 次）+ 2 秒后复核（1 次）+ 检测到浏览器重置图标后补刷（1 次）= 3 次
            self.assertEqual(applied, [6161, 6161, 6161])

    def test_raise_own_window_restores_minimized_and_pulses_topmost_when_fg_locked(self):
        fake_user32 = Mock()
        fake_user32.IsIconic.return_value = True
        fake_user32.GetForegroundWindow.side_effect = [100, 100]
        fake_user32.GetWindowThreadProcessId.return_value = 42
        app_window._raise_own_window(fake_user32, 999, pulse_topmost=True)
        fake_user32.ShowWindow.assert_called_once_with(999, app_window._SW_RESTORE)
        self.assertEqual(fake_user32.SetWindowPos.call_count, 2)
        self.assertGreaterEqual(fake_user32.SetForegroundWindow.call_count, 2)

    def test_apply_window_icon_caches_handles_and_writes_property_store_on_windows(self):
        app_window._ICON_HANDLE_CACHE.clear()
        self.addCleanup(app_window._ICON_HANDLE_CACHE.clear)
        fake_user32 = Mock()
        with (
            patch.object(app_window, "_load_window_icon_handles", return_value=(101, 202)) as loader,
            patch.object(app_window, "_send_window_message_timeout", return_value=(True, 0)) as sender,
            patch.object(app_window, "_apply_window_app_id") as app_id_setter,
        ):
            app_window.apply_window_icon(fake_user32, 7788)

        loader.assert_called_once()
        self.assertEqual(sender.call_count, 2)
        app_id_setter.assert_called_once_with(7788, app_window._window_icon_path())

        if os.name == "nt":
            try:
                import ctypes
                import tkinter as tk
                import uuid
                from ctypes import wintypes

                root = tk.Tk()
            except Exception:
                return
            try:
                root.withdraw()
                root.update_idletasks()
                user32 = ctypes.WinDLL("user32", use_last_error=True)
                hwnd = user32.GetParent(root.winfo_id()) or root.winfo_id()
                ico = app_window._window_icon_path()
                self.assertIsNotNone(ico)
                app_window._apply_window_app_id(hwnd, ico)

                class GUID(ctypes.Structure):
                    _fields_ = [
                        ("Data1", wintypes.DWORD),
                        ("Data2", wintypes.WORD),
                        ("Data3", wintypes.WORD),
                        ("Data4", ctypes.c_ubyte * 8),
                    ]

                class PROPERTYKEY(ctypes.Structure):
                    _fields_ = [("fmtid", GUID), ("pid", wintypes.DWORD)]

                class PROPVARIANT(ctypes.Structure):
                    _fields_ = [
                        ("vt", wintypes.WORD),
                        ("w1", wintypes.WORD),
                        ("w2", wintypes.WORD),
                        ("w3", wintypes.WORD),
                        ("pwszVal", ctypes.c_void_p),
                        ("extra", ctypes.c_uint64),
                    ]

                def _guid(raw: str) -> GUID:
                    u = uuid.UUID(raw)
                    return GUID(u.time_low, u.time_mid, u.time_hi_version, (ctypes.c_ubyte * 8)(*u.bytes[8:]))

                shell32 = ctypes.WinDLL("shell32", use_last_error=True)
                ole32 = ctypes.WinDLL("ole32", use_last_error=True)
                ole32.PropVariantClear.argtypes = [ctypes.c_void_p]
                ole32.PropVariantClear.restype = ctypes.c_long
                shell32.SHGetPropertyStoreForWindow.argtypes = [
                    wintypes.HWND,
                    ctypes.POINTER(GUID),
                    ctypes.POINTER(ctypes.c_void_p),
                ]
                shell32.SHGetPropertyStoreForWindow.restype = ctypes.c_long
                ptr = ctypes.c_void_p()
                hr = shell32.SHGetPropertyStoreForWindow(
                    hwnd, ctypes.byref(_guid("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}")), ctypes.byref(ptr)
                )
                self.assertEqual(hr, 0)
                vtable = ctypes.cast(
                    ctypes.cast(ptr, ctypes.POINTER(ctypes.c_void_p))[0], ctypes.POINTER(ctypes.c_void_p)
                )
                get_value = ctypes.WINFUNCTYPE(
                    ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(PROPERTYKEY), ctypes.POINTER(PROPVARIANT)
                )(vtable[5])
                release = ctypes.WINFUNCTYPE(wintypes.ULONG, ctypes.c_void_p)(vtable[2])
                pv = PROPVARIANT()
                try:
                    pk = PROPERTYKEY(_guid("{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}"), 5)
                    self.assertEqual(get_value(ptr, ctypes.byref(pk), ctypes.byref(pv)), 0)
                    self.assertEqual(ctypes.wstring_at(pv.pwszVal), app_window.APP_USER_MODEL_ID)
                finally:
                    ole32.PropVariantClear(ctypes.byref(pv))
                    release(ptr)
            finally:
                root.destroy()


class WebView2FallbackTests(unittest.TestCase):
    def test_version_at_least_compares_numeric_segments(self):
        self.assertTrue(app_window._version_at_least("131.0.2903.86"))
        self.assertTrue(app_window._version_at_least("86.0.622.0"))
        self.assertFalse(app_window._version_at_least("86.0.621.99"))
        self.assertFalse(app_window._version_at_least("85.9.999.0"))
        self.assertFalse(app_window._version_at_least("0"))
        self.assertFalse(app_window._version_at_least(""))

    def test_webview2_availability_rejects_old_dotnet_and_missing_runtime(self):
        import winreg

        class _FakeKey:
            def __init__(self, value):
                self._value = value

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def fake_open_old_dotnet(root, subkey):
            if "NET Framework" in subkey:
                return _FakeKey(379893)  # .NET 4.5.2 < 4.6.2
            raise FileNotFoundError(subkey)

        with (
            patch.object(winreg, "OpenKey", side_effect=fake_open_old_dotnet),
            patch.object(winreg, "QueryValueEx", side_effect=lambda k, name: (k._value, 1)),
        ):
            ok, detail = app_window._webview2_availability()
        self.assertFalse(ok)
        self.assertIn("dotnet-too-old", detail)

        def fake_open_no_wv2(root, subkey):
            if "NET Framework" in subkey:
                return _FakeKey(533320)
            raise FileNotFoundError(subkey)

        with (
            patch.object(winreg, "OpenKey", side_effect=fake_open_no_wv2),
            patch.object(winreg, "QueryValueEx", side_effect=lambda k, name: (k._value, 1)),
        ):
            ok, detail = app_window._webview2_availability()
        self.assertFalse(ok)
        self.assertEqual(detail, "missing-webview2")

        def fake_open_with_wv2(root, subkey):
            if "NET Framework" in subkey:
                return _FakeKey(533320)
            if "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" in subkey:
                return _FakeKey("131.0.2903.86")
            raise FileNotFoundError(subkey)

        with (
            patch.object(winreg, "OpenKey", side_effect=fake_open_with_wv2),
            patch.object(winreg, "QueryValueEx", side_effect=lambda k, name: (k._value, 1)),
        ):
            ok, detail = app_window._webview2_availability()
        self.assertTrue(ok)
        self.assertEqual(detail, "131.0.2903.86")

    def test_run_own_window_falls_back_to_edge_or_chrome_when_webview2_missing(self):
        fake_webview = types.ModuleType("webview")
        fake_webview.create_window = Mock(side_effect=AssertionError("缺少 WebView2 时不能调用 pywebview 落进 IE11"))
        fake_webview.start = Mock(side_effect=AssertionError("缺少 WebView2 时不能启动 pywebview"))
        fake_browser_proc = Mock()
        fake_web_proc = Mock()
        with (
            patch.dict(sys.modules, {"webview": fake_webview}),
            patch.object(app_window, "_webview2_availability", return_value=(False, "missing-webview2")),
            patch.object(app_window, "browser_candidates", return_value=[Path(r"C:\Edge\msedge.exe")]),
            patch.object(app_window, "open_window", return_value=fake_browser_proc) as open_win,
            patch.object(app_window, "wait_for_window", return_value="closed") as wait_win,
            patch.object(app_window, "_message") as message,
            patch.object(app_window, "OneNotePageHotkeys") as hotkeys,
        ):
            app_window.run_own_window("http://127.0.0.1:8768/eagle", web=fake_web_proc)
        open_win.assert_called_once_with("http://127.0.0.1:8768/eagle")
        wait_win.assert_called_once_with(fake_browser_proc, fake_web_proc)
        message.assert_not_called()
        hotkeys.return_value.start.assert_called_once_with()
        hotkeys.return_value.stop.assert_called_once_with()

    def test_run_own_window_warns_when_neither_webview2_nor_chromium_browser_exists(self):
        fake_web_proc = Mock()
        with (
            patch.object(app_window, "_webview2_availability", return_value=(False, "missing-webview2")),
            patch.object(app_window, "browser_candidates", return_value=[]),
            patch.object(app_window, "open_window", return_value=None) as open_win,
            patch.object(app_window, "wait_for_window", return_value="closed") as wait_win,
            patch.object(app_window, "_message") as message,
            patch.object(app_window, "OneNotePageHotkeys"),
        ):
            app_window.run_own_window("http://127.0.0.1:8768/eagle", web=fake_web_proc)
        message.assert_called_once()
        self.assertIn("WebView2", message.call_args.args[0])
        open_win.assert_called_once_with("http://127.0.0.1:8768/eagle")
        wait_win.assert_called_once_with(None, fake_web_proc)
