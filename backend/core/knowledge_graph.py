"""Knowledge Graph plugin engine for TiYouJu (TUG).

Architecture & license boundaries:
- Zero third-party CC BY-NC data is bundled inside the TiYouJu repository or installer.
- All imported packs, custom packs, user-added edges, and tag-to-node mappings live inside
  ``DATA_ROOT/plugins/tiyouju-knowledge-graph/data/`` (automatically backed up by library_transfer
  without mutating formal LibraryTag / PublishedQuestion hashes).
- Works immediately with zero imports via the live ``__library__`` virtual pack built from the
  user's own LibraryTag hierarchy, related methods, and real-time multi-tag question co-occurrence.
- Compatible with standard ``topics.json`` + ``dependencies.json`` packages (including
  ``xiaoyang111222/cn-math-taxonomy`` release zips / JSON files, with clear CC BY-NC 4.0
  attribution and explicit user acknowledgment for personal non-commercial import).
"""

from __future__ import annotations

import io
import json
import os
import re
import secrets
import threading
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections import Counter, defaultdict, deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import plugins
from .models import LibraryTag, LibraryTagAssignment, LibraryTagRelation, PublishedQuestion

LIBRARY_PACK_ID = "__library__"
CN_MATH_TAXONOMY_REPO = "xiaoyang111222/cn-math-taxonomy"
CN_MATH_TAXONOMY_URL = f"https://github.com/{CN_MATH_TAXONOMY_REPO}"
CN_MATH_TAXONOMY_API_LATEST = f"https://api.github.com/repos/{CN_MATH_TAXONOMY_REPO}/releases/latest"
CN_MATH_TAXONOMY_RAW_BASE = f"https://raw.githubusercontent.com/{CN_MATH_TAXONOMY_REPO}/main"

