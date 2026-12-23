"""Machine-local export destination, separate from papers, drafts and credentials.

Only a Windows web service explicitly started by the desktop launcher may
write exported documents outside its data directory. Requests never supply a
destination filename or path: the directory is an explicit saved preference,
and filenames come from the existing validated export builders.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import secrets
import stat
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote, unquote

from django.conf import settings
from django.http import HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

_lock = threading.RLock()
_picker_lock = threading.Lock()
_receipts: dict[str, tuple[float, Path, tuple[int, int, int, int]]] = {}
_RECEIPT_SECONDS = 3600
_RESERVED = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)", re.I)


def _top_level_windows():
    """Visible top-level windows (hwnd, title, class) on Windows; [] elsewhere."""
    if os.name != "nt":
        return []
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        rows = []
        enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def callback(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            title = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, title, length + 1)
            klass = ctypes.create_unicode_buffer(128)
            user32.GetClassNameW(hwnd, klass, 128)
            rows.append((int(hwnd), title.value, klass.value))
            return True

        user32.EnumWindows(enum_proc(callback), 0)
        return rows
    except Exception:
        return []


def _activate_window(hwnd):
    """Bring a window to the foreground; the bridge has no foreground rights itself."""
    if os.name != "nt":
        return False
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        user32.IsIconic.argtypes = [wintypes.HWND]
        user32.ShowWindowAsync.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.GetForegroundWindow.restype = wintypes.HWND
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
        user32.BringWindowToTop.argtypes = [wintypes.HWND]
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        handle = wintypes.HWND(int(hwnd))
        user32.ShowWindowAsync(handle, 9 if user32.IsIconic(handle) else 5)
        foreground = user32.GetForegroundWindow()
        foreground_tid = 0
        if foreground:
            foreground_tid = user32.GetWindowThreadProcessId(foreground, None)
        current_tid = kernel32.GetCurrentThreadId()
        attached = False
        if foreground_tid and foreground_tid != current_tid:
            attached = bool(user32.AttachThreadInput(current_tid, foreground_tid, True))
        # Fake Alt key: unlocks SetForegroundWindow under Windows foreground lock.
        user32.keybd_event(0x12, 0, 0, 0)
        user32.keybd_event(0x12, 0, 2, 0)
        user32.BringWindowToTop(handle)
        ok = bool(user32.SetForegroundWindow(handle))
        if attached:
            user32.AttachThreadInput(current_tid, foreground_tid, False)
        return ok
    except Exception:
        return False


def _raise_native_windows(before_hwnds, hints, timeout=1.5):
    """Find the Explorer/Word/PDF window we just opened and bring it to the front."""
    if os.name != "nt":
        return False
    before = set(before_hwnds or ())
    lowered = [str(hint).strip().lower() for hint in hints if str(hint or "").strip()]
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rows = _top_level_windows()
        candidates = [
            row for row in rows
            if row[0] not in before and row[1] and (not lowered or any(hint in row[1].lower() for hint in lowered))
        ]
        if not candidates:
            candidates = [
                row for row in rows
                if row[0] not in before and row[1] and row[2] in {"CabinetWClass", "ExploreWClass"}
            ]
        if not candidates and lowered:
            # Explorer reuses an existing window (tab) instead of creating a new one.
            candidates = [
                row for row in rows
                if row[1] and any(hint in row[1].lower() for hint in lowered)
            ]
        if candidates:
            if _activate_window(candidates[0][0]):
                return True
        time.sleep(0.06)
    return False


def _open_native(target, *, select=False, launch=False):
    """Open a validated local path and bring the opened window in front of the bridge.

    ``select``: Explorer with the file highlighted (folder + file).
    ``launch``: open the file with its default app (Word / PDF viewer).
    otherwise: open the directory.
    """
    before = {row[0] for row in _top_level_windows()} if os.name == "nt" else set()
    if select and os.name == "nt":
        subprocess.Popen(f'explorer.exe /select,"{str(target)}"')
    elif os.name == "nt":
        os.startfile(str(target))  # Native association; no shell command or supplied URL.
    else:
        os.startfile(str(target))  # pragma: no cover - tests patch this
    if os.name == "nt":
        if select:
            hints = [target.name, target.parent.name]
        elif launch:
            hints = [target.stem, target.name]
        else:
            hints = [target.name]
        _raise_native_windows(before, hints)
    return True


class ExportPreferenceError(ValueError):
    pass


def preference_path() -> Path:
    root = Path(os.environ.get("QB_USER_ROOT") or Path(settings.DATA_ROOT).parent).resolve()
    return root / "export-preferences.json"


def desktop_capable() -> bool:
    return os.name == "nt" and os.environ.get("QB_DESKTOP_EXPORT") == "1"


def _directory(value: object) -> Path | None:
    if value == "":
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > 2048:
        raise ExportPreferenceError("请填写已存在的本地文件夹，或清空后使用浏览器下载。")
    # No UNC, device paths, URI, relative path, environment expansion or ADS.
    raw = value.strip()
    if raw.startswith(("\\\\", "//")) or any(ord(c) < 32 for c in raw) or "://" in raw:
        raise ExportPreferenceError("导出位置需要是本机已有的文件夹。")
    candidate = Path(raw)
    if not candidate.is_absolute():
        raise ExportPreferenceError("导出位置需要是完整的本地文件夹路径。")
    try:
        resolved = candidate.resolve(strict=True)
        if not resolved.is_dir() or str(resolved).startswith("\\\\"):
            raise OSError("not local directory")
    except (OSError, ValueError):
        raise ExportPreferenceError("这个文件夹不存在或无法访问，请先创建文件夹，再保存设置。") from None
    return resolved


def _read() -> dict:
    target = preference_path()
    if target.is_symlink():
        raise ExportPreferenceError("导出目录设置被重定向，原文件已保留；请修复后再保存。")
    if not target.exists():
        return {"directory": ""}
    try:
        if target.is_symlink() or target.stat().st_size > 10_000:
            raise ValueError("invalid preference file")
        value = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(value, dict) or set(value) != {"directory"} or not isinstance(value["directory"], str):
            raise ValueError("invalid preferences")
        return value
    except (OSError, ValueError, UnicodeError):
        raise ExportPreferenceError("导出目录设置无法读取，原文件已保留；请修复后再保存。") from None


def describe() -> dict:
    try:
        value = _read()
        warning = ""
    except ExportPreferenceError as error:
        value, warning = {"directory": ""}, str(error)
    return {**value, "desktop_capable": desktop_capable(), "warning": warning}


def save(payload: object) -> dict:
    if not isinstance(payload, dict) or set(payload) != {"directory"}:
        raise ExportPreferenceError("导出目录设置格式不正确。")
    directory = _directory(payload["directory"])
    with _lock:
        _read()  # Never silently overwrite damaged or redirected preferences.
        target = preference_path()
        target.parent.mkdir(parents=True, exist_ok=True)
        pending = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=target.parent,
                prefix=".export-preferences-",
                suffix=".tmp",
                delete=False,
            ) as stream:
                pending = Path(stream.name)
                json.dump({"directory": str(directory) if directory else ""}, stream, ensure_ascii=False)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(pending, target)
            pending = None
        except OSError:
            raise ExportPreferenceError("导出目录设置未能保存，请检查本机文件夹权限。") from None
        finally:
            if pending:
                with contextlib.suppress(OSError):
                    pending.unlink()
    return describe()


def _guard(request, *, mutation=False):
    from .views import _guard as page_guard

    rejected = page_guard(request, json_body=mutation)
    if rejected:
        return rejected
    if request.META.get("REMOTE_ADDR") not in {"127.0.0.1", "::1"}:
        return JsonResponse({"error": "请从本机题有据页面操作。"}, status=403)
    origin = request.headers.get("Origin")
    expected = request.scheme + "://" + request.get_host()
    if (origin and origin != expected) or (mutation and origin != expected):
        return JsonResponse({"error": "请从当前题有据页面操作。"}, status=403)
    return None


@csrf_exempt
def preferences_view(request):
    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    rejected = _guard(request, mutation=request.method == "POST")
    if rejected:
        return rejected
    if request.method == "GET":
        response = JsonResponse(describe())
    else:
        if not desktop_capable():
            return JsonResponse({"error": "自定义导出目录仅在本机桌面版中可设置；此页面仍可正常下载。"}, status=409)
        from .views import _body

        try:
            response = JsonResponse(save(_body(request, limit=10_000)))
        except ExportPreferenceError as error:
            return JsonResponse({"error": str(error)}, status=400)
    response["Cache-Control"] = "no-store"
    return response


@csrf_exempt
def select_export_directory_view(request):
    """Open the desktop folder picker only on an explicit local page request.

    Selecting returns a candidate for the input field; the existing Save button
    remains the only operation that writes the preference. Cancel changes none.
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request, mutation=True)
    if rejected:
        return rejected
    if not desktop_capable():
        return JsonResponse({"error": "请选择 Windows 桌面版中的导出文件夹；网页版仍可使用浏览器下载。"}, status=409)
    from .views import _body

    if _body(request, limit=1_000) != {}:
        return JsonResponse({"error": "选择文件夹的请求格式不正确。"}, status=400)
    from .native_folder_picker import FolderPickerError, choose_directory

    if not _picker_lock.acquire(blocking=False):
        return JsonResponse({"error": "文件夹选择窗口已经打开，请先选择或取消。"}, status=409)
    try:
        initial = _read()["directory"]
        try:
            directory = _directory(initial)
        except ExportPreferenceError:
            directory = None  # A deleted saved folder should not prevent a new choice.
        chosen = choose_directory(str(directory) if directory else "")
        if chosen is None:
            response = JsonResponse({"selected": False, "cancelled": True})
        else:
            candidate = _directory(chosen)
            if candidate is None:
                raise ExportPreferenceError("未选择有效文件夹，请重新选择。")
            response = JsonResponse({"selected": True, "directory": str(candidate)})
    except (ExportPreferenceError, FolderPickerError) as error:
        response = JsonResponse({"error": str(error)}, status=409)
    finally:
        _picker_lock.release()
    response["Cache-Control"] = "no-store"
    return response


