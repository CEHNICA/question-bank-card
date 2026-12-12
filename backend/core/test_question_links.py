"""Reference links are card metadata: they must never change the printed question."""

import json
import tempfile
from pathlib import Path

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from . import library, question_links
from .models import Paper, PublishedQuestion, Question, QuestionGroup


class NormalizeLinksTests(SimpleTestCase):
    def test_accepts_strings_and_objects_and_drops_duplicates(self):
        links = question_links.normalize_links(
            [
                " https://example.com/a ",
                {"url": "https://example.com/b", "label": " 讲解 ", "published_at": "2026-01-02"},
                "https://example.com/a",
            ]
        )
        self.assertEqual(
            links,
            [
                {"url": "https://example.com/a", "label": "", "published_at": ""},
                {"url": "https://example.com/b", "label": "讲解", "published_at": "2026-01-02"},
            ],
        )

    def test_rejects_non_http_and_bad_dates(self):
        for value in ("javascript:alert(1)", "ftp://example.com/a", "example.com", "", None):
            with self.subTest(value=value):
                with self.assertRaises(question_links.LinkError):
                    question_links.normalize_links([value])
        with self.assertRaises(question_links.LinkError):
            question_links.normalize_links([{"url": "https://example.com", "published_at": "2026/01/02"}])

    def test_limits(self):
        with self.assertRaises(question_links.LinkError):
            question_links.normalize_links([f"https://example.com/{i}" for i in range(question_links.MAX_LINKS + 1)])

    def test_video_timestamps_in_seconds_and_ranges(self):
        links = question_links.normalize_links(
            [
                {"url": "https://example.com/v", "t": 270},
                {"url": "https://example.com/v", "t": "04:30", "t_end": "05:00"},
                {"url": "https://example.com/w", "t_start": 90, "end_sec": 120},
            ]
        )
        self.assertEqual(links[0]["t"], 270)
        self.assertEqual((links[1]["t"], links[1]["t_end"]), (270, 300))
        self.assertEqual((links[2]["t"], links[2]["t_end"]), (90, 120))

    def test_bad_timestamps_are_rejected(self):
        for value in ({"url": "https://example.com", "t": -1}, {"url": "https://example.com", "t": "soon"}):
            with self.subTest(value=value):
                with self.assertRaises(question_links.LinkError):
                    question_links.normalize_links([value])
        with self.assertRaises(question_links.LinkError):
            question_links.normalize_links([{"url": "https://example.com", "t": 300, "t_end": 270}])
        with self.assertRaises(question_links.LinkError):
            question_links.normalize_links([{"url": "https://example.com", "t_end": 270}])


class QuestionLinksTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name))
        override.enable()
        self.addCleanup(override.disable)
        self.paper = Paper.objects.create(
            filename="链接测试.pdf",
            kind="pdf",
            sha256="e" * 64,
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

    def test_links_do_not_change_the_question_text_hash(self):
        question = self.approved_card(links=["https://example.com/one"])
        before = library.approval_hash(question)
        self.assertNotIn("links", library.final_content(question))
        question.links = [{"url": "https://example.com/two", "label": "换一个"}]
        question.save(update_fields=["links"])
        question.refresh_from_db()
        self.assertEqual(library.approval_hash(question), before)
        self.assertTrue(library.approval_is_current(question))

    def test_publish_keeps_links_and_republish_updates_them_without_a_new_version(self):
        question = self.approved_card(links=["https://example.com/one"])
        publication, created = library.publish(question)
        self.assertTrue(created)
        publication.refresh_from_db()
        self.assertEqual(
            publication.links,
            [{"url": "https://example.com/one", "label": "", "published_at": ""}],
        )
        self.assertEqual(library.publication_json(publication)["links"], publication.links)

        question.links = ["https://example.com/two"]
        question.save(update_fields=["links"])
        same, created = library.publish(question)
        self.assertFalse(created)
        same.refresh_from_db()
        self.assertEqual(same.pk, publication.pk)
        self.assertEqual(same.links[0]["url"], "https://example.com/two")
        self.assertEqual(PublishedQuestion.objects.count(), 1)

        question.links = []
        question.save(update_fields=["links"])
        cleared, created = library.publish(question)
        self.assertFalse(created)
        cleared.refresh_from_db()
        self.assertEqual(cleared.links, [])

    def test_library_link_endpoint_writes_publication_and_source_card(self):
        question = self.approved_card()
        publication, _created = library.publish(question)
        response = self.client.post(
            f"/api/library/{publication.id}/links",
            data=json.dumps({"links": [{"url": "https://example.com/video", "label": "讲解"}]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["links"][0]["url"], "https://example.com/video")
        publication.refresh_from_db()
        question.refresh_from_db()
        self.assertEqual(publication.links[0]["label"], "讲解")
        self.assertEqual(question.links[0]["url"], "https://example.com/video")

    def test_local_annotation_migration_merges_without_duplicating(self):
        question = self.approved_card()
        publication, _created = library.publish(question)
        response = self.client.post(
            "/api/library/links/migrate",
            data=json.dumps(
                {
                    "items": [
                        {"id": str(publication.id), "url": "https://example.com/old"},
                        {"id": str(publication.id), "url": "https://example.com/old"},
                        {"id": "00000000-0000-0000-0000-000000000000", "url": "https://example.com/gone"},
                    ]
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["migrated"], 1)
        self.assertEqual(body["skipped"], 2)
        self.assertEqual(body["known"], [str(publication.id)])
        publication.refresh_from_db()
        self.assertEqual(publication.links[0]["url"], "https://example.com/old")
