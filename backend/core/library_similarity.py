"""Pure local offline question similarity, multi-source evidence archiving, and variant groups.

Zero external LLM/network calls: runs in milliseconds using exact normalization,
numeric-skeleton normalization, and a character-trigram inverted index.
"""

from __future__ import annotations

import logging
import re
import shutil
import threading
import unicodedata
import uuid
from collections import Counter, defaultdict
from copy import deepcopy
from dataclasses import dataclass
from difflib import SequenceMatcher
from itertools import islice
from pathlib import Path
from typing import Any

from django.conf import settings
from django.db import models, transaction
from django.http import Http404, HttpResponseNotAllowed, JsonResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt

from . import imaging, library, qtypes, textnorm
from .models import LibrarySolution, LibraryTagAssignment, Paper, PublishedQuestion, Question
from .pipeline import PageStore

logger = logging.getLogger(__name__)

OPTION_LETTERS = tuple("ABCDEFGH")
DUPLICATE_THRESHOLD = 0.90
VARIANT_SKELETON_THRESHOLD = 0.78
MIN_COMPARE_LEN = 6
MIN_VARIANT_LEN = 8
MAX_REVIEW_MATCHES = 3
MAX_VARIANT_SUGGESTIONS = 80
MAX_SIMILAR_RESULTS = 40
DEFAULT_SIMILAR_RESULTS = 10

_PREFIX_TYPE_RE = re.compile(
    r"^\s*(?:[（(\[【]\s*(?:多项?选择题?|单项?选择题?|多选题?|单选题?|不定项|填空题?|判断题?|解答题?|计算题?|证明题?)\s*[）)\]】]\s*)+"
)
_PREFIX_TEXTBOOK_RE = re.compile(
    r"^\s*(?:[【\[]?\s*(?:拓展|变式|引申|思考|探究|练习|习题|巩固|强化|训练|迁移|改编|原题|典例|精练)\s*(?:\d{1,2}|[一二三四五六七八九十])?\s*[】\]]?\s*[:：.．、\s　]+)"
)
_EMPTY_PARENS_RE = re.compile(r"[(（]\s*(?:\\(?:quad|qquad|hspace\*?\{[^{}]{0,12}\}|,)|[~ \t　])*\s*[)）]")
_OPT_LEAD_RE = re.compile(r"^\s*[A-H]\s*[\.．、:：\)]\s*")
_NUM_RE = re.compile(r"(?<![A-Za-z_])\d+(?:\.\d+)?(?![A-Za-z_])")
_CMD_RE = re.compile(r"\\([A-Za-z]+)")
_NON_DECIMAL_DOT_RE = re.compile(r"(?<!\d)\.(?!\d)")
_DEGREE_CARET_RE = re.compile(r"\^\s*°")
_TOKEN_KEEP_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9+\-*/=<>≤≥≠≈≡^_△∠⊥∥°√π∈∉⊂⊆⊃⊇∪∩∅∀∃±∓÷∞→⇒⇔∵∴⊙□α-ωΑ-Ω…≅∽]+")
_MATH_SPAN_RE = re.compile(r"\$\$(.+?)\$\$|\$([^$\n]+?)\$|\\\((.+?)\\\)|\\\[(.+?)\\\]", re.S)
_MATH_OP_RE = re.compile(r"[=+\-*/<>^≤≥≠√]|frac|sin|cos|tan|log|ln")

_SIM_SYMBOLS: dict[str, str] = {
    **textnorm.SYMBOLS,
    "le": "<=",
    "leq": "<=",
    "leqslant": "<=",
    "leqq": "<=",
    "ge": ">=",
    "geq": ">=",
    "geqslant": ">=",
    "geqq": ">=",
    "ne": "!=",
    "neq": "!=",
    "cdot": "*",
    "times": "*",
    "dfrac": "frac",
    "tfrac": "frac",
    "cfrac": "frac",
    "sqrt": "√",
}

_DELIM_TO_SPACE = str.maketrans(
    {
        "{": " ",
        "}": " ",
        ",": " ",
        "，": " ",
        ";": " ",
        "；": " ",
        "。": " ",
        "．": " ",
        "：": " ",
        ":": " ",
        "、": " ",
        "(": " ",
        ")": " ",
        "（": " ",
        "）": " ",
        "[": " ",
        "]": " ",
        "【": " ",
        "】": " ",
        '"': " ",
        "'": " ",
        "“": " ",
        "”": " ",
        "‘": " ",
        "’": " ",
        "?": " ",
        "!": " ",
        "？": " ",
        "！": " ",
        "\n": " ",
        "\r": " ",
        "\t": " ",
        "\u3000": " ",
        "≤": "<=",
        "⩽": "<=",
        "≦": "<=",
        "≥": ">=",
        "⩾": ">=",
        "≧": ">=",
        "≠": "!=",
        "·": "*",
        "×": "*",
        "−": "-",
        "–": "-",
        "—": "-",
        "－": "-",
        "≌": "≅",
        "▱": "□",
        "丄": "⊥",
    }
)

_SIMILARITY_BUMP = 0
_INDEX_LOCK = threading.Lock()
_DOC_CACHE: dict[tuple[str, str, str, str], _IndexedDoc | None] = {}


@dataclass(slots=True)
class _CandidateIndex:
    trigrams: dict[str, list[str]]
    stem_trigrams: dict[str, list[str]]
    exact: dict[str, list[str]]
    skel_exacts: dict[str, list[str]]
    math_atoms: dict[str, list[str]]
    skel_math_atoms: dict[str, list[str]]
    atom_doc_freq: dict[str, int]
    skel_atom_doc_freq: dict[str, int]
    by_tag: dict[str, list[str]]


_INV_CACHE: tuple[tuple[tuple[str, str, str, str], ...], dict[str, _IndexedDoc], _CandidateIndex] | None = None


@dataclass(frozen=True, slots=True)
class _IndexedDoc:
    pub_id: str
    short_id: str
    question_id: int | None
    paper_id: str
    source_filename: str
    number: int | None
    page: int | None
    page_idx: int | None
    section: str
    source_group_title: str
    origin: str
    question_type: str
    stem: str
    options: dict[str, str]
    answer: str
    has_answer: bool
    tags: list[str]
    exact: str
    stem_exact: str
    has_options: bool
    skeleton: str
    numbers: tuple[str, ...]
    exact_trigrams: frozenset[str]
    skeleton_trigrams: frozenset[str]
    exact_bigrams: frozenset[str]
    skeleton_bigrams: frozenset[str]
    math_atoms: frozenset[str]
    skel_math_atoms: frozenset[str]


def bump_similarity_revision() -> None:
    """Invalidate cached ETag token and inverted index signature."""
    global _SIMILARITY_BUMP, _INV_CACHE
    with _INDEX_LOCK:
        _SIMILARITY_BUMP += 1
        _INV_CACHE = None


def library_revision_token() -> tuple[Any, ...]:
    """Cheap DB signature representing the current published question set."""
    agg = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).aggregate(
        count=models.Count("id"), latest=models.Max("published_at")
    )
    latest = agg.get("latest")
    latest_str = latest.isoformat() if latest is not None else ""
    return (int(agg.get("count") or 0), latest_str, _SIMILARITY_BUMP)


def _strip_stem_prefixes(stem: str) -> str:
    """Strip leading origin notes, question-type tags, example labels, textbook headers, scores, and blanks."""
    s = str(stem or "").strip()
    for _ in range(3):
        prev = s
        s2, _ = textnorm.split_origin_note(s)
        if s2.strip():
            s = s2.strip()
        s2 = _PREFIX_TYPE_RE.sub("", s).strip()
        if s2:
            s = s2
        s2 = textnorm.strip_example_label(s).strip()
        if s2:
            s = s2
        s2 = _PREFIX_TEXTBOOK_RE.sub("", s).strip()
        if s2:
            s = s2
        if s == prev:
            break
    s = textnorm.SCORE.sub(" ", s)
    s = textnorm.BLANK.sub(" ", s)
    s = _EMPTY_PARENS_RE.sub(" ", s)
    return s


def _unify_spaced(raw: str) -> str:
    """Normalize LaTeX/Unicode math while keeping token/number boundaries as spaces."""
    text = unicodedata.normalize("NFKC", str(raw or "").translate(textnorm.SUPERSCRIPTS))
    text = text.replace(r"\\", " ")
    text = textnorm.SPACING.sub(" ", text)
    text = text.replace("$", " ")
    text = _CMD_RE.sub(lambda m: " " + _SIM_SYMBOLS.get(m.group(1), m.group(1).lower()) + " ", text)
    text = _NON_DECIMAL_DOT_RE.sub(" ", text.translate(_DELIM_TO_SPACE))
    text = _DEGREE_CARET_RE.sub("°", text.replace("//", "∥"))
    return text.lower()


def _extract_math_atoms(cleaned_stem: str) -> tuple[frozenset[str], frozenset[str]]:
    """Extract normalized formula clauses and their numeric-skeleton counterparts from math spans."""
    exact_atoms: set[str] = set()
    skel_atoms: set[str] = set()
    for match in _MATH_SPAN_RE.finditer(cleaned_stem):
        raw_math = match.group(1) or match.group(2) or match.group(3) or match.group(4) or ""
        depth = 0
        start = 0
        parts: list[str] = []
        for idx, ch in enumerate(raw_math):
            if ch in "([{":
                depth += 1
            elif ch in ")]}":
                depth = max(0, depth - 1)
            elif ch in ",，;；" and depth == 0:
                parts.append(raw_math[start:idx])
                start = idx + 1
        parts.append(raw_math[start:])
        for part in parts:
            spaced = _unify_spaced(part)
            atom = "".join(_TOKEN_KEEP_RE.findall(spaced))
            if len(atom) >= 4 and _MATH_OP_RE.search(atom):
                exact_atoms.add(atom)
                skel_atom = "".join(_TOKEN_KEEP_RE.findall(_NUM_RE.sub("N", spaced)))
                if len(skel_atom) >= 4:
                    skel_atoms.add(skel_atom)
    return frozenset(exact_atoms), frozenset(skel_atoms)


