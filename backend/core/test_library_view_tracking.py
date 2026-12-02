"""Tests for SQLite-backed library view tracking, time-window filtering, sync, carry-over, and backup compatibility."""

from __future__ import annotations

import hashlib
import json
import os
import tempfile
import uuid
from datetime import timedelta
from pathlib import Path
from unittest import mock

from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from PIL import Image

from . import library, library_browse, library_similarity, library_tagging
from .models import LibraryTag, LibraryTagAssignment, Paper, PublishedQuestion, Question

LOCAL_HEADERS = {"HTTP_X_QB_REQUEST": "1", "HTTP_REFERER": "http://127.0.0.1:8000/library"}


class LibraryViewTrackingTests(TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        state = override_settings(DATA_ROOT=self.root)
        state.enable()
        self.addCleanup(state.disable)
        env = mock.patch.dict(
            os.environ,
            {
                "QB_FEATURES_FILE": str(self.root / "features.json"),
                "QB_LIBRARY_AI_SETTINGS_FILE": str(self.root / "ai.json"),
                "QB_LIBRARY_AI_CREDENTIAL_FILE": str(self.root / "key.dat"),
            },
        )
        env.start()
        self.addCleanup(env.stop)
        (self.root / "features.json").write_text(
            json.dumps({"ai_answer": False, "knowledge_tags": False}), encoding="utf-8"
        )
        self.paper = self._make_paper("2025虚构期中数学.png")

    def _make_paper(self, filename: str) -> Paper:
        source = self.root / f"src-{uuid.uuid4().hex[:8]}.png"
        Image.new("RGB", (200, 260), "white").save(source)
        paper = Paper.objects.create(
            filename=filename,
            kind="image",
            source_path=str(source),
            sha256=hashlib.sha256(source.read_bytes()).hexdigest(),
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "width": 200, "height": 260}],
        )
        pages_dir = self.root / str(paper.pk) / "pages"
        pages_dir.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (200, 260), "white").save(pages_dir / "page_0.png")
        return paper

    def _make_pub(self, number: int, stem: str) -> tuple[Question, PublishedQuestion]:
        q = Question.objects.create(
            paper=self.paper,
            number=number,
            question_type="single_choice",
            stem=stem,
            options={"A": "1", "B": "2", "C": "3", "D": "4"},
            answer="A",
            origin="2025虚构期中",
            regions=[{"page_idx": 0, "bbox": [0, 0, 100, 100]}],
            state=Question.State.GREEN,
        )
        library.approve(q, now=timezone.now())
        q.save()
        pub, _ = library.publish(q)
        return q, pub

    def test_record_view_endpoint_updates_timestamp_count_and_serialization(self):
        _, pub = self._make_pub(1, "虚构题干：求导数极值")
        self.assertIsNone(pub.last_viewed_at)
        self.assertEqual(pub.view_count, 0)

        # Missing guard header is rejected
        unauth = self.client.post(f"/api/library/{pub.pk}/view")
        self.assertEqual(unauth.status_code, 403)

        first = self.client.post(f"/api/library/{pub.pk}/view", **LOCAL_HEADERS)
        self.assertEqual(first.status_code, 200, first.content)
        body1 = first.json()
        self.assertEqual(body1["id"], str(pub.pk))
        self.assertEqual(body1["view_count"], 1)
        self.assertTrue(body1["last_viewed_at"])

        second = self.client.post(f"/api/library/{pub.pk}/view", **LOCAL_HEADERS)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.json()["view_count"], 2)

        # Exposed in both full and slim /api/library payloads
        listed = self.client.get("/api/library", {"bulk": "1", "slim": "1", "sort": "viewed_desc"}).json()
        self.assertEqual(listed["total"], 1)
        self.assertEqual(listed["items"][0]["view_count"], 2)
        self.assertEqual(listed["items"][0]["last_viewed_at"], second.json()["last_viewed_at"])

        # Withdrawn publication cannot be recorded as viewed
        library.withdraw(pub)
        gone = self.client.post(f"/api/library/{pub.pk}/view", **LOCAL_HEADERS)
        self.assertEqual(gone.status_code, 404)

    def test_viewed_time_windows_and_intersection_with_keyword_and_tag(self):
        now = timezone.now()
        _, pub_5d = self._make_pub(1, "近5天看过且不会的三角函数题")
        _, pub_25d = self._make_pub(2, "近25天看过的常规函数题")
        _, pub_45d = self._make_pub(3, "45天前看过且不会的数列题")
        _, pub_80d = self._make_pub(4, "80天前看过且不会的立体几何题")
        _, pub_never = self._make_pub(5, "从未看过且不会的解析几何题")

        PublishedQuestion.objects.filter(pk=pub_5d.pk).update(last_viewed_at=now - timedelta(days=5), view_count=3)
        PublishedQuestion.objects.filter(pk=pub_25d.pk).update(last_viewed_at=now - timedelta(days=25), view_count=1)
        PublishedQuestion.objects.filter(pk=pub_45d.pk).update(last_viewed_at=now - timedelta(days=45), view_count=2)
        PublishedQuestion.objects.filter(pk=pub_80d.pk).update(last_viewed_at=now - timedelta(days=80), view_count=1)

        tag_unknown = LibraryTag.objects.create(name="不会", kind=LibraryTag.Kind.KNOWLEDGE, active=True)
        for target in (pub_5d, pub_45d, pub_80d, pub_never):
            LibraryTagAssignment.objects.create(
                publication=target, tag=tag_unknown, source=LibraryTagAssignment.Source.HUMAN, scope={"whole": True}
            )
            library_tagging._sync_projection(target.pk)

        def fetch_ids(params):
            resp = self.client.get("/api/library", {"bulk": "1", "slim": "1", **params})
            self.assertEqual(resp.status_code, 200, resp.content)
            data = resp.json()
            return data["total"], [item["id"] for item in data["items"]]

        # Pure time windows sorted by newest viewed first
        self.assertEqual(fetch_ids({"viewed": "7d", "sort": "viewed_desc"}), (1, [str(pub_5d.pk)]))
        self.assertEqual(fetch_ids({"viewed": "30d", "sort": "viewed_desc"}), (2, [str(pub_5d.pk), str(pub_25d.pk)]))
        self.assertEqual(
            fetch_ids({"viewed": "60d", "sort": "viewed_desc"}), (3, [str(pub_5d.pk), str(pub_25d.pk), str(pub_45d.pk)])
        )
        self.assertEqual(
            fetch_ids({"viewed": "any", "sort": "viewed_desc"}),
            (4, [str(pub_5d.pk), str(pub_25d.pk), str(pub_45d.pk), str(pub_80d.pk)]),
        )

        # Older windows ("翻旧账") sorted oldest-viewed first
        self.assertEqual(
            fetch_ids({"viewed": "older_30d", "sort": "viewed_asc"}), (2, [str(pub_80d.pk), str(pub_45d.pk)])
        )
        self.assertEqual(fetch_ids({"viewed": "older_60d", "sort": "viewed_asc"}), (1, [str(pub_80d.pk)]))

        # Intersection: viewed=30d / 60d + keyword "不会"
        self.assertEqual(fetch_ids({"viewed": "30d", "q": "不会", "sort": "viewed_desc"}), (1, [str(pub_5d.pk)]))
        self.assertEqual(
            fetch_ids({"viewed": "60d", "q": "不会", "sort": "viewed_desc"}), (2, [str(pub_5d.pk), str(pub_45d.pk)])
        )

        # Intersection: viewed=60d + tag "不会"
        self.assertEqual(
            fetch_ids({"viewed": "60d", "tag_all": str(tag_unknown.pk), "sort": "viewed_desc"}),
            (2, [str(pub_5d.pk), str(pub_45d.pk)]),
        )

        # Invalid viewed token is safely ignored (does not 500)
        self.assertIsNone(library_browse.parse_viewed_window("bad_token"))
        self.assertEqual(fetch_ids({"viewed": "bad_token"})[0], 5)

    def test_sync_views_backfills_idempotently_without_regressing_newer_db_time(self):
        now = timezone.now()
        _, pub_empty = self._make_pub(1, "待补录浏览时间")
        _, pub_newer = self._make_pub(2, "数据库已有更新的浏览时间")

        db_recent = now - timedelta(days=2)
        PublishedQuestion.objects.filter(pk=pub_newer.pk).update(last_viewed_at=db_recent, view_count=5)

        t_10d = now - timedelta(days=10)
        t_20d = now - timedelta(days=20)
        resp = self.client.post(
            "/api/library/views/sync",
            data=json.dumps(
                {
                    "items": [
                        {"id": str(pub_empty.pk), "at": int(t_10d.timestamp() * 1000)},
                        {"id": str(pub_newer.pk), "at": int(t_20d.timestamp() * 1000)},
                        {"id": "not-a-uuid", "at": int(t_10d.timestamp() * 1000)},
                    ]
                }
            ),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["synced"], 1)

        pub_empty.refresh_from_db()
        pub_newer.refresh_from_db()
        self.assertIsNotNone(pub_empty.last_viewed_at)
        self.assertAlmostEqual(pub_empty.last_viewed_at.timestamp(), t_10d.timestamp(), delta=1.0)
        self.assertEqual(pub_empty.view_count, 1)
        # Newer DB timestamp and view_count are preserved
        self.assertAlmostEqual(pub_newer.last_viewed_at.timestamp(), db_recent.timestamp(), delta=1.0)
        self.assertEqual(pub_newer.view_count, 5)

        # Second identical sync is a no-op
        again = self.client.post(
            "/api/library/views/sync",
            data=json.dumps({"items": [{"id": str(pub_empty.pk), "at": int(t_10d.timestamp() * 1000)}]}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.json()["synced"], 0)

    def test_view_tracking_carries_over_on_republish_and_duplicate_merge(self):
        now = timezone.now()
        q1, pub1 = self._make_pub(1, "原始题干")
        viewed_at = now - timedelta(days=12)
        PublishedQuestion.objects.filter(pk=pub1.pk).update(last_viewed_at=viewed_at, view_count=4)

        # Re-publish updated stem -> v2 inherits last_viewed_at and view_count
        q1.stem = "修订后的题干"
        library.approve(q1, now=timezone.now())
        q1.save()
        pub1_v2, created = library.publish(q1)
        self.assertTrue(created)
        self.assertEqual(pub1_v2.version, 2)
        self.assertEqual(pub1_v2.last_viewed_at, viewed_at)
        self.assertEqual(pub1_v2.view_count, 4)

        # Duplicate merge takes newer last_viewed_at and sums view_count
        _, pub2 = self._make_pub(2, "重复录入的同一题")
        newer_viewed_at = now - timedelta(days=3)
        PublishedQuestion.objects.filter(pk=pub2.pk).update(last_viewed_at=newer_viewed_at, view_count=2)

        library_similarity.merge_library_publications(str(pub1_v2.pk), [str(pub2.pk)])
        pub1_v2.refresh_from_db()
        self.assertEqual(pub1_v2.last_viewed_at, newer_viewed_at)
        self.assertEqual(pub1_v2.view_count, 6)

    def test_pre_migration_raw_insert_without_view_columns_defaults_cleanly(self):
        """Simulates library_transfer._insert() importing a PublishedQuestion row from an older backup zip."""
        legacy_id = uuid.uuid4().hex
        now_iso = timezone.now().isoformat()
        with connection.cursor() as cursor:
            cursor.execute(
                'INSERT INTO "core_publishedquestion" '
                "(id, source_filename, number, question_type, version, status, content, content_hash, "
                "search_text, review_source, review_agent, published_at, extras, tags_text, tag_revision) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                [
                    legacy_id,
                    "旧备份卷.pdf",
                    9,
                    "single_choice",
                    1,
                    "published",
                    "{}",
                    "legacyhash",
                    "legacy",
                    "human",
                    "",
                    now_iso,
                    "{}",
                    "",
                    0,
                ],
            )
        row = PublishedQuestion.objects.get(pk=legacy_id)
        self.assertIsNone(row.last_viewed_at)
        self.assertEqual(row.view_count, 0)

    def test_delete_view_endpoint_clears_record_and_rejects_unauth_or_missing(self):
        _, pub = self._make_pub(1, "误点进最近浏览的立体几何题")
        # Record a view first
        post_resp = self.client.post(f"/api/library/{pub.pk}/view", **LOCAL_HEADERS)
        self.assertEqual(post_resp.status_code, 200)
        pub.refresh_from_db()
        self.assertIsNotNone(pub.last_viewed_at)
        self.assertEqual(pub.view_count, 1)

        # Missing guard header is rejected
        unauth = self.client.delete(f"/api/library/{pub.pk}/view")
        self.assertEqual(unauth.status_code, 403)

        # DELETE clears view_count & last_viewed_at without withdrawing the question
        del_resp = self.client.delete(f"/api/library/{pub.pk}/view", **LOCAL_HEADERS)
        self.assertEqual(del_resp.status_code, 200, del_resp.content)
        self.assertEqual(del_resp.json(), {"id": str(pub.pk), "last_viewed_at": None, "view_count": 0})
        pub.refresh_from_db()
        self.assertEqual(pub.status, PublishedQuestion.Status.PUBLISHED)
        self.assertIsNone(pub.last_viewed_at)
        self.assertEqual(pub.view_count, 0)

        # No longer appears in recent window listing
        recent = self.client.get("/api/library", {"viewed": "any"}).json()
        self.assertEqual(recent["total"], 0)

        # Withdrawn publication returns 404
        library.withdraw(pub)
        gone = self.client.delete(f"/api/library/{pub.pk}/view", **LOCAL_HEADERS)
        self.assertEqual(gone.status_code, 404)

    def test_viewed_source_onenote_overlay_filters_and_sorts_by_onenote_activity(self):
        now = timezone.now()
        _, pub_practice = self._make_pub(1, "连续练习最近做的题")
        _, pub_opened = self._make_pub(2, "今天打开继续做的 OneNote 题")
        _, pub_stale_note = self._make_pub(3, "50天前做过OneNote但今天误看卡片")
        _, pub_legacy = self._make_pub(4, "极早期无时间字段的 OneNote 关联")
        _, pub_plain = self._make_pub(5, "今天浏览过但没开 OneNote 的普通题")

        # pub_practice: 2天前连续练习过，last_viewed_at 仍为空（历史数据/后台建页）
        PublishedQuestion.objects.filter(pk=pub_practice.pk).update(
            extras={
                "onenote": {
                    "page_id": "{p-prac}",
                    "kind": "practice",
                    "practices": [{"page_id": "{p-prac}", "created_at": (now - timedelta(days=2)).isoformat()}],
                }
            }
        )
        # pub_opened: 1天前刚打开过（last_opened_at/last_active_at）
        PublishedQuestion.objects.filter(pk=pub_opened.pk).update(
            last_viewed_at=now - timedelta(days=1),
            extras={
                "onenote": {
                    "page_id": "{p-open}",
                    "updated_at": (now - timedelta(days=40)).isoformat(),
                    "last_opened_at": (now - timedelta(days=1)).isoformat(),
                    "last_active_at": (now - timedelta(days=1)).isoformat(),
                }
            },
        )
        # pub_stale_note: 50天前在 OneNote 做过，今天仅在题库停留看了卡片
        PublishedQuestion.objects.filter(pk=pub_stale_note.pk).update(
            last_viewed_at=now - timedelta(hours=1),
            extras={
                "onenote": {
                    "page_id": "{p-stale}",
                    "updated_at": (now - timedelta(days=50)).isoformat(),
                }
            },
        )
        # pub_legacy: 只有 page_id/url，无任何时间字段
        PublishedQuestion.objects.filter(pk=pub_legacy.pk).update(
            extras={"onenote": {"page_id": "{p-legacy}", "url": "onenote:legacy"}}
        )
        # pub_plain: 无 OneNote
        PublishedQuestion.objects.filter(pk=pub_plain.pk).update(last_viewed_at=now - timedelta(hours=2))

        def fetch_ids(params):
            resp = self.client.get("/api/library", {"bulk": "1", "slim": "1", **params})
            self.assertEqual(resp.status_code, 200, resp.content)
            body = resp.json()
            return body["total"], [item["id"] for item in body["items"]]

        # 近 7 天 + OneNote 叠加：只命中 pub_opened(1d) 和 pub_practice(2d)，排除 50d 前做的和无 OneNote 的
        self.assertEqual(
            fetch_ids({"viewed": "7d", "viewed_source": "onenote", "sort": "onenote_desc"}),
            (2, [str(pub_opened.pk), str(pub_practice.pk)]),
        )
        # 翻旧账（>30天）+ OneNote 叠加：命中 50d 前做过的 pub_stale_note
        self.assertEqual(
            fetch_ids({"viewed": "older_30d", "viewed_source": "onenote", "sort": "onenote_asc"}),
            (1, [str(pub_stale_note.pk)]),
        )
        # 全部记录 + OneNote 叠加：包含无时间字段的极早期关联，且无时间的排在最后
        total_any, ids_any = fetch_ids({"viewed": "any", "viewed_source": "onenote", "sort": "onenote_desc"})
        self.assertEqual(total_any, 4)
        self.assertEqual(ids_any[:3], [str(pub_opened.pk), str(pub_practice.pk), str(pub_stale_note.pk)])
        self.assertEqual(ids_any[3], str(pub_legacy.pk))


