import json
from pathlib import Path

from . import library, library_transfer, question_relations as relations, test_library_transfer as transfer_tests
from .models import QuestionRelation


class RelationTests(transfer_tests.TransferFixture):
    _publish = transfer_tests.SelectiveExportTests._publish
    _inspect_snapshot = transfer_tests.SelectiveExportTests._inspect_snapshot

    def setUp(self):
        super().setUp()
        self.a, self.b, self.c = [self._publish(q) for q in self.questions]

    def add(self, parent, child, **kwargs):
        return relations.handle({"action": "add", "parent_id": str(parent.pk), "child_id": str(child.pk), **kwargs})

    def test_graph(self):
        self.add(self.a, self.b, sort_order=3)
        self.add(self.a, self.c, sort_order=2)
        self.add(self.b, self.c)
        with self.assertRaises(ValueError):
            self.add(self.c, self.a, relation_type="prerequisite")
        with self.assertRaises(ValueError):
            self.add(self.c, self.c, relation_type="variant")
        self.add(self.c, self.a, relation_type="variant")
        self.assertEqual(len(relations.tree(self.c)["parents"]), 2)
        response = self.client.post(
            "/api/library/relations",
            data=json.dumps({"action": "tree", "parent_id": library.short_id_for(self.a.pk)}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["edges"][0]["child_id"], str(self.c.pk))
        self.assertFalse(self.add(self.a, self.b, sort_order=1)["created"])
        self.assertEqual(relations.tree(self.a)["edges"][0]["child_id"], str(self.b.pk))
        relations.handle({"action": "remove", "parent_id": str(self.a.pk), "child_id": str(self.c.pk)})
        self.assertEqual(len(relations.tree(self.c)["parents"]), 1)

    def test_reorder_rejects_stale_or_missing_child(self):
        self.add(self.a, self.b)
        self.add(self.a, self.c)
        ids = [e["id"] for e in relations.tree(self.a)["edges"]]
        request = {"action": "reorder", "parent_id": str(self.a.pk), "previous": ids, "ids": ids[::-1]}
        relations.handle(request)
        self.assertEqual([e["id"] for e in relations.tree(self.a)["edges"]], ids[::-1])
        with self.assertRaises(ValueError):
            relations.handle(request)
        with self.assertRaises(ValueError):
            relations.handle({**request, "previous": ids[::-1], "ids": ids[:1]})

    def test_atomic_import(self):
        first = {"parent_id": str(self.a.pk), "child_id": str(self.b.pk)}
        second = {"parent_id": str(self.b.pk), "child_id": str(self.a.pk)}
        with self.assertRaises(ValueError):
            relations.handle({"action": "import", "items": [first, second]})
        self.assertFalse(QuestionRelation.objects.exists())
        second["child_id"] = str(self.c.pk)
        relations.handle({"action": "import", "items": [first, second]})
        self.assertEqual(len(relations.tree(self.a)["edges"]), 2)

    def test_carry(self):
        self.add(self.a, self.b)
        self.add(self.b, self.c)
        q = self.questions[1]
        q.stem = "修订后的题目"
        q.approved = True
        q.approved_content_hash = library.approval_hash(q)
        q.save()
        pub, created = library.publish(q)
        self.assertTrue(created)
        self.assertEqual(len(relations.tree(pub)["parents"]), 1)
        self.assertEqual(len(relations.tree(pub)["edges"]), 1)
        with self.assertRaises(ValueError):
            self.add(self.a, self.b)

    def test_transfer(self):
        self.add(self.a, self.b, note="私人说明")
        self.add(self.b, self.c)
        bundle = library_transfer.export_community_pack(self.work, publication_ids=[str(self.a.pk), str(self.b.pk)])
        snap = self._inspect_snapshot(Path(bundle["file"]))
        try:
            self.assertEqual(snap.execute("select note from core_questionrelation").fetchall(), [("",)])
            self.assertEqual(snap.execute("pragma foreign_key_check").fetchall(), [])
        finally:
            snap.close()
        archive = self.export()
        QuestionRelation.objects.all().delete()
        self.add(self.b, self.c)
        self.assertEqual(library_transfer.plan_merge(archive)["report"]["新增题目关联"], 1)
        library_transfer.merge_bundle(archive)
        self.assertEqual(QuestionRelation.objects.count(), 2)
        self.assertEqual(library_transfer.plan_merge(archive)["report"]["新增题目关联"], 0)
        library_transfer.undo_last_merge()
        self.assertEqual(QuestionRelation.objects.get().parent_id, self.b.pk)

    def test_truncate_math_stem_preserves_inline_and_display_delimiters(self):
        # 1. 短题干原样返回
        short = r"设 $\alpha_1,\alpha_2$ 线性无关，求 $k$。"
        self.assertEqual(relations.truncate_math_stem(short, 160), short)

        # 2. 超过 160 字符且含 3+ 行内公式，切点落在第 4 个公式中间
        stem = (
            r"设 $\alpha_1,\alpha_2,\cdots,\alpha_n$ 是 $K^s$ 中的列向量组。"
            r"如果这个列向量组线性相关，它跟线性方程组有什么联系？"
            r"把定义中的关系式 $c_1\alpha_1 + c_2\alpha_2 + \cdots + c_n\alpha_n = 0$ "
            r"改写成矩阵乘积形式 $A\mathbf{x}=\mathbf{0}$，并说明非零解的含义。"
        )
        self.assertGreater(len(stem), 160)
        out = relations.truncate_math_stem(stem, 160)
        self.assertTrue(out.endswith("…"))
        self.assertFalse(out[:-1].endswith("$"))
        self.assertEqual(out.count("$") % 2, 0)
        self.assertEqual(out.count("{"), out.count("}"))
        self.assertIn(r"$\alpha_1,\alpha_2,\cdots,\alpha_n$", out)
        self.assertIn(r"$K^s$", out)

        # 3. 切点落在 $$...$$ 正中间时，绝不留下单个 $
        prefix = "甲" * 155
        display_stem = prefix + r"$$\frac{a+b}{c+d} + \sum_{i=1}^{n} x_i = 0$$" + "后续说明文字"
        out_disp = relations.truncate_math_stem(display_stem, 160)
        self.assertTrue(out_disp.endswith("…"))
        self.assertEqual(out_disp.count("$"), 0)
        self.assertEqual(out_disp, prefix + "…")

        # 4. 切点落在 \begin{array}...\end{array} 中间时，完整回退到段边界
        arr_stem = "甲" * 150 + r"\begin{array}{cc}1 & 2\\3 & 4\end{array}" + "收尾"
        out_arr = relations.truncate_math_stem(arr_stem, 160)
        self.assertTrue(out_arr.endswith("…"))
        self.assertNotIn(r"\begin{array}", out_arr)

        # 5. tree() 返回的节点 stem 走安全截断且携带 short_id 和 number
        self.b.content = {**self.b.content, "stem": stem}
        self.b.save(update_fields=["content"])
        self.add(self.a, self.b)
        payload = relations.tree(self.a, direct=True)
        node = payload["nodes"][str(self.b.pk)]
        self.assertEqual(node["short_id"], library.short_id_for(self.b.pk))
        self.assertEqual(node["number"], self.b.number)
        self.assertEqual(node["stem"].count("$") % 2, 0)
        self.assertTrue(node["stem"].endswith("…"))