def _normalize_question_parts(
    stem: str, options: dict[str, Any] | None = None
) -> tuple[str, str, bool, str, tuple[str, ...], frozenset[str], frozenset[str]]:
    """Return (exact, stem_exact, has_options, skeleton, numbers, math_atoms, skel_math_atoms)."""
    raw_stem = str(stem or "").strip()
    if not raw_stem:
        return "", "", False, "", (), frozenset(), frozenset()
    cleaned_stem = _strip_stem_prefixes(raw_stem)
    if not cleaned_stem.strip():
        cleaned_stem = raw_stem
    spaced_stem = _unify_spaced(cleaned_stem)
    stem_exact = "".join(_TOKEN_KEEP_RE.findall(spaced_stem))
    stem_skel = "".join(_TOKEN_KEEP_RE.findall(_NUM_RE.sub("N", spaced_stem)))
    math_atoms, skel_math_atoms = _extract_math_atoms(cleaned_stem)

    exact_parts = [stem_exact] if stem_exact else []
    skel_parts = [stem_skel] if stem_skel else []
    spaced_parts = [spaced_stem]
    has_options = False
    if isinstance(options, dict) and options:
        for key in OPTION_LETTERS:
            val = options.get(key)
            if val:
                cleaned_val = _OPT_LEAD_RE.sub("", str(val))
                spaced_val = _unify_spaced(cleaned_val)
                norm_val = "".join(_TOKEN_KEEP_RE.findall(spaced_val))
                if norm_val:
                    has_options = True
                    exact_parts.append(f"{key.lower()}:{norm_val}")
                    skel_val = "".join(_TOKEN_KEEP_RE.findall(_NUM_RE.sub("N", spaced_val)))
                    if skel_val:
                        skel_parts.append(f"{key.lower()}:{skel_val}")
                    spaced_parts.append(spaced_val)

    exact = "|".join(p for p in exact_parts if p)
    skeleton = "|".join(p for p in skel_parts if p)
    numbers = tuple(_NUM_RE.findall(" ".join(spaced_parts)))
    return exact, stem_exact, has_options, skeleton, numbers, math_atoms, skel_math_atoms


def normalize_exact(stem: str, options: dict[str, Any] | None = None) -> str:
    """Normalize a question stem + options for duplicate detection (strips origin/type/punctuation/synonymous LaTeX)."""
    return _normalize_question_parts(stem, options)[0]


def normalize_skeleton(exact_text: str) -> str:
    """Replace numeric constants with `N` so variant numbers map to the same skeleton."""
    if not exact_text:
        return ""
    return _NUM_RE.sub("N", exact_text)


def _numeric_tokens(exact_text: str) -> tuple[str, ...]:
    return tuple(_NUM_RE.findall(exact_text))


def _bigrams(text: str) -> frozenset[str]:
    if len(text) < 2:
        return frozenset({text}) if text else frozenset()
    return frozenset(text[i : i + 2] for i in range(len(text) - 1))


def _trigrams(text: str) -> frozenset[str]:
    if len(text) < 3:
        return frozenset({text}) if text else frozenset()
    return frozenset(text[i : i + 3] for i in range(len(text) - 2))