class Migration0036DanglingForeignKeyTests(TransactionTestCase):
    """Reproduces upgrading an older SQLite DB that contains dangling SET_NULL FKs (e.g. core_question.group_id)."""

    def tearDown(self):
        executor = MigrationExecutor(connection)
        executor.loader.build_graph()
        executor.migrate([("core", "0036_publishedquestion_view_tracking")])
        super().tearDown()

    def test_0036_heals_dangling_group_id_and_orphan_rows_before_constraint_check(self):
        if connection.vendor != "sqlite":
            self.skipTest("SQLite-specific foreign_key_check behavior")

        executor = MigrationExecutor(connection)
        executor.migrate([("core", "0035_publishedquestion_fts_and_display_index")])
        executor.loader.build_graph()

        old_apps = executor.loader.project_state([("core", "0035_publishedquestion_fts_and_display_index")]).apps
        OldPaper = old_apps.get_model("core", "Paper")
        OldQuestion = old_apps.get_model("core", "Question")
        OldPublishedQuestion = old_apps.get_model("core", "PublishedQuestion")
        OldRegionRead = old_apps.get_model("core", "RegionRead")

        paper = OldPaper.objects.create(
            filename="老库升级验证.pdf",
            kind="pdf",
            source_path="/tmp/old.pdf",
            sha256="a" * 64,
            status="ready",
            pages=[],
        )
        question = OldQuestion.objects.create(
            paper=paper, number=1, question_type="single_choice", stem="题干必须保留", state="green"
        )
        pub = OldPublishedQuestion.objects.create(
            paper=paper,
            question=question,
            source_filename=paper.filename,
            number=1,
            question_type="single_choice",
            version=1,
            status="published",
            content={"stem": "入库题必须保留"},
            content_hash="h1",
            search_text="入库题必须保留",
        )
        rr = OldRegionRead.objects.create(question=question, page_idx=0, bbox=[0, 0, 100, 100], status="done")

        # Inject the exact dangling foreign keys observed on upgraded real DBs
        with connection.cursor() as cursor:
            cursor.execute("PRAGMA foreign_keys = OFF")
            cursor.execute('UPDATE "core_question" SET group_id = 878 WHERE id = %s', [question.pk])
            cursor.execute('UPDATE "core_publishedquestion" SET question_id = 999999 WHERE id = %s', [pub.pk.hex])
            cursor.execute('UPDATE "core_regionread" SET question_id = 999999 WHERE id = %s', [rr.pk])
            cursor.execute("PRAGMA foreign_keys = ON")
            before_violations = cursor.execute("PRAGMA foreign_key_check").fetchall()
        self.assertTrue(len(before_violations) >= 3)

        # Applying 0036 must succeed without IntegrityError from check_constraints()
        executor.loader.build_graph()
        executor.migrate([("core", "0036_publishedquestion_view_tracking")])

        with connection.cursor() as cursor:
            after_violations = cursor.execute("PRAGMA foreign_key_check").fetchall()
            q_row = cursor.execute(
                'SELECT id, group_id, stem FROM "core_question" WHERE id = %s', [question.pk]
            ).fetchone()
            pub_row = cursor.execute(
                'SELECT id, question_id, last_viewed_at, view_count FROM "core_publishedquestion" WHERE id = %s',
                [pub.pk.hex],
            ).fetchone()
            orphan_reads = cursor.execute(
                'SELECT COUNT(*) FROM "core_regionread" WHERE question_id = 999999'
            ).fetchone()

        self.assertEqual(after_violations, [])
        self.assertEqual(q_row, (question.pk, None, "题干必须保留"))
        self.assertEqual(pub_row, (pub.pk.hex, None, None, 0))
        self.assertEqual(orphan_reads[0], 0)
