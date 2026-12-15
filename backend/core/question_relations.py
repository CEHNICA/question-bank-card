"""按正式题版本组织问题脉络。变式只展示一层，不进入推导链。"""

import re
from collections import defaultdict
from graphlib import CycleError, TopologicalSorter

from django.db import transaction
from django.db.models import Q

from . import library
from .models import PublishedQuestion, QuestionRelation

HANDOUT_INDENT_STEP_MM = 8.0
HANDOUT_MAX_DEPTH = 3

_BEGIN_ENV_RE = re.compile(r"\\begin\{([A-Za-z*]+)\}")


def _tokenize_math_segments(text: str) -> list[tuple[str, str]]:
    """Split text into atomic ('text' | 'math', chunk) segments.

    Longer delimiters (`$$`, `\\[`, `\\(`) are matched before shorter (`$`),
    matching KaTeX auto-render rules so truncation never cuts inside a formula
    or splits `$$` into a stray `$`.
    """
    segments: list[tuple[str, str]] = []
    n = len(text)
    i = 0
    buf_start = 0

    def flush_text(end: int) -> None:
        nonlocal buf_start
        if end > buf_start:
            segments.append(("text", text[buf_start:end]))
        buf_start = end

    while i < n:
        ch = text[i]
        # Escaped characters in plain text (e.g. \$) stay plain text.
        if ch == "\\" and i + 1 < n and text[i + 1] == "$":
            i += 2
            continue

        # 1. Display math: $$...$$
        if ch == "$" and i + 1 < n and text[i + 1] == "$":
            j = i + 2
            found = -1
            while j < n - 1:
                if text[j] == "\\" and j + 1 < n:
                    j += 2
                    continue
                if text[j] == "$" and text[j + 1] == "$":
                    found = j + 2
                    break
                j += 1
            if found != -1:
                flush_text(i)
                segments.append(("math", text[i:found]))
                i = found
                buf_start = i
                continue
            # Unclosed $$: advance past both $ so the second $ is not paired as inline math.
            i += 2
            continue

        # 2. Inline math: $...$ (respecting escapes and brace depth)
        if ch == "$":
            j = i + 1
            brace_depth = 0
            found = -1
            while j < n:
                cj = text[j]
                if cj == "\\" and j + 1 < n:
                    j += 2
                    continue
                if cj == "{":
                    brace_depth += 1
                    j += 1
                    continue
                if cj == "}":
                    brace_depth = max(0, brace_depth - 1)
                    j += 1
                    continue
                if cj == "$" and brace_depth == 0:
                    # Do not let a $$ start act as a closing single $ unless empty-ish;
                    # skip if immediately doubled inside an inline formula? Actually if
                    # next char is also $, it shouldn't close an inline $...$ unless balanced.
                    if j + 1 < n and text[j + 1] == "$":
                        j += 2
                        continue
                    found = j + 1
                    break
                j += 1
            if found != -1:
                flush_text(i)
                segments.append(("math", text[i:found]))
                i = found
                buf_start = i
                continue
            i += 1
            continue

        # 3. Display / inline LaTeX delimiters: \[...\] and \(...\)
        if ch == "\\" and i + 1 < n and text[i + 1] in ("[", "("):
            close_token = "\\]" if text[i + 1] == "[" else "\\)"
            j = i + 2
            found = -1
            while j < n - 1:
                if text[j : j + 2] == close_token:
                    found = j + 2
                    break
                if text[j] == "\\" and j + 1 < n:
                    j += 2
                    continue
                j += 1
            if found != -1:
                flush_text(i)
                segments.append(("math", text[i:found]))
                i = found
                buf_start = i
                continue
            i += 2
            continue

        # 4. Bare LaTeX environments: \begin{env}...\end{env}
        if ch == "\\" and text.startswith("\\begin{", i):
            match = _BEGIN_ENV_RE.match(text, i)
            if match:
                end_token = f"\\end{{{match.group(1)}}}"
                end_idx = text.find(end_token, match.end())
                if end_idx != -1:
                    found = end_idx + len(end_token)
                    flush_text(i)
                    segments.append(("math", text[i:found]))
                    i = found
                    buf_start = i
                    continue
            i += 1
            continue

        i += 1

    flush_text(n)
    return segments


def _clean_plain_tail(chunk: str) -> str:
    """Trim trailing whitespace, stray escape backslashes, or unmatched math openers."""
    out = chunk.rstrip()
    while out.endswith("\\") and not out.endswith("\\\\"):
        out = out[:-1].rstrip()
    # Strip any trailing unmatched $ / $$ or \( / \[ from broken plain-text suffix.
    while out.endswith("$"):
        out = out[:-1].rstrip()
    if out.endswith(("\\(", "\\[")):
        out = out[:-2].rstrip()
    return out


