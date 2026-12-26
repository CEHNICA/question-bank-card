"""TiYouJu (TUG) Plugin Manager: official free plugins + optional closed-source Sidecar lifecycle.

Design principles:
- Zero Ghost UI: plugins that are not installed/enabled are completely hidden from main UI slots.
- Contextual discovery: optional plugins (Companion, OneNote) can surface a lightweight,
  non-blocking discovery prompt with a permanent ``dismissed_prompts`` opt-out.
- Strict process & data isolation:
  - Plugin binaries live in ``<PLUGINS_ROOT>/<plugin_id>/runtime/`` (preserved across app upgrades).
  - Plugin user data lives in ``<DATA_ROOT>/plugins/<plugin_id>/data/`` (included in full library backups).
  - Plugin debug/monitor artifacts live under ``runtime/`` or ``monitor/`` (excluded from backups).
  - Optional dedicated companion API keys are DPAPI-encrypted and excluded from backups.
"""

from __future__ import annotations

import atexit
import base64
import hashlib
import io
import json
import logging
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from django.conf import settings

from . import companion_client, credential_settings, provider_catalog
from .version import APP_VERSION

logger = logging.getLogger("core.plugins")

PLUGIN_WHITEBOARD = "tiyouju-whiteboard"
PLUGIN_ASSISTANT = "tiyouju-assistant-bridge"
PLUGIN_ONENOTE = "tiyouju-onenote"
PLUGIN_KNOWLEDGE_GRAPH = "tiyouju-knowledge-graph"
PLUGIN_READER = "tiyouju-reader"
PLUGIN_COMPANION = "tiyouju-companion"

DEFAULT_PLUGIN_MANIFEST_URL = "https://community.tiyouju.com/api/plugins/catalog"
MAX_PLUGIN_ARCHIVE_BYTES = 220 * 1024 * 1024  # 220 MB safety ceiling for Nuitka binary zips
MAX_PLUGIN_ARCHIVE_FILES = 2000

_LOCK = threading.RLock()
_MANAGED_SIDECAR_PROC: subprocess.Popen[bytes] | None = None
_MANAGED_SIDECAR_LOG: Any = None
_MANAGED_SIDECAR_URL: str = ""
_MANAGED_SIDECAR_TOKEN: str = ""
_HOST_LLM_TOKEN: str = secrets.token_urlsafe(32)
_ONENOTE_DETECT_CACHE: tuple[float, bool] | None = None
_COMPANION_HEALTH_CACHE: tuple[float, dict[str, Any] | None] | None = None
_COMPANION_HEALTH_TTL_SEC = 1.5

_LEGACY_COMPANION_FILES = ("whiteboard-companion-settings.json", "companion-memory.json", "companion-emotion.json")
_LEGACY_COMPANION_DIRS = ("whiteboard-companion-avatar", "companion-stickers")


class PluginError(RuntimeError):
    def __init__(self, message: str, *, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


PLUGIN_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": PLUGIN_WHITEBOARD,
        "name": "手写白板",
        "summary": "离线矢量手写演草纸，支持绑题演草、无限画布与一键存为解析配图。",
        "kind": "builtin",
        "pricing": "free",
        "open_source": True,
        "default_enabled": True,
        "depends_on": [],
        "slots": ["nav", "question_action"],
        "has_settings": True,
        "discovery_prompt": None,
    },
    {
        "id": PLUGIN_ASSISTANT,
        "name": "外部 AI 助手 / MCP",
        "summary": "通过本机命令行与 MCP 协议连接 Codex、Claude 等外部助手，协同整理题库。",
        "kind": "builtin",
        "pricing": "free",
        "open_source": True,
        "default_enabled": True,
        "depends_on": [],
        "slots": ["settings_action"],
        "has_settings": True,
        "discovery_prompt": None,
    },
    {
        "id": PLUGIN_ONENOTE,
        "name": "OneNote 联动",
        "summary": "将题库题目一键发送到桌面版 OneNote 手写批注，并按天回看刷题时间轴。",
        "kind": "builtin",
        "pricing": "free",
        "open_source": True,
        "default_enabled": False,
        "depends_on": [],
        "slots": ["nav", "question_action", "filter"],
        "has_settings": True,
        "discovery_prompt": {
            "title": "需要把题发到 OneNote 手写批注？",
            "body": "免费开启「OneNote 联动」插件，一键建页做题并记录刷题时间轴。",
            "cta": "立即免费开启",
        },
    },
    {
        "id": PLUGIN_KNOWLEDGE_GRAPH,
        "name": "知识图谱",
        "summary": "可视化知识点先修依赖、综合题共现网络与前置追根；兼容导入 cn-math-taxonomy 数据包或自建学科图谱。",
        "kind": "builtin",
        "pricing": "free",
        "open_source": True,
        "default_enabled": False,
        "depends_on": [],
        "slots": ["nav", "tag_panel"],
        "has_settings": True,
        "discovery_prompt": {
            "title": "想看知识点先修依赖与综合题联结？",
            "body": "免费开启「知识图谱」扩展，按题库自动生成共现关系网，并兼容导入课标先修图谱包随时追根溯源。",
            "cta": "立即免费开启",
        },
    },
    {
        "id": PLUGIN_READER,
        "name": "资料阅读器",
        "summary": "无损翻阅整本原卷与教辅，支持独立多图层纸笔手写、公式文字批注、答案遮罩，并与本地题库双向联动。",
        "kind": "builtin",
        "pricing": "free",
        "open_source": True,
        "default_enabled": False,
        "depends_on": [],
        "slots": ["nav", "paper_action", "question_action"],
        "has_settings": True,
        "discovery_prompt": {
            "title": "想直接在整本教辅或原卷上无损涂写、随时查题？",
            "body": "免费开启「资料阅读器」插件，用独立图层在原卷上写画批注、遮盖答案，绝不修改原 PDF 与原图，点击题目即可联动题库解析。",
            "cta": "立即免费开启",
        },
    },
    {
        "id": PLUGIN_COMPANION,
        "name": "白板伴学助手",
        "summary": "独立闭源双脑伴学引擎（现阶段免费开放），支持看图点拨、长期记忆与情绪陪伴。",
        "kind": "sidecar",
        "pricing": "free_early_access",
        "open_source": False,
        "default_enabled": False,
        "depends_on": [PLUGIN_WHITEBOARD],
        "slots": ["whiteboard_panel", "plugin_settings"],
        "has_settings": True,
        "discovery_prompt": {
            "title": "需要 AI 陪你看图演草吗？",
            "body": "免费安装「白板伴学助手」插件，获得双脑看图点拨、长期错因记忆与陪伴互动。",
            "cta": "立即免费安装",
        },
    },
)

PLUGIN_BY_ID: dict[str, dict[str, Any]] = {spec["id"]: spec for spec in PLUGIN_CATALOG}


def _data_root() -> Path:
    return Path(settings.DATA_ROOT).resolve()


def plugins_data_root() -> Path:
    return _data_root() / "plugins"


def plugins_runtime_root() -> Path:
    explicit = getattr(settings, "PLUGINS_ROOT", None) or os.environ.get("QB_PLUGINS_ROOT")
    if explicit:
        return Path(str(explicit)).resolve()
    return plugins_data_root()


def plugin_state_path() -> Path:
    return plugins_data_root() / "state.json"


def plugin_user_data_dir(plugin_id: str) -> Path:
    return plugins_data_root() / plugin_id / "data"


