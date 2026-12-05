"""OneNote 知识库联动模块：用于题目在 OneNote 中的答题创建、链接绑定与快速调起。"""

from __future__ import annotations

import base64
import hashlib
import html
import io
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from django.conf import settings
from django.http import HttpRequest, HttpResponseNotAllowed, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt

from . import library, library_folders, qtypes
from .models import PublishedQuestion

logger = logging.getLogger("core.onenote")
_PRACTICE_LOCK = threading.Lock()
PRACTICE_NOTEBOOK_NAME = "题有据"
ONENOTE_NOTEBOOK_FOLDER = "题有据笔记"
ONENOTE_UNFILED_NAME = "未归档笔记"
ONENOTE_SECTION_NAME = "题有据"
# 页首只留一个安静的顺序入口。Ctrl + Page Up / Page Down 是 OneNote 自己的翻页键，
# 不必在每道题的题面上再写一遍。
PRACTICE_ORDER_LABEL = "调整本组题序"
# 旧版分区「2 题 · 3f2a…」与新版「12-02 · 3 题 / 12-02 · 3 题 (2)」都要认。
_PRACTICE_SECTION_NAME_RE = re.compile(r"(?:\d+ 题 · [0-9a-f]{12}|\d{2}-\d{2} · \d+ 题(?: \(\d+\))?)")
_PRACTICE_ID_RE = re.compile(r"(?:\d{8}-)?[0-9a-f]{12}")
# 一道题最多在题库里保留多少次练习入口；旧页面仍在 OneNote 里，只是不再列进 App。
PRACTICE_HISTORY_LIMIT = 50

PS_EXE = "powershell.exe"
# 避免无控制台桌面应用(QuestionBankCard.exe)拉起 powershell.exe 时弹出可见的蓝色控制台窗口。
CREATE_NO_WINDOW: int = getattr(subprocess, "CREATE_NO_WINDOW", 0)

# 安装包 / 源码自带的桥接脚本优先；可用环境变量或破甲目录 on.ps1 覆盖。
BUNDLED_BRIDGE_PATH = Path(__file__).resolve().parent / "onenote_bridge.ps1"
LEGACY_BRIDGE_PATH = Path(r"C:\Users\17321\Documents\破甲\onenote\on.ps1")


class OneNoteError(Exception):
    """OneNote 操作异常。"""


def get_bridge_script() -> Path:
    """获取 PowerShell COM 桥接脚本路径。"""
    override = (os.environ.get("TIYOUJU_ONENOTE_BRIDGE") or "").strip()
    if override:
        path = Path(override)
        if path.is_file():
            return path
    candidates = [BUNDLED_BRIDGE_PATH]
    frozen = getattr(sys, "_MEIPASS", None)
    if frozen:
        candidates.append(Path(frozen) / "backend" / "core" / "onenote_bridge.ps1")
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    if LEGACY_BRIDGE_PATH.is_file():
        return LEGACY_BRIDGE_PATH
    raise OneNoteError("未找到 OneNote PowerShell 桥接脚本，请检查配置文件。")


def _ensure_desktop_window() -> bool:
    """在 Windows 上清理卡死的无头 /hyperlink 进程并确保桌面版 OneNote 主窗口可见。"""
    if os.name != "nt":
        return True
    try:
        data = call_bridge("ensure_window", timeout_seconds=28)
        return bool(data.get("ready")) if isinstance(data, dict) else False
    except Exception as exc:
        logger.warning("ensure OneNote desktop window failed: %s", exc)
        return False


def shell_open_onenote(url: str) -> bool:
    """用系统协议打开 onenote: 链接。先确保桌面主窗口存在，避免直接触发 /hyperlink 卡成无头进程。"""
    href = (url or "").strip()
    if not href:
        return False
    _ensure_desktop_window()
    try:
        os.startfile(href)
        return True
    except OSError as exc:
        logger.warning("shell open onenote failed: %s", exc)
        if os.name == "nt":
            try:
                flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
                subprocess.Popen(
                    ["cmd", "/c", "start", "", href],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=flags,
                )
                return True
            except OSError as nested:
                logger.warning("cmd start onenote also failed: %s", nested)
        return False