def truncate_math_stem(text: str, max_len: int = 160) -> str:
    """Truncate a math-containing stem at content-unit boundaries without breaking LaTeX."""
    raw = str(text or "")
    if not raw or max_len <= 0:
        return ""
    if len(raw) <= max_len:
        return raw

    segments = _tokenize_math_segments(raw)
    parts: list[str] = []
    used = 0
    truncated = False

    for idx, (kind, seg) in enumerate(segments):
        if kind == "math":
            if used + len(seg) <= max_len:
                parts.append(seg)
                used += len(seg)
            elif used == 0:
                # First segment itself is a long formula: keep it intact rather than splitting it.
                parts.append(seg)
                used += len(seg)
                if idx + 1 < len(segments):
                    truncated = True
                break
            else:
                truncated = True
                break
        else:
            if used + len(seg) <= max_len:
                parts.append(seg)
                used += len(seg)
            else:
                remaining = max_len - used
                piece = _clean_plain_tail(seg[:remaining])
                if piece:
                    parts.append(piece)
                truncated = True
                break

    result = "".join(parts).rstrip()
    if not truncated:
        return result
    # If the final piece is plain text, make sure it doesn't end in stray $ or \.
    if parts and not (parts[-1].endswith(("$", "\\)", "\\]")) or "\\end{" in parts[-1]):
        result = _clean_plain_tail(result)
    return f"{result}…" if result else "…"


def validate(edges):
    graph = TopologicalSorter()
    for parent, child, kind in edges:
        if parent == child or kind not in QuestionRelation.Type.values:
            raise ValueError("不能关联自身，请检查关系类型和题目。")
        if kind != "variant":
            graph.add(child, parent)
    try:
        graph.prepare()
    except CycleError:
        raise ValueError("这些关联会形成循环，请调整问题顺序。") from None


def active():
    return QuestionRelation.objects.filter(
        parent__status="published",
        child__status="published",
        parent__question__deleted_at__isnull=True,
        child__question__deleted_at__isnull=True,
        parent__question__isnull=False,
        child__question__isnull=False,
    )


def resolve(ref):
    pub = library.resolve_publication_ref(ref)
    if pub.status != "published" or not pub.question_id or pub.question.deleted_at:
        raise ValueError("题目已撤回、被替换或删除，请重新选择。")
    return pub


def carry(old_ids, new):
    # 在发布事务内转移两端，原题面和历史组卷不变。
    for field in ("parent", "child"):
        QuestionRelation.objects.filter(**{field + "_id__in": old_ids}).update(**{field: new})


@transaction.atomic
def handle(data):
    action = data.get("action")
    if action == "expand_chain":
        raw_ids = data.get("ids")
        if not isinstance(raw_ids, list) or not 1 <= len(raw_ids) <= 500:
            raise ValueError("请提供 1 到 500 道题目编号。")
        from .library_browse import BrowseError, normalize_ids

        try:
            ids = normalize_ids(raw_ids)
        except BrowseError as error:
            raise ValueError(str(error)) from None
        return expand_guiding_ids(ids)
    if action == "import":
        items = data.get("items")
        if not isinstance(items, list) or not 1 <= len(items) <= 200:
            raise ValueError("一次提交 1 到 200 条关联。")
        for index, item in enumerate(items, 1):
            if not isinstance(item, dict):
                raise ValueError(f"第 {index} 条关联不是对象。")
            try:
                handle({**item, "action": "add"})
            except ValueError as error:
                raise ValueError(f"第 {index} 条关联处理失败，整批未保存。{error}") from error
        return {"processed": len(items)}
    root = resolve(data.get("parent_id"))
    if action == "tree":
        return tree(root, data.get("direct") is True)
    if action == "reorder":
        rows = list(active().filter(parent=root))
        order = [str(row.pk) for row in rows]
        ids = data.get("ids")
        if (
            not isinstance(ids, list)
            or not all(isinstance(i, str) for i in ids)
            or data.get("previous") != order
            or sorted(ids) != sorted(order)
        ):
            raise ValueError("关联已变化，请重新展开后排序。")
        positions = {pk: index for index, pk in enumerate(ids, 1)}
        for row in rows:
            row.sort_order = positions[str(row.pk)]
        QuestionRelation.objects.bulk_update(rows, ["sort_order"])
        return {"count": len(rows)}
    if action not in ("add", "remove"):
        raise ValueError("请选择添加、移除或查看问题脉络。")
    child = resolve(data.get("child_id"))
    kind = data.get("relation_type", "guiding")
    edge = (root.pk, child.pk, kind)
    validate([edge])
    key = {"parent": root, "child": child, "relation_type": kind}
    if action == "remove":
        removed, _ = QuestionRelation.objects.filter(**key).delete()
        return {"removed": removed}
    order = data.get("sort_order", 0)
    note = data.get("note", "")
    if type(order) is not int or not 0 <= order <= 2147483647 or not isinstance(note, str) or len(note) > 200:
        raise ValueError("顺序须为非负整数，关系说明最多 200 字。")
    if data.get("append") is True:
        if QuestionRelation.objects.filter(**key).exists():
            raise ValueError("这条关联已存在。")
        last = active().filter(parent=root).order_by("-sort_order").first()
        order = min(last.sort_order + 1, 2147483647) if last else 1
    validate([*active().values_list("parent_id", "child_id", "relation_type"), edge])
    row, created = QuestionRelation.objects.update_or_create(
        **key, defaults={"sort_order": order, "note": note.strip()}
    )
    return {"id": str(row.pk), "created": created}


