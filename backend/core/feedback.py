"""Local-first feedback inbox, screenshot storage, zip bundle export, and explicit send to author.

Design & privacy boundaries:
- Screenshots taken inside TiYouJu are stored strictly locally under ``DATA_ROOT/feedback/``.
- Nothing is ever uploaded automatically. Network transmission occurs ONLY when the user
  explicitly clicks "发送给作者" inside the feedback inbox.
- ``feedback`` is excluded from question-bank backups via ``library_transfer.SKIP_DIRECTORIES``.
- Disk free space is checked before writing images so feedback captures can never fill a disk.
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import platform
import re
import shutil
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from django.conf import settings
from PIL import Image, ImageOps, UnidentifiedImageError

from .version import APP_VERSION

DEFAULT_FEEDBACK_ENDPOINT = "https://community.tiyouju.com/api/feedback"
DEFAULT_SHORTCUT = "Alt+Shift+F"
DEFAULT_REMIND_THRESHOLD = 3
ALLOWED_REMIND_THRESHOLDS = (0, 2, 3, 4, 5)
ALLOWED_CATEGORIES = ("bug", "suggestion", "question", "other")
CATEGORY_LABELS = {"bug": "界面或功能问题", "suggestion": "功能建议", "question": "使用疑问", "other": "其他反馈"}

MAX_INBOX_ITEMS = 12
MAX_SEND_IMAGES = 6
MAX_INPUT_IMAGE_BYTES = 12 * 1024 * 1024
MAX_STORED_DIMENSION = 2200
MAX_UPLOAD_DIMENSION = 1800
MAX_UPLOAD_IMAGE_BYTES = 1_800_000
MAX_UPLOAD_TOTAL_BYTES = 7_500_000
MAX_MESSAGE_CHARS = 4000
MAX_CONTACT_CHARS = 120
MAX_CAPTION_CHARS = 300
MAX_HISTORY_ENTRIES = 30
MIN_FREE_DISK_BYTES = 50 * 1024 * 1024

_DATA_URL_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$", re.IGNORECASE)
_ITEM_ID_RE = re.compile(r"^[a-f0-9]{12,32}$")
_SAFE_MAIN_KEYS = frozenset(
    {
        *(chr(code) for code in range(ord("A"), ord("Z") + 1)),
        *(str(digit) for digit in range(10)),
        "F2",
        "F3",
        "F4",
        "F6",
        "F7",
        "F8",
        "F9",
        "F10",
        "Backquote",
        "Slash",
    }
)
_BLOCKED_SHORTCUTS = frozenset(
    {
        "Ctrl+C",
        "Ctrl+V",
        "Ctrl+X",
        "Ctrl+Z",
        "Ctrl+Y",
        "Ctrl+A",
        "Ctrl+S",
        "Ctrl+P",
        "Ctrl+F",
        "Ctrl+R",
        "Ctrl+W",
        "Ctrl+N",
        "Ctrl+T",
        "Ctrl+I",
        "Ctrl+,",
        "Ctrl+Shift+Z",
        "Ctrl+Shift+I",
        "Ctrl+Shift+S",
        "Alt+F4",
    }
)

_LOCK = threading.RLock()


class FeedbackError(ValueError):
    """User-facing error from feedback inbox operations."""

    def __init__(self, message: str, *, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def feedback_root() -> Path:
    return Path(settings.DATA_ROOT) / "feedback"


def _images_dir() -> Path:
    return feedback_root() / "images"


def _state_path() -> Path:
    return feedback_root() / "state.json"


def _now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _default_prefs() -> dict[str, Any]:
    return {
        "button_visible": False,
        "shortcut_enabled": True,
        "shortcut": DEFAULT_SHORTCUT,
        "remind_threshold": DEFAULT_REMIND_THRESHOLD,
    }


def _default_draft() -> dict[str, str]:
    return {"category": "bug", "message": "", "contact": ""}


def _default_state() -> dict[str, Any]:
    return {
        "version": 1,
        "prefs": _default_prefs(),
        "draft": _default_draft(),
        "items": [],
        "reminded_count": 0,
        "history": [],
    }


def normalize_shortcut(value: object) -> str:
    """Validate and canonicalize an in-app shortcut combo so it cannot hijack normal typing."""
    raw = str(value or "").strip()
    if not raw:
        return DEFAULT_SHORTCUT
    tokens = [part.strip() for part in raw.split("+") if part.strip()]
    if not tokens or len(tokens) > 4:
        raise FeedbackError("快捷键格式无效，请使用如 Alt+Shift+F 或 F9 的组合。")
    mods: set[str] = set()
    main = ""
    for token in tokens:
        low = token.lower()
        if low in ("ctrl", "control"):
            mods.add("Ctrl")
        elif low == "alt":
            mods.add("Alt")
        elif low == "shift":
            mods.add("Shift")
        elif low in ("meta", "win", "cmd", "command"):
            raise FeedbackError("请不要使用系统键（Win / Command），以免与系统快捷键冲突。")
        else:
            if main:
                raise FeedbackError("快捷键只能包含一个主键。")
            if (len(token) == 1 and token.isalnum()) or re.fullmatch(r"f(?:[2-4]|[6-9]|10)", low):
                main = token.upper()
            elif low in ("backquote", "`"):
                main = "Backquote"
            elif low in ("slash", "/"):
                main = "Slash"
            else:
                raise FeedbackError("请使用字母、数字或 F2–F10（不含 F5）作为反馈截图快捷键。")
    if not main or main not in _SAFE_MAIN_KEYS:
        raise FeedbackError("请使用字母、数字或 F2–F10（不含 F5）作为反馈截图快捷键。")
    is_fn_key = bool(re.fullmatch(r"F(?:[2-4]|[6-9]|10)", main))
    if not is_fn_key and not ({"Ctrl", "Alt"} & mods):
        raise FeedbackError("字母或数字快捷键必须配合 Ctrl 或 Alt，以免影响正常审题与打字。")
    ordered_mods = [m for m in ("Ctrl", "Alt", "Shift") if m in mods]
    canonical = "+".join([*ordered_mods, main])
    if canonical in _BLOCKED_SHORTCUTS:
        raise FeedbackError(f"快捷键 {canonical} 与常用操作冲突，请换一个组合（推荐 Alt+Shift+F）。")
    return canonical


def normalize_threshold(value: Any) -> int:
    if isinstance(value, bool):
        raise FeedbackError("提醒阈值必须是 2–5 张，或设为 0 关闭自动提醒。")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise FeedbackError("提醒阈值必须是 2–5 张，或设为 0 关闭自动提醒。") from exc
    if parsed not in ALLOWED_REMIND_THRESHOLDS:
        raise FeedbackError("提醒阈值仅支持 2、3、4、5 张，或 0（不自动提醒）。")
    return parsed


def normalize_category(value: object) -> str:
    clean = str(value or "bug").strip().lower()
    return clean if clean in ALLOWED_CATEGORIES else "bug"


def resolve_feedback_endpoint(override: str | None = None) -> str:
    raw = str(override or os.environ.get("QB_FEEDBACK_ENDPOINT") or DEFAULT_FEEDBACK_ENDPOINT).strip()
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme == "https" and parsed.netloc:
        return raw
    if parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost"):
        return raw
    raise FeedbackError("反馈服务地址无效，仅允许 HTTPS 官网服务或本机测试地址。", status=400)


def _check_disk_space(target_dir: Path) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    try:
        free = shutil.disk_usage(target_dir).free
    except OSError:
        return
    if free < MIN_FREE_DISK_BYTES:
        raise FeedbackError("磁盘剩余空间不足（低于 50 MB），已跳过保存反馈截图。", status=507)


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, prefix=".feedback-state-", suffix=".tmp", delete=False
        ) as handle:
            tmp_path = Path(handle.name)
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, path)
        tmp_path = None
    finally:
        if tmp_path is not None:
            with contextlib.suppress(OSError):
                tmp_path.unlink()


def _sanitize_state(raw: object) -> dict[str, Any]:
    base = _default_state()
    if not isinstance(raw, dict):
        return base
    raw_prefs = raw.get("prefs")
    if isinstance(raw_prefs, dict):
        base["prefs"]["button_visible"] = bool(raw_prefs.get("button_visible", False))
        base["prefs"]["shortcut_enabled"] = bool(raw_prefs.get("shortcut_enabled", True))
        with contextlib.suppress(FeedbackError):
            base["prefs"]["shortcut"] = normalize_shortcut(raw_prefs.get("shortcut", DEFAULT_SHORTCUT))
        with contextlib.suppress(FeedbackError):
            base["prefs"]["remind_threshold"] = normalize_threshold(
                raw_prefs.get("remind_threshold", DEFAULT_REMIND_THRESHOLD)
            )
    raw_draft = raw.get("draft")
    if isinstance(raw_draft, dict):
        base["draft"]["category"] = normalize_category(raw_draft.get("category"))
        base["draft"]["message"] = str(raw_draft.get("message") or "")[:MAX_MESSAGE_CHARS]
        base["draft"]["contact"] = str(raw_draft.get("contact") or "")[:MAX_CONTACT_CHARS]
    images_dir = _images_dir()
    cleaned_items: list[dict[str, Any]] = []
    for entry in raw.get("items") or []:
        if not isinstance(entry, dict):
            continue
        item_id = str(entry.get("id") or "").strip().lower()
        if not _ITEM_ID_RE.fullmatch(item_id):
            continue
        filename = f"{item_id}.png"
        image_path = images_dir / filename
        if not image_path.is_file():
            continue
        orig_filename = f"{item_id}.orig.png"
        has_original = (images_dir / orig_filename).is_file()
        cleaned_items.append(
            {
                "id": item_id,
                "filename": filename,
                "has_original": has_original,
                "annotated": bool(entry.get("annotated")) and has_original,
                "selected": bool(entry.get("selected", True)),
                "width": max(1, int(entry.get("width") or 1)),
                "height": max(1, int(entry.get("height") or 1)),
                "size_bytes": int(image_path.stat().st_size),
                "caption": str(entry.get("caption") or "")[:MAX_CAPTION_CHARS],
                "page_path": str(entry.get("page_path") or "")[:160],
                "page_title": str(entry.get("page_title") or "")[:120],
                "scene": str(entry.get("scene") or "")[:60],
                "created_at": str(entry.get("created_at") or _now_iso())[:40],
            }
        )
        if len(cleaned_items) >= MAX_INBOX_ITEMS:
            break
    base["items"] = cleaned_items
    try:
        base["reminded_count"] = max(0, int(raw.get("reminded_count") or 0))
    except (TypeError, ValueError):
        base["reminded_count"] = 0
    if not cleaned_items:
        base["reminded_count"] = 0
    cleaned_history: list[dict[str, Any]] = []
    for rec in raw.get("history") or []:
        if not isinstance(rec, dict):
            continue
        cleaned_history.append(
            {
                "id": str(rec.get("id") or "")[:40],
                "remote_id": str(rec.get("remote_id") or "")[:60],
                "sent_at": str(rec.get("sent_at") or "")[:40],
                "channel": str(rec.get("channel") or "author")[:20],
                "category": normalize_category(rec.get("category")),
                "message_preview": str(rec.get("message_preview") or "")[:180],
                "image_count": max(0, int(rec.get("image_count") or 0)),
                "exported_path": str(rec.get("exported_path") or "")[:260],
            }
        )
        if len(cleaned_history) >= MAX_HISTORY_ENTRIES:
            break
    base["history"] = cleaned_history
    return base


def _load_state() -> dict[str, Any]:
    path = _state_path()
    if not path.is_file():
        return _default_state()
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return _default_state()
    return _sanitize_state(parsed)


def _serialize_item(item: dict[str, Any]) -> dict[str, Any]:
    item_id = item["id"]
    rev = int(item.get("size_bytes") or 0)
    return {
        "id": item_id,
        "image_url": f"/api/feedback/images/{item_id}?r={rev}",
        "has_original": bool(item.get("has_original")),
        "annotated": bool(item.get("annotated")),
        "selected": bool(item.get("selected", True)),
        "width": int(item.get("width") or 0),
        "height": int(item.get("height") or 0),
        "size_bytes": int(item.get("size_bytes") or 0),
        "caption": str(item.get("caption") or ""),
        "page_path": str(item.get("page_path") or ""),
        "page_title": str(item.get("page_title") or ""),
        "scene": str(item.get("scene") or ""),
        "created_at": str(item.get("created_at") or ""),
    }


def _public_payload(state: dict[str, Any], *, should_remind: bool = False) -> dict[str, Any]:
    items = [_serialize_item(item) for item in state["items"]]
    threshold = int(state["prefs"]["remind_threshold"])
    return {
        "ok": True,
        "app_version": APP_VERSION,
        "max_inbox_items": MAX_INBOX_ITEMS,
        "max_send_images": MAX_SEND_IMAGES,
        "prefs": dict(state["prefs"]),
        "draft": dict(state["draft"]),
        "items": items,
        "count": len(items),
        "selected_count": sum(1 for item in items if item["selected"]),
        "reminded_count": int(state.get("reminded_count") or 0),
        "should_remind": should_remind,
        "remind_threshold": threshold,
        "history": list(state["history"]),
    }


def get_state() -> dict[str, Any]:
    with _LOCK:
        state = _load_state()
        return _public_payload(state, should_remind=False)


def update_settings(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise FeedbackError("反馈设置格式不正确。")
    with _LOCK:
        state = _load_state()
        prefs = state["prefs"]
        if "button_visible" in payload:
            prefs["button_visible"] = bool(payload["button_visible"])
        if "shortcut_enabled" in payload:
            prefs["shortcut_enabled"] = bool(payload["shortcut_enabled"])
        if "shortcut" in payload:
            prefs["shortcut"] = normalize_shortcut(payload["shortcut"])
        if "remind_threshold" in payload:
            prefs["remind_threshold"] = normalize_threshold(payload["remind_threshold"])
        _atomic_write_json(_state_path(), state)
        return _public_payload(state, should_remind=False)


def save_draft(payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise FeedbackError("草稿格式不正确。")
    with _LOCK:
        state = _load_state()
        draft = state["draft"]
        if "category" in payload:
            draft["category"] = normalize_category(payload["category"])
        if "message" in payload:
            draft["message"] = str(payload.get("message") or "")[:MAX_MESSAGE_CHARS]
        if "contact" in payload:
            draft["contact"] = str(payload.get("contact") or "")[:MAX_CONTACT_CHARS]
        _atomic_write_json(_state_path(), state)
        return _public_payload(state, should_remind=False)


def dismiss_reminder() -> dict[str, Any]:
    with _LOCK:
        state = _load_state()
        state["reminded_count"] = len(state["items"])
        _atomic_write_json(_state_path(), state)
        return _public_payload(state, should_remind=False)


def _decode_image_input(*, data_url: str | None = None, raw_bytes: bytes | None = None) -> bytes:
    if raw_bytes is not None:
        if not raw_bytes:
            raise FeedbackError("图片内容为空。")
        if len(raw_bytes) > MAX_INPUT_IMAGE_BYTES:
            raise FeedbackError("单张截图不能超过 12 MB。", status=413)
        return raw_bytes
    text_val = str(data_url or "").strip()
    if not text_val:
        raise FeedbackError("缺少截图数据。")
    match = _DATA_URL_RE.match(text_val)
    if not match:
        raise FeedbackError("仅支持 PNG、JPG 或 WebP 图片。")
    b64_payload = re.sub(r"\s+", "", match.group(2))
    # Approximate decoded size guard before decoding
    if len(b64_payload) > (MAX_INPUT_IMAGE_BYTES * 4 // 3) + 64:
        raise FeedbackError("单张截图不能超过 12 MB。", status=413)
    try:
        decoded = base64.b64decode(b64_payload, validate=True)
    except (ValueError, TypeError) as exc:
        raise FeedbackError("截图编码损坏，未能解析。") from exc
    if not decoded or len(decoded) > MAX_INPUT_IMAGE_BYTES:
        raise FeedbackError("截图体积超出限制。", status=413)
    return decoded


def _clean_png_bytes(raw_bytes: bytes, *, max_dim: int = MAX_STORED_DIMENSION) -> tuple[bytes, int, int]:
    try:
        with Image.open(io.BytesIO(raw_bytes)) as opened:
            opened.load()
            img = ImageOps.exif_transpose(opened)
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            else:
                img = img.convert("RGB")
            width, height = img.size
            if width < 8 or height < 8:
                raise FeedbackError("截图尺寸过小，请重新截取。")
            if max(width, height) > max_dim:
                scale = max_dim / max(width, height)
                img = img.resize(
                    (max(1, int(round(width * scale))), max(1, int(round(height * scale)))), Image.Resampling.LANCZOS
                )
                width, height = img.size
            buf = io.BytesIO()
            img.save(buf, format="PNG", optimize=True)
            return buf.getvalue(), width, height
    except FeedbackError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise FeedbackError("无法识别图片内容，请确认为有效截图。") from exc


def add_item(
    *,
    data_url: str | None = None,
    raw_bytes: bytes | None = None,
    page_path: str = "",
    page_title: str = "",
    scene: str = "",
    caption: str = "",
) -> dict[str, Any]:
    decoded = _decode_image_input(data_url=data_url, raw_bytes=raw_bytes)
    png_bytes, width, height = _clean_png_bytes(decoded)
    with _LOCK:
        state = _load_state()
        if len(state["items"]) >= MAX_INBOX_ITEMS:
            raise FeedbackError(
                f"反馈箱已暂存 {MAX_INBOX_ITEMS} 张截图，请先打开「设置 → 反馈」编辑发送或清理后再继续截图。",
                status=409,
            )
        images_dir = _images_dir()
        _check_disk_space(images_dir)
        item_id = uuid.uuid4().hex[:16]
        filename = f"{item_id}.png"
        target = images_dir / filename
        target.write_bytes(png_bytes)
        entry = {
            "id": item_id,
            "filename": filename,
            "has_original": False,
            "annotated": False,
            "selected": True,
            "width": width,
            "height": height,
            "size_bytes": len(png_bytes),
            "caption": str(caption or "").strip()[:MAX_CAPTION_CHARS],
            "page_path": str(page_path or "").strip()[:160],
            "page_title": str(page_title or "").strip()[:120],
            "scene": str(scene or "").strip()[:60],
            "created_at": _now_iso(),
        }
        state["items"].append(entry)
        count = len(state["items"])
        threshold = int(state["prefs"]["remind_threshold"])
        prev_reminded = int(state.get("reminded_count") or 0)
        should_remind = bool(threshold > 0 and count >= threshold and prev_reminded < threshold)
        if should_remind:
            state["reminded_count"] = count
        _atomic_write_json(_state_path(), state)
        result = _public_payload(state, should_remind=should_remind)
        result["added_item"] = _serialize_item(entry)
        return result


def _find_item(state: dict[str, Any], item_id: str) -> dict[str, Any]:
    clean_id = str(item_id or "").strip().lower()
    if not _ITEM_ID_RE.fullmatch(clean_id):
        raise FeedbackError("找不到这张反馈截图。", status=404)
    for item in state["items"]:
        if item["id"] == clean_id:
            return item
    raise FeedbackError("找不到这张反馈截图。", status=404)


def update_item(item_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise FeedbackError("更新参数格式不正确。")
    with _LOCK:
        state = _load_state()
        item = _find_item(state, item_id)
        images_dir = _images_dir()
        cur_path = images_dir / f"{item['id']}.png"
        orig_path = images_dir / f"{item['id']}.orig.png"
        if "caption" in payload:
            item["caption"] = str(payload.get("caption") or "").strip()[:MAX_CAPTION_CHARS]
        if "selected" in payload:
            item["selected"] = bool(payload["selected"])
        if payload.get("reset_image") is True:
            if orig_path.is_file():
                _check_disk_space(images_dir)
                orig_bytes = orig_path.read_bytes()
                cur_path.write_bytes(orig_bytes)
                with Image.open(io.BytesIO(orig_bytes)) as img:
                    item["width"], item["height"] = img.size
                item["size_bytes"] = len(orig_bytes)
                item["annotated"] = False
        elif "image_data_url" in payload and payload["image_data_url"]:
            decoded = _decode_image_input(data_url=str(payload["image_data_url"]))
            png_bytes, width, height = _clean_png_bytes(decoded)
            _check_disk_space(images_dir)
            if not orig_path.is_file() and cur_path.is_file():
                shutil.copy2(cur_path, orig_path)
            cur_path.write_bytes(png_bytes)
            item["width"] = width
            item["height"] = height
            item["size_bytes"] = len(png_bytes)
            item["has_original"] = orig_path.is_file()
            item["annotated"] = True
        _atomic_write_json(_state_path(), state)
        result = _public_payload(state, should_remind=False)
        result["item"] = _serialize_item(item)
        return result


def delete_item(item_id: str) -> dict[str, Any]:
    with _LOCK:
        state = _load_state()
        item = _find_item(state, item_id)
        state["items"] = [entry for entry in state["items"] if entry["id"] != item["id"]]
        images_dir = _images_dir()
        for suffix in (".png", ".orig.png"):
            with contextlib.suppress(OSError):
                (images_dir / f"{item['id']}{suffix}").unlink()
        threshold = int(state["prefs"]["remind_threshold"])
        if len(state["items"]) < threshold or not state["items"]:
            state["reminded_count"] = 0
        _atomic_write_json(_state_path(), state)
        return _public_payload(state, should_remind=False)


def clear_inbox(*, clear_draft: bool = False) -> dict[str, Any]:
    with _LOCK:
        state = _load_state()
        images_dir = _images_dir()
        for item in state["items"]:
            for suffix in (".png", ".orig.png"):
                with contextlib.suppress(OSError):
                    (images_dir / f"{item['id']}{suffix}").unlink()
        state["items"] = []
        state["reminded_count"] = 0
        if clear_draft:
            state["draft"]["message"] = ""
        _atomic_write_json(_state_path(), state)
        return _public_payload(state, should_remind=False)


def resolve_item_image_path(item_id: str, *, original: bool = False) -> Path:
    clean_id = str(item_id or "").strip().lower()
    if not _ITEM_ID_RE.fullmatch(clean_id):
        raise FeedbackError("找不到这张反馈截图。", status=404)
    images_dir = _images_dir().resolve()
    filename = f"{clean_id}.orig.png" if original else f"{clean_id}.png"
    target = (images_dir / filename).resolve()
    if target.parent != images_dir or not target.is_file():
        raise FeedbackError("找不到这张反馈截图。", status=404)
    return target


def _encode_upload_image(path: Path) -> tuple[str, str, int, int, int]:
    """Encode screenshot into compact WebP (fallback JPEG) within upload limits."""
    with Image.open(path) as opened:
        img = opened.convert("RGB")
        width, height = img.size
        if max(width, height) > MAX_UPLOAD_DIMENSION:
            scale = MAX_UPLOAD_DIMENSION / max(width, height)
            img = img.resize(
                (max(1, int(round(width * scale))), max(1, int(round(height * scale)))), Image.Resampling.LANCZOS
            )
            width, height = img.size
        for fmt, mime, qualities in (("WEBP", "image/webp", (86, 74, 62)), ("JPEG", "image/jpeg", (86, 74, 62))):
            for quality in qualities:
                buf = io.BytesIO()
                try:
                    img.save(buf, format=fmt, quality=quality, optimize=True)
                except (OSError, ValueError):
                    break
                raw = buf.getvalue()
                if len(raw) <= MAX_UPLOAD_IMAGE_BYTES:
                    b64 = base64.b64encode(raw).decode("ascii")
                    return f"data:{mime};base64,{b64}", mime, width, height, len(raw)
    raise FeedbackError("有一张截图压缩后仍然过大，请裁减或删除后重试。", status=413)


def _select_items(state: dict[str, Any], item_ids: list[str] | None) -> list[dict[str, Any]]:
    if item_ids is None:
        return [item for item in state["items"] if item.get("selected", True)]
    wanted = {str(x).strip().lower() for x in item_ids if str(x).strip()}
    return [item for item in state["items"] if item["id"] in wanted]


def build_export_markdown(
    *, category: str, message: str, contact: str, items: list[dict[str, Any]], exported_at: str
) -> str:
    cat_label = CATEGORY_LABELS.get(category, "问题反馈")
    lines = [
        f"# 题有据使用反馈（{cat_label}）",
        "",
        f"- 时间：{exported_at}",
        f"- 软件版本：题有据 {APP_VERSION}",
        f"- 系统环境：{platform.system()} {platform.release()}",
    ]
    if contact:
        lines.append(f"- 联系方式：{contact}")
    lines.extend(["", "## 反馈说明", "", message.strip() or "（未填写补充文字）", ""])
    if items:
        lines.append(f"## 附带截图（共 {len(items)} 张）")
        lines.append("")
        for idx, item in enumerate(items, start=1):
            scene = item.get("scene") or item.get("page_title") or item.get("page_path") or "题有据界面"
            caption = str(item.get("caption") or "").strip()
            lines.append(f"### 图 {idx}：{scene}")
            lines.append(f"- 文件：`images/{idx:02d}-{item['id']}.png`")
            if item.get("page_path"):
                lines.append(f"- 页面：`{item['page_path']}`")
            if item.get("created_at"):
                lines.append(f"- 截图时间：{item['created_at']}")
            if caption:
                lines.append(f"- 说明：{caption}")
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def export_bundle(
    *,
    category: str | None = None,
    message: str | None = None,
    contact: str | None = None,
    item_ids: list[str] | None = None,
    record_history: bool = True,
) -> tuple[bytes, str, int]:
    """Package selected screenshots + Chinese Markdown notes into a shareable .zip file."""
    with _LOCK:
        state = _load_state()
        cat = normalize_category(category if category is not None else state["draft"]["category"])
        msg = str(message if message is not None else state["draft"]["message"]).strip()[:MAX_MESSAGE_CHARS]
        ctc = str(contact if contact is not None else state["draft"]["contact"]).strip()[:MAX_CONTACT_CHARS]
        chosen = _select_items(state, item_ids)
        if not msg and not chosen:
            raise FeedbackError("请先截取至少一张图，或者写几句说明文字再导出。")
        exported_at = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        md_text = build_export_markdown(category=cat, message=msg, contact=ctc, items=chosen, exported_at=exported_at)
        buf = io.BytesIO()
        images_dir = _images_dir()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("反馈说明.md", md_text.encode("utf-8"))
            for idx, item in enumerate(chosen, start=1):
                img_path = images_dir / f"{item['id']}.png"
                if img_path.is_file():
                    zf.write(img_path, arcname=f"images/{idx:02d}-{item['id']}.png")
        filename = f"题有据反馈包-{stamp}.zip"
        if record_history:
            preview = msg[:120] if msg else f"导出 {len(chosen)} 张截图"
            state["history"].insert(
                0,
                {
                    "id": uuid.uuid4().hex[:12],
                    "remote_id": "",
                    "sent_at": _now_iso(),
                    "channel": "export",
                    "category": cat,
                    "message_preview": preview,
                    "image_count": len(chosen),
                    "exported_path": filename,
                },
            )
            state["history"] = state["history"][:MAX_HISTORY_ENTRIES]
            _atomic_write_json(_state_path(), state)
        return buf.getvalue(), filename, len(chosen)


def _post_remote_json(url: str, payload: dict[str, Any], *, timeout: float = 25.0) -> tuple[int, dict[str, Any]]:
    raw_body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=raw_body,
        method="POST",
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Accept": "application/json",
            "X-TYJ": "1",
            "User-Agent": f"TiYouJu/{APP_VERSION}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = int(getattr(resp, "status", 200))
            body_bytes = resp.read(64 * 1024)
    except urllib.error.HTTPError as err:
        status = int(err.code)
        try:
            body_bytes = err.read(64 * 1024)
        except OSError:
            body_bytes = b""
    except urllib.error.URLError as err:
        raise FeedbackError(
            "暂时连不上反馈服务器，请检查网络连接；也可以先点「导出反馈包」通过微信/QQ 发给作者。", status=502
        ) from err
    except TimeoutError as err:
        raise FeedbackError("发送超时，请稍后再试；也可以先点「导出反馈包」发给作者。", status=504) from err
    parsed: dict[str, Any] = {}
    if body_bytes:
        with contextlib.suppress(UnicodeDecodeError, json.JSONDecodeError):
            candidate = json.loads(body_bytes.decode("utf-8"))
            if isinstance(candidate, dict):
                parsed = candidate
    return status, parsed


def send_to_author(
    *,
    category: str | None = None,
    message: str | None = None,
    contact: str | None = None,
    item_ids: list[str] | None = None,
    endpoint_override: str | None = None,
) -> dict[str, Any]:
    """Explicitly transmit user-selected feedback screenshots and notes to the author's server."""
    endpoint = resolve_feedback_endpoint(endpoint_override)
    with _LOCK:
        state = _load_state()
        cat = normalize_category(category if category is not None else state["draft"]["category"])
        msg = str(message if message is not None else state["draft"]["message"]).strip()[:MAX_MESSAGE_CHARS]
        ctc = str(contact if contact is not None else state["draft"]["contact"]).strip()[:MAX_CONTACT_CHARS]
        chosen = _select_items(state, item_ids)
        if not msg:
            raise FeedbackError("请先写几句反馈说明（比如遇到了什么问题、希望怎么改进），再点击发送。")
        if len(chosen) > MAX_SEND_IMAGES:
            raise FeedbackError(f"单次最多发送 {MAX_SEND_IMAGES} 张截图，请取消勾选几张或分批发送。")
        images_dir = _images_dir()
        encoded_images: list[dict[str, Any]] = []
        total_bytes = 0
        pages_seen: list[str] = []
        for item in chosen:
            img_path = images_dir / f"{item['id']}.png"
            if not img_path.is_file():
                continue
            data_url, mime, width, height, byte_len = _encode_upload_image(img_path)
            total_bytes += byte_len
            if total_bytes > MAX_UPLOAD_TOTAL_BYTES:
                raise FeedbackError("本次勾选的截图总大小超过 7.5 MB，请减少一两张后再发送。", status=413)
            page_label = str(item.get("scene") or item.get("page_path") or "").strip()
            if page_label and page_label not in pages_seen:
                pages_seen.append(page_label)
            encoded_images.append(
                {
                    "data_url": data_url,
                    "mime": mime,
                    "width": width,
                    "height": height,
                    "caption": str(item.get("caption") or "")[:MAX_CAPTION_CHARS],
                    "page_path": str(item.get("page_path") or "")[:160],
                    "scene": str(item.get("scene") or "")[:60],
                    "created_at": str(item.get("created_at") or "")[:40],
                }
            )
        sent_ids = [item["id"] for item in chosen]

    remote_payload = {
        "category": cat,
        "message": msg,
        "contact": ctc,
        "app_version": APP_VERSION,
        "platform": f"{platform.system()} {platform.release()}".strip()[:80],
        "pages": pages_seen[:12],
        "images": encoded_images,
    }
    status, remote_data = _post_remote_json(endpoint, remote_payload)
    if status < 200 or status >= 300 or remote_data.get("ok") is False:
        err_msg = str(remote_data.get("error") or "").strip()
        if not err_msg:
            if status == 429:
                err_msg = "发送太频繁了，请稍等几分钟再发。"
            elif status == 413:
                err_msg = "截图总大小超过服务器限制，请少勾几张再试。"
            else:
                err_msg = f"反馈未能送达（HTTP {status}），请稍后重试或先点「导出反馈包」发给作者。"
        raise FeedbackError(err_msg, status=status if 400 <= status < 600 else 502)

    remote_id = str(remote_data.get("id") or "")[:60]
    with _LOCK:
        state = _load_state()
        sent_set = set(sent_ids)
        images_dir = _images_dir()
        for item_id in sent_set:
            for suffix in (".png", ".orig.png"):
                with contextlib.suppress(OSError):
                    (images_dir / f"{item_id}{suffix}").unlink()
        state["items"] = [entry for entry in state["items"] if entry["id"] not in sent_set]
        state["draft"]["message"] = ""
        state["draft"]["category"] = cat
        state["draft"]["contact"] = ctc
        threshold = int(state["prefs"]["remind_threshold"])
        if len(state["items"]) < threshold or not state["items"]:
            state["reminded_count"] = 0
        record = {
            "id": uuid.uuid4().hex[:12],
            "remote_id": remote_id,
            "sent_at": _now_iso(),
            "channel": "author",
            "category": cat,
            "message_preview": msg[:120],
            "image_count": len(encoded_images),
            "exported_path": "",
        }
        state["history"].insert(0, record)
        state["history"] = state["history"][:MAX_HISTORY_ENTRIES]
        _atomic_write_json(_state_path(), state)
        result = _public_payload(state, should_remind=False)
        result["remote_id"] = remote_id
        result["notified"] = bool(remote_data.get("notified"))
        result["sent_image_count"] = len(encoded_images)
        result["record"] = record
        return result
