"""独立的 OpenCode 原生桌面会话窗口（基于 WebView2 + 离线 KaTeX 数学公式渲染）。

不替代或自建聊天后端，直接展示本机 `opencode serve` 的原生会话页面，
在保持持久化模型选择与独立任务栏图标的同时，把页面里的 LaTeX 公式（`$...$` / `$$...$$` / `\\(...\\)` / `\\[...\\]`）
渲染为清晰的数学排版，避免满屏反斜杠和美元符号。
"""

from __future__ import annotations

import base64
import contextlib
import functools
import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
WINDOW_TITLE = "OpenCode · 题有据数学学习"
OPENCODE_WINDOW_APP_ID = "TiYouJu.OpenCode.Window"

_SW_SHOW = 5
_SW_RESTORE = 9
_HWND_TOPMOST = -1
_HWND_NOTOPMOST = -2
_SWP_NOMOVE = 0x0002
_SWP_NOSIZE = 0x0001
_WM_SETICON = 0x0080
_ICON_SMALL = 0
_ICON_BIG = 1


def resolve_katex_dir(explicit: str = "") -> Path | None:
    """定位随软件携带的离线 KaTeX 资源目录。"""
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "frontend" / "vendor" / "katex")
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "_internal" / "frontend" / "vendor" / "katex")
        candidates.append(exe_dir / "frontend" / "vendor" / "katex")
    candidates.append(ROOT / "frontend" / "vendor" / "katex")
    for candidate in candidates:
        if (candidate / "katex.min.js").is_file() and (candidate / "contrib" / "auto-render.min.js").is_file():
            return candidate
    return None


def resolve_icon_path() -> Path | None:
    candidates: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "assets" / "app.ico")
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "_internal" / "assets" / "app.ico")
        candidates.append(exe_dir / "assets" / "app.ico")
    candidates.append(ROOT / "assets" / "app.ico")
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def _inline_katex_css(katex_dir: Path) -> str:
    """把 `katex.min.css` 中的 `.woff2` 字体内联成 data URI（兼容 OpenCode 的 `font-src 'self' data:` 策略）。"""
    css_path = katex_dir / "katex.min.css"
    if not css_path.is_file():
        return ""
    css_text = css_path.read_text(encoding="utf-8")
    css_text = re.sub(r',?\s*url\(fonts/[^)]+\.(?:woff|ttf)\)format\("(?:woff|truetype)"\)', "", css_text)
    fonts_dir = katex_dir / "fonts"

    def _replace_woff2(match: re.Match[str]) -> str:
        font_file = fonts_dir / match.group(1)
        if not font_file.is_file():
            return match.group(0)
        encoded = base64.b64encode(font_file.read_bytes()).decode("ascii")
        return f'url("data:font/woff2;base64,{encoded}")'

    return re.sub(r"url\(fonts/([^)]+\.woff2)\)", _replace_woff2, css_text)


def _clean_umd_js(path: Path) -> str:
    text = path.read_text(encoding="utf-8")
    return re.sub(r"\n?//[#@]\s*sourceMappingURL=.*$", "", text, flags=re.MULTILINE).strip()