def _fingerprint(path: Path) -> tuple[int, int, int, int]:
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or path.is_symlink():
        raise OSError("not owned regular output")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _write(data: bytes, filename: str) -> tuple[Path, str]:
    value = _read()["directory"]
    directory = _directory(value)
    if directory is None:
        raise ExportPreferenceError("尚未设置导出目录，已改用浏览器下载。")
    # A formerly canonical directory must not be redirected after it was saved.
    if directory != Path(value):
        raise ExportPreferenceError("导出目录已变化，请重新确认设置；本次改用浏览器下载。")
    if (
        not isinstance(filename, str)
        or not filename
        or len(filename) > 200
        or filename != Path(filename).name
        or re.search(r'[\\/:*?"<>|\x00-\x1f\x7f]', filename)
        or filename.endswith((".", " "))
        or _RESERVED.match(filename)
        or Path(filename).suffix.lower() not in {".pdf", ".docx", ".zip"}
    ):
        raise ExportPreferenceError("导出文件名不正确，未写入指定目录。")
    for number in range(1, 1001):
        name = filename if number == 1 else f"{Path(filename).stem} ({number}){Path(filename).suffix}"
        target = directory / name
        owned = None
        try:
            if directory.resolve(strict=True) != directory:
                raise OSError("redirected directory")
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
            descriptor = os.open(target, flags, 0o600)
            with os.fdopen(descriptor, "wb") as stream:
                initial = os.fstat(stream.fileno())
                owned = initial.st_dev, initial.st_ino
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
            if directory.resolve(strict=True) != directory:
                raise OSError("directory moved during save")
            fingerprint = _fingerprint(target)
            token = secrets.token_urlsafe(24)
            now = time.monotonic()
            with _lock:
                for old, (created, _, _) in list(_receipts.items()):
                    if now - created > _RECEIPT_SECONDS or len(_receipts) >= 256:
                        _receipts.pop(old, None)
                _receipts[token] = now, target, fingerprint
            return target, token
        except FileExistsError:
            continue
        except OSError:
            # Remove only the incomplete file just created by this request.
            if owned:
                with contextlib.suppress(OSError):
                    current = target.stat()
                    if (current.st_dev, current.st_ino) == owned:
                        target.unlink()
            raise ExportPreferenceError(
                "文件未能保存到指定目录，请检查文件夹权限或磁盘空间；本次改用浏览器下载。"
            ) from None
    raise ExportPreferenceError("指定目录中的同名文件过多；本次改用浏览器下载。")