def tree(root, direct=False):
    # 共享子问只返回一次，避免多父级逐层展开时指数增长。
    query = active()
    if direct:
        query = query.filter(Q(parent=root) | Q(child=root))
    outgoing = defaultdict(list)
    parents = []
    for pk, p, c, kind, order, note in query.values_list(
        "id", "parent_id", "child_id", "relation_type", "sort_order", "note"
    ):
        edge = {
            "id": str(pk),
            "parent_id": str(p),
            "child_id": str(c),
            "relation_type": kind,
            "sort_order": order,
            "note": note,
        }
        outgoing[p].append((c, edge))
        if c == root.pk:
            parents.append(edge)
    pending = [root.pk]
    visited = set()
    edges = []
    while pending:
        current = pending.pop()
        if current in visited:
            continue
        visited.add(current)
        for child, edge in outgoing[current]:
            edges.append(edge)
            if not direct and edge["relation_type"] != "variant":
                pending.append(child)
    ids = {str(root.pk)} | {e["parent_id"] for e in parents} | {e["child_id"] for e in edges}
    nodes = {}
    for pub in PublishedQuestion.objects.filter(pk__in=ids).only("id", "content", "links", "number"):
        nodes[str(pub.pk)] = {
            "short_id": library.short_id_for(pub.pk),
            "number": pub.number,
            "stem": truncate_math_stem(str(pub.content.get("stem") or ""), 160),
            "links": pub.links or [],
        }
    return {"root": str(root.pk), "nodes": nodes, "parents": parents, "edges": edges}


def guiding_edges_for(ids: list[str]) -> list[dict]:
    """返回所选题目集合内部的全部有效 guiding 边（按 sort_order 升序）。"""
    clean_ids = [str(item) for item in ids if item]
    if not clean_ids:
        return []
    rows = (
        active()
        .filter(relation_type=QuestionRelation.Type.GUIDING, parent_id__in=clean_ids, child_id__in=clean_ids)
        .order_by("sort_order", "created_at", "id")
        .values_list("parent_id", "child_id", "relation_type", "sort_order", "note")
    )
    return [
        {
            "parent_id": str(parent_id),
            "child_id": str(child_id),
            "relation_type": kind,
            "sort_order": int(sort_order or 0),
            "note": str(note or "").strip(),
        }
        for parent_id, child_id, kind, sort_order, note in rows
    ]


def expand_guiding_ids(ids: list[str]) -> dict:
    """给定一组题号，递归补齐其全部未入篮的有效 guiding 引导子问。"""
    ordered_ids = list(dict.fromkeys(str(item) for item in ids if item))
    if not ordered_ids:
        return {"ids": [], "added_ids": [], "added_count": 0, "guiding_edges": []}
    outgoing: dict[str, list[str]] = defaultdict(list)
    for parent_id, child_id in (
        active()
        .filter(relation_type=QuestionRelation.Type.GUIDING)
        .order_by("sort_order", "created_at", "id")
        .values_list("parent_id", "child_id")
    ):
        outgoing[str(parent_id)].append(str(child_id))
    original = set(ordered_ids)
    expanded: list[str] = []
    added: list[str] = []
    emitted: set[str] = set()
    visited_missing: set[str] = set()

    def collect_missing(parent_id: str) -> None:
        for child_id in outgoing.get(parent_id, ()):
            if child_id in original:
                continue
            if child_id in visited_missing:
                continue
            visited_missing.add(child_id)
            if child_id not in emitted:
                emitted.add(child_id)
                expanded.append(child_id)
                added.append(child_id)
            collect_missing(child_id)

    for qid in ordered_ids:
        if qid not in emitted:
            emitted.add(qid)
            expanded.append(qid)
        collect_missing(qid)

    return {
        "ids": expanded,
        "added_ids": added,
        "added_count": len(added),
        "guiding_edges": guiding_edges_for(expanded),
    }


