"""Normalize the reference links a teacher attaches to a question.

Links are metadata, not part of the question text or approval hash.  They are
kept as a list so one question can point at several video/text explanations.
"""

from __future__ import annotations

import re
from urllib.parse import urlsplit

MAX_LINKS = 20
MAX_URL = 2000
MAX_LABEL = 80
MAX_SECONDS = 10_000_000
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class LinkError(ValueError):
    pass


def _seconds(value, field: str):
    """Optional video timestamp in seconds (``t=270`` means 04:30)."""
    candidates = [value]
    if isinstance(value, dict):
        candidates = [value.get("t"), value.get("t_start"), value.get("start"), value.get("start_sec")]
    for item in candidates:
        if item is None or item == "":
            continue
        if isinstance(item, bool):
            raise LinkError(f"{field} 必须是秒数。")
        if isinstance(item, float) and item.is_integer():
            item = int(item)
        if isinstance(item, str):
            text = item.strip()
            if text.isdigit():
                item = int(text)
            else:
                parts = text.split(":")
                if not parts or len(parts) > 3 or not all(part.isdigit() for part in parts):
                    raise LinkError(f"{field} 请写秒数或时分秒。")
                item = 0
                for part in parts:
                    item = item * 60 + int(part)
        if not isinstance(item, int) or item < 0 or item > MAX_SECONDS:
            raise LinkError(f"{field} 必须是 0 到 {MAX_SECONDS} 之间的秒数。")
        return item
    return None


def link_timestamps(raw: dict) -> dict:
    """Normalized ``t`` / ``t_end`` keys for one link object (omitted when absent)."""
    start = _seconds(raw, "时间戳")
    end = _seconds(
        {"t": raw.get("t_end", raw.get("end", raw.get("end_sec")))} if isinstance(raw, dict) else None, "结束时间戳"
    )
    if end is not None and start is None:
        raise LinkError("结束时间戳需要先给开始时间戳。")
    if end is not None and start is not None and end <= start:
        raise LinkError("结束时间戳必须晚于开始时间戳。")
    result = {}
    if start is not None:
        result["t"] = start
    if end is not None:
        result["t_end"] = end
    return result


def normalize_links(value) -> list[dict]:
    if value is None:
        return []
    if not isinstance(value, (list, tuple)):
        raise LinkError("链接应为数组。")
    if len(value) > MAX_LINKS:
        raise LinkError(f"每题最多保存 {MAX_LINKS} 条链接。")
    result: list[dict] = []
    seen: set[tuple] = set()
    for raw in value:
        timestamps: dict = {}
        if isinstance(raw, str):
            url, label, published_at = raw, "", ""
        elif isinstance(raw, dict):
            url = str(raw.get("url") or "")
            label = raw.get("label") or ""
            published_at = raw.get("published_at") or ""
            timestamps = link_timestamps(raw)
        else:
            raise LinkError("每条链接应为网址或包含 url 的对象。")
        url = str(url or "").strip()
        if not url or len(url) > MAX_URL:
            raise LinkError("链接为空或过长。")
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise LinkError("链接必须以 http:// 或 https:// 开头。")
        dedupe_key = (url, timestamps.get("t"), timestamps.get("t_end"))
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        label = str(label or "").strip()
        if len(label) > MAX_LABEL:
            raise LinkError(f"链接说明最多 {MAX_LABEL} 个字符。")
        published_at = str(published_at or "").strip()
        if published_at and not DATE.fullmatch(published_at):
            raise LinkError("发布日期请写成 YYYY-MM-DD。")
        result.append({"url": url, "label": label, "published_at": published_at, **timestamps})
    return result