@functools.lru_cache(maxsize=4)
def build_katex_injection_script(katex_dir_str: str) -> str:
    """生成幂等的浏览器注入脚本：载入 KaTeX 并监听 OpenCode Markdown 块变化实时渲染数学公式。"""
    katex_dir = Path(katex_dir_str)
    katex_path = katex_dir / "katex.min.js"
    autorender_path = katex_dir / "contrib" / "auto-render.min.js"
    if not katex_path.is_file() or not autorender_path.is_file():
        return ""
    katex_js = _clean_umd_js(katex_path)
    autorender_js = _clean_umd_js(autorender_path)
    inlined_css = _inline_katex_css(katex_dir) + (
        "\n.katex{font-size:1.05em}"
        "\n.katex-display{overflow-x:auto;overflow-y:hidden;max-width:100%;margin:.65em 0;padding:.15em 0}"
    )

    # 必须用普通函数 + .call(window)，确保 UMD 模块的 `this` 指向 `window`（箭头函数下 `this` 可能是 undefined）。
    return (
        "(function () {\n"
        "  if (!document.head || !document.body) return;\n"
        "  if (!document.getElementById('tiyouju-katex-style')) {\n"
        "    const style = document.createElement('style');\n"
        "    style.id = 'tiyouju-katex-style';\n"
        f"    style.textContent = {json.dumps(inlined_css)};\n"
        "    document.head.appendChild(style);\n"
        "  }\n"
        f"  if (!window.katex) {{\n(function () {{\n{katex_js}\n}}).call(window);\n  }}\n"
        f"  if (!window.renderMathInElement) {{\n(function () {{\n{autorender_js}\n}}).call(window);\n  }}\n"
        "  const OPTS = {\n"
        "    delimiters: [\n"
        "      { left: '$$', right: '$$', display: true },\n"
        "      { left: '$', right: '$', display: false },\n"
        "      { left: '\\\\(', right: '\\\\)', display: false },\n"
        "      { left: '\\\\[', right: '\\\\]', display: true }\n"
        "    ],\n"
        "    ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option'],\n"
        "    throwOnError: false\n"
        "  };\n"
        "  const hasMathHint = (txt) => txt.includes('$') || txt.includes('\\\\(') || txt.includes('\\\\[');\n"
        "  const renderNode = (node) => {\n"
        "    if (!(node instanceof HTMLElement)) return;\n"
        "    if (node.closest(\"textarea,[contenteditable='true'],pre,code\")) return;\n"
        "    const hash = node.dataset.markdownHash || '';\n"
        "    if (hash && node.dataset.tiyoujuMathHash === hash && node.querySelector('.katex')) return;\n"
        "    if (!hasMathHint(node.textContent || '')) {\n"
        "      if (hash) node.dataset.tiyoujuMathHash = hash;\n"
        "      return;\n"
        "    }\n"
        "    if (typeof window.renderMathInElement !== 'function') return;\n"
        "    try {\n"
        "      window.renderMathInElement(node, OPTS);\n"
        "      if (hash) node.dataset.tiyoujuMathHash = hash;\n"
        "    } catch (_) {}\n"
        "  };\n"
        "  const scan = () => {\n"
        "    const blocks = document.querySelectorAll('[data-markdown-block]');\n"
        "    if (blocks.length > 0) {\n"
        "      blocks.forEach(renderNode);\n"
        "      return;\n"
        "    }\n"
        "    document.querySelectorAll(\"[data-component='markdown'], article\").forEach(renderNode);\n"
        "  };\n"
        "  window.__tiyoujuRenderMath = scan;\n"
        "  if (!window.__tiyoujuMathObserver) {\n"
        "    let pending = 0;\n"
        "    const schedule = () => {\n"
        "      if (pending) return;\n"
        "      pending = window.setTimeout(() => {\n"
        "        pending = 0;\n"
        "        scan();\n"
        "      }, 90);\n"
        "    };\n"
        "    window.__tiyoujuMathObserver = new MutationObserver(schedule);\n"
        "    window.__tiyoujuMathObserver.observe(document.body, { childList: true, subtree: true, characterData: true });\n"
        "  }\n"
        "  scan();\n"
        "  window.setTimeout(scan, 350);\n"
        "}).call(window);"
    )


def _find_own_hwnd() -> int:
    if sys.platform != "win32":
        return 0
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    own_pid = os.getpid()
    found: list[int] = []

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_size_t)
    def _collect(hwnd, _lparam):
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if int(pid.value) == own_pid:
            rect = wintypes.RECT()
            if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                if (rect.right - rect.left) > 200 and (rect.bottom - rect.top) > 150:
                    found.append(int(hwnd))
        return True

    user32.EnumWindows(_collect, 0)
    return found[0] if found else 0