def call_bridge(op: str, timeout_seconds: int = 15, **params: Any) -> Any:
    """通过 PowerShell COM 桥接脚本执行 OneNote 操作。

    Args:
        op: 操作名称，如 'list', 'create', 'navigate', 'hyperlink'
        timeout_seconds: 超时时间（秒）
        **params: 传递给操作的命名参数

    Returns:
        OneNote 操作返回的数据内容

    Raises:
        OneNoteError: 当 COM 操作失败或超时时抛出
    """
    script_path = get_bridge_script()
    payload = {"op": op, "params": params}

    with tempfile.TemporaryDirectory() as temp_dir:
        req_file = os.path.join(temp_dir, "req.json")
        resp_file = os.path.join(temp_dir, "resp.json")

        with open(req_file, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)

        try:
            proc = subprocess.run(
                [
                    PS_EXE,
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(script_path),
                    req_file,
                    resp_file,
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_seconds,
                creationflags=CREATE_NO_WINDOW,
            )
        except subprocess.TimeoutExpired as exc:
            logger.error("OneNote bridge call timed out on op=%s", op)
            raise OneNoteError("OneNote 响应超时，请确认 OneNote 客户端是否正常运行。") from exc
        except Exception as exc:
            logger.error("Failed to run PowerShell process: %s", exc)
            raise OneNoteError(f"启动 PowerShell 桥接失败: {exc}") from exc

        if not os.path.exists(resp_file):
            logger.error(
                "OneNote bridge produced no response (exit %s)\nstdout: %s\nstderr: %s",
                proc.returncode,
                proc.stdout[-1000:],
                proc.stderr[-1000:],
            )
            raise OneNoteError("OneNote COM 桥接未生成响应，请检查 OneNote 是否已正常安装。")

        try:
            with open(resp_file, encoding="utf-8") as f:
                resp = json.load(f)
        except Exception as exc:
            raise OneNoteError(f"解析 OneNote 响应数据失败: {exc}") from exc

    if not resp.get("ok"):
        err_msg = resp.get("error", "未知 OneNote COM 错误")
        logger.warning("OneNote bridge returned error for op=%s: %s", op, err_msg)
        raise OneNoteError(err_msg)

    return resp.get("data")


# 建页时 list/hierarchy 很贵；短时缓存目标分区，连续建页少等一整轮 COM。
_SECTION_CACHE: tuple[str, str, str, str] | None = None
_SECTION_CACHE_AT = 0.0
_SECTION_CACHE_TTL = 3600.0
_SECTION_CACHE_LOCK = threading.Lock()
# 首次初始化会真的创建笔记本/分区；同一时刻只让一个线程去做，避免连点建出重复笔记本。
_SECTION_BOOTSTRAP_LOCK = threading.Lock()


def clear_section_cache() -> None:
    """测试或笔记本变更后丢掉分区缓存。"""
    global _SECTION_CACHE, _SECTION_CACHE_AT
    with _SECTION_CACHE_LOCK:
        _SECTION_CACHE = None
        _SECTION_CACHE_AT = 0.0


def _default_notebook_path() -> str:
    """首次使用时创建的 OneNote 本机笔记本位置。

    ToG / 内网机器通常没有 Microsoft 账号，也不允许同步到 OneDrive。
    优先放在当前用户的 Documents 下；目录被重定向或不可写时退回题有据数据目录。
    """
    override = (os.environ.get("TIYOUJU_ONENOTE_NOTEBOOK") or "").strip()
    if override:
        return str(Path(override).expanduser())
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    documents = home / "Documents"
    base = documents if documents.parent.exists() else Path(settings.DATA_ROOT)
    return str(base / ONENOTE_NOTEBOOK_FOLDER)


def _ready_failure_message(data: dict[str, Any]) -> str:
    """把桥接返回的初始化状态翻成老师能照着做的一句话。"""
    state = str(data.get("state") or "").strip()
    if state == "not_installed":
        return "没有找到桌面版 OneNote。请先安装 OneNote 2016/Office 桌面版；网页版和商店版不支持自动建页。"
    if state == "com_unavailable":
        return (
            "OneNote 已安装，但本机 COM 接口没有响应。可能是商店版、Office 未激活、"
            "或题有据以管理员身份运行；请改用桌面版 OneNote 2016/Office 后重试。"
        )
    if state == "first_run":
        return (
            "OneNote 还没有完成首次设置。已为你打开 OneNote，请按提示选择「本机/此电脑」"
            "创建或打开笔记本，完成后回到题有据重试；若一直停在登录页，请让 IT 确认 Office 已激活。"
        )
    if state == "no_writable_section":
        return "笔记本里没有可写入的普通分区，自动创建分区也没有成功。请在 OneNote 中新建一个普通分区后重试。"
    if state == "no_notebook":
        return (
            "没有找到可用的 OneNote 笔记本，自动创建本机笔记本也没有成功。"
            "请打开桌面版 OneNote，点「文件 → 新建 → 此电脑」建一本本机笔记本后重试；"
            "阅读下载题包的作者笔记不需要打开 OneNote。"
        )
    detail = str(data.get("error") or "").strip()
    if detail:
        return f"OneNote 尚未准备好：{detail[:160]}"
    return "OneNote 尚未准备好，请稍后重试。"


def _bootstrap_target_section(notebook_id: str = "") -> tuple[str, str, str, str]:
    """没有可用笔记本/分区时，让桥接创建本机笔记本与分区，再返回目标。

    返回的 notebook_id 可能为空：桥接退回到独立 .one 分区或 OneNote 的
    「未归档笔记」时没有笔记本。单题笔记仍可写入；连续做题会单独提示。
    """
    global _SECTION_CACHE, _SECTION_CACHE_AT
    try:
        with _SECTION_BOOTSTRAP_LOCK:
            if not notebook_id:
                now = time.monotonic()
                with _SECTION_CACHE_LOCK:
                    if _SECTION_CACHE is not None and (now - _SECTION_CACHE_AT) < _SECTION_CACHE_TTL:
                        return _SECTION_CACHE
            data = call_bridge(
                "ensure_ready",
                timeout_seconds=75,
                notebookPath=_default_notebook_path(),
                notebookName=PRACTICE_NOTEBOOK_NAME,
                sectionName=ONENOTE_SECTION_NAME,
                unfiledName=ONENOTE_UNFILED_NAME,
                notebookId=notebook_id or "",
            )
    except OneNoteError as exc:
        if "unknown op: ensure_ready" in str(exc).lower():
            raise OneNoteError("当前 OneNote 桥接脚本不支持自动初始化，请更新题有据后重试。") from exc
        if "响应超时" in str(exc):
            raise OneNoteError(
                "OneNote 启动或初始化超时。请先打开桌面版 OneNote，完成首次设置（选择「本机/此电脑」）后再回来重试。"
            ) from exc
        raise
    if not isinstance(data, dict):
        raise OneNoteError("OneNote 初始化没有返回结果，请重试。")
    if not data.get("ready"):
        logger.warning(
            "OneNote ensure_ready failed: state=%s window=%s error=%s",
            data.get("state"),
            data.get("window"),
            str(data.get("error") or "")[:300],
        )
        raise OneNoteError(_ready_failure_message(data))

    section = data.get("section") if isinstance(data.get("section"), dict) else {}
    notebook = data.get("notebook") if isinstance(data.get("notebook"), dict) else {}
    section_id = str(section.get("id") or "").strip()
    if not section_id:
        raise OneNoteError("OneNote 已初始化，但没有返回可写入的分区。请重试。")
    notebook_id = str(notebook.get("id") or "").strip()
    notebook_name = str(notebook.get("name") or "").strip()
    section_name = str(section.get("name") or "").strip()
    fallback = str(data.get("fallback") or "").strip()
    if not notebook_name:
        notebook_name = ONENOTE_UNFILED_NAME if fallback == "unfiled" else "未归档分区"
    if not section_name:
        section_name = ONENOTE_SECTION_NAME

    result = (notebook_id, section_id, notebook_name, section_name)
    with _SECTION_CACHE_LOCK:
        _SECTION_CACHE = result
        _SECTION_CACHE_AT = time.monotonic()
    if fallback:
        logger.warning(
            "OneNote is using fallback=%s section=%s notebook_id=%s", fallback, section_id, notebook_id or "(none)"
        )
    elif data.get("created_notebook") or data.get("created_section"):
        logger.info(
            "OneNote initialized a local target: created_notebook=%s created_section=%s notebook=%s section=%s",
            data.get("created_notebook"),
            data.get("created_section"),
            notebook_id or "(none)",
            section_id,
        )
    return result


def resolve_target_section() -> tuple[str, str, str, str]:
    """寻找适合存放做题记录的笔记本与分区。

    优先级：
    1. 查找包含 '题有据' 的笔记本
    2. 查找 'math' 或 '高中数学思想导引' 笔记本
    3. 取第一个可用普通笔记本

    Returns:
        (notebook_id, section_id, notebook_name, section_name)
    """
    global _SECTION_CACHE, _SECTION_CACHE_AT
    now = time.monotonic()
    with _SECTION_CACHE_LOCK:
        if _SECTION_CACHE is not None and (now - _SECTION_CACHE_AT) < _SECTION_CACHE_TTL:
            return _SECTION_CACHE

    try:
        data = call_bridge("list")
    except OneNoteError:
        # OneNote may still be booting (or COM refused the first call).  Give
        # the initialization path a chance to start it and create a notebook.
        return _bootstrap_target_section()
    notebooks = data.get("notebooks") or []
    if not notebooks:
        # COM 能启动时主窗口与笔记本可能仍在加载，不能把第一次空结果当作最终状态。
        if _ensure_desktop_window():
            for _ in range(2):
                time.sleep(0.35)
                try:
                    notebooks = call_bridge("list").get("notebooks") or []
                except OneNoteError:
                    return _bootstrap_target_section()
                if notebooks:
                    break
        if not notebooks:
            # 完全没有笔记本（企业/政务新机器最常见）：不要停在这里等老师手动建，
            # 让桥接在本机创建专用笔记本与可写分区；建不了再退回独立分区/未归档笔记。
            return _bootstrap_target_section()

    target_nb = None
    # 策略 1: 专用笔记本
    for nb in notebooks:
        name = nb.get("name", "")
        if "题有据" in name:
            target_nb = nb
            break

    # 策略 2: 数学或学科笔记本
    if target_nb is None:
        for nb in notebooks:
            name = nb.get("name", "").lower()
            if name in {"math", "高中数学思想导引", "数学"}:
                target_nb = nb
                break

    # 策略 3: 第一个有效笔记本
    if target_nb is None:
        target_nb = notebooks[0]

    nb_id = target_nb["id"]
    nb_name = target_nb["name"]

    # 读取该笔记本的分区列表（必须过滤掉回收站、只读、加密等不可写入的分区）
    try:
        hier = call_bridge("hierarchy", id=nb_id, scope=3).get("xml", "")
    except OneNoteError:
        return _bootstrap_target_section(str(nb_id))
    valid_sections: list[tuple[str, str]] = []
    for match in re.finditer(r"<(?:one:)?Section\b([^>]*)>", hier):
        attr_str = match.group(1)
        attrs = dict(re.findall(r'(\w+)="([^"]*)"', attr_str))
        sec_name = attrs.get("name", "")
        sec_id = attrs.get("ID", "")
        if not sec_id or _PRACTICE_SECTION_NAME_RE.fullmatch(sec_name):
            continue

        sec_path = attrs.get("path", "").lower()
        # 跳过回收站及只读/锁定分区，避免 CreateNewPage 抛出 0x8004202E (hrInsertingIntoRecycleBin)
        if (
            attrs.get("isInRecycleBin", "").lower() == "true"
            or attrs.get("isDeletedPages", "").lower() == "true"
            or attrs.get("readOnly", "").lower() == "true"
            or attrs.get("locked", "").lower() == "true"
            or "onenote_recyclebin" in sec_path
            or "deletedpages" in sec_path
            or sec_name in {"删除的页面", "Deleted Pages"}
        ):
            continue

        valid_sections.append((sec_name, sec_id))

    if not valid_sections:
        # 笔记本存在但没有任何可写分区：同样交给初始化流程在该笔记本里建分区，
        # 而不是让老师先手动新建分区再回来。
        return _bootstrap_target_section(str(nb_id))

    # 优先匹配适合做题记录的分区名称，其次匹配包含“题”字的分区，最后回退到第一个普通分区
    target_sec_id = None
    target_sec_name = None
    preferred_names = ("题有据", "做题解答", "题库答题", "数学试题", "试题", "草稿过程", "错题解答")
    for preferred in preferred_names:
        for sec_name, sec_id in valid_sections:
            if sec_name == preferred:
                target_sec_name = sec_name
                target_sec_id = sec_id
                break
        if target_sec_id is not None:
            break

    if target_sec_id is None:
        for sec_name, sec_id in valid_sections:
            if "题" in sec_name:
                target_sec_name = sec_name
                target_sec_id = sec_id
                break

    if target_sec_id is None or target_sec_name is None:
        target_sec_name, target_sec_id = valid_sections[0]

    result = (str(nb_id), str(target_sec_id), str(nb_name), str(target_sec_name))
    with _SECTION_CACHE_LOCK:
        _SECTION_CACHE = result
        _SECTION_CACHE_AT = time.monotonic()
    return result


def _display_source_name(name: str) -> str:
    """页面上展示的来源名：去掉文件后缀，笔记本列表更好读。"""
    text = str(name or "").strip() or "未命名试卷"
    cleaned = re.sub(r"\.(?:pdf|docx?|pptx?)$", "", text, flags=re.IGNORECASE).strip()
    return cleaned or text


def _cite_source(name: str) -> str:
    """能写进标题的出处。微信图片、整夹照片这类文件名不写。"""
    raw = str(name or "").strip()
    if not raw:
        return ""
    text = _display_source_name(raw)
    if text in {"未命名试卷", "未命名"}:
        return ""
    if re.search(r"等\s*\d+\s*张(?:照片|图片)\s*$", text):
        return ""
    if re.match(r"^(?:微信图片|微信图像|IMG|DSC|PXL|Screenshot|屏幕截图)(?:[_\-\s\d]|$)", text, re.IGNORECASE):
        return ""
    return text


def _page_title(_publication: PublishedQuestion | None = None) -> str:
    """OneNote 页标题：按创建时间命名，列表里最好认、最好排。"""
    return datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S")


def format_question_body(publication: PublishedQuestion) -> tuple[str, str]:
    """将题目信息格式化为适合在 OneNote 中做题的页面标题与正文模板。

    Returns:
        (page_title, page_text)
    """
    content = publication.content or {}
    source_name = _display_source_name(publication.source_filename or "未命名试卷")
    number = publication.number
    title = _page_title(publication)

    qtype_label = qtypes.label(publication.question_type)
    origin = content.get("origin") or ""

    meta_lines = [
        f"【来源】：{source_name}",
        f"【题号】：第 {number} 题" if number else "【题号】：未标号",
        f"【题型】：{qtype_label}",
    ]
    if origin:
        meta_lines.append(f"【题源】：{origin}")

    meta_block = "\n".join(meta_lines)

    stem = content.get("stem") or "(无文字题干)"
    options = content.get("options") or {}

    opt_lines = []
    if isinstance(options, dict) and options:
        for key in sorted(options.keys()):
            opt_lines.append(f"{key}. {options[key]}")

    options_block = "\n".join(opt_lines) if opt_lines else ""

    text_parts = ["==== 题有据 · 题目信息 ====", meta_block, "", "==== 题面 ====", stem]
    if options_block:
        text_parts.extend(["", options_block])

    text_parts.extend(
        [
            "",
            "==================================================",
            "【我的解答过程与思考草稿】",
            "（请在此处书写推导步骤、绘制图示或记录解题要点）",
            "",
        ]
    )

    page_text = "\n".join(text_parts)
    return title, page_text


# ---------------- 题面渲染与页面排版 ----------------

ONE_NS = "http://schemas.microsoft.com/office/onenote/2013/onenote"
PAGE_ID_PLACEHOLDER = "__QB_PAGE_ID__"
BACKLINK_SCHEME = "tiyouju"
# OneNote 页面里题面图的最大显示宽度（磅）。再宽在常规窗口里就要横向滚动了。
MAX_IMAGE_WIDTH_PT = 520.0
DEFAULT_OUTLINE_X_PT = 36.0
DEFAULT_OUTLINE_Y_PT = 86.0
DEFAULT_OUTLINE_WIDTH_PT = 540.0
FALLBACK_OUTLINE_WIDTH_PT = 420.0
FALLBACK_INK_WIDTH_PT = 240.0
# 新一刷插在当前整页最右侧内容再往右留白 240pt 处，聚焦时左侧旧解法落在视野外，天然防剧透。
SAFE_HORIZONTAL_GAP_PT = 240.0

# NOTE: 只在题面图渲染失败时才走文字兜底，所以这里只覆盖中学数学最常见的命令，
# 目标是「读得懂」，不是完整的 LaTeX 排版。
_LATEX_SYMBOLS = {
    r"\triangle": "△",
    r"\angle": "∠",
    r"\perp": "⊥",
    r"\parallel": "∥",
    r"\cdot": "·",
    r"\times": "×",
    r"\div": "÷",
    r"\pm": "±",
    r"\leqslant": "≤",
    r"\geqslant": "≥",
    r"\leq": "≤",
    r"\geq": "≥",
    r"\le": "≤",
    r"\ge": "≥",
    r"\neq": "≠",
    r"\ne": "≠",
    r"\approx": "≈",
    r"\infty": "∞",
    r"\pi": "π",
    r"\alpha": "α",
    r"\beta": "β",
    r"\gamma": "γ",
    r"\theta": "θ",
    r"\lambda": "λ",
    r"\omega": "ω",
    r"\in": "∈",
    r"\cup": "∪",
    r"\cap": "∩",
    r"\subseteq": "⊆",
    r"\subset": "⊂",
    r"\varnothing": "∅",
    r"\emptyset": "∅",
    r"\circ": "°",
    r"\Rightarrow": "⇒",
    r"\rightarrow": "→",
    r"\to": "→",
    r"\cong": "≅",
    r"\sim": "∽",
    r"\because": "∵",
    r"\therefore": "∴",
}


def latex_to_plain(text: str) -> str:
    """把题干里的 LaTeX 粗略转成可读的 Unicode 文本（仅用于渲染失败时的兜底）。"""
    if not text:
        return ""
    result = text
    # 先处理带参数的结构，再处理单个符号，避免 \sqrt 被符号表误伤
    for _ in range(3):
        result = re.sub(r"\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}", r"(\1)/(\2)", result)
        result = re.sub(r"\\sqrt\s*\[([^{}\]]*)\]\s*\{([^{}]*)\}", r"\1√(\2)", result)
        result = re.sub(r"\\sqrt\s*\{([^{}]*)\}", r"√\1", result)
    result = re.sub(r"\\(?:overline|vec|overrightarrow)\s*\{([^{}]*)\}", r"\1", result)
    result = re.sub(r"\\(?:text|mathrm|mathbf|operatorname)\s*\{([^{}]*)\}", r"\1", result)
    for command in sorted(_LATEX_SYMBOLS, key=len, reverse=True):
        result = re.sub(re.escape(command) + r"(?![A-Za-z])", _LATEX_SYMBOLS[command], result)
    result = result.replace(r"\left", "").replace(r"\right", "")
    result = re.sub(r"\^\{\\circ\}|\^\\circ", "°", result)
    result = re.sub(r"\^\{([^{}]*)\}", r"^\1", result)
    result = re.sub(r"_\{([^{}]*)\}", r"_\1", result)
    result = result.replace(r"\{", "{").replace(r"\}", "}").replace(r"\,", " ").replace(r"\;", " ")
    result = result.replace("$", "")
    return result


def cached_question_image(publication: PublishedQuestion) -> bytes | None:
    """只读已有题面图缓存，绝不启动无头浏览器。"""
    from . import library_clipboard as clip

    cache_file = clip._cache_path(publication, mode="combined")
    try:
        if cache_file.is_file() and cache_file.stat().st_size > 0:
            return cache_file.read_bytes()
    except OSError:
        return None
    return None


def _load_source_crop_bytes(folder: Path, item: Any, *, publication_id: Any) -> bytes | None:
    """读取并校验单张入库原图裁片；发现缺失、损坏或与入库指纹不符时返回 None。"""
    if not isinstance(item, dict):
        return None
    name = str(item.get("file") or "")
    if not name or Path(name).name != name:
        return None
    candidate = folder / name
    try:
        if not candidate.is_file():
            return None
        data = candidate.read_bytes()
    except OSError:
        return None

    expected_sha = item.get("image_sha256")
    if isinstance(expected_sha, str) and expected_sha:
        actual_sha = hashlib.sha256(data).hexdigest()
        if actual_sha != expected_sha:
            logger.warning("OneNote 原图裁片校验不一致 %s/%s", publication_id, name)
            return None

    from PIL import Image

    try:
        with Image.open(io.BytesIO(data)) as opened:
            size = opened.size
            opened.load()
    except (OSError, ValueError, SyntaxError):
        logger.warning("OneNote 原图裁片无法解码 %s/%s", publication_id, name)
        return None

    expected_w, expected_h = item.get("width"), item.get("height")
    if type(expected_w) is int and type(expected_h) is int and (expected_w, expected_h) != size:
        logger.warning("OneNote 原图裁片尺寸不符 %s/%s: %s != %s", publication_id, name, size, (expected_w, expected_h))
        return None
    return data


def _source_image_png(publication: PublishedQuestion) -> bytes | None:
    """原图题直接读取本机已入库的原卷裁片（多段时纵向拼接），无需启动无头浏览器。"""
    content = publication.content or {}
    if content.get("body_mode") != "source_image":
        return None
    items = content.get("question_images") or []
    if not isinstance(items, list) or not items:
        return None
    from django.conf import settings
    from PIL import Image

    folder = Path(settings.DATA_ROOT) / "library" / str(publication.pk)
    raw_crops: list[bytes] = []
    for item in items:
        crop = _load_source_crop_bytes(folder, item, publication_id=publication.pk)
        if crop is None:
            return None
        raw_crops.append(crop)
    if len(raw_crops) == 1:
        return raw_crops[0]
    images: list[Image.Image] = []
    try:
        for raw in raw_crops:
            with Image.open(io.BytesIO(raw)) as opened:
                images.append(opened.convert("RGB"))
        gap = 12
        width = max(item.width for item in images)
        height = sum(item.height for item in images) + gap * (len(images) - 1)
        canvas = Image.new("RGB", (width, height), (255, 255, 255))
        y = 0
        for item in images:
            canvas.paste(item, (0, y))
            y += item.height + gap
        buf = io.BytesIO()
        canvas.save(buf, format="PNG", optimize=True)
        return buf.getvalue()
    except OSError:
        return None
    finally:
        for item in images:
            item.close()


def render_question_image(publication: PublishedQuestion) -> bytes | None:
    """复用「复制题目图片」的无头浏览器管线，把题面（含公式与配图）渲染成 PNG。

    渲染失败只记日志并返回 None，由调用方退回文字版，不让建页整体失败。
    """
    from . import library_clipboard as clip

    cached = cached_question_image(publication)
    if cached is not None:
        return cached
    source_png = _source_image_png(publication)
    if source_png is not None:
        return source_png

    cache_file = clip._cache_path(publication, mode="combined")
    render_errors = (
        clip.ClipboardError,
        TimeoutError,
        subprocess.SubprocessError,
        OSError,
        RuntimeError,
        ValueError,
        ImportError,
    )
    try:
        payload, _figures = clip._collect(publication, mode="combined")
    except render_errors as err:
        logger.warning("OneNote 题面图收集失败 %s: %s", publication.pk, err)
        return None

    # NOTE: 与「复制题目图片」共用同一把锁，避免两个无头浏览器同时抢资源；最多等 30 秒
    if not clip._render_lock.acquire(timeout=30):
        logger.warning("OneNote 题面图渲染排队超时 %s", publication.pk)
        return None
    try:
        # 排队期间别的线程（预热 / 复制）可能已经渲染完并落盘，拿到锁后先复查缓存。
        cached_after_wait = cached_question_image(publication)
        if cached_after_wait is not None:
            return cached_after_wait
        png = clip._render_question_png(payload)
    except render_errors as err:
        logger.warning("OneNote 题面图渲染失败 %s: %s", publication.pk, err)
        return None
    finally:
        clip._render_lock.release()

    try:
        cache_file.write_bytes(png)
    except OSError:
        pass
    return png


# 首次建页时等题面图的最长时间：渲染与「找分区 / 起 COM」并行，赶得上就一次带图建页，赶不上再后台补。
IMAGE_WAIT_BUDGET_SECONDS = 8.0


def _render_in_background(publication: PublishedQuestion) -> tuple[dict[str, Any], threading.Event]:
    """在后台线程渲染题面图；返回（结果槽, 完成信号）。渲染失败时结果槽里 png 为 None。"""
    holder: dict[str, Any] = {"png": None}
    done = threading.Event()

    def _work() -> None:
        try:
            holder["png"] = render_question_image(publication)
        except Exception:  # noqa: BLE001 - 渲染异常只退回文字页，不拖垮建页
            logger.exception("OneNote 并行渲染题面图失败 %s", publication.pk)
        finally:
            done.set()
            try:
                from django.db import connections

                connections.close_all()
            except Exception:  # noqa: BLE001
                pass

    threading.Thread(target=_work, name=f"onenote-render-{publication.pk}", daemon=True).start()
    return holder, done


def prewarm_question_image(publication: PublishedQuestion) -> bool:
    """题目被选中时提前把题面图渲染进缓存，之后「记笔记」建页就能一次带图。

    已有缓存、原图题或渲染通道正忙时直接跳过（不排队、不抢资源）。
    """
    from . import library_clipboard as clip

    if cached_question_image(publication) is not None or _source_image_png(publication) is not None:
        return False
    if not clip._render_lock.acquire(blocking=False):
        return False
    clip._render_lock.release()
    return render_question_image(publication) is not None


def _prewarm_in_background(publication_id: str) -> None:
    try:
        publication = PublishedQuestion.objects.get(pk=publication_id)
        prewarm_question_image(publication)
    except PublishedQuestion.DoesNotExist:
        return
    except Exception:  # noqa: BLE001 - 预热只是加速手段，失败不能影响任何操作
        logger.exception("OneNote 题面图预热失败 %s", publication_id)
    finally:
        try:
            from django.db import connections

            connections.close_all()
        except Exception:  # noqa: BLE001
            pass


def _ensure_protocol_background() -> None:
    try:
        from . import tiyouju_protocol

        tiyouju_protocol.ensure_registered()
    except Exception as exc:  # noqa: BLE001
        logger.warning("tiyouju:// 协议注册失败: %s", exc)


def _backfill_page_image(publication_id: str, page_id: str, section_id: str, title: str) -> None:
    """建页已经打开后，后台再补题面图，避免无头渲染拖住首次打开。"""
    try:
        publication = PublishedQuestion.objects.get(pk=publication_id)
    except PublishedQuestion.DoesNotExist:
        return
    png = render_question_image(publication)
    if not png:
        return
    try:
        page_xml = build_page_xml(publication, title, png)
        call_bridge("create_xml", timeout_seconds=40, sectionId=section_id, pageXml=page_xml, pageId=page_id)
    except Exception:
        logger.exception("OneNote 后台补题面图失败 publication=%s page=%s", publication_id, page_id)


_INVALID_XML_CHAR_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]")


