"""只使用虚构或临时隐藏窗口验证关闭守卫，不启动主程序或读取题库。"""

import ctypes
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import exit_dialog


class ExitConfirmationTests(unittest.TestCase):
    def test_cancel_keeps_window_and_confirm_allows_close(self):
        owner = object()
        guard = exit_dialog.ExitConfirmation(SimpleNamespace(native=owner))
        with patch.object(exit_dialog, "confirm_exit", side_effect=[False, True]) as confirm:
            self.assertFalse(guard())
            self.assertTrue(guard())
        self.assertEqual(confirm.call_count, 2)
        confirm.assert_called_with(owner)

    def test_reentrant_close_does_not_open_a_second_dialog_and_refocuses_active(self):
        guard = exit_dialog.ExitConfirmation(SimpleNamespace(native=None))
        active_dialog = SimpleNamespace(CancelButton="cancel-btn")

        def confirm(_owner):
            exit_dialog._ACTIVE_DIALOG = active_dialog
            try:
                with patch.object(exit_dialog, "_bring_dialog_to_front") as bring:
                    self.assertFalse(guard())
                bring.assert_called_once_with(active_dialog, "cancel-btn")
            finally:
                exit_dialog._ACTIVE_DIALOG = None
            return True

        with patch.object(exit_dialog, "confirm_exit", side_effect=confirm) as show:
            self.assertTrue(guard())
        show.assert_called_once()

    def test_failure_keeps_window_and_releases_guard_for_retry(self):
        guard = exit_dialog.ExitConfirmation(SimpleNamespace(native=None))
        with patch.object(exit_dialog, "confirm_exit", side_effect=[RuntimeError("fake failure"), True]):
            self.assertFalse(guard())
            self.assertTrue(guard())

    def test_native_dialog_failure_falls_back_to_default_no(self):
        with (
            patch.object(exit_dialog, "build_exit_dialog", side_effect=RuntimeError("fake GUI failure")),
            patch("ctypes.windll.user32.MessageBoxW", return_value=7) as message,
        ):
            self.assertFalse(exit_dialog.confirm_exit())
        self.assertEqual(message.call_args.args[-1] & 0x100, 0x100)

    def test_native_dialog_failure_while_minimized_uses_topmost_unowned_messagebox(self):
        minimized_owner = SimpleNamespace(WindowState="Minimized", Handle=12345)
        with (
            patch.object(exit_dialog, "build_exit_dialog", side_effect=RuntimeError("fake GUI failure")),
            patch("ctypes.windll.user32.MessageBoxW", return_value=7) as message,
        ):
            self.assertFalse(exit_dialog.confirm_exit(minimized_owner))
        hwnd, _text, _caption, flags = message.call_args.args
        self.assertEqual(hwnd, 0)
        self.assertEqual(flags & 0x100, 0x100)
        self.assertEqual(flags & 0x00010000, 0x00010000)
        self.assertEqual(flags & 0x00040000, 0x00040000)

    def test_is_owner_minimized_detects_state_and_win32_iconic(self):
        self.assertFalse(exit_dialog._is_owner_minimized(None))
        self.assertFalse(exit_dialog._is_owner_minimized(SimpleNamespace(WindowState="Normal")))
        self.assertTrue(exit_dialog._is_owner_minimized(SimpleNamespace(WindowState="Minimized")))
        with patch("ctypes.windll.user32.IsIconic", return_value=1) as iconic:
            self.assertTrue(exit_dialog._is_owner_minimized(SimpleNamespace(Handle=4321)))
        iconic.assert_called_once_with(4321)

    def test_build_exit_dialog_detaches_from_minimized_owner(self):
        normal_owner = SimpleNamespace(WindowState="Normal", Icon=None)
        minimized_owner = SimpleNamespace(WindowState="Minimized", Icon=None)
        try:
            dlg_none, _, _ = exit_dialog.build_exit_dialog(None)
            dlg_normal, _, _ = exit_dialog.build_exit_dialog(normal_owner)
            dlg_min, _, _ = exit_dialog.build_exit_dialog(minimized_owner)
        except Exception as exc:  # noqa: BLE001 - 无 WinForms 环境时跳过 GUI 断言
            self.skipTest(f"WinForms 不可用：{exc}")
            return
        try:
            from System.Windows.Forms import FormStartPosition

            self.assertTrue(dlg_none.ShowInTaskbar)
            self.assertFalse(dlg_none.TopMost)
            self.assertEqual(dlg_none.StartPosition, FormStartPosition.CenterScreen)

            self.assertFalse(dlg_normal.ShowInTaskbar)
            self.assertFalse(dlg_normal.TopMost)
            self.assertEqual(dlg_normal.StartPosition, FormStartPosition.CenterParent)

            self.assertTrue(dlg_min.ShowInTaskbar)
            self.assertTrue(dlg_min.TopMost)
            self.assertEqual(dlg_min.StartPosition, FormStartPosition.CenterScreen)
        finally:
            for dlg in (dlg_none, dlg_normal, dlg_min):
                dlg.Dispose()

    def test_minimized_owner_wm_close_shows_centered_topmost_dialog_and_handles_cancel_then_ok(self):
        try:
            import clr

            clr.AddReference("System.Windows.Forms")
            from System.Windows.Forms import Application, Cursor, Form, FormWindowState, Screen, Timer
        except Exception as exc:  # noqa: BLE001 - 无 WinForms 环境时跳过 GUI 断言
            self.skipTest(f"WinForms 不可用：{exc}")
            return

        user32 = ctypes.windll.user32
        owner = Form()
        owner.Text = "test-owner"
        owner.Opacity = 0
        owner.ShowInTaskbar = True
        owner.Width = 1000
        owner.Height = 700
        snapshots = []
        closed = [False]
        step = [0]

        real_build = exit_dialog.build_exit_dialog

        def wrapped_build(passed_owner=None):
            dlg, cancel, exit_btn = real_build(passed_owner)
            dlg.Opacity = 0

            def on_dlg_shown(_sender, _event):
                area = Screen.FromPoint(Cursor.Position).WorkingArea
                expected_x = area.Left + max(0, (area.Width - dlg.Width) // 2)
                expected_y = area.Top + max(0, (area.Height - dlg.Height) // 2)
                snapshots.append(
                    {
                        "show_in_taskbar": dlg.ShowInTaskbar,
                        "topmost": dlg.TopMost,
                        "visible": dlg.Visible,
                        "iconic": bool(user32.IsIconic(dlg.Handle.ToInt64())),
                        "location": (dlg.Left, dlg.Top),
                        "expected": (expected_x, expected_y),
                    }
                )
                timer = Timer()
                timer.Interval = 30

                def finish(_s, _e):
                    timer.Stop()
                    dlg.DialogResult = cancel.DialogResult if step[0] == 0 else exit_btn.DialogResult
                    dlg.Close()

                timer.Tick += finish
                timer.Start()

            dlg.Shown += on_dlg_shown
            return dlg, cancel, exit_btn

        def on_closing(_sender, args):
            if not exit_dialog.confirm_exit(owner):
                args.Cancel = True

        def on_closed(_sender, _event):
            closed[0] = True

        def send_close_later(delay_ms: int):
            timer = Timer()
            timer.Interval = delay_ms

            def tick(_s, _e):
                timer.Stop()
                user32.PostMessageW(owner.Handle.ToInt64(), 0x0010, 0, 0)

            timer.Tick += tick
            timer.Start()

        def on_shown(_sender, _event):
            owner.WindowState = FormWindowState.Minimized
            # 第一次关闭选「继续使用」，随后立即再次从最小化状态点叉并选「退出软件」。
            send_close_later(80)

        def after_first_cancel():
            step[0] = 1
            self.assertEqual(owner.WindowState, FormWindowState.Minimized)
            send_close_later(40)

        original_confirm = exit_dialog.confirm_exit

        def tracked_confirm(passed_owner=None):
            ok = original_confirm(passed_owner)
            if not ok and step[0] == 0:
                after_first_cancel()
            return ok

        owner.Shown += on_shown
        owner.FormClosing += on_closing
        owner.FormClosed += on_closed

        with (
            patch.object(exit_dialog, "build_exit_dialog", side_effect=wrapped_build),
            patch.object(exit_dialog, "confirm_exit", side_effect=tracked_confirm),
        ):
            Application.Run(owner)

        self.assertTrue(closed[0])
        self.assertEqual(len(snapshots), 2)
        for snap in snapshots:
            self.assertTrue(snap["show_in_taskbar"])
            self.assertTrue(snap["topmost"])
            self.assertTrue(snap["visible"])
            self.assertFalse(snap["iconic"])
            self.assertEqual(snap["location"], snap["expected"])


if __name__ == "__main__":
    unittest.main()
