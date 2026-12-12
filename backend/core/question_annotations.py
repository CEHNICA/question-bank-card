"""Teacher-authored names and notes attached to a question card.

They are annotations, not question text: they never enter ``content_hash`` and
never create a new library version.  Strings are trimmed and length-checked on
write; reads simply coerce legacy ``NULL`` values to empty strings.
"""

from __future__ import annotations

MAX_NAME = 80
MAX_NOTE = 4000


class AnnotationError(ValueError):
    pass


def clean_name(value) -> str:
    text = str(value or "").strip()
    if len(text) > MAX_NAME:
        raise AnnotationError(f"名称最多 {MAX_NAME} 个字符。")
    return text


def clean_note(value) -> str:
    text = str(value or "").strip()
    if len(text) > MAX_NOTE:
        raise AnnotationError(f"备注最多 {MAX_NOTE} 个字符。")
    return text


def normalize(name=None, note=None) -> dict:
    return {"name": clean_name(name), "note": clean_note(note)}


def fields(obj) -> dict:
    """Read annotations from a Question or PublishedQuestion without raising."""
    return {
        "name": str(getattr(obj, "display_name", None) or ""),
        "note": str(getattr(obj, "note", None) or ""),
    }


def merge(existing: dict, incoming: dict, *, overwrite: bool = False) -> bool:
    """Fill empty annotation fields; ``overwrite`` replaces non-empty ones too."""
    changed = False
    if incoming.get("name") and (overwrite or not existing.get("name")):
        if existing.get("name") != incoming["name"]:
            existing["name"] = incoming["name"]
            changed = True
    if incoming.get("note") and (overwrite or not existing.get("note")):
        if existing.get("note") != incoming["note"]:
            existing["note"] = incoming["note"]
            changed = True
    return changed
