"""Names and notes are card annotations: never printed, never versioned."""

import json
import tempfile
from pathlib import Path

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from . import library, question_annotations
from .models import Paper, PublishedQuestion, Question, QuestionGroup


class AnnotationRulesTests(SimpleTestCase):
    def test_name_and_note_are_trimmed_and_limited(self):
        self.assertEqual(
            question_annotations.normalize("  好题  ", "  先看条件  "), {"name": "好题", "note": "先看条件"}
        )
        with self.assertRaises(question_annotations.AnnotationError):
            question_annotations.clean_name("x" * (question_annotations.MAX_NAME + 1))
        with self.assertRaises(question_annotations.AnnotationError):
            question_annotations.clean_note("x" * (question_annotations.MAX_NOTE + 1))

    def test_merge_fills_empty_unless_overwrite(self):
        existing = {"name": "", "note": "旧备注"}
        self.assertTrue(question_annotations.merge(existing, {"name": "名称", "note": "新备注"}))
        self.assertEqual(existing, {"name": "名称", "note": "旧备注"})
        self.assertTrue(question_annotations.merge(existing, {"note": "新备注"}, overwrite=True))
        self.assertEqual(existing["note"], "新备注")


class QuestionAnnotationTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name))
        override.enable()
        self.addCleanup(override.disable)
        self.paper = Paper.objects.create(
            filename="注释测试.pdf",
            kind="pdf",
            sha256="d" * 64,
            source_path=str(Path(temp.name) / "source.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        self.group = QuestionGroup.objects.create(
            paper=self.paper, title="第1组", sequence=0, page_start=1, page_end=1, metadata={"pages": [0]}
        )

    def card(self, **fields):
        base = {
            "paper": self.paper,
            "group": self.group,
            "number": 1,
            "regions": [{"page_idx": 0, "bbox": [20, 100, 900, 260]}],
            "state": Question.State.GREEN,
            "stem": "已知函数 $f(x)=x^2$，求 $f(1)$。",
            "question_type": "free_response",
        }
        base.update(fields)
        return Question.objects.create(**base)

    def approved_card(self, **fields):
        question = self.card(**fields)
        question = Question.objects.select_related("paper", "group").get(pk=question.pk)
        question.approved = True
        question.approved_at = timezone.now()
        question.approved_content_hash = library.approval_hash(question)
        question.save(update_fields=["approved", "approved_at", "approved_content_hash"])
        return Question.objects.select_related("paper", "group").get(pk=question.pk)

    def test_annotations_do_not_change_the_question_text_hash(self):
        question = self.approved_card(display_name="旧名称", note="旧备注")
        before = library.approval_hash(question)
        self.assertNotIn("display_name", library.final_content(question))
        question.display_name = "新名称"
        question.note = "新备注"
        question.save(update_fields=["display_name", "note"])
        question.refresh_from_db()
        self.assertEqual(library.approval_hash(question), before)
        self.assertTrue(library.approval_is_current(question))

    def test_publish_copies_and_updates_annotations_without_a_new_version(self):
        question = self.approved_card(display_name="名称", note="备注")
        publication, created = library.publish(question)
        self.assertTrue(created)
        publication.refresh_from_db()
        self.assertEqual(publication.display_name, "名称")
        self.assertEqual(publication.note, "备注")
        self.assertEqual(library.publication_json(publication)["display_name"], "名称")

        question.display_name = ""
        question.note = "改过的备注"
        question.save(update_fields=["display_name", "note"])
        same, created = library.publish(question)
        self.assertFalse(created)
        same.refresh_from_db()
        self.assertEqual(same.pk, publication.pk)
        self.assertEqual(same.display_name, "")
        self.assertEqual(same.note, "改过的备注")

    def test_library_annotation_endpoint_writes_publication_and_source_card(self):
        question = self.approved_card()
        publication, _created = library.publish(question)
        response = self.client.post(
            f"/api/library/{publication.id}/annotations",
            data=json.dumps({"name": "  课堂例题  ", "note": "先配方"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["name"], "课堂例题")
        publication.refresh_from_db()
        question.refresh_from_db()
        self.assertEqual(publication.display_name, "课堂例题")
        self.assertEqual(question.display_name, "课堂例题")
        self.assertEqual(question.note, "先配方")

    def test_browser_migration_fills_empty_and_does_not_overwrite(self):
        question = self.approved_card(display_name="已有名称")
        publication, _created = library.publish(question)
        response = self.client.post(
            "/api/library/annotations/migrate",
            data=json.dumps(
                {
                    "items": [
                        {"id": str(publication.id), "name": "本机旧名称", "note": "本机备注"},
                        {"id": "00000000-0000-0000-0000-000000000000", "name": "找不到"},
                    ]
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["migrated"], 1)
        self.assertEqual(body["skipped"], 1)
        self.assertNotIn(str(publication.id), body["known"])
        self.assertEqual(body["updated"][str(publication.id)]["note"], "本机备注")
        publication.refresh_from_db()
        self.assertEqual(publication.display_name, "已有名称")
        self.assertEqual(publication.note, "本机备注")

    def test_migration_does_not_acknowledge_rejected_and_keeps_processing_batch(self):
        bad_question = self.approved_card()
        bad, _ = library.publish(bad_question)
        full_question = self.approved_card(
            number=2, stem="第二题", links=[{"url": f"https://example.org/{i}"} for i in range(20)]
        )
        full, _ = library.publish(full_question)
        good_question = self.approved_card(number=3, stem="第三题")
        good, _ = library.publish(good_question)
        good_url = "https://example.org/watch?v=1&t=37"
        items = [
            {"id": str(bad.id), "url": "http://[malformed"},
            {"id": str(full.id), "url": "https://example.org/one-more"},
            {"id": str(good.id), "url": good_url},
        ]
        for endpoint in ("/api/library/annotations/migrate", "/api/library/links/migrate"):
            with self.subTest(endpoint=endpoint):
                response = self.client.post(
                    endpoint, data=json.dumps({"items": items}), content_type="application/json", HTTP_X_QB_REQUEST="1"
                )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["known"], [str(good.id)])
                for publication in (bad, full, good):
                    publication.refresh_from_db()
                good_question.refresh_from_db()
                self.assertEqual(bad.links, [])
                self.assertEqual(len(full.links), 20)
                self.assertEqual([link["url"] for link in good.links], [good_url])
                self.assertEqual(good_question.links, good.links)

    def test_export_and_import_annotations(self):
        question = self.approved_card(display_name="导出名称", note="导出备注")
        publication, _created = library.publish(question)
        exported = self.client.get("/api/library/annotations/export", HTTP_X_QB_REQUEST="1")
        self.assertEqual(exported.status_code, 200)
        payload = exported.json()
        self.assertEqual(payload["format"], "tiyouju-question-annotations")
        self.assertEqual(payload["items"][0]["id"], str(publication.id))

        question.display_name = ""
        question.note = ""
        question.save(update_fields=["display_name", "note"])
        question = Question.objects.select_related("paper", "group").get(pk=question.pk)
        # Reset the snapshot too, so the import has empty fields to fill.
        PublishedQuestion.objects.filter(pk=publication.pk).update(display_name="", note="")
        preview = self.client.post(
            "/api/library/annotations/import",
            data=json.dumps({"items": payload["items"], "dry_run": True}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview.json()["updated"], 1)
        publication.refresh_from_db()
        self.assertEqual(publication.display_name, "")
        applied = self.client.post(
            "/api/library/annotations/import",
            data=json.dumps({"items": payload["items"]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(applied.status_code, 200)
        publication.refresh_from_db()
        self.assertEqual(publication.display_name, "导出名称")
        self.assertEqual(publication.note, "导出备注")
