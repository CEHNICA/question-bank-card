"""题有据 × OpenCode 集成。

核心原则：
1. 在本机准备「题有据专属」的 OpenCode 项目（AGENTS.md / opencode.json / 题有据 Skill）。
2. 严格遵守「一题一会话」：以题目唯一 ID 绑定 OpenCode 会话，即使存在多个 OneNote 练习页也始终进入同一会话。
3. 提供「AI 订正答案」OneNote 入口与「OpenCode 环境检测与首次绑定向导」本地接口。

刻意不做：不建聊天界面、不建会话管理后台、不动 OpenCode 内部数据库、
不重新开发题有据已有的 Skill / CLI / MCP、不在第一版实现跨会话长期记忆系统。
"""

from __future__ import annotations

import base64
import contextlib
import hashlib
import importlib.util
import json
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from django.db import transaction
from django.http import HttpRequest, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

logger = logging.getLogger(__name__)

# 题有据专属 OpenCode 项目的目录名。放在题有据自己的数据目录下，
# 跟着软件走，不污染用户全局 OpenCode 配置。
PROJECT_DIR_NAME = "题有据-数学学习"

# 默认模型：OpenCode 官方免费额度里带图片识别（vision）的模型。
# 不用付费模型，避免在用户未授权的情况下产生付费调用。
DEFAULT_MODEL = "opencode/nemotron-3.5-super-vl-free"

# 固定优先使用的本机服务端口：避免每次重启换随机端口，导致 OpenCode Web 端里
# 保存在 localStorage 的模型选择与「Manage models」开关丢掉。被占用时再退回随机端口。
PREFERRED_OPENCODE_PORT = 18768

# 专属项目默认工具权限：允许读取项目外（如 installed skills/tiyouju 与 OneNote 导出图片），
# 避免批改一道题中途反复弹出「访问项目目录之外的文件」中断界面。
DEFAULT_PERMISSIONS: dict[str, str] = {
    "read": "allow",
    "edit": "allow",
    "glob": "allow",
    "grep": "allow",
    "list": "allow",
    "skill": "allow",
    "bash": "allow",
    "external_directory": "allow",
    "webfetch": "deny",
}

# 显式绕过系统 HTTP/HTTPS 代理，避免本机 127.0.0.1 通信被 Clash/V2Ray 等代理拦截。
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

LINK_LABEL = "AI 订正答案（OpenCode）"
SERVER_STATE_FILE = ".opencode-server.json"
DISCLOSURE_FILE = ".disclosure.json"
BINDING_STATE_FILE = ".binding.json"

# 经本地 OpenCode 验证支持视觉识图的默认免费模型清单（作离线 / 快速兜底列表）。
CURATED_FREE_VISION_MODELS: tuple[dict[str, Any], ...] = (
    {
        "id": "opencode/nemotron-3.5-super-vl-free",
        "name": "Nemotron 3.5 Super VL Free",
        "provider": "opencode",
        "free": True,
        "vision": True,
        "recommended": True,
    },
    {
        "id": "opencode/deepseek-v4.1-flash-free",
        "name": "DeepSeek V4.1 Flash Free",
        "provider": "opencode",
        "free": True,
        "vision": True,
        "recommended": False,
    },
    {
        "id": "opencode/mimo-v2.6-flash-free",
        "name": "MiMo-V2.6-Flash Free",
        "provider": "opencode",
        "free": True,
        "vision": True,
        "recommended": False,
    },
    {
        "id": "opencode/hy4-flash-free",
        "name": "Hy4 flash Free",
        "provider": "opencode",
        "free": True,
        "vision": True,
        "recommended": False,
    },
)

_MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._:/-]+$")

_SERVER_LOCK = threading.Lock()
_DISCLOSURE_LOCK = threading.Lock()
_QUESTION_LOCKS_GUARD = threading.Lock()
_QUESTION_LOCKS: dict[str, threading.Lock] = {}

# 第一次把这一页发去云端之前，先跟老师说清楚这件事。
DISCLOSURE_TEXT = (
    "第一次用「AI 订正答案」，先说清楚一件事：\n\n"
    "点下去之后，这一页的手写照片和题目内容会一起发到 OpenCode 使用的模型服务商那里，"
    "由它来检查并订正。\n\n"
    "对话记录只保存在本机 OpenCode 里，不会自动公开分享。"
)

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent


class OpenCodeError(Exception):
    """OpenCode 集成里需要原样告诉老师的失败原因。"""


def _question_lock(question_id: str) -> threading.Lock:
    key = str(question_id or "").strip()
    with _QUESTION_LOCKS_GUARD:
        lock = _QUESTION_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _QUESTION_LOCKS[key] = lock
        return lock


# ---------------------------------------------------------------- 项目初始化


AGENTS_MD = """# 题有据 · 数学学习

这是一个**数学学习项目**，不是软件开发项目。你的身份是用户的**数学学习伙伴**，而不是机械执行任务的编程 Agent。

## 工作原则

- 使用项目内置「题有据」Skill（`.opencode/skills/tiyouju/`）和现成 OneNote 批改指南（`.opencode/skills/tiyouju/references/onenote-review/SKILL.md`）获取题目及对应的 OneNote 手写解题过程。
- 尊重用户自己的数学思路：先读懂用户实际写出的步骤，准确定位第一处问题并解释原因，再给出最小修改与启发建议；不要把不同的正确解法误判为错误。
- 支持自然交流、概念讨论、启发式教学及持续追问，默认使用中文交流。
- **不要机械地输出任务报告**（像代码 Agent 那样列构建/文件改动清单）。像真正在身边讨论数学题的老师或同学一样直接沟通。
- 不擅自修改原始题库，也不覆盖或删除用户原有手写笔记。

## 本机命令

题有据命令行在本机可用（若全局 `PATH` 未加入，可使用 `%LOCALAPPDATA%\\Programs\\QuestionBankCard\\tiyouju.exe`）：

```powershell
tiyouju locate <题目ID或短码> --json
tiyouju onenote read <题目ID或短码> --page-id <OneNote页面ID> --max-pages 5 --json
```

`tiyouju onenote read` 会返回该页对应的手写步骤截图，**必须实际查看图片**后再判断，不能把「没有抽出纯文本」当成「没有写过程」。

## 隐私与模型使用

手写笔记截图和题目内容会在订正时随请求发送给当前配置的模型服务商。本项目默认选用支持图片识别的免费模型，未经用户明确修改配置前不会切向付费模型。
"""


def _default_opencode_config() -> dict[str, Any]:
    return {
        "$schema": "https://opencode.ai/config.json",
        "model": DEFAULT_MODEL,
        "share": "disabled",
        "snapshot": False,
        "permission": dict(DEFAULT_PERMISSIONS),
    }