def _xml_safe(text: Any) -> str:
    """剥离 XML 1.0 禁止的控制字符，避免降级纯文本或异常字符破坏 OneNote 页面 XML。"""
    return _INVALID_XML_CHAR_RE.sub("", str(text or ""))


def _cdata(html_text: str) -> str:
    """OneNote 文本节点内容是 CDATA 包裹的 HTML。"""
    cleaned = _xml_safe(html_text).replace("]]>", "]]&gt;")
    return "<![CDATA[" + cleaned + "]]>"


def _text_oe(html_text: str) -> str:
    return f"<one:OE><one:T>{_cdata(html_text)}</one:T></one:OE>"


def _image_oe(png: bytes) -> str:
    """把 PNG 作为行内图片放进大纲，保证和上下文字按顺序排列、不会叠在一起。"""
    from PIL import Image

    with Image.open(io.BytesIO(png)) as image:
        pixel_width, pixel_height = image.size
    # 渲染倍率为 2，CSS 像素再换算成磅（×0.75）
    width_pt = pixel_width / 2 * 0.75
    height_pt = pixel_height / 2 * 0.75
    if width_pt > MAX_IMAGE_WIDTH_PT:
        height_pt = height_pt * MAX_IMAGE_WIDTH_PT / width_pt
        width_pt = MAX_IMAGE_WIDTH_PT
    data = base64.b64encode(png).decode("ascii")
    return (
        '<one:OE><one:Image format="png">'
        f'<one:Size width="{width_pt:.1f}" height="{height_pt:.1f}" isSetByUser="true"/>'
        f"<one:Data>{data}</one:Data>"
        "</one:Image></one:OE>"
    )


def backlink_url(publication: PublishedQuestion) -> str:
    """OneNote 页面里「回到题有据」的链接。

    题有据每次启动端口可能不同，所以不写死 http 地址，而是走本机注册的自定义协议，
    由协议处理脚本临时查找当前运行端口。
    """
    return f"{BACKLINK_SCHEME}://question/{publication.pk}"


def copy_locator_url(publication: PublishedQuestion) -> str:
    """OneNote 页面里「复制题目 ID」的链接。

    点击后由协议处理进程直接把短码写进 Windows 剪贴板，不必先打开题库页；
    在 OneNote 里做题时也能一键把 ``Q-xxxxxxxx`` 发给 AI Agent。
    """
    return f"{BACKLINK_SCHEME}://copy/{publication.pk}"


def _span(text: str, *, size: str = "11.0pt", color: str = "#1E293B", bold: bool = False) -> str:
    """OneNote 文本节点里实际生效的是这一小段 HTML。"""
    weight = "font-weight:bold;" if bold else ""
    return f'<span style="font-family:微软雅黑;font-size:{size};color:{color};{weight}">{html.escape(_xml_safe(text))}</span>'


def _question_rows(publication: PublishedQuestion, png: bytes | None, *, header_label: str = "") -> list[str]:
    """构造一组 OneNote Outline 内部的行（回跳链接、可选刷次标头与题面图/文字兜底）。"""
    content = publication.content or {}
    link = html.escape(backlink_url(publication), quote=True)
    copy_link = html.escape(copy_locator_url(publication), quote=True)
    short_id = library.short_id_for(publication.pk)
    identity = (
        f"{_span(f'题目 ID：{short_id}', size='10.0pt', color='#64748B')}"
        f'&nbsp;&nbsp;<a href="{copy_link}">{_span("复制题目 ID", size="10.0pt", color="#047857")}</a>'
    )
    rows: list[str] = []
    if header_label:
        rows.append(
            _text_oe(
                f"{_span(header_label, size='11.0pt', color='#047857', bold=True)}"
                f'&nbsp;&nbsp;<a href="{link}">{_span("在题有据中打开此题", size="10.0pt", color="#4B5563")}</a>'
                f"&nbsp;&nbsp;·&nbsp;&nbsp;{identity}"
            )
        )
    else:
        rows.append(
            _text_oe(
                f'<a href="{link}">{_span("在题有据中打开此题", size="10.0pt", color="#4B5563")}</a>'
                f"&nbsp;&nbsp;·&nbsp;&nbsp;{identity}"
            )
        )

    if png:
        rows.append(_image_oe(png))
    else:
        # 渲染失败的兜底：去掉 $ 并把常见 LaTeX 命令转成 Unicode，至少能读
        rows.append(_text_oe(_span("题面图生成失败，下面是文字版。", size="10.0pt", color="#B91C1C")))
        stem = latex_to_plain(content.get("stem") or "(无文字题干)")
        for line in stem.splitlines():
            if line.strip():
                rows.append(_text_oe(_span(line, size="12.0pt", color="#1E293B")))
        options = content.get("options") or {}
        if isinstance(options, dict):
            for key in sorted(options):
                rows.append(
                    _text_oe(_span(f"{key}. {latex_to_plain(str(options[key]))}", size="12.0pt", color="#1E293B"))
                )
    return rows


def build_page_xml(
    publication: PublishedQuestion,
    title: str,
    png: bytes | None,
    *,
    header_label: str = "",
    practice_id: str = "",
    original_note_url: str = "",
    practice_number: int = 0,
    previous_practice: dict | None = None,
) -> str:
    """生成 OneNote 答题页的完整页面 XML（页面 ID 用占位符，由桥接脚本建页后替换）。

    题号和出处放在 OneNote 自己的大标题里。正文只留回跳链接和题面，手写写在下面的空白处。
    """
    rows = _question_rows(publication, png, header_label=header_label)
    if practice_id:
        sort_link = f"{BACKLINK_SCHEME}://practice/{practice_id}"
        meta = ""
        if practice_number > 1:
            meta = _span(f"第 {practice_number} 次", size="10.0pt", color="#475569")
            previous = previous_practice if isinstance(previous_practice, dict) else {}
            previous_date = _short_day(str(previous.get("date") or ""))
            if previous_date:
                label = _span(f"上次 {previous_date}", size="10.0pt", color="#047857")
                previous_url = str(previous.get("url") or "")
                if previous_url.startswith(("onenote:", "http")):
                    meta += _span(" · ", size="10.0pt", color="#94A3B8")
                    meta += f'<a href="{html.escape(previous_url, quote=True)}">{label}</a>'
                else:
                    meta += _span(" · ", size="10.0pt", color="#94A3B8") + label
            meta += "&nbsp;&nbsp;"
        rows.insert(
            0,
            _text_oe(meta + f'<a href="{sort_link}">{_span(PRACTICE_ORDER_LABEL, size="10.0pt", color="#047857")}</a>'),
        )
        if original_note_url.startswith("onenote:"):
            link = html.escape(original_note_url, quote=True)
            rows.insert(
                2, _text_oe(f'<a href="{link}">{_span("打开此题原有笔记", size="10.0pt", color="#4B5563")}</a>')
            )
    return (
        '<?xml version="1.0"?>'
        f'<one:Page xmlns:one="{ONE_NS}" ID="{PAGE_ID_PLACEHOLDER}">'
        f"<one:Title><one:OE><one:T>{_cdata(html.escape(title))}</one:T></one:OE></one:Title>"
        f'<one:Outline><one:Position x="{DEFAULT_OUTLINE_X_PT:.1f}" y="{DEFAULT_OUTLINE_Y_PT:.1f}" z="0"/>'
        f'<one:Size width="{DEFAULT_OUTLINE_WIDTH_PT:.1f}" height="240.0" isSetByUser="true"/>'
        f"<one:OEChildren>{''.join(rows)}</one:OEChildren></one:Outline>"
        "</one:Page>"
    )