def deliver(request, response, data: bytes, filename: str, *, count: int, pages: int | None = None):
    """Return a saved receipt only for an explicit desktop request, else the attachment.

    On a native save error return the already validated original attachment so
    the caller can download it without rendering again or losing the result.
    """
    # 局域网里配对的手机 / 平板一律走浏览器下载：不许借这个头把文件写进电脑的导出目录。
    if (
        request.headers.get("X-QB-Export-Delivery") != "configured"
        or not desktop_capable()
        or getattr(request, "lan_device", None)
    ):
        return response
    rejected = _guard(request, mutation=True)
    if rejected:
        return rejected
    try:
        target, token = _write(data, filename)
    except ExportPreferenceError as error:
        response["X-QB-Export-Warning"] = quote(str(error), safe="")
        return response
    receipt = {
        "saved": True,
        "filename": target.name,
        "path": str(target),
        "directory": str(target.parent),
        "question_count": count,
        "file_token": token,
    }
    if response.get("X-QB-Layout-Warning"):
        receipt["warning"] = unquote(response["X-QB-Layout-Warning"])
    if pages is not None:
        receipt["page_count"] = pages
    result = JsonResponse(receipt)
    result["Cache-Control"] = "no-store"
    result["X-Question-Count"] = str(count)
    return result