def plugin_runtime_dir(plugin_id: str) -> Path:
    return plugins_runtime_root() / plugin_id / "runtime"


def get_host_llm_token() -> str:
    return _HOST_LLM_TOKEN


def _atomic_write_bytes(path: Path, raw: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{secrets.token_hex(6)}.tmp")
    tmp.write_bytes(raw)
    os.replace(tmp, path)


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    raw = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
    _atomic_write_bytes(path, raw)


def _has_existing_onenote_usage() -> bool:
    """Detect whether an upgrading database already contains OneNote bindings."""
    try:
        from .models import PublishedQuestion

        for extras in PublishedQuestion.objects.values_list("extras", flat=True).iterator(chunk_size=200):
            if isinstance(extras, dict):
                one = extras.get("onenote")
                if isinstance(one, dict) and (one.get("page_id") or one.get("url")):
                    return True
    except Exception:  # noqa: BLE001
        return False
    practice_dir = _data_root() / "onenote-practice"
    return practice_dir.is_dir() and any(practice_dir.glob("*.json"))


def _default_state() -> dict[str, Any]:
    enabled_map = {spec["id"]: bool(spec["default_enabled"]) for spec in PLUGIN_CATALOG}
    if _has_existing_onenote_usage():
        enabled_map[PLUGIN_ONENOTE] = True
    return {"schema_version": 1, "enabled": enabled_map, "dismissed_prompts": [], "installed": {}}


def load_state(*, persist_if_missing: bool = False) -> dict[str, Any]:
    with _LOCK:
        path = plugin_state_path()
        if path.is_file():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, dict):
                    enabled_raw = raw.get("enabled")
                    enabled_in: dict[str, Any] = enabled_raw if isinstance(enabled_raw, dict) else {}
                    enabled = {
                        spec["id"]: bool(enabled_in.get(spec["id"], spec["default_enabled"])) for spec in PLUGIN_CATALOG
                    }
                    dismissed_in = raw.get("dismissed_prompts")
                    dismissed = (
                        sorted({str(x) for x in dismissed_in if str(x) in PLUGIN_BY_ID})
                        if isinstance(dismissed_in, list)
                        else []
                    )
                    installed_in = raw.get("installed")
                    installed = dict(installed_in) if isinstance(installed_in, dict) else {}
                    return {
                        "schema_version": 1,
                        "enabled": enabled,
                        "dismissed_prompts": dismissed,
                        "installed": installed,
                    }
            except (OSError, ValueError):
                pass
        state = _default_state()
        if persist_if_missing:
            try:
                _atomic_write_json(path, state)
            except OSError:
                pass
        return state