def build_attempt_outline_xml(
    publication: PublishedQuestion, png: bytes | None, *, x: float, y: float, header_label: str
) -> str:
    """构造可追加到现有 OneNote 页面的独立 <one:Outline> 片段（带定位坐标与刷次标头）。"""
    rows = _question_rows(publication, png, header_label=header_label)
    return (
        f'<one:Outline xmlns:one="{ONE_NS}">'
        f'<one:Position x="{x:.1f}" y="{y:.1f}" z="0"/>'
        f'<one:Size width="{DEFAULT_OUTLINE_WIDTH_PT:.1f}" height="240.0" isSetByUser="true"/>'
        f"<one:OEChildren>{''.join(rows)}</one:OEChildren>"
        "</one:Outline>"
    )


def compute_page_right_edge(page_xml: str) -> float:
    """扫描 OneNote 页面 XML 中所有 Outline / InkDrawing / Image 等对象，计算最右侧横坐标 max_x。"""
    raw = str(page_xml or "").strip()
    if not raw:
        return 0.0
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return 0.0

    namespace = root.tag.partition("}")[0].lstrip("{")
    container_tags = {
        f"{{{namespace}}}{tag}" for tag in ("Outline", "InkDrawing", "Image", "InsertedFile", "MediaFile")
    }
    pos_tag = f"{{{namespace}}}Position"
    size_tag = f"{{{namespace}}}Size"
    ink_tag = f"{{{namespace}}}InkDrawing"

    max_x = 0.0
    for elem in root.iter():
        if elem.tag not in container_tags:
            continue
        pos = elem.find(pos_tag)
        if pos is None:
            continue
        try:
            x = float(pos.attrib.get("x", "0"))
        except (TypeError, ValueError):
            continue
        if x < 0:
            x = 0.0
        size = elem.find(size_tag)
        width = 0.0
        if size is not None:
            try:
                width = float(size.attrib.get("width", "0"))
            except (TypeError, ValueError):
                width = 0.0
        if width <= 0:
            width = FALLBACK_INK_WIDTH_PT if elem.tag == ink_tag else FALLBACK_OUTLINE_WIDTH_PT
        right = x + width
        if right > max_x:
            max_x = right
    return round(max_x, 1)


def _format_attempt_stamp(dt: datetime | None = None) -> tuple[str, str, str]:
    local_dt = (dt or datetime.now()).astimezone()
    return local_dt.isoformat(), local_dt.strftime("%Y-%m-%d"), local_dt.strftime("%Y-%m-%d %H:%M")


def _practice_signature(question_ids: list[str]) -> str:
    return hashlib.sha256(",".join(sorted(question_ids)).encode("ascii")).hexdigest()[:12]


def _practice_key(question_ids: list[str], day=None) -> str:
    """一次练习的标识：日期 + 题组指纹。

    同一天同一组题复用同一分区；换一天就是新的一次练习。
    """
    local_day = day or datetime.now().astimezone().date()
    return f"{local_day:%Y%m%d}-{_practice_signature(question_ids)}"


def _practice_section_name(count: int, day=None) -> str:
    local_day = day or datetime.now().astimezone().date()
    return f"{local_day:%m-%d} · {count} 题"


def _short_day(raw: str) -> str:
    text = str(raw or "").strip()
    return text[5:10] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text) else text


def _practice_entries(record: dict) -> list[dict]:
    if not isinstance(record, dict):
        return []
    raw = record.get("practices")
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, dict)]


def _is_practice_record(record: dict) -> bool:
    """这条 OneNote 关联是不是「连续练习」页，而不是老师自己的单题笔记。"""
    if not isinstance(record, dict):
        return False
    kind = str(record.get("kind") or "")
    if kind == "practice":
        return True
    if kind == "note":
        return False
    return bool(_PRACTICE_SECTION_NAME_RE.fullmatch(str(record.get("section") or ""))) or bool(
        _practice_entries(record)
    )


def _practice_entry_from_record(record: dict) -> dict:
    raw_attempts = record.get("attempts")
    attempts: list = raw_attempts if isinstance(raw_attempts, list) else []
    first = attempts[0] if attempts and isinstance(attempts[0], dict) else {}
    return {
        "date": str(first.get("date") or record.get("updated_at") or "")[:10],
        "section": str(record.get("section") or ""),
        "page_id": str(record.get("page_id") or ""),
        "url": str(record.get("url") or ""),
        "title": str(record.get("title") or ""),
        "attempts": [item for item in attempts if isinstance(item, dict)][:10],
    }


def _latest_practice(record: dict) -> dict:
    """这条关联里最近的一次练习页（可能就是主页面）。"""
    if not isinstance(record, dict):
        return {}
    entries = _practice_entries(record)
    if _is_practice_record(record) and str(record.get("page_id") or ""):
        if not entries or str(entries[0].get("page_id") or "") != str(record.get("page_id")):
            return _practice_entry_from_record(record)
        return entries[0]
    return entries[0] if entries else {}


def _practice_count(record: dict) -> int:
    entries = _practice_entries(record)
    page_ids = {str(item.get("page_id") or "") for item in entries}
    count = len(entries)
    main_page_id = str(record.get("page_id") or "")
    if _is_practice_record(record) and main_page_id and main_page_id not in page_ids:
        count += 1
    return count


def _record_practice(
    publication: PublishedQuestion, page: dict, title: str, notebook: str, section: str, count: int
) -> dict:
    """把这次练习页记进题目的练习历史；没有单题笔记时，最新一次就是默认入口。"""
    created_iso, created_date, _created_hm = _format_attempt_stamp()
    now_iso = datetime.now(UTC).isoformat()
    page_id = str(page.get("id") or "").strip()
    link = str(page.get("link") or "")
    extras = dict(publication.extras or {})
    record = extras.get("onenote")
    record = dict(record) if isinstance(record, dict) else {}
    entries = _practice_entries(record)
    existing = next((item for item in entries if str(item.get("page_id") or "") == page_id), None)
    if existing is not None:
        # 同一次练习再次调整题序或重新打开：页面已经在历史里，别把页上的「＋」重做区冲掉。
        existing["section"] = section or str(existing.get("section") or "")
        existing["url"] = link or str(existing.get("url") or "")
        existing["count"] = int(count)
        existing["last_opened_at"] = now_iso
        record["last_opened_at"] = now_iso
        record["last_active_at"] = now_iso
        record["practices"] = entries
        extras["onenote"] = record
        _save_onenote_extras(publication, extras)
        return record

    practice_record = _is_practice_record(record) or not str(record.get("page_id") or "")
    old_page_id = str(record.get("page_id") or "")
    old_attempts = record.get("attempts") if isinstance(record.get("attempts"), list) else []
    # 迁移旧记录或页已存在但历史里还没有：保留页上真实发生过的刷次。
    initial_attempts = (
        [item for item in old_attempts if isinstance(item, dict)][:10]
        if practice_record and old_page_id == page_id and old_attempts
        else [
            {
                "attempt": 1,
                "created_at": created_iso,
                "date": created_date,
                "label": f"{created_date} 练习",
                "outline_id": "",
                "focus_object_id": "",
                "object_url": link,
                "x": DEFAULT_OUTLINE_X_PT,
                "y": DEFAULT_OUTLINE_Y_PT,
            }
        ]
    )
    entry = {
        "date": created_date,
        "section": section,
        "page_id": page_id,
        "url": link,
        "title": title,
        "count": int(count),
        "created_at": created_iso,
        "attempts": initial_attempts,
    }
    remaining = [item for item in entries if str(item.get("page_id") or "") != page_id]
    if practice_record and old_page_id and not any(str(item.get("page_id") or "") == old_page_id for item in remaining):
        remaining.insert(0, _practice_entry_from_record(record))
    remaining.insert(0, entry)
    record["practices"] = remaining[:PRACTICE_HISTORY_LIMIT]
    record["last_active_at"] = now_iso
    if practice_record:
        record.update(
            {
                "url": link,
                "page_id": page_id,
                "title": title,
                "notebook": notebook,
                "section": section,
                "updated_at": now_iso,
                "kind": "practice",
                "attempts": initial_attempts,
            }
        )
    elif not record.get("kind"):
        record["kind"] = "note"
    extras["onenote"] = record
    _save_onenote_extras(publication, extras)
    return record


def has_onenote_link(record: Any) -> bool:
    """判断 extras.onenote 是否已有效绑定 OneNote 页面或链接。"""
    return isinstance(record, dict) and bool(
        str(record.get("page_id") or "").strip() or str(record.get("url") or "").strip()
    )


def _parse_activity_dt(raw: Any) -> datetime | None:
    if isinstance(raw, datetime):
        return timezone.make_aware(raw, UTC) if timezone.is_naive(raw) else raw
    text = str(raw or "").strip()
    if not text:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        try:
            local_tz = datetime.now().astimezone().tzinfo or UTC
            return datetime.strptime(text, "%Y-%m-%d").replace(hour=12, tzinfo=local_tz).astimezone(UTC)
        except ValueError:
            return None
    normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if timezone.is_naive(parsed):
        local_tz = datetime.now().astimezone().tzinfo or UTC
        return parsed.replace(tzinfo=local_tz).astimezone(UTC)
    return parsed.astimezone(UTC)


def onenote_activity_dt(record: Any, *, fallback: datetime | None = None) -> datetime | None:
    """提取一条题目关联 OneNote 的最近活动时间（新建、打开、重做、连续练习）。"""
    if not has_onenote_link(record):
        return None
    best: datetime | None = None

    def bump(raw: Any) -> None:
        nonlocal best
        dt = _parse_activity_dt(raw)
        if dt is not None and (best is None or dt > best):
            best = dt

    for key in ("last_active_at", "last_opened_at", "updated_at"):
        bump(record.get(key))
    for item in record.get("attempts") or ():
        if isinstance(item, dict):
            bump(item.get("created_at") or item.get("date"))
    for item in record.get("practices") or ():
        if isinstance(item, dict):
            bump(item.get("last_opened_at") or item.get("created_at") or item.get("date"))
    if best is not None:
        return best
    if fallback is not None:
        return timezone.make_aware(fallback, UTC) if timezone.is_naive(fallback) else fallback
    return None


def onenote_activity_iso(record: Any) -> str:
    dt = onenote_activity_dt(record)
    return dt.isoformat() if dt is not None else ""


def _touch_onenote_activity(publication: PublishedQuestion, *, practice_page_id: str | None = None) -> dict[str, Any]:
    """记录一次打开 OneNote 的最近处理时间，不覆盖旧笔记原本的 updated_at。"""
    extras = dict(publication.extras or {})
    record = extras.get("onenote")
    if not isinstance(record, dict):
        return {}
    now_iso = datetime.now(UTC).isoformat()
    updated = dict(record)
    updated["last_opened_at"] = now_iso
    updated["last_active_at"] = now_iso
    if practice_page_id and isinstance(updated.get("practices"), list):
        practices = [dict(item) if isinstance(item, dict) else item for item in updated["practices"]]
        for entry in practices:
            if isinstance(entry, dict) and str(entry.get("page_id") or "") == practice_page_id:
                entry["last_opened_at"] = now_iso
        updated["practices"] = practices
    extras["onenote"] = updated
    _save_onenote_extras(publication, extras)
    return updated


def _save_onenote_extras(publication: PublishedQuestion, extras: dict) -> None:
    try:
        library.save_extras(publication, extras)
    except Exception:
        logger.exception("OneNote 练习页已建好，但写入题库关联失败 publication=%s", publication.pk)
        publication.extras = extras
        publication.save(update_fields=["extras"])


def _save_onenote_record(publication: PublishedQuestion, onenote_record: dict[str, Any]) -> None:
    content = dict(publication.content or {})
    if not str(content.get("source_filename") or "").strip():
        content["source_filename"] = publication.source_filename or ""
        publication.content = content
        publication.save(update_fields=["content"])

    extras = dict(publication.extras or {})
    extras["onenote"] = onenote_record
    try:
        library.save_extras(publication, extras)
    except Exception:
        logger.exception("OneNote 页面已建好，但写入题库关联失败 publication=%s", publication.pk)
        publication.extras = extras
        publication.save(update_fields=["extras"])


def _new_page_record(data: dict, title: str, notebook: str, section: str, *, kind: str = "note") -> dict:
    created_iso, created_date, _created_hm = _format_attempt_stamp()
    now_iso = datetime.now(UTC).isoformat()
    link = str(data.get("link") or "")
    outline_id = str(data.get("outlineId") or "").strip()
    return {
        "url": link,
        "page_id": data["id"],
        "title": title,
        "notebook": notebook,
        "section": section,
        "kind": kind,
        "updated_at": now_iso,
        "last_active_at": now_iso,
        "attempts": [
            {
                "attempt": 1,
                "created_at": created_iso,
                "date": created_date,
                "label": f"{created_date} {'练习' if kind == 'practice' else '笔记'}",
                "outline_id": outline_id,
                "focus_object_id": str(data.get("focusObjectId") or outline_id).strip(),
                "object_url": str(data.get("objectUrl") or link).strip(),
                "x": DEFAULT_OUTLINE_X_PT,
                "y": DEFAULT_OUTLINE_Y_PT,
            }
        ],
    }


