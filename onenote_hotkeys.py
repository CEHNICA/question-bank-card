"""题有据：只对桌面版 OneNote 生效的翻页快捷键。

OneNote 自己的上一页 / 下一页是 Ctrl+PageUp / Ctrl+PageDown，但紧凑键盘常常
没有 PgUp / PgDn。这里装一个低级键盘钩子：当 OneNote 在前台时，
Ctrl+Alt+↑ / ↓ 会被翻译成 OneNote 的翻页键；其他软件、其他按键一律放行。

不往 OneNote 页面上写任何提示或链接，也不改 OneNote 自己的键位。
"""

from __future__ import annotations

import ctypes
import logging
import os
import threading
import time
from ctypes import wintypes

logger = logging.getLogger("app.onenote_hotkeys")

VK_CONTROL = 0x11
VK_MENU = 0x12
VK_UP = 0x26
VK_DOWN = 0x28
VK_PRIOR = 0x21
VK_NEXT = 0x22
WH_KEYBOARD_LL = 13
HC_ACTION = 0
WM_KEYDOWN = 0x0100
WM_SYSKEYDOWN = 0x0104
WM_QUIT = 0x0012
KEYEVENTF_KEYUP = 0x0002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
INPUT_KEYBOARD = 1

# 想换键位只改这三行：默认 Ctrl + Alt + ↑ / ↓。
HOTKEY_PREV = VK_UP
HOTKEY_NEXT = VK_DOWN
ONENOTE_PROCESS = "onenote.exe"
THROTTLE_SECONDS = 0.18


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wintypes.DWORD),
        ("scanCode", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUT_UNION)]


