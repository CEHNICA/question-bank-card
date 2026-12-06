"""无状态候选图墨迹分类引擎：批量逐张区分印刷插图与学生手写草稿。"""

from __future__ import annotations

import os
import re

from . import imaging, readers

CLASSIFIER_VERSION = "batch_ink_v1"
AUTO_EXCLUDE_ENABLED = True
_SKIP_ROLES = frozenset({"none", "table", "decoration"})
_FOREIGN_ROLE = re.compile(r"^q\d+$")


def auto_exclude_enabled() -> bool:
    """是否自动排除两次确认为纯手写的候选图（可通过环境变量即时回退为仅标黄）。"""
    override = os.environ.get("QB_FIGURE_INK_AUTO_EXCLUDE", "").strip().lower()
    if override in {"0", "false", "no"}:
        return False
    if override in {"1", "true", "yes"}:
        return True
    return AUTO_EXCLUDE_ENABLED


def _canonical(key: object) -> str | None:
    if not isinstance(key, str) or not key:
        return None
    from .figure_policy import canonical_candidate_key

    return canonical_candidate_key(key)


def _restored_set(restored) -> set[str]:
    result: set[str] = set()
    for value in restored or ():
        key = _canonical(value)
        if key:
            result.add(key)
    return result


def _entries(ink_audit) -> dict[str, dict]:
    if not isinstance(ink_audit, dict):
        return {}
    raw = ink_audit.get("candidates")
    return raw if isinstance(raw, dict) else {}


def excluded_keys(ink_audit, *, restored=()) -> set[str]:
    """已被两次确认手写并自动排除、且未被人工恢复的 candidate_key 集合。"""
    restored_keys = _restored_set(restored)
    result: set[str] = set()
    for raw_key, entry in _entries(ink_audit).items():
        if not isinstance(entry, dict) or entry.get("excluded") is not True:
            continue
        key = _canonical(raw_key)
        if key and key not in restored_keys:
            result.add(key)
    return result


def uncertain_keys(ink_audit, *, restored=()) -> set[str]:
    """判定不确定而保留的 candidate_key 集合。"""
    restored_keys = _restored_set(restored)
    result: set[str] = set()
    for raw_key, entry in _entries(ink_audit).items():
        if not isinstance(entry, dict) or entry.get("verdict") != "uncertain":
            continue
        key = _canonical(raw_key)
        if key and key not in restored_keys:
            result.add(key)
    return result


def doubtful_kept_keys(ink_audit, *, restored=()) -> set[str]:
    """两次确认为手写但因安全策略（如选项槽保护或关闭自动排除）仍保留的 candidate_key 集合。"""
    restored_keys = _restored_set(restored)
    result: set[str] = set()
    for raw_key, entry in _entries(ink_audit).items():
        if not isinstance(entry, dict):
            continue
        if entry.get("verdict") != "confirmed_handwritten" or entry.get("excluded") is True:
            continue
        key = _canonical(raw_key)
        if key and key not in restored_keys:
            result.add(key)
    return result


def audited_keys(ink_audit) -> set[str]:
    """本次已经由 ink_audit 核验过的全部 candidate_key 集合（不含错误未判定的条目）。"""
    result: set[str] = set()
    for raw_key, entry in _entries(ink_audit).items():
        if isinstance(entry, dict) and entry.get("stage1") == "error":
            continue
        key = _canonical(raw_key)
        if key:
            result.add(key)
    return result


def dark_ui_entries(
    page_loader,
    candidates: list[dict] | None,
    *,
    proposed_roles: dict[str, str] | None = None,
    protected_labels: set[str] | frozenset[str] = frozenset(),
) -> dict[str, dict]:
    """无需调用大模型，在像素层筛掉手机黑边、相册控制条等纯暗色非配图候选框。"""
    if page_loader is None or not candidates:
        return {}
    from .figure_policy import candidate_key

    roles = {str(k): str(v) for k, v in (proposed_roles or {}).items()}
    entries: dict[str, dict] = {}
    for candidate in candidates:
        if not isinstance(candidate, dict) or candidate.get("label") is None:
            continue
        label = str(candidate["label"])
        if label in protected_labels:
            continue
        role = roles.get(label, "")
        if role in _SKIP_ROLES or _FOREIGN_ROLE.fullmatch(role):
            continue
        key = candidate_key(candidate)
        if key is None:
            continue
        option_protected = role in readers.OPTION_KEYS
        try:
            crop = imaging.crop_candidate_clean(page_loader, candidate)
        except (OSError, ValueError, IndexError):
            crop = None
        if imaging.is_dark_ui_box(crop):
            entries[key] = {
                "label": label,
                "slot_proposed": role,
                "option_protected": option_protected,
                "stage1": "dark_ui",
                "verdict": "non_figure",
                "excluded": not option_protected,
            }
    return entries