def create_or_sync_page(publication: PublishedQuestion) -> dict[str, Any]:
    """在 OneNote 中为该题目创建答题页并尽快打开。

    已有关联则只打开，绝不 create_xml 覆盖原页（手写会没）。
    首次建页：有缓存才同步塞图；否则题面图与「找分区 / 建页准备」并行渲染，
    赶得上（默认最多等 8 秒）就一次带图建页；赶不上才先开文字页、题面图后台补。
    """
    existing_onenote = (publication.extras or {}).get("onenote") or {}
    if isinstance(existing_onenote, dict):
        existing_page_id = str(existing_onenote.get("page_id") or "").strip()
        existing_url = str(existing_onenote.get("url") or "").strip()
        if existing_page_id or existing_url:
            # 之后再点「去 OneNote」= 打开，不是重建。
            if existing_url:
                shell_open_onenote(existing_url)
            opened = open_page(publication)
            updated_note = opened.get("onenote") if isinstance(opened, dict) else None
            return dict(updated_note) if isinstance(updated_note, dict) else dict(existing_onenote)

    # 只吃缓存 / 本地裁片；没有时在后台线程渲染，与下面的 COM 查分区并行，不再串行相加。
    png = cached_question_image(publication) or _source_image_png(publication)
    render_job = _render_in_background(publication) if png is None else None

    _nb_id, sec_id, nb_name, sec_name = resolve_target_section()
    title = _page_title(publication)
    threading.Thread(target=_ensure_protocol_background, name="onenote-protocol-register", daemon=True).start()

    if render_job is not None:
        holder, done = render_job
        done.wait(timeout=IMAGE_WAIT_BUDGET_SECONDS)
        png = holder.get("png")
    need_backfill = png is None
    page_xml = build_page_xml(publication, title, png)

    bridge_params: dict[str, Any] = {"sectionId": sec_id, "pageXml": page_xml}

    data = call_bridge("create_xml", timeout_seconds=40, **bridge_params)
    page_id = data.get("id")
    if not page_id:
        raise OneNoteError("OneNote 未能返回新建页面的 ID。")

    link = data.get("link")
    if not link:
        link_data = call_bridge("hyperlink", id=page_id)
        link = link_data.get("link", "")
    onenote_record = _new_page_record({**data, "link": link}, title, nb_name, sec_name)

    _save_onenote_record(publication, onenote_record)

    if link:
        shell_open_onenote(link)
    threading.Thread(
        target=_refine_open, args=(page_id, None), name=f"onenote-create-open-{publication.pk}", daemon=True
    ).start()
    if need_backfill:
        threading.Thread(
            target=_backfill_page_image,
            args=(str(publication.pk), str(page_id), str(sec_id), title),
            name=f"onenote-backfill-{publication.pk}",
            daemon=True,
        ).start()

    return onenote_record


def _practice_path(practice_id: str) -> Path:
    return Path(settings.DATA_ROOT) / "onenote-practice" / f"{practice_id}.json"