class OneNotePageHotkeys:
    """Ctrl+Alt+↑/↓ -> OneNote 上一页 / 下一页（仅 OneNote 前台时）。"""

    def __init__(self, *, throttle_seconds: float = THROTTLE_SECONDS) -> None:
        self._throttle = throttle_seconds
        self._thread: threading.Thread | None = None
        self._thread_id = 0
        self._hook = None
        self._callback = None
        self._ready = threading.Event()
        self._started = False
        self._sending = False
        self._last_fire = 0.0
        self._user32 = None
        self._kernel32 = None

    @staticmethod
    def decide(vk: int, ctrl: bool, alt: bool, process: str) -> str | None:
        """纯判断，方便测试：这次按键该翻上一页、下一页，还是放行。"""
        if not ctrl or not alt:
            return None
        if str(process or "").lower() != ONENOTE_PROCESS:
            return None
        if int(vk) == HOTKEY_PREV:
            return "prev"
        if int(vk) == HOTKEY_NEXT:
            return "next"
        return None

    def start(self) -> bool:
        if os.name != "nt":
            return False
        if self._thread is not None and self._thread.is_alive() and self._started:
            return True
        self._ready.clear()
        self._started = False
        self._thread = threading.Thread(target=self._run, name="onenote-page-hotkeys", daemon=True)
        self._thread.start()
        self._ready.wait(3.0)
        return self._started

    def stop(self) -> None:
        thread = self._thread
        if thread is None:
            return
        if self._thread_id and self._user32 is not None:
            try:
                self._user32.PostThreadMessageW(self._thread_id, WM_QUIT, 0, 0)
            except Exception:  # noqa: BLE001 - 关闭时钩子已失效也不影响退出
                pass
        thread.join(timeout=2.0)
        self._thread = None
        self._thread_id = 0
        self._started = False

    def _run(self) -> None:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        self._user32 = user32
        self._kernel32 = kernel32
        self._configure_signatures(user32, kernel32)
        self._thread_id = int(kernel32.GetCurrentThreadId())
        msg = wintypes.MSG()
        # 先碰一次消息队列，PostThreadMessage 才能叫醒这个线程。
        user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)
        try:
            callback_type = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
            self._callback = callback_type(self._on_key)
            self._hook = user32.SetWindowsHookExW(WH_KEYBOARD_LL, self._callback, None, 0)
            if not self._hook:
                logger.warning("SetWindowsHookExW failed: %s", kernel32.GetLastError())
                return
            self._started = True
            self._ready.set()
            while True:
                result = int(user32.GetMessageW(ctypes.byref(msg), None, 0, 0))
                if result <= 0:
                    break
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
        except Exception:  # noqa: BLE001 - 钩子线程异常不应拖垮主程序
            logger.exception("OneNote hotkey thread failed")
        finally:
            self._started = False
            self._ready.set()
            if self._hook:
                try:
                    user32.UnhookWindowsHookEx(self._hook)
                except Exception:  # noqa: BLE001
                    pass
                self._hook = None

    @staticmethod
    def _configure_signatures(user32, kernel32) -> None:
        user32.SetWindowsHookExW.restype = ctypes.c_void_p
        user32.CallNextHookEx.restype = ctypes.c_ssize_t
        user32.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM]
        user32.UnhookWindowsHookEx.argtypes = [ctypes.c_void_p]
        user32.GetMessageW.restype = ctypes.c_int
        user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), ctypes.c_void_p, wintypes.UINT, wintypes.UINT]
        user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
        user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
        user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.GetAsyncKeyState.restype = ctypes.c_short
        user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        user32.GetForegroundWindow.restype = wintypes.HWND
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.SendInput.restype = wintypes.UINT
        user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
        kernel32.GetCurrentThreadId.restype = wintypes.DWORD
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.LPWSTR,
            ctypes.POINTER(wintypes.DWORD),
        ]
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    def _on_key(self, n_code, w_param, l_param):
        try:
            if n_code == HC_ACTION and int(w_param) in (WM_KEYDOWN, WM_SYSKEYDOWN) and not self._sending:
                data = ctypes.cast(l_param, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
                vk = int(data.vkCode)
                # 绝大多数按键不是 ↑/↓：先放行，不做进程查询，避免拖慢打字。
                if vk in (HOTKEY_PREV, HOTKEY_NEXT):
                    ctrl = bool(self._user32.GetAsyncKeyState(VK_CONTROL) & 0x8000)
                    alt = bool(self._user32.GetAsyncKeyState(VK_MENU) & 0x8000)
                    if ctrl and alt:
                        action = self.decide(vk, ctrl, alt, self._foreground_process())
                        if action:
                            now = time.monotonic()
                            if now - self._last_fire >= self._throttle:
                                self._last_fire = now
                                # 不能在钩子回调里直接 SendInput：回调没返回时注入的键
                                # 可能被丢掉。交给一个短命线程，回调立刻放行。
                                threading.Thread(
                                    target=self._send_page_key, args=(action,), name="onenote-page-key", daemon=True
                                ).start()
                            # 连发时也吞掉原键，避免 OneNote 把它当成别的操作。
                            return 1
        except Exception:  # noqa: BLE001 - 钩子回调绝不能把异常抛回系统
            logger.exception("OneNote hotkey callback failed")
        return int(self._user32.CallNextHookEx(None, n_code, w_param, l_param))

    def _foreground_process(self) -> str:
        hwnd = self._user32.GetForegroundWindow()
        if not hwnd:
            return ""
        pid = wintypes.DWORD()
        self._user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return ""
        handle = self._kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid.value)
        if not handle:
            return ""
        try:
            buffer = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(len(buffer))
            if not self._kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return ""
            return os.path.basename(buffer.value).lower()
        finally:
            self._kernel32.CloseHandle(handle)

    def _send_page_key(self, action: str) -> None:
        page_key = VK_PRIOR if action == "prev" else VK_NEXT
        ctrl_down = bool(self._user32.GetAsyncKeyState(VK_CONTROL) & 0x8000)
        alt_down = bool(self._user32.GetAsyncKeyState(VK_MENU) & 0x8000)
        self._sending = True
        try:
            if not ctrl_down:
                self._send_inputs(((VK_CONTROL, 0),))
            # 用户还按着 Alt。OneNote 只认 Ctrl+PageDown，不认 Ctrl+Alt+PageDown，
            # 所以先替用户松开 Alt，翻完再按回去（用户手指其实一直按着）。
            if alt_down:
                self._send_inputs(((VK_MENU, KEYEVENTF_KEYUP),))
            self._send_inputs(((page_key, 0), (page_key, KEYEVENTF_KEYUP)))
            if alt_down:
                time.sleep(0.02)
                self._send_inputs(((VK_MENU, 0),))
            if not ctrl_down:
                self._send_inputs(((VK_CONTROL, KEYEVENTF_KEYUP),))
        finally:
            self._sending = False

    def _send_inputs(self, specs: tuple[tuple[int, int], ...]) -> None:
        inputs = (INPUT * len(specs))()
        for index, (vk, flags) in enumerate(specs):
            inputs[index].type = INPUT_KEYBOARD
            inputs[index].u.ki.wVk = vk
            inputs[index].u.ki.wScan = 0
            inputs[index].u.ki.dwFlags = flags
            inputs[index].u.ki.time = 0
            inputs[index].u.ki.dwExtraInfo = 0
        sent = self._user32.SendInput(len(specs), inputs, ctypes.sizeof(INPUT))
        if not sent:
            logger.warning("SendInput failed: %s", self._kernel32.GetLastError())