def save_state(state: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        _atomic_write_json(plugin_state_path(), state)
        return state


def is_plugin_enabled(plugin_id: str) -> bool:
    if plugin_id not in PLUGIN_BY_ID:
        return False
    state = load_state()
    if not bool(state["enabled"].get(plugin_id, False)):
        return False
    return all(bool(state["enabled"].get(dep, False)) for dep in PLUGIN_BY_ID[plugin_id]["depends_on"])


def is_companion_enabled() -> bool:
    """Return True when companion plugin is allowed to run.

    If a unit test explicitly sets ``companion_client.set_override_endpoint``,
    that override is honored independently of ``state.json``.
    """
    if companion_client.has_test_override():
        return True
    return is_plugin_enabled(PLUGIN_COMPANION)


def check_entitlement(plugin_id: str) -> dict[str, Any]:
    """Entitlement hook: currently all plugins are free; ready for future code/account gating."""
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        return {"mode": "unknown", "granted": False, "requires_code": False, "label": "未知插件"}
    pricing = str(spec.get("pricing") or "free")
    if pricing == "free_early_access":
        return {"mode": "free_early_access", "granted": True, "requires_code": False, "label": "官方免费开放"}
    return {"mode": "free", "granted": True, "requires_code": False, "label": "开源免费"}


def _repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _sibling_companion_repo() -> Path | None:
    if getattr(sys, "frozen", False):
        return None
    explicit_dir = str(os.environ.get("TIYOUJU_COMPANION_DIR") or "").strip()
    candidates = [Path(explicit_dir).resolve()] if explicit_dir else [_repo_root().parent / "tiyouju-companion"]
    for repo in candidates:
        if (repo / "tiyouju_companion" / "__main__.py").is_file() or (
            repo / "dist" / "tiyouju-companion" / "tiyouju-companion.exe"
        ).is_file():
            return repo
    return None


def _find_python_for_dev_sidecar() -> Path | None:
    if getattr(sys, "frozen", False):
        return None
    venv_py = _repo_root() / "backend" / ".venv" / "Scripts" / "python.exe"
    if venv_py.is_file():
        return venv_py
    cur = Path(sys.executable)
    return cur if cur.is_file() else None


def find_installed_companion_runtime() -> tuple[str, list[str], Path] | None:
    """Locate an installed companion Sidecar binary (or explicit dev override)."""
    explicit_exe = str(os.environ.get("TIYOUJU_COMPANION_EXE") or "").strip()
    if explicit_exe:
        exe_path = Path(explicit_exe).resolve()
        if exe_path.is_file():
            return ("binary", [str(exe_path)], exe_path.parent)

    user_exe = plugin_runtime_dir(PLUGIN_COMPANION) / "tiyouju-companion.exe"
    if user_exe.is_file():
        return ("binary", [str(user_exe)], user_exe.parent)

    # Check whether user explicitly installed the dev-source link in state.json
    state = load_state()
    installed_meta = state.get("installed", {}).get(PLUGIN_COMPANION)
    if isinstance(installed_meta, dict) and installed_meta.get("source") == "dev_repo":
        repo = _sibling_companion_repo()
        py = _find_python_for_dev_sidecar()
        if repo is not None:
            dev_exe = repo / "dist" / "tiyouju-companion" / "tiyouju-companion.exe"
            if dev_exe.is_file() and str(os.environ.get("TIYOUJU_COMPANION_USE_BINARY") or "").strip().lower() in {
                "1",
                "true",
                "yes",
            }:
                return ("binary", [str(dev_exe)], dev_exe.parent)
            if (repo / "tiyouju_companion" / "__main__.py").is_file() and py is not None:
                return ("source", [str(py), "-m", "tiyouju_companion"], repo)
            if dev_exe.is_file():
                return ("binary", [str(dev_exe)], dev_exe.parent)

    # Legacy bundled fallback (only if present from older packaged builds)
    program_root = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else _repo_root()
    legacy_exe = program_root / "companion" / "tiyouju-companion.exe"
    if legacy_exe.is_file():
        return ("binary", [str(legacy_exe)], legacy_exe.parent)

    return None


def _can_install_companion_locally() -> bool:
    if find_installed_companion_runtime() is not None:
        return True
    return _sibling_companion_repo() is not None


def is_plugin_installed(plugin_id: str) -> bool:
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        return False
    if spec["kind"] == "builtin":
        return True
    if plugin_id == PLUGIN_COMPANION:
        if companion_client.has_test_override():
            return True
        if str(os.environ.get("QB_COMPANION_URL") or "").strip():
            return True
        return find_installed_companion_runtime() is not None
    return False


def migrate_legacy_companion_data() -> list[str]:
    """One-time safe copy of legacy DATA_ROOT companion files into plugins/tiyouju-companion/data/."""
    target = plugin_user_data_dir(PLUGIN_COMPANION)
    target.mkdir(parents=True, exist_ok=True)
    marker = target / ".migrated-v1"
    if marker.is_file():
        return []
    root = _data_root()
    migrated: list[str] = []
    for name in _LEGACY_COMPANION_FILES:
        src = root / name
        dst = target / name
        if src.is_file() and not dst.exists():
            try:
                shutil.copy2(src, dst)
                migrated.append(name)
            except OSError:
                pass
    for dirname in _LEGACY_COMPANION_DIRS:
        src_dir = root / dirname
        dst_dir = target / dirname
        if src_dir.is_dir() and not dst_dir.exists():
            try:
                shutil.copytree(src_dir, dst_dir)
                migrated.append(dirname)
            except OSError:
                pass
    try:
        marker.write_text("ok\n", encoding="utf-8")
    except OSError:
        pass
    return migrated


def _ephemeral_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _wait_sidecar_health(url: str, proc: subprocess.Popen[bytes], timeout: float = 8.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return False
        try:
            with urllib.request.urlopen(f"{url}/health", timeout=0.7) as resp:
                body = json.loads(resp.read(4096))
                if isinstance(body, dict) and body.get("ok"):
                    return True
        except (urllib.error.URLError, TimeoutError, ValueError, OSError):
            pass
        time.sleep(0.12)
    return False


def _invalidate_health_cache() -> None:
    global _COMPANION_HEALTH_CACHE
    with _LOCK:
        _COMPANION_HEALTH_CACHE = None


def _cached_companion_health(*, timeout: float = 0.6, force: bool = False) -> dict[str, Any] | None:
    global _COMPANION_HEALTH_CACHE
    now = time.monotonic()
    if not force:
        with _LOCK:
            cached = _COMPANION_HEALTH_CACHE
            if cached is not None and now - cached[0] < _COMPANION_HEALTH_TTL_SEC:
                return cached[1]
    result = companion_client.health(timeout=timeout)
    with _LOCK:
        _COMPANION_HEALTH_CACHE = (time.monotonic(), result)
    return result


def _read_runtime_manifest_version(plugin_id: str) -> str:
    manifest_file = plugin_runtime_dir(plugin_id) / "manifest.json"
    if not manifest_file.is_file():
        return ""
    try:
        parsed = json.loads(manifest_file.read_text(encoding="utf-8"))
        if isinstance(parsed, dict):
            return str(parsed.get("version") or "").strip()
    except (OSError, ValueError):
        return ""
    return ""


def get_plugin_version(
    plugin_id: str, *, state: dict[str, Any] | None = None, health_info: dict[str, Any] | None = None
) -> str:
    """Return the user-facing version string for a builtin or installed sidecar plugin."""
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        return ""
    if spec["kind"] == "builtin":
        return APP_VERSION
    if isinstance(health_info, dict):
        live_ver = str(health_info.get("version") or "").strip()
        if live_ver:
            return live_ver
    manifest_ver = _read_runtime_manifest_version(plugin_id)
    if manifest_ver:
        return manifest_ver
    st = state if state is not None else load_state()
    installed_meta = st.get("installed", {}).get(plugin_id)
    if isinstance(installed_meta, dict):
        meta_ver = str(installed_meta.get("version") or "").strip()
        if meta_ver:
            return meta_ver
    return ""


def _is_loopback_endpoint(url: str) -> bool:
    try:
        host = (urllib.parse.urlsplit(url).hostname or "").lower()
    except ValueError:
        return False
    return host in {"127.0.0.1", "localhost", "::1"}


def _request_http_shutdown(url: str, token: str) -> None:
    if not url or not _is_loopback_endpoint(url):
        return
    headers: dict[str, str] = {"Content-Type": "application/json"}
    if token:
        headers["X-Companion-Token"] = token
    req = urllib.request.Request(f"{url.rstrip('/')}/v1/shutdown", data=b"{}", headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=1.5):
            pass
    except Exception:  # noqa: BLE001 - older sidecars (<3.5.4) may return 404 or already be exiting
        pass


def _terminate_pid(pid: int) -> None:
    if pid <= 0 or pid == os.getpid():
        return
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = ctypes.windll.kernel32
            PROCESS_TERMINATE = 0x0001
            SYNCHRONIZE = 0x00100000
            handle = kernel32.OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, False, int(pid))
            if handle:
                try:
                    kernel32.TerminateProcess(handle, 0)
                    kernel32.WaitForSingleObject(handle, 3000)
                finally:
                    kernel32.CloseHandle(handle)
        except Exception:  # noqa: BLE001
            pass
    else:
        try:
            os.kill(pid, 15)
        except OSError:
            pass


def _terminate_runtime_sidecar_processes(runtime_dir: Path) -> int:
    """On Windows, terminate any tiyouju-companion.exe running directly out of ``runtime_dir``."""
    if os.name != "nt":
        return 0
    try:
        import ctypes
        from ctypes import wintypes

        target_root = str(runtime_dir.resolve()).casefold().rstrip("\\") + "\\"
        TH32CS_SNAPPROCESS = 0x00000002
        PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
        PROCESS_TERMINATE = 0x0001
        SYNCHRONIZE = 0x00100000

        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_void_p),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", wintypes.LONG),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260),
            ]

        kernel32 = ctypes.windll.kernel32
        snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap in (0, -1, ctypes.c_void_p(-1).value):
            return 0
        killed = 0
        try:
            entry = PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
            cur_pid = os.getpid()
            while ok:
                pid = int(entry.th32ProcessID)
                exe_name = str(entry.szExeFile or "").casefold()
                if pid > 0 and pid != cur_pid and exe_name == "tiyouju-companion.exe":
                    handle = kernel32.OpenProcess(
                        PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE, False, pid
                    )
                    if handle:
                        try:
                            buf = ctypes.create_unicode_buffer(1024)
                            size = wintypes.DWORD(len(buf))
                            if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                                image_path = str(buf.value or "").casefold()
                                if image_path.startswith(target_root):
                                    kernel32.TerminateProcess(handle, 0)
                                    kernel32.WaitForSingleObject(handle, 3000)
                                    killed += 1
                        finally:
                            kernel32.CloseHandle(handle)
                ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            kernel32.CloseHandle(snap)
        return killed
    except Exception:  # noqa: BLE001
        return 0


def stop_companion_sidecar(*, stop_external: bool = True) -> None:
    """Stop any managed or launcher-started local Companion Sidecar and clear endpoint."""
    global _MANAGED_SIDECAR_PROC, _MANAGED_SIDECAR_LOG, _MANAGED_SIDECAR_URL, _MANAGED_SIDECAR_TOKEN
    with _LOCK:
        _invalidate_health_cache()
        proc = _MANAGED_SIDECAR_PROC
        log_stream = _MANAGED_SIDECAR_LOG
        managed_url = _MANAGED_SIDECAR_URL
        managed_token = _MANAGED_SIDECAR_TOKEN
        _MANAGED_SIDECAR_PROC = None
        _MANAGED_SIDECAR_LOG = None
        _MANAGED_SIDECAR_URL = ""
        _MANAGED_SIDECAR_TOKEN = ""
        companion_client.set_managed_endpoint(None, None)
        if proc is not None and proc.poll() is None:
            if managed_url:
                _request_http_shutdown(managed_url, managed_token)
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except Exception:  # noqa: BLE001
                try:
                    proc.kill()
                    proc.wait(timeout=1.5)
                except Exception:  # noqa: BLE001
                    pass
        if log_stream is not None:
            try:
                log_stream.close()
            except Exception:  # noqa: BLE001
                pass

        if stop_external:
            ext_url = str(os.environ.get("QB_COMPANION_URL") or "").strip()
            ext_token = str(os.environ.get("QB_COMPANION_TOKEN") or "").strip()
            ext_pid_raw = str(os.environ.get("QB_COMPANION_PID") or "").strip()
            if ext_url and _is_loopback_endpoint(ext_url):
                _request_http_shutdown(ext_url, ext_token)
                if ext_pid_raw.isdigit():
                    _terminate_pid(int(ext_pid_raw))
                os.environ.pop("QB_COMPANION_URL", None)
                os.environ.pop("QB_COMPANION_TOKEN", None)
                os.environ.pop("QB_COMPANION_PID", None)
            elif ext_pid_raw.isdigit():
                _terminate_pid(int(ext_pid_raw))
                os.environ.pop("QB_COMPANION_PID", None)
            _terminate_runtime_sidecar_processes(plugin_runtime_dir(PLUGIN_COMPANION))