def _read_practice(practice_id: str) -> dict | None:
    try:
        state = json.loads(_practice_path(practice_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(state, dict) or not isinstance(state.get("ids"), list) or not state.get("notebook_id"):
        return None
    return state


def _save_practice(practice_id: str, state: dict) -> None:
    path = _practice_path(practice_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", dir=path.parent, encoding="utf-8", suffix=".tmp", delete=False
        ) as temp:
            temp_path = Path(temp.name)
            json.dump(state, temp, ensure_ascii=False)
        temp_path.replace(path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


_PRACTICE_ERROR_HINTS = {
    "the source image for this question is unavailable.": "题面图没有渲染出来",
    "createnewpage returned no page id": "OneNote 没有返回新页面",
    "the selected onenote notebook is unavailable or read-only.": "选中的笔记本不可用或只读",
    "the saved practice section is missing or read-only. check its location in onenote.": "上次的练习分区找不到了或已只读",
    "the practice group is unavailable or read-only.": "「连续练习」分区组不可用或只读",
    "the practice section is unavailable or read-only.": "练习分区不可用或只读",
    "onenote did not return a practice section id.": "OneNote 没有返回练习分区",
    "onenote did not return a practice group id.": "OneNote 没有返回分区组",
    "expected onenote page xml.": "题面页面格式不对",
    "more than one onenote section contains this practice. check the sections in onenote.": "有多份 OneNote 分区包含这组练习",
    "onenote did not confirm the requested practice page order.": "OneNote 没有确认题序",
}


def _practice_error_text(reason: str) -> str:
    """把桥接脚本抛出的英文错误换成老师看得懂的一句话；不认识的保留原文（截断）。"""
    text = (reason or "").strip()
    hint = _PRACTICE_ERROR_HINTS.get(text.lower())
    if hint:
        return hint
    if len(text) > 80:
        text = text[:77] + "…"
    return text


def open_practice(question_ids: list[str], *, practice_id: str = "") -> dict:
    """把一组题写进某一天的练习分区；同一组题同一天复用，换一天就是新的一次练习。"""
    with _PRACTICE_LOCK:
        found = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).in_bulk(question_ids)
        publications = {str(pk): publication for pk, publication in found.items()}
        if len(publications) != len(question_ids):
            raise OneNoteError("部分选中的题目已不在题库，请刷新后重新选择。")

        today = datetime.now().astimezone().date()
        requested = str(practice_id or "").strip()
        if requested and _PRACTICE_ID_RE.fullmatch(requested):
            practice_key = requested
            state = _read_practice(practice_key)
            if state is None or sorted(str(qid) for qid in state.get("ids") or []) != sorted(question_ids):
                # 页面上的回跳链接过期或题组已变：按今天新开一次，别把旧日期写进新分区。
                state = None
                practice_key = _practice_key(question_ids, today)
                state = _read_practice(practice_key)
        else:
            practice_key = _practice_key(question_ids, today)
            state = _read_practice(practice_key)
        practice_day = today
        if re.fullmatch(r"\d{8}-[0-9a-f]{12}", practice_key):
            try:
                practice_day = datetime.strptime(practice_key[:8], "%Y%m%d").date()
            except ValueError:
                practice_day = today
        recover_practice_id = practice_key if state and not state.get("section_id") else ""
        had_saved_state = bool(state)
        if state:
            # 第二次打开同一组练习：状态文件里已经记着笔记本，直接用它。
            # 不再起一次 PowerShell 重新列笔记本（每次约 1.4 秒）。
            notebook = {"id": state["notebook_id"], "name": str(state.get("notebook") or "")}
        else:

            def list_practice_notebooks() -> list[dict[str, Any]]:
                try:
                    listed = call_bridge("list").get("notebooks") or []
                except OneNoteError:
                    return []
                return [nb for nb in listed if nb.get("kind") == "notebook"]

            notebooks = list_practice_notebooks()
            if not notebooks and _ensure_desktop_window():
                notebooks = list_practice_notebooks()
            if not notebooks:
                # OneNote 刚启动或刚同步时，第一次 list 偶尔还是空的；等半秒再问一次，
                # 别让老师看到「请先打开笔记本」却明明已经打开了。
                time.sleep(0.6)
                notebooks = list_practice_notebooks()
            if not notebooks:
                # 新机器可能从来没有建过笔记本：先让桥接创建本机笔记本与分区。
                boot_nb_id, _boot_sec_id, boot_nb_name, _boot_sec_name = _bootstrap_target_section()
                if not boot_nb_id:
                    raise OneNoteError(
                        "连续做题需要一本 OneNote 笔记本；当前只能写入未归档分区。"
                        "请先在桌面版 OneNote 中新建一本本机笔记本，再回来重试。"
                    )
                notebook = {"id": boot_nb_id, "name": boot_nb_name or PRACTICE_NOTEBOOK_NAME}
                state = {"notebook_id": notebook["id"], "notebook": notebook["name"], "ids": question_ids}
            else:
                dedicated = [nb for nb in notebooks if nb.get("name") == PRACTICE_NOTEBOOK_NAME]
                if not dedicated:
                    dedicated = [nb for nb in notebooks if PRACTICE_NOTEBOOK_NAME in str(nb.get("name") or "")]
                if len(dedicated) > 1:
                    raise OneNoteError("请只打开要用于连续做题的那一本「题有据」笔记本。")
                notebook = next(iter(dedicated), notebooks[0])
                state = {"notebook_id": notebook["id"], "notebook": notebook["name"], "ids": question_ids}
        section_name = str(state.get("section") or "") or _practice_section_name(len(question_ids), practice_day)
        practice_pages = state.get("pages")
        if not isinstance(practice_pages, dict):
            practice_pages = {}
        items: list[dict[str, Any]] = []
        titles: dict[str, str] = {}
        page_xml_by_id: dict[str, str] = {}

        def page_xml_for(qid: str) -> str:
            publication = publications[qid]
            note = (publication.extras or {}).get("onenote") or {}
            image = render_question_image(publication)
            image_required = (publication.content or {}).get("body_mode") == "source_image"
            if image_required and image is None:
                return ""
            # 单题笔记才给「打开此题原有笔记」；练习页的旧记录只写「上次」，
            # 否则一页上会出现两个指向不同旧页的入口。
            original_note_url = "" if _is_practice_record(note) else str(note.get("url") or "")
            return build_page_xml(
                publication,
                titles[qid],
                image,
                practice_id=practice_key,
                original_note_url=original_note_url,
                practice_number=_practice_count(note) + 1,
                previous_practice=_latest_practice(note),
            )

        for qid in question_ids:
            publication = publications[qid]
            note = (publication.extras or {}).get("onenote") or {}
            title = f"第 {publication.number} 题 · {library.short_id_for(qid)}"
            titles[qid] = title
            saved_page_id = str(practice_pages.get(qid) or "")
            # 已经有练习页的题不再重新渲染题面、重新拼整份页面 XML；
            # 连续十几页时这一步比桥接本身还慢。
            page_xml = "" if saved_page_id else page_xml_for(qid)
            page_xml_by_id[qid] = page_xml
            items.append(
                {
                    "id": qid,
                    "practicePageId": saved_page_id,
                    "existingPageId": str(note.get("page_id") or ""),
                    "pageXml": page_xml,
                    "needLink": not (note.get("page_id") or note.get("url")),
                }
            )

        try:
            data = call_bridge(
                "practice_pages",
                timeout_seconds=120,
                notebookId=notebook["id"],
                group="连续练习",
                name=section_name,
                sectionId=str(state.get("section_id") or ""),
                recoverPracticeId=recover_practice_id,
                navigateFirst=True,
                items=items,
            )
        except OneNoteError as err:
            if had_saved_state and "notebook is unavailable or read-only" in str(err).lower():
                if not state.get("section_id") and not practice_pages:
                    _practice_path(practice_key).unlink(missing_ok=True)
                raise OneNoteError(
                    f"请先在 OneNote 打开此组练习所在的「{state.get('notebook') or '原'}」笔记本，并确认它能写入。"
                ) from err
            raise

        # 状态里的页或分区可能被老师在 OneNote 里删掉：第一轮对这些题没带 pageXml，
        # 桥接会报「题面图不可用」。只给这几道题补渲染一次再重试；
        # 正常打开走不到这里。
        resolved_section_id = str(data.get("sectionId") or state.get("section_id") or "")
        retry_ids = [
            str(row["questionId"])
            for row in (data.get("errors") or [])
            if row.get("questionId") in publications and not page_xml_by_id.get(str(row["questionId"]))
        ]
        if retry_ids:
            for qid in retry_ids:
                page_xml_by_id[qid] = page_xml_for(qid)
                for item in items:
                    if item["id"] == qid:
                        item["pageXml"] = page_xml_by_id[qid]
                        break
            data = call_bridge(
                "practice_pages",
                timeout_seconds=120,
                notebookId=notebook["id"],
                group="连续练习",
                name=section_name,
                sectionId=resolved_section_id,
                recoverPracticeId="" if resolved_section_id else recover_practice_id,
                navigateFirst=True,
                items=items,
            )
        records = {}
        pages = data.get("pages") or []
        section_title = str(data.get("section") or state.get("section") or section_name)
        complete = not data.get("errors") and bool(data.get("firstPageId")) and len(pages) == len(question_ids)
        section_switched = bool(
            data.get("sectionId") and state.get("section_id") and data.get("sectionId") != state.get("section_id")
        )
        merged_pages = (
            {row["questionId"]: row["page"]["id"] for row in pages}
            if section_switched
            else {**practice_pages, **{row["questionId"]: row["page"]["id"] for row in pages}}
        )
        _save_practice(
            practice_key,
            {
                **state,
                "ids": question_ids if complete else state["ids"],
                "section_id": data.get("sectionId") or state.get("section_id", ""),
                "section": section_title,
                "date": practice_day.isoformat(),
                "pages": merged_pages,
            },
        )
        for row in pages:
            qid, page = row["questionId"], row["page"]
            publication = publications[qid]
            publication.refresh_from_db(fields=["extras"])
            records[qid] = _record_practice(
                publication, page, titles[qid], notebook["name"], section_title, len(question_ids)
            )
        if not complete:
            failures = [
                (str(publications[row["questionId"]].number), str(row.get("error") or "").strip())
                for row in data.get("errors") or []
                if row.get("questionId") in publications
            ]
            if failures:
                # 桥接脚本只把失败原因塞在 errors 里；以前这里只报题号，老师看到
                # 「两个题目写入失败」却不知道是题面图没渲染还是分区只读。原因既
                # 写进日志，也挑前两条附在提示里。
                logger.warning("OneNote 连续练习未完整打开（%s）：%s", practice_key, failures)
                reasons = "；".join(
                    f"第 {number} 题：{_practice_error_text(reason)}" if reason else f"第 {number} 题"
                    for number, reason in failures[:2]
                )
                details = f"未完成的题：{reasons}。"
            else:
                details = "OneNote 没有返回完整页面。"
            return {
                "ok": False,
                "records": records,
                "section": section_title,
                "date": practice_day.isoformat(),
                "error": f"已写入 {len(pages)} 道题，连续练习未完整打开。{details}请检查题面和 OneNote 后重试。",
            }
        first = pages[0]["page"]
        _ensure_protocol_background()
        # 桥接已经在同一个 PowerShell 进程里切到第一页了，正常情况直接用它的结果；
        # 只有它没切成功时才回退到单独的 navigate 桥接。
        navigation = data.get("navigation") or {}
        opened = bool(navigation.get("navigated")) and bool(navigation.get("focused") or navigation.get("has_window"))
        if not opened:
            opened = _refine_open(data["firstPageId"], first.get("link"))
        return {
            "ok": opened,
            "records": records,
            "count": len(pages),
            "section": section_title,
            "date": practice_day.isoformat(),
            "error": "" if opened else "练习已准备好，但 OneNote 未切到第一题。可再次点击打开。",
        }


def start_attempt(publication: PublishedQuestion) -> dict[str, Any]:
    """发起新的一刷并保存关联；已有页的精确定位由视图在保存完成后执行。"""
    existing = (publication.extras or {}).get("onenote") or {}
    if not isinstance(existing, dict) or not str(existing.get("page_id") or "").strip():
        if isinstance(existing, dict) and existing.get("url"):
            raise OneNoteError("当前笔记关联缺少页面标识，无法新增重做区。可先打开原笔记保留内容，再重新关联页面。")
        return create_or_sync_page(publication)

    page_id = str(existing["page_id"]).strip()
    try:
        page_data = call_bridge("page", id=page_id, timeout_seconds=20)
    except OneNoteError as exc:
        msg = str(exc).lower()
        if any(code in msg for code in ("0x80042005", "0x8004200b", "0x80042014", "does not exist", "找不到")):
            raise OneNoteError("未在 OneNote 中找到该题原页面；如需新建，请先取消当前关联后重试。") from exc
        raise
    page_xml = str((page_data or {}).get("xml") or "")
    if not page_xml:
        raise OneNoteError("未在 OneNote 中找到该题原页面；如需新建，请先取消当前关联后重试。")
    try:
        root = ET.fromstring(page_xml)
    except ET.ParseError as exc:
        raise OneNoteError("OneNote 返回的页面内容无效，未写入重做区。请稍后重试。") from exc
    if root.tag not in {
        f"{{http://schemas.microsoft.com/office/onenote/{year}/onenote}}Page" for year in (2007, 2010, 2013)
    }:
        raise OneNoteError("无法识别 OneNote 页面格式，未写入重做区。")

    max_x = compute_page_right_edge(page_xml)
    insert_x = round(max_x + SAFE_HORIZONTAL_GAP_PT, 1) if max_x > 0 else DEFAULT_OUTLINE_X_PT
    insert_y = DEFAULT_OUTLINE_Y_PT

    raw_attempts = existing.get("attempts")
    prev_attempts: list[Any] = raw_attempts if isinstance(raw_attempts, list) else []
    max_num = max((int(a.get("attempt") or 0) for a in prev_attempts if isinstance(a, dict)), default=1)
    next_num = max(2, max_num + 1) if prev_attempts or existing.get("page_id") else 1

    created_iso, created_date, created_hm = _format_attempt_stamp()
    attempt_label = f"{created_date} 重做"

    png = cached_question_image(publication) or _source_image_png(publication) or render_question_image(publication)
    outline_xml = build_attempt_outline_xml(publication, png, x=insert_x, y=insert_y, header_label=attempt_label)

    append_res = call_bridge(
        "append_outline", timeout_seconds=40, pageId=page_id, outlineXml=outline_xml, marker=attempt_label
    )

    outline_id = str((append_res or {}).get("outlineId") or "").strip()
    focus_object_id = str((append_res or {}).get("focusObjectId") or outline_id).strip()
    if not outline_id or not focus_object_id:
        raise OneNoteError("OneNote 已接收写入，但未确认新增区域。请先打开原笔记检查，勿重复点击「＋」。")
    object_url = str((append_res or {}).get("objectUrl") or "").strip()

    attempt_entry = {
        "attempt": next_num,
        "created_at": created_iso,
        "date": created_date,
        "label": attempt_label,
        "outline_id": outline_id,
        "focus_object_id": focus_object_id,
        "object_url": object_url,
        "x": insert_x,
        "y": insert_y,
    }

    updated_attempts = [a for a in prev_attempts if isinstance(a, dict)] + [attempt_entry]
    now_iso = datetime.now(UTC).isoformat()
    updated_record = dict(existing)
    updated_record["updated_at"] = now_iso
    updated_record["last_active_at"] = now_iso
    updated_record["attempts"] = updated_attempts
    # 当前页如果是连续练习的最新一页，练习历史里的同一条也要跟着更新，
    # 否则时间轴会以为它只有第一次练习。
    entries = [dict(item) for item in _practice_entries(updated_record)]
    if entries and str(entries[0].get("page_id") or "") == str(page_id):
        entries[0]["attempts"] = updated_attempts
        updated_record["practices"] = entries
    _save_onenote_record(publication, updated_record)
    return updated_record


def _refine_open(page_id: str | None, url: str | None, *, object_id: str | None = None) -> bool:
    """COM 切页并置前；若 COM 失败或未置前，再通过系统协议补开一次，返回是否至少有一种方式生效。"""
    navigated = False
    focused = False
    has_window = False
    if page_id:
        try:
            nav_kwargs: dict[str, Any] = {"id": str(page_id), "timeout_seconds": 12}
            if object_id:
                nav_kwargs["objectId"] = str(object_id)
            data = call_bridge("navigate", **nav_kwargs)
            navigated = bool(data.get("navigated", True)) if isinstance(data, dict) else True
            if object_id and isinstance(data, dict):
                navigated = navigated and bool(data.get("object_navigated", navigated))
            if isinstance(data, dict):
                focused = bool(data.get("focused"))
                has_window = bool(data.get("has_window", focused))
            else:
                has_window = focused
        except Exception as exc:
            logger.warning("Failed to navigate by page_id=%s object_id=%s: %s", page_id, object_id, exc)
    opened_by_shell = False
    if url and (not navigated or not focused):
        opened_by_shell = bool(shell_open_onenote(str(url)))
    return (navigated and (focused or has_window)) or opened_by_shell


def open_page(
    publication: PublishedQuestion,
    *,
    wait: bool = False,
    object_id: str | None = None,
    practice_page_id: str | None = None,
) -> dict[str, Any]:
    """打开已关联解答页（支持传入 object_id 精确跳转到某一次刷题区域）。

    默认兼容立刻返回的异步路径；前端传入 wait=True 时同步完成 COM/协议唤起，
    让打开过程中的等待条持续显示到实际唤起结束。
    """
    extras = publication.extras or {}
    record = extras.get("onenote")
    if not record or not isinstance(record, dict):
        raise OneNoteError("该题目尚未关联 OneNote 笔记。")

    page_id = record.get("page_id")
    url = record.get("url")
    target_object_id = str(object_id or "").strip() or None
    requested_page = str(practice_page_id or "").strip()
    if requested_page:
        # 只认这条题目练习历史里的页面，避免前端传任意 ID 去打开别的笔记。
        entry = next(
            (item for item in _practice_entries(record) if str(item.get("page_id") or "") == requested_page), None
        )
        if entry is None:
            raise OneNoteError("这条练习记录已不在本题下，可能页面被删除或关联已更新。")
        page_id = entry.get("page_id")
        url = entry.get("url")
        target_object_id = None
    outline_id = None
    if target_object_id:
        # An ordinary page URL cannot recover a failed jump to a specific attempt.
        url = None
        for attempt in record.get("attempts") or []:
            if isinstance(attempt, dict) and (
                attempt.get("focus_object_id") == target_object_id or attempt.get("outline_id") == target_object_id
            ):
                if attempt.get("object_url"):
                    url = attempt.get("object_url")
                outline_id = str(attempt.get("outline_id") or "").strip() or None
                break
    if not page_id and not url:
        raise OneNoteError("无法定位到该页面，链接或页面标识已丢失。")

    if wait:
        ok = _refine_open(page_id, url, object_id=target_object_id) if target_object_id else _refine_open(page_id, url)
        if not ok and outline_id and outline_id != target_object_id:
            ok = _refine_open(page_id, url, object_id=outline_id)
        if not ok:
            if requested_page:
                raise OneNoteError("这一天的练习页没能打开，可能被删除或移动了；在「打开」右侧换一天试试。")
            if _is_practice_record(record) and _practice_entries(record):
                raise OneNoteError("最近一次练习页没能打开，可能被删除或移动了；在「打开」右侧换一天试试。")
            raise OneNoteError("未能唤起 OneNote，请确认桌面版 OneNote 已启动并打开对应笔记本。")
        updated_record = _touch_onenote_activity(publication, practice_page_id=requested_page or None) or record
        return {"ok": True, "opened": True, "focused": True, "onenote": updated_record, "deferred": False}

    updated_record = _touch_onenote_activity(publication, practice_page_id=requested_page or None) or record
    refine_kwargs = {"object_id": target_object_id} if target_object_id else {}
    threading.Thread(
        target=_refine_open,
        args=(page_id, url),
        kwargs=refine_kwargs,
        name=f"onenote-open-{publication.pk}",
        daemon=True,
    ).start()
    return {"ok": True, "opened": True, "focused": False, "onenote": updated_record, "deferred": True}


def _crop_and_compress_onenote_page(img, *, max_long_side: int = 1280, pad_px: int = 24) -> bytes:
    """裁掉 OneNote 无限画布四周多余空白，保留舒适边距并压成紧凑 PNG。"""
    from PIL import Image, ImageOps

    rgb = ImageOps.exif_transpose(img).convert("RGB")
    gray = rgb.convert("L")
    # Treat near-white (>= 248) pixels as background so infinite-canvas margins crop cleanly.
    mask = gray.point(lambda p: 255 if p < 248 else 0, mode="1")
    bbox = mask.getbbox()
    if bbox:
        left = max(0, bbox[0] - pad_px)
        top = max(0, bbox[1] - pad_px)
        right = min(rgb.width, bbox[2] + pad_px)
        bottom = min(rgb.height, bbox[3] + pad_px)
        rgb = rgb.crop((left, top, right, bottom))

    long_side = max(rgb.width, rgb.height)
    if long_side > max_long_side > 0:
        scale = max_long_side / float(long_side)
        rgb = rgb.resize(
            (max(1, int(round(rgb.width * scale))), max(1, int(round(rgb.height * scale)))), Image.Resampling.LANCZOS
        )

    quantized = rgb.quantize(colors=64, method=Image.Quantize.FASTOCTREE)
    buf = io.BytesIO()
    quantized.save(buf, format="PNG", optimize=True, compress_level=9)
    return buf.getvalue()


def export_page_step_images(
    page_id: str,
    dest_dir: Path,
    *,
    max_pages: int = 3,
    max_long_side: int = 1280,
    silent: bool = True,
    require_complete: bool = False,
) -> list[Path]:
    """将关联的 OneNote 页面导出为裁边压缩后的步骤 PNG 列表（默认静默导出，不抢占前台窗口）。"""
    clean_page_id = str(page_id or "").strip()
    if not clean_page_id:
        raise OneNoteError("题目未关联有效的 OneNote 页面。")

    import pymupdf
    from PIL import Image

    dest_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="tyj-onenote-pdf-") as tmp_dir:
        pdf_path = Path(tmp_dir) / "onenote-page.pdf"
        if not silent:
            _ensure_desktop_window()
        result = call_bridge(
            "publish",
            timeout_seconds=45,
            id=clean_page_id,
            dest=str(pdf_path),
            format=3,
            ensureWindow=not silent,
            silent=bool(silent),
        )
        if (
            not isinstance(result, dict)
            or not result.get("exists")
            or not pdf_path.is_file()
            or pdf_path.stat().st_size <= 0
        ):
            raise OneNoteError("未能从 OneNote 导出该笔记页 PDF。")

        out_paths: list[Path] = []
        with pymupdf.open(str(pdf_path)) as doc:
            if require_complete and len(doc) > max(1, int(max_pages)):
                raise OneNoteError(f"这份笔记超过 {max_pages} 页，无法完整附带；请先在 OneNote 中拆分笔记后再分享。")
            total = min(len(doc), max(1, int(max_pages)))
            matrix = pymupdf.Matrix(150 / 72.0, 150 / 72.0)
            for idx in range(total):
                pix = doc[idx].get_pixmap(matrix=matrix, alpha=False)
                pil_img = Image.frombytes("RGB", (int(pix.width), int(pix.height)), pix.samples)
                png_bytes = _crop_and_compress_onenote_page(pil_img, max_long_side=max_long_side)
                target = dest_dir / f"onenote-step-{idx + 1}.png"
                target.write_bytes(png_bytes)
                out_paths.append(target)
        return out_paths


def build_onenote_timeline(question_id: str | None = None) -> dict[str, Any]:
    """聚合全库（或指定一题）的刷题记录，按日期倒序生成每日时间轴。

    同一次连续练习的页面也计入：每一页就是一次「练习」，跨分区的旧手写
    仍然能在时间轴里找到并直接跳过去。
    """
    rows = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
    if question_id:
        rows = rows.filter(pk=question_id)
    rows = rows.only("id", "source_filename", "number", "question_type", "content", "extras", "published_at")
    events: list[dict[str, Any]] = []
    questions_seen: set[str] = set()

    def add_event(
        pub,
        *,
        stem_preview,
        source_name,
        section,
        attempt,
        label,
        created_at,
        date_str,
        object_id,
        object_url,
        page_id,
        practice,
    ) -> None:
        events.append(
            {
                "publication_id": str(pub.pk),
                "number": pub.number,
                "question_type": pub.question_type,
                "source_filename": source_name,
                "section": section,
                "stem_preview": stem_preview,
                "attempt": attempt,
                "label": label,
                "created_at": created_at,
                "date": date_str,
                "object_id": object_id,
                "object_url": object_url,
                "page_id": page_id,
                "practice": practice,
            }
        )

    for pub in rows:
        extras = pub.extras if isinstance(pub.extras, dict) else {}
        onenote = extras.get("onenote")
        if not isinstance(onenote, dict) or (not onenote.get("page_id") and not onenote.get("url")):
            continue
        pid = str(pub.pk)
        content = pub.content if isinstance(pub.content, dict) else {}
        stem = str(content.get("stem") or "").strip()
        stem_preview = re.sub(r"\s+", " ", stem)[:120]
        source_name = _display_source_name(pub.source_filename or content.get("source_filename") or "")
        base_section = str(content.get("section") or "").strip()
        practice_record = _is_practice_record(onenote)
        practices = _practice_entries(onenote)
        if (
            practice_record
            and str(onenote.get("page_id") or "")
            and not any(str(item.get("page_id") or "") == str(onenote.get("page_id")) for item in practices)
        ):
            practices.insert(0, _practice_entry_from_record(onenote))

        if practices:
            questions_seen.add(pid)
            total = len(practices)
            for index, entry in enumerate(practices):
                practice_no = total - index
                entry_attempts = entry.get("attempts") if isinstance(entry.get("attempts"), list) else []
                if not entry_attempts:
                    entry_attempts = [{}]
                for item in entry_attempts:
                    if not isinstance(item, dict):
                        continue
                    created_at = str(item.get("created_at") or entry.get("created_at") or entry.get("date") or "")
                    date_str = str(item.get("date") or entry.get("date") or created_at[:10] or "").strip()
                    if not date_str:
                        date_str = "未记录日期"
                    add_event(
                        pub,
                        stem_preview=stem_preview,
                        source_name=source_name,
                        section=str(entry.get("section") or base_section),
                        attempt=practice_no,
                        label=f"第 {practice_no} 次",
                        created_at=created_at,
                        date_str=date_str,
                        object_id=str(item.get("focus_object_id") or item.get("outline_id") or ""),
                        object_url=str(item.get("object_url") or entry.get("url") or ""),
                        page_id=str(entry.get("page_id") or ""),
                        practice=True,
                    )

        raw_attempts = onenote.get("attempts")
        attempts: list[Any] = raw_attempts if isinstance(raw_attempts, list) else []
        if practice_record:
            # 练习页的 attempts 已经在上面的 practices 里算过，不能再算一遍。
            continue
        questions_seen.add(pid)
        if attempts:
            for item in attempts:
                if not isinstance(item, dict):
                    continue
                created_at = str(item.get("created_at") or onenote.get("updated_at") or "")
                date_str = str(item.get("date") or created_at[:10] or "").strip()
                if not date_str:
                    date_str = (onenote.get("title") or "")[:10] or "未记录日期"
                add_event(
                    pub,
                    stem_preview=stem_preview,
                    source_name=source_name,
                    section=base_section,
                    attempt=int(item.get("attempt") or 1),
                    label=str(item.get("label") or f"第 {item.get('attempt') or 1} 刷"),
                    created_at=created_at,
                    date_str=date_str,
                    object_id=str(item.get("focus_object_id") or item.get("outline_id") or ""),
                    object_url=str(item.get("object_url") or onenote.get("url") or ""),
                    page_id=str(onenote.get("page_id") or ""),
                    practice=False,
                )
        else:
            raw_date = str(onenote.get("updated_at") or onenote.get("title") or "")
            date_str = raw_date[:10] if len(raw_date) >= 10 and raw_date[4] == "-" else "早期记录"
            add_event(
                pub,
                stem_preview=stem_preview,
                source_name=source_name,
                section=base_section,
                attempt=1,
                label=str(onenote.get("title") or "第 1 刷"),
                created_at=raw_date,
                date_str=date_str,
                object_id="",
                object_url=str(onenote.get("url") or ""),
                page_id=str(onenote.get("page_id") or ""),
                practice=False,
            )

    events.sort(key=lambda item: (item["date"], item["created_at"], item["attempt"]), reverse=True)
    grouped: dict[str, list[dict[str, Any]]] = {}
    for ev in events:
        grouped.setdefault(ev["date"], []).append(ev)

    days = [
        {"date": day, "count": len(items), "items": items}
        for day, items in sorted(grouped.items(), key=lambda pair: pair[0], reverse=True)
    ]
    return {
        "ok": True,
        "question_id": question_id or "",
        "days": days,
        "total_attempts": len(events),
        "total_questions": len(questions_seen),
    }


def _parse_optional_uuid(raw: str | None) -> str | None:
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        return str(uuid.UUID(text))
    except (ValueError, TypeError):
        return None


def list_linked_notes(
    *, limit: int = 50, paper_id: str | None = None, query: str = "", days: int | None = None
) -> dict[str, Any]:
    """只读列出已关联 OneNote 笔记的正式入库题目，供 AI Agent 浏览与按需阅读。"""
    clamped_limit = max(1, min(100, int(limit)))
    cutoff: datetime | None = None
    if days is not None:
        if not 1 <= int(days) <= 3650:
            raise OneNoteError("days 参数应在 1 到 3650 之间。")
        cutoff = timezone.now() - timedelta(days=int(days))
    qs = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).only(
        "id", "paper_id", "source_filename", "number", "question_type", "content", "extras", "published_at"
    )
    clean_paper_id = _parse_optional_uuid(paper_id)
    if paper_id and not clean_paper_id:
        raise OneNoteError("指定的试卷/教材编号格式不正确。")
    if clean_paper_id:
        qs = qs.filter(paper_id=clean_paper_id)

    keyword = str(query or "").strip().lower()
    matched: list[tuple[str, dict[str, Any]]] = []
    for pub in qs:
        extras = pub.extras if isinstance(pub.extras, dict) else {}
        onenote = extras.get("onenote")
        if not isinstance(onenote, dict) or not has_onenote_link(onenote):
            continue
        activity_dt = onenote_activity_dt(onenote)
        if cutoff is not None and (activity_dt is None or activity_dt < cutoff):
            continue
        pid = str(pub.pk)
        short_id = f"Q-{pid.replace('-', '')[:8].lower()}"
        content = pub.content if isinstance(pub.content, dict) else {}
        stem = str(content.get("stem") or "").strip()
        stem_preview = re.sub(r"\s+", " ", stem)[:120]
        source_name = _display_source_name(pub.source_filename or content.get("source_filename") or "")
        section = str(content.get("section") or "").strip()
        page_title = str(onenote.get("title") or "").strip()
        notebook_name = str(onenote.get("notebook_name") or onenote.get("notebook") or "").strip()
        section_name = str(onenote.get("section_name") or onenote.get("section") or "").strip()

        if keyword:
            haystack = "\n".join(
                (short_id, source_name, stem, section, page_title, notebook_name, section_name)
            ).lower()
            if keyword not in haystack:
                continue

        updated_at = str(onenote.get("updated_at") or "")
        activity_iso = activity_dt.isoformat() if activity_dt is not None else ""
        published_iso = pub.published_at.isoformat() if pub.published_at else ""
        sort_key = activity_iso or updated_at or published_iso
        raw_attempts = onenote.get("attempts")
        attempts: list[Any] = raw_attempts if isinstance(raw_attempts, list) else []
        matched.append(
            (
                sort_key,
                {
                    "publication_id": pid,
                    "short_id": short_id,
                    "paper_id": str(pub.paper_id) if pub.paper_id else "",
                    "source_filename": source_name,
                    "number": pub.number,
                    "question_type": pub.question_type,
                    "section": section,
                    "stem_preview": stem_preview,
                    "attempt_count": len(attempts),
                    "onenote": {
                        "page_id": str(onenote.get("page_id") or ""),
                        "title": page_title,
                        "url": str(onenote.get("url") or ""),
                        "notebook_name": notebook_name,
                        "section_name": section_name,
                        "updated_at": updated_at,
                        "last_active_at": activity_iso,
                    },
                },
            )
        )

    matched.sort(key=lambda pair: pair[0], reverse=True)
    items = [entry for _, entry in matched[:clamped_limit]]
    return {"ok": True, "total": len(matched), "items": items}


