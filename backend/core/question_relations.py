"""按正式题版本组织问题脉络。变式只展示一层，不进入推导链。"""

from collections import defaultdict
from graphlib import CycleError, TopologicalSorter

from django.db import transaction
from django.db.models import Q

from . import library
from .models import PublishedQuestion, QuestionRelation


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
            "stem": str(pub.content.get("stem") or "")[:160],
            "links": pub.links or [],
        }
    return {"root": str(root.pk), "nodes": nodes, "parents": parents, "edges": edges}