atexit.register(lambda: stop_companion_sidecar(stop_external=False))


def ensure_companion_running(*, raise_on_fail: bool = False) -> bool:
    """Ensure the Companion Sidecar is running when enabled; returns True if reachable."""
    global _MANAGED_SIDECAR_PROC, _MANAGED_SIDECAR_LOG, _MANAGED_SIDECAR_URL, _MANAGED_SIDECAR_TOKEN
    with _LOCK:
        if not is_companion_enabled():
            return False
        if companion_client.has_test_override():
            return True
        entitlement = check_entitlement(PLUGIN_COMPANION)
        if not entitlement.get("granted"):
            stop_companion_sidecar(stop_external=True)
            if raise_on_fail:
                raise PluginError("当前账号尚未获得该插件的使用授权。", status=403)
            return False
        # Already reachable via external QB_COMPANION_URL or managed proc
        if _MANAGED_SIDECAR_PROC is not None and _MANAGED_SIDECAR_PROC.poll() is None and _MANAGED_SIDECAR_URL:
            companion_client.set_managed_endpoint(_MANAGED_SIDECAR_URL, _MANAGED_SIDECAR_TOKEN)
            if companion_client.health(timeout=1.0) is not None:
                return True
        ext_url = str(os.environ.get("QB_COMPANION_URL") or "").strip()
        if ext_url and companion_client.health(timeout=1.0) is not None:
            return True

        stop_companion_sidecar()
        found = find_installed_companion_runtime()
        if found is None:
            if raise_on_fail:
                raise PluginError("尚未安装独立伴学引擎程序，请先完成安装。", status=400)
            return False

        mode, base_cmd, cwd = found
        migrate_legacy_companion_data()
        comp_data_dir = plugin_user_data_dir(PLUGIN_COMPANION)
        comp_data_dir.mkdir(parents=True, exist_ok=True)

        port = _ephemeral_port()
        token = secrets.token_urlsafe(32)
        cmd = [*base_cmd, "--host", "127.0.0.1", "--port", str(port), "--data-root", str(comp_data_dir)]
        dev_monitor = str(os.environ.get("TIYOUJU_COMPANION_DEV_MONITOR") or "").strip().lower() in {"1", "true", "yes"}
        if mode == "source" and dev_monitor:
            cmd.append("--dev-monitor")

        log_dir = plugins_data_root() / PLUGIN_COMPANION / "monitor"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_stream = (log_dir / "sidecar.log").open("ab", buffering=0)
        child_env = os.environ.copy()
        child_env["TIYOUJU_COMPANION_TOKEN"] = token
        child_env["QB_DATA_ROOT"] = str(comp_data_dir)
        child_env["TIYOUJU_COMPANION_DATA_ROOT"] = str(comp_data_dir)
        child_env["TIYOUJU_HOST_LLM_TOKEN"] = _HOST_LLM_TOKEN

        creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(cwd),
                env=child_env,
                stdin=subprocess.DEVNULL,
                stdout=log_stream,
                stderr=subprocess.STDOUT,
                creationflags=creation_flags,
            )
        except Exception as exc:  # noqa: BLE001
            log_stream.close()
            if raise_on_fail:
                raise PluginError(f"启动独立伴学引擎失败：{exc}", status=500) from exc
            logger.warning("Failed to launch companion sidecar: %s", exc)
            return False

        url = f"http://127.0.0.1:{port}"
        if not _wait_sidecar_health(url, proc):
            _MANAGED_SIDECAR_PROC = proc
            _MANAGED_SIDECAR_LOG = log_stream
            stop_companion_sidecar()
            if raise_on_fail:
                raise PluginError("独立伴学引擎启动超时，请查看插件日志或重新安装。", status=500)
            return False

        _MANAGED_SIDECAR_PROC = proc
        _MANAGED_SIDECAR_LOG = log_stream
        _MANAGED_SIDECAR_URL = url
        _MANAGED_SIDECAR_TOKEN = token
        companion_client.set_managed_endpoint(url, token)
        _invalidate_health_cache()
        return True


def _replace_dir_with_retry(src: Path, dst: Path, *, runtime_root: Path, retries: int = 12, delay: float = 0.2) -> None:
    last_exc: OSError | None = None
    for attempt in range(max(1, retries)):
        try:
            os.replace(src, dst)
            return
        except OSError as exc:
            last_exc = exc
            if attempt in {0, 2}:
                _terminate_runtime_sidecar_processes(runtime_root)
            time.sleep(delay)
    raise PluginError(
        f"替换插件程序目录失败（文件正被其他进程占用：{last_exc}），请关闭白板页面后重试或重启软件再更新。", status=500
    ) from last_exc