def _resolve_readable_page_id(record: dict[str, Any], requested_page_id: str | None) -> tuple[str, bool]:
    """校验并返回允许读取的 OneNote 页面 ID，以及是否为默认主关联页。"""
    primary = str(record.get("page_id") or "").strip()
    requested = str(requested_page_id or "").strip()
    if not requested:
        if not primary:
            for item in _practice_entries(record):
                cand = str(item.get("page_id") or "").strip()
                if cand:
                    return cand, False
            raise OneNoteError("该题目尚未关联 OneNote 笔记。")
        return primary, True
    if requested == primary:
        return requested, True
    for item in _practice_entries(record):
        if str(item.get("page_id") or "").strip() == requested:
            return requested, False
    raise OneNoteError("指定的 OneNote 页面不属于这道题。")


def read_page_note(
    publication: PublishedQuestion, *, include_images: bool = True, max_pages: int = 3, page_id: str | None = None
) -> dict[str, Any]:
    """严格只读提取题目关联的 OneNote 页面文字块与可选手写墨迹截图，绝不改动原笔记。"""
    extras = publication.extras if isinstance(publication.extras, dict) else {}
    record = extras.get("onenote")
    if not isinstance(record, dict) or (not str(record.get("page_id") or "").strip() and not _practice_entries(record)):
        raise OneNoteError("该题目尚未关联 OneNote 笔记。")

    resolved_page_id, is_primary = _resolve_readable_page_id(record, page_id)
    page_data = call_bridge("page", id=resolved_page_id, timeout_seconds=20)
    if not isinstance(page_data, dict):
        raise OneNoteError("未能读取到有效的 OneNote 页面内容。")

    blocks = [str(b) for b in (page_data.get("blocks") or []) if str(b).strip()]
    title = str(page_data.get("title") or record.get("title") or "").strip()
    text = str(page_data.get("text") or "").strip()

    image_paths: list[str] = []
    image_warning = ""
    if include_images:
        clamped_pages = max(1, min(5, int(max_pages)))
        base_cache_dir = Path(settings.DATA_ROOT) / "cache" / "onenote_read" / str(publication.pk)
        if is_primary:
            cache_dir = base_cache_dir
        else:
            page_digest = hashlib.sha1(resolved_page_id.encode("utf-8")).hexdigest()[:12]
            cache_dir = base_cache_dir / f"page-{page_digest}"
        try:
            exported = export_page_step_images(resolved_page_id, cache_dir, max_pages=clamped_pages)
            image_paths = [str(p) for p in exported if p.is_file()]
        except Exception as exc:
            logger.warning("Failed to export OneNote read images for %s: %s", publication.pk, exc)
            image_warning = str(exc)

    pid = str(publication.pk)
    content = publication.content if isinstance(publication.content, dict) else {}
    stem = str(content.get("stem") or "").strip()
    return {
        "ok": True,
        "publication_id": pid,
        "page_id": resolved_page_id,
        "short_id": f"Q-{pid.replace('-', '')[:8].lower()}",
        "source_filename": _display_source_name(publication.source_filename or ""),
        "number": publication.number,
        "stem": stem,
        "options": content.get("options") or {},
        "question_image_paths": library.question_image_paths(publication),
        "stem_preview": re.sub(r"\s+", " ", stem)[:160],
        "onenote": record,
        "title": title,
        "text": text,
        "blocks": blocks,
        "image_paths": image_paths,
        "image_warning": image_warning,
    }