def _apply_icon_and_raise(hwnd: int, ico: Path | None) -> None:
    if sys.platform != "win32" or not hwnd:
        return
    try:
        import ctypes
        from ctypes import wintypes

        with contextlib.suppress(Exception):
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(OPENCODE_WINDOW_APP_ID)

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        if ico is not None and ico.is_file():
            user32.LoadImageW.argtypes = [
                wintypes.HINSTANCE,
                wintypes.LPCWSTR,
                wintypes.UINT,
                ctypes.c_int,
                ctypes.c_int,
                wintypes.UINT,
            ]
            user32.LoadImageW.restype = wintypes.HANDLE
            big = user32.LoadImageW(None, str(ico), 1, 32, 32, 0x0010)
            small = user32.LoadImageW(None, str(ico), 1, 16, 16, 0x0010)
            if big:
                user32.SendMessageW(hwnd, _WM_SETICON, _ICON_BIG, big)
            if small or big:
                user32.SendMessageW(hwnd, _WM_SETICON, _ICON_SMALL, small or big)

        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, _SW_RESTORE)
        else:
            user32.ShowWindow(hwnd, _SW_SHOW)

        foreground = int(user32.GetForegroundWindow() or 0)
        attached = False
        fg_thread = 0
        target_thread = 0
        if foreground and foreground != hwnd:
            fg_pid = wintypes.DWORD()
            target_pid = wintypes.DWORD()
            fg_thread = int(user32.GetWindowThreadProcessId(foreground, ctypes.byref(fg_pid)) or 0)
            target_thread = int(user32.GetWindowThreadProcessId(hwnd, ctypes.byref(target_pid)) or 0)
            if fg_thread and target_thread and fg_thread != target_thread:
                attached = bool(user32.AttachThreadInput(fg_thread, target_thread, True))
        try:
            user32.BringWindowToTop(hwnd)
            user32.SetForegroundWindow(hwnd)
        finally:
            if attached:
                user32.AttachThreadInput(fg_thread, target_thread, False)

        if int(user32.GetForegroundWindow() or 0) != hwnd:
            user32.SetWindowPos.argtypes = [
                wintypes.HWND,
                wintypes.HWND,
                ctypes.c_int,
                ctypes.c_int,
                ctypes.c_int,
                ctypes.c_int,
                wintypes.UINT,
            ]
            user32.SetWindowPos(hwnd, wintypes.HWND(_HWND_TOPMOST), 0, 0, 0, 0, _SWP_NOMOVE | _SWP_NOSIZE)
            user32.SetWindowPos(hwnd, wintypes.HWND(_HWND_NOTOPMOST), 0, 0, 0, 0, _SWP_NOMOVE | _SWP_NOSIZE)
            user32.SetForegroundWindow(hwnd)
    except Exception:  # noqa: BLE001
        pass


def _work_area_window_size() -> tuple[int, int]:
    if sys.platform != "win32":
        return 1180, 860
    try:
        import ctypes
        from ctypes import wintypes

        rect = wintypes.RECT()
        if ctypes.WinDLL("user32", use_last_error=True).SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0):
            work_w = max(640, int(rect.right - rect.left) - 48)
            work_h = max(480, int(rect.bottom - rect.top) - 48)
            return min(1240, work_w), min(880, work_h)
    except Exception:  # noqa: BLE001
        pass
    return 1180, 860