def _extract_companion_archive(archive_bytes: bytes) -> dict[str, Any]:
    if not archive_bytes:
        raise PluginError("插件压缩包为空。")
    if len(archive_bytes) > MAX_PLUGIN_ARCHIVE_BYTES:
        raise PluginError("插件包体积超过安全上限（220 MB）。", status=413)

    try:
        zf = zipfile.ZipFile(io.BytesIO(archive_bytes))
    except zipfile.BadZipFile as exc:
        raise PluginError("不是有效的 .tugplugin / .zip 插件安装包。") from exc

    with zf:
        infos = [info for info in zf.infolist() if not info.is_dir()]
        if not infos:
            raise PluginError("插件压缩包中没有任何文件。")
        if len(infos) > MAX_PLUGIN_ARCHIVE_FILES:
            raise PluginError("插件压缩包文件数量异常，已拒绝安装。")

        normalized_entries: list[tuple[zipfile.ZipInfo, Path]] = []
        total_uncompressed = 0
        for info in infos:
            raw_name = info.filename.replace("\\", "/").lstrip("/")
            parts = [p for p in raw_name.split("/") if p and p != "."]
            if not parts or any(p == ".." for p in parts):
                raise PluginError("插件压缩包包含非法路径，已拒绝安装。")
            if ":" in parts[0]:
                raise PluginError("插件压缩包包含绝对盘符路径，已拒绝安装。")
            total_uncompressed += int(info.file_size)
            if total_uncompressed > MAX_PLUGIN_ARCHIVE_BYTES * 3:
                raise PluginError("插件解压后体积超过安全上限，已拒绝安装。", status=413)
            normalized_entries.append((info, Path(*parts)))

        # Unwrap single top-level directory if present (e.g. tiyouju-companion/tiyouju-companion.exe)
        top_dirs = {rel.parts[0] for _, rel in normalized_entries if len(rel.parts) > 1}
        has_root_files = any(len(rel.parts) == 1 for _, rel in normalized_entries)
        strip_prefix = len(top_dirs) == 1 and not has_root_files

        rel_paths: list[tuple[zipfile.ZipInfo, Path]] = []
        for info, rel in normalized_entries:
            final_rel = Path(*rel.parts[1:]) if strip_prefix else rel
            if not final_rel.parts:
                continue
            rel_paths.append((info, final_rel))

        has_exe = any(rel.as_posix().lower() == "tiyouju-companion.exe" for _, rel in rel_paths)
        if not has_exe:
            raise PluginError("插件安装包缺少 tiyouju-companion.exe 主程序，请确认选择了正确的伴学插件包。")

        runtime_dir = plugin_runtime_dir(PLUGIN_COMPANION)
        stage_dir = runtime_dir.parent / f"runtime.staging.{secrets.token_hex(4)}"
        backup_dir = runtime_dir.parent / f"runtime.old.{secrets.token_hex(4)}"
        stage_dir.mkdir(parents=True, exist_ok=True)
        try:
            for info, rel in rel_paths:
                dest = (stage_dir / rel).resolve()
                if not dest.is_relative_to(stage_dir.resolve()):
                    raise PluginError("检测到非法解压路径，已拒绝安装。")
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src_stream, dest.open("wb") as dst_stream:
                    shutil.copyfileobj(src_stream, dst_stream)

            manifest_version = ""
            manifest_min_host = ""
            manifest_file = stage_dir / "manifest.json"
            if manifest_file.is_file():
                try:
                    manifest_data = json.loads(manifest_file.read_text(encoding="utf-8"))
                    if isinstance(manifest_data, dict):
                        manifest_version = str(manifest_data.get("version") or "").strip()
                        manifest_min_host = str(manifest_data.get("min_host_version") or "").strip()
                except (OSError, ValueError):
                    pass
            if manifest_min_host and not _host_meets_min_version(manifest_min_host):
                ver_label = f"（v{manifest_version}）" if manifest_version else ""
                raise PluginError(
                    f"该伴学插件安装包{ver_label}需要题有据主程序 ≥ v{manifest_min_host}（当前为 v{APP_VERSION}），请先升级题有据主程序再安装。",
                    status=400,
                )

            exe_path = stage_dir / "tiyouju-companion.exe"
            if os.name == "nt" and exe_path.stat().st_size > 1024:
                try:
                    ver_out = subprocess.check_output(
                        [str(exe_path), "--version"],
                        cwd=str(stage_dir),
                        timeout=10.0,
                        stderr=subprocess.STDOUT,
                        text=True,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                    ).strip()
                    if ver_out and not manifest_version:
                        manifest_version = ver_out
                except Exception as exc:  # noqa: BLE001
                    raise PluginError(f"插件程序自检失败，无法运行：{exc}") from exc

            stop_companion_sidecar(stop_external=True)
            if runtime_dir.exists():
                if backup_dir.exists():
                    shutil.rmtree(backup_dir, ignore_errors=True)
                _replace_dir_with_retry(runtime_dir, backup_dir, runtime_root=runtime_dir)
            _replace_dir_with_retry(stage_dir, runtime_dir, runtime_root=runtime_dir)
            if backup_dir.exists():
                shutil.rmtree(backup_dir, ignore_errors=True)

            return {
                "source": "archive",
                "version": manifest_version or "installed",
                "installed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "sha256": hashlib.sha256(archive_bytes).hexdigest(),
            }
        except Exception:
            shutil.rmtree(stage_dir, ignore_errors=True)
            if not runtime_dir.exists() and backup_dir.exists():
                try:
                    os.replace(backup_dir, runtime_dir)
                except OSError:
                    pass
            raise


def install_plugin_archive(plugin_id: str, archive_bytes: bytes) -> dict[str, Any]:
    if plugin_id != PLUGIN_COMPANION:
        raise PluginError("该内置插件已随主程序自带，直接开启即可，无需导入安装包。")
    with _LOCK:
        entitlement = check_entitlement(plugin_id)
        if not entitlement.get("granted"):
            raise PluginError("当前账号尚未获得该插件的使用授权。", status=403)
        meta = _extract_companion_archive(archive_bytes)
        state = load_state(persist_if_missing=True)
        state["installed"][PLUGIN_COMPANION] = meta
        state["enabled"][PLUGIN_WHITEBOARD] = True
        state["enabled"][PLUGIN_COMPANION] = True
        save_state(state)
        started = ensure_companion_running(raise_on_fail=False)
        return {"ok": True, "plugin": get_plugin_payload(PLUGIN_COMPANION), "started": started}


def _fetch_online_plugin_catalog() -> dict[str, Any]:
    url = str(os.environ.get("QB_PLUGIN_MANIFEST_URL") or DEFAULT_PLUGIN_MANIFEST_URL).strip()
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "TiYouJu-PluginManager/1"})
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            body = json.loads(resp.read(512 * 1024).decode("utf-8"))
    except Exception as exc:  # noqa: BLE001
        raise PluginError(
            f"无法连接官方扩展目录（{exc}），你可以选择「导入本地插件包」进行离线安装。", status=502
        ) from exc
    if not isinstance(body, dict):
        raise PluginError("官方扩展目录响应格式异常。", status=502)
    return body


def _parse_version_tuple(raw: str) -> tuple[int, ...] | None:
    clean = str(raw or "").strip().lstrip("vV")
    match = re.match(r"^(\d+(?:\.\d+)*)", clean)
    if not match:
        return None
    return tuple(int(part) for part in match.group(1).split("."))


def _compare_versions(current: str, latest: str) -> int | None:
    cur_t = _parse_version_tuple(current)
    lat_t = _parse_version_tuple(latest)
    if cur_t is None or lat_t is None:
        return None
    width = max(len(cur_t), len(lat_t))
    cur_pad = cur_t + (0,) * (width - len(cur_t))
    lat_pad = lat_t + (0,) * (width - len(lat_t))
    if lat_pad > cur_pad:
        return 1
    if lat_pad < cur_pad:
        return -1
    return 0


def _host_meets_min_version(min_host_version: str) -> bool:
    clean = str(min_host_version or "").strip()
    if not clean:
        return True
    cmp_val = _compare_versions(APP_VERSION, clean)
    return cmp_val is None or cmp_val <= 0


def _find_online_plugin_entry(plugin_id: str) -> dict[str, Any] | None:
    catalog = _fetch_online_plugin_catalog()
    plugins_raw = catalog.get("plugins")
    plugins_list: list[Any] = plugins_raw if isinstance(plugins_raw, list) else []
    return next((item for item in plugins_list if isinstance(item, dict) and item.get("id") == plugin_id), None)


