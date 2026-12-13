"""桌面退出确认：默认继续使用，仅明确确认后才允许关闭主窗口。"""

from __future__ import annotations

import contextlib
import os
import threading

_ACTIVE_DIALOG_LOCK = threading.Lock()
_ACTIVE_DIALOG = None


def _winforms_handle(control) -> int:
    """安全提取 WinForms 控件的原生窗口句柄；测试替身或无效对象返回 0。"""
    handle = getattr(control, "Handle", None)
    if handle is None:
        return 0
    try:
        to_int64 = getattr(handle, "ToInt64", None)
        value = to_int64() if callable(to_int64) else handle
        return value if isinstance(value, int) and value > 0 else 0
    except Exception:  # noqa: BLE001 - 非原生句柄对象不阻断退出确认
        return 0


def _is_owner_minimized(owner) -> bool:
    """判断宿主窗口当前是否处于最小化状态。"""
    if owner is None:
        return False
    state = getattr(owner, "WindowState", None)
    if state is not None:
        if isinstance(state, str) and state.split(".")[-1] == "Minimized":
            return True
        try:
            from System.Windows.Forms import FormWindowState

            if state == FormWindowState.Minimized:
                return True
        except Exception:  # noqa: BLE001 - 非 WinForms 环境下按字符串/Win32 回退判断
            if str(state).split(".")[-1] == "Minimized":
                return True
    hwnd = _winforms_handle(owner)
    if hwnd and os.name == "nt":
        try:
            import ctypes

            return bool(ctypes.windll.user32.IsIconic(hwnd))
        except Exception:  # noqa: BLE001 - 查询失败时按未最小化处理
            return False
    return False