def pending_excluded_entries(ink_audit, *, restored=()) -> list[dict]:
    """供界面展示和一键恢复的已排除候选列表。"""
    restored_keys = _restored_set(restored)
    items: list[dict] = []
    for raw_key, entry in _entries(ink_audit).items():
        if not isinstance(entry, dict) or entry.get("excluded") is not True:
            continue
        key = _canonical(raw_key)
        if not key or key in restored_keys:
            continue
        items.append({"candidate_key": key, **entry})
    return items


def classify_candidates(
    engine: readers.Engine | None,
    page_loader,
    candidates: list[dict] | None,
    *,
    proposed_roles: dict[str, str] | None = None,
    protected_labels: set[str] | frozenset[str] = frozenset(),
    batch_size: int = imaging.INK_BATCH_SIZE,
    auto_exclude: bool | None = None,
) -> dict:
    """对候选图执行两阶段墨迹判定：3–4 张干净分批 + 手写单张二次确认。

    返回可写入 ``figure_review["ink_audit"]`` 的结构化审计字典；无可用引擎、无可检查候选
    或全部裁图失败时返回空字典。
    """
    if engine is None or not candidates:
        return {}
    from .figure_policy import candidate_key

    roles = {str(k): str(v) for k, v in (proposed_roles or {}).items()}
    effective_auto_exclude = auto_exclude_enabled() if auto_exclude is None else bool(auto_exclude)

    results: dict[str, dict] = dark_ui_entries(
        page_loader, candidates, proposed_roles=roles, protected_labels=protected_labels
    )
    to_inspect: list[dict] = []
    meta_by_key: dict[str, dict] = {}
    for candidate in candidates:
        if not isinstance(candidate, dict) or candidate.get("label") is None:
            continue
        label = str(candidate["label"])
        if label in protected_labels:
            continue
        role = roles.get(label, "")
        if role in _SKIP_ROLES or _FOREIGN_ROLE.fullmatch(role):
            continue
        key = candidate_key(candidate)
        if key is None or key in results or key in meta_by_key:
            continue
        option_protected = role in readers.OPTION_KEYS
        item = {**candidate, "label": label}
        to_inspect.append(item)
        meta_by_key[key] = {
            "key": key,
            "label": label,
            "role": role,
            "option_protected": option_protected,
            "candidate": item,
        }

    sheets = imaging.figure_batch_sheets(page_loader, to_inspect, batch_size=batch_size) if to_inspect else []
    if not sheets and not results:
        return {}

    for sheet in sheets:
        items = sheet["items"]
        batch_url = imaging.jpeg_data_url(sheet["image"])
        try:
            verdicts = readers.classify_candidate_ink(engine, batch_url, len(items))
        except readers.ReaderQuotaExhausted:
            raise
        except readers.ReaderError:
            for item in items:
                item_key = candidate_key(item["candidate"])
                meta = meta_by_key.get(item_key) if item_key else None
                if meta is None:
                    continue
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "error",
                    "verdict": "uncertain",
                    "excluded": False,
                }
            continue

        if verdicts is None:
            for item in items:
                item_key = candidate_key(item["candidate"])
                meta = meta_by_key.get(item_key) if item_key else None
                if meta is None:
                    continue
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "unparsed",
                    "verdict": "uncertain",
                    "excluded": False,
                }
            continue

        for item in items:
            item_key = candidate_key(item["candidate"])
            meta = meta_by_key.get(item_key) if item_key else None
            if meta is None:
                continue
            stage1 = verdicts.get(item["index"], "uncertain")
            if stage1 == "non_figure":
                excluded = effective_auto_exclude and not meta["option_protected"]
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "non_figure",
                    "verdict": "non_figure",
                    "excluded": excluded,
                }
                continue
            if stage1 != "handwritten":
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": stage1,
                    "verdict": stage1,
                    "excluded": False,
                }
                continue

            alone = imaging.crop_candidate_clean(page_loader, meta["candidate"], min_short_side=280)
            if alone is None:
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "handwritten",
                    "stage2": "crop_failed",
                    "verdict": "uncertain",
                    "excluded": False,
                }
                continue

            try:
                has_printed = readers.figure_has_printed_ink(engine, imaging.jpeg_data_url(alone))
            except readers.ReaderQuotaExhausted:
                raise
            except readers.ReaderError:
                has_printed = None

            if has_printed is False:
                excluded = effective_auto_exclude and not meta["option_protected"]
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "handwritten",
                    "stage2": "no_printed",
                    "verdict": "confirmed_handwritten",
                    "excluded": excluded,
                }
            elif has_printed is True:
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "handwritten",
                    "stage2": "has_printed",
                    "verdict": "printed",
                    "excluded": False,
                }
            else:
                results[meta["key"]] = {
                    "label": meta["label"],
                    "slot_proposed": meta["role"],
                    "option_protected": meta["option_protected"],
                    "stage1": "handwritten",
                    "stage2": "uncertain",
                    "verdict": "uncertain",
                    "excluded": False,
                }

    if not results:
        return {}

    return {
        "version": 1,
        "classifier": CLASSIFIER_VERSION,
        "model": str(getattr(engine, "label", "") or ""),
        "batches": len(sheets),
        "candidates": results,
    }