def _download_online_plugin_archive(entry: dict[str, Any]) -> bytes:
    download_url = str(entry.get("download_url") or "").strip()
    expected_sha = str(entry.get("sha256") or "").strip().lower()
    parsed_dl = urllib.parse.urlsplit(download_url)
    if parsed_dl.scheme not in {"https", "http"}:
        raise PluginError("插件下载地址协议无效。", status=502)

    req = urllib.request.Request(download_url, headers={"User-Agent": "TiYouJu-PluginManager/1"})
    try:
        with urllib.request.urlopen(req, timeout=120.0) as resp:
            archive_bytes = resp.read(MAX_PLUGIN_ARCHIVE_BYTES + 1)
    except Exception as exc:  # noqa: BLE001
        raise PluginError(f"下载插件安装包失败：{exc}", status=502) from exc
    if len(archive_bytes) > MAX_PLUGIN_ARCHIVE_BYTES:
        raise PluginError("下载的插件安装包体积超过安全上限。", status=413)
    if expected_sha:
        actual_sha = hashlib.sha256(archive_bytes).hexdigest().lower()
        if actual_sha != expected_sha:
            raise PluginError("插件安装包校验失败（SHA-256 不一致），已取消安装。", status=502)
    return archive_bytes


def check_plugin_update(plugin_id: str) -> dict[str, Any]:
    """Check whether a newer online build exists for an installed sidecar plugin."""
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        raise PluginError("未找到该插件。", status=404)
    if spec["kind"] == "builtin":
        return {
            "ok": True,
            "plugin_id": plugin_id,
            "installed": True,
            "builtin": True,
            "current_version": APP_VERSION,
            "latest_version": APP_VERSION,
            "has_update": False,
            "download_available": False,
            "source": "builtin",
            "notes": "",
        }

    state = load_state()
    installed = is_plugin_installed(plugin_id)
    installed_meta = state.get("installed", {}).get(plugin_id)
    current_version = get_plugin_version(plugin_id, state=state)
    current_sha = str(installed_meta.get("sha256") or "").strip().lower() if isinstance(installed_meta, dict) else ""
    current_source = str(installed_meta.get("source") or "").strip() if isinstance(installed_meta, dict) else ""

    entry = _find_online_plugin_entry(plugin_id)
    if not entry or not entry.get("download_url"):
        return {
            "ok": True,
            "plugin_id": plugin_id,
            "installed": installed,
            "builtin": False,
            "current_version": current_version,
            "latest_version": "",
            "has_update": False,
            "download_available": False,
            "source": current_source,
            "notes": "",
        }

    latest_version = str(entry.get("version") or "").strip()
    latest_sha = str(entry.get("sha256") or "").strip().lower()
    min_host_version = str(entry.get("min_host_version") or "").strip()
    compatible = _host_meets_min_version(min_host_version)
    notes = str(entry.get("notes") or entry.get("release_notes") or "").strip()

    has_update = False
    cmp_ver = _compare_versions(current_version, latest_version) if installed else None
    if installed and compatible:
        if cmp_ver is not None:
            has_update = cmp_ver > 0 or bool(cmp_ver == 0 and latest_sha and current_sha and latest_sha != current_sha)
        elif latest_sha and current_sha:
            has_update = latest_sha != current_sha
        elif latest_version and latest_version != current_version:
            has_update = True

    return {
        "ok": True,
        "plugin_id": plugin_id,
        "installed": installed,
        "builtin": False,
        "current_version": current_version,
        "latest_version": latest_version,
        "has_update": has_update,
        "local_newer": cmp_ver is not None and cmp_ver < 0,
        "compatible": compatible,
        "requires_host_upgrade": not compatible,
        "min_host_version": min_host_version,
        "download_available": True,
        "source": current_source,
        "notes": notes,
    }


def update_plugin(plugin_id: str) -> dict[str, Any]:
    """Download, verify, and atomically upgrade a sidecar plugin in place while preserving user data."""
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        raise PluginError("未找到该插件。", status=404)
    if spec["kind"] == "builtin":
        raise PluginError("内置插件随主程序一同更新，无需单独升级。", status=400)

    with _LOCK:
        entitlement = check_entitlement(plugin_id)
        if not entitlement.get("granted"):
            raise PluginError("当前账号尚未获得该插件的使用授权。", status=403)

        state = load_state(persist_if_missing=True)
        was_enabled = is_plugin_enabled(plugin_id)
        installed_meta = state.get("installed", {}).get(plugin_id)
        previous_version = str(installed_meta.get("version") or "").strip() if isinstance(installed_meta, dict) else ""

        entry = _find_online_plugin_entry(plugin_id)
        if not entry or not entry.get("download_url"):
            raise PluginError("官方云端暂未发布该插件的在线更新包，你可以通过「导入更新包」手动升级。", status=404)
        min_host_version = str(entry.get("min_host_version") or "").strip()
        if min_host_version and not _host_meets_min_version(min_host_version):
            latest_ver = str(entry.get("version") or "").strip()
            ver_tag = f" v{latest_ver}" if latest_ver else ""
            raise PluginError(
                f"云端新版插件{ver_tag}需要题有据主程序 ≥ v{min_host_version}（当前为 v{APP_VERSION}），请先升级题有据主程序。",
                status=400,
            )
        archive_bytes = _download_online_plugin_archive(entry)
        meta = _extract_companion_archive(archive_bytes)
        meta["source"] = "online"
        if entry.get("version"):
            meta["version"] = str(entry["version"])

        state = load_state(persist_if_missing=True)
        state["installed"][PLUGIN_COMPANION] = meta
        if was_enabled or not previous_version:
            state["enabled"][PLUGIN_WHITEBOARD] = True
            state["enabled"][PLUGIN_COMPANION] = True
        save_state(state)

        started = (
            ensure_companion_running(raise_on_fail=True) if state["enabled"].get(PLUGIN_COMPANION, False) else False
        )
        return {
            "ok": True,
            "updated": True,
            "previous_version": previous_version,
            "version": str(meta.get("version") or ""),
            "plugin": get_plugin_payload(PLUGIN_COMPANION),
            "started": started,
            "data_preserved": True,
        }