def _center_on_cursor_screen(dialog) -> None:
    """将弹窗定位到当前鼠标所在屏幕工作区的正中（在 DPI 缩放完成后调用）。"""
    try:
        from System.Drawing import Point
        from System.Windows.Forms import Cursor, Screen

        area = Screen.FromPoint(Cursor.Position).WorkingArea
        x = area.Left + max(0, (area.Width - dialog.Width) // 2)
        y = area.Top + max(0, (area.Height - dialog.Height) // 2)
        dialog.Location = Point(int(x), int(y))
    except Exception:  # noqa: BLE001 - 屏幕工作区不可用时保留 WinForms 默认居中
        pass


def _raise_hwnd_foreground(hwnd: int, *, ensure_topmost: bool = False) -> None:
    """在 Windows 上把确认窗拉到最前并尝试获取焦点，避免被任务栏或其他软件遮挡。"""
    if not hwnd or os.name != "nt":
        return
    try:
        import ctypes

        user32 = ctypes.windll.user32
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        else:
            user32.ShowWindow(hwnd, 5)  # SW_SHOW
        foreground = 0
        with contextlib.suppress(Exception):
            foreground = int(user32.GetForegroundWindow() or 0)
        attached = False
        fg_thread = 0
        target_thread = 0
        if foreground and foreground != hwnd:
            fg_pid = ctypes.c_ulong()
            target_pid = ctypes.c_ulong()
            fg_thread = int(user32.GetWindowThreadProcessId(foreground, ctypes.byref(fg_pid)) or 0)
            target_thread = int(user32.GetWindowThreadProcessId(hwnd, ctypes.byref(target_pid)) or 0)
            if fg_thread and target_thread and fg_thread != target_thread:
                attached = bool(user32.AttachThreadInput(fg_thread, target_thread, True))
        try:
            with contextlib.suppress(Exception):
                user32.BringWindowToTop(hwnd)
            with contextlib.suppress(Exception):
                user32.SetForegroundWindow(hwnd)
        finally:
            if attached:
                with contextlib.suppress(Exception):
                    user32.AttachThreadInput(fg_thread, target_thread, False)
        if ensure_topmost:
            with contextlib.suppress(Exception):
                user32.SetWindowPos(
                    hwnd,
                    ctypes.c_void_p(-1),  # HWND_TOPMOST
                    0,
                    0,
                    0,
                    0,
                    0x0001 | 0x0002 | 0x0040,  # SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW
                )
    except Exception:  # noqa: BLE001 - Win32 置前失败不能影响弹窗本身交互
        pass


def _bring_dialog_to_front(dialog, cancel=None, *, force_topmost: bool = False) -> None:
    """激活退出确认弹窗并确保键盘默认焦点落在「继续使用」上。"""
    if force_topmost:
        with contextlib.suppress(Exception):
            dialog.TopMost = True
    with contextlib.suppress(Exception):
        dialog.Activate()
    hwnd = _winforms_handle(dialog)
    if hwnd:
        _raise_hwnd_foreground(hwnd, ensure_topmost=bool(force_topmost or getattr(dialog, "TopMost", False)))
        if os.name == "nt" and not getattr(dialog, "TopMost", False):
            # 宿主在后台时从任务栏点叉关闭，若系统拒绝交出前台权，退而置顶确保弹窗可见。
            try:
                import ctypes

                if int(ctypes.windll.user32.GetForegroundWindow() or 0) != hwnd:
                    dialog.TopMost = True
                    _raise_hwnd_foreground(hwnd, ensure_topmost=True)
            except Exception:  # noqa: BLE001
                pass
    if cancel is not None:
        with contextlib.suppress(Exception):
            cancel.Focus()


def _focus_active_dialog() -> None:
    """重复触发关闭时，把已经打开的退出确认弹窗再次拉到最前。"""
    with _ACTIVE_DIALOG_LOCK:
        dialog = _ACTIVE_DIALOG
    if dialog is not None:
        _bring_dialog_to_front(dialog, getattr(dialog, "CancelButton", None))


def build_exit_dialog(owner=None):
    """在宿主的 WinForms UI 线程构建弹窗；返回弹窗与两个按钮供隔离验收。"""
    import clr

    clr.AddReference("System.Windows.Forms")
    clr.AddReference("System.Drawing")
    from System.Drawing import Color, Font, FontStyle, Point, Size
    from System.Windows.Forms import (
        AutoScaleMode,
        Button,
        DialogResult,
        FlatStyle,
        Form,
        FormBorderStyle,
        FormStartPosition,
        Label,
    )

    minimized = _is_owner_minimized(owner)
    standalone = owner is None or minimized

    dialog = Form()
    dialog.Text = "退出题有据"
    dialog.AutoScaleMode = AutoScaleMode.Dpi
    dialog.ClientSize = Size(440, 196)
    dialog.FormBorderStyle = FormBorderStyle.FixedDialog
    dialog.MaximizeBox = False
    dialog.MinimizeBox = False
    dialog.ShowInTaskbar = standalone
    dialog.StartPosition = FormStartPosition.CenterScreen if standalone else FormStartPosition.CenterParent
    dialog.TopMost = minimized
    dialog.BackColor = Color.White
    dialog.Font = Font("Microsoft YaHei UI", 10)
    owner_icon = getattr(owner, "Icon", None)
    if owner_icon is not None:
        dialog.Icon = owner_icon

    title = Label()
    title.Text = "是否要退出题有据？"
    title.Font = Font("Microsoft YaHei UI", 13, FontStyle.Bold)
    title.ForeColor = Color.FromArgb(23, 45, 70)
    title.Location = Point(24, 24)
    title.Size = Size(390, 32)
    body = Label()
    body.Text = "退出前，请确认已保存当前编辑内容。"
    body.ForeColor = Color.FromArgb(71, 85, 105)
    body.Location = Point(24, 68)
    body.Size = Size(390, 40)

    cancel = Button()
    cancel.Name = "continueUsing"
    cancel.Text = "继续使用"
    cancel.Location = Point(188, 132)
    cancel.Size = Size(108, 38)
    cancel.DialogResult = DialogResult.Cancel
    cancel.TabIndex = 0
    exit_button = Button()
    exit_button.Name = "confirmExit"
    exit_button.Text = "退出软件"
    exit_button.Location = Point(308, 132)
    exit_button.Size = Size(108, 38)
    exit_button.DialogResult = DialogResult.OK
    exit_button.TabIndex = 1
    exit_button.UseVisualStyleBackColor = False
    exit_button.FlatStyle = FlatStyle.Flat
    exit_button.BackColor = Color.White
    exit_button.ForeColor = Color.FromArgb(71, 85, 105)
    exit_button.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225)
    exit_button.FlatAppearance.MouseOverBackColor = Color.FromArgb(220, 38, 38)
    exit_button.FlatAppearance.MouseDownBackColor = Color.FromArgb(185, 28, 28)

    def enter(_sender, _event):
        exit_button.ForeColor = Color.White
        exit_button.FlatAppearance.BorderColor = Color.FromArgb(220, 38, 38)

    def leave(_sender, _event):
        exit_button.ForeColor = Color.FromArgb(71, 85, 105)
        exit_button.FlatAppearance.BorderColor = Color.FromArgb(203, 213, 225)

    exit_button.MouseEnter += enter
    exit_button.MouseLeave += leave
    dialog.Controls.AddRange([title, body, cancel, exit_button])
    dialog.AcceptButton = cancel
    dialog.CancelButton = cancel
    if minimized:
        dialog.Load += lambda _sender, _event: _center_on_cursor_screen(dialog)
        dialog.Shown += lambda _sender, _event: _bring_dialog_to_front(dialog, cancel, force_topmost=True)
    else:
        dialog.Shown += lambda _sender, _event: _bring_dialog_to_front(dialog, cancel, force_topmost=False)
    return dialog, cancel, exit_button


def confirm_exit(owner=None) -> bool:
    """弹窗异常时使用系统确认；两种确认都失败时保持软件打开。"""
    global _ACTIVE_DIALOG
    dialog = None
    minimized = _is_owner_minimized(owner)
    try:
        dialog, _cancel, _exit = build_exit_dialog(owner)
        from System.Windows.Forms import DialogResult

        with _ACTIVE_DIALOG_LOCK:
            _ACTIVE_DIALOG = dialog
        result = dialog.ShowDialog(owner) if owner is not None else dialog.ShowDialog()
        return result == DialogResult.OK
    except Exception:  # noqa: BLE001 - 不能因确认弹窗失败而直接退出
        try:
            import ctypes

            hwnd = 0 if minimized else _winforms_handle(owner)
            flags = 0x04 | 0x20 | 0x100
            if minimized:
                flags |= 0x00010000 | 0x00040000  # MB_SETFOREGROUND | MB_TOPMOST
            # YES/NO、问号、默认 NO；右上角关闭和 Esc 同样不会确认。
            return (
                ctypes.windll.user32.MessageBoxW(
                    hwnd, "是否要退出题有据？\n\n退出前，请确认已保存当前编辑内容。", "退出题有据", flags
                )
                == 6
            )
        except Exception:  # noqa: BLE001 - 无法获得明确确认时保留窗口
            return False
    finally:
        with _ACTIVE_DIALOG_LOCK:
            if _ACTIVE_DIALOG is dialog:
                _ACTIVE_DIALOG = None
        if dialog is not None:
            try:
                dialog.Dispose()
            except Exception:  # noqa: BLE001 - 释放弹窗异常不能绕过退出确认
                pass


class ExitConfirmation:
    """防止连续点击关闭按钮时重复弹窗。"""

    def __init__(self, window) -> None:
        self.window = window
        self._lock = threading.Lock()

    def __call__(self) -> bool:
        if not self._lock.acquire(blocking=False):
            _focus_active_dialog()
            return False
        try:
            return confirm_exit(getattr(self.window, "native", None))
        except Exception:  # noqa: BLE001 - 宿主回调异常也必须取消关闭
            return False
        finally:
            self._lock.release()
