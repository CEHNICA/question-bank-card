"""题有据 × OpenCode 集成。

核心原则：
1. 在本机准备「题有据专属」的 OpenCode 项目（AGENTS.md / opencode.json / 题有据 Skill）。
2. 严格遵守「一题一会话」：以题目唯一 ID 绑定 OpenCode 会话，即使存在多个 OneNote 练习页也始终进入同一会话。
3. 提供「AI 订正答案」OneNote 入口与「OpenCode 环境检测与首次绑定向导」本地接口。

刻意不做：不建聊天界面、不建会话管理后台、不动 OpenCode 内部数据库、
不重新开发题有据已有的 Skill / CLI / MCP、不在第一版实现跨会话长期记忆系统。
"""

from __future__ import annotations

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
        "permission": {"edit": "allow", "bash": "allow", "webfetch": "deny"},
    }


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
        caps = meta.get("capabilities") if isinstance(meta.get("capabilities"), dict) else {}
        cap_input = caps.get("input") if isinstance(caps.get("input"), dict) else {}
        vision = bool(cap_input.get("image"))
        cost = meta.get("cost") if isinstance(meta.get("cost"), dict) else {}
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
        with urllib.request.urlopen(request, timeout=timeout) as response:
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


def ensure_server() -> tuple[str, int]:
    """确保这个项目的 OpenCode 服务在跑，返回 (基地址, 端口)。

    已经在跑就直接复用；否则在项目目录下起一个 `opencode serve`。
    """
    with _SERVER_LOCK:
        root = ensure_project()
        state_path = _server_state_path(root)

        if state_path.is_file():
            try:
                state = json.loads(state_path.read_text(encoding="utf-8"))
                port = int(state.get("port") or 0)
            except (OSError, ValueError, TypeError):
                port = 0
            if port:
                base_url = f"http://127.0.0.1:{port}"
                if _server_alive(base_url):
                    return base_url, port

        exe = _opencode_exe()
        if not exe:
            raise OpenCodeError("本机没有找到 OpenCode，请先安装 OpenCode 再用这个功能。")

        port = _free_port()
        base_url = f"http://127.0.0.1:{port}"
        log_dir = root / ".opencode-logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = open(log_dir / "server.log", "ab", buffering=0)

        creationflags = 0
        if os.name == "nt":
            creationflags = getattr(subprocess, "DETACHED_PROCESS", 0x00000008) | getattr(
                subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
            )
        try:
            subprocess.Popen(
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
                    json.dumps({"port": port, "started_at": time.time()}, ensure_ascii=False), encoding="utf-8"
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
    if (PROJECT_ROOT / "tiyouju" / "__main__.py").is_file():
        return True, f'"{sys.executable}" -m tiyouju'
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

    model = read_project_model()
    discovered_models: list[dict[str, Any]] = []
    connected_providers: list[str] = ["opencode"]
    models_refreshed = False
    if exe and not fast:
        raw_models = _run_opencode_cli(["models", "--verbose"], timeout=10.0)
        if raw_models:
            discovered_models, connected_providers = _parse_models_verbose_output(raw_models)
            models_refreshed = True

    vision_models = _merge_vision_models(discovered_models, model)
    cli_ready, cli_path = _find_tiyouju_cli()
    skill_source = _skill_source()

    try:
        from . import tiyouju_protocol

        protocol_ready = tiyouju_protocol.is_registered()
    except Exception:
        protocol_ready = False

    binding = _read_binding_state(root)
    skill_check = binding.get("skill_check") if isinstance(binding.get("skill_check"), dict) else {}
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
    if binding.get("bound"):
        binding["model"] = clean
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
            subprocess.Popen(
                [exe, "providers", "login"],
                cwd=str(root),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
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


def create_session(base_url: str, title: str) -> str:
    status, data = _http_json(
        f"{base_url}/session{_directory_query()}", method="POST", payload={"title": title}, timeout=20.0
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


def send_instruction(base_url: str, session_id: str, text: str) -> None:
    """把订正指令发进会话，并等这一轮批改给出结果。

    用 ``prompt_async`` 发送（立刻返回，不会因为模型卡住而把调用方吊死），
    再轮询会话状态判断这一轮是成了还是败了。
    """
    status, data = _http_json(
        f"{base_url}/session/{session_id}/prompt_async{_directory_query()}",
        method="POST",
        payload={"parts": [{"type": "text", "text": text}]},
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


def launch_tui(base_url: str, session_id: str) -> bool:
    """打开 OpenCode 对话界面，停在指定专属项目与指定会话上。"""
    exe = _opencode_exe()
    if not exe:
        raise OpenCodeError("本机没有找到 OpenCode，请先安装 OpenCode 再用这个功能。")
    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NEW_CONSOLE", 0x00000010)
    proj = str(project_root())
    try:
        subprocess.Popen(
            [exe, "attach", base_url, "--dir", proj, "--session", session_id],
            cwd=proj,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
        )
    except OSError as exc:
        raise OpenCodeError(f"打开 OpenCode 对话界面失败：{exc}") from exc
    return True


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
        base_url, _port = ensure_server()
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
            send_instruction(base_url, session_id, instruction)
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