def install_plugin(plugin_id: str) -> dict[str, Any]:
    """Install (if needed) and immediately enable a plugin."""
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        raise PluginError("未找到该插件。", status=404)

    with _LOCK:
        if spec["kind"] == "builtin":
            return set_plugin_enabled(plugin_id, True)

        entitlement = check_entitlement(plugin_id)
        if not entitlement.get("granted"):
            raise PluginError("当前账号尚未获得该插件的使用授权。", status=403)

        # 1) Already installed in user runtime dir or explicit env exe
        if find_installed_companion_runtime() is not None:
            state = load_state(persist_if_missing=True)
            state["enabled"][PLUGIN_WHITEBOARD] = True
            state["enabled"][PLUGIN_COMPANION] = True
            save_state(state)
            started = ensure_companion_running(raise_on_fail=True)
            return {"ok": True, "plugin": get_plugin_payload(PLUGIN_COMPANION), "started": started}

        # 2) Local developer sibling repo checkout / prebuilt binary
        sibling = _sibling_companion_repo()
        if sibling is not None:
            dist_dir = sibling / "dist" / "tiyouju-companion"
            dist_exe = dist_dir / "tiyouju-companion.exe"
            state = load_state(persist_if_missing=True)
            if dist_exe.is_file() and str(
                os.environ.get("TIYOUJU_COMPANION_COPY_LOCAL_DIST") or ""
            ).strip().lower() in {"1", "true", "yes"}:
                runtime_dir = plugin_runtime_dir(PLUGIN_COMPANION)
                stop_companion_sidecar()
                if runtime_dir.exists():
                    shutil.rmtree(runtime_dir, ignore_errors=True)
                shutil.copytree(dist_dir, runtime_dir)
                state["installed"][PLUGIN_COMPANION] = {
                    "source": "local_dist",
                    "version": "local-build",
                    "installed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                }
            else:
                state["installed"][PLUGIN_COMPANION] = {
                    "source": "dev_repo",
                    "version": "dev-local",
                    "installed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                }
            state["enabled"][PLUGIN_WHITEBOARD] = True
            state["enabled"][PLUGIN_COMPANION] = True
            save_state(state)
            started = ensure_companion_running(raise_on_fail=True)
            return {"ok": True, "plugin": get_plugin_payload(PLUGIN_COMPANION), "started": started}

        # 3) Online free download from official Cloudflare R2 plugin catalog
        entry = _find_online_plugin_entry(plugin_id)
        if not entry or not entry.get("download_url"):
            raise PluginError(
                "官方云端暂未发布该插件的在线下载包，你可以通过「导入本地插件包（.tugplugin）」离线安装。", status=404
            )
        min_host_version = str(entry.get("min_host_version") or "").strip()
        if min_host_version and not _host_meets_min_version(min_host_version):
            latest_ver = str(entry.get("version") or "").strip()
            ver_tag = f" v{latest_ver}" if latest_ver else ""
            raise PluginError(
                f"云端插件{ver_tag}需要题有据主程序 ≥ v{min_host_version}（当前为 v{APP_VERSION}），请先升级题有据主程序。",
                status=400,
            )
        archive_bytes = _download_online_plugin_archive(entry)

        meta = _extract_companion_archive(archive_bytes)
        meta["source"] = "online"
        if entry.get("version"):
            meta["version"] = str(entry["version"])
        state = load_state(persist_if_missing=True)
        state["installed"][PLUGIN_COMPANION] = meta
        state["enabled"][PLUGIN_WHITEBOARD] = True
        state["enabled"][PLUGIN_COMPANION] = True
        save_state(state)
        started = ensure_companion_running(raise_on_fail=True)
        return {"ok": True, "plugin": get_plugin_payload(PLUGIN_COMPANION), "started": started}


def set_plugin_enabled(plugin_id: str, enabled: bool) -> dict[str, Any]:
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        raise PluginError("未找到该插件。", status=404)

    with _LOCK:
        state = load_state(persist_if_missing=True)
        cascade_disabled: list[str] = []
        cascade_enabled: list[str] = []

        if enabled:
            entitlement = check_entitlement(plugin_id)
            if not entitlement.get("granted"):
                raise PluginError("当前账号尚未获得该插件的使用授权。", status=403)
            if spec["kind"] == "sidecar" and not is_plugin_installed(plugin_id):
                raise PluginError("该插件尚未安装，请先点击「免费安装」。", status=400)
            for dep in spec["depends_on"]:
                if not state["enabled"].get(dep, False):
                    state["enabled"][dep] = True
                    cascade_enabled.append(dep)
            state["enabled"][plugin_id] = True
            save_state(state)
            if plugin_id == PLUGIN_COMPANION:
                ensure_companion_running(raise_on_fail=False)
        else:
            state["enabled"][plugin_id] = False
            for other in PLUGIN_CATALOG:
                if plugin_id in other["depends_on"] and state["enabled"].get(other["id"], False):
                    state["enabled"][other["id"]] = False
                    cascade_disabled.append(other["id"])
            save_state(state)
            if plugin_id == PLUGIN_COMPANION or PLUGIN_COMPANION in cascade_disabled:
                stop_companion_sidecar()

        return {
            "ok": True,
            "plugin": get_plugin_payload(plugin_id),
            "cascade_enabled": cascade_enabled,
            "cascade_disabled": cascade_disabled,
        }


def uninstall_plugin(plugin_id: str) -> dict[str, Any]:
    """Uninstall sidecar runtime binaries without touching user data under data/."""
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        raise PluginError("未找到该插件。", status=404)
    if spec["kind"] == "builtin":
        raise PluginError("内置插件不支持卸载，你可以随时关闭停用它。", status=400)

    with _LOCK:
        stop_companion_sidecar()
        runtime_dir = plugin_runtime_dir(plugin_id)
        if runtime_dir.exists():
            shutil.rmtree(runtime_dir, ignore_errors=True)
        state = load_state(persist_if_missing=True)
        state["enabled"][plugin_id] = False
        state["installed"].pop(plugin_id, None)
        save_state(state)
        return {"ok": True, "plugin": get_plugin_payload(plugin_id), "data_preserved": True}


def dismiss_prompt(plugin_id: str) -> dict[str, Any]:
    if plugin_id not in PLUGIN_BY_ID:
        raise PluginError("未找到该插件。", status=404)
    with _LOCK:
        state = load_state(persist_if_missing=True)
        dismissed = set(state.get("dismissed_prompts") or [])
        dismissed.add(plugin_id)
        state["dismissed_prompts"] = sorted(dismissed)
        save_state(state)
        return {"ok": True, "plugin_id": plugin_id, "dismissed_prompts": state["dismissed_prompts"]}


def detect_onenote_desktop() -> bool:
    """Fast, zero-COM detection of desktop OneNote presence on Windows."""
    global _ONENOTE_DETECT_CACHE
    now = time.monotonic()
    if _ONENOTE_DETECT_CACHE is not None and now - _ONENOTE_DETECT_CACHE[0] < 300.0:
        return _ONENOTE_DETECT_CACHE[1]
    detected = False
    if os.name == "nt":
        try:
            import winreg

            for root_key in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
                try:
                    with winreg.OpenKey(root_key, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\ONENOTE.EXE"):
                        detected = True
                        break
                except OSError:
                    continue
        except Exception:  # noqa: BLE001
            detected = False
    _ONENOTE_DETECT_CACHE = (now, detected)
    return detected


# ---------------------------------------------------------------------------
# Companion dedicated override API key (optional advanced user setting)
# ---------------------------------------------------------------------------


def _companion_override_key_path() -> Path:
    return plugin_user_data_dir(PLUGIN_COMPANION) / "companion-override-key.dat"


def _protect_secret_bytes(raw: bytes) -> bytes:
    if os.name == "nt":
        store = credential_settings._load_store()
        return b"DPAPI1:" + store._transform(raw, protect=True)
    return b"PLAIN1:" + base64.b64encode(raw)


def _unprotect_secret_bytes(blob: bytes) -> bytes:
    if blob.startswith(b"DPAPI1:"):
        store = credential_settings._load_store()
        return store._transform(blob[7:], protect=False)
    if blob.startswith(b"PLAIN1:"):
        return base64.b64decode(blob[7:])
    raise PluginError("伴学专用密钥文件格式无法识别。")


def _mask_key(raw_key: str) -> str:
    clean = str(raw_key or "").strip()
    if not clean:
        return ""
    if len(clean) <= 8:
        return "****"
    return f"{clean[:4]}…{clean[-4:]}"


def load_companion_override_key(*, include_secret: bool = False) -> dict[str, Any]:
    path = _companion_override_key_path()
    empty: dict[str, Any] = {"configured": False, "provider": "", "model": "", "base_url": "", "masked": ""}
    if not path.is_file():
        return empty
    try:
        plain = _unprotect_secret_bytes(path.read_bytes())
        parsed = json.loads(plain.decode("utf-8"))
        if not isinstance(parsed, dict):
            return empty
        api_key = str(parsed.get("api_key") or "").strip()
        provider = str(parsed.get("provider") or "").strip()
        model = str(parsed.get("model") or "").strip()
        base_url = str(parsed.get("base_url") or "").strip()
        if not api_key or not provider:
            return empty
        out: dict[str, Any] = {
            "configured": True,
            "provider": provider,
            "model": model,
            "base_url": base_url,
            "masked": _mask_key(api_key),
        }
        if include_secret:
            out["api_key"] = api_key
        return out
    except Exception:  # noqa: BLE001
        return empty


def save_companion_override_key(*, provider: str, api_key: str, model: str = "", base_url: str = "") -> dict[str, Any]:
    clean_prov = str(provider or "").strip()
    if clean_prov not in provider_catalog.ANSWER_DEFAULTS:
        raise PluginError("请选择有效的服务商。")
    clean_key = str(api_key or "").strip()
    existing = load_companion_override_key(include_secret=True)
    if not clean_key:
        if existing.get("configured") and existing.get("provider") == clean_prov:
            clean_key = str(existing.get("api_key") or "")
        else:
            raise PluginError("请输入伴学专用 API 密钥。")
    clean_model = str(model or "").strip() or str(provider_catalog.ANSWER_DEFAULTS[clean_prov]["model"])
    clean_url = str(base_url or "").strip().rstrip("/")
    if clean_url and not clean_url.startswith(("https://", "http://")):
        raise PluginError("自定义接口地址必须以 http:// 或 https:// 开头。")
    payload = {"provider": clean_prov, "model": clean_model, "base_url": clean_url, "api_key": clean_key}
    protected = _protect_secret_bytes(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
    _atomic_write_bytes(_companion_override_key_path(), protected)
    return load_companion_override_key(include_secret=False)


def clear_companion_override_key() -> dict[str, Any]:
    path = _companion_override_key_path()
    try:
        if path.is_file():
            path.unlink()
    except OSError:
        pass
    return load_companion_override_key(include_secret=False)


# ---------------------------------------------------------------------------
# Public API payloads
# ---------------------------------------------------------------------------


def _is_enabled_from_state(plugin_id: str, state: dict[str, Any]) -> bool:
    spec = PLUGIN_BY_ID.get(plugin_id)
    if spec is None:
        return False
    enabled_map = state.get("enabled") or {}
    if not bool(enabled_map.get(plugin_id, False)):
        return False
    return all(bool(enabled_map.get(dep, False)) for dep in spec["depends_on"])


def _build_plugin_payload(
    plugin_id: str,
    *,
    state: dict[str, Any],
    dismissed_set: set[str],
    onenote_detected: bool,
    companion_installed: bool | None = None,
    companion_health: dict[str, Any] | None = None,
    companion_health_checked: bool = False,
) -> dict[str, Any]:
    spec = PLUGIN_BY_ID[plugin_id]
    if plugin_id == PLUGIN_COMPANION and companion_installed is not None:
        installed = companion_installed
    else:
        installed = is_plugin_installed(plugin_id)
    enabled = _is_enabled_from_state(plugin_id, state)
    running = False
    health_info: dict[str, Any] | None = None
    if plugin_id == PLUGIN_COMPANION:
        if enabled and installed:
            if companion_client.has_test_override():
                running = True
            else:
                health_info = companion_health if companion_health_checked else _cached_companion_health(timeout=0.6)
                running = health_info is not None
    else:
        running = enabled

    version = get_plugin_version(plugin_id, state=state, health_info=health_info)
    out: dict[str, Any] = {
        "id": spec["id"],
        "name": spec["name"],
        "summary": spec["summary"],
        "kind": spec["kind"],
        "pricing": spec["pricing"],
        "open_source": bool(spec["open_source"]),
        "default_enabled": bool(spec["default_enabled"]),
        "depends_on": list(spec["depends_on"]),
        "slots": list(spec["slots"]),
        "has_settings": bool(spec["has_settings"]),
        "installed": installed,
        "enabled": enabled,
        "running": running,
        "version": version,
        "entitlement": check_entitlement(plugin_id),
        "prompt_dismissed": plugin_id in dismissed_set,
        "discovery_prompt": spec["discovery_prompt"],
    }
    if plugin_id == PLUGIN_COMPANION:
        out["can_install_local"] = _can_install_companion_locally()
        out["override_key"] = load_companion_override_key(include_secret=False)
    if plugin_id == PLUGIN_ONENOTE:
        out["onenote_detected"] = onenote_detected
    return out


def get_plugin_payload(plugin_id: str) -> dict[str, Any]:
    state = load_state()
    dismissed_set = set(state.get("dismissed_prompts") or [])
    onenote_ok = detect_onenote_desktop() if plugin_id == PLUGIN_ONENOTE else False
    return _build_plugin_payload(plugin_id, state=state, dismissed_set=dismissed_set, onenote_detected=onenote_ok)


def list_plugins_payload() -> dict[str, Any]:
    state = load_state()
    dismissed_list = list(state.get("dismissed_prompts") or [])
    dismissed_set = set(dismissed_list)
    onenote_ok = detect_onenote_desktop()
    comp_installed = is_plugin_installed(PLUGIN_COMPANION)
    comp_enabled = _is_enabled_from_state(PLUGIN_COMPANION, state)
    comp_health: dict[str, Any] | None = None
    comp_health_checked = False
    if comp_installed and comp_enabled and not companion_client.has_test_override():
        comp_health = _cached_companion_health(timeout=0.6)
        comp_health_checked = True
    return {
        "ok": True,
        "app_version": APP_VERSION,
        "host_api_version": 2,
        "plugins": [
            _build_plugin_payload(
                spec["id"],
                state=state,
                dismissed_set=dismissed_set,
                onenote_detected=onenote_ok,
                companion_installed=comp_installed if spec["id"] == PLUGIN_COMPANION else None,
                companion_health=comp_health,
                companion_health_checked=comp_health_checked,
            )
            for spec in PLUGIN_CATALOG
        ],
        "dismissed_prompts": dismissed_list,
        "onenote_detected": onenote_ok,
    }


def active_plugins_payload() -> dict[str, Any]:
    """Fast bootstrap payload consumed by Whiteboard, Eagle, and Settings pages."""
    state = load_state()
    dismissed_list = list(state.get("dismissed_prompts") or [])
    dismissed_set = set(dismissed_list)
    onenote_ok = detect_onenote_desktop()
    plugins_map: dict[str, dict[str, Any]] = {}
    for spec in PLUGIN_CATALOG:
        pid = spec["id"]
        installed = True if spec["kind"] == "builtin" else is_plugin_installed(pid)
        enabled = _is_enabled_from_state(pid, state)
        running = enabled
        health_info: dict[str, Any] | None = None
        if pid == PLUGIN_COMPANION:
            if enabled and installed:
                if companion_client.has_test_override():
                    running = True
                else:
                    health_info = _cached_companion_health(timeout=0.5)
                    running = health_info is not None or ensure_companion_running(raise_on_fail=False)
            else:
                running = False
        plugins_map[pid] = {
            "enabled": enabled,
            "installed": installed,
            "running": running,
            "version": get_plugin_version(pid, state=state, health_info=health_info),
            "prompt_dismissed": pid in dismissed_set,
            "discovery_prompt": spec["discovery_prompt"],
            "entitlement": check_entitlement(pid),
        }
    return {
        "ok": True,
        "app_version": APP_VERSION,
        "host_api_version": 2,
        "plugins": plugins_map,
        "dismissed_prompts": dismissed_list,
        "onenote_detected": onenote_ok,
    }