ALLOWED_REMOTE_HOSTS = frozenset(
    {
        "api.github.com",
        "github.com",
        "raw.githubusercontent.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    }
)

MAX_IMPORT_BYTES = 64 * 1024 * 1024  # 64 MB upload / download safety ceiling
MAX_IMPORT_UNCOMPRESSED_BYTES = 180 * 1024 * 1024
MAX_IMPORT_ZIP_ENTRIES = 2500
MAX_TOPICS_PER_PACK = 20000
MAX_DEPS_PER_PACK = 60000
MAX_COOCCURRENCE_EDGES = 1200

VALID_STRENGTHS = frozenset({"hard", "soft", "contrast", "related_method"})

SUBJECT_LABELS: dict[str, str] = {
    "math": "数学",
    "physics": "物理",
    "chemistry": "化学",
    "biology": "生物",
    "english": "英语",
    "chinese": "语文",
    "history": "历史",
    "geography": "地理",
    "politics": "思想政治",
    "morality": "道德与法治",
    "science": "科学",
    "ai_literacy": "人工智能素养",
    "library": "当前题库标签",
    "custom": "自定义学科",
}

_LOCK = threading.RLock()
_PACK_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


class KnowledgeGraphError(RuntimeError):
    def __init__(self, message: str, *, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _data_dir() -> Path:
    return plugins.plugin_user_data_dir(plugins.PLUGIN_KNOWLEDGE_GRAPH)


def _packs_dir() -> Path:
    return _data_dir() / "packs"


def _mappings_path() -> Path:
    return _data_dir() / "mappings.json"


def _custom_edges_path() -> Path:
    return _data_dir() / "custom_edges.json"


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{secrets.token_hex(6)}.tmp")
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    tmp.write_bytes(raw)
    os.replace(tmp, path)


def _norm_key(value: Any) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).strip().lower()
    text = re.sub(r"[\s·•\-—_（）()【】\[\]、，,。；;：:]+", "", text)
    return text


def _safe_pack_id(raw: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(raw or "").strip()).strip("-.")
    cleaned = cleaned[:64]
    if not cleaned or cleaned == LIBRARY_PACK_ID or ".." in cleaned:
        cleaned = f"pack-{secrets.token_hex(4)}"
    return cleaned


def _validate_pack_id_param(pack_id: str) -> str:
    pid = str(pack_id or "").strip()
    if pid == LIBRARY_PACK_ID:
        return LIBRARY_PACK_ID
    if not pid or not re.fullmatch(r"[a-zA-Z0-9._-]{1,64}", pid) or ".." in pid:
        raise KnowledgeGraphError("无效的知识图谱包编号。", status=400)
    return pid


def _subject_label(code: str) -> str:
    key = str(code or "math").strip().lower()
    return SUBJECT_LABELS.get(key, code or "其他")


def grade_label(grade: int | None, subject: str = "math") -> str:
    if grade is None:
        return "未分学段"
    if 1 <= grade <= 6:
        return f"小学 {grade} 年级"
    if 7 <= grade <= 9:
        return f"初中 {grade} 年级"
    if subject == "math":
        mapping = {10: "高中 必修一", 11: "高中 必修二", 12: "高中 选必一", 13: "高中 选必二", 14: "高中 选必三"}
        return mapping.get(grade, f"高中 第{grade}册")
    if 10 <= grade <= 16:
        return f"高中 册次{grade - 9}"
    return f"学段 {grade}"


def _load_json_file(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    if not path.is_file():
        return dict(default)
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(parsed, dict):
            return parsed
    except (OSError, ValueError):
        pass
    return dict(default)


def _load_mappings() -> dict[str, Any]:
    data = _load_json_file(_mappings_path(), {"schema_version": 1, "packs": {}})
    packs = data.get("packs")
    if not isinstance(packs, dict):
        data["packs"] = {}
    return data


def _save_mappings(data: dict[str, Any]) -> None:
    _atomic_write_json(_mappings_path(), data)


def _load_custom_edges() -> dict[str, Any]:
    data = _load_json_file(_custom_edges_path(), {"schema_version": 1, "packs": {}})
    packs = data.get("packs")
    if not isinstance(packs, dict):
        data["packs"] = {}
    return data


def _save_custom_edges(data: dict[str, Any]) -> None:
    _atomic_write_json(_custom_edges_path(), data)


def _normalize_topic(raw: dict[str, Any], index: int, *, default_subject: str = "math") -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    tid = str(raw.get("id") or "").strip()
    name = str(raw.get("name") or raw.get("title") or "").strip()
    if not tid and not name:
        return None
    if not tid:
        tid = f"topic_{index + 1}"
    if not name:
        name = tid
    subject_raw = raw.get("subject")
    subject = str(subject_raw).strip().lower() if subject_raw else default_subject
    grade_raw = raw.get("grade")
    grade: int | None = None
    if isinstance(grade_raw, int) and not isinstance(grade_raw, bool):
        grade = grade_raw
    elif isinstance(grade_raw, str) and grade_raw.strip().isdigit():
        grade = int(grade_raw.strip())

    criteria_raw = raw.get("mastery_criteria")
    mastery_criteria = (
        [str(item).strip() for item in criteria_raw if str(item).strip()][:12] if isinstance(criteria_raw, list) else []
    )

    aliases_raw = raw.get("aliases")
    aliases = (
        [str(item).strip() for item in aliases_raw if str(item).strip()][:12] if isinstance(aliases_raw, list) else []
    )

    diag_raw = raw.get("diagnostic_question")
    diagnostic_question: dict[str, str] | None = None
    if isinstance(diag_raw, dict):
        q_text = str(diag_raw.get("question") or "").strip()
        a_text = str(diag_raw.get("answer") or "").strip()
        if q_text:
            diagnostic_question = {"question": q_text, "answer": a_text}

    standards_raw = raw.get("standards")
    standards: list[dict[str, str]] = []
    if isinstance(standards_raw, list):
        for std in standards_raw[:12]:
            if isinstance(std, dict) and str(std.get("id") or "").strip():
                standards.append(
                    {
                        "id": str(std.get("id") or "").strip(),
                        "confidence": str(std.get("confidence") or "").strip(),
                        "note": str(std.get("note") or "").strip(),
                    }
                )
            elif isinstance(std, str) and std.strip():
                standards.append({"id": std.strip(), "confidence": "", "note": ""})

    return {
        "id": tid,
        "name": name[:160],
        "subject": subject or default_subject,
        "domain": str(raw.get("domain") or "").strip()[:80],
        "grade": grade,
        "semester": str(raw.get("semester") or "").strip()[:16],
        "chapter": str(raw.get("chapter") or "").strip()[:180],
        "type": str(raw.get("type") or "conceptual").strip()[:32],
        "description": str(raw.get("description") or "").strip()[:600],
        "mastery_criteria": mastery_criteria,
        "diagnostic_question": diagnostic_question,
        "standards": standards,
        "aliases": aliases,
        "root_reason": str(raw.get("root_reason") or "").strip()[:300],
    }


def _normalize_dep(raw: dict[str, Any], valid_ids: set[str]) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    topic_id = str(raw.get("topicId") or raw.get("target") or raw.get("to") or "").strip()
    prereq_id = str(raw.get("prerequisiteId") or raw.get("source") or raw.get("from") or "").strip()
    if not topic_id or not prereq_id or topic_id == prereq_id:
        return None
    if valid_ids and (topic_id not in valid_ids or prereq_id not in valid_ids):
        return None
    strength_raw = str(raw.get("strength") or raw.get("type") or "hard").strip().lower()
    strength = strength_raw if strength_raw in VALID_STRENGTHS else "hard"
    reason = str(raw.get("reason") or raw.get("note") or "").strip()[:400]
    return {"topicId": topic_id, "prerequisiteId": prereq_id, "strength": strength, "reason": reason}


def _normalize_standards_map(raw: Any) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    items: list[Any] = []
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, dict):
        for key, value in raw.items():
            if isinstance(value, dict):
                merged = dict(value)
                merged.setdefault("id", str(key))
                items.append(merged)
            elif isinstance(value, str):
                items.append({"id": str(key), "text": value})
    for item in items:
        if not isinstance(item, dict):
            continue
        sid = str(item.get("id") or "").strip()
        if not sid:
            continue
        text = str(item.get("text") or item.get("content") or item.get("description") or "").strip()
        if text:
            out[sid] = {
                "id": sid,
                "text": text[:600],
                "stage": str(item.get("stage") or item.get("domain") or "").strip()[:80],
            }
    return out


def _detect_cn_math_taxonomy(topics: list[dict[str, Any]], filename: str = "") -> bool:
    if "cn-math-taxonomy" in (filename or "").lower():
        return True
    sample_ids = [str(t.get("id") or "") for t in topics[:40]]
    return sum(1 for sid in sample_ids if re.match(r"^cn[mepcbhgzsa]_", sid)) >= 3


def _build_pack_payload(
    *,
    raw_topics: list[Any],
    raw_deps: list[Any],
    raw_standards: Any = None,
    name: str = "",
    description: str = "",
    pack_id: str = "",
    source_repo: str = "",
    license_name: str = "",
    attribution: str = "",
    version: str = "",
    editable: bool = False,
    filename: str = "",
) -> dict[str, Any]:
    if not isinstance(raw_topics, list):
        raise KnowledgeGraphError("topics 数据必须是 JSON 数组。")
    if len(raw_topics) > MAX_TOPICS_PER_PACK:
        raise KnowledgeGraphError(f"单包知识点数超过上限（{MAX_TOPICS_PER_PACK}）。")

    topics: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, item in enumerate(raw_topics):
        norm = _normalize_topic(item, idx)
        if norm is None or norm["id"] in seen_ids:
            continue
        seen_ids.add(norm["id"])
        topics.append(norm)

    if not topics and not editable:
        raise KnowledgeGraphError("未解析出任何有效知识点节点，请检查 topics.json 格式。")

    if not isinstance(raw_deps, list):
        raw_deps = []
    if len(raw_deps) > MAX_DEPS_PER_PACK:
        raw_deps = raw_deps[:MAX_DEPS_PER_PACK]

    deps: list[dict[str, Any]] = []
    seen_edges: set[tuple[str, str, str]] = set()
    for item in raw_deps:
        norm_dep = _normalize_dep(item, seen_ids)
        if norm_dep is None:
            continue
        sig = (norm_dep["prerequisiteId"], norm_dep["topicId"], norm_dep["strength"])
        if sig in seen_edges:
            continue
        seen_edges.add(sig)
        deps.append(norm_dep)

    is_cn_tax = _detect_cn_math_taxonomy(topics, filename)
    final_name = name.strip() or (
        "中小学课标知识图谱 (cn-math-taxonomy)"
        if is_cn_tax
        else (Path(filename).stem if filename else "导入的知识图谱")
    )
    final_id = _safe_pack_id(pack_id or ("cn-math-taxonomy" if is_cn_tax else f"pack-{secrets.token_hex(4)}"))
    final_repo = source_repo.strip() or (CN_MATH_TAXONOMY_URL if is_cn_tax else "")
    final_license = license_name.strip() or ("CC BY-NC 4.0" if is_cn_tax else "用户自定义")
    final_attr = attribution.strip() or (
        f"数据来源：{CN_MATH_TAXONOMY_REPO}（CC BY-NC 4.0，个人学习与非商业教学免费使用并署名）" if is_cn_tax else ""
    )
    final_desc = description.strip() or (
        "对齐国家课标与人教/统编教材的先修依赖图谱（由用户本地导入，不随安装包内置）。"
        if is_cn_tax
        else "用户导入或自建的本地知识图谱数据包。"
    )

    standards = _normalize_standards_map(raw_standards)
    subject_counts = Counter(t["subject"] for t in topics)

    return {
        "schema_version": 1,
        "id": final_id,
        "name": final_name[:120],
        "description": final_desc[:400],
        "source_repo": final_repo[:240],
        "license": final_license[:80],
        "attribution": final_attr[:300],
        "version": version.strip()[:64],
        "editable": bool(editable),
        "imported_at": _now_iso(),
        "topic_count": len(topics),
        "dependency_count": len(deps),
        "subjects": [
            {"code": code, "label": _subject_label(code), "count": count}
            for code, count in sorted(subject_counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ],
        "topics": topics,
        "dependencies": deps,
        "standards": standards,
    }


def _pack_file_path(pack_id: str) -> Path:
    pid = _validate_pack_id_param(pack_id)
    if pid == LIBRARY_PACK_ID:
        raise KnowledgeGraphError("内置题库图谱不是静态文件包。", status=400)
    return _packs_dir() / f"{pid}.json"


def _save_pack(pack: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        path = _pack_file_path(str(pack["id"]))
        _atomic_write_json(path, pack)
        _PACK_CACHE.pop(str(path), None)
        return pack


def _load_stored_pack(pack_id: str) -> dict[str, Any]:
    path = _pack_file_path(pack_id)
    if not path.is_file():
        raise KnowledgeGraphError("未找到指定的知识图谱包。", status=404)
    key = str(path)
    try:
        mtime = path.stat().st_mtime
    except OSError as exc:
        raise KnowledgeGraphError(f"读取知识图谱包失败：{exc}", status=500) from exc
    with _LOCK:
        cached = _PACK_CACHE.get(key)
        if cached and cached[0] == mtime:
            return cached[1]
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise KnowledgeGraphError(f"知识图谱包已损坏：{exc}", status=500) from exc
    if not isinstance(parsed, dict) or not isinstance(parsed.get("topics"), list):
        raise KnowledgeGraphError("知识图谱包结构无效。", status=500)
    with _LOCK:
        _PACK_CACHE[key] = (mtime, parsed)
    return parsed


def _build_library_snapshot() -> dict[str, Any]:
    """Read active formal tags, relations, and published question assignments once."""
    tags = list(
        LibraryTag.objects.filter(active=True, kind__in=(LibraryTag.Kind.KNOWLEDGE, LibraryTag.Kind.METHOD))
        .prefetch_related("groups")
        .order_by("kind", "name", "id")
    )
    tag_by_id: dict[str, dict[str, Any]] = {}
    tags_by_norm: dict[str, list[str]] = defaultdict(list)

    for tag in tags:
        tid = str(tag.id)
        groups = [g.name for g in tag.groups.all()]
        aliases = [str(a).strip() for a in (tag.aliases or []) if str(a).strip()]
        entry = {
            "id": tid,
            "name": tag.name,
            "kind": tag.kind,
            "description": tag.description or "",
            "color": tag.color or "",
            "aliases": aliases,
            "groups": groups,
            "question_ids": [],
            "question_count": 0,
        }
        tag_by_id[tid] = entry
        for candidate in [tag.name, *aliases]:
            nk = _norm_key(candidate)
            if nk and tid not in tags_by_norm[nk]:
                tags_by_norm[nk].append(tid)

    # Published question assignments (published only, newest first)
    pub_to_tags: dict[str, list[str]] = defaultdict(list)
    tag_to_pubs: dict[str, list[str]] = defaultdict(list)
    assignment_rows = (
        LibraryTagAssignment.objects.filter(
            publication__status=PublishedQuestion.Status.PUBLISHED,
            tag__active=True,
            tag__kind__in=(LibraryTag.Kind.KNOWLEDGE, LibraryTag.Kind.METHOD),
        )
        .order_by("-publication__published_at", "publication_id")
        .values_list("publication_id", "tag_id")
    )
    for pub_id, tag_id in assignment_rows:
        pid_str = str(pub_id)
        tid_str = str(tag_id)
        if tid_str not in tag_by_id:
            continue
        pub_to_tags[pid_str].append(tid_str)
        tag_to_pubs[tid_str].append(pid_str)

    for tid_str, pub_ids in tag_to_pubs.items():
        deduped = list(dict.fromkeys(pub_ids))
        tag_by_id[tid_str]["question_ids"] = deduped
        tag_by_id[tid_str]["question_count"] = len(deduped)

    # Formal tag relations
    relations = list(
        LibraryTagRelation.objects.filter(parent__active=True, child__active=True).values_list(
            "parent_id", "child_id", "relation_type"
        )
    )

    return {
        "tag_by_id": tag_by_id,
        "tags_by_norm": tags_by_norm,
        "pub_to_tags": pub_to_tags,
        "relations": [(str(p), str(c), str(rt)) for p, c, rt in relations],
    }


def _build_virtual_library_pack(lib: dict[str, Any]) -> dict[str, Any]:
    tag_by_id: dict[str, dict[str, Any]] = lib["tag_by_id"]
    topics: list[dict[str, Any]] = []
    for tid, info in tag_by_id.items():
        domain = "知识点" if info["kind"] == LibraryTag.Kind.KNOWLEDGE else "解题方法"
        chapter = info["groups"][0] if info["groups"] else domain
        topics.append(
            {
                "id": f"tag:{tid}",
                "name": info["name"],
                "subject": "library",
                "domain": domain,
                "grade": None,
                "semester": "",
                "chapter": chapter,
                "type": info["kind"],
                "description": info["description"],
                "mastery_criteria": [],
                "diagnostic_question": None,
                "standards": [],
                "aliases": info["aliases"],
                "root_reason": "",
                "tag_id": tid,
                "color": info["color"],
            }
        )

    deps: list[dict[str, Any]] = []
    seen_pairs: set[tuple[str, str, str]] = set()
    for parent_id, child_id, rel_type in lib["relations"]:
        if parent_id not in tag_by_id or child_id not in tag_by_id:
            continue
        if rel_type == LibraryTagRelation.Type.RELATED_METHOD:
            strength = "related_method"
            reason = "题库标签目录：关联解题方法"
        else:
            strength = "hard"
            reason = "题库标签目录：上下级知识归属"
        sig = (f"tag:{parent_id}", f"tag:{child_id}", strength)
        if sig in seen_pairs:
            continue
        seen_pairs.add(sig)
        deps.append(
            {"prerequisiteId": f"tag:{parent_id}", "topicId": f"tag:{child_id}", "strength": strength, "reason": reason}
        )

    return {
        "schema_version": 1,
        "id": LIBRARY_PACK_ID,
        "name": "当前题库自动图谱",
        "description": "零配置实时生成：整合你题库中的知识点层级、关联方法与综合题共现网络。",
        "source_repo": "",
        "license": "本机题库实时生成",
        "attribution": "",
        "version": "live",
        "editable": False,
        "is_virtual": True,
        "imported_at": "",
        "topic_count": len(topics),
        "dependency_count": len(deps),
        "subjects": [{"code": "library", "label": "当前题库标签", "count": len(topics)}],
        "topics": topics,
        "dependencies": deps,
        "standards": {},
    }


def _pack_custom_edges(pack_id: str) -> list[dict[str, Any]]:
    store = _load_custom_edges()
    rows = store.get("packs", {}).get(pack_id, [])
    return [dict(r) for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def _merged_edges_for_pack(pack: dict[str, Any]) -> list[dict[str, Any]]:
    pack_id = str(pack["id"])
    valid_ids = {str(t["id"]) for t in pack.get("topics", [])}
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()

    for dep in pack.get("dependencies", []):
        src = str(dep.get("prerequisiteId") or "")
        dst = str(dep.get("topicId") or "")
        strength = str(dep.get("strength") or "hard")
        if src not in valid_ids or dst not in valid_ids or src == dst:
            continue
        sig = (src, dst, strength)
        if sig in seen:
            continue
        seen.add(sig)
        out.append(
            {
                "prerequisiteId": src,
                "topicId": dst,
                "strength": strength,
                "reason": str(dep.get("reason") or ""),
                "editable": bool(pack.get("editable", False)),
                "custom_edge_id": str(dep.get("id") or ""),
            }
        )

    for c_edge in _pack_custom_edges(pack_id):
        src = str(c_edge.get("prerequisiteId") or "")
        dst = str(c_edge.get("topicId") or "")
        strength = str(c_edge.get("strength") or "hard")
        if src not in valid_ids or dst not in valid_ids or src == dst:
            continue
        sig = (src, dst, strength)
        if sig in seen:
            continue
        seen.add(sig)
        out.append(
            {
                "prerequisiteId": src,
                "topicId": dst,
                "strength": strength,
                "reason": str(c_edge.get("reason") or ""),
                "editable": True,
                "custom_edge_id": str(c_edge.get("id") or ""),
            }
        )
    return out


def _align_pack_to_library(pack: dict[str, Any], lib: dict[str, Any]) -> dict[str, Any]:
    """Map every topic in ``pack`` to matching formal LibraryTags and PublishedQuestions."""
    pack_id = str(pack["id"])
    tag_by_id: dict[str, dict[str, Any]] = lib["tag_by_id"]
    tags_by_norm: dict[str, list[str]] = lib["tags_by_norm"]

    mappings_store = _load_mappings()
    pack_map = mappings_store.get("packs", {}).get(pack_id, {})
    if not isinstance(pack_map, dict):
        pack_map = {}

    topic_bindings: dict[str, dict[str, Any]] = {}
    pub_to_topics: dict[str, set[str]] = defaultdict(set)

    for topic in pack.get("topics", []):
        tid = str(topic["id"])
        bound_tags: list[dict[str, Any]] = []
        seen_tids: set[str] = set()

        if pack_id == LIBRARY_PACK_ID:
            raw_tag_id = str(topic.get("tag_id") or "")
            if raw_tag_id in tag_by_id:
                seen_tids.add(raw_tag_id)
                bound_tags.append({"id": raw_tag_id, "name": tag_by_id[raw_tag_id]["name"], "source": "library"})
        else:
            raw_override = pack_map.get(tid)
            manual_ids: list[str] = []
            unlinked_ids: set[str] = set()
            if isinstance(raw_override, list):
                manual_ids = [str(x) for x in raw_override if str(x) in tag_by_id]
            elif isinstance(raw_override, dict):
                manual_ids = [str(x) for x in (raw_override.get("tag_ids") or []) if str(x) in tag_by_id]
                unlinked_ids = {str(x) for x in (raw_override.get("unlinked") or [])}

            for tag_id in manual_ids:
                if tag_id not in seen_tids:
                    seen_tids.add(tag_id)
                    bound_tags.append({"id": tag_id, "name": tag_by_id[tag_id]["name"], "source": "manual"})

            candidates = [str(topic.get("name") or ""), *(topic.get("aliases") or [])]
            for cand in candidates:
                nk = _norm_key(cand)
                if not nk:
                    continue
                for tag_id in tags_by_norm.get(nk, []):
                    if tag_id in unlinked_ids or tag_id in seen_tids:
                        continue
                    seen_tids.add(tag_id)
                    bound_tags.append({"id": tag_id, "name": tag_by_id[tag_id]["name"], "source": "auto"})

        qids_ordered: list[str] = []
        qids_seen: set[str] = set()
        for bt in bound_tags:
            for qid in tag_by_id[bt["id"]]["question_ids"]:
                if qid not in qids_seen:
                    qids_seen.add(qid)
                    qids_ordered.append(qid)
                pub_to_topics[qid].add(tid)

        topic_bindings[tid] = {"tags": bound_tags, "question_ids": qids_ordered, "question_count": len(qids_ordered)}

    # Compute cross-topic co-occurrence edges from real published questions
    pair_qids: dict[tuple[str, str], list[str]] = defaultdict(list)
    for qid, tids in pub_to_topics.items():
        if len(tids) < 2:
            continue
        sorted_tids = sorted(tids)
        # Guard against pathological questions with 30+ tags
        if len(sorted_tids) > 16:
            sorted_tids = sorted_tids[:16]
        for i in range(len(sorted_tids)):
            for j in range(i + 1, len(sorted_tids)):
                pair_qids[(sorted_tids[i], sorted_tids[j])].append(qid)

    cooccurrence_edges: list[dict[str, Any]] = []
    sorted_pairs = sorted(pair_qids.items(), key=lambda kv: (-len(kv[1]), kv[0]))[:MAX_COOCCURRENCE_EDGES]
    for (a, b), qids in sorted_pairs:
        cooccurrence_edges.append(
            {
                "source": a,
                "target": b,
                "strength": "cooccurrence",
                "weight": len(qids),
                "question_ids": qids[:60],
                "reason": f"题库中有 {len(qids)} 道综合题同时考查这两个知识点",
                "editable": False,
                "custom_edge_id": "",
            }
        )

    return {
        "bindings": topic_bindings,
        "cooccurrence_edges": cooccurrence_edges,
        "linked_question_count": len(pub_to_topics),
    }


def _load_pack_or_virtual(pack_id: str, lib: dict[str, Any]) -> dict[str, Any]:
    pid = _validate_pack_id_param(pack_id)
    if pid == LIBRARY_PACK_ID:
        return _build_virtual_library_pack(lib)
    return _load_stored_pack(pid)


def list_packs() -> dict[str, Any]:
    lib = _build_library_snapshot()
    packs_out: list[dict[str, Any]] = []

    packs_dir = _packs_dir()
    if packs_dir.is_dir():
        for path in sorted(packs_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                pack = _load_stored_pack(path.stem)
            except KnowledgeGraphError:
                continue
            packs_out.append(
                {
                    "id": pack["id"],
                    "name": pack["name"],
                    "description": pack.get("description", ""),
                    "source_repo": pack.get("source_repo", ""),
                    "license": pack.get("license", ""),
                    "attribution": pack.get("attribution", ""),
                    "version": pack.get("version", ""),
                    "editable": bool(pack.get("editable", False)),
                    "is_virtual": False,
                    "imported_at": pack.get("imported_at", ""),
                    "topic_count": len(pack.get("topics", [])),
                    "dependency_count": len(pack.get("dependencies", [])) + len(_pack_custom_edges(str(pack["id"]))),
                    "subjects": pack.get("subjects", []),
                }
            )

    virtual = _build_virtual_library_pack(lib)
    packs_out.append(
        {
            "id": virtual["id"],
            "name": virtual["name"],
            "description": virtual["description"],
            "source_repo": "",
            "license": virtual["license"],
            "attribution": "",
            "version": "live",
            "editable": False,
            "is_virtual": True,
            "imported_at": "",
            "topic_count": virtual["topic_count"],
            "dependency_count": virtual["dependency_count"] + len(_pack_custom_edges(LIBRARY_PACK_ID)),
            "subjects": virtual["subjects"],
        }
    )

    return {
        "ok": True,
        "packs": packs_out,
        "default_pack_id": packs_out[0]["id"],
        "library_tag_count": len(lib["tag_by_id"]),
    }


def _pack_index_payload(pack_id: str, *, subject: str = "") -> dict[str, Any]:
    lib = _build_library_snapshot()
    pack = _load_pack_or_virtual(pack_id, lib)
    align = _align_pack_to_library(pack, lib)
    bindings = align["bindings"]

    all_topics = pack.get("topics", [])
    subject_counts = Counter(str(t.get("subject") or "math") for t in all_topics)
    subjects_list = [
        {"code": code, "label": _subject_label(code), "count": count}
        for code, count in sorted(subject_counts.items(), key=lambda kv: (0 if kv[0] == "math" else 1, -kv[1], kv[0]))
    ]

    chosen_subject = subject.strip().lower()
    if not chosen_subject:
        chosen_subject = (
            "math" if "math" in subject_counts else (str(subjects_list[0]["code"]) if subjects_list else "all")
        )

    filtered_topics = (
        all_topics
        if chosen_subject == "all"
        else [t for t in all_topics if str(t.get("subject") or "") == chosen_subject]
    )

    domains: Counter[str] = Counter()
    grades: Counter[int] = Counter()
    compact_nodes: list[dict[str, Any]] = []
    matched_count = 0

    for t in filtered_topics:
        tid = str(t["id"])
        q_count = int(bindings.get(tid, {}).get("question_count", 0))
        if q_count > 0:
            matched_count += 1
        dom = str(t.get("domain") or "")
        if dom:
            domains[dom] += 1
        gr = t.get("grade")
        if isinstance(gr, int):
            grades[gr] += 1
        compact_nodes.append(
            {
                "id": tid,
                "name": t["name"],
                "subject": t["subject"],
                "domain": dom,
                "grade": gr,
                "grade_label": grade_label(gr, str(t["subject"])),
                "semester": t.get("semester", ""),
                "chapter": t.get("chapter", ""),
                "type": t.get("type", ""),
                "q_count": q_count,
            }
        )

    compact_nodes.sort(
        key=lambda item: (
            item["grade"] if isinstance(item["grade"], int) else 999,
            str(item.get("chapter") or ""),
            str(item.get("name") or ""),
        )
    )

    return {
        "ok": True,
        "pack": {
            "id": pack["id"],
            "name": pack["name"],
            "description": pack.get("description", ""),
            "source_repo": pack.get("source_repo", ""),
            "license": pack.get("license", ""),
            "attribution": pack.get("attribution", ""),
            "version": pack.get("version", ""),
            "editable": bool(pack.get("editable", False)),
            "is_virtual": bool(pack.get("is_virtual", False)),
        },
        "subject": chosen_subject,
        "subjects": subjects_list,
        "domains": [{"name": d, "count": c} for d, c in sorted(domains.items(), key=lambda kv: (-kv[1], kv[0]))],
        "grades": [
            {"grade": g, "label": grade_label(g, chosen_subject), "count": c}
            for g, c in sorted(grades.items(), key=lambda kv: kv[0])
        ],
        "stats": {
            "total_nodes": len(filtered_topics),
            "matched_nodes": matched_count,
            "linked_questions": align["linked_question_count"],
            "cooccurrence_edges": len(align["cooccurrence_edges"]),
        },
        "nodes": compact_nodes,
    }


def _collect_hard_spine(
    focus_id: str, prereqs_by_topic: dict[str, list[dict[str, Any]]], max_depth: int = 12
) -> list[str]:
    visited: list[str] = []
    seen = {focus_id}
    queue: deque[tuple[str, int]] = deque([(focus_id, 0)])
    while queue:
        curr, depth = queue.popleft()
        if depth >= max_depth:
            continue
        for edge in prereqs_by_topic.get(curr, []):
            if edge.get("strength") != "hard":
                continue
            src = str(edge["prerequisiteId"])
            if src not in seen:
                seen.add(src)
                visited.append(src)
                queue.append((src, depth + 1))
    return visited


def query_subgraph(
    pack_id: str,
    *,
    subject: str = "",
    mode: str = "focus",
    focus_id: str = "",
    up_depth: int = 2,
    down_depth: int = 1,
    include_soft: bool = True,
    include_cooccurrence: bool = True,
    only_with_questions: bool = False,
    grade: int | None = None,
    domain: str = "",
) -> dict[str, Any]:
    lib = _build_library_snapshot()
    pack = _load_pack_or_virtual(pack_id, lib)
    align = _align_pack_to_library(pack, lib)
    bindings = align["bindings"]
    co_edges = align["cooccurrence_edges"]

    all_topics = pack.get("topics", [])
    subject_clean = subject.strip().lower()
    if subject_clean and subject_clean != "all":
        scoped_topics = [t for t in all_topics if str(t.get("subject") or "") == subject_clean]
    else:
        scoped_topics = list(all_topics)

    topic_by_id = {str(t["id"]): t for t in scoped_topics}
    all_edges = _merged_edges_for_pack(pack)
    scoped_edges = [
        e
        for e in all_edges
        if e["prerequisiteId"] in topic_by_id
        and e["topicId"] in topic_by_id
        and (include_soft or e["strength"] != "soft")
    ]

    prereqs_by_topic: dict[str, list[dict[str, Any]]] = defaultdict(list)
    dependents_by_prereq: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in scoped_edges:
        prereqs_by_topic[e["topicId"]].append(e)
        dependents_by_prereq[e["prerequisiteId"]].append(e)

    scoped_co_edges = (
        [e for e in co_edges if e["source"] in topic_by_id and e["target"] in topic_by_id]
        if include_cooccurrence
        else []
    )
    co_neighbors: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for ce in scoped_co_edges:
        co_neighbors[ce["source"]].append(ce)
        co_neighbors[ce["target"]].append(ce)

    up_limit = max(0, min(int(up_depth), 6))
    down_limit = max(0, min(int(down_depth), 4))

    # Pick a sensible default focus node if requested focus_id is absent
    resolved_focus = focus_id.strip() if focus_id and focus_id.strip() in topic_by_id else ""
    if not resolved_focus and scoped_topics:
        # Prefer a node with both questions and prerequisites, or rich degree
        def _seed_score(t: dict[str, Any]) -> tuple[int, int, int]:
            tid = str(t["id"])
            qc = int(bindings.get(tid, {}).get("question_count", 0))
            deg = len(prereqs_by_topic.get(tid, [])) + len(dependents_by_prereq.get(tid, []))
            return (1 if qc > 0 else 0, min(deg, 12), qc)

        resolved_focus = str(max(scoped_topics, key=_seed_score)["id"])

    depth_map: dict[str, int] = {}
    selected_ids: set[str] = set()

    if mode == "overview" or not resolved_focus:
        candidates = scoped_topics
        if grade is not None:
            candidates = [t for t in candidates if t.get("grade") == grade]
        if domain.strip():
            candidates = [t for t in candidates if str(t.get("domain") or "") == domain.strip()]
        if only_with_questions:
            candidates = [t for t in candidates if int(bindings.get(str(t["id"]), {}).get("question_count", 0)) > 0]
        # Cap overview to keep SVG/Canvas silky smooth while preserving high-value hubs
        if len(candidates) > 90:
            candidates = sorted(
                candidates,
                key=lambda t: (
                    -int(bindings.get(str(t["id"]), {}).get("question_count", 0)),
                    -(len(prereqs_by_topic.get(str(t["id"]), [])) + len(dependents_by_prereq.get(str(t["id"]), []))),
                    str(t["id"]),
                ),
            )[:90]
        for t in candidates:
            tid = str(t["id"])
            selected_ids.add(tid)
            depth_map[tid] = int(t["grade"]) if isinstance(t.get("grade"), int) else 0
    else:
        selected_ids.add(resolved_focus)
        depth_map[resolved_focus] = 0

        # BFS upward (prerequisites -> negative depth)
        q_up: deque[tuple[str, int]] = deque([(resolved_focus, 0)])
        while q_up:
            curr, d = q_up.popleft()
            if d >= up_limit:
                continue
            for edge in prereqs_by_topic.get(curr, []):
                src = str(edge["prerequisiteId"])
                next_d = -(d + 1)
                if src not in depth_map or abs(next_d) < abs(depth_map[src]):
                    depth_map[src] = next_d
                    selected_ids.add(src)
                    q_up.append((src, d + 1))

        # BFS downward (dependents -> positive depth)
        q_down: deque[tuple[str, int]] = deque([(resolved_focus, 0)])
        while q_down:
            curr, d = q_down.popleft()
            if d >= down_limit:
                continue
            for edge in dependents_by_prereq.get(curr, []):
                dst = str(edge["topicId"])
                next_d = d + 1
                if dst not in depth_map:
                    depth_map[dst] = next_d
                    selected_ids.add(dst)
                    q_down.append((dst, d + 1))

        # Attach top direct co-occurring neighbors of the focus node (at depth 0 lateral)
        if include_cooccurrence:
            direct_co = sorted(co_neighbors.get(resolved_focus, []), key=lambda e: -int(e.get("weight", 0)))[:10]
            for ce in direct_co:
                other = ce["target"] if ce["source"] == resolved_focus else ce["source"]
                if other not in selected_ids:
                    selected_ids.add(other)
                    depth_map[other] = 0

        if only_with_questions:
            selected_ids = {
                tid
                for tid in selected_ids
                if tid == resolved_focus or int(bindings.get(tid, {}).get("question_count", 0)) > 0
            }

    hard_spine = _collect_hard_spine(resolved_focus, prereqs_by_topic) if resolved_focus else []
    hard_spine_set = set(hard_spine) | ({resolved_focus} if resolved_focus else set())

    nodes_out: list[dict[str, Any]] = []
    for tid in sorted(selected_ids, key=lambda x: (depth_map.get(x, 0), topic_by_id[x].get("grade") or 99, x)):
        t = topic_by_id[tid]
        bind = bindings.get(tid, {"tags": [], "question_ids": [], "question_count": 0})
        nodes_out.append(
            {
                "id": tid,
                "name": t["name"],
                "subject": t["subject"],
                "domain": t.get("domain", ""),
                "grade": t.get("grade"),
                "grade_label": grade_label(t.get("grade"), str(t["subject"])),
                "semester": t.get("semester", ""),
                "chapter": t.get("chapter", ""),
                "type": t.get("type", ""),
                "depth": depth_map.get(tid, 0),
                "question_count": bind["question_count"],
                "matched_tags": bind["tags"],
                "is_focus": tid == resolved_focus,
                "on_hard_spine": tid in hard_spine_set,
                "prereq_count": len(prereqs_by_topic.get(tid, [])),
                "dependent_count": len(dependents_by_prereq.get(tid, [])),
            }
        )

    edges_out: list[dict[str, Any]] = []
    for e in scoped_edges:
        if e["prerequisiteId"] in selected_ids and e["topicId"] in selected_ids:
            edges_out.append(
                {
                    "source": e["prerequisiteId"],
                    "target": e["topicId"],
                    "strength": e["strength"],
                    "reason": e["reason"],
                    "weight": 1,
                    "question_ids": [],
                    "editable": bool(e.get("editable", False)),
                    "custom_edge_id": str(e.get("custom_edge_id") or ""),
                    "on_hard_spine": (
                        e["strength"] == "hard"
                        and e["prerequisiteId"] in hard_spine_set
                        and e["topicId"] in hard_spine_set
                    ),
                }
            )

    for ce in scoped_co_edges:
        if ce["source"] in selected_ids and ce["target"] in selected_ids:
            edges_out.append(
                {
                    "source": ce["source"],
                    "target": ce["target"],
                    "strength": "cooccurrence",
                    "reason": ce["reason"],
                    "weight": ce["weight"],
                    "question_ids": ce["question_ids"],
                    "editable": False,
                    "custom_edge_id": "",
                    "on_hard_spine": False,
                }
            )

    return {
        "ok": True,
        "pack_id": pack["id"],
        "mode": mode,
        "focus_id": resolved_focus,
        "hard_spine_ids": [resolved_focus, *hard_spine] if resolved_focus else [],
        "nodes": nodes_out,
        "edges": edges_out,
        "stats": {
            "total_nodes": len(scoped_topics),
            "visible_nodes": len(nodes_out),
            "visible_edges": len(edges_out),
            "linked_questions": align["linked_question_count"],
        },
    }


def _question_card_briefs(question_ids: list[str], limit: int = 40) -> list[dict[str, Any]]:
    if not question_ids:
        return []
    wanted = question_ids[:limit]
    qs = PublishedQuestion.objects.filter(id__in=wanted, status=PublishedQuestion.Status.PUBLISHED).only(
        "id", "source_filename", "number", "question_type", "content", "display_name", "tags_text", "published_at"
    )
    by_id: dict[str, PublishedQuestion] = {str(q.id): q for q in qs}
    out: list[dict[str, Any]] = []
    for qid in wanted:
        q = by_id.get(qid)
        if q is None:
            continue
        content = q.content if isinstance(q.content, dict) else {}
        stem = str(content.get("stem") or "").strip()
        preview = re.sub(r"\s+", " ", stem)[:160]
        tags = [t for t in str(q.tags_text or "").split("|") if t]
        out.append(
            {
                "id": qid,
                "number": q.number,
                "source_filename": q.source_filename,
                "display_name": q.display_name or "",
                "question_type": q.question_type,
                "stem_preview": preview or "（原图题或无文字题干）",
                "tags": tags,
                "has_answer": bool(str(content.get("answer") or "").strip()),
            }
        )
    return out


def get_node_detail(pack_id: str, topic_id: str) -> dict[str, Any]:
    lib = _build_library_snapshot()
    pack = _load_pack_or_virtual(pack_id, lib)
    align = _align_pack_to_library(pack, lib)
    bindings = align["bindings"]
    co_edges = align["cooccurrence_edges"]

    topic_by_id = {str(t["id"]): t for t in pack.get("topics", [])}
    target_id = str(topic_id or "").strip()
    topic = topic_by_id.get(target_id)
    if topic is None:
        raise KnowledgeGraphError("未找到该知识点节点。", status=404)

    all_edges = _merged_edges_for_pack(pack)
    prereqs_by_topic: dict[str, list[dict[str, Any]]] = defaultdict(list)
    dependents_by_prereq: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in all_edges:
        prereqs_by_topic[e["topicId"]].append(e)
        dependents_by_prereq[e["prerequisiteId"]].append(e)

    def _edge_neighbor_item(edge: dict[str, Any], neighbor_id: str) -> dict[str, Any]:
        nb = topic_by_id[neighbor_id]
        return {
            "id": neighbor_id,
            "name": nb["name"],
            "subject": nb["subject"],
            "grade": nb.get("grade"),
            "grade_label": grade_label(nb.get("grade"), str(nb["subject"])),
            "chapter": nb.get("chapter", ""),
            "strength": edge["strength"],
            "reason": edge["reason"],
            "editable": bool(edge.get("editable", False)),
            "custom_edge_id": str(edge.get("custom_edge_id") or ""),
            "question_count": int(bindings.get(neighbor_id, {}).get("question_count", 0)),
        }

    prerequisites = [
        _edge_neighbor_item(e, e["prerequisiteId"])
        for e in prereqs_by_topic.get(target_id, [])
        if e["prerequisiteId"] in topic_by_id
    ]
    dependents = [
        _edge_neighbor_item(e, e["topicId"])
        for e in dependents_by_prereq.get(target_id, [])
        if e["topicId"] in topic_by_id
    ]

    co_items: list[dict[str, Any]] = []
    for ce in co_edges:
        if ce["source"] == target_id or ce["target"] == target_id:
            other_id = ce["target"] if ce["source"] == target_id else ce["source"]
            if other_id not in topic_by_id:
                continue
            nb = topic_by_id[other_id]
            co_items.append(
                {
                    "id": other_id,
                    "name": nb["name"],
                    "weight": ce["weight"],
                    "question_ids": ce["question_ids"],
                    "reason": ce["reason"],
                }
            )
    co_items.sort(key=lambda item: (-int(item["weight"]), item["name"]))

    hard_spine = _collect_hard_spine(target_id, prereqs_by_topic)
    chain_qids: list[str] = []
    seen_q: set[str] = set()
    for chain_tid in [target_id, *hard_spine]:
        for qid in bindings.get(chain_tid, {}).get("question_ids", []):
            if qid not in seen_q:
                seen_q.add(qid)
                chain_qids.append(qid)

    bind = bindings.get(target_id, {"tags": [], "question_ids": [], "question_count": 0})
    standards_map = pack.get("standards") if isinstance(pack.get("standards"), dict) else {}
    resolved_standards: list[dict[str, str]] = []
    for std in topic.get("standards") or []:
        sid = str(std.get("id") or "")
        info = standards_map.get(sid) if isinstance(standards_map, dict) else None
        resolved_standards.append(
            {
                "id": sid,
                "confidence": str(std.get("confidence") or ""),
                "note": str(std.get("note") or ""),
                "text": str(info.get("text") or "") if isinstance(info, dict) else "",
            }
        )

    # Available library tags for quick binding selector
    available_tags = [
        {"id": info["id"], "name": info["name"], "kind": info["kind"], "question_count": info["question_count"]}
        for info in lib["tag_by_id"].values()
    ]

    return {
        "ok": True,
        "pack_id": pack["id"],
        "editable": bool(pack.get("editable", False)),
        "is_virtual": bool(pack.get("is_virtual", False)),
        "topic": {
            **topic,
            "grade_label": grade_label(topic.get("grade"), str(topic["subject"])),
            "standards_resolved": resolved_standards,
        },
        "prerequisites": prerequisites,
        "dependents": dependents,
        "cooccurrences": co_items[:20],
        "hard_spine_nodes": [
            {
                "id": cid,
                "name": topic_by_id[cid]["name"],
                "grade_label": grade_label(topic_by_id[cid].get("grade"), str(topic_by_id[cid]["subject"])),
                "question_count": int(bindings.get(cid, {}).get("question_count", 0)),
            }
            for cid in hard_spine
            if cid in topic_by_id
        ],
        "bound_tags": bind["tags"],
        "question_ids": bind["question_ids"],
        "question_count": bind["question_count"],
        "chain_question_ids": chain_qids,
        "questions": _question_card_briefs(bind["question_ids"], limit=30),
        "available_tags": available_tags,
    }


def update_node_tag_mapping(pack_id: str, topic_id: str, *, tag_id: str, action: str) -> dict[str, Any]:
    pid = _validate_pack_id_param(pack_id)
    if pid == LIBRARY_PACK_ID:
        raise KnowledgeGraphError("当前题库自动图谱直接对应原标签，无需额外绑定。", status=400)
    pack = _load_stored_pack(pid)
    valid_ids = {str(t["id"]) for t in pack.get("topics", [])}
    tid = str(topic_id or "").strip()
    if tid not in valid_ids:
        raise KnowledgeGraphError("未找到目标知识点。", status=404)
    tag_str = str(tag_id or "").strip()
    if not LibraryTag.objects.filter(id=tag_str, active=True).exists():
        raise KnowledgeGraphError("未找到对应的题库标签。", status=404)

    with _LOCK:
        store = _load_mappings()
        packs_map = store.setdefault("packs", {})
        pmap = packs_map.setdefault(pid, {})
        current = pmap.get(tid)
        if isinstance(current, list):
            tag_ids = [str(x) for x in current]
            unlinked: list[str] = []
        elif isinstance(current, dict):
            tag_ids = [str(x) for x in (current.get("tag_ids") or [])]
            unlinked = [str(x) for x in (current.get("unlinked") or [])]
        else:
            tag_ids = []
            unlinked = []

        if action == "bind":
            if tag_str not in tag_ids:
                tag_ids.append(tag_str)
            unlinked = [u for u in unlinked if u != tag_str]
        elif action == "unbind":
            tag_ids = [x for x in tag_ids if x != tag_str]
            if tag_str not in unlinked:
                unlinked.append(tag_str)
        else:
            raise KnowledgeGraphError("action 只能是 bind 或 unbind。", status=400)

        pmap[tid] = {"tag_ids": tag_ids, "unlinked": unlinked}
        _save_mappings(store)

    return get_node_detail(pid, tid)


def add_custom_edge(
    pack_id: str, *, prerequisite_id: str, topic_id: str, strength: str = "hard", reason: str = ""
) -> dict[str, Any]:
    pid = _validate_pack_id_param(pack_id)
    lib = _build_library_snapshot()
    pack = _load_pack_or_virtual(pid, lib)
    valid_ids = {str(t["id"]) for t in pack.get("topics", [])}
    src = str(prerequisite_id or "").strip()
    dst = str(topic_id or "").strip()
    if not src or not dst or src == dst:
        raise KnowledgeGraphError("先修点与目标点不能为空且不能相同。")
    if src not in valid_ids or dst not in valid_ids:
        raise KnowledgeGraphError("所选知识点不在当前图谱包中。", status=404)
    st = str(strength or "hard").strip().lower()
    if st not in VALID_STRENGTHS:
        raise KnowledgeGraphError("关系类型必须是 hard、soft、contrast 或 related_method。")

    edge_obj = {
        "id": f"ce_{secrets.token_hex(6)}",
        "prerequisiteId": src,
        "topicId": dst,
        "strength": st,
        "reason": str(reason or "").strip()[:400],
        "created_at": _now_iso(),
    }

    with _LOCK:
        if pack.get("editable") and pid != LIBRARY_PACK_ID:
            deps = list(pack.get("dependencies", []))
            if any(
                d.get("prerequisiteId") == src and d.get("topicId") == dst and d.get("strength") == st for d in deps
            ):
                raise KnowledgeGraphError("这条关系边已存在。")
            deps.append(edge_obj)
            pack["dependencies"] = deps
            pack["dependency_count"] = len(deps)
            _save_pack(pack)
        else:
            store = _load_custom_edges()
            pmap = store.setdefault("packs", {})
            rows = list(pmap.get(pid) or [])
            if any(
                r.get("prerequisiteId") == src and r.get("topicId") == dst and r.get("strength") == st for r in rows
            ):
                raise KnowledgeGraphError("这条自定义关系边已存在。")
            rows.append(edge_obj)
            pmap[pid] = rows
            _save_custom_edges(store)

    return {"ok": True, "edge": edge_obj}


def delete_custom_edge(pack_id: str, edge_id: str) -> dict[str, Any]:
    pid = _validate_pack_id_param(pack_id)
    eid = str(edge_id or "").strip()
    if not eid:
        raise KnowledgeGraphError("请提供关系边 ID。")

    removed = False
    with _LOCK:
        if pid != LIBRARY_PACK_ID:
            pack = _load_stored_pack(pid)
            if pack.get("editable"):
                before = len(pack.get("dependencies", []))
                pack["dependencies"] = [d for d in pack.get("dependencies", []) if str(d.get("id") or "") != eid]
                if len(pack["dependencies"]) < before:
                    pack["dependency_count"] = len(pack["dependencies"])
                    _save_pack(pack)
                    removed = True
        if not removed:
            store = _load_custom_edges()
            rows = list(store.get("packs", {}).get(pid) or [])
            kept = [r for r in rows if str(r.get("id") or "") != eid]
            if len(kept) < len(rows):
                store.setdefault("packs", {})[pid] = kept
                _save_custom_edges(store)
                removed = True

    if not removed:
        raise KnowledgeGraphError("未找到可删除的自定义关系边。", status=404)
    return {"ok": True, "deleted": eid}


def create_custom_pack(*, name: str, description: str = "", subject: str = "custom") -> dict[str, Any]:
    clean_name = str(name or "").strip()
    if not clean_name:
        raise KnowledgeGraphError("请输入自定义知识图谱名称。")
    subj = re.sub(r"[^a-zA-Z0-9_-]+", "", str(subject or "custom").strip().lower()) or "custom"
    pack = _build_pack_payload(
        raw_topics=[],
        raw_deps=[],
        name=clean_name,
        description=str(description or "").strip() or "用户自建的可编辑知识图谱。",
        pack_id=f"custom-{secrets.token_hex(4)}",
        license_name="用户自建",
        editable=True,
    )
    pack["subjects"] = [{"code": subj, "label": _subject_label(subj), "count": 0}]
    pack["default_subject"] = subj
    _save_pack(pack)
    return {"ok": True, "pack": pack}


def add_custom_node(
    pack_id: str,
    *,
    name: str,
    subject: str = "custom",
    domain: str = "",
    chapter: str = "",
    description: str = "",
    mastery_criteria: list[str] | None = None,
) -> dict[str, Any]:
    pid = _validate_pack_id_param(pack_id)
    if pid == LIBRARY_PACK_ID:
        raise KnowledgeGraphError("内置题库图谱请直接在「标签管理中心」新增标签。", status=400)
    pack = _load_stored_pack(pid)
    if not pack.get("editable"):
        raise KnowledgeGraphError("导入的标准数据包为只读，如需新增知识点请先新建一个自定义图谱包。", status=400)
    clean_name = str(name or "").strip()
    if not clean_name:
        raise KnowledgeGraphError("知识点名称不能为空。")

    node_id = f"node_{secrets.token_hex(4)}"
    subj = str(subject or pack.get("default_subject") or "custom").strip().lower() or "custom"
    node = _normalize_topic(
        {
            "id": node_id,
            "name": clean_name,
            "subject": subj,
            "domain": domain,
            "chapter": chapter,
            "description": description,
            "mastery_criteria": mastery_criteria or [],
        },
        len(pack.get("topics", [])),
        default_subject=subj,
    )
    assert node is not None
    with _LOCK:
        topics = list(pack.get("topics", []))
        topics.append(node)
        pack["topics"] = topics
        pack["topic_count"] = len(topics)
        counts = Counter(t["subject"] for t in topics)
        pack["subjects"] = [
            {"code": c, "label": _subject_label(c), "count": n}
            for c, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
        ]
        _save_pack(pack)
    return {"ok": True, "node": node}


def delete_pack(pack_id: str) -> dict[str, Any]:
    pid = _validate_pack_id_param(pack_id)
    if pid == LIBRARY_PACK_ID:
        raise KnowledgeGraphError("内置题库图谱不可删除。", status=400)
    path = _pack_file_path(pid)
    if not path.is_file():
        raise KnowledgeGraphError("未找到要删除的知识图谱包。", status=404)
    with _LOCK:
        path.unlink()
        _PACK_CACHE.pop(str(path), None)
        mappings = _load_mappings()
        if pid in mappings.get("packs", {}):
            del mappings["packs"][pid]
            _save_mappings(mappings)
        cedges = _load_custom_edges()
        if pid in cedges.get("packs", {}):
            del cedges["packs"][pid]
            _save_custom_edges(cedges)
    return {"ok": True, "deleted": pid}


def _extract_json_from_zip(archive_bytes: bytes, filename: str = "") -> tuple[list[Any], list[Any], Any, str]:
    if not archive_bytes:
        raise KnowledgeGraphError("上传的压缩包为空。")
    if len(archive_bytes) > MAX_IMPORT_BYTES:
        raise KnowledgeGraphError("压缩包体积超过安全上限（64 MB）。", status=413)
    try:
        zf = zipfile.ZipFile(io.BytesIO(archive_bytes))
    except zipfile.BadZipFile as exc:
        raise KnowledgeGraphError("不是有效的 .zip 压缩包。") from exc

    with zf:
        infos = [info for info in zf.infolist() if not info.is_dir()]
        if not infos:
            raise KnowledgeGraphError("压缩包内没有任何文件。")
        if len(infos) > MAX_IMPORT_ZIP_ENTRIES:
            raise KnowledgeGraphError("压缩包文件数过多，已拒绝导入。")

        total_uncompressed = 0
        safe_entries: list[tuple[zipfile.ZipInfo, str]] = []
        for info in infos:
            raw_name = info.filename.replace("\\", "/").lstrip("/")
            parts = [p for p in raw_name.split("/") if p and p != "."]
            if not parts or any(p == ".." for p in parts) or ":" in parts[0]:
                raise KnowledgeGraphError("压缩包包含非法路径，已拒绝导入。")
            total_uncompressed += int(info.file_size)
            if total_uncompressed > MAX_IMPORT_UNCOMPRESSED_BYTES:
                raise KnowledgeGraphError("压缩包解压体积超过安全上限（180 MB）。", status=413)
            safe_entries.append((info, "/".join(parts)))

        def _pick(target_name: str) -> zipfile.ZipInfo | None:
            matches = [
                (info, rel)
                for info, rel in safe_entries
                if rel.lower().endswith(f"/{target_name}") or rel.lower() == target_name
            ]
            if not matches:
                return None
            # Prefer data/<target_name> or shortest path
            matches.sort(key=lambda item: (0 if f"data/{target_name}" in item[1].lower() else 1, len(item[1])))
            return matches[0][0]

        topics_info = _pick("topics.json")
        if topics_info is None:
            # Fallback: look for a single unified .json file containing topics
            json_entries = [(info, rel) for info, rel in safe_entries if rel.lower().endswith(".json")]
            if len(json_entries) == 1:
                parsed = json.loads(zf.read(json_entries[0][0]).decode("utf-8"))
                if isinstance(parsed, dict) and isinstance(parsed.get("topics"), list):
                    raw_deps_val = parsed.get("dependencies")
                    deps_list: list[Any] = raw_deps_val if isinstance(raw_deps_val, list) else []
                    return (parsed["topics"], deps_list, parsed.get("standards"), str(parsed.get("version") or ""))
            raise KnowledgeGraphError("压缩包中未找到 topics.json，请确认上传的是标准知识图谱数据包。")

        try:
            raw_topics_parsed = json.loads(zf.read(topics_info).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise KnowledgeGraphError(f"topics.json 无法解析：{exc}") from exc

        raw_topics = raw_topics_parsed.get("topics", []) if isinstance(raw_topics_parsed, dict) else raw_topics_parsed
        raw_deps: list[Any] = []
        deps_info = _pick("dependencies.json")
        if deps_info is not None:
            try:
                parsed_deps = json.loads(zf.read(deps_info).decode("utf-8"))
                raw_deps = parsed_deps.get("dependencies", []) if isinstance(parsed_deps, dict) else parsed_deps
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise KnowledgeGraphError(f"dependencies.json 无法解析：{exc}") from exc

        raw_standards: Any = None
        std_info = _pick("cn-curriculum-standards.json")
        if std_info is not None:
            try:
                raw_standards = json.loads(zf.read(std_info).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raw_standards = None

        ver_match = re.search(r"v\d{4}[.\-]\d{2}[.\-]\d{2}", filename or "")
        version = ver_match.group(0) if ver_match else ""
        return raw_topics, raw_deps, raw_standards, version


def import_pack_from_bytes(
    *, primary_bytes: bytes, primary_filename: str, deps_bytes: bytes | None = None, name: str = ""
) -> dict[str, Any]:
    if not primary_bytes:
        raise KnowledgeGraphError("上传文件内容为空。")
    if len(primary_bytes) > MAX_IMPORT_BYTES:
        raise KnowledgeGraphError("文件体积超过安全上限（64 MB）。", status=413)

    lower_name = (primary_filename or "").lower()
    if lower_name.endswith(".zip") or primary_bytes[:4] == b"PK\x03\x04":
        raw_topics, raw_deps, raw_standards, version = _extract_json_from_zip(primary_bytes, primary_filename)
        pack = _build_pack_payload(
            raw_topics=raw_topics,
            raw_deps=raw_deps,
            raw_standards=raw_standards,
            name=name,
            version=version,
            filename=primary_filename,
        )
    else:
        try:
            parsed = json.loads(primary_bytes.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise KnowledgeGraphError(f"无法解析 JSON 文件：{exc}") from exc

        if isinstance(parsed, dict) and isinstance(parsed.get("topics"), list):
            raw_topics = parsed["topics"]
            raw_deps_val = parsed.get("dependencies")
            raw_deps = raw_deps_val if isinstance(raw_deps_val, list) else []
            raw_standards = parsed.get("standards")
            raw_meta = parsed.get("meta")
            meta: dict[str, Any] = raw_meta if isinstance(raw_meta, dict) else parsed
            pack = _build_pack_payload(
                raw_topics=raw_topics,
                raw_deps=raw_deps,
                raw_standards=raw_standards,
                name=name or str(meta.get("name") or ""),
                description=str(meta.get("description") or ""),
                source_repo=str(meta.get("source_repo") or ""),
                license_name=str(meta.get("license") or ""),
                attribution=str(meta.get("attribution") or ""),
                version=str(meta.get("version") or ""),
                editable=bool(meta.get("editable", False)),
                filename=primary_filename,
            )
        elif isinstance(parsed, list):
            raw_deps = []
            if deps_bytes:
                try:
                    dp = json.loads(deps_bytes.decode("utf-8"))
                    raw_deps = dp.get("dependencies", []) if isinstance(dp, dict) else dp
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    raise KnowledgeGraphError(f"dependencies.json 无法解析：{exc}") from exc
            pack = _build_pack_payload(raw_topics=parsed, raw_deps=raw_deps, name=name, filename=primary_filename)
        else:
            raise KnowledgeGraphError("JSON 需为 topics 数组，或包含 topics/dependencies 字段的对象。")

    _save_pack(pack)
    return {
        "ok": True,
        "pack": {
            "id": pack["id"],
            "name": pack["name"],
            "version": pack["version"],
            "license": pack["license"],
            "topic_count": pack["topic_count"],
            "dependency_count": pack["dependency_count"],
            "subjects": pack["subjects"],
        },
    }


def _http_get_bytes(url: str, *, accept: str = "*/*", timeout: float = 30.0) -> bytes:
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in ALLOWED_REMOTE_HOSTS:
        raise KnowledgeGraphError(f"不允许从不受信任的主机下载：{host or url}", status=400)
    req = urllib.request.Request(url, headers={"User-Agent": "TiYouJu-KnowledgeGraph/1", "Accept": accept})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            final_host = (urllib.parse.urlparse(resp.geturl()).hostname or "").lower()
            if final_host not in ALLOWED_REMOTE_HOSTS:
                raise KnowledgeGraphError(f"下载重定向至不受信任主机：{final_host}", status=400)
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_IMPORT_BYTES:
                    raise KnowledgeGraphError("远程数据包体积超过 64 MB 安全上限。", status=413)
                chunks.append(chunk)
            return b"".join(chunks)
    except urllib.error.URLError as exc:
        raise KnowledgeGraphError(
            f"无法连接 GitHub 下载数据包，请检查网络或手动下载 zip 后拖入导入：{exc}", status=502
        ) from exc
    except TimeoutError as exc:
        raise KnowledgeGraphError("下载超时，请稍后重试或手动下载 zip 后拖入导入。", status=504) from exc


def fetch_cn_math_taxonomy_pack(*, acknowledge_non_commercial: bool) -> dict[str, Any]:
    """Download the official cn-math-taxonomy dataset directly from GitHub on explicit user request."""
    if not acknowledge_non_commercial:
        raise KnowledgeGraphError(
            "cn-math-taxonomy 数据集采用 CC BY-NC 4.0 协议，仅限个人学习与非商业教学使用；请先勾选协议确认后再导入。",
            status=400,
        )

    zip_url = ""
    zip_name = "cn-math-taxonomy-data.zip"
    release_tag = ""
    try:
        meta_raw = _http_get_bytes(CN_MATH_TAXONOMY_API_LATEST, accept="application/vnd.github+json", timeout=15.0)
        release = json.loads(meta_raw.decode("utf-8"))
        if isinstance(release, dict):
            release_tag = str(release.get("tag_name") or "").strip()
            for asset in release.get("assets") or []:
                if not isinstance(asset, dict):
                    continue
                aname = str(asset.get("name") or "")
                aurl = str(asset.get("browser_download_url") or "")
                if aname.lower().endswith(".zip") and aurl:
                    zip_url = aurl
                    zip_name = aname
                    break
    except (KnowledgeGraphError, ValueError):
        zip_url = ""

    if zip_url:
        archive_bytes = _http_get_bytes(zip_url, timeout=45.0)
        raw_topics, raw_deps, raw_standards, detected_ver = _extract_json_from_zip(archive_bytes, zip_name)
        pack = _build_pack_payload(
            raw_topics=raw_topics,
            raw_deps=raw_deps,
            raw_standards=raw_standards,
            name="中小学课标知识图谱 (cn-math-taxonomy)",
            pack_id="cn-math-taxonomy",
            source_repo=CN_MATH_TAXONOMY_URL,
            license_name="CC BY-NC 4.0",
            attribution=f"数据来源：{CN_MATH_TAXONOMY_REPO}（CC BY-NC 4.0，个人学习与非商业教学免费使用并署名）",
            version=release_tag or detected_ver,
            filename=zip_name,
        )
    else:
        topics_raw = json.loads(
            _http_get_bytes(f"{CN_MATH_TAXONOMY_RAW_BASE}/data/topics.json", timeout=35.0).decode("utf-8")
        )
        deps_raw = json.loads(
            _http_get_bytes(f"{CN_MATH_TAXONOMY_RAW_BASE}/data/dependencies.json", timeout=35.0).decode("utf-8")
        )
        std_raw: Any = None
        try:
            std_raw = json.loads(
                _http_get_bytes(f"{CN_MATH_TAXONOMY_RAW_BASE}/data/cn-curriculum-standards.json", timeout=20.0).decode(
                    "utf-8"
                )
            )
        except (KnowledgeGraphError, ValueError):
            std_raw = None
        pack = _build_pack_payload(
            raw_topics=topics_raw,
            raw_deps=deps_raw,
            raw_standards=std_raw,
            name="中小学课标知识图谱 (cn-math-taxonomy)",
            pack_id="cn-math-taxonomy",
            source_repo=CN_MATH_TAXONOMY_URL,
            license_name="CC BY-NC 4.0",
            attribution=f"数据来源：{CN_MATH_TAXONOMY_REPO}（CC BY-NC 4.0，个人学习与非商业教学免费使用并署名）",
            version=release_tag or "main",
            filename="cn-math-taxonomy.json",
        )

    _save_pack(pack)
    return {
        "ok": True,
        "pack": {
            "id": pack["id"],
            "name": pack["name"],
            "version": pack["version"],
            "license": pack["license"],
            "topic_count": pack["topic_count"],
            "dependency_count": pack["dependency_count"],
            "subjects": pack["subjects"],
        },
    }


def export_pack_json(pack_id: str) -> tuple[str, bytes]:
    lib = _build_library_snapshot()
    pack = _load_pack_or_virtual(pack_id, lib)
    exported = {
        "schema_version": 1,
        "name": pack["name"],
        "description": pack.get("description", ""),
        "source_repo": pack.get("source_repo", ""),
        "license": pack.get("license", ""),
        "attribution": pack.get("attribution", ""),
        "version": pack.get("version", ""),
        "exported_at": _now_iso(),
        "topics": pack.get("topics", []),
        "dependencies": _merged_edges_for_pack(pack),
    }
    filename = f"{_safe_pack_id(str(pack['id']))}.knowledge-graph.json"
    return filename, json.dumps(exported, ensure_ascii=False, indent=2).encode("utf-8")