# ---------------- API Views ----------------


def shared_notes_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """随题包保存的只读笔记，不依赖作者账户、原页面链接或本机 OneNote。"""
    from . import library_solutions
    from .models import LibrarySolution

    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    ids = (publication.extras or {}).get("shared_onenote_solution_ids") or []
    notes = []
    for raw_id in ids:
        try:
            row = LibrarySolution.objects.filter(pk=uuid.UUID(str(raw_id)), publication=publication).first()
            if row is None:
                return JsonResponse({"error": "作者笔记版本缺失，请重新下载包含笔记的题包。"}, status=409)
            notes.append(library_solutions.solution_json(row))
        except (ValueError, library_solutions.SolutionError) as exc:
            return JsonResponse({"error": f"作者笔记附件不完整，请重新下载题包：{exc}"}, status=409)
    return JsonResponse({"notes": notes})


@csrf_exempt
def onenote_create_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """POST /api/library/<publication_id>/onenote/create: 为题目在 OneNote 创建答题页并关联。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])

    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    try:
        record = create_or_sync_page(publication)
        return JsonResponse({"ok": True, "onenote": record})
    except OneNoteError as err:
        return JsonResponse({"ok": False, "error": str(err)}, status=400)
    except Exception as exc:
        logger.exception("Unexpected error creating OneNote page for %s", publication_id)
        return JsonResponse({"ok": False, "error": f"创建 OneNote 页面异常: {exc}"}, status=500)


@csrf_exempt
def onenote_prewarm_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """POST /api/library/<publication_id>/onenote/prewarm: 后台提前渲染题面图，让之后建页一次带图。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])

    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    extras = publication.extras or {}
    existing = extras.get("onenote") if isinstance(extras, dict) else None
    if isinstance(existing, dict) and (existing.get("page_id") or existing.get("url")):
        return JsonResponse({"ok": True, "warming": False, "reason": "linked"})
    if cached_question_image(publication) is not None:
        return JsonResponse({"ok": True, "warming": False, "reason": "cached"})
    threading.Thread(
        target=_prewarm_in_background,
        args=(str(publication.pk),),
        name=f"onenote-prewarm-{publication.pk}",
        daemon=True,
    ).start()
    return JsonResponse({"ok": True, "warming": True})


@csrf_exempt
def onenote_practice_detail_view(request: HttpRequest, practice_id: str) -> JsonResponse:
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    if not _PRACTICE_ID_RE.fullmatch(practice_id):
        return JsonResponse({"ok": False, "error": "练习编号无效。"}, status=400)
    state = _read_practice(practice_id)
    if not state:
        return JsonResponse({"ok": False, "error": "本机找不到这组 OneNote 练习。"}, status=404)
    items = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).in_bulk(state["ids"])
    if len(items) != len(state["ids"]):
        return JsonResponse({"ok": False, "error": "这组练习中有题目已不在题库，无法更新题序。"}, status=409)
    data = {str(pk): item for pk, item in items.items()}
    return JsonResponse(
        {
            "ok": True,
            "practice_id": practice_id,
            "date": str(state.get("date") or ""),
            "section": str(state.get("section") or ""),
            "items": [
                {
                    "id": qid,
                    "label": f"第 {data[qid].number} 题 · {library.short_id_for(qid)}",
                    "preview": " ".join(str((data[qid].content or {}).get("stem") or "").split())[:100],
                }
                for qid in state["ids"]
            ],
        }
    )


@csrf_exempt
def onenote_practice_view(request: HttpRequest) -> JsonResponse:
    from .views import _body, _guard

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request) or {}
    raw_ids = payload.get("ids")
    if "folder_id" in payload:
        folder_id = payload["folder_id"]
        if not isinstance(folder_id, str) or not folder_id or len(folder_id) > 120:
            return JsonResponse({"ok": False, "error": "无效的文件夹编号。"}, status=400)
        try:
            folder_ids = library_folders.folder_question_ids(folder_id)
        except library_folders.FolderError as err:
            return JsonResponse({"ok": False, "error": str(err)}, status=err.status)
        if not 2 <= len(folder_ids) <= 50:
            return JsonResponse(
                {"ok": False, "error": "文件夹内需有 2 到 50 道已入库的题；也可以手动勾选。"}, status=400
            )
        preferred = payload.get("preferred_ids")
        allowed = set(folder_ids)
        ordered = (
            dict.fromkeys(qid for qid in preferred if isinstance(qid, str) and qid in allowed)
            if isinstance(preferred, list)
            else {}
        )
        raw_ids = list(dict.fromkeys([*ordered, *folder_ids]))
    if not isinstance(raw_ids, list) or not 2 <= len(raw_ids) <= 50:
        return JsonResponse({"ok": False, "error": "请勾选 2 到 50 道题开始连续练习。"}, status=400)
    try:
        ids = [str(uuid.UUID(str(value))) for value in raw_ids]
    except ValueError:
        return JsonResponse({"ok": False, "error": "选中的题目编号无效。"}, status=400)
    if len(set(ids)) != len(ids):
        return JsonResponse({"ok": False, "error": "选中的题目有重复，请重新选择。"}, status=400)
    requested_practice = str(payload.get("practice_id") or "").strip()
    try:
        result = open_practice(ids, practice_id=requested_practice)
        return JsonResponse(result, status=200 if result["ok"] else 409)
    except OneNoteError as err:
        # 桥接前的失败（没开笔记本、选中的题已不在库）也要留下痕迹，否则只有
        # 页面弹一句提示，事后翻日志什么也看不到。
        logger.warning("OneNote 连续练习失败（%s）：%s", ",".join(ids), err)
        return JsonResponse({"ok": False, "error": str(err)}, status=400)
    except OSError:
        logger.exception("Could not save local OneNote practice state")
        return JsonResponse(
            {"ok": False, "error": "无法保存 OneNote 练习记录。请检查题有据的数据目录后重试。"}, status=503
        )


@csrf_exempt
def onenote_attempt_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """POST /api/library/<publication_id>/onenote/attempt: 在同页右侧安全区发起新的一刷。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])

    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    try:
        previous = (publication.extras or {}).get("onenote") or {}
        had_page = isinstance(previous, dict) and bool(previous.get("page_id"))
        record = start_attempt(publication)
        attempts = record.get("attempts") or []
        latest = attempts[-1] if attempts else {}
        warning = ""
        if had_page:
            try:
                open_page(publication, wait=True, object_id=latest.get("focus_object_id"))
            except Exception:
                logger.warning("OneNote 重做区已保存但定位失败 publication=%s", publication_id, exc_info=True)
                warning = "重做区已新增，但未能定位。请打开原笔记并向右查看；无需再次点击「＋」。"
        return JsonResponse({"ok": True, "onenote": record, "warning": warning})
    except OneNoteError as err:
        return JsonResponse({"ok": False, "error": str(err)}, status=400)
    except Exception as exc:
        logger.exception("Unexpected error starting OneNote attempt for %s", publication_id)
        return JsonResponse({"ok": False, "error": f"创建 OneNote 刷题区域异常: {exc}"}, status=500)


@csrf_exempt
def onenote_open_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """POST /api/library/<publication_id>/onenote/open: 在 OneNote 中调起并定位到本题解答页或指定刷次对象。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])

    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    try:
        wait = request.GET.get("wait") in {"1", "true", "yes"}
        object_id = str(request.GET.get("object_id") or "").strip() or None
        practice_page_id = str(request.GET.get("practice_page_id") or "").strip() or None
        if request.body and (not object_id or not practice_page_id):
            try:
                body = json.loads(request.body)
                if isinstance(body, dict):
                    object_id = object_id or str(body.get("object_id") or "").strip() or None
                    practice_page_id = practice_page_id or str(body.get("practice_page_id") or "").strip() or None
            except (ValueError, TypeError):
                pass
        if practice_page_id:
            result = open_page(publication, wait=wait, practice_page_id=practice_page_id)
        elif object_id:
            result = open_page(publication, wait=wait, object_id=object_id)
        else:
            result = open_page(publication, wait=wait)
        return JsonResponse(result)
    except OneNoteError as err:
        return JsonResponse({"ok": False, "error": str(err)}, status=400)
    except Exception as exc:
        logger.exception("Unexpected error opening OneNote page for %s", publication_id)
        return JsonResponse({"ok": False, "error": f"打开 OneNote 页面异常: {exc}"}, status=500)


@csrf_exempt
def onenote_timeline_view(request: HttpRequest) -> JsonResponse:
    """GET /api/library/onenote/timeline: 返回按天分组的个人刷题时间轴（可按题筛选）。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    raw = str(request.GET.get("qid") or "").strip()
    question_id = _parse_optional_uuid(raw)
    if raw and question_id is None:
        return JsonResponse({"ok": False, "error": "题目编号无效。"}, status=400)
    return JsonResponse(build_onenote_timeline(question_id))


@csrf_exempt
def onenote_notes_list_view(request: HttpRequest) -> JsonResponse:
    """GET /api/library/onenote/notes: 只读列出已关联 OneNote 的入库题目，便于 Agent 检索。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    raw_limit = request.GET.get("limit") or "50"
    try:
        limit = int(raw_limit)
    except ValueError:
        return JsonResponse({"ok": False, "error": "limit 参数必须为整数"}, status=400)
    raw_days = str(request.GET.get("days") or "").strip()
    days: int | None = None
    if raw_days:
        try:
            days = int(raw_days)
        except ValueError:
            return JsonResponse({"ok": False, "error": "days 参数必须为整数"}, status=400)
    paper_id = str(request.GET.get("document") or "").strip() or None
    query = str(request.GET.get("q") or "").strip()
    try:
        return JsonResponse(list_linked_notes(limit=limit, paper_id=paper_id, query=query, days=days))
    except OneNoteError as err:
        return JsonResponse({"ok": False, "error": str(err)}, status=400)


@csrf_exempt
def onenote_read_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """GET /api/library/<publication_id>/onenote/read: 只读提取关联 OneNote 页的文字与手写墨迹图。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    raw_images = str(request.GET.get("images") or "1").strip().lower()
    include_images = raw_images not in {"0", "false", "no", "off"}
    raw_max_pages = request.GET.get("max_pages") or "3"
    requested_page_id = str(request.GET.get("page_id") or "").strip() or None
    try:
        max_pages = int(raw_max_pages)
    except ValueError:
        return JsonResponse({"ok": False, "error": "max_pages 参数必须为整数"}, status=400)
    try:
        return JsonResponse(
            read_page_note(publication, include_images=include_images, max_pages=max_pages, page_id=requested_page_id)
        )
    except OneNoteError as err:
        return JsonResponse({"ok": False, "error": str(err)}, status=400)
    except Exception as exc:
        logger.exception("Unexpected error reading OneNote page for %s", publication_id)
        return JsonResponse({"ok": False, "error": f"读取 OneNote 页面异常: {exc}"}, status=500)


@csrf_exempt
def onenote_unbind_view(request: HttpRequest, publication_id: str) -> JsonResponse:
    """POST /api/library/<publication_id>/onenote/unbind: 解除本题与 OneNote 笔记的关联。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])

    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    extras = dict(publication.extras or {})
    if "onenote" in extras:
        del extras["onenote"]
        library.save_extras(publication, extras)

    return JsonResponse({"ok": True, "unbound": True})


@csrf_exempt
def deep_link_view(request: HttpRequest) -> JsonResponse:
    """GET /api/deep-link: 消费一次 tiyouju:// 回跳留下的定位或社区动作请求。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    from . import tiyouju_protocol

    pending = tiyouju_protocol.consume_deep_link()
    if not pending:
        return JsonResponse({"ok": True, "q": None, "action": None})
    return JsonResponse(
        {
            "ok": True,
            "q": pending.get("q"),
            "action": pending.get("action"),
            "payload": pending,
            "ts": pending.get("ts"),
        }
    )


@csrf_exempt
def open_external_view(request: HttpRequest) -> JsonResponse:
    """POST /api/open-external：用系统默认浏览器打开一个 http(s) 地址。

    资源社区走这里。WebView2 里的 window.open 会留在题有据窗口里，不是用户的默认浏览器。
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return JsonResponse({"error": "只能在本机打开"}, status=403)
    if request.headers.get("X-QB-Request") != "1":
        return JsonResponse({"error": "请求需从题库页面发起"}, status=403)
    try:
        payload = json.loads(request.body or b"{}")
    except (ValueError, TypeError):
        return JsonResponse({"error": "请求格式不正确"}, status=400)
    if not isinstance(payload, dict):
        return JsonResponse({"error": "请求格式不正确"}, status=400)
    url = str(payload.get("url") or "").strip()
    if len(url) > 2000:
        return JsonResponse({"error": "地址太长"}, status=400)
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return JsonResponse({"error": "只能打开网页地址"}, status=400)
    try:
        if os.name == "nt":
            os.startfile(url)  # noqa: S606 - 只接受上面校验过的 http(s)
        else:
            import webbrowser

            webbrowser.open(url)
    except OSError:
        return JsonResponse({"error": "系统没有打开这个地址"}, status=500)
    return JsonResponse({"ok": True})
