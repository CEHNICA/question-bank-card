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
