"""资料阅读器（tiyouju-reader）核心服务：无损独立图层批注 + 本地题库双向联动。

设计铁律：
1. 原资料绝对只读：永不修改 Paper.source_path / render_path、sha256、Question 题面或审批哈希。
2. 独立按页持久化：所有图层定义、书签、阅读进度与逐页批注落在
   ``DATA_ROOT/plugins/tiyouju-reader/data/docs/<paper_id>/``，天然随整库备份带走，
   单页修改仅原子写该页 JSON，300 页教辅也能毫秒落盘。
3. 坐标系统一：所有笔迹、文字框与答案遮罩统一采用页面归一化 0–1000 坐标，与
   ``Question.regions`` 严丝合缝，缩放不漂移、点击命中零换算。
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re
import secrets
import threading
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from django.db.models import Count, Max, Q
from django.shortcuts import get_object_or_404

from . import (
    imaging,
    library,
    library_solutions,
    library_whiteboard,
    plugins,
    qtypes,
    question_annotations,
    question_layout,
)
from .models import (
    LibraryTagAssignment,
    Paper,
    PublishedQuestion,
    Question,
    QuestionGroup,
    QuestionRelation,
    WhiteboardBoard,
)

_LOCK = threading.RLock()

MAX_LAYERS = 12
MAX_BOOKMARKS = 200
MAX_STROKES_PER_PAGE = 1500
MAX_POINTS_PER_STROKE = 2400
MAX_TEXTS_PER_PAGE = 200
MAX_MASKS_PER_PAGE = 200
MAX_TEXT_CHARS = 2000
MAX_LABEL_CHARS = 80

VALID_NIBS = frozenset({"fountain", "ballpoint", "marker", "highlighter"})
VALID_TINTS = frozenset({"original", "warm", "dark"})
VALID_MASK_STYLES = frozenset({"frost", "solid", "paper"})
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class ReaderError(RuntimeError):
    def __init__(self, message: str, *, status: int = 400) -> None:
        super().__init__(message)
        self.status = status


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _data_dir() -> Path:
    return plugins.plugin_user_data_dir(plugins.PLUGIN_READER)


def _doc_dir(paper_id: Any) -> Path:
    root = _data_dir().resolve()
    folder = root / "docs" / str(paper_id)
    if any(part.is_symlink() for part in (folder.parent, folder)) or not folder.resolve().is_relative_to(root):
        raise ReaderError("资料批注目录路径异常，已拒绝访问。", status=409)
    return folder


def _meta_path(paper_id: Any) -> Path:
    return _doc_dir(paper_id) / "meta.json"


def _pages_dir(paper_id: Any) -> Path:
    # 注意：绝不能命名为 "pages" —— library_transfer.SKIP_DIRECTORIES 会跳过名为 pages 的目录
    # （那是原卷临时渲染缓存目录），命名为 annotations 才能随整库备份完整带走。
    return _doc_dir(paper_id) / "annotations"


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(6)}.tmp")
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    try:
        with tmp.open("wb") as handle:
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _read_json(path: Path) -> dict[str, Any] | None:
    if not path.is_file() or path.is_symlink():
        return None
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else None
    except (OSError, ValueError):
        return None


def _safe_id(raw: Any, prefix: str) -> str:
    text = str(raw or "").strip()
    if _SAFE_ID_RE.fullmatch(text):
        return text
    return f"{prefix}_{secrets.token_hex(6)}"


def _clean_color(raw: Any, default: str = "#1c242b") -> str:
    text = str(raw or "").strip()
    return text if _HEX_COLOR_RE.fullmatch(text) else default


def _finite_float(raw: Any, default: float, *, lo: float, hi: float) -> float:
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(val):
        return default
    return max(lo, min(hi, val))


def _default_layers() -> list[dict[str, Any]]:
    return [
        {"id": "layer_notes", "name": "备课批注", "visible": True, "locked": False, "opacity": 1.0},
        {"id": "layer_board", "name": "课堂板书", "visible": True, "locked": False, "opacity": 1.0},
    ]


def _default_meta(paper: Paper) -> dict[str, Any]:
    layers = _default_layers()
    return {
        "schema_version": 1,
        "paper_id": str(paper.id),
        "paper_sha256": str(paper.sha256 or ""),
        "layers": layers,
        "active_layer_id": layers[0]["id"],
        "bookmarks": [],
        "last_page_idx": 0,
        "zoom": 1.0,
        "paper_tint": "original",
        "show_question_anchors": True,
        "updated_at": "",
    }


def _normalize_meta(paper: Paper, raw: dict[str, Any] | None) -> dict[str, Any]:
    base = _default_meta(paper)
    if not isinstance(raw, dict):
        return base

    layers_out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    raw_layers = raw.get("layers")
    if isinstance(raw_layers, list):
        for item in raw_layers[:MAX_LAYERS]:
            if not isinstance(item, dict):
                continue
            lid = _safe_id(item.get("id"), "layer")
            if lid in seen_ids:
                lid = f"layer_{secrets.token_hex(4)}"
            seen_ids.add(lid)
            name = str(item.get("name") or "").strip()[:MAX_LABEL_CHARS] or f"图层 {len(layers_out) + 1}"
            layers_out.append(
                {
                    "id": lid,
                    "name": name,
                    "visible": bool(item.get("visible", True)),
                    "locked": bool(item.get("locked", False)),
                    "opacity": round(_finite_float(item.get("opacity"), 1.0, lo=0.1, hi=1.0), 2),
                }
            )
    if not layers_out:
        layers_out = _default_layers()
        seen_ids = {item["id"] for item in layers_out}

    active_id = str(raw.get("active_layer_id") or "").strip()
    if active_id not in seen_ids:
        active_id = layers_out[0]["id"]

    valid_page_idxs = _paper_page_indices(paper)
    valid_page_set = set(valid_page_idxs)
    bookmarks_out: list[dict[str, Any]] = []
    seen_bm_pages: set[int] = set()
    raw_bookmarks = raw.get("bookmarks")
    if isinstance(raw_bookmarks, list):
        for bm in raw_bookmarks[:MAX_BOOKMARKS]:
            if not isinstance(bm, dict):
                continue
            raw_pidx = bm.get("page_idx")
            if raw_pidx is None:
                continue
            try:
                pidx = int(raw_pidx)
            except (TypeError, ValueError):
                continue
            if pidx in seen_bm_pages or (valid_page_set and pidx not in valid_page_set):
                continue
            seen_bm_pages.add(pidx)
            label = str(bm.get("label") or "").strip()[:MAX_LABEL_CHARS] or f"第 {pidx + 1} 页"
            bookmarks_out.append(
                {"page_idx": pidx, "label": label, "created_at": str(bm.get("created_at") or _now_iso())[:32]}
            )
    bookmarks_out.sort(key=lambda item: item["page_idx"])

    try:
        last_page = int(raw.get("last_page_idx", 0))
    except (TypeError, ValueError):
        last_page = 0
    if valid_page_set and last_page not in valid_page_set:
        last_page = valid_page_idxs[0]

    tint = str(raw.get("paper_tint") or "original").strip()
    if tint not in VALID_TINTS:
        tint = "original"

    return {
        "schema_version": 1,
        "paper_id": str(paper.id),
        "paper_sha256": str(paper.sha256 or ""),
        "layers": layers_out,
        "active_layer_id": active_id,
        "bookmarks": bookmarks_out,
        "last_page_idx": last_page,
        "zoom": round(_finite_float(raw.get("zoom"), 1.0, lo=0.4, hi=3.5), 2),
        "paper_tint": tint,
        "show_question_anchors": bool(raw.get("show_question_anchors", True)),
        "updated_at": str(raw.get("updated_at") or ""),
    }


def _paper_page_records(paper: Paper) -> list[dict[str, Any]]:
    raw_pages = paper.pages if isinstance(paper.pages, list) else []
    by_idx: dict[int, dict[str, Any]] = {}
    for item in raw_pages:
        if not isinstance(item, dict) or type(item.get("page_idx")) is not int:
            continue
        pidx = item["page_idx"]
        w = _finite_float(item.get("width"), 1000.0, lo=50.0, hi=50000.0)
        h = _finite_float(item.get("height"), 1414.0, lo=50.0, hi=50000.0)
        by_idx[pidx] = {"page_idx": pidx, "width": round(w, 2), "height": round(h, 2)}
    return [by_idx[k] for k in sorted(by_idx)]


def _paper_page_indices(paper: Paper) -> list[int]:
    return [item["page_idx"] for item in _paper_page_records(paper)]


def page_key_for(paper: Paper, page_idx: int) -> str:
    """Stable storage key per page.

    Photo-set papers allow teachers to reorder pages via ``paper.photos["order"]``.
    Anchoring photo pages to the underlying photo filename hash keeps ink on the
    right photo even after page reordering.
    """
    photos = paper.photos if isinstance(paper.photos, dict) else {}
    raw_files = photos.get("files")
    files: list[Any] = raw_files if isinstance(raw_files, list) else []
    raw_order = photos.get("order")
    order: list[Any] = raw_order if isinstance(raw_order, list) else []
    if files:
        file_idx = page_idx
        if 0 <= page_idx < len(order) and type(order[page_idx]) is int:
            file_idx = order[page_idx]
        if 0 <= file_idx < len(files) and isinstance(files[file_idx], dict):
            ident = str(files[file_idx].get("file") or files[file_idx].get("name") or "").strip()
            if ident:
                digest = hashlib.sha256(ident.encode("utf-8")).hexdigest()[:16]
                return f"ph_{digest}"
    return f"p_{page_idx}"


def _page_file(paper: Paper, page_idx: int) -> Path:
    key = page_key_for(paper, page_idx)
    if not _SAFE_ID_RE.fullmatch(key):
        raise ReaderError("页码批注标识异常。", status=400)
    return _pages_dir(paper.id) / f"{key}.json"


def _annotated_page_counts(paper: Paper) -> dict[str, int]:
    pdir = _pages_dir(paper.id)
    if not pdir.is_dir() or pdir.is_symlink():
        return {}
    counts: dict[str, int] = {}
    try:
        for entry in pdir.iterdir():
            if not entry.is_file() or entry.suffix.lower() != ".json" or entry.name.startswith("."):
                continue
            data = _read_json(entry)
            if not data:
                continue
            total = len(data.get("strokes") or []) + len(data.get("texts") or []) + len(data.get("masks") or [])
            if total > 0:
                counts[entry.stem] = total
    except OSError:
        return counts
    return counts


def _extract_pdf_toc(paper: Paper, max_page_count: int) -> list[dict[str, Any]]:
    source_str = paper.render_path or paper.source_path
    if not source_str:
        return []
    path = Path(source_str)
    if path.suffix.lower() != ".pdf" or not path.is_file():
        return []
    try:
        import pymupdf as fitz

        with fitz.open(path) as doc:
            raw_toc = doc.get_toc(simple=True) or []
    except Exception:  # noqa: BLE001
        return []

    out: list[dict[str, Any]] = []
    for entry in raw_toc[:400]:
        if not isinstance(entry, (list, tuple)) or len(entry) < 3:
            continue
        level = max(1, min(4, int(entry[0]) if isinstance(entry[0], (int, float)) else 1))
        title = str(entry[1] or "").strip()[:120]
        page_1 = int(entry[2]) if isinstance(entry[2], (int, float)) else 1
        if not title:
            continue
        page_idx = max(0, min(max(0, max_page_count - 1), page_1 - 1))
        out.append({"source": "pdf", "level": level, "title": title, "page_idx": page_idx})
    return out


def list_documents(*, query: str = "", material_type: str = "", include_archived: bool = False) -> dict[str, Any]:
    qs = Paper.objects.all()
    if not include_archived:
        qs = qs.filter(archived=False)
    if material_type in {Paper.MaterialType.EXAM, Paper.MaterialType.BOOK}:
        qs = qs.filter(material_type=material_type)

    q_norm = str(query or "").strip().lower()

    # Single aggregate query for active question counts & published counts per paper
    q_counts = {row["paper_id"]: row["cnt"] for row in Question.objects.values("paper_id").annotate(cnt=Count("id"))}
    pub_counts = {
        row["paper_id"]: row["cnt"]
        for row in PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
        .values("paper_id")
        .annotate(cnt=Count("id"))
    }

    items: list[dict[str, Any]] = []
    for paper in qs.order_by("-updated_at", "-created_at"):
        pages = _paper_page_records(paper)
        if not pages:
            continue
        name = paper.display_name
        if q_norm and q_norm not in name.lower() and q_norm not in (paper.filename or "").lower():
            continue
        meta = _normalize_meta(paper, _read_json(_meta_path(paper.id)))
        ann_counts = _annotated_page_counts(paper)
        first_page_idx = pages[0]["page_idx"]
        v_token = (paper.sha256 or "")[:12] or str(int(paper.updated_at.timestamp()))
        items.append(
            {
                "paper_id": str(paper.id),
                "name": name,
                "filename": paper.filename,
                "kind": paper.kind,
                "material_type": paper.material_type,
                "archived": bool(paper.archived),
                "page_count": len(pages),
                "question_count": int(q_counts.get(paper.id, 0)),
                "published_count": int(pub_counts.get(paper.id, 0)),
                "annotated_page_count": len(ann_counts),
                "annotation_total": sum(ann_counts.values()),
                "layer_count": len(meta["layers"]),
                "bookmark_count": len(meta["bookmarks"]),
                "last_page_idx": meta["last_page_idx"],
                "cover_url": f"/api/papers/{paper.id}/pages/{first_page_idx}/preview?v={v_token}",
                "created_at": paper.created_at.isoformat(),
                "updated_at": paper.updated_at.isoformat(),
            }
        )

    return {"ok": True, "documents": items, "count": len(items)}


def get_document(paper_id: Any) -> dict[str, Any]:
    paper = get_object_or_404(Paper, pk=paper_id)
    page_records = _paper_page_records(paper)
    if not page_records:
        raise ReaderError("该资料暂无可渲染页面。", status=404)

    with _LOCK:
        meta = _normalize_meta(paper, _read_json(_meta_path(paper.id)))
        ann_counts = _annotated_page_counts(paper)

    # Fetch active questions & their published snapshots on this paper
    questions = list(
        Question.objects.filter(paper=paper).select_related("group").order_by("group__sequence", "number", "id")
    )
    pub_by_qid: dict[int, PublishedQuestion] = {}
    for pub in PublishedQuestion.objects.filter(
        paper=paper, status=PublishedQuestion.Status.PUBLISHED, question_id__isnull=False
    ).order_by("-version", "-published_at"):
        if pub.question_id is not None and pub.question_id not in pub_by_qid:
            pub_by_qid[pub.question_id] = pub

    pub_ids = [pub.id for pub in pub_by_qid.values()]
    tags_by_pub: dict[Any, list[str]] = {}
    if pub_ids:
        for assign in (
            LibraryTagAssignment.objects.filter(publication_id__in=pub_ids).select_related("tag").order_by("created_at")
        ):
            tags_by_pub.setdefault(assign.publication_id, []).append(assign.tag.name)

    q_count_by_page: dict[int, int] = {}
    anchors: list[dict[str, Any]] = []
    for q in questions:
        regions = []
        seen_pages_for_q: set[int] = set()
        for reg in q.regions or []:
            if not isinstance(reg, dict) or type(reg.get("page_idx")) is not int:
                continue
            box = reg.get("bbox")
            if not isinstance(box, list) or len(box) != 4:
                continue
            try:
                x0, y0, x1, y1 = (float(v) for v in box)
            except (TypeError, ValueError):
                continue
            if not all(math.isfinite(v) for v in (x0, y0, x1, y1)) or x1 <= x0 or y1 <= y0:
                continue
            pidx = reg["page_idx"]
            regions.append({"page_idx": pidx, "bbox": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]})
            seen_pages_for_q.add(pidx)
        if not regions:
            continue
        for pidx in seen_pages_for_q:
            q_count_by_page[pidx] = q_count_by_page.get(pidx, 0) + 1

        pub = pub_by_qid.get(q.id)
        stem_plain = re.sub(r"\s+", " ", (q.stem or "").strip())
        anchors.append(
            {
                "question_id": q.id,
                "publication_id": str(pub.id) if pub else None,
                "number": q.number,
                "section": q.section or "",
                "question_type": q.question_type or "unknown",
                "question_type_label": qtypes.label(q.question_type),
                "group_title": q.group.display_title() if q.group else "",
                "approved": bool(q.approved),
                "published": bool(pub),
                "state": q.state,
                "regions": regions,
                "first_page_idx": regions[0]["page_idx"],
                "stem_preview": stem_plain[:90] + ("…" if len(stem_plain) > 90 else ""),
                "display_name": str((pub.display_name if pub else q.display_name) or ""),
                "has_note": bool(str((pub.note if pub else q.note) or "").strip()),
                "has_answer": bool((q.answer or "").strip()),
                "tag_names": tags_by_pub.get(pub.id, [])[:6] if pub else [],
            }
        )

    v_token = (paper.sha256 or "")[:12] or str(int(paper.updated_at.timestamp()))
    pages_out: list[dict[str, Any]] = []
    for rec in page_records:
        pidx = rec["page_idx"]
        pkey = page_key_for(paper, pidx)
        ann_count = int(ann_counts.get(pkey, 0))
        pages_out.append(
            {
                "page_idx": pidx,
                "page_key": pkey,
                "width": rec["width"],
                "height": rec["height"],
                "preview_url": f"/api/papers/{paper.id}/pages/{pidx}/preview?v={v_token}",
                "has_annotations": ann_count > 0,
                "annotation_count": ann_count,
                "question_count": int(q_count_by_page.get(pidx, 0)),
            }
        )

    # TOC: merge PDF outline + QuestionGroup sections
    toc = _extract_pdf_toc(paper, len(pages_out))
    groups = list(QuestionGroup.objects.filter(paper=paper).order_by("sequence", "id"))
    for grp in groups:
        grp_page = (grp.page_start - 1) if grp.page_start else None
        if grp_page is None:
            meta_pages = (grp.metadata or {}).get("pages")
            if isinstance(meta_pages, list) and meta_pages and type(meta_pages[0]) is int:
                grp_page = meta_pages[0]
        if grp_page is None:
            continue
        grp_page = max(0, min(len(pages_out) - 1, grp_page))
        toc.append(
            {"source": "group", "level": 1, "title": grp.display_title(), "page_idx": grp_page, "group_id": grp.id}
        )

    return {
        "ok": True,
        "document": {
            "paper_id": str(paper.id),
            "name": paper.display_name,
            "filename": paper.filename,
            "kind": paper.kind,
            "material_type": paper.material_type,
            "sha256": paper.sha256 or "",
            "page_count": len(pages_out),
            "question_count": len(anchors),
            "published_count": sum(1 for item in anchors if item["published"]),
            "created_at": paper.created_at.isoformat(),
            "updated_at": paper.updated_at.isoformat(),
        },
        "pages": pages_out,
        "toc": toc,
        "meta": meta,
        "anchors": anchors,
    }


def save_document_meta(paper_id: Any, payload: dict[str, Any]) -> dict[str, Any]:
    paper = get_object_or_404(Paper, pk=paper_id)
    if not isinstance(payload, dict):
        raise ReaderError("元数据格式不正确。")

    with _LOCK:
        current = _normalize_meta(paper, _read_json(_meta_path(paper.id)))
        merged = dict(current)
        for key in (
            "layers",
            "active_layer_id",
            "bookmarks",
            "last_page_idx",
            "zoom",
            "paper_tint",
            "show_question_anchors",
        ):
            if key in payload:
                merged[key] = payload[key]
        cleaned = _normalize_meta(paper, merged)
        cleaned["updated_at"] = _now_iso()
        _atomic_write_json(_meta_path(paper.id), cleaned)
        return {"ok": True, "meta": cleaned}


def _empty_page_annotations(paper: Paper, page_idx: int) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "paper_id": str(paper.id),
        "page_idx": page_idx,
        "page_key": page_key_for(paper, page_idx),
        "strokes": [],
        "texts": [],
        "masks": [],
        "updated_at": "",
    }


def _sanitize_page_annotations(paper: Paper, page_idx: int, raw: dict[str, Any] | None) -> dict[str, Any]:
    out = _empty_page_annotations(paper, page_idx)
    if not isinstance(raw, dict):
        return out

    strokes_out: list[dict[str, Any]] = []
    raw_strokes = raw.get("strokes")
    if isinstance(raw_strokes, list):
        if len(raw_strokes) > MAX_STROKES_PER_PAGE:
            raise ReaderError(f"单页笔迹数量不能超过 {MAX_STROKES_PER_PAGE} 条。")
        for item in raw_strokes:
            if not isinstance(item, dict):
                continue
            raw_pts = item.get("points")
            if not isinstance(raw_pts, list) or not raw_pts:
                continue
            pts_out: list[list[float]] = []
            for pt in raw_pts[:MAX_POINTS_PER_STROKE]:
                if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                    px = _finite_float(pt[0], -1.0, lo=-20.0, hi=1020.0)
                    py = _finite_float(pt[1], -1.0, lo=-20.0, hi=1020.0)
                    pw = _finite_float(pt[2], 3.0, lo=0.2, hi=80.0) if len(pt) >= 3 else 3.0
                    pt_t = _finite_float(pt[3], 0.0, lo=0.0, hi=1e12) if len(pt) >= 4 else 0.0
                    pts_out.append([round(px, 2), round(py, 2), round(pw, 2), round(pt_t, 1)])
                elif isinstance(pt, dict):
                    px = _finite_float(pt.get("x"), -1.0, lo=-20.0, hi=1020.0)
                    py = _finite_float(pt.get("y"), -1.0, lo=-20.0, hi=1020.0)
                    pw = _finite_float(pt.get("w", pt.get("width")), 3.0, lo=0.2, hi=80.0)
                    pt_t = _finite_float(pt.get("t", pt.get("time")), 0.0, lo=0.0, hi=1e12)
                    pts_out.append([round(px, 2), round(py, 2), round(pw, 2), round(pt_t, 1)])
            if not pts_out:
                continue
            nib = str(item.get("nib") or "fountain").strip()
            if nib not in VALID_NIBS:
                nib = "fountain"
            strokes_out.append(
                {
                    "id": _safe_id(item.get("id"), "st"),
                    "layer_id": _safe_id(item.get("layer_id"), "layer"),
                    "nib": nib,
                    "color": _clean_color(item.get("color"), "#1c242b"),
                    "width": round(_finite_float(item.get("width"), 3.2, lo=0.5, hi=60.0), 2),
                    "alpha": round(
                        _finite_float(item.get("alpha"), 0.36 if nib == "highlighter" else 1.0, lo=0.05, hi=1.0), 2
                    ),
                    "points": pts_out,
                }
            )

    texts_out: list[dict[str, Any]] = []
    raw_texts = raw.get("texts")
    if isinstance(raw_texts, list):
        if len(raw_texts) > MAX_TEXTS_PER_PAGE:
            raise ReaderError(f"单页文字批注不能超过 {MAX_TEXTS_PER_PAGE} 条。")
        for item in raw_texts:
            if not isinstance(item, dict):
                continue
            body = str(item.get("text") or "").strip()[:MAX_TEXT_CHARS]
            if not body:
                continue
            texts_out.append(
                {
                    "id": _safe_id(item.get("id"), "tx"),
                    "layer_id": _safe_id(item.get("layer_id"), "layer"),
                    "x": round(_finite_float(item.get("x"), 100.0, lo=0.0, hi=980.0), 2),
                    "y": round(_finite_float(item.get("y"), 100.0, lo=0.0, hi=980.0), 2),
                    "width": round(_finite_float(item.get("width"), 240.0, lo=60.0, hi=960.0), 2),
                    "font_size": round(_finite_float(item.get("font_size"), 16.0, lo=10.0, hi=48.0), 1),
                    "color": _clean_color(item.get("color"), "#1c242b"),
                    "bg": str(item.get("bg") or "paper").strip()[:24],
                    "text": body,
                }
            )

    masks_out: list[dict[str, Any]] = []
    raw_masks = raw.get("masks")
    if isinstance(raw_masks, list):
        if len(raw_masks) > MAX_MASKS_PER_PAGE:
            raise ReaderError(f"单页遮罩不能超过 {MAX_MASKS_PER_PAGE} 块。")
        for item in raw_masks:
            if not isinstance(item, dict):
                continue
            x = _finite_float(item.get("x"), 0.0, lo=0.0, hi=995.0)
            y = _finite_float(item.get("y"), 0.0, lo=0.0, hi=995.0)
            w = _finite_float(item.get("w"), 80.0, lo=6.0, hi=1000.0 - x)
            h = _finite_float(item.get("h"), 40.0, lo=6.0, hi=1000.0 - y)
            style = str(item.get("style") or "frost").strip()
            if style not in VALID_MASK_STYLES:
                style = "frost"
            label = str(item.get("label") or "点击揭晓").strip()[:MAX_LABEL_CHARS]
            masks_out.append(
                {
                    "id": _safe_id(item.get("id"), "mk"),
                    "layer_id": _safe_id(item.get("layer_id"), "layer"),
                    "x": round(x, 2),
                    "y": round(y, 2),
                    "w": round(w, 2),
                    "h": round(h, 2),
                    "style": style,
                    "label": label,
                }
            )

    out["strokes"] = strokes_out
    out["texts"] = texts_out
    out["masks"] = masks_out
    out["updated_at"] = str(raw.get("updated_at") or "")
    return out


def _assert_valid_page(paper: Paper, page_idx: int) -> None:
    valid = set(_paper_page_indices(paper))
    if page_idx not in valid:
        raise ReaderError(f"页码 {page_idx + 1} 不在该资料范围内。", status=404)


def get_page_annotations(paper_id: Any, page_idx: int) -> dict[str, Any]:
    paper = get_object_or_404(Paper, pk=paper_id)
    _assert_valid_page(paper, page_idx)
    with _LOCK:
        raw = _read_json(_page_file(paper, page_idx))
        data = _sanitize_page_annotations(paper, page_idx, raw)
    return {"ok": True, "annotations": data}


def save_page_annotations(paper_id: Any, page_idx: int, payload: dict[str, Any]) -> dict[str, Any]:
    paper = get_object_or_404(Paper, pk=paper_id)
    _assert_valid_page(paper, page_idx)
    if not isinstance(payload, dict):
        raise ReaderError("批注数据格式不正确。")

    with _LOCK:
        cleaned = _sanitize_page_annotations(paper, page_idx, payload)
        cleaned["updated_at"] = _now_iso()
        target = _page_file(paper, page_idx)
        total = len(cleaned["strokes"]) + len(cleaned["texts"]) + len(cleaned["masks"])
        if total == 0:
            try:
                target.unlink(missing_ok=True)
            except OSError:
                pass
        else:
            _atomic_write_json(target, cleaned)
        return {"ok": True, "annotations": cleaned, "count": total}


def get_question_linkage(question_id: int) -> dict[str, Any]:
    question = get_object_or_404(Question.objects.select_related("paper", "group"), pk=question_id)
    pub = (
        PublishedQuestion.objects.filter(question=question, status=PublishedQuestion.Status.PUBLISHED)
        .order_by("-version", "-published_at")
        .first()
    )

    if pub is not None:
        pub_data = library.publication_json(pub, include_tag_details=True)
        raw_content = pub_data.get("content")
        content: dict[str, Any] = raw_content if isinstance(raw_content, dict) else {}
        ref_sol = library_whiteboard._extract_reference_solution(pub_data)
        tag_items = [
            {
                "id": str(assign.tag_id),
                "name": assign.tag.name,
                "kind": assign.tag.kind,
                "color": assign.tag.color or "",
            }
            for assign in LibraryTagAssignment.objects.filter(publication=pub)
            .select_related("tag")
            .order_by("tag__kind", "created_at")
        ]
        wb_boards = list(
            WhiteboardBoard.objects.filter(publication=pub)
            .order_by("-updated_at")
            .values("id", "title", "stroke_count", "updated_at")[:6]
        )
        related_out: list[dict[str, Any]] = []
        rels = QuestionRelation.objects.filter(Q(parent=pub) | Q(child=pub)).select_related("parent", "child")[:12]
        for rel in rels:
            other = rel.child if rel.parent_id == pub.id else rel.parent
            if other.status != PublishedQuestion.Status.PUBLISHED:
                continue
            other_stem = re.sub(r"\s+", " ", str((other.content or {}).get("stem") or "").strip())
            related_out.append(
                {
                    "publication_id": str(other.id),
                    "paper_id": str(other.paper_id) if other.paper_id else None,
                    "question_id": other.question_id,
                    "number": other.number,
                    "relation_type": rel.relation_type,
                    "relation_label": rel.get_relation_type_display(),
                    "direction": "child" if rel.parent_id == pub.id else "parent",
                    "stem_preview": other_stem[:80] + ("…" if len(other_stem) > 80 else ""),
                }
            )
        return {
            "ok": True,
            "question": {
                "question_id": question.id,
                "publication_id": str(pub.id),
                "paper_id": str(question.paper_id),
                "paper_name": question.paper.display_name,
                "group_title": question.group.display_title() if question.group else "",
                "number": question.number,
                "section": question.section or "",
                "question_type": pub.question_type or question.question_type,
                "question_type_label": qtypes.label(pub.question_type or question.question_type),
                "published": True,
                "approved": True,
                "version": pub.version,
                "stem": str(content.get("stem") or ""),
                "options": content.get("options") if isinstance(content.get("options"), dict) else {},
                "figures": content.get("figures") if isinstance(content.get("figures"), list) else [],
                "body_mode": str(content.get("body_mode") or question.body_mode or "text"),
                "question_images": content.get("question_images")
                if isinstance(content.get("question_images"), list)
                else [],
                "origin": str(content.get("origin") or question.origin or ""),
                "display_name": str(pub.display_name or ""),
                "note": str(pub.note or ""),
                "links": pub.links if isinstance(pub.links, list) else [],
                "tags": tag_items,
                "solution": ref_sol,
                "relations": related_out,
                "whiteboard_count": len(wb_boards),
                "whiteboard_url": f"/whiteboard?qid={pub.id}",
                "review_url": f"/?paper={question.paper_id}&question={question.id}",
                "regions": question.regions or [],
            },
        }

    # Unpublished draft card on the original paper (read-only preview)
    draft_sol: dict[str, Any] | None = None
    if (question.answer or "").strip() or (question.analysis or "").strip():
        draft_sol = {
            "source": "origin",
            "source_label": "原卷暂存答案（未入库）",
            "answer": (question.answer or "").strip(),
            "analysis": (question.analysis or "").strip(),
            "figures": [],
        }
    return {
        "ok": True,
        "question": {
            "question_id": question.id,
            "publication_id": None,
            "paper_id": str(question.paper_id),
            "paper_name": question.paper.display_name,
            "group_title": question.group.display_title() if question.group else "",
            "number": question.number,
            "section": question.section or "",
            "question_type": question.question_type or "unknown",
            "question_type_label": qtypes.label(question.question_type),
            "published": False,
            "approved": bool(question.approved),
            "version": 0,
            "stem": question.stem or "",
            "options": question.options if isinstance(question.options, dict) else {},
            "figures": [
                {"url": f"/api/questions/{question.id}/figures/{idx}", "slot": str(fig.get("slot") or "stem")}
                for idx, fig in enumerate(question.figures or [])
                if isinstance(fig, dict)
            ],
            "body_mode": question.body_mode or "text",
            "question_images": [],
            "origin": question.origin or "",
            "display_name": str(question.display_name or ""),
            "note": str(question.note or ""),
            "links": question.links if isinstance(question.links, list) else [],
            "tags": [],
            "solution": draft_sol,
            "relations": [],
            "whiteboard_count": 0,
            "whiteboard_url": None,
            "review_url": f"/?paper={question.paper_id}&question={question.id}",
            "regions": question.regions or [],
        },
    }


def append_question_note(publication_id: Any, text: str) -> dict[str, Any]:
    """Append a reader text annotation to PublishedQuestion.note (metadata only, never alters content_hash)."""
    pub = get_object_or_404(PublishedQuestion, pk=publication_id, status=PublishedQuestion.Status.PUBLISHED)
    addition = str(text or "").strip()
    if not addition:
        raise ReaderError("要存入题目备注的批注内容不能为空。")

    existing = str(pub.note or "").strip()
    combined = f"{existing}\n\n{addition}" if existing else addition
    try:
        cleaned = question_annotations.clean_note(combined)
    except question_annotations.AnnotationError as exc:
        raise ReaderError(str(exc), status=400) from exc

    pub.note = cleaned
    pub.save(update_fields=["note"])
    if pub.question_id is not None:
        Question.objects.filter(pk=pub.question_id).update(note=cleaned)
    return {"ok": True, "publication_id": str(pub.id), "note": cleaned}


def save_annotation_as_solution_figure(publication_id: Any, snapshot_data_url: str) -> dict[str, Any]:
    """Save an explicitly selected region snapshot from the reader as a versioned solution figure."""
    pub = get_object_or_404(PublishedQuestion, pk=publication_id, status=PublishedQuestion.Status.PUBLISHED)
    try:
        image = library_whiteboard.decode_image_data_url(snapshot_data_url)
    except library_whiteboard.WhiteboardError as exc:
        raise ReaderError(str(exc), status=exc.status) from exc

    try:
        figure = library_solutions._store_image(pub, image)
        base_solution = None
        try:
            base_solution = library_solutions.selected(pub)
        except library_solutions.SolutionError:
            base_solution = None
        existing_figures = list(base_solution.figures) if base_solution else []
        if len(existing_figures) >= library_solutions.MAX_FIGURES:
            raise ReaderError(f"该题解析配图已达上限（{library_solutions.MAX_FIGURES} 张）。")
        new_entry = {
            "id": figure["id"],
            "display_width": figure["display_width"],
            "layout": "block",
            "position": "after",
            "paragraph": 0,
        }
        existing_figures.append(new_entry)
        saved = library_solutions.save(
            pub,
            {
                "answer": base_solution.answer if base_solution else "",
                "analysis": base_solution.analysis if base_solution else "",
                "figures": existing_figures,
                "base_revision": str(base_solution.pk) if base_solution else None,
                "sync_library": True,
            },
        )
    except library_solutions.SolutionError as exc:
        raise ReaderError(str(exc), status=exc.status) from exc

    return {
        "ok": True,
        "publication_id": str(pub.id),
        "solution_id": str(saved.id),
        "figure_id": figure["id"],
        "message": "已将批注区域存为本题解析配图",
    }


def snip_question(paper_id: Any, payload: dict[str, Any]) -> dict[str, Any]:
    """在资料阅读器中随手框选一道新题，安全写入待核对题卡队列。

    严格遵守题有据规则：
    - 走正式 ``question_layout.mutate(kind="add")`` 原子事务与可撤销历史；
    - 仅建立待核对原图题卡（approved=False, ocr_pending=False），绝不自动识读、绝不自动通过或入库。
    """
    paper = get_object_or_404(Paper, pk=paper_id)
    if not isinstance(payload, dict):
        raise ReaderError("摘题请求体格式不正确。")

    raw_page_idx = payload.get("page_idx")
    if raw_page_idx is None:
        raise ReaderError("请提供有效的页码。")
    try:
        page_idx = int(raw_page_idx)
    except (TypeError, ValueError) as exc:
        raise ReaderError("请提供有效的页码。") from exc
    _assert_valid_page(paper, page_idx)

    raw_box = payload.get("bbox")
    if not isinstance(raw_box, (list, tuple)) or len(raw_box) != 4:
        raise ReaderError("请框选有效的题目范围。")
    x0 = _finite_float(raw_box[0], -1.0, lo=0.0, hi=1000.0)
    y0 = _finite_float(raw_box[1], -1.0, lo=0.0, hi=1000.0)
    x1 = _finite_float(raw_box[2], -1.0, lo=0.0, hi=1000.0)
    y1 = _finite_float(raw_box[3], -1.0, lo=0.0, hi=1000.0)
    if x1 - x0 < 10.0 or y1 - y0 < 8.0:
        raise ReaderError("框选区域太小，请框住完整题目区域。")
    bbox = [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]

    # 匹配所属题组（与 question_layout._group 保持一致：优先匹配覆盖当前页的题组，若书页尚未划入任何题组则新建单页摘录组）
    group_id = payload.get("group_id")
    if group_id is None:
        groups = list(QuestionGroup.objects.filter(paper=paper).order_by("sequence", "id"))
        if groups:
            total_pages = max(len(paper.pages or []), page_idx + 1)

            def _covers_page(grp: QuestionGroup) -> bool:
                meta_pages = (grp.metadata or {}).get("pages")
                if isinstance(meta_pages, list):
                    return page_idx in {p for p in meta_pages if type(p) is int}
                p_start = (grp.page_start or 1) - 1
                p_end = grp.page_end or total_pages
                return p_start <= page_idx < p_end

            matched_grp = next((grp for grp in groups if _covers_page(grp)), None)
            if matched_grp is None:
                next_seq = max((grp.sequence for grp in groups), default=-1) + 1
                matched_grp = QuestionGroup.objects.create(
                    paper=paper,
                    title=f"第 {page_idx + 1} 页摘录",
                    kind=QuestionGroup.Kind.OTHER,
                    sequence=next_seq,
                    page_start=page_idx + 1,
                    page_end=page_idx + 1,
                )
            group_id = matched_grp.id

    raw_number = payload.get("number")
    if raw_number is None or str(raw_number).strip() == "":
        scope_qs = Question.objects.filter(paper=paper)
        if group_id is not None:
            scope_qs = scope_qs.filter(group_id=group_id)
        max_num = scope_qs.aggregate(mx=Max("number")).get("mx") or 0
        number = int(max_num) + 1
    else:
        try:
            number = int(raw_number)
        except (TypeError, ValueError) as exc:
            raise ReaderError("题号必须是正整数。") from exc
        if number < 1 or number > 9999:
            raise ReaderError("题号范围应为 1–9999。")

    qtype = str(payload.get("question_type") or "unknown").strip() or "unknown"
    if qtype == "solution":
        qtype = "free_response"
    if qtype not in qtypes.TYPES:
        qtype = "unknown"
    target_spec: dict[str, Any] = {
        "number": number,
        "question_type": qtype,
        "regions": [{"page_idx": page_idx, "bbox": bbox}],
    }
    if group_id is not None:
        target_spec["group_id"] = group_id

    try:
        operation, _repeated = question_layout.mutate(
            paper.pk,
            {
                "kind": "add",
                "layout_revision": paper.layout_revision,
                "client_request_id": str(payload.get("client_request_id") or uuid.uuid4()),
                "sources": [],
                "targets": [target_spec],
            },
            request_payload={"route": "reader-snip", "paper_id": str(paper.pk), "target": target_spec},
        )
    except question_layout.LayoutError as exc:
        raise ReaderError(str(exc), status=exc.status) from exc

    created = Question.objects.filter(pk__in=operation.target_ids).select_related("group").first()
    if created is None:
        raise ReaderError("摘题失败，未生成题卡。", status=500)

    section = str(payload.get("section") or "").strip()[:120]
    if section:
        created.section = section
        created.save(update_fields=["section"])

    anchor = {
        "question_id": created.id,
        "publication_id": None,
        "number": created.number,
        "section": created.section or "",
        "question_type": created.question_type or "unknown",
        "question_type_label": qtypes.label(created.question_type),
        "group_title": created.group.display_title() if created.group else "",
        "approved": False,
        "published": False,
        "state": created.state,
        "regions": created.regions or [],
        "first_page_idx": page_idx,
        "stem_preview": "",
        "display_name": "",
        "has_note": False,
        "has_answer": False,
        "tag_names": [],
    }
    return {
        "ok": True,
        "anchor": anchor,
        "question_id": created.id,
        "review_url": f"/?paper={paper.id}&question={created.id}",
        "message": f"已摘录第 {created.number} 题到待核对队列（未自动识读或入库）",
    }


def _hex_to_rgb01(hex_color: str) -> tuple[float, float, float]:
    clean = _clean_color(hex_color, "#1c242b")
    return (int(clean[1:3], 16) / 255.0, int(clean[3:5], 16) / 255.0, int(clean[5:7], 16) / 255.0)


def _pdf_stroke_ribbon_points(
    points_norm: list[list[float]], page_w: float, page_h: float, default_w_norm: float, nib: str
) -> list[tuple[float, float]]:
    """Convert normalized 0–1000 ink samples into a crisp closed vector polygon in PDF points."""
    sx = page_w / 1000.0
    sy = page_h / 1000.0
    clean: list[tuple[float, float, float]] = []
    for pt in points_norm:
        px = pt[0] * sx
        py = pt[1] * sy
        pr = max(0.35, (pt[2] if len(pt) >= 3 else default_w_norm) * sx * 0.5)
        if not clean or math.hypot(px - clean[-1][0], py - clean[-1][1]) >= 0.4:
            clean.append((px, py, pr))
    if not clean:
        return []
    if len(clean) == 1:
        cx, cy, r = clean[0]
        r = max(r, 0.8)
        return [(cx + math.cos(k * math.tau / 12) * r, cy + math.sin(k * math.tau / 12) * r) for k in range(12)]

    # Subtle natural end taper for fountain/ballpoint in exported vector PDF
    n = len(clean)
    left: list[tuple[float, float]] = []
    right: list[tuple[float, float]] = []
    taper_count = min(5, max(2, n // 5)) if nib in {"fountain", "ballpoint"} else 0
    min_end_scale = 0.28 if nib == "fountain" else 0.62

    def _unit(ax: float, ay: float, bx: float, by: float) -> tuple[float, float]:
        dx, dy = bx - ax, by - ay
        m = math.hypot(dx, dy)
        return (dx / m, dy / m) if m > 1e-6 else (1.0, 0.0)

    first_t = _unit(clean[0][0], clean[0][1], clean[1][0], clean[1][1])
    last_t = _unit(clean[-2][0], clean[-2][1], clean[-1][0], clean[-1][1])

    for i, (px, py, r) in enumerate(clean):
        if taper_count > 0 and i >= n - taper_count:
            u = (n - 1 - i) / max(1, taper_count)
            r = max(0.25, r * (min_end_scale + (1.0 - min_end_scale) * u))
        if i == 0:
            tx, ty = first_t
        elif i == n - 1:
            tx, ty = last_t
        else:
            t1x, t1y = _unit(clean[i - 1][0], clean[i - 1][1], px, py)
            t2x, t2y = _unit(px, py, clean[i + 1][0], clean[i + 1][1])
            sx_t, sy_t = t1x + t2x, t1y + t2y
            sm = math.hypot(sx_t, sy_t)
            tx, ty = (sx_t / sm, sy_t / sm) if sm > 1e-5 else (t2x, t2y)
        nx, ny = -ty, tx
        left.append((px + nx * r, py + ny * r))
        right.append((px - nx * r, py - ny * r))

    # Semicircle end cap & start cap
    end_cx, end_cy, end_r = clean[-1]
    if taper_count > 0:
        end_r = max(0.25, end_r * min_end_scale)
    end_ang0 = math.atan2(last_t[0], -last_t[1])
    end_cap = [
        (end_cx + math.cos(end_ang0 - math.pi * k / 4) * end_r, end_cy + math.sin(end_ang0 - math.pi * k / 4) * end_r)
        for k in range(1, 4)
    ]
    st_cx, st_cy, st_r = clean[0]
    st_ang0 = math.atan2(-first_t[0], first_t[1])
    start_cap = [
        (st_cx + math.cos(st_ang0 - math.pi * k / 4) * st_r, st_cy + math.sin(st_ang0 - math.pi * k / 4) * st_r)
        for k in range(1, 4)
    ]
    return left + end_cap + list(reversed(right)) + start_cap


def export_annotated_pdf(paper_id: Any, payload: dict[str, Any]) -> tuple[bytes, str]:
    """按用户勾选的图层与页码范围，无损导出带矢量批注的新 PDF 副本（源 PDF 绝对只读）。"""
    import pymupdf as fitz

    paper = get_object_or_404(Paper, pk=paper_id)
    page_records = _paper_page_records(paper)
    if not page_records:
        raise ReaderError("该资料暂无可导出页面。", status=404)

    with _LOCK:
        meta = _normalize_meta(paper, _read_json(_meta_path(paper.id)))

    raw_layer_ids = payload.get("layer_ids")
    if isinstance(raw_layer_ids, list):
        selected_layer_ids = {str(x) for x in raw_layer_ids}
    else:
        selected_layer_ids = {layer["id"] for layer in meta["layers"] if layer.get("visible", True)}
    ordered_layers = [layer for layer in meta["layers"] if layer["id"] in selected_layer_ids]
    include_masks = bool(payload.get("include_masks", True))
    page_scope = str(payload.get("page_scope") or "all").strip()

    # Load annotations per page once so "annotated" scope knows exact matching pages
    ann_by_page: dict[int, dict[str, Any]] = {}
    with _LOCK:
        for rec in page_records:
            pidx = rec["page_idx"]
            ann = _sanitize_page_annotations(paper, pidx, _read_json(_page_file(paper, pidx)))
            ann_by_page[pidx] = ann

    if page_scope == "current":
        try:
            cur_idx = int(payload.get("page_idx", 0))
        except (TypeError, ValueError) as exc:
            raise ReaderError("请提供当前页码。") from exc
        _assert_valid_page(paper, cur_idx)
        target_pages = [rec for rec in page_records if rec["page_idx"] == cur_idx]
    elif page_scope == "annotated":
        target_pages = []
        for rec in page_records:
            ann = ann_by_page[rec["page_idx"]]
            has_selected = (
                any(s["layer_id"] in selected_layer_ids for s in ann["strokes"])
                or any(t["layer_id"] in selected_layer_ids for t in ann["texts"])
                or (include_masks and any(m["layer_id"] in selected_layer_ids for m in ann["masks"]))
            )
            if has_selected:
                target_pages.append(rec)
        if not target_pages:
            raise ReaderError("所选图层在当前资料中暂无批注页可导出。", status=400)
    else:
        target_pages = list(page_records)

    source_str = paper.render_path or paper.source_path
    source_path = Path(source_str) if source_str else None
    source_is_pdf = bool(source_path and source_path.is_file() and source_path.suffix.lower() == ".pdf")

    out_doc = fitz.open()
    src_pdf = None
    try:
        if source_is_pdf and source_path is not None:
            try:
                src_pdf = fitz.open(source_path)
                if not src_pdf.is_pdf:
                    src_pdf.close()
                    src_pdf = None
            except Exception:  # noqa: BLE001
                src_pdf = None

        for rec in target_pages:
            pidx = rec["page_idx"]
            if src_pdf is not None and 0 <= pidx < len(src_pdf):
                out_doc.insert_pdf(src_pdf, from_page=pidx, to_page=pidx)
                page = out_doc[-1]
            else:
                pw = float(rec["width"] or 595.0)
                ph = float(rec["height"] or 842.0)
                # Normalize large photo pixel dims into standard A4-scaled PDF points
                if max(pw, ph) > 1200:
                    scale = 842.0 / max(pw, ph)
                    pw *= scale
                    ph *= scale
                page = out_doc.new_page(width=pw, height=ph)
                if source_path and source_path.is_file():
                    try:
                        img = imaging.render_source_page(source_path, paper.kind, pidx, long_side=2200)
                        buf = io.BytesIO()
                        img.save(buf, format="JPEG", quality=90)
                        page.insert_image(page.rect, stream=buf.getvalue())
                    except Exception:  # noqa: BLE001
                        pass

            rect = page.rect
            pw, ph = float(rect.width), float(rect.height)
            ann = ann_by_page[pidx]

            # Overlay annotations bottom-to-top following layer order
            for layer in ordered_layers:
                lid = layer["id"]
                layer_op = float(layer.get("opacity", 1.0))

                # 1) Ink strokes (vector filled ribbon for writing nibs, soft rounded stroke for highlighter)
                layer_strokes = [s for s in ann["strokes"] if s["layer_id"] == lid]
                if layer_strokes:
                    shape = page.new_shape()
                    for st in layer_strokes:
                        rgb = _hex_to_rgb01(st["color"])
                        eff_op = max(0.05, min(1.0, layer_op * float(st.get("alpha", 1.0))))
                        if st["nib"] == "highlighter":
                            pts = [(p[0] * pw / 1000.0, p[1] * ph / 1000.0) for p in st["points"]]
                            if len(pts) == 1:
                                pts.append((pts[0][0] + 0.5, pts[0][1]))
                            shape.draw_polyline(pts)
                            shape.finish(
                                color=rgb,
                                fill=None,
                                width=max(2.0, float(st.get("width", 22.0)) * pw / 1000.0),
                                lineCap=1,
                                lineJoin=1,
                                stroke_opacity=eff_op,
                            )
                        else:
                            poly = _pdf_stroke_ribbon_points(
                                st["points"], pw, ph, float(st.get("width", 3.2)), st["nib"]
                            )
                            if len(poly) >= 3:
                                shape.draw_polyline(poly)
                                shape.finish(color=None, fill=rgb, closePath=True, fill_opacity=eff_op)
                    shape.commit(overlay=True)

                # 2) Answer masks (opaque covers when enabled)
                if include_masks:
                    layer_masks = [m for m in ann["masks"] if m["layer_id"] == lid]
                    if layer_masks:
                        shape = page.new_shape()
                        for mk in layer_masks:
                            mrect = fitz.Rect(
                                mk["x"] * pw / 1000.0,
                                mk["y"] * ph / 1000.0,
                                (mk["x"] + mk["w"]) * pw / 1000.0,
                                (mk["y"] + mk["h"]) * ph / 1000.0,
                            )
                            shape.draw_rect(mrect)
                            shape.finish(
                                color=(0.76, 0.79, 0.82),
                                fill=(0.94, 0.95, 0.96),
                                width=0.8,
                                fill_opacity=min(1.0, max(0.85, layer_op)),
                            )
                        shape.commit(overlay=True)

                # 3) Text annotations (with overflow-safe box auto-growth so CJK never clips)
                layer_texts = [t for t in ann["texts"] if t["layer_id"] == lid]
                for tx in layer_texts:
                    x0 = tx["x"] * pw / 1000.0
                    y0 = tx["y"] * ph / 1000.0
                    box_w = max(72.0, min(pw - x0 - 4.0, tx["width"] * pw / 1000.0))
                    font_pt = max(8.0, min(26.0, float(tx.get("font_size", 15.0)) * (pw / 820.0)))
                    max_avail_h = max(0.0, ph - y0 - 4.0)
                    if box_w < 16 or max_avail_h < 16:
                        continue
                    chars_per_line = max(6, int((box_w - 8.0) / max(6.0, font_pt)))
                    est_lines = sum(
                        max(1, math.ceil(len(part) / chars_per_line)) for part in (tx["text"].split("\n") or [""])
                    )
                    box_h = min(max_avail_h, max(font_pt * 2.2, est_lines * font_pt * 1.48 + 12.0))

                    # Measure/grow box via dry-run scale check so long CJK notes never silently drop
                    trect = fitz.Rect(x0, y0, x0 + box_w, y0 + box_h)
                    inner = fitz.Rect(trect.x0 + 4, trect.y0 + 3, trect.x1 - 4, trect.y1 - 3)
                    rgb = _hex_to_rgb01(tx["color"])

                    fitted_pt = font_pt
                    for _attempt in range(4):
                        probe_doc = fitz.open()
                        try:
                            probe_page = probe_doc.new_page(width=pw, height=ph)
                            rc = probe_page.insert_textbox(
                                inner, tx["text"], fontsize=fitted_pt, fontname="china-ss", color=rgb
                            )
                        finally:
                            probe_doc.close()
                        if rc >= 0:
                            break
                        if box_h < max_avail_h - 4.0:
                            box_h = min(max_avail_h, box_h * 1.38 + font_pt)
                            trect = fitz.Rect(x0, y0, x0 + box_w, y0 + box_h)
                            inner = fitz.Rect(trect.x0 + 4, trect.y0 + 3, trect.x1 - 4, trect.y1 - 3)
                        else:
                            fitted_pt = max(6.5, fitted_pt * 0.86)

                    bg_shape = page.new_shape()
                    bg_shape.draw_rect(trect)
                    bg_shape.finish(
                        color=(0.82, 0.84, 0.86), fill=(1.0, 0.992, 0.96), width=0.6, fill_opacity=min(0.95, layer_op)
                    )
                    bg_shape.commit(overlay=True)
                    page.insert_textbox(inner, tx["text"], fontsize=fitted_pt, fontname="china-ss", color=rgb)

        pdf_bytes = out_doc.tobytes(garbage=3, deflate=True)
    finally:
        if src_pdf is not None:
            src_pdf.close()
        out_doc.close()

    stem = re.sub(r'[\\/:*?"<>|]+', "_", paper.display_name).strip("._ ") or "资料"
    suffix = "批注页" if page_scope == "annotated" else ("单页批注" if page_scope == "current" else "带批注副本")
    return pdf_bytes, f"{stem}-{suffix}.pdf"
