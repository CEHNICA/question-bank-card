"""审核页顺手打的知识点与星级要能落库（issue #106）。

老师核对题卡时想给这道题挂个知识点、评个难度，以前两样都没有落点：
`on_intake.tags` 默认关，页面上只剩一句「标签与参考答案仍默认关闭」；星级只写
浏览器 localStorage，换台电脑、清个缓存、还原一次备份就全丢。

现在它们先落在 Question.intake_* 上（审核期还没有 PublishedQuestion 快照），
入库那一下由 library.publish 补成正式标签关系与 difficulty_stars。
这几条用例守的是下面四件事，任何一条破了都说明「打好的标/星」会再丢一次：

1. 入库把草稿上的标签与星级带进快照；
2. 改元数据不算改题面：content_hash 不变、不需要重新终审、不生成新版本；
3. 标签必须落成 LibraryTagAssignment，不能被下一次标签投影抹掉；
4. 标签只属于被打的那道题，不能顺手复制给同批入库的别的题。
"""

import tempfile
from pathlib import Path

from django.test import TestCase, override_settings
from django.utils import timezone

from . import library, library_tagging
from .models import LibraryTag, LibraryTagAssignment, Paper, PublishedQuestion, Question, QuestionGroup


def _paper(temp_dir: str, name: str = "必修一.pdf", sha: str = "e") -> Paper:
    return Paper.objects.create(
        filename=name,
        kind="pdf",
        sha256=sha * 64,
        source_path=str(Path(temp_dir) / "source.pdf"),
        pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
        status=Paper.Status.READY,
        material_type=Paper.MaterialType.BOOK,
    )


class IntakeTagsAndStarsTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name))
        override.enable()
        self.addCleanup(override.disable)
        self.paper = _paper(temp.name)
        self.group = QuestionGroup.objects.create(
            paper=self.paper, title="1.1 集合", sequence=0, page_start=1, page_end=1, metadata={"pages": [0]}
        )
        self.tag = LibraryTag.objects.create(name="集合的表示", kind=LibraryTag.Kind.KNOWLEDGE)

    def card(self, stem: str, number: int = 1, **extra) -> Question:
        return Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=number,
            stem=stem,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [20, 100, 900, 260]}],
            read_a={"stem": stem, "raw": f"【题干】{stem}"},
            read_b={"stem": stem},
            state=Question.State.GREEN,
            **extra,
        )

    def approve(self, question: Question) -> Question:
        question.approved = True
        question.approved_at = timezone.now()
        question.save(update_fields=["approved", "approved_at"])
        question = Question.objects.select_related("paper", "group").get(pk=question.pk)
        question.approved_content_hash = library.approval_hash(question)
        question.save(update_fields=["approved_content_hash"])
        return question

    def test_publish_brings_intake_tags_and_stars_into_the_snapshot(self):
        question = self.card("用列举法表示下列集合：", intake_tag_ids=[str(self.tag.pk)], intake_stars=3)
        question = self.approve(question)
        publication, created = library.publish(question)

        self.assertTrue(created)
        self.assertEqual(publication.difficulty_stars, 3)
        assignments = list(LibraryTagAssignment.objects.filter(publication=publication).select_related("tag"))
        self.assertEqual([row.tag.name for row in assignments], ["集合的表示"])
        self.assertEqual(assignments[0].source, LibraryTagAssignment.Source.HUMAN)
        publication.refresh_from_db()
        self.assertIn("集合的表示", publication.extras["tags"])
        self.assertIn("集合的表示", publication.tags_text)
        self.assertEqual(publication.difficulty_stars, 3)

    def test_rating_and_tags_are_not_part_of_the_approved_content_hash(self):
        """改元数据不算改题面：不重新终审、不出新版本、哈希一个字节都不动。"""
        question = self.card("用列举法表示下列集合：")
        question = self.approve(question)
        before = library.approval_hash(question)

        question.intake_tag_ids = [str(self.tag.pk)]
        question.intake_stars = 4
        question.save(update_fields=["intake_tag_ids", "intake_stars", "updated_at"])

        self.assertEqual(library.approval_hash(question), before)
        self.assertTrue(library.approval_is_current(question))

        publication, created = library.publish(question)
        self.assertTrue(created)
        snapshot_hash = publication.content_hash
        self.assertEqual(snapshot_hash, library.content_hash(publication.content))

        # 入库后再改星：内容没变，沿用同一份快照，不生成新版本。
        question.intake_stars = 2
        question.save(update_fields=["intake_stars", "updated_at"])
        again, created = library.publish(question)
        self.assertFalse(created)
        self.assertEqual(again.pk, publication.pk)
        again.refresh_from_db()
        self.assertEqual(again.difficulty_stars, 2)
        self.assertEqual(again.content_hash, snapshot_hash)

    def test_intake_tags_survive_the_tag_projection(self):
        """标签必须是真的标签关系，否则下一次投影会把人刚打的标抹掉。"""
        question = self.card("用列举法表示下列集合：", intake_tag_ids=[str(self.tag.pk)])
        question = self.approve(question)
        publication, _ = library.publish(question)

        # 任何一次标签改动都会触发这个投影；它按关系表重写 extras["tags"]。
        library_tagging._sync_projection(publication.pk)

        publication.refresh_from_db()
        self.assertIn("集合的表示", publication.extras["tags"])
        self.assertTrue(LibraryTagAssignment.objects.filter(publication=publication, tag=self.tag).exists())

    def test_tags_do_not_leak_to_other_questions_in_the_same_batch(self):
        tagged = self.approve(self.card("用列举法表示下列集合：", number=1, intake_tag_ids=[str(self.tag.pk)]))
        plain = self.approve(self.card("已知集合A={1,2}，求A的子集：", number=2))

        first, _ = library.publish(tagged)
        second, _ = library.publish(plain)

        self.assertTrue(LibraryTagAssignment.objects.filter(publication=first).exists())
        self.assertFalse(LibraryTagAssignment.objects.filter(publication=second).exists())
        self.assertIsNone(second.difficulty_stars)
        self.assertNotIn("集合的表示", second.extras.get("tags") or [])

    def test_intake_meta_api_rejects_out_of_range_stars(self):
        question = self.card("用列举法表示下列集合：")
        url = f"/api/questions/{question.pk}/intake-meta"
        headers = {"HTTP_X_QB_REQUEST": "1"}

        response = self.client.post(url, {"stars": 6}, content_type="application/json", **headers)
        self.assertEqual(response.status_code, 400)

        response = self.client.post(url, {"stars": 5, "tags": [str(self.tag.pk)]}, content_type="application/json", **headers)
        self.assertEqual(response.status_code, 200)
        payload = response.json()["question"]
        self.assertEqual(payload["intake_stars"], 5)
        self.assertEqual(payload["intake_tags"], [str(self.tag.pk)])

    def test_intake_meta_api_refuses_unknown_tags(self):
        question = self.card("用列举法表示下列集合：")
        response = self.client.post(
            f"/api/questions/{question.pk}/intake-meta",
            {"tags": ["00000000-0000-4000-8000-000000000000"]},
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 409)

    def test_difficulty_endpoint_writes_the_snapshot_field(self):
        question = self.approve(self.card("用列举法表示下列集合："))
        publication, _ = library.publish(question)
        url = f"/api/library/{publication.pk}/difficulty"

        response = self.client.post(url, {"stars": 4}, content_type="application/json", HTTP_X_QB_REQUEST="1")
        self.assertEqual(response.status_code, 200)
        publication.refresh_from_db()
        self.assertEqual(publication.difficulty_stars, 4)

        response = self.client.post(url, {"stars": 0}, content_type="application/json", HTTP_X_QB_REQUEST="1")
        self.assertEqual(response.status_code, 200)
        publication.refresh_from_db()
        self.assertIsNone(publication.difficulty_stars)

    def test_publication_json_carries_difficulty_stars(self):
        question = self.approve(self.card("用列举法表示下列集合：", intake_stars=5))
        publication, _ = library.publish(question)
        payload = library.publication_json(publication)
        self.assertEqual(payload["difficulty_stars"], 5)

        unrated = self.approve(self.card("已知集合A={1,2}，求A的子集：", number=2))
        second, _ = library.publish(unrated)
        self.assertIsNone(library.publication_json(second)["difficulty_stars"])


class LegacyLocalStarMigrationTests(TestCase):
    """旧版把星只写在本机 localStorage；换机后这些值要能并进题库（幂等）。"""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name))
        override.enable()
        self.addCleanup(override.disable)
        self.paper = _paper(temp.name)
        self.question = Question.objects.create(
            paper=self.paper,
            number=1,
            stem="用列举法表示下列集合：",
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [20, 100, 900, 260]}],
            read_a={"stem": "用列举法表示下列集合："},
            state=Question.State.GREEN,
        )

    def test_difficulty_is_stored_on_the_snapshot_not_in_the_browser(self):
        question = self.question
        question.approved = True
        question.approved_at = timezone.now()
        question.save(update_fields=["approved", "approved_at"])
        question = Question.objects.select_related("paper", "group").get(pk=question.pk)
        question.approved_content_hash = library.approval_hash(question)
        question.save(update_fields=["approved_content_hash"])

        publication, _ = library.publish(question)
        self.assertIsNone(publication.difficulty_stars)

        # 旧版把值放在这个键里；接口写进去以后，值就跟着数据库和备份走。
        response = self.client.post(
            f"/api/library/{publication.pk}/difficulty",
            {"stars": 3},
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            PublishedQuestion.objects.get(pk=publication.pk).difficulty_stars,
            3,
        )