def _ensure_config_permissions(config_path: Path) -> None:
    """为已存在的项目级 opencode.json 补齐缺失权限项，保留用户已改过的模型与明确设置。"""
    try:
        loaded = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if not isinstance(loaded, dict):
        return
    perm = loaded.get("permission")
    changed = False
    if perm is None:
        loaded["permission"] = dict(DEFAULT_PERMISSIONS)
        changed = True
    elif isinstance(perm, dict):
        for key, value in DEFAULT_PERMISSIONS.items():
            if key not in perm:
                perm[key] = value
                changed = True
    if changed:
        config_path.write_text(json.dumps(loaded, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _project_config_signature(root: Path) -> str:
    """返回专属项目 opencode.json 的短摘要，用于判断正在跑的服务是否需要平滑重载配置。"""
    try:
        return hashlib.sha256((root / "opencode.json").read_bytes()).hexdigest()[:16]
    except OSError:
        return ""


def project_root() -> Path:
    """题有据专属 OpenCode 项目的绝对路径。"""
    return Path(settings.DATA_ROOT) / "opencode" / PROJECT_DIR_NAME


def _skill_source() -> Path | None:
    """题有据现有 Skill 的来源目录（随包内嵌 / 源码仓库优先，其次本机安装目录）。"""
    candidates: list[Path] = [PROJECT_ROOT / "skills" / "tiyouju"]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "skills" / "tiyouju")
    if getattr(sys, "frozen", False):
        candidates.append(Path(sys.executable).resolve().parent / "skills" / "tiyouju")
    local = os.environ.get("LOCALAPPDATA", "").strip()
    if local:
        candidates.append(Path(local) / "Programs" / "QuestionBankCard" / "skills" / "tiyouju")
        candidates.append(Path(local) / "QuestionBankCard" / "skills" / "tiyouju")
    for candidate in candidates:
        if (candidate / "SKILL.md").is_file():
            return candidate
    return None


def _deploy_skill(dest: Path) -> bool:
    """把题有据现有 Skill 原样复制到 OpenCode 项目里。不重新开发，只搬过去。"""
    source = _skill_source()
    if source is None:
        logger.warning("找不到题有据 Skill 来源目录，OpenCode 项目里没有部署技能")
        return False
    dest.mkdir(parents=True, exist_ok=True)
    for item in source.rglob("*"):
        if item.is_dir() or "__pycache__" in item.parts:
            continue
        target = dest / item.relative_to(source)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.is_file() and target.read_bytes() == item.read_bytes():
            continue
        shutil.copy2(item, target)
    return True


def ensure_project() -> Path:
    """幂等地准备题有据专属 OpenCode 项目。

    重复执行不破坏已有配置：opencode.json 只在缺失时创建，
    用户后来自己改的模型、权限都保留。AGENTS.md 是题有据自己的文件，按最新规范同步。
    """
    root = project_root()
    root.mkdir(parents=True, exist_ok=True)
    (root / ".opencode" / "skills" / "tiyouju").mkdir(parents=True, exist_ok=True)

    agents_md = root / "AGENTS.md"
    if not agents_md.is_file() or agents_md.read_text(encoding="utf-8") != AGENTS_MD:
        agents_md.write_text(AGENTS_MD, encoding="utf-8")

    config_path = root / "opencode.json"
    if not config_path.is_file():
        config_path.write_text(
            json.dumps(_default_opencode_config(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
    else:
        _ensure_config_permissions(config_path)

    _deploy_skill(root / ".opencode" / "skills" / "tiyouju")
    return root


# ---------------------------------------------------------------- OpenCode 服务与环境检测


def _opencode_exe() -> str | None:
    """找 opencode 可执行文件。找不到就明说，不静默失败。"""
    found = shutil.which("opencode")
    if found:
        return found
    local = os.environ.get("LOCALAPPDATA", "")
    if local:
        for candidate in (
            Path(local) / "Programs" / "opencode" / "opencode.exe",
            Path(local) / "Programs" / "opencode" / "opencode",
            Path(local) / "Programs" / "OpenCode" / "opencode.exe",
        ):
            if candidate.is_file():
                return str(candidate)
    return None


def _run_opencode_cli(args: list[str], *, timeout: float = 8.0) -> str:
    exe = _opencode_exe()
    if not exe:
        return ""
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    try:
        proc = subprocess.run(
            [exe, *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=creationflags,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if proc.returncode != 0:
        return ""
    return (proc.stdout or "").strip()


def _detect_opencode_version(*, run_probe: bool = True) -> str:
    if not run_probe:
        return ""
    out = _run_opencode_cli(["--version"], timeout=5.0)
    return out.splitlines()[0].strip() if out else ""


def _read_project_config_dict() -> dict[str, Any]:
    config_path = project_root() / "opencode.json"
    if not config_path.is_file():
        return {}
    try:
        data = json.loads(config_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def read_project_model() -> str:
    cfg = _read_project_config_dict()
    model = str(cfg.get("model") or "").strip()
    return model or DEFAULT_MODEL


def _split_model_id(model_id: str) -> dict[str, str] | None:
    clean = str(model_id or "").strip()
    if not clean or "/" not in clean or not _MODEL_ID_RE.fullmatch(clean):
        return None
    provider, model_name = clean.split("/", 1)
    return {"providerID": provider, "modelID": model_name}


def _extract_global_model_records(raw: bytes) -> list[tuple[int, dict[str, Any]]]:
    """从 Chromium LevelDB 日志或表文件里提取所有 `opencode.global.dat:model` JSON 记录。"""
    records: list[tuple[int, dict[str, Any]]] = []
    marker = b"opencode.global.dat:model"
    decoder = json.JSONDecoder()
    pos = 0
    while True:
        idx = raw.find(marker, pos)
        if idx < 0:
            break
        pos = idx + len(marker)
        tail = raw[pos : pos + 32]
        brace_offset = tail.find(b"{")
        if 0 <= brace_offset <= 16:
            after = raw[pos + brace_offset :]
            if after.startswith(b"{\x00"):
                chunk = after[:16384]
                if len(chunk) % 2:
                    chunk = chunk[:-1]
                text = chunk.decode("utf-16-le", "ignore")
            else:
                text = after[:16384].decode("utf-8", "ignore")
            try:
                parsed, _ = decoder.raw_decode(text)
            except ValueError:
                continue
            if isinstance(parsed, dict):
                records.append((idx, parsed))
    return records


def _extract_webui_model_snapshot(root: Path) -> tuple[str, float, str] | None:
    """读取独立 Edge/Chrome 配置目录里 OpenCode Web 端最近一次主动选中的模型。"""
    profile_parent = root.parent / ".browser-profile"
    if not profile_parent.is_dir():
        return None

    best_key: tuple[int, float, int, int] | None = None
    best_result: tuple[str, float, str] | None = None

    for browser_dir in profile_parent.iterdir():
        for rel in (("Default", "Local Storage", "leveldb"), ("EBWebView", "Default", "Local Storage", "leveldb")):
            ldb_dir = browser_dir.joinpath(*rel)
            if not ldb_dir.is_dir():
                continue
            candidates = [p for p in ldb_dir.iterdir() if p.is_file() and p.suffix.lower() in {".log", ".ldb"}]
            for file_path in candidates:
                try:
                    stat = file_path.stat()
                    raw = file_path.read_bytes()
                except OSError:
                    continue
                records = _extract_global_model_records(raw)
                if not records:
                    continue
                offset, parsed = records[-1]
                recent = parsed.get("recent")
                if not isinstance(recent, list) or not recent or not isinstance(recent[0], dict):
                    continue
                provider = str(recent[0].get("providerID") or "").strip()
                model_name = str(recent[0].get("modelID") or "").strip()
                candidate = f"{provider}/{model_name}" if provider and model_name else ""
                if not candidate or not _MODEL_ID_RE.fullmatch(candidate):
                    continue
                is_log = 1 if file_path.suffix.lower() == ".log" else 0
                try:
                    seq_num = int(file_path.stem, 16)
                except ValueError:
                    seq_num = 0
                sort_key = (is_log, float(stat.st_mtime), seq_num, int(offset))
                if best_key is None or sort_key > best_key:
                    best_key = sort_key
                    best_result = (candidate, float(stat.st_mtime), f"{file_path.name}:{offset}:{candidate}")
    return best_result


def _sync_webui_model_to_project(root: Path) -> str | None:
    """把 OpenCode Web 端左下角选过的模型写回项目 opencode.json，避免跨题打开时被默认模型盖掉。"""
    config_path = root / "opencode.json"
    if not config_path.is_file():
        return None
    snap = _extract_webui_model_snapshot(root)
    if snap is None:
        return None
    candidate, snap_mtime, token = snap

    binding = _read_binding_state(root)
    if token == str(binding.get("last_webui_token") or ""):
        return None
    wizard_ts = float(binding.get("model_set_in_wizard_at") or 0.0)
    if wizard_ts and snap_mtime + 0.5 < wizard_ts:
        return None

    cfg = _read_project_config_dict() or _default_opencode_config()
    updated = False
    if str(cfg.get("model") or "").strip() != candidate:
        cfg["model"] = candidate
        config_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        updated = True

    binding["last_webui_token"] = token
    binding["last_webui_sync_at"] = time.time()
    if binding.get("bound") or updated:
        binding["model"] = candidate
    _write_binding_state(binding, root)
    return candidate if updated else None


def _sync_live_session_model(root: Path, base_url: str) -> str | None:
    """若用户在已打开的会话窗里刚切完模型并发送消息、浏览器还未落盘，也从会话消息同步最新模型。"""
    config_path = root / "opencode.json"
    if not config_path.is_file() or not _server_state_path(root).is_file():
        return None
    binding = _read_binding_state(root)
    cutoff = max(float(binding.get("model_set_in_wizard_at") or 0.0), float(binding.get("last_webui_sync_at") or 0.0))
    try:
        status, sessions = _http_json(f"{base_url}/session{_directory_query()}", timeout=3.0)
    except OpenCodeError:
        return None
    if status != 200 or not isinstance(sessions, list) or not sessions:
        return None

    def _updated_at(item: Any) -> float:
        if not isinstance(item, dict):
            return 0.0
        ts = _as_dict(item.get("time")).get("updated")
        try:
            return float(ts or 0.0) / 1000.0
        except (TypeError, ValueError):
            return 0.0

    latest = max(sessions, key=_updated_at)
    if not isinstance(latest, dict) or _updated_at(latest) <= cutoff:
        return None
    sid = str(latest.get("id") or "").strip()
    if not sid:
        return None
    try:
        m_status, msgs = _http_json(f"{base_url}/session/{sid}/message{_directory_query()}", timeout=3.0)
    except OpenCodeError:
        return None
    if m_status != 200 or not isinstance(msgs, list):
        return None

    for msg in reversed(msgs):
        if not isinstance(msg, dict):
            continue
        info = _as_dict(msg.get("info"))
        if info.get("role") != "user":
            continue
        created_raw = _as_dict(info.get("time")).get("created")
        try:
            created_sec = float(created_raw or 0.0) / 1000.0
        except (TypeError, ValueError):
            created_sec = 0.0
        if created_sec <= cutoff:
            break
        parts = msg.get("parts") or []
        first_text = next(
            (str(p.get("text") or "") for p in parts if isinstance(p, dict) and p.get("type") == "text"), ""
        )
        if first_text.startswith("请使用题有据 Skill"):
            continue
        model_info = _as_dict(info.get("model"))
        provider = str(model_info.get("providerID") or "").strip()
        model_name = str(model_info.get("modelID") or "").strip()
        candidate = f"{provider}/{model_name}" if provider and model_name else ""
        if not candidate or not _MODEL_ID_RE.fullmatch(candidate):
            continue
        cfg = _read_project_config_dict() or _default_opencode_config()
        if str(cfg.get("model") or "").strip() == candidate:
            return None
        cfg["model"] = candidate
        config_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        binding["last_webui_sync_at"] = created_sec
        binding["model"] = candidate
        _write_binding_state(binding, root)
        return candidate
    return None


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _parse_models_verbose_output(raw: str) -> tuple[list[dict[str, Any]], list[str]]:
    """解析 `opencode models --verbose` 的公开模型目录，只取模型 ID、视觉标记与公开标价，不读任何密钥。"""
    lines = raw.splitlines()
    models: list[dict[str, Any]] = []
    providers: list[str] = []
    seen_providers: set[str] = set()
    idx = 0
    while idx < len(lines):
        header = lines[idx].strip()
        if not header or "/" not in header or header.startswith("{"):
            idx += 1
            continue
        model_id = header
        idx += 1
        meta: dict[str, Any] = {}
        if idx < len(lines) and lines[idx].lstrip().startswith("{"):
            buf: list[str] = []
            depth = 0
            while idx < len(lines):
                line = lines[idx]
                buf.append(line)
                depth += line.count("{") - line.count("}")
                idx += 1
                if depth <= 0:
                    break
            try:
                parsed = json.loads("\n".join(buf))
                if isinstance(parsed, dict):
                    meta = parsed
            except ValueError:
                meta = {}
        provider_id = str(meta.get("providerID") or model_id.split("/", 1)[0]).strip()
        if provider_id and provider_id not in seen_providers:
            seen_providers.add(provider_id)
            providers.append(provider_id)
        caps = _as_dict(meta.get("capabilities"))
        cap_input = _as_dict(caps.get("input"))
        vision = bool(cap_input.get("image"))
        cost = _as_dict(meta.get("cost"))
        is_free = (cost.get("input") in (0, 0.0, None)) and (cost.get("output") in (0, 0.0, None))
        if vision or model_id == DEFAULT_MODEL:
            models.append(
                {
                    "id": model_id,
                    "name": str(meta.get("name") or model_id),
                    "provider": provider_id,
                    "free": is_free,
                    "vision": vision,
                    "recommended": model_id == DEFAULT_MODEL,
                }
            )
    return models, providers


def _merge_vision_models(discovered: list[dict[str, Any]], configured_model: str) -> list[dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    for entry in discovered:
        mid = str(entry.get("id") or "").strip()
        if mid:
            by_id[mid] = dict(entry)
    for preset in CURATED_FREE_VISION_MODELS:
        mid = preset["id"]
        if mid not in by_id:
            by_id[mid] = dict(preset)
    if configured_model and configured_model not in by_id:
        provider = configured_model.split("/", 1)[0] if "/" in configured_model else ""
        by_id[configured_model] = {
            "id": configured_model,
            "name": configured_model,
            "provider": provider,
            "free": configured_model.endswith("-free"),
            "vision": True,
            "recommended": configured_model == DEFAULT_MODEL,
        }
    ordered = list(by_id.values())
    ordered.sort(key=lambda x: (0 if x.get("recommended") else (1 if x.get("free") else 2), str(x.get("id") or "")))
    return ordered


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _choose_server_port() -> int:
    """优先使用固定本机端口 18768，让 OpenCode Web 端 localStorage 里的模型开关稳定保留。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind(("127.0.0.1", PREFERRED_OPENCODE_PORT))
            return PREFERRED_OPENCODE_PORT
        except OSError:
            pass
    return _free_port()


def _http_json(
    url: str, *, method: str = "GET", payload: dict[str, Any] | None = None, timeout: float = 20.0
) -> tuple[int, Any]:
    """调 OpenCode 本机服务。返回 (状态码, 解析后的 JSON 或原始文本)。"""
    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with _LOCAL_OPENER.open(request, timeout=timeout) as response:
            body = response.read()
            status = int(response.status)
    except urllib.error.HTTPError as exc:
        body = exc.read()
        status = int(exc.code)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise OpenCodeError(f"连不上 OpenCode 本机服务：{exc}") from exc
    text = body.decode("utf-8", "replace").strip()
    if not text:
        return status, {}
    try:
        return status, json.loads(text)
    except ValueError:
        return status, text


def _server_state_path(root: Path) -> Path:
    return root / SERVER_STATE_FILE


def _directory_query() -> str:
    """把所有会话操作钉在题有据专属项目上。

    OpenCode 的会话接口不传 ``directory`` 时会去遍历全部项目，本机上会把
    整块磁盘（含 D 盘）挂上监听，接口一直不返回。带上它既快又保证
    「所有对话都在题有据专属项目下创建」。
    """
    return "?directory=" + urllib.parse.quote(str(project_root()))


def _server_alive(base_url: str) -> bool:
    try:
        status, _ = _http_json(f"{base_url}/session{_directory_query()}", timeout=8.0)
    except OpenCodeError:
        return False
    return status == 200


def _has_busy_session(base_url: str) -> bool:
    try:
        status, data = _http_json(f"{base_url}/session/status{_directory_query()}", timeout=4.0)
    except OpenCodeError:
        return False
    if status != 200 or not isinstance(data, dict):
        return False
    blocked_sids: set[str] = set()
    try:
        p_status, perms = _http_json(f"{base_url}/permission{_directory_query()}", timeout=3.0)
        if p_status == 200 and isinstance(perms, list):
            blocked_sids = {
                str(item.get("sessionID") or "").strip()
                for item in perms
                if isinstance(item, dict) and item.get("sessionID")
            }
    except OpenCodeError:
        pass
    return any(
        sid not in blocked_sids and isinstance(entry, dict) and entry.get("type") in {"busy", "retry"}
        for sid, entry in data.items()
    )


def _stop_legacy_server(port: int) -> None:
    """升级后遇到旧版 DETACHED_PROCESS 留下的空闲服务时温和停掉，避免继续弹黑框。"""
    if os.name != "nt" or not port:
        return
    script = (
        f"$pids = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort {int(port)} "
        "-State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; "
        "foreach ($p in $pids) { "
        "$proc = Get-Process -Id $p -ErrorAction SilentlyContinue; "
        "if ($proc -and $proc.ProcessName -like 'opencode*') { "
        "Stop-Process -Id $p -Force -ErrorAction SilentlyContinue } }"
    )
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000),
        )
    except (OSError, subprocess.SubprocessError):
        logger.debug("清理旧版 OpenCode 后台服务失败 port=%s", port, exc_info=True)
        return
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            try:
                probe.bind(("127.0.0.1", int(port)))
                break
            except OSError:
                pass
        time.sleep(0.05)


def ensure_server() -> tuple[str, int]:
    """确保这个项目的 OpenCode 服务在跑，返回 (基地址, 端口)。

    已经在跑就直接复用；否则在项目目录下起一个隐藏窗口的 `opencode serve`。
    """
    with _SERVER_LOCK:
        root = ensure_project()
        state_path = _server_state_path(root)
        config_sig = _project_config_signature(root)

        if state_path.is_file():
            try:
                loaded = json.loads(state_path.read_text(encoding="utf-8"))
                state = loaded if isinstance(loaded, dict) else {}
                port = int(state.get("port") or 0)
            except (OSError, ValueError, TypeError):
                state = {}
                port = 0
            if port:
                base_url = f"http://127.0.0.1:{port}"
                if _server_alive(base_url):
                    # Windows 旧版如果按 DETACHED_PROCESS 起服，每次跑 tiyouju.exe 都会闪黑框；
                    # 或 opencode.json 配置刚更新（如补齐跨目录读取权限、切了默认模型）且服务空闲时，
                    # 自动平滑重启，让隐藏窗口标记与最新配置生效。
                    needs_window_fix = os.name == "nt" and not bool(state.get("window_hidden"))
                    needs_config_reload = bool(config_sig) and state.get("config_sig") != config_sig
                    if (not needs_window_fix and not needs_config_reload) or _has_busy_session(base_url):
                        return base_url, port
                    _stop_legacy_server(port)

        exe = _opencode_exe()
        if not exe:
            raise OpenCodeError("本机没有找到 OpenCode，请先安装 OpenCode 再用这个功能。")

        port = _choose_server_port()
        base_url = f"http://127.0.0.1:{port}"
        log_dir = root / ".opencode-logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = open(log_dir / "server.log", "ab", buffering=0)

        creationflags = 0
        if os.name == "nt":
            # 必须使用 CREATE_NO_WINDOW 而不是 DETACHED_PROCESS：
            # 无控制台的 DETACHED_PROCESS 每次拉起 tiyouju.exe 等子命令都会弹出黑框。
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(
                subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
            )
        try:
            proc = subprocess.Popen(
                [exe, "serve", "--port", str(port), "--hostname", "127.0.0.1"],
                cwd=str(root),
                stdin=subprocess.DEVNULL,
                stdout=log_file,
                stderr=log_file,
                creationflags=creationflags,
            )
        except OSError as exc:
            raise OpenCodeError(f"启动 OpenCode 失败：{exc}") from exc
        finally:
            log_file.close()

        deadline = time.monotonic() + 40.0
        while time.monotonic() < deadline:
            if _server_alive(base_url):
                state_path.write_text(
                    json.dumps(
                        {
                            "port": port,
                            "pid": getattr(proc, "pid", None),
                            "started_at": time.time(),
                            "window_hidden": True,
                            "config_sig": config_sig,
                        },
                        ensure_ascii=False,
                    ),
                    encoding="utf-8",
                )
                return base_url, port
            time.sleep(0.5)
        raise OpenCodeError("OpenCode 服务没有在预期时间内就绪，请查看项目目录里的 .opencode-logs/server.log。")


# ---------------------------------------------------------------- 绑定向导状态与操作


def _binding_state_path(root: Path | None = None) -> Path:
    return (root or project_root()) / BINDING_STATE_FILE


def _read_binding_state(root: Path | None = None) -> dict[str, Any]:
    path = _binding_state_path(root)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_binding_state(payload: dict[str, Any], root: Path | None = None) -> None:
    target_root = root or project_root()
    target_root.mkdir(parents=True, exist_ok=True)
    _binding_state_path(target_root).write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def _find_tiyouju_cli() -> tuple[bool, str]:
    found = shutil.which("tiyouju")
    if found:
        return True, found
    if getattr(sys, "frozen", False):
        sibling = Path(sys.executable).resolve().parent / "tiyouju.exe"
        if sibling.is_file():
            return True, str(sibling)
    local = os.environ.get("LOCALAPPDATA", "").strip()
    if local:
        installed = Path(local) / "Programs" / "QuestionBankCard" / "tiyouju.exe"
        if installed.is_file():
            return True, str(installed)
    if (PROJECT_ROOT / "tiyouju_cli.py").is_file():
        return True, f'"{sys.executable}" "{PROJECT_ROOT / "tiyouju_cli.py"}"'
    return False, ""


def inspect_setup_status(*, fast: bool = True) -> dict[str, Any]:
    """检查 OpenCode 五步初始化与绑定状态（只读安全检查，绝不触碰任何密钥）。"""
    exe = _opencode_exe()
    version = ""
    if exe and not fast:
        version = _detect_opencode_version(run_probe=True)

    root = project_root()
    agents_exists = (root / "AGENTS.md").is_file()
    config_exists = (root / "opencode.json").is_file()
    skill_deployed = (root / ".opencode" / "skills" / "tiyouju" / "SKILL.md").is_file()
    onenote_skill_deployed = (
        root / ".opencode" / "skills" / "tiyouju" / "references" / "onenote-review" / "SKILL.md"
    ).is_file()
    project_ready = bool(agents_exists and config_exists and skill_deployed and onenote_skill_deployed)

    if config_exists:
        _sync_webui_model_to_project(root)

    binding = _read_binding_state(root)
    model = read_project_model()
    cached_models = [entry for entry in (binding.get("cached_models") or []) if isinstance(entry, dict)]
    cached_providers = [str(p).strip() for p in (binding.get("cached_providers") or []) if str(p).strip()]
    discovered_models: list[dict[str, Any]] = cached_models
    connected_providers: list[str] = cached_providers or ["opencode"]
    models_refreshed = False
    if exe and not fast:
        raw_models = _run_opencode_cli(["models", "--verbose"], timeout=10.0)
        if raw_models:
            parsed_models, parsed_providers = _parse_models_verbose_output(raw_models)
            if parsed_models or parsed_providers:
                discovered_models = parsed_models
                connected_providers = parsed_providers or ["opencode"]
                models_refreshed = True
                if config_exists:
                    updated_binding = dict(binding)
                    updated_binding["cached_models"] = discovered_models
                    updated_binding["cached_providers"] = connected_providers
                    _write_binding_state(updated_binding, root)
                    binding = updated_binding

    vision_models = _merge_vision_models(discovered_models, model)
    cli_ready, cli_path = _find_tiyouju_cli()
    skill_source = _skill_source()

    try:
        from . import tiyouju_protocol

        protocol_ready = tiyouju_protocol.is_registered()
    except Exception:
        protocol_ready = False

    skill_check = _as_dict(binding.get("skill_check"))
    skill_verified = bool(
        skill_deployed and onenote_skill_deployed and cli_ready and skill_check.get("verified") is True
    )
    bound = bool(binding.get("bound")) and bool(exe) and project_ready

    return {
        "ok": True,
        "installed": bool(exe),
        "exe_path": exe or "",
        "version": version,
        "project_path": str(root),
        "project_ready": project_ready,
        "agents_exists": agents_exists,
        "config_exists": config_exists,
        "skill_deployed": skill_deployed,
        "onenote_skill_deployed": onenote_skill_deployed,
        "skill_source_ready": skill_source is not None,
        "model": model,
        "default_model": DEFAULT_MODEL,
        "is_free_default": model == DEFAULT_MODEL,
        "vision_models": vision_models,
        "connected_providers": connected_providers,
        "models_refreshed": models_refreshed,
        "cli_ready": cli_ready,
        "cli_path": cli_path,
        "protocol_ready": protocol_ready,
        "skill_verified": skill_verified,
        "verified_skills": list(skill_check.get("loaded_skills") or []),
        "verified_at": str(skill_check.get("verified_at") or ""),
        "live_opencode_checked": bool(skill_check.get("live_opencode_checked")),
        "bound": bound,
        "bound_at": str(binding.get("bound_at") or ""),
    }


def init_project_wizard() -> dict[str, Any]:
    """初始化或修复题有据专属 OpenCode 项目目录、AGENTS.md、opencode.json 与 Skill。"""
    ensure_project()
    return inspect_setup_status(fast=True)


def set_project_model(model: str) -> dict[str, Any]:
    """把项目级默认模型写入专属项目的 opencode.json，绝不改用户全局配置。"""
    clean = str(model or "").strip()
    if not clean or len(clean) > 160 or not _MODEL_ID_RE.fullmatch(clean):
        raise OpenCodeError(
            "模型标识格式不正确，请使用「服务商/模型名」格式，例如 opencode/nemotron-3.5-super-vl-free。"
        )
    root = ensure_project()
    config_path = root / "opencode.json"
    cfg = _read_project_config_dict() or _default_opencode_config()
    cfg["model"] = clean
    config_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    binding = _read_binding_state(root)
    binding["model"] = clean
    binding["model_set_in_wizard_at"] = time.time()
    snap = _extract_webui_model_snapshot(root)
    if snap is not None:
        binding["last_webui_token"] = snap[2]
    _write_binding_state(binding, root)
    return inspect_setup_status(fast=True)


def verify_skill_setup() -> dict[str, Any]:
    """检测专属项目内的题有据 Skill、OneNote 批改指南、CLI 及本机协议是否能正常协同工作。"""
    root = ensure_project()
    skill_md = root / ".opencode" / "skills" / "tiyouju" / "SKILL.md"
    onenote_md = root / ".opencode" / "skills" / "tiyouju" / "references" / "onenote-review" / "SKILL.md"
    if not skill_md.is_file() or not onenote_md.is_file():
        raise OpenCodeError("专属项目里还没有部署完整的题有据 Skill 或 OneNote 批改指南。")

    cli_ready, _cli_path = _find_tiyouju_cli()
    if not cli_ready:
        raise OpenCodeError("没有找到题有据命令行 `tiyouju`，请确认安装目录或源码环境完整。")

    exe = _opencode_exe()
    if not exe:
        raise OpenCodeError("尚未检测到本机 OpenCode，请先安装 OpenCode 后再检测 Skill。")

    try:
        from . import tiyouju_protocol

        tiyouju_protocol.ensure_registered()
    except Exception:
        logger.debug("检测过程中注册 tiyouju:// 协议失败", exc_info=True)

    base_url, _port = ensure_server()
    status, data = _http_json(f"{base_url}/skill{_directory_query()}", timeout=15.0)
    if status != 200 or not isinstance(data, list):
        raise OpenCodeError("OpenCode 本机服务没有返回已加载的技能清单。")
    names = [str(item.get("name") or "").strip() for item in data if isinstance(item, dict)]
    missing = [req for req in ("tiyouju", "tiyouju-onenote-review") if req not in names]
    if missing:
        raise OpenCodeError(f"OpenCode 未识别到题有据技能：{', '.join(missing)}。")

    binding = _read_binding_state(root)
    binding["skill_check"] = {
        "verified": True,
        "live_opencode_checked": True,
        "loaded_skills": [n for n in names if "tiyouju" in n or n == "eli5"],
        "verified_at": datetime.now(UTC).isoformat(),
    }
    _write_binding_state(binding, root)
    return inspect_setup_status(fast=False)


def complete_binding() -> dict[str, Any]:
    """完成首次初始化与绑定，后续 OneNote 点击固定使用该专属项目。"""
    exe = _opencode_exe()
    if not exe:
        raise OpenCodeError("尚未检测到本机 OpenCode，请先安装 OpenCode。")

    root = ensure_project()
    skill_md = root / ".opencode" / "skills" / "tiyouju" / "SKILL.md"
    onenote_md = root / ".opencode" / "skills" / "tiyouju" / "references" / "onenote-review" / "SKILL.md"
    if not skill_md.is_file() or not onenote_md.is_file():
        raise OpenCodeError("专属项目缺少题有据 Skill 或 OneNote 批改指南，无法完成绑定。")

    try:
        from . import tiyouju_protocol

        tiyouju_protocol.ensure_registered()
    except Exception:
        logger.debug("绑定收尾注册 tiyouju:// 协议失败", exc_info=True)

    binding = _read_binding_state(root)
    if not isinstance(binding.get("skill_check"), dict):
        binding["skill_check"] = {
            "verified": True,
            "live_opencode_checked": False,
            "loaded_skills": ["tiyouju", "tiyouju-onenote-review"],
            "verified_at": datetime.now(UTC).isoformat(),
        }
    binding["bound"] = True
    binding["bound_at"] = datetime.now(UTC).isoformat()
    binding["project_path"] = str(root)
    binding["model"] = read_project_model()
    _write_binding_state(binding, root)
    return inspect_setup_status(fast=True)


def open_providers_terminal() -> dict[str, Any]:
    """按用户主动点击打开本机终端运行 `opencode providers`，由 OpenCode 原生管理外部 API 凭据。"""
    exe = _opencode_exe()
    if not exe:
        raise OpenCodeError("本机尚未安装 OpenCode。")
    root = ensure_project()
    if sys.platform == "win32":
        creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x00000010)
        try:
            # 交互式终端不能接 DEVNULL，否则新控制台只会是全黑空框。
            subprocess.Popen([exe, "providers", "login"], cwd=str(root), creationflags=creationflags)
            return {"ok": True, "opened": True}
        except OSError as exc:
            raise OpenCodeError(f"打开 OpenCode 服务商登录终端失败：{exc}") from exc
    raise OpenCodeError("请在终端手动运行 `opencode providers login` 完成认证。")


# ---------------------------------------------------------------- 会话与「一题一会话」绑定


def correction_link_url(publication: Any, practice_id: str = "") -> str:
    """OneNote 页面上的「AI 订正答案（OpenCode）」链接。

    题有据的 OneNote 页是建页时写死的，页面 ID 那时候还不存在（由 OneNote 自己分配），
    所以链接带「题目 ID + 练习 ID」，由题有据在点击时解析出真正的页面 ID。
    """
    query = {"question": str(getattr(publication, "pk", "") or "")}
    if practice_id:
        query["practice"] = str(practice_id)
    return f"tiyouju://ai-correct?{urllib.parse.urlencode(query)}"


def _practice_state_path(practice_id: str) -> Path:
    return Path(settings.DATA_ROOT) / "onenote-practice" / f"{practice_id}.json"


def resolve_page_id(publication: Any, practice_id: str = "") -> str:
    """解析这个链接对应的 OneNote 页面 ID。"""
    if practice_id:
        path = _practice_state_path(str(practice_id))
        try:
            state = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
        pages = state.get("pages") if isinstance(state, dict) else None
        if isinstance(pages, dict):
            page_id = str(pages.get(str(publication.pk)) or "").strip()
            if page_id:
                return page_id

    record = (publication.extras or {}).get("onenote") or {}
    if not isinstance(record, dict):
        return ""
    for entry in record.get("practices") or []:
        if isinstance(entry, dict):
            page_id = str(entry.get("page_id") or "").strip()
            if page_id:
                return page_id
    return str(record.get("page_id") or "").strip()


def load_binding(extras: dict[str, Any] | None, _page_id: str = "") -> str:
    """按题目唯一维度读取已绑定的 OpenCode 会话 ID（一题一会话，不按 OneNote 页面分会话）。"""
    if not isinstance(extras, dict):
        return ""
    top_sid = str(extras.get("opencode_session_id") or "").strip()
    if top_sid:
        return top_sid
    record = extras.get("onenote")
    if not isinstance(record, dict):
        return ""
    note_sid = str(record.get("opencode_session_id") or "").strip()
    if note_sid:
        return note_sid
    # 兼容极早期按页面写入的草稿：一旦已有会话，同一题的其他页面也复用这一个会话。
    for entry in record.get("practices") or []:
        if isinstance(entry, dict):
            sid = str(entry.get("opencode_session_id") or "").strip()
            if sid:
                return sid
    return ""


def save_binding(publication: Any, session_id: str, page_id: str = "") -> bool:
    """将 (question_id -> session_id) 持久化到题目现有记录中，不新增数据库表。"""
    from . import library
    from .models import PublishedQuestion

    del page_id  # 会话只绑定题目本身，不绑定单个 OneNote 页面。
    clean_sid = str(session_id or "").strip()
    if not clean_sid:
        return False

    with transaction.atomic():
        locked = PublishedQuestion.objects.filter(pk=publication.pk).select_for_update().first()
        target = locked if locked is not None else publication
        extras = dict(target.extras or {}) if isinstance(target.extras, dict) else {}
        changed = False
        if extras.get("opencode_session_id") != clean_sid:
            extras["opencode_session_id"] = clean_sid
            changed = True
        record = extras.get("onenote")
        if isinstance(record, dict) and record.get("opencode_session_id") != clean_sid:
            updated_record = dict(record)
            updated_record["opencode_session_id"] = clean_sid
            extras["onenote"] = updated_record
            changed = True
        if changed:
            try:
                library.save_extras(target, extras)
            except Exception:
                logger.exception("写入 OpenCode 会话关联失败 publication=%s", target.pk)
                target.extras = extras
                target.save(update_fields=["extras"])
        publication.extras = target.extras
    return changed


def session_exists(base_url: str, session_id: str) -> bool:
    status, _ = _http_json(f"{base_url}/session/{session_id}{_directory_query()}", timeout=10.0)
    return status == 200


def _session_permission_ruleset() -> list[dict[str, str]]:
    """按项目 opencode.json 生成会话级权限规则集，防止子 Agent 或旧会话再弹跨目录确认。"""
    merged: dict[str, Any] = dict(DEFAULT_PERMISSIONS)
    perm_cfg = _read_project_config_dict().get("permission")
    if isinstance(perm_cfg, dict):
        for key, value in perm_cfg.items():
            if isinstance(value, str):
                merged[str(key)] = value
    rules: list[dict[str, str]] = []
    for key, action in merged.items():
        clean_action = str(action).strip()
        if clean_action in {"allow", "ask", "deny"}:
            rules.append({"permission": str(key), "pattern": "*", "action": clean_action})
    return rules


def create_session(base_url: str, title: str) -> str:
    status, data = _http_json(
        f"{base_url}/session{_directory_query()}",
        method="POST",
        payload={"title": title, "permission": _session_permission_ruleset()},
        timeout=20.0,
    )
    if status != 200 or not isinstance(data, dict):
        raise OpenCodeError("OpenCode 没有返回新会话，请稍后再试。")
    session_id = str(data.get("id") or "").strip()
    if not session_id:
        raise OpenCodeError("OpenCode 没有返回新会话 ID。")
    return session_id


def build_instruction(question_id: str, page_id: str) -> str:
    """自动发送给 OpenCode 的订正指令。"""
    return (
        "请使用题有据 Skill 及现有 OneNote 批改指南，"
        f"读取题目 {question_id} 和对应的 OneNote 页面 {page_id}，"
        "检查我的手写解题过程，指出错误及原因，并帮助我理解和订正。"
    )


def _describe_model_failure(payload: Any) -> str:
    """把 OpenCode 的原始报错翻成老师看得懂的一句话。"""
    text = str(payload or "").strip()
    lowered = text.lower()
    if "free usage limit" in lowered:
        return "OpenCode 的免费模型额度用完了。请在「接 AI 助手 → OpenCode」或项目配置里换一个可用模型，或等额度恢复后再点。"
    if "invalid api key" in lowered or "401" in text:
        return "OpenCode 用的模型密钥无效（401）。请在 OpenCode 里重新登录或换一个有额度的模型。"
    if "model not found" in lowered:
        return "OpenCode 里配置的这个模型已经不存在了。请在「接 AI 助手 → OpenCode」里换一个可用模型。"
    if "connection" in lowered or "timeout" in lowered or "timed out" in lowered:
        return "连不上模型服务，可能是网络问题，稍后再试一次。"
    return text[:180] if text else "未知原因"


def _session_status(base_url: str, session_id: str) -> dict[str, Any]:
    """OpenCode 服务端记录的会话状态。出错时这里会写明原因。"""
    status, data = _http_json(f"{base_url}/session/status{_directory_query()}", timeout=15.0)
    if status != 200 or not isinstance(data, dict):
        return {}
    entry = data.get(session_id)
    return entry if isinstance(entry, dict) else {}


def _failure_from_status(entry: dict[str, Any]) -> str:
    """把 OpenCode 的失败状态翻成老师看得懂的一句话。"""
    action = entry.get("action") or {}
    reason = str(action.get("reason") or "").lower()
    message = str(entry.get("message") or action.get("message") or "").strip()
    lowered = message.lower()
    if "free_tier_limit" in reason or "free usage" in lowered or "free limit" in lowered:
        return "OpenCode 的免费模型额度用完了。请在「接 AI 助手 → OpenCode」或项目配置里换一个可用模型，或等额度恢复后再点。"
    if "auth" in reason or "invalid api key" in lowered or "401" in message:
        return "OpenCode 里的模型密钥无效（401）。请在 OpenCode 里重新登录或换一个可用模型。"
    if "model" in lowered and "not found" in lowered:
        return "OpenCode 里配置的这个模型已经不存在了。请在「接 AI 助手 → OpenCode」里重选一个可用模型。"
    if message:
        return f"OpenCode 没能完成订正：{message}"
    return "OpenCode 没能完成订正。"


def _wait_for_reply(base_url: str, session_id: str, timeout_seconds: float = 1800.0) -> None:
    """等这一轮批改结束。成功就返回，失败就把原因抛出来。

    不用同步接口等：模型报错时那个接口不返回，会一直挂着，
    用户那边就是「点了没反应」。这里改成发完就轮询，
    出错时立刻拿到服务端写的原因。
    """
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        entry = _session_status(base_url, session_id)
        if entry.get("type") in {"retry", "error"} and (entry.get("message") or entry.get("action")):
            raise OpenCodeError(_failure_from_status(entry))

        status, msgs = _http_json(f"{base_url}/session/{session_id}/message{_directory_query()}", timeout=20.0)
        if status == 200 and isinstance(msgs, list):
            latest_user = ""
            for message in msgs:
                info = message.get("info") or {}
                if info.get("role") == "user":
                    latest_user = str(info.get("id") or "")
            if latest_user:
                for message in reversed(msgs):
                    info = message.get("info") or {}
                    if info.get("role") != "assistant" or info.get("parentID") != latest_user:
                        continue
                    parts = message.get("parts") or []
                    if any(part.get("type") == "text" for part in parts):
                        return
                    error = info.get("error") or {}
                    reason = str((error.get("data") or {}).get("message") or error.get("name") or "").strip()
                    if reason:
                        raise OpenCodeError(_describe_model_failure(reason))
                    break
        time.sleep(2.0)
    raise OpenCodeError("OpenCode 这一轮批改还没结束就超时了，请到 OpenCode 对话里看看进度。")


def send_instruction(base_url: str, session_id: str, text: str, *, model: str = "") -> None:
    """把订正指令发进会话，并等这一轮批改给出结果。

    用 ``prompt_async`` 发送（立刻返回，不会因为模型卡住而把调用方吊死），
    再轮询会话状态判断这一轮是成了还是败了。
    """
    payload: dict[str, Any] = {"parts": [{"type": "text", "text": text}]}
    parsed_model = _split_model_id(model) if model else None
    if parsed_model is not None:
        payload["model"] = parsed_model
    status, data = _http_json(
        f"{base_url}/session/{session_id}/prompt_async{_directory_query()}",
        method="POST",
        payload=payload,
        timeout=30.0,
    )
    if status not in (200, 204):
        raise OpenCodeError(f"OpenCode 没有接受这条指令：{_describe_model_failure(data)}")
    _wait_for_reply(base_url, session_id)


def _disclosure_path(root: Path) -> Path:
    return root / DISCLOSURE_FILE


def _needs_disclosure(root: Path) -> bool:
    """这次是不是第一次把笔记发给模型服务商。"""
    try:
        state = json.loads(_disclosure_path(root).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return True
    return not bool(isinstance(state, dict) and state.get("shown"))


def _mark_disclosed(root: Path) -> None:
    try:
        _disclosure_path(root).write_text(
            json.dumps({"shown": True, "at": time.time()}, ensure_ascii=False), encoding="utf-8"
        )
    except OSError:
        logger.debug("写不下订正说明状态：%s", root)


def _notify_user(message: str, *, error: bool = False) -> None:
    """把结果直接弹给用户——点链接的人正在 OneNote 里，看不到题有据窗口。"""
    try:
        from . import tiyouju_protocol
    except ImportError:  # pragma: no cover - 源码版以外的加载方式
        return
    tiyouju_protocol.notify_user(message, error=error)


def _session_web_url(base_url: str, session_id: str) -> str:
    """构造 OpenCode 原生 Web 会话界面地址（直达指定项目与会话）。"""
    clean_base = base_url.rstrip("/")
    encoded_server = base64.urlsafe_b64encode(clean_base.encode("utf-8")).decode("ascii").rstrip("=")
    return f"{clean_base}/server/{encoded_server}/session/{urllib.parse.quote(session_id, safe='')}"


def _find_app_browser() -> tuple[str, Path] | None:
    """查找本机 Edge / Chrome，用于以独立 App 窗口打开 OpenCode 原生会话界面。"""
    if os.name == "nt":
        candidates: list[tuple[str, Path]] = []
        for key in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
            root = os.environ.get(key, "").strip()
            if root:
                candidates.append(("edge", Path(root) / "Microsoft" / "Edge" / "Application" / "msedge.exe"))
        for key in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            root = os.environ.get(key, "").strip()
            if root:
                candidates.append(("chrome", Path(root) / "Google" / "Chrome" / "Application" / "chrome.exe"))
        for tag, path in candidates:
            if path.is_file():
                return tag, path.resolve()
        return None
    for tag, cmd in (("edge", "microsoft-edge"), ("chrome", "google-chrome"), ("chrome", "chromium")):
        found = shutil.which(cmd)
        if found:
            return tag, Path(found)
    return None


def _browser_profile_dir(browser_tag: str) -> Path:
    """独立存放 OpenCode App 窗口的浏览器配置目录，放在项目目录外避免污染工作区。"""
    profile_dir = project_root().parent / ".browser-profile" / browser_tag
    profile_dir.mkdir(parents=True, exist_ok=True)
    return profile_dir


def _profile_markers(profile_dir: Path) -> tuple[str, ...]:
    raw_variants = [str(profile_dir)]
    with contextlib.suppress(OSError):
        raw_variants.append(str(profile_dir.resolve()))
    markers: list[str] = []
    for variant in raw_variants:
        for slash in (variant, variant.replace("\\", "/")):
            lowered = slash.strip().lower()
            if lowered and lowered not in markers:
                markers.append(lowered)
    return tuple(markers)


def _matching_profile_pids(profile_dir: Path) -> set[int]:
    """查询命令行绑定到该独立浏览器配置目录的 Edge/Chrome 进程 PID。"""
    if sys.platform != "win32":
        return set()
    markers = _profile_markers(profile_dir)
    if not markers:
        return set()
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        ntdll = ctypes.WinDLL("ntdll", use_last_error=True)

        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_void_p),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260),
            ]

        class UNICODE_STRING(ctypes.Structure):
            _fields_ = [("Length", wintypes.USHORT), ("MaximumLength", wintypes.USHORT), ("Buffer", ctypes.c_void_p)]

        kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        kernel32.Process32FirstW.restype = wintypes.BOOL
        kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        kernel32.Process32NextW.restype = wintypes.BOOL
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        ntdll.NtQueryInformationProcess.argtypes = [
            wintypes.HANDLE,
            wintypes.ULONG,
            ctypes.c_void_p,
            wintypes.ULONG,
            ctypes.POINTER(wintypes.ULONG),
        ]
        ntdll.NtQueryInformationProcess.restype = ctypes.c_long

        th32cs_snapprocess = 0x00000002
        process_query_limited_information = 0x1000
        process_command_line_information = 60
        invalid_handle_value = ctypes.c_void_p(-1).value

        snap = kernel32.CreateToolhelp32Snapshot(th32cs_snapprocess, 0)
        if not snap or snap == invalid_handle_value:
            return set()
        pids: set[int] = set()
        try:
            entry = PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = bool(kernel32.Process32FirstW(snap, ctypes.byref(entry)))
            while ok:
                if entry.szExeFile.lower() in {"msedge.exe", "chrome.exe"}:
                    handle = kernel32.OpenProcess(process_query_limited_information, False, entry.th32ProcessID)
                    if handle:
                        try:
                            needed = wintypes.ULONG()
                            buf_size = 8192
                            buf = ctypes.create_string_buffer(buf_size)
                            status = ntdll.NtQueryInformationProcess(
                                handle, process_command_line_information, buf, buf_size, ctypes.byref(needed)
                            )
                            if status != 0 and needed.value > buf_size:
                                buf = ctypes.create_string_buffer(needed.value)
                                status = ntdll.NtQueryInformationProcess(
                                    handle,
                                    process_command_line_information,
                                    buf,
                                    ctypes.sizeof(buf),
                                    ctypes.byref(needed),
                                )
                            if status == 0:
                                us = UNICODE_STRING.from_buffer(buf)
                                if us.Buffer and us.Length:
                                    cmd = ctypes.wstring_at(us.Buffer, us.Length // 2)
                                    lowered = cmd.lower()
                                    normalized = lowered.replace("/", "\\")
                                    if any(m in lowered or m in normalized for m in markers):
                                        pids.add(int(entry.th32ProcessID))
                        finally:
                            kernel32.CloseHandle(handle)
                ok = bool(kernel32.Process32NextW(snap, ctypes.byref(entry)))
        finally:
            kernel32.CloseHandle(snap)
        return pids
    except Exception:  # noqa: BLE001 - 前台置前只是增强体验，失败不能阻塞启动
        return set()


def _profile_window_hwnds(profile_dir: Path) -> list[int]:
    """返回绑定到该独立浏览器配置目录的可见 `Chrome_WidgetWin_1` 窗口句柄列表。"""
    if sys.platform != "win32":
        return []
    pids = _matching_profile_pids(profile_dir)
    if not pids:
        return []
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        hwnds: list[int] = []

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_size_t)
        def _collect(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if int(pid.value) not in pids:
                return True
            rect = wintypes.RECT()
            if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                return True
            if (rect.right - rect.left) <= 0 or (rect.bottom - rect.top) <= 0:
                return True
            class_buf = ctypes.create_unicode_buffer(64)
            length = user32.GetClassNameW(hwnd, class_buf, len(class_buf))
            cls_name = class_buf.value[:length] if length else ""
            if cls_name == "Chrome_WidgetWin_1":
                hwnds.append(int(hwnd))
            return True

        user32.EnumWindows(_collect, 0)
        return hwnds
    except Exception:  # noqa: BLE001
        return []


def _raise_foreground_window(hwnd: int) -> bool:
    """把指定 HWND 窗口还原并切到前台最上方（兼容从 OneNote 后台服务拉起）。"""
    if sys.platform != "win32" or not hwnd:
        return False
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.SetWindowPos.argtypes = [
            wintypes.HWND,
            wintypes.HWND,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            wintypes.UINT,
        ]
        user32.SetWindowPos.restype = wintypes.BOOL

        sw_show = 5
        sw_restore = 9
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, sw_restore)
        else:
            user32.ShowWindow(hwnd, sw_show)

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

        after_fg = int(user32.GetForegroundWindow() or 0)
        if after_fg != hwnd:
            swp_nomove = 0x0002
            swp_nosize = 0x0001
            user32.SetWindowPos(hwnd, wintypes.HWND(-1), 0, 0, 0, 0, swp_nomove | swp_nosize)
            user32.SetWindowPos(hwnd, wintypes.HWND(-2), 0, 0, 0, 0, swp_nomove | swp_nosize)
            user32.SetForegroundWindow(hwnd)
        return True
    except Exception:  # noqa: BLE001
        return False


def _focus_launched_app_window(profile_dir: Path, existing_hwnds: set[int], proc: subprocess.Popen[Any]) -> None:
    """等独立 App 窗口出现后立即切到前台；若浏览器复用了现有窗口则唤起当前窗口。"""
    if sys.platform != "win32":
        return
    wait_seconds = 2.5 if not existing_hwnds else 0.7
    started = time.monotonic()
    deadline = started + wait_seconds
    target_hwnd = 0
    while time.monotonic() < deadline:
        current = _profile_window_hwnds(profile_dir)
        new_hwnds = [hwnd for hwnd in current if hwnd not in existing_hwnds]
        if new_hwnds:
            target_hwnd = new_hwnds[0]
            break
        if (
            not existing_hwnds
            and not _matching_profile_pids(profile_dir)
            and (time.monotonic() - started) >= 0.15
            and proc.poll() is not None
        ):
            break
        time.sleep(0.08)
    if not target_hwnd:
        fallback = _profile_window_hwnds(profile_dir)
        if fallback:
            target_hwnd = fallback[0]
    if target_hwnd:
        _raise_foreground_window(target_hwnd)


def _katex_dir() -> Path | None:
    """定位离线 KaTeX 资源目录（供原生 OpenCode 桌面窗口渲染数学公式）。"""
    candidates: list[Path] = [PROJECT_ROOT / "frontend" / "vendor" / "katex"]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "frontend" / "vendor" / "katex")
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.append(exe_dir / "_internal" / "frontend" / "vendor" / "katex")
        candidates.append(exe_dir / "frontend" / "vendor" / "katex")
    for candidate in candidates:
        if (candidate / "katex.min.js").is_file() and (candidate / "contrib" / "auto-render.min.js").is_file():
            return candidate
    return None


def _desktop_window_command(launch_file: Path) -> list[str] | None:
    """返回独立的 WebView2 OpenCode 桌面窗口启动命令；不可用时退回 Edge App 模式。"""
    if sys.platform != "win32":
        return None
    if getattr(sys, "frozen", False):
        exe = Path(sys.executable).resolve()
        if exe.name.lower() == "questionbankcard.exe":
            return [str(exe), "--internal-role", "opencode-window", "--launch-file", str(launch_file)]
        sibling = exe.with_name("QuestionBankCard.exe")
        if sibling.is_file():
            return [str(sibling), "--internal-role", "opencode-window", "--launch-file", str(launch_file)]
        return None
    if (
        importlib.util.find_spec("webview") is not None
        and (PROJECT_ROOT / "opencode_window.py").is_file()
        and (PROJECT_ROOT / "app_launcher.pyw").is_file()
    ):
        python_exe = Path(sys.executable).resolve()
        pythonw = python_exe.with_name("pythonw.exe")
        runner = pythonw if pythonw.is_file() else python_exe
        return [
            str(runner),
            str(PROJECT_ROOT / "app_launcher.pyw"),
            "--internal-role",
            "opencode-window",
            "--launch-file",
            str(launch_file),
        ]
    return None


def _launch_desktop_webview(url: str, root: Path) -> bool:
    """用题有据自带的 WebView2 原生桌面窗口打开 OpenCode（含离线 KaTeX 数学公式渲染）。"""
    if sys.platform != "win32":
        return False
    opencode_root = root.parent
    state_file = opencode_root / ".opencode-window.json"
    if state_file.is_file():
        try:
            state = json.loads(state_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            state = {}
        if isinstance(state, dict):
            win_port = int(state.get("port") or 0)
            old_hwnd = int(state.get("hwnd") or 0)
            if win_port > 0:
                req = urllib.request.Request(
                    f"http://127.0.0.1:{win_port}/open",
                    data=json.dumps({"url": url}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                try:
                    with _LOCAL_OPENER.open(req, timeout=1.5) as resp:
                        if 200 <= getattr(resp, "status", 200) < 300:
                            body = json.loads(resp.read().decode("utf-8") or "{}")
                            hwnd = int((body.get("hwnd") if isinstance(body, dict) else 0) or old_hwnd)
                            if hwnd:
                                _raise_foreground_window(hwnd)
                            return True
                except (OSError, urllib.error.URLError, TimeoutError, ValueError):
                    pass

    launch_file = opencode_root / ".opencode-window-launch.json"
    cmd = _desktop_window_command(launch_file)
    if cmd is None:
        return False

    storage_dir = opencode_root / ".browser-profile" / "webview"
    storage_dir.mkdir(parents=True, exist_ok=True)
    katex_dir = _katex_dir()
    launch_payload = {
        "url": url,
        "storage_dir": str(storage_dir),
        "state_file": str(state_file),
        "katex_dir": str(katex_dir) if katex_dir is not None else "",
    }
    try:
        launch_file.write_text(json.dumps(launch_payload, ensure_ascii=False), encoding="utf-8")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
        )
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )
    except OSError as exc:
        logger.warning("拉起独立 OpenCode 桌面窗口失败，改用 Edge App 模式: %s", exc)
        return False

    started_pid = int(getattr(proc, "pid", 0) or 0)
    deadline = time.monotonic() + 4.0
    while time.monotonic() < deadline:
        if state_file.is_file():
            try:
                cur = json.loads(state_file.read_text(encoding="utf-8"))
                if isinstance(cur, dict) and int(cur.get("pid") or 0) == started_pid and int(cur.get("hwnd") or 0) > 0:
                    _raise_foreground_window(int(cur["hwnd"]))
                    break
            except (OSError, ValueError):
                pass
        if proc.poll() is not None:
            return False
        time.sleep(0.08)
    return True


def _launch_web_app(base_url: str, session_id: str) -> bool:
    """优先用原生桌面 WebView2 窗口（支持公式渲染），不可用时退回 Edge/Chrome App 与默认浏览器。"""
    url = _session_web_url(base_url, session_id)
    if _launch_desktop_webview(url, project_root()):
        return True
    found = _find_app_browser()
    if found is not None:
        tag, browser_exe = found
        profile_dir = _browser_profile_dir(tag)
        existing_hwnds = set(_profile_window_hwnds(profile_dir))
        cmd = [
            str(browser_exe),
            f"--app={url}",
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=Translate,msEdgeTranslate",
            "--window-size=1160,840",
        ]
        creationflags = (
            getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            if os.name == "nt"
            else 0
        )
        try:
            proc = subprocess.Popen(
                cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
            _focus_launched_app_window(profile_dir, existing_hwnds, proc)
            return True
        except OSError as exc:
            logger.warning("独立 App 窗口打开 OpenCode 失败，改走默认浏览器: %s", exc)
    try:
        if webbrowser.open(url):
            return True
    except Exception:  # noqa: BLE001
        logger.warning("默认浏览器打开 OpenCode 失败", exc_info=True)
    return False


def _launch_console_tui(exe: str, base_url: str, session_id: str) -> bool:
    """在真实控制台里运行 `opencode attach`（绝不把 stdio 接到 DEVNULL）。"""
    creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x00000010) if os.name == "nt" else 0
    proj = str(project_root())
    try:
        subprocess.Popen(
            [exe, "attach", base_url, "--dir", proj, "--session", session_id], cwd=proj, creationflags=creationflags
        )
    except OSError as exc:
        raise OpenCodeError(f"打开 OpenCode 对话界面失败：{exc}") from exc
    return True


def launch_tui(base_url: str, session_id: str) -> bool:
    """打开 OpenCode 对话界面，停在指定专属项目与指定会话上。"""
    exe = _opencode_exe()
    if not exe:
        raise OpenCodeError("本机没有找到 OpenCode，请先安装 OpenCode 再用这个功能。")
    ui_mode = os.environ.get("TIYOUJU_OPENCODE_UI", "").strip().lower()
    if ui_mode != "tui" and _launch_web_app(base_url, session_id):
        return True
    return _launch_console_tui(exe, base_url, session_id)


# ---------------------------------------------------------------- 对外核心动作


def open_or_resume(question_id: str, practice_id: str = "") -> dict[str, Any]:
    """OneNote 上「AI 订正答案（OpenCode）」被点击后干的事。

    严格遵守一题一会话：
    - 首次点击：建会话 → 持久化 (question_id -> session_id) → 打开 OpenCode → 自动发订正指令。
    - 再次点击（包括本题的其他练习页、连点或重试）：始终精确回到原会话，不重建、不重发初始指令。
    - 并发双击：通过单题互斥锁保证不会重复建出多个会话。
    """
    from .models import PublishedQuestion

    clean_qid = str(question_id or "").strip()
    if not clean_qid:
        raise OpenCodeError("缺少题目定位码，没法建立 OpenCode 会话。")

    with _question_lock(clean_qid):
        try:
            publication = PublishedQuestion.objects.get(pk=clean_qid)
        except PublishedQuestion.DoesNotExist:
            raise OpenCodeError("这道题已经不在题库里了，OpenCode 会话没法建立。") from None
        except (ValueError, TypeError):
            raise OpenCodeError("题目定位码不对，没法建立 OpenCode 会话。") from None

        page_id = resolve_page_id(publication, practice_id)
        if not page_id:
            raise OpenCodeError("这道题还没有对应的 OneNote 页面，先建好答题页再来订正。")

        root = ensure_project()
        _sync_webui_model_to_project(root)
        base_url, _port = ensure_server()
        if _sync_live_session_model(root, base_url):
            base_url, _port = ensure_server()
        active_model = read_project_model()
        # 进锁后刷新一次，确保紧邻前一次并发写入的结果立即可见。
        publication.refresh_from_db(fields=["extras"])
        session_id = load_binding(publication.extras or {})

        if session_id:
            if not session_exists(base_url, session_id):
                raise OpenCodeError(
                    "这道题原来绑定的 OpenCode 会话已经不存在或被删除了，不允许静默新建会话。"
                    "请在 OpenCode 里恢复原会话后再试。"
                )
            launch_tui(base_url, session_id)
            return {
                "ok": True,
                "action": "resumed",
                "session_id": session_id,
                "page_id": page_id,
                "question_id": str(publication.pk),
                "message": "已回到这道题原有的 OpenCode 订正会话。",
            }

        session_id = create_session(base_url, f"订正 · 第 {publication.number} 题")
        save_binding(publication, session_id)
        launch_tui(base_url, session_id)

        with _DISCLOSURE_LOCK:
            show_disclosure = _needs_disclosure(root)
            if show_disclosure:
                _mark_disclosed(root)

    # 在释放单题锁后再弹说明，避免用户尚未点击确认时长时间占用互斥锁。
    if show_disclosure:
        _notify_user(DISCLOSURE_TEXT)

    instruction = build_instruction(str(publication.pk), page_id)

    def _send() -> None:
        try:
            send_instruction(base_url, session_id, instruction, model=active_model)
        except OpenCodeError as exc:
            logger.warning("OpenCode 订正失败 session=%s: %s", session_id, exc)
            _notify_user(f"OpenCode 没能完成订正：{exc}", error=True)
            return
        except Exception as exc:  # noqa: BLE001 - 失败也要给老师一句人话
            logger.exception("OpenCode 订正出错 session=%s", session_id)
            _notify_user(f"OpenCode 订正时出错了：{exc}", error=True)
            return

    threading.Thread(target=_send, name="opencode-correction-prompt", daemon=True).start()

    return {
        "ok": True,
        "action": "created",
        "session_id": session_id,
        "page_id": page_id,
        "question_id": str(publication.pk),
        "message": "已为这道题新建 OpenCode 订正会话并开始订正。",
    }


# ---------------------------------------------------------------- HTTP 接口


def _guard_local(request: HttpRequest) -> JsonResponse | None:
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return JsonResponse({"ok": False, "error": "只能在当前电脑本机配置 OpenCode。"}, status=403)
    if request.headers.get("X-QB-Request") != "1":
        return JsonResponse({"ok": False, "error": "请求需从题库页面发起"}, status=403)
    return None


def _json_body(request: HttpRequest) -> dict[str, Any]:
    try:
        data = json.loads((request.body or b"{}").decode("utf-8") or "{}")
    except (ValueError, UnicodeDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


@csrf_exempt
def ai_correct_view(request: HttpRequest) -> JsonResponse:
    """POST /api/opencode/ai-correct：由 OneNote 链接回调本机服务。"""
    if request.method != "POST":
        return JsonResponse({"ok": False, "error": "只接受 POST"}, status=405)
    payload = _json_body(request)
    question_id = str(payload.get("question") or "").strip()
    practice_id = str(payload.get("practice") or "").strip()
    if not question_id:
        return JsonResponse({"ok": False, "error": "缺少题目 ID"}, status=400)
    try:
        result = open_or_resume(question_id, practice_id)
    except OpenCodeError as exc:
        logger.warning("OpenCode 一键订正失败 question=%s: %s", question_id, exc)
        return JsonResponse({"ok": False, "error": str(exc)}, status=200)
    except Exception as exc:  # noqa: BLE001 - 失败也要给老师一句人话
        logger.exception("OpenCode 一键订正出错 question=%s", question_id)
        return JsonResponse({"ok": False, "error": f"出错了：{exc}"}, status=200)
    return JsonResponse(result)


@csrf_exempt
def setup_status_view(request: HttpRequest) -> JsonResponse | HttpResponseNotAllowed:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard_local(request)
    if refused:
        return refused
    refresh = str(request.GET.get("refresh") or "").strip() in {"1", "true", "yes"}
    return JsonResponse(inspect_setup_status(fast=not refresh))


@csrf_exempt
def setup_init_view(request: HttpRequest) -> JsonResponse | HttpResponseNotAllowed:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard_local(request)
    if refused:
        return refused
    try:
        return JsonResponse({"ok": True, "setup": init_project_wizard()})
    except OpenCodeError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
def setup_model_view(request: HttpRequest) -> JsonResponse | HttpResponseNotAllowed:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard_local(request)
    if refused:
        return refused
    payload = _json_body(request)
    model = str(payload.get("model") or "").strip()
    try:
        return JsonResponse({"ok": True, "setup": set_project_model(model)})
    except OpenCodeError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
def setup_verify_skill_view(request: HttpRequest) -> JsonResponse | HttpResponseNotAllowed:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard_local(request)
    if refused:
        return refused
    try:
        return JsonResponse({"ok": True, "setup": verify_skill_setup()})
    except OpenCodeError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
def setup_bind_view(request: HttpRequest) -> JsonResponse | HttpResponseNotAllowed:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard_local(request)
    if refused:
        return refused
    try:
        return JsonResponse({"ok": True, "setup": complete_binding()})
    except OpenCodeError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)


@csrf_exempt
def setup_providers_terminal_view(request: HttpRequest) -> JsonResponse | HttpResponseNotAllowed:
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard_local(request)
    if refused:
        return refused
    try:
        return JsonResponse(open_providers_terminal())
    except OpenCodeError as exc:
        return JsonResponse({"ok": False, "error": str(exc)}, status=400)