def _jaccard(a: frozenset[str], b: frozenset[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return inter / (len(a) + len(b) - inter)


def _dice(a: frozenset[str], b: frozenset[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return (2.0 * inter) / (len(a) + len(b))


def _containment(a: frozenset[str], b: frozenset[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def _classify_pair(
    exact_a: str,
    skel_a: str,
    nums_a: tuple[str, ...],
    exact_tri_a: frozenset[str],
    skel_tri_a: frozenset[str],
    doc_b: _IndexedDoc,
    *,
    exact_bg_a: frozenset[str] | None = None,
    math_atoms_a: frozenset[str] = frozenset(),
    stem_exact_a: str = "",
    has_options_a: bool = False,
    atom_doc_freq: dict[str, int] | None = None,
    total_docs: int = 0,
) -> tuple[str, float] | None:
    """Return ('duplicate'|'variant', score) or None if below similarity thresholds."""
    if len(exact_a) < MIN_COMPARE_LEN or len(doc_b.exact) < MIN_COMPARE_LEN:
        return None
    if exact_a == doc_b.exact:
        return ("duplicate", 1.0)

    # Equal skeletons score 1.0 as variants. Different numeric multisets
    # exclude the duplicate branch, so neither sequence alignment is needed.
    if skel_a == doc_b.skeleton and len(skel_a) >= MIN_VARIANT_LEN and Counter(nums_a) != Counter(doc_b.numbers):
        return ("variant", 1.0)

    exact_tri = _jaccard(exact_tri_a, doc_b.exact_trigrams)
    skel_tri = _jaccard(skel_tri_a, doc_b.skeleton_trigrams)

    shared_atoms = (math_atoms_a & doc_b.math_atoms) if (math_atoms_a and doc_b.math_atoms) else frozenset()
    max_atom_df = max(6, total_docs // 50)
    shared_rare = (
        {a for a in shared_atoms if (atom_doc_freq.get(a, 1) if atom_doc_freq is not None else 1) <= max_atom_df}
        if shared_atoms
        else frozenset()
    )
    diff_opt_mode = has_options_a != doc_b.has_options and len(stem_exact_a) >= 14 and len(doc_b.stem_exact) >= 14

    if max(exact_tri, skel_tri) < 0.34 and not shared_rare and not diff_opt_mode:
        return None

    exact_ratio = SequenceMatcher(None, exact_a, doc_b.exact, autojunk=False).ratio()
    bg_a = exact_bg_a if exact_bg_a is not None else _bigrams(exact_a)
    bg_dice = _dice(bg_a, doc_b.exact_bigrams)
    if exact_ratio >= DUPLICATE_THRESHOLD and exact_tri >= 0.56 and Counter(nums_a) == Counter(doc_b.numbers):
        return ("duplicate", round(exact_ratio, 4))

    if (
        math_atoms_a
        and math_atoms_a == doc_b.math_atoms
        and sum(len(a) for a in math_atoms_a) >= 10
        and any("=" in a or len(a) >= 8 for a in math_atoms_a)
        and Counter(nums_a) == Counter(doc_b.numbers)
        and (exact_ratio >= 0.68 or bg_dice >= 0.68)
    ):
        return ("duplicate", round(max(exact_ratio, 0.91), 4))

    if len(skel_a) < MIN_VARIANT_LEN or len(doc_b.skeleton) < MIN_VARIANT_LEN:
        return None

    skel_ratio = SequenceMatcher(None, skel_a, doc_b.skeleton, autojunk=False).ratio()
    if (skel_ratio >= VARIANT_SKELETON_THRESHOLD and skel_tri >= 0.42) or (exact_ratio >= 0.78 and exact_tri >= 0.46):
        score = round(max(skel_ratio, exact_ratio), 4)
        return ("variant", score)

    if diff_opt_mode:
        stem_ratio = SequenceMatcher(None, stem_exact_a, doc_b.stem_exact, autojunk=False).ratio()
        if stem_ratio >= 0.90:
            return ("variant", round(max(stem_ratio, 0.88), 4))

    if shared_rare:
        rare_chars = sum(len(a) for a in shared_rare)
        long_eq = any(
            len(a) >= 10 and ("=" in a or "<" in a or ">" in a or "frac" in a or "√" in a) for a in shared_rare
        )
        at_cov = len(shared_rare) / min(len(math_atoms_a), len(doc_b.math_atoms))
        bg_cont = _containment(bg_a, doc_b.exact_bigrams)
        if (
            ((len(shared_rare) >= 2 and rare_chars >= 12) or (long_eq and at_cov >= 0.5))
            and bg_cont >= 0.48
            and bg_dice >= 0.40
        ):
            score = round(min(0.95, max(skel_ratio, exact_ratio, 0.45 + 0.5 * bg_dice)), 4)
            return ("variant", score)
    return None


def _build_indexed_doc_from_parts(
    pub_id: str,
    question_id: int | None,
    paper_id: str,
    source_filename: str,
    number: int | None,
    question_type: str,
    content: dict[str, Any],
    extras: dict[str, Any],
) -> _IndexedDoc | None:
    stem = str(content.get("stem") or "").strip()
    if content.get("body_mode") == "source_image" and not stem:
        return None
    if not stem:
        return None
    raw_opts = content.get("options")
    options: dict[str, Any] = raw_opts if isinstance(raw_opts, dict) else {}
    exact, stem_exact, has_options, skeleton, numbers, math_atoms, skel_math_atoms = _normalize_question_parts(
        stem, options
    )
    if len(exact) < MIN_COMPARE_LEN:
        return None
    answer = str(content.get("answer") or "").strip()
    has_answer = bool(answer) or bool(str(extras.get("solution_id") or "").strip())
    page = library.first_page(content.get("sources"))
    page_idx = (page - 1) if page is not None else None
    section = library.section_label(content.get("section"))
    raw_group = content.get("source_group")
    source_group_title = str(raw_group.get("title") or "").strip() if isinstance(raw_group, dict) else ""
    origin = str(content.get("origin") or "").strip()
    return _IndexedDoc(
        pub_id=pub_id,
        short_id=library.short_id_for(pub_id),
        question_id=question_id,
        paper_id=paper_id,
        source_filename=source_filename,
        number=number,
        page=page,
        page_idx=page_idx,
        section=section,
        source_group_title=source_group_title,
        origin=origin,
        question_type=question_type,
        stem=stem,
        options={str(k): str(v) for k, v in options.items() if v},
        answer=answer[:240],
        has_answer=has_answer,
        tags=list(library.tags_of(extras)),
        exact=exact,
        stem_exact=stem_exact,
        has_options=has_options,
        skeleton=skeleton,
        numbers=numbers,
        exact_trigrams=_trigrams(exact),
        skeleton_trigrams=_trigrams(skeleton),
        exact_bigrams=_bigrams(exact),
        skeleton_bigrams=_bigrams(skeleton),
        math_atoms=math_atoms,
        skel_math_atoms=skel_math_atoms,
    )


def _indexed_library() -> tuple[dict[str, _IndexedDoc], _CandidateIndex]:
    """Reuse the index without fetching question bodies when its signature still matches."""
    global _INV_CACHE
    live = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).order_by("id")
    row_fields = (
        "id",
        "content_hash",
        "tags_text",
        "extras",
        "question_id",
        "paper_id",
        "source_filename",
        "number",
        "question_type",
        "content",
    )

    def key_from_parts(pub_id, content_hash, tags_text, solution) -> tuple[str, str, str, str]:
        return str(pub_id), str(content_hash or ""), str(tags_text or ""), str(solution or "")

    def key_from_row(row) -> tuple[str, str, str, str]:
        extras = row[3] if isinstance(row[3], dict) else {}
        return key_from_parts(row[0], row[1], row[2], extras.get("solution_id"))

    def build_doc(row, cache_key: tuple[str, str, str, str]) -> _IndexedDoc | None:
        _, _, _, extras, question_id, paper_id, source_filename, number, question_type, content = row
        return _build_indexed_doc_from_parts(
            pub_id=cache_key[0],
            question_id=question_id,
            paper_id=str(paper_id) if paper_id else "",
            source_filename=str(source_filename or ""),
            number=number,
            question_type=str(question_type or "unknown"),
            content=content if isinstance(content, dict) else {},
            extras=extras if isinstance(extras, dict) else {},
        )

    with _INDEX_LOCK:
        cached = _INV_CACHE
    signature_list: list[tuple[str, str, str, str]] | None = None
    missing_ids: list[str] | None = None
    if cached is not None:
        keys = (
            live.annotate(
                solution_id=models.Func(
                    models.F("extras"),
                    models.Value("$.solution_id"),
                    function="json_extract",
                    output_field=models.TextField(),
                )
            )
            .values_list("id", "content_hash", "tags_text", "solution_id")
            .iterator(chunk_size=256)
        )
        signature_list = [key_from_parts(*key) for key in keys]
        signature = tuple(signature_list)
        if signature == cached[0]:
            return cached[1], cached[2]
        with _INDEX_LOCK:
            if len(_DOC_CACHE) > 20_000:
                _DOC_CACHE.clear()
            missing_ids = [key[0] for key in signature_list if key not in _DOC_CACHE]

    docs: dict[str, _IndexedDoc] = {}
    if missing_ids is None or len(missing_ids) > 200:
        # Derive the new signature and documents from the same SELECT snapshot.
        rows = live.values_list(*row_fields).iterator(chunk_size=256)
        new_sig: list[tuple[str, str, str, str]] = []
        with _INDEX_LOCK:
            if len(_DOC_CACHE) > 20_000:
                _DOC_CACHE.clear()
            for row in rows:
                cache_key = key_from_row(row)
                new_sig.append(cache_key)
                if cache_key in _DOC_CACHE:
                    item = _DOC_CACHE[cache_key]
                else:
                    item = build_doc(row, cache_key)
                    _DOC_CACHE[cache_key] = item
                if item is not None:
                    docs[item.pub_id] = item
        signature = tuple(new_sig)
    else:
        assert signature_list is not None
        fetched_by_id: dict[str, tuple[tuple[str, str, str, str], _IndexedDoc | None]] = {}
        if missing_ids:
            fetched_rows = PublishedQuestion.objects.filter(
                status=PublishedQuestion.Status.PUBLISHED, pk__in=missing_ids
            ).values_list(*row_fields)
            for row in fetched_rows:
                cache_key = key_from_row(row)
                fetched_by_id[cache_key[0]] = (cache_key, build_doc(row, cache_key))
        updated_sig: list[tuple[str, str, str, str]] = []
        missing_set = set(missing_ids)
        with _INDEX_LOCK:
            for cache_key in signature_list:
                pub_id = cache_key[0]
                if pub_id in fetched_by_id:
                    fresh_key, item = fetched_by_id[pub_id]
                    _DOC_CACHE[fresh_key] = item
                    updated_sig.append(fresh_key)
                elif pub_id in missing_set:
                    continue
                else:
                    item = _DOC_CACHE.get(cache_key)
                    updated_sig.append(cache_key)
                if item is not None:
                    docs[item.pub_id] = item
        signature = tuple(updated_sig)

    inv = _CandidateIndex(
        trigrams=defaultdict(list),
        stem_trigrams=defaultdict(list),
        exact=defaultdict(list),
        skel_exacts=defaultdict(list),
        math_atoms=defaultdict(list),
        skel_math_atoms=defaultdict(list),
        atom_doc_freq=defaultdict(int),
        skel_atom_doc_freq=defaultdict(int),
        by_tag=defaultdict(list),
    )
    for pid, doc in docs.items():
        inv.exact[doc.exact].append(pid)
        for atom in doc.math_atoms:
            inv.atom_doc_freq[atom] += 1
        for satom in doc.skel_math_atoms:
            inv.skel_atom_doc_freq[satom] += 1
        for tag in doc.tags:
            inv.by_tag[tag].append(pid)
    for exact, ids in inv.exact.items():
        if len(ids) > 1:
            ids.sort(key=lambda pid: (docs[pid].short_id, pid))
        rep = docs[ids[0]]
        inv.skel_exacts[rep.skeleton].append(exact)
    for skel, exacts in inv.skel_exacts.items():
        rep = docs[inv.exact[exacts[0]][0]]
        for tri in rep.skeleton_trigrams:
            inv.trigrams[tri].append(skel)
        if rep.stem_exact:
            for tri in _trigrams(rep.stem_exact):
                inv.stem_trigrams[tri].append(skel)
        seen_atoms: set[str] = set()
        seen_satoms: set[str] = set()
        for ex in exacts:
            ex_rep = docs[inv.exact[ex][0]]
            seen_atoms.update(ex_rep.math_atoms)
            seen_satoms.update(ex_rep.skel_math_atoms)
        for atom in seen_atoms:
            inv.math_atoms[atom].append(skel)
        for satom in seen_satoms:
            inv.skel_math_atoms[satom].append(skel)

    with _INDEX_LOCK:
        _INV_CACHE = (signature, docs, inv)
    return docs, inv


def _candidate_ids_for(
    trigrams: frozenset[str], inv: dict[str, list[str]], total_docs: int, *, top_k: int = 40, min_ratio_div: int = 4
) -> list[str]:
    if not trigrams or total_docs == 0:
        return []
    hits: Counter[str] = Counter()
    max_df = max(20, total_docs // 3)
    active_tris = 0
    for tri in trigrams:
        postings = inv.get(tri)
        if postings and len(postings) <= max_df:
            active_tris += 1
            hits.update(postings)
    if not hits:
        for tri in trigrams:
            postings = inv.get(tri)
            if postings:
                active_tris += 1
                hits.update(postings)
    min_floor = 2 if min_ratio_div <= 4 else 1
    min_shared = max(min_floor, active_tris // min_ratio_div)
    return [pid for pid, cnt in hits.most_common(top_k) if cnt >= min_shared]


def _doc_match_payload(doc: _IndexedDoc, kind: str, score: float) -> dict[str, Any]:
    return {
        "publication_id": doc.pub_id,
        "short_id": doc.short_id,
        "kind": kind,
        "score": score,
        "document_id": doc.paper_id or None,
        "draft_id": doc.question_id,
        "source_filename": doc.source_filename,
        "number": doc.number,
        "page": doc.page,
        "page_idx": doc.page_idx,
        "section": doc.section,
        "source_group_title": doc.source_group_title,
        "origin": doc.origin,
        "has_source_paper": bool(doc.paper_id and doc.page_idx is not None),
        "question_type": doc.question_type,
        "question_type_label": qtypes.TYPE_LABELS.get(doc.question_type, "题型未定"),
        "stem": doc.stem,
        "options": doc.options,
        "answer": doc.answer,
        "has_answer": doc.has_answer,
        "tags": doc.tags,
    }


def _expand_candidate_skeletons(
    skel: str,
    stem_exact: str,
    skel_tri: frozenset[str],
    math_atoms: frozenset[str],
    inv: _CandidateIndex,
    total_docs: int,
) -> list[str]:
    total_skels = len(inv.skel_exacts)
    cand_skels = _candidate_ids_for(skel_tri, inv.trigrams, total_skels)
    seen: set[str] = set(cand_skels)
    if skel and skel in inv.skel_exacts and skel not in seen:
        cand_skels = [skel, *cand_skels]
        seen.add(skel)
    max_atom_df = max(6, total_docs // 50)
    for atom in math_atoms:
        if inv.atom_doc_freq.get(atom, 0) <= max_atom_df:
            for cand_skel in inv.math_atoms.get(atom, ()):
                if cand_skel not in seen:
                    seen.add(cand_skel)
                    cand_skels.append(cand_skel)
    if stem_exact:
        for cand_skel in _candidate_ids_for(_trigrams(stem_exact), inv.stem_trigrams, total_skels, top_k=20):
            if cand_skel not in seen:
                seen.add(cand_skel)
                cand_skels.append(cand_skel)
    return cand_skels


def find_matches_for_paper(paper: Paper, rows: list[Question] | None = None) -> dict[int, list[dict[str, Any]]]:
    """Match every non-empty text card on a review paper against published library items locally."""
    if rows is not None and not any(str(q.stem or "").strip() for q in rows):
        return {}
    docs, inv = _indexed_library()
    if not docs:
        return {}
    questions = (
        rows
        if rows is not None
        else list(paper.questions.prefetch_related(library.live_publications_prefetch()).order_by("number", "id"))
    )
    total_docs = len(docs)
    result: dict[int, list[dict[str, Any]]] = {}
    for q in questions:
        stem = str(q.stem or "").strip()
        if not stem:
            continue
        exact, stem_exact, has_options, skel, nums, math_atoms, _skel_atoms = _normalize_question_parts(
            stem, q.options if isinstance(q.options, dict) else {}
        )
        if len(exact) < MIN_COMPARE_LEN:
            continue
        exact_tri = _trigrams(exact)
        skel_tri = _trigrams(skel)
        exact_bg = _bigrams(exact)
        read_a = q.read_a if isinstance(q.read_a, dict) else {}
        dismissed = {str(x) for x in (read_a.get("dismissed_similarity_ids") or []) if x}
        own_live = {
            str(pub.pk)
            for pub in (getattr(q, "live_publications", None) or [])
            if getattr(pub, "status", None) == PublishedQuestion.Status.PUBLISHED
        }
        matches: list[tuple[int, float, dict[str, Any]]] = []
        excluded = dismissed | own_live
        exact_ids = (pid for pid in inv.exact.get(exact, ()) if pid not in excluded and docs[pid].question_id != q.pk)
        for pid in islice(exact_ids, MAX_REVIEW_MATCHES):
            matches.append((0, -1.0, _doc_match_payload(docs[pid], "duplicate", 1.0)))
        if len(matches) == MAX_REVIEW_MATCHES:
            result[q.pk] = [item[2] for item in matches]
            continue

        cand_skels = _expand_candidate_skeletons(skel, stem_exact, skel_tri, math_atoms, inv, total_docs)
        for cand_skel in cand_skels:
            for cand_exact in inv.skel_exacts.get(cand_skel, ()):
                if cand_exact == exact:
                    continue
                eligible = list(
                    islice(
                        (p for p in inv.exact[cand_exact] if p not in excluded and docs[p].question_id != q.pk),
                        MAX_REVIEW_MATCHES,
                    )
                )
                if not eligible:
                    continue
                classified = _classify_pair(
                    exact,
                    skel,
                    nums,
                    exact_tri,
                    skel_tri,
                    docs[eligible[0]],
                    exact_bg_a=exact_bg,
                    math_atoms_a=math_atoms,
                    stem_exact_a=stem_exact,
                    has_options_a=has_options,
                    atom_doc_freq=inv.atom_doc_freq,
                    total_docs=total_docs,
                )
                if classified is None:
                    continue
                kind, score = classified
                priority = 0 if kind == "duplicate" else 1
                for pid in eligible:
                    matches.append((priority, -score, _doc_match_payload(docs[pid], kind, score)))
        if matches:
            matches.sort(key=lambda item: (item[0], item[1], item[2]["short_id"], item[2]["publication_id"]))
            result[q.pk] = [item[2] for item in matches[:MAX_REVIEW_MATCHES]]
    return result


def scan_library_clusters() -> dict[str, Any]:
    """Scan all active library items for unmerged duplicates, variant suggestions, and existing variant groups."""
    docs, inv = _indexed_library()
    dismissed_map: dict[str, set[str]] = {}
    group_members: dict[str, list[dict[str, Any]]] = defaultdict(list)
    pub_group: dict[str, str] = {}
    live_meta = (
        PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
        .filter(models.Q(extras__has_key="dismissed_similarity_ids") | models.Q(extras__has_key="variant_group_id"))
        .order_by()
        .annotate(
            variant_group=models.Func(
                models.F("extras"),
                models.Value("$.variant_group_id"),
                function="json_extract",
                output_field=models.TextField(),
            )
        )
        .values_list("id", "extras__dismissed_similarity_ids", "variant_group")
    )
    for pk, dismissed, raw_vg in live_meta.iterator(chunk_size=256):
        pid = str(pk)
        if isinstance(dismissed, list):
            cleaned = {str(x) for x in dismissed if x}
            if cleaned:
                dismissed_map[pid] = cleaned
        vg = str(raw_vg or "").strip()
        if vg:
            pub_group[pid] = vg
            doc = docs.get(pid)
            if doc is not None:
                group_members[vg].append(_doc_match_payload(doc, "variant", 1.0))

    dup_adj: dict[str, dict[str, float]] = defaultdict(dict)
    variant_pairs: list[tuple[float, str, str, tuple[str, str]]] = []
    total_docs = len(docs)

    # Connect each exact-text bucket with only the edges needed for its components.
    # A dismissal in either direction rules out that edge, including during seeding.
    for ids in inv.exact.values():
        if len(ids) < 2:
            continue
        if not any(pid in dismissed_map for pid in ids):
            root = ids[0]
            for other in ids[1:]:
                dup_adj[root][other] = dup_adj[other][root] = 1.0
            continue
        remaining = set(ids)
        while remaining:
            stack = [remaining.pop()]
            while stack and remaining:
                pid = stack.pop()
                neighbors = [
                    other
                    for other in remaining
                    if other not in dismissed_map.get(pid, ()) and pid not in dismissed_map.get(other, ())
                ]
                for other in neighbors:
                    dup_adj[pid][other] = dup_adj[other][pid] = 1.0
                remaining.difference_update(neighbors)
                stack.extend(neighbors)

    def _not_dismissed(pid_a: str, pid_b: str) -> bool:
        return pid_b not in dismissed_map.get(pid_a, ()) and pid_a not in dismissed_map.get(pid_b, ())

    def _variant_pair_eligible(pid_a: str, pid_b: str) -> bool:
        g_a = pub_group.get(pid_a)
        return _not_dismissed(pid_a, pid_b) and not (g_a and g_a == pub_group.get(pid_b))

    def _record_classified_exact_pair(exact_1: str, exact_2: str) -> None:
        if exact_2 < exact_1:
            exact_1, exact_2 = exact_2, exact_1
        ids_1, ids_2 = inv.exact[exact_1], inv.exact[exact_2]
        rep_1, rep_2 = docs[ids_1[0]], docs[ids_2[0]]
        classified = _classify_pair(
            rep_1.exact,
            rep_1.skeleton,
            rep_1.numbers,
            rep_1.exact_trigrams,
            rep_1.skeleton_trigrams,
            rep_2,
            exact_bg_a=rep_1.exact_bigrams,
            math_atoms_a=rep_1.math_atoms,
            stem_exact_a=rep_1.stem_exact,
            has_options_a=rep_1.has_options,
            atom_doc_freq=inv.atom_doc_freq,
            total_docs=total_docs,
        )
        if classified is None:
            return
        kind, score = classified
        if kind == "duplicate":
            for pid_1 in ids_1:
                for pid_2 in ids_2:
                    if _not_dismissed(pid_1, pid_2):
                        dup_adj[pid_1][pid_2] = dup_adj[pid_2][pid_1] = score
            return
        skel_bucket = (
            (rep_1.skeleton, rep_2.skeleton) if rep_1.skeleton <= rep_2.skeleton else (rep_2.skeleton, rep_1.skeleton)
        )
        if len(ids_1) * len(ids_2) <= MAX_VARIANT_SUGGESTIONS:
            for pid_1 in ids_1:
                for pid_2 in ids_2:
                    if _variant_pair_eligible(pid_1, pid_2):
                        lo, hi = (pid_1, pid_2) if pid_1 < pid_2 else (pid_2, pid_1)
                        variant_pairs.append((score, lo, hi, skel_bucket))
            return
        merged = sorted([(p, 1) for p in ids_1] + [(p, 2) for p in ids_2])
        emitted = 0
        for idx, (lo, side_lo) in enumerate(merged):
            if emitted >= MAX_VARIANT_SUGGESTIONS:
                break
            for hi, side_hi in merged[idx + 1 :]:
                if side_hi == side_lo or not _variant_pair_eligible(lo, hi):
                    continue
                variant_pairs.append((score, lo, hi, skel_bucket))
                emitted += 1
                if emitted >= MAX_VARIANT_SUGGESTIONS:
                    break

    for skel, exacts in inv.skel_exacts.items():
        if len(exacts) < 2:
            continue
        if len(exacts) <= MAX_VARIANT_SUGGESTIONS:
            for idx, ex_a in enumerate(exacts):
                for ex_b in exacts[idx + 1 :]:
                    _record_classified_exact_pair(ex_a, ex_b)
            continue
        by_multiset: dict[tuple[str, ...], list[str]] = defaultdict(list)
        for ex in exacts:
            by_multiset[tuple(sorted(docs[inv.exact[ex][0]].numbers))].append(ex)
        for bucket in by_multiset.values():
            for idx, ex_a in enumerate(bucket):
                for ex_b in bucket[idx + 1 :]:
                    _record_classified_exact_pair(ex_a, ex_b)
        if len(skel) >= MIN_VARIANT_LEN:
            pid_multiset = {pid: tuple(sorted(docs[pid].numbers)) for ex in exacts for pid in inv.exact[ex]}
            sorted_pids = sorted(pid_multiset)
            emitted = 0
            same_bucket = (skel, skel)
            for idx, lo in enumerate(sorted_pids):
                if emitted >= MAX_VARIANT_SUGGESTIONS:
                    break
                m_lo = pid_multiset[lo]
                for hi in sorted_pids[idx + 1 :]:
                    if pid_multiset[hi] == m_lo or not _variant_pair_eligible(lo, hi):
                        continue
                    variant_pairs.append((1.0, lo, hi, same_bucket))
                    emitted += 1
                    if emitted >= MAX_VARIANT_SUGGESTIONS:
                        break

    seen_skel_pairs: set[tuple[str, str]] = set()
    max_atom_df = max(6, total_docs // 50)
    for skel_a, exacts_a in inv.skel_exacts.items():
        rep_a = docs[inv.exact[exacts_a[0]][0]]
        union_atoms: set[str] = set()
        for ex in exacts_a:
            union_atoms.update(docs[inv.exact[ex][0]].math_atoms)
        cand_skels = _expand_candidate_skeletons(
            skel_a,
            rep_a.stem_exact,
            rep_a.skeleton_trigrams,
            frozenset(a for a in union_atoms if inv.atom_doc_freq.get(a, 0) <= max_atom_df),
            inv,
            total_docs,
        )
        for skel_b in cand_skels:
            if skel_b == skel_a:
                continue
            skel_pair = (skel_a, skel_b) if skel_a < skel_b else (skel_b, skel_a)
            if skel_pair in seen_skel_pairs:
                continue
            seen_skel_pairs.add(skel_pair)
            for ex_a in exacts_a:
                for ex_b in inv.skel_exacts[skel_b]:
                    _record_classified_exact_pair(ex_a, ex_b)

    visited: set[str] = set()
    duplicate_groups: list[dict[str, Any]] = []
    for seed in sorted(dup_adj):
        if seed in visited:
            continue
        stack = [seed]
        comp: list[str] = []
        visited.add(seed)
        best_score = 0.0
        degree_sum = 0
        while stack:
            cur = stack.pop()
            comp.append(cur)
            degree_sum += len(dup_adj[cur])
            for nxt, score in dup_adj[cur].items():
                best_score = max(best_score, score)
                if nxt not in visited:
                    visited.add(nxt)
                    stack.append(nxt)
        if len(comp) < 2:
            continue
        comp.sort(key=lambda pid: (not docs[pid].has_answer, -len(docs[pid].tags), docs[pid].short_id, pid))
        # Previously every unscored pair in a connected component contributed 0.92.
        if degree_sum < len(comp) * (len(comp) - 1):
            best_score = max(best_score, 0.92)
        duplicate_groups.append(
            {
                "keep_suggested_id": comp[0],
                "score": best_score,
                "items": [_doc_match_payload(docs[pid], "duplicate", best_score) for pid in comp],
            }
        )
    duplicate_groups.sort(key=lambda g: (-g["score"], g["keep_suggested_id"]))

    variant_pairs.sort(key=lambda row: (-row[0], row[1], row[2]))
    bucket_counts: Counter[tuple[str, str]] = Counter()
    selected_variants: list[tuple[float, str, str]] = []
    deferred_variants: list[tuple[float, str, str]] = []
    max_per_bucket = 12
    for score, pid_a, pid_b, skel_bucket in variant_pairs:
        if len(selected_variants) < MAX_VARIANT_SUGGESTIONS and bucket_counts[skel_bucket] < max_per_bucket:
            bucket_counts[skel_bucket] += 1
            selected_variants.append((score, pid_a, pid_b))
        elif len(selected_variants) + len(deferred_variants) < MAX_VARIANT_SUGGESTIONS * 2:
            deferred_variants.append((score, pid_a, pid_b))
    if len(selected_variants) < MAX_VARIANT_SUGGESTIONS and deferred_variants:
        needed = MAX_VARIANT_SUGGESTIONS - len(selected_variants)
        selected_variants.extend(deferred_variants[:needed])
        selected_variants.sort(key=lambda row: (-row[0], row[1], row[2]))

    variant_suggestions = [
        {
            "score": score,
            "a": _doc_match_payload(docs[pid_a], "variant", score),
            "b": _doc_match_payload(docs[pid_b], "variant", score),
        }
        for score, pid_a, pid_b in selected_variants
    ]
    variant_groups: list[dict[str, Any]] = [
        {"variant_group_id": vg, "items": sorted(items, key=lambda it: str(it.get("short_id") or ""))}
        for vg, items in sorted(group_members.items())
        if len(items) >= 2
    ]
    return {
        "duplicate_groups": duplicate_groups,
        "variant_suggestions": variant_suggestions,
        "variant_groups": variant_groups,
    }


def _publication_summary_payload(pub: PublishedQuestion) -> dict[str, Any]:
    content = pub.content if isinstance(pub.content, dict) else {}
    extras = pub.extras if isinstance(pub.extras, dict) else {}
    raw_opts = content.get("options")
    options = {str(k): str(v) for k, v in raw_opts.items() if v} if isinstance(raw_opts, dict) else {}
    stem = str(content.get("stem") or "").strip()
    answer = str(content.get("answer") or "").strip()
    return {
        "publication_id": str(pub.pk),
        "short_id": library.short_id_for(pub.pk),
        "source_filename": str(pub.source_filename or ""),
        "number": pub.number,
        "question_type": str(pub.question_type or "unknown"),
        "question_type_label": qtypes.TYPE_LABELS.get(str(pub.question_type or "unknown"), "题型未定"),
        "stem": stem,
        "options": options,
        "answer": answer[:240],
        "has_answer": bool(answer) or bool(str(extras.get("solution_id") or "").strip()),
        "tags": list(library.tags_of(extras)),
        "variant_group_id": str(extras.get("variant_group_id") or "").strip(),
        "is_source_image": content.get("body_mode") == "source_image" and not stem,
    }


def find_similar_for_publication(publication_id: str, *, limit: int = DEFAULT_SIMILAR_RESULTS) -> dict[str, Any]:
    """Find the top-K most similar published questions in the library for a single target publication."""
    try:
        pub_uuid = uuid.UUID(str(publication_id))
    except (ValueError, AttributeError):
        raise SimilarityError("题目编号格式不正确") from None
    try:
        lim = max(1, min(MAX_SIMILAR_RESULTS, int(limit)))
    except (TypeError, ValueError):
        lim = DEFAULT_SIMILAR_RESULTS

    target_pub = get_object_or_404(PublishedQuestion, pk=pub_uuid, status=PublishedQuestion.Status.PUBLISHED)
    target_extras = target_pub.extras if isinstance(target_pub.extras, dict) else {}
    target_id = str(target_pub.pk)
    target_vg = str(target_extras.get("variant_group_id") or "").strip()
    target_dismissed = {str(x) for x in (target_extras.get("dismissed_similarity_ids") or []) if x}
    vg_peer_ids: set[str] = set()
    if target_vg:
        vg_peer_ids = {
            str(pk)
            for pk in PublishedQuestion.objects.filter(
                status=PublishedQuestion.Status.PUBLISHED, extras__variant_group_id=target_vg
            )
            .exclude(pk=target_pub.pk)
            .values_list("id", flat=True)
        }

    docs, inv = _indexed_library()
    target_payload = _publication_summary_payload(target_pub)
    target_doc = docs.get(target_id)

    def _attach_peer_flags(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not rows:
            return rows
        row_ids = [item["publication_id"] for item in rows]
        extras_by_id = {
            str(pk): (ex if isinstance(ex, dict) else {})
            for pk, ex in PublishedQuestion.objects.filter(pk__in=row_ids).values_list("id", "extras")
        }
        for item in rows:
            pid = item["publication_id"]
            peer_ex = extras_by_id.get(pid, {})
            peer_dismissed = {str(x) for x in (peer_ex.get("dismissed_similarity_ids") or []) if x}
            item["variant_group_id"] = str(peer_ex.get("variant_group_id") or "").strip()
            item["already_variant_peer"] = pid in vg_peer_ids
            item["dismissed"] = (pid in target_dismissed) or (target_id in peer_dismissed)
        return rows

    if target_doc is None:
        t_tags = target_payload["tags"]
        if t_tags:
            tag_hits: Counter[str] = Counter()
            for tag in t_tags:
                for pid in inv.by_tag.get(tag, ()):
                    if pid != target_id:
                        tag_hits[pid] += 1
            ranked_tag_ids = sorted(tag_hits, key=lambda pid: (-tag_hits[pid], docs[pid].short_id, pid))[:lim]
            tag_items: list[dict[str, Any]] = []
            for pid in ranked_tag_ids:
                doc_b = docs[pid]
                same_tags = [t for t in t_tags if t in doc_b.tags]
                score = round(len(same_tags) / len(set(t_tags) | set(doc_b.tags)), 4)
                payload = _doc_match_payload(doc_b, "tag_related", score)
                payload["same_tags"] = same_tags
                payload["reasons"] = [f"同标签({len(same_tags)})"]
                tag_items.append(payload)
            return {
                "ok": True,
                "mode": "tag_fallback",
                "notice": "该题暂无文字题干，以下按相同标签列出相近题目（可先右键「AI 识别转文字」再按题面比对）。",
                "target": target_payload,
                "items": _attach_peer_flags(tag_items),
            }
        return {
            "ok": True,
            "mode": "no_text",
            "notice": "该题为原图题且暂无文字题干或标签，可先右键「AI 识别转文字」后再查找相似题。",
            "target": target_payload,
            "items": [],
        }

    total_docs = len(docs)
    total_skels = len(inv.skel_exacts)
    max_atom_df_sim = max(20, total_docs // 20)
    max_skel_atom_df_sim = max(25, total_docs // 15)

    cand_pids: set[str] = set(inv.exact.get(target_doc.exact, ()))
    for ex in inv.skel_exacts.get(target_doc.skeleton, ()):
        cand_pids.update(inv.exact.get(ex, ()))
    cand_pids.update(vg_peer_ids)

    for sk in _candidate_ids_for(target_doc.skeleton_trigrams, inv.trigrams, total_skels, top_k=160, min_ratio_div=10):
        for ex in inv.skel_exacts.get(sk, ()):
            cand_pids.update(inv.exact.get(ex, ()))
    if target_doc.stem_exact:
        for sk in _candidate_ids_for(
            _trigrams(target_doc.stem_exact), inv.stem_trigrams, total_skels, top_k=40, min_ratio_div=6
        ):
            for ex in inv.skel_exacts.get(sk, ()):
                cand_pids.update(inv.exact.get(ex, ()))
    for atom in target_doc.math_atoms:
        if inv.atom_doc_freq.get(atom, 0) <= max_atom_df_sim:
            for sk in inv.math_atoms.get(atom, ()):
                for ex in inv.skel_exacts.get(sk, ()):
                    cand_pids.update(inv.exact.get(ex, ()))
    for satom in target_doc.skel_math_atoms:
        if inv.skel_atom_doc_freq.get(satom, 0) <= max_skel_atom_df_sim:
            for sk in inv.skel_math_atoms.get(satom, ()):
                for ex in inv.skel_exacts.get(sk, ()):
                    cand_pids.update(inv.exact.get(ex, ()))
    if target_doc.tags:
        tag_peer_hits: Counter[str] = Counter()
        for tag in target_doc.tags:
            for pid in inv.by_tag.get(tag, ()):
                if pid != target_id:
                    tag_peer_hits[pid] += 1
        cand_pids.update(pid for pid, _cnt in tag_peer_hits.most_common(80))

    cand_pids.discard(target_id)
    target_tag_set = set(target_doc.tags)
    scored: list[tuple[int, float, str, str, dict[str, Any]]] = []

    for pid in cand_pids:
        if pid not in docs:
            continue
        doc_b = docs[pid]
        same_tags = [t for t in target_doc.tags if t in doc_b.tags]
        tag_jacc = (len(same_tags) / len(target_tag_set | set(doc_b.tags))) if (target_tag_set and doc_b.tags) else 0.0
        shared_rare_exact = {
            a for a in (target_doc.math_atoms & doc_b.math_atoms) if inv.atom_doc_freq.get(a, 0) <= max_atom_df_sim
        }
        shared_rare_skel = {
            sa
            for sa in (target_doc.skel_math_atoms & doc_b.skel_math_atoms)
            if inv.skel_atom_doc_freq.get(sa, 0) <= max_skel_atom_df_sim
        }
        classified = _classify_pair(
            target_doc.exact,
            target_doc.skeleton,
            target_doc.numbers,
            target_doc.exact_trigrams,
            target_doc.skeleton_trigrams,
            doc_b,
            exact_bg_a=target_doc.exact_bigrams,
            math_atoms_a=target_doc.math_atoms,
            stem_exact_a=target_doc.stem_exact,
            has_options_a=target_doc.has_options,
            atom_doc_freq=inv.atom_doc_freq,
            total_docs=total_docs,
        )
        reasons: list[str] = []
        if classified is not None:
            kind, score = classified
            priority = 0 if kind == "duplicate" else 1
            if kind == "duplicate":
                reasons.append("原题高度一致" if score >= 0.96 else "核心算式与题干一致")
            else:
                reasons.append("共享核心算式 · 同题改问" if shared_rare_exact else "题干/骨架高度相似")
        else:
            skel_ratio = SequenceMatcher(None, target_doc.skeleton, doc_b.skeleton, autojunk=False).ratio()
            bg_dice = _dice(target_doc.exact_bigrams, doc_b.exact_bigrams)
            skel_bg_dice = _dice(target_doc.skeleton_bigrams, doc_b.skeleton_bigrams)
            atom_score = 0.0
            if target_doc.math_atoms and doc_b.math_atoms:
                atom_score = max(
                    atom_score,
                    _containment(target_doc.math_atoms, doc_b.math_atoms) * 0.45 + (0.25 if shared_rare_exact else 0.0),
                )
            if target_doc.skel_math_atoms and doc_b.skel_math_atoms:
                atom_score = max(
                    atom_score,
                    _containment(target_doc.skel_math_atoms, doc_b.skel_math_atoms) * 0.35
                    + (0.15 if shared_rare_skel else 0.0),
                )
            base_score = max(
                skel_ratio, 0.55 * bg_dice + 0.45 * skel_bg_dice, min(0.76, 0.30 * skel_bg_dice + atom_score)
            )
            score = round(min(0.77, base_score + 0.08 * tag_jacc), 4)
            if score < 0.16 and not same_tags:
                continue
            kind = "similar"
            priority = 2
            if shared_rare_exact:
                reasons.append("共享核心算式")
            elif shared_rare_skel:
                reasons.append("共享公式结构")
            if max(skel_ratio, bg_dice, skel_bg_dice) >= 0.45:
                reasons.append("题干表述相近")

        if same_tags:
            reasons.append(f"同标签({len(same_tags)})")

        payload = _doc_match_payload(doc_b, kind, score)
        payload["same_tags"] = same_tags
        payload["reasons"] = reasons
        scored.append((priority, -score, doc_b.short_id, doc_b.pub_id, payload))

    scored.sort(key=lambda row: (row[0], row[1], row[2], row[3]))
    top_items = _attach_peer_flags([row[4] for row in scored[:lim]])
    return {"ok": True, "mode": "text", "notice": "", "target": target_payload, "items": top_items}


class SimilarityError(ValueError):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _first_page_idx(regions: list[dict[str, Any]], content: dict[str, Any] | None = None) -> int:
    for item in regions:
        if isinstance(item, dict) and type(item.get("page_idx")) is int and item["page_idx"] >= 0:
            return int(item["page_idx"])
    if isinstance(content, dict):
        for item in content.get("sources") or []:
            if isinstance(item, dict) and type(item.get("page_idx")) is int and item["page_idx"] >= 0:
                return int(item["page_idx"])
    return 0


def snapshot_question_evidence(
    target_pub: PublishedQuestion,
    *,
    paper: Paper | None,
    source_filename: str,
    question_id: int | None,
    number: int | None,
    regions: list[dict[str, Any]],
    figures: list[dict[str, Any]],
    content: dict[str, Any] | None = None,
    fallback_image_path: Path | None = None,
    note: str = "",
) -> dict[str, Any]:
    """Snapshot the source question's handwritten crop PNG into target_pub's library folder."""
    ev_id = uuid.uuid4().hex[:12]
    crop_name = f"evidence-{ev_id}.png"
    target_dir = Path(settings.DATA_ROOT) / "library" / str(target_pub.pk)
    target_dir.mkdir(parents=True, exist_ok=True)
    saved_crop_name = ""

    valid_regions = [
        {"page_idx": int(r["page_idx"]), "bbox": [float(v) for v in r["bbox"]]}
        for r in (regions or [])
        if isinstance(r, dict)
        and type(r.get("page_idx")) is int
        and r["page_idx"] >= 0
        and isinstance(r.get("bbox"), list)
        and len(r["bbox"]) == 4
    ]
    if paper is not None and valid_regions:
        try:
            store = PageStore(paper)
            rendered, _layout = imaging.stack_regions(valid_regions, store.load)
            rendered.save(target_dir / crop_name, format="PNG", optimize=False, compress_level=3)
            saved_crop_name = crop_name
        except Exception:  # noqa: BLE001 — fall back when source pages are missing
            saved_crop_name = ""

    if not saved_crop_name and fallback_image_path is not None and fallback_image_path.is_file():
        try:
            shutil.copyfile(fallback_image_path, target_dir / crop_name)
            saved_crop_name = crop_name
        except OSError:
            saved_crop_name = ""

    clean_figures = [
        {"slot": f.get("slot") or "stem", "page_idx": f.get("page_idx"), "bbox": list(f.get("bbox") or [])}
        for f in (figures or [])
        if isinstance(f, dict) and type(f.get("page_idx")) is int and isinstance(f.get("bbox"), list)
    ]
    return {
        "id": ev_id,
        "paper_id": str(paper.pk) if paper is not None else "",
        "source_filename": str(source_filename or "未命名资料"),
        "question_id": question_id,
        "number": number,
        "page_idx": _first_page_idx(valid_regions, content),
        "regions": valid_regions,
        "figures": clean_figures,
        "crop_file": saved_crop_name,
        "crop_url": f"/api/library/{target_pub.pk}/evidence/{ev_id}.png" if saved_crop_name else "",
        "note": str(note or "")[:200],
        "archived_at": timezone.now().isoformat(),
    }


def _dedup_evidence_append(existing: list[dict[str, Any]], entry: dict[str, Any]) -> tuple[list[dict[str, Any]], bool]:
    items = [deepcopy(item) for item in existing if isinstance(item, dict)]
    pid = str(entry.get("paper_id") or "")
    qid = entry.get("question_id")
    if pid and qid is not None:
        for cur in items:
            if str(cur.get("paper_id") or "") == pid and cur.get("question_id") == qid:
                return items, False
    items.append(entry)
    return items, True


def _adopt_answer_if_missing(target_pub: PublishedQuestion, answer_text: str, analysis_text: str) -> None:
    if library.has_formal_answer(target_pub.content, target_pub.extras):
        return
    clean_ans = str(answer_text or "").strip()
    clean_ana = str(analysis_text or "").strip()
    if not clean_ans and not clean_ana:
        return
    content = deepcopy(target_pub.content or {})
    if clean_ans:
        content["answer"] = clean_ans
    if clean_ana and not str(content.get("analysis") or "").strip():
        content["analysis"] = clean_ana
    target_pub.content = content
    target_pub.content_hash = library.content_hash(content)
    target_pub.search_text = library._search_text(content, target_pub.extras)


def merge_review_question_into_publication(question_id: int, target_publication_id: str) -> dict[str, Any]:
    """Archive a review card's handwritten crop into an existing library question without duplicating."""
    from .views import _soft_delete_questions, invalidate_paper_detail_cache, paper_json

    try:
        target_uuid = uuid.UUID(str(target_publication_id))
    except (ValueError, AttributeError):
        raise SimilarityError("目标题库题目编号不正确") from None

    with transaction.atomic():
        question = get_object_or_404(Question.objects.select_for_update().select_related("paper"), pk=question_id)
        if question.paper.status != Paper.Status.READY:
            raise SimilarityError("任务正在处理中，请完成后再合并证据", 409)
        if PublishedQuestion.objects.filter(question=question, status=PublishedQuestion.Status.PUBLISHED).exists():
            raise SimilarityError("这道题已经独立入库；请直接在题库整理中合并", 409)
        target_pub = get_object_or_404(
            PublishedQuestion.objects.select_for_update(), pk=target_uuid, status=PublishedQuestion.Status.PUBLISHED
        )
        regions = list(question.regions or [])
        figures = list(question.figures or [])
        extras = deepcopy(target_pub.extras if isinstance(target_pub.extras, dict) else {})
        existing = list(extras.get("evidence_sources") or [])
        existing_match = next(
            (
                item
                for item in existing
                if isinstance(item, dict)
                and str(item.get("paper_id") or "") == str(question.paper_id)
                and item.get("question_id") == question.pk
            ),
            None,
        )
        if existing_match is None:
            fallback_crop = None
            if question.body_mode == "source_image":
                imgs = (question.read_a or {}).get("question_images") or []
                if imgs and isinstance(imgs[0], dict) and imgs[0].get("file"):
                    fallback_crop = (
                        Path(settings.DATA_ROOT) / str(question.paper_id) / "question-images" / str(imgs[0]["file"])
                    )
            entry = snapshot_question_evidence(
                target_pub,
                paper=question.paper,
                source_filename=question.paper.display_name,
                question_id=question.pk,
                number=question.number,
                regions=regions,
                figures=figures,
                fallback_image_path=fallback_crop,
            )
            extras["evidence_sources"], _added = _dedup_evidence_append(existing, entry)
        else:
            entry = existing_match
        target_pub.extras = extras
        _adopt_answer_if_missing(target_pub, question.answer, question.analysis)
        target_pub.search_text = library._search_text(target_pub.content, target_pub.extras)
        target_pub.save(update_fields=["content", "content_hash", "extras", "search_text"])

        batch, deleted = _soft_delete_questions(question.paper, [question.pk])
        short = library.short_id_for(target_pub.pk)
        batch.reason = f"已合并手写证据至题库 {short}"[:300]
        batch.save(update_fields=["reason"])

    invalidate_paper_detail_cache(question.paper_id)
    bump_similarity_revision()
    return {
        "ok": True,
        "deleted": deleted,
        "target_publication_id": str(target_pub.pk),
        "target_short_id": library.short_id_for(target_pub.pk),
        "evidence": entry,
        "undo_batch_id": str(batch.pk),
        "paper": paper_json(Paper.objects.get(pk=question.paper_id)),
    }


def merge_library_publications(keep_id: str, merge_ids: list[str]) -> dict[str, Any]:
    """Merge duplicate published items into keep_id, preserving all handwritten evidence & formal tags."""
    from . import library_tagging

    try:
        keep_uuid = uuid.UUID(str(keep_id))
        merge_uuids = [uuid.UUID(str(x)) for x in (merge_ids or []) if str(x) != str(keep_uuid)]
    except (ValueError, AttributeError):
        raise SimilarityError("请提供合法的题目编号") from None
    if not merge_uuids:
        raise SimilarityError("请至少选择一道要合并的重复题")

    with transaction.atomic():
        keep_pub = get_object_or_404(
            PublishedQuestion.objects.select_for_update(), pk=keep_uuid, status=PublishedQuestion.Status.PUBLISHED
        )
        victims = list(
            PublishedQuestion.objects.select_for_update()
            .select_related("paper")
            .filter(pk__in=merge_uuids, status=PublishedQuestion.Status.PUBLISHED)
        )
        if not victims:
            raise SimilarityError("要合并的题目不存在或已被撤回", 404)

        extras = deepcopy(keep_pub.extras if isinstance(keep_pub.extras, dict) else {})
        sources = list(extras.get("evidence_sources") or [])
        existing_tag_ids = set(
            LibraryTagAssignment.objects.filter(publication=keep_pub).values_list("tag_id", flat=True)
        )
        tags_adopted = False
        keep_dir = Path(settings.DATA_ROOT) / "library" / str(keep_pub.pk)

        for victim in victims:
            v_content = victim.content if isinstance(victim.content, dict) else {}
            v_extras = victim.extras if isinstance(victim.extras, dict) else {}
            # 1. Copy over any archived evidence already living on victim (multi-hop merge).
            for prev_ev in v_extras.get("evidence_sources") or []:
                if not isinstance(prev_ev, dict):
                    continue
                ev_copy = deepcopy(prev_ev)
                old_crop = str(ev_copy.get("crop_file") or "").strip()
                if old_crop:
                    src_path = Path(settings.DATA_ROOT) / "library" / str(victim.pk) / old_crop
                    if src_path.is_file():
                        new_ev_id = uuid.uuid4().hex[:12]
                        new_crop = f"evidence-{new_ev_id}.png"
                        keep_dir.mkdir(parents=True, exist_ok=True)
                        shutil.copyfile(src_path, keep_dir / new_crop)
                        ev_copy["id"] = new_ev_id
                        ev_copy["crop_file"] = new_crop
                        ev_copy["crop_url"] = f"/api/library/{keep_pub.pk}/evidence/{new_ev_id}.png"
                    else:
                        ev_copy["crop_file"] = ""
                        ev_copy["crop_url"] = ""
                sources, _ = _dedup_evidence_append(sources, ev_copy)

            # 2. Snapshot victim's own original paper crop/coordinates into keep_pub.
            fallback_crop = None
            q_imgs = v_content.get("question_images") or []
            if q_imgs and isinstance(q_imgs[0], dict) and q_imgs[0].get("file"):
                fallback_crop = Path(settings.DATA_ROOT) / "library" / str(victim.pk) / str(q_imgs[0]["file"])
            elif v_content.get("figures") and isinstance(v_content["figures"][0], dict):
                f0 = v_content["figures"][0].get("file")
                if f0:
                    fallback_crop = Path(settings.DATA_ROOT) / "library" / str(victim.pk) / str(f0)
            entry = snapshot_question_evidence(
                keep_pub,
                paper=victim.paper,
                source_filename=victim.source_filename or (victim.paper.display_name if victim.paper else "已入库原题"),
                question_id=victim.question_id,
                number=victim.number,
                regions=list(v_content.get("sources") or []),
                figures=list(v_content.get("figures") or []),
                content=v_content,
                fallback_image_path=fallback_crop,
            )
            sources, _ = _dedup_evidence_append(sources, entry)

            # 3. Adopt formal answer & solution/tags if keep_pub lacks them.
            _adopt_answer_if_missing(keep_pub, v_content.get("answer") or "", v_content.get("analysis") or "")
            if not library.has_formal_answer(keep_pub.content, extras):
                v_sol_id = v_extras.get("solution_id")
                if v_sol_id:
                    old_sol = LibrarySolution.objects.filter(pk=v_sol_id, publication=victim).first()
                    if old_sol is not None:
                        copied_sol = LibrarySolution.objects.create(
                            publication=keep_pub,
                            parent=None,
                            fingerprint=library.generation_fingerprint(keep_pub.content, keep_pub.pk),
                            answer=old_sol.answer,
                            analysis=old_sol.analysis,
                            figures=[],
                        )
                        extras["solution_id"] = str(copied_sol.pk)

            for assign in LibraryTagAssignment.objects.filter(publication=victim, needs_review=False):
                if assign.tag_id not in existing_tag_ids:
                    adopted_row = LibraryTagAssignment.objects.create(
                        publication=keep_pub,
                        tag_id=assign.tag_id,
                        scope=deepcopy(assign.scope or {}),
                        source=assign.source,
                        generation_source=assign.generation_source,
                        rationale=assign.rationale,
                        evidence=assign.evidence,
                        needs_review=False,
                    )
                    library_tagging.restore_assignment_timestamps(adopted_row, assign.created_at, assign.updated_at)
                    existing_tag_ids.add(assign.tag_id)
                    tags_adopted = True
                elif assign.created_at is not None:
                    kept_row = LibraryTagAssignment.objects.filter(publication=keep_pub, tag_id=assign.tag_id).first()
                    if kept_row is not None and (
                        kept_row.created_at is None or assign.created_at < kept_row.created_at
                    ):
                        library_tagging.restore_assignment_timestamps(kept_row, created_at=assign.created_at)

            if victim.last_viewed_at is not None and (
                keep_pub.last_viewed_at is None or victim.last_viewed_at > keep_pub.last_viewed_at
            ):
                keep_pub.last_viewed_at = victim.last_viewed_at
            if victim.view_count:
                keep_pub.view_count = int(keep_pub.view_count or 0) + int(victim.view_count or 0)

            library.withdraw(victim)

        extras["evidence_sources"] = sources
        keep_pub.extras = extras
        keep_pub.search_text = library._search_text(keep_pub.content, keep_pub.extras)
        keep_pub.save(
            update_fields=["content", "content_hash", "extras", "search_text", "last_viewed_at", "view_count"]
        )
        if tags_adopted:
            library_tagging._sync_projection(keep_pub.pk)
            keep_pub.refresh_from_db()

    bump_similarity_revision()
    return {
        "ok": True,
        "keep": library.publication_json(keep_pub),
        "merged_ids": [str(v.pk) for v in victims],
        "evidence_count": len((keep_pub.extras or {}).get("evidence_sources") or []),
    }


def remove_evidence_source(publication_id: str, evidence_id: str) -> dict[str, Any]:
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,40}", str(evidence_id or "")):
        raise SimilarityError("证据编号格式不正确")
    with transaction.atomic():
        pub = get_object_or_404(PublishedQuestion.objects.select_for_update(), pk=publication_id)
        extras = deepcopy(pub.extras if isinstance(pub.extras, dict) else {})
        sources = [item for item in (extras.get("evidence_sources") or []) if isinstance(item, dict)]
        kept: list[dict[str, Any]] = []
        removed: dict[str, Any] | None = None
        for item in sources:
            if item.get("id") == evidence_id:
                removed = item
            else:
                kept.append(item)
        if removed is None:
            raise SimilarityError("找不到该条核验证据", 404)
        extras["evidence_sources"] = kept
        pub.extras = extras
        pub.save(update_fields=["extras"])
        crop_file = str(removed.get("crop_file") or "").strip()
        if crop_file:
            path = Path(settings.DATA_ROOT) / "library" / str(pub.pk) / crop_file
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
    bump_similarity_revision()
    return {"ok": True, "evidence_sources": kept}


def bind_variant_group(publication_ids: list[str]) -> dict[str, Any]:
    """Bind 2+ active published questions into one shared variant group."""
    try:
        uuids = list(dict.fromkeys(uuid.UUID(str(x)) for x in (publication_ids or [])))
    except (ValueError, AttributeError):
        raise SimilarityError("请提供合法的题目编号") from None
    if len(uuids) < 2:
        raise SimilarityError("至少需要两道题目才能互绑为变式题组")

    with transaction.atomic():
        pubs = list(
            PublishedQuestion.objects.select_for_update().filter(
                pk__in=uuids, status=PublishedQuestion.Status.PUBLISHED
            )
        )
        if len(pubs) < 2:
            raise SimilarityError("选中的题目中可绑定数不足两道（已撤回题目不能绑定）", 409)
        existing_groups = {
            str((p.extras or {}).get("variant_group_id") or "").strip()
            for p in pubs
            if isinstance(p.extras, dict) and str(p.extras.get("variant_group_id") or "").strip()
        }
        group_id = sorted(existing_groups)[0] if existing_groups else uuid.uuid4().hex[:12]
        # Pull in any existing peers belonging to other merged variant_group_ids cleanly.
        if len(existing_groups) > 1:
            extra_peers = list(
                PublishedQuestion.objects.select_for_update().filter(
                    status=PublishedQuestion.Status.PUBLISHED, extras__variant_group_id__in=list(existing_groups)
                )
            )
            seen = {p.pk for p in pubs}
            pubs.extend(peer for peer in extra_peers if peer.pk not in seen)

        for pub in pubs:
            extras = deepcopy(pub.extras if isinstance(pub.extras, dict) else {})
            extras["variant_group_id"] = group_id
            pub.extras = extras
            pub.save(update_fields=["extras"])

    bump_similarity_revision()
    return {"ok": True, "variant_group_id": group_id, "publication_ids": [str(p.pk) for p in pubs]}


def unbind_variant(publication_id: str) -> dict[str, Any]:
    """Remove a question from its variant group (cleaning up any leftover singleton)."""
    try:
        pub_uuid = uuid.UUID(str(publication_id))
    except (ValueError, AttributeError):
        raise SimilarityError("题目编号格式不正确") from None

    with transaction.atomic():
        pub = get_object_or_404(PublishedQuestion.objects.select_for_update(), pk=pub_uuid)
        extras = deepcopy(pub.extras if isinstance(pub.extras, dict) else {})
        group_id = str(extras.pop("variant_group_id", "") or "").strip()
        pub.extras = extras
        pub.save(update_fields=["extras"])
        if group_id:
            remaining = list(
                PublishedQuestion.objects.select_for_update().filter(
                    status=PublishedQuestion.Status.PUBLISHED, extras__variant_group_id=group_id
                )
            )
            if len(remaining) == 1:
                solo = remaining[0]
                solo_extras = deepcopy(solo.extras if isinstance(solo.extras, dict) else {})
                solo_extras.pop("variant_group_id", None)
                solo.extras = solo_extras
                solo.save(update_fields=["extras"])

    bump_similarity_revision()
    return {"ok": True, "publication_id": str(pub_uuid)}


def dismiss_similarity(a_id: str, b_id: str) -> dict[str, Any]:
    """Mark two library publications as unrelated / intentionally kept separate."""
    try:
        uid_a, uid_b = uuid.UUID(str(a_id)), uuid.UUID(str(b_id))
    except (ValueError, AttributeError):
        raise SimilarityError("题目编号格式不正确") from None
    if uid_a == uid_b:
        raise SimilarityError("不能对同一道题忽略相似")

    with transaction.atomic():
        pubs = list(
            PublishedQuestion.objects.select_for_update().filter(
                pk__in=[uid_a, uid_b], status=PublishedQuestion.Status.PUBLISHED
            )
        )
        by_id = {p.pk: p for p in pubs}
        pub_a, pub_b = by_id.get(uid_a), by_id.get(uid_b)
        if pub_a is None or pub_b is None:
            raise SimilarityError("目标题目不存在或已撤回", 404)
        for left, right in ((pub_a, pub_b), (pub_b, pub_a)):
            extras = deepcopy(left.extras if isinstance(left.extras, dict) else {})
            dismissed = list(dict.fromkeys([*(extras.get("dismissed_similarity_ids") or []), str(right.pk)]))
            extras["dismissed_similarity_ids"] = dismissed
            left.extras = extras
            left.save(update_fields=["extras"])

    bump_similarity_revision()
    return {"ok": True}


def set_review_similarity_preference(
    question_id: int, target_publication_id: str, mode: str, *, copy_tags: bool = False
) -> dict[str, Any]:
    """Dismiss a review-card similarity banner or mark it to auto-bind as a variant on publish."""
    from .views import invalidate_paper_detail_cache

    if mode not in {"keep_independent", "bind_variant"}:
        raise SimilarityError("操作类型不正确")
    try:
        target_uuid = uuid.UUID(str(target_publication_id))
    except (ValueError, AttributeError):
        raise SimilarityError("目标题库题目编号不正确") from None

    copied_count = 0
    with transaction.atomic():
        question = get_object_or_404(Question.objects.select_for_update(), pk=question_id)
        get_object_or_404(PublishedQuestion, pk=target_uuid, status=PublishedQuestion.Status.PUBLISHED)
        read_a = deepcopy(question.read_a if isinstance(question.read_a, dict) else {})
        update_fields = ["read_a", "updated_at"]
        if mode == "bind_variant":
            read_a["bind_variant_pub_id"] = str(target_uuid)
            read_a.pop("dismissed_similarity_ids", None)
            if copy_tags:
                source_tag_ids = [
                    str(tid)
                    for tid in LibraryTagAssignment.objects.filter(
                        publication_id=target_uuid, tag__active=True, needs_review=False
                    ).values_list("tag_id", flat=True)
                ]
                # 保留待审题已手选的标签顺序，只追加原题中尚未勾选的活跃标签
                existing_tags = [str(v).strip() for v in (question.intake_tag_ids or []) if str(v).strip()]
                seen = set(existing_tags)
                for tid in source_tag_ids:
                    if tid not in seen:
                        seen.add(tid)
                        existing_tags.append(tid)
                        copied_count += 1
                if copied_count > 0:
                    question.intake_tag_ids = existing_tags
                    update_fields.append("intake_tag_ids")
        else:
            dismissed = list(dict.fromkeys([*(read_a.get("dismissed_similarity_ids") or []), str(target_uuid)]))
            read_a["dismissed_similarity_ids"] = dismissed
            if read_a.get("bind_variant_pub_id") == str(target_uuid):
                read_a.pop("bind_variant_pub_id", None)
        question.read_a = read_a
        question.save(update_fields=update_fields)

    invalidate_paper_detail_cache(question.paper_id)
    return {
        "ok": True,
        "mode": mode,
        "bind_variant_pub_id": read_a.get("bind_variant_pub_id"),
        "dismissed_similarity_ids": read_a.get("dismissed_similarity_ids") or [],
        "intake_tags": [str(v) for v in (question.intake_tag_ids or []) if str(v).strip()],
        "copied_tag_count": copied_count,
    }


# ---------------------------------------------------------------- HTTP Views


def _json_error(error: Exception, status: int = 400) -> JsonResponse:
    code = getattr(error, "status", status)
    return JsonResponse({"error": str(error)}, status=code)


@csrf_exempt
def merge_duplicate_view(request, question_id: int):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _error, _guard

    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    target_id = str(payload.get("target_publication_id") or "").strip()
    if not target_id:
        return _error("请指定要合并进的原题编号")
    try:
        return JsonResponse(merge_review_question_into_publication(question_id, target_id))
    except (SimilarityError, ValueError, LookupError) as error:
        return _json_error(error)


@csrf_exempt
def review_similarity_preference_view(request, question_id: int):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _error, _guard

    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    target_id = str(payload.get("target_publication_id") or "").strip()
    mode = str(payload.get("mode") or "keep_independent").strip()
    copy_tags = bool(payload.get("copy_tags"))
    try:
        return JsonResponse(set_review_similarity_preference(question_id, target_id, mode, copy_tags=copy_tags))
    except (SimilarityError, ValueError) as error:
        return _json_error(error)


def dedup_scan_view(request):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    return JsonResponse(scan_library_clusters())


@csrf_exempt
def dedup_merge_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _error, _guard

    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    keep_id = str(payload.get("keep_id") or "").strip()
    merge_ids = payload.get("merge_ids")
    if not isinstance(merge_ids, list):
        return _error("merge_ids 必须是编号列表")
    try:
        return JsonResponse(merge_library_publications(keep_id, [str(x) for x in merge_ids]))
    except SimilarityError as error:
        return _json_error(error)


@csrf_exempt
def dedup_dismiss_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _error, _guard

    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    try:
        return JsonResponse(dismiss_similarity(str(payload.get("a_id") or ""), str(payload.get("b_id") or "")))
    except SimilarityError as error:
        return _json_error(error)


@csrf_exempt
def variants_bind_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _error, _guard

    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request)
    if payload is None or not isinstance(payload.get("publication_ids"), list):
        return _error("请提供 publication_ids 列表")
    try:
        return JsonResponse(bind_variant_group([str(x) for x in payload["publication_ids"]]))
    except SimilarityError as error:
        return _json_error(error)


@csrf_exempt
def variants_unbind_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _error, _guard

    rejected = _guard(request)
    if rejected is not None:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    try:
        return JsonResponse(unbind_variant(str(payload.get("publication_id") or "")))
    except SimilarityError as error:
        return _json_error(error)


def evidence_image_view(request, publication_id, evidence_id: str):
    if request.method == "DELETE":
        from .views import _guard

        rejected = _guard(request, json_body=False)
        if rejected is not None:
            return rejected
        try:
            return JsonResponse(remove_evidence_source(str(publication_id), evidence_id))
        except SimilarityError as error:
            return _json_error(error)
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET", "DELETE"])
    from .views import _file

    pub = get_object_or_404(PublishedQuestion, pk=publication_id)
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,40}", str(evidence_id or "")):
        raise Http404
    base_dir = (Path(settings.DATA_ROOT) / "library" / str(pub.pk)).resolve()
    path = (base_dir / f"evidence-{evidence_id}.png").resolve()
    if path.parent != base_dir or not path.is_file():
        raise Http404
    return _file(path, "image/png")


def similar_questions_view(request, publication_id):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    raw_limit = request.GET.get("limit", DEFAULT_SIMILAR_RESULTS)
    try:
        limit = int(raw_limit)
    except (TypeError, ValueError):
        limit = DEFAULT_SIMILAR_RESULTS
    try:
        return JsonResponse(find_similar_for_publication(str(publication_id), limit=limit))
    except SimilarityError as error:
        return _json_error(error)