@csrf_exempt
def open_export_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request, mutation=True)
    if rejected:
        return rejected
    if not desktop_capable():
        return JsonResponse({"error": "请在本机桌面版中打开导出文件。"}, status=409)
    from .views import _body

    value = _body(request, limit=10_000)
    if (
        not isinstance(value, dict)
        or set(value) - {"target", "file_token"}
        or value.get("target") not in {"directory", "file", "launch"}
    ):
        return JsonResponse({"error": "打开导出位置的请求格式不正确。"}, status=400)
    try:
        if "file_token" in value:
            token = value["file_token"]
            if not isinstance(token, str):
                raise ExportPreferenceError("这个导出记录不可用，请重新导出。")
            with _lock:
                receipt = _receipts.get(token)
                if receipt and time.monotonic() - receipt[0] > _RECEIPT_SECONDS:
                    _receipts.pop(token, None)
                    receipt = None
            if not receipt:
                raise ExportPreferenceError("这个导出记录已过期，请在导出目录中打开文件。")
            path = receipt[1]
            if path.resolve(strict=True) != path or _fingerprint(path) != receipt[2]:
                raise ExportPreferenceError("导出文件已移动或修改，请在文件夹中确认后再打开。")
            target = path.parent if value["target"] == "directory" else path
        elif value["target"] == "directory":
            target = _directory(_read()["directory"])
            if target is None:
                raise ExportPreferenceError("请先设置导出目录。")
        else:
            raise ExportPreferenceError("打开文件需要本次导出的记录。")
        if value["target"] == "file":
            # “打开所在文件夹并选中文件”（不是用默认程序打开文件）
            _open_native(target, select=True)
        elif value["target"] == "launch":
            # 直接用默认程序打开刚刚导出的 Word / PDF
            _open_native(target, launch=True)
        else:
            _open_native(target)
    except (ExportPreferenceError, OSError, ValueError) as error:
        return JsonResponse(
            {
                "error": str(error)
                if isinstance(error, ExportPreferenceError)
                else "导出位置无法打开，请检查文件是否仍在原处。"
            },
            status=409,
        )
    return JsonResponse({"opened": True})