def run_window(launch_cfg: dict[str, Any]) -> int:
    import webview

    url = str(launch_cfg.get("url") or "").strip()
    if not url:
        return 2
    storage_dir = Path(str(launch_cfg.get("storage_dir") or ""))
    state_file = Path(str(launch_cfg.get("state_file") or ""))
    katex_dir = resolve_katex_dir(str(launch_cfg.get("katex_dir") or ""))
    ico = resolve_icon_path()
    storage_dir.mkdir(parents=True, exist_ok=True)
    if state_file.parent:
        state_file.parent.mkdir(parents=True, exist_ok=True)

    width, height = _work_area_window_size()
    win = webview.create_window(
        WINDOW_TITLE, url, width=width, height=height, min_size=(760, 520), text_select=True, background_color="#FAFAFA"
    )
    hwnd_holder = {"hwnd": 0}
    math_script = build_katex_injection_script(str(katex_dir)) if katex_dir else ""

    def _schedule_math_inject() -> None:
        if not math_script:
            return

        def _inject() -> None:
            for delay in (0.15, 0.8, 2.0):
                time.sleep(delay)
                with contextlib.suppress(Exception):
                    win.evaluate_js(math_script)

        threading.Thread(target=_inject, daemon=True).start()

    class _ControlHandler(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            if self.path != "/open":
                self.send_response(404)
                self.end_headers()
                return
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(max(0, min(length, 16384))) if length > 0 else b"{}"
            try:
                body = json.loads(raw.decode("utf-8") or "{}")
            except ValueError:
                body = {}
            target_url = str(body.get("url") or "").strip() if isinstance(body, dict) else ""
            if target_url:
                with contextlib.suppress(Exception):
                    win.load_url(target_url)
                _schedule_math_inject()
            with contextlib.suppress(Exception):
                win.restore()
            hwnd = hwnd_holder["hwnd"] or _find_own_hwnd()
            if hwnd:
                hwnd_holder["hwnd"] = hwnd
                _apply_icon_and_raise(hwnd, ico)
            payload = json.dumps({"ok": True, "hwnd": hwnd}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, format, *args):  # noqa: A002
            del format, args

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), _ControlHandler)
    httpd.daemon_threads = True
    win_port = int(httpd.server_port)
    threading.Thread(target=httpd.serve_forever, name="opencode-window-ipc", daemon=True).start()

    def _write_state(hwnd: int) -> None:
        if not state_file:
            return
        with contextlib.suppress(OSError):
            state_file.write_text(
                json.dumps(
                    {"pid": os.getpid(), "port": win_port, "hwnd": hwnd, "updated_at": time.time()}, ensure_ascii=False
                ),
                encoding="utf-8",
            )

    def _on_shown() -> None:
        hwnd = _find_own_hwnd()
        if not hwnd:
            for _ in range(12):
                time.sleep(0.05)
                hwnd = _find_own_hwnd()
                if hwnd:
                    break
        hwnd_holder["hwnd"] = hwnd
        _write_state(hwnd)
        _apply_icon_and_raise(hwnd, ico)

    def _on_loaded() -> None:
        _schedule_math_inject()

    win.events.shown += _on_shown
    win.events.loaded += _on_loaded
    _write_state(0)

    try:
        start_kwargs: dict[str, Any] = {"gui": "edgechromium", "private_mode": False, "storage_path": str(storage_dir)}
        if ico is not None and ico.is_file():
            start_kwargs["icon"] = str(ico)
        webview.start(**start_kwargs)
    finally:
        with contextlib.suppress(Exception):
            httpd.shutdown()
            httpd.server_close()
        if state_file and state_file.is_file():
            try:
                current = json.loads(state_file.read_text(encoding="utf-8"))
                if isinstance(current, dict) and int(current.get("pid") or 0) == os.getpid():
                    state_file.unlink(missing_ok=True)
            except (OSError, ValueError):
                pass
    return 0


def main(arguments: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if arguments is None else arguments)
    if len(args) >= 2 and args[0] == "--launch-file":
        launch_path = Path(args[1])
        cfg = json.loads(launch_path.read_text(encoding="utf-8"))
        return run_window(cfg if isinstance(cfg, dict) else {})
    if args:
        return run_window({"url": args[0]})
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
