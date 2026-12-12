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
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class LinkError(ValueError):
    pass


def normalize_links(value) -> list[dict]:
    if value is None:
        return []
    if not isinstance(value, (list, tuple)):
        raise LinkError("链接应为数组。")
    if len(value) > MAX_LINKS:
        raise LinkError(f"每题最多保存 {MAX_LINKS} 条链接。")
    result: list[dict] = []
    seen: set[str] = set()
    for raw in value:
        if isinstance(raw, str):
            url, label, published_at = raw, "", ""
        elif isinstance(raw, dict):
            url = raw.get("url")
            label = raw.get("label") or ""
            published_at = raw.get("published_at") or ""
        else:
            raise LinkError("每条链接应为网址或包含 url 的对象。")
        url = str(url or "").strip()
        if not url or len(url) > MAX_URL:
            raise LinkError("链接为空或过长。")
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise LinkError("链接必须以 http:// 或 https:// 开头。")
        if url in seen:
            continue
        seen.add(url)
        label = str(label or "").strip()
        if len(label) > MAX_LABEL:
            raise LinkError(f"链接说明最多 {MAX_LABEL} 个字符。")
        published_at = str(published_at or "").strip()
        if published_at and not DATE.fullmatch(published_at):
            raise LinkError("发布日期请写成 YYYY-MM-DD。")
        result.append({"url": url, "label": label, "published_at": published_at})
    return result