def handout_layout(ids: list[str], edges: list[dict] | None = None) -> list[dict]:
    """按讲义主线问题树计算缩进层级与层级题号（与前端 ExamExport.handoutEntries 同构）。

    规则：
    1. 仅使用两端均在 `ids` 内的 `guiding` 边；
    2. 入度为 0 的节点为主线根题（depth=0，编号 1、2…），保持在 `ids` 中的原顺序；
    3. 按 `sort_order` 升序做 DFS 先序遍历，子问层级编号 1.1、1.1.1…，视觉缩进封顶 3 级（24mm）；
    4. 共享子问（DAG 多父级）只归属首次命中的父题，绝不重复输出，确保 len(output) == len(ids)。
    """
    ordered_ids = list(dict.fromkeys(str(item) for item in ids if item))
    if not ordered_ids:
        return []
    id_set = set(ordered_ids)
    rank = {qid: index for index, qid in enumerate(ordered_ids)}
    raw_edges = guiding_edges_for(ordered_ids) if edges is None else list(edges)
    children_by_parent: dict[str, list[dict]] = defaultdict(list)
    incoming: set[str] = set()
    seen_pairs: set[tuple[str, str]] = set()
    for edge in raw_edges:
        if not isinstance(edge, dict):
            continue
        if edge.get("relation_type", "guiding") != "guiding":
            continue
        parent_id = str(edge.get("parent_id") or "")
        child_id = str(edge.get("child_id") or "")
        if not parent_id or not child_id or parent_id == child_id:
            continue
        if parent_id not in id_set or child_id not in id_set:
            continue
        pair = (parent_id, child_id)
        if pair in seen_pairs:
            continue
        seen_pairs.add(pair)
        children_by_parent[parent_id].append(
            {
                "child_id": child_id,
                "sort_order": int(edge.get("sort_order") or 0),
                "note": str(edge.get("note") or "").strip(),
            }
        )
        incoming.add(child_id)

    for items in children_by_parent.values():
        items.sort(key=lambda item: (item["sort_order"], rank[item["child_id"]], item["child_id"]))

    roots = [qid for qid in ordered_ids if qid not in incoming]
    result: list[dict] = []
    emitted: set[str] = set()
    root_counter = 0

    def walk_children(parent_id: str, parent_label: str, depth: int) -> None:
        child_ordinal = 0
        for edge in children_by_parent.get(parent_id, ()):
            child_id = edge["child_id"]
            if child_id in emitted:
                continue
            child_ordinal += 1
            label = f"{parent_label}.{child_ordinal}"
            display_depth = min(depth, HANDOUT_MAX_DEPTH)
            emitted.add(child_id)
            result.append(
                {
                    "id": child_id,
                    "depth": depth,
                    "display_depth": display_depth,
                    "label": label,
                    "indent_mm": float(display_depth * HANDOUT_INDENT_STEP_MM),
                    "parent_id": parent_id,
                    "note": edge["note"],
                }
            )
            walk_children(child_id, label, depth + 1)

    for root_id in roots:
        if root_id in emitted:
            continue
        root_counter += 1
        label = str(root_counter)
        emitted.add(root_id)
        result.append(
            {
                "id": root_id,
                "depth": 0,
                "display_depth": 0,
                "label": label,
                "indent_mm": 0.0,
                "parent_id": None,
                "note": "",
            }
        )
        walk_children(root_id, label, 1)

    # 防御性兜底：若存在孤立环路节点未入根，按原顺序补出确保一题不漏。
    for qid in ordered_ids:
        if qid in emitted:
            continue
        root_counter += 1
        label = str(root_counter)
        emitted.add(qid)
        result.append(
            {"id": qid, "depth": 0, "display_depth": 0, "label": label, "indent_mm": 0.0, "parent_id": None, "note": ""}
        )
        walk_children(qid, label, 1)

    return result
