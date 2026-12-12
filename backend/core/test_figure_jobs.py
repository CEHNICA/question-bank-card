"""Phase 2 tests: persistent FigureJob async queue, text-first pipeline, guards & recovery."""

from __future__ import annotations

import json
import tempfile
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from django.core.management import call_command
from django.db import IntegrityError, transaction
from django.test import Client, TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from PIL import Image, ImageDraw

from . import figure_jobs, library, pipeline, readers, views
from .figure_policy import CONFIRMED_NO_FIGURE
from .models import FigureJob, Paper, Question

HEADERS = {"HTTP_X_QB_REQUEST": "1"}


def _make_page(path: Path) -> None:
    img = Image.new("RGB", (800, 1000), "white")
    draw = ImageDraw.Draw(img)
    draw.rectangle((80, 100, 320, 260), outline="black", width=3)
    draw.line((380, 140, 620, 220), fill="blue", width=2)
    img.save(path, format="PNG")


def _engine():
    return SimpleNamespace(
        provider="siliconflow", model="mock-vision", api_key="test-key", base_url="http://127.0.0.1", wire="openai"
    )


def _mineru_zip(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    content = [
        {"page_idx": 0, "type": "text", "bbox": [50, 20, 900, 120], "text": "1. 如图，求面积。"},
        {"page_idx": 0, "type": "image", "bbox": [100, 150, 400, 420], "text": ""},
    ]
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("doc_content_list.json", json.dumps(content, ensure_ascii=False))


class FigureJobTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        override = override_settings(DATA_ROOT=self.root)
        override.enable()
        self.addCleanup(override.disable)

        self.page_path = self.root / "page_0.png"
        _make_page(self.page_path)
        self.paper = Paper.objects.create(
            filename="2026异步配图测试卷.pdf",
            kind="pdf",
            source_path=str(self.page_path),
            render_path=str(self.page_path),
            pages=[{"page_idx": 0, "width": 800, "height": 1000, "path": str(self.page_path)}],
            status=Paper.Status.READY,
            processing_plan={"revision": 1, "cloud_authorized": True},
        )

    def _question(self, number=1, *, candidates=None, state=Question.State.WAITING):
        return Question.objects.create(
            paper=self.paper,
            number=number,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [50, 50, 950, 450]}],
            regions_auto=[{"page_idx": 0, "bbox": [50, 50, 950, 450]}],
            figure_candidates=candidates if candidates is not None else [],
            stem="" if state == Question.State.WAITING else "如图，求阴影部分面积。",
            state=state,
        )

    def test_unique_active_constraint_per_question(self):
        q = self._question(state=Question.State.GREEN)
        j1 = FigureJob.objects.create(
            paper=self.paper, question=q, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.QUEUED
        )
        with self.assertRaises(IntegrityError), transaction.atomic():
            FigureJob.objects.create(
                paper=self.paper, question=q, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.RUNNING
            )
        j1.status = FigureJob.Status.DONE
        j1.save(update_fields=["status"])
        j2 = FigureJob.objects.create(
            paper=self.paper, question=q, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.QUEUED
        )
        self.assertNotEqual(j1.pk, j2.pk)

    def test_pure_text_card_creates_zero_figure_jobs(self):
        q = self._question(candidates=[], state=Question.State.WAITING)
        engine = _engine()
        with (
            figure_jobs.async_mode(True),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(
                readers,
                "read_question",
                return_value={
                    "type": "free_response",
                    "stem": "计算 $1+2$ 的值。",
                    "options": {},
                    "figures": {},
                    "missing_figure": False,
                },
            ),
        ):
            pipeline.read_questions(self.paper, [q], revision=1)
        q.refresh_from_db()
        self.assertEqual(q.stem, "计算 $1+2$ 的值。")
        self.assertEqual(FigureJob.objects.filter(question=q).count(), 0)

    def test_text_first_and_teacher_concurrent_edit_preserved_when_figure_job_runs(self):
        candidates = [
            {"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]},
            {"label": "2", "page_idx": 0, "bbox": [475, 140, 775, 220]},
        ]
        q = self._question(candidates=candidates, state=Question.State.WAITING)
        engine = _engine()

        with (
            figure_jobs.async_mode(True),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(
                readers,
                "read_question",
                return_value={
                    "type": "free_response",
                    "stem": "如图，求三角形面积。",
                    "options": {},
                    "figures": {"1": "stem", "2": "stem"},
                    "missing_figure": False,
                },
            ),
            mock.patch("core.figure_ink.classify_candidates") as mock_ink,
        ):
            pipeline.read_questions(self.paper, [q], revision=1)
            # In deferred read stage, figure_ink was NOT called synchronously!
            mock_ink.assert_not_called()

        q.refresh_from_db()
        self.assertEqual(q.stem, "如图，求三角形面积。")
        self.assertEqual(q.figures, [])
        self.assertTrue(figure_jobs.has_active_job(q.pk))

        # Teacher concurrently edits text while FigureJob is still queued.
        q.stem = "如图，求 $\\triangle ABC$ 的面积（老师人工改过）。"
        q.edited = True
        q.text_source = "human"
        q.save(update_fields=["stem", "edited", "text_source", "updated_at"])

        # Now FigureJob lane processes the job: #1 is printed, #2 is handwritten!
        with (
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(readers, "classify_candidate_ink_prompt", return_value="classify"),
            mock.patch.object(readers, "classify_candidate_ink", return_value={1: "printed", 2: "handwritten"}),
            mock.patch.object(readers, "figure_has_printed_ink", return_value=False),
        ):
            processed = figure_jobs.process_pending()

        self.assertEqual(processed, 1)
        q.refresh_from_db()
        # Teacher's text edit survived!
        self.assertEqual(q.stem, "如图，求 $\\triangle ABC$ 的面积（老师人工改过）。")
        self.assertTrue(q.edited)
        self.assertEqual(q.text_source, "human")
        # Printed figure #1 attached, handwritten #2 filtered out!
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["bbox"], [100, 100, 400, 260])
        job = FigureJob.objects.get(question=q)
        self.assertEqual(job.status, FigureJob.Status.DONE)

    def test_writeback_guards_cancel_stale_jobs_on_manual_action_or_region_edit(self):
        q = self._question(
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}], state=Question.State.GREEN
        )
        job = figure_jobs.enqueue(q, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=True)

        # Changing regions makes the queued job stale.
        q.regions = [{"page_idx": 0, "bbox": [60, 60, 920, 460]}]
        q.save(update_fields=["regions"])
        with mock.patch("core.pipeline.compute_deferred_figure_binding") as mock_bind:
            figure_jobs.process_pending()
            mock_bind.assert_not_called()
        job.refresh_from_db()
        self.assertEqual(job.status, FigureJob.Status.CANCELLED)

        # Manual figures also cancels stale job cleanly.
        q2 = self._question(number=2, state=Question.State.GREEN)
        job2 = figure_jobs.enqueue(q2, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=True)
        q2.figures = [{"slot": "stem", "page_idx": 0, "bbox": [100, 100, 400, 260], "source": "manual"}]
        q2.save(update_fields=["figures"])
        figure_jobs.process_pending()
        job2.refresh_from_db()
        self.assertEqual(job2.status, FigureJob.Status.CANCELLED)

    def test_failed_job_is_hidden_once_figures_are_attached_or_review_is_settled(self):
        q = self._question(state=Question.State.GREEN)
        job = figure_jobs.enqueue(q, kind=FigureJob.Kind.MINERU_FOLLOWUP, paper_revision=1, mineru_authorized=False)
        FigureJob.objects.filter(pk=job.pk).update(status=FigureJob.Status.FAILED, error="MinerU 账号池中没有可用账号")
        q.refresh_from_db()
        data = views.question_json(q)
        self.assertEqual(data["figure_job"]["status"], "failed")
        self.assertFalse(data["figure_job_pending"])

        # Once the card has figures, the failed background job is history.
        q.figures = [{"slot": "stem", "page_idx": 0, "bbox": [100, 100, 400, 260], "source": "manual"}]
        q.save(update_fields=["figures"])
        data = views.question_json(q)
        self.assertIsNone(data["figure_job"])
        self.assertFalse(data["figure_job_pending"])

        q.figure_review = {"status": "ok", "source": "human"}
        q.save(update_fields=["figure_review"])
        data = views.question_json(q)
        self.assertIsNone(data["figure_job"])
        self.assertFalse(data["figure_job_pending"])
        self.assertNotIn(q.pk, figure_jobs.latest_jobs_for_paper(self.paper.pk))
        response = Client().get(f"/api/papers/{self.paper.pk}/figure-jobs", **HEADERS)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["failed_count"], 0)
        self.assertNotIn(str(q.pk), response.json()["jobs"])

    def test_failed_job_is_hidden_after_question_range_changes(self):
        q = self._question(state=Question.State.GREEN)
        job = figure_jobs.enqueue(q, kind=FigureJob.Kind.MINERU_FOLLOWUP, paper_revision=1, mineru_authorized=False)
        FigureJob.objects.filter(pk=job.pk).update(status=FigureJob.Status.FAILED, error="MinerU 账号池中没有可用账号")
        q.regions = [{"page_idx": 0, "bbox": [60, 60, 920, 460]}]
        q.save(update_fields=["regions"])
        data = views.question_json(q)
        self.assertIsNone(data["figure_job"])

    def test_approve_and_publish_blocked_while_figure_job_active_and_unblocked_when_cancelled(self):
        q = self._question(
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}], state=Question.State.GREEN
        )
        figure_jobs.enqueue(q, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=True)
        client = Client()

        # 1. Single approve blocked
        res = client.post(
            f"/api/questions/{q.pk}/approve",
            data=json.dumps({"approved": True}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("后台处理中", res.json()["error"])

        # 2. approve_green skips question with active FigureJob
        res_green = client.post(
            f"/api/papers/{self.paper.pk}/approve-green",
            data=json.dumps({}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res_green.status_code, 200)
        self.assertEqual(res_green.json()["approved"], 0)
        self.assertEqual(len(res_green.json()["skipped"]), 1)

        # 3. Direct library.publish blocked even if approved flag forced
        q.approved = True
        q.save(update_fields=["approved"])
        with self.assertRaisesRegex(ValueError, "后台处理中"):
            library.publish(q)
        q.approved = False
        q.save(update_fields=["approved"])

        # 4. confirm_no_figure cancels the job and unblocks approval
        res_no = client.post(
            f"/api/questions/{q.pk}/figure-review",
            data=json.dumps({"decision": "confirm_no_figure"}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res_no.status_code, 200)
        self.assertFalse(figure_jobs.has_active_job(q.pk))

        res_ok = client.post(
            f"/api/questions/{q.pk}/approve",
            data=json.dumps({"approved": True}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res_ok.status_code, 200)
        self.assertTrue(res_ok.json()["question"]["approved"])

    def test_mineru_followup_cloud_authorization_and_execution(self):
        q1 = self._question(state=Question.State.GREEN)
        # Disallowed cloud auth -> fails without calling MinerU
        job_denied = figure_jobs.enqueue(
            q1, kind=FigureJob.Kind.MINERU_FOLLOWUP, paper_revision=1, mineru_authorized=False, vision_authorized=False
        )
        with mock.patch("core.pipeline.request_extract_file_from_pool") as mock_extract:
            figure_jobs.process_pending()
            mock_extract.assert_not_called()
        job_denied.refresh_from_db()
        self.assertEqual(job_denied.status, FigureJob.Status.FAILED)
        self.assertIn("未授权", job_denied.error)

        # Authorized -> attaches figures from MinerU zip without calling vision when vision_authorized=False
        job_ok = figure_jobs.enqueue(
            q1, kind=FigureJob.Kind.MINERU_FOLLOWUP, paper_revision=1, mineru_authorized=True, vision_authorized=False
        )

        def fake_extract(render, dest, page_count, cancel=None, **_kwargs):
            _mineru_zip(dest)

        with (
            mock.patch("core.pipeline.request_extract_file_from_pool", side_effect=fake_extract),
            mock.patch("core.figure_ink.classify_candidates") as mock_ink,
        ):
            figure_jobs.process_pending()
            mock_ink.assert_not_called()
        job_ok.refresh_from_db()
        self.assertEqual(job_ok.status, FigureJob.Status.DONE)
        q1.refresh_from_db()
        self.assertEqual(len(q1.figures), 1)
        self.assertEqual(q1.figures[0]["source"], "mineru_parallel")

    def test_retry_backoff_quota_pause_recovery_and_api_endpoints(self):
        q1 = self._question(
            number=1,
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}],
            state=Question.State.GREEN,
        )
        q2 = self._question(
            number=2,
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 500, 400, 700]}],
            state=Question.State.GREEN,
        )
        j1 = figure_jobs.enqueue(q1, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=True)

        # 1. Transient error requeues j1 with backoff
        with mock.patch(
            "core.pipeline.compute_deferred_figure_binding", side_effect=readers.ReaderError("network glitch")
        ):
            figure_jobs.process_pending(max_jobs=1)
        j1.refresh_from_db()
        self.assertEqual(j1.status, FigureJob.Status.QUEUED)
        self.assertEqual(j1.attempts, 1)
        self.assertIsNotNone(j1.next_retry_at)

        # 2. Quota exhausted fails j2 AND pauses remaining QUEUED CLASSIFY_BIND jobs (j1) on same paper
        j2 = figure_jobs.enqueue(q2, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=True)
        with mock.patch(
            "core.pipeline.compute_deferred_figure_binding", side_effect=readers.ReaderQuotaExhausted("quota")
        ):
            figure_jobs.process_pending(max_jobs=1)
        j1.refresh_from_db()
        j2.refresh_from_db()
        self.assertEqual(j1.status, FigureJob.Status.FAILED)
        self.assertEqual(j2.status, FigureJob.Status.FAILED)
        self.assertIn("额度", j2.error)

        # 3. Lightweight status + retry + cancel endpoints work without bumping content_revision
        client = Client()
        res_list = client.get(f"/api/papers/{self.paper.pk}/figure-jobs")
        self.assertEqual(res_list.status_code, 200)
        self.assertEqual(res_list.json()["active_count"], 0)
        self.assertEqual(res_list.json()["failed_count"], 2)

        rev_before = q1.content_revision
        res_retry = client.post(
            f"/api/questions/{q1.pk}/retry-figure-job", data=json.dumps({}), content_type="application/json", **HEADERS
        )
        self.assertEqual(res_retry.status_code, 200)
        self.assertTrue(res_retry.json()["question"]["figure_job_pending"])
        q1.refresh_from_db()
        self.assertEqual(q1.content_revision, rev_before)

        res_cancel = client.post(
            f"/api/questions/{q1.pk}/cancel-figure-job", data=json.dumps({}), content_type="application/json", **HEADERS
        )
        self.assertEqual(res_cancel.status_code, 200)
        self.assertFalse(res_cancel.json()["question"]["figure_job_pending"])

        # 4. recover_interrupted resets crashed RUNNING job
        crashed = figure_jobs.enqueue(q1, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=False)
        FigureJob.objects.filter(pk=crashed.pk).update(status=FigureJob.Status.RUNNING, attempts=1)
        self.assertEqual(figure_jobs.recover_interrupted(), 1)
        crashed.refresh_from_db()
        self.assertEqual(crashed.status, FigureJob.Status.QUEUED)

    def test_run_worker_once_drains_figure_jobs(self):
        q = self._question(
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}], state=Question.State.GREEN
        )
        job = figure_jobs.enqueue(
            q,
            kind=FigureJob.Kind.CLASSIFY_BIND,
            paper_revision=1,
            vision_authorized=False,
            payload={"raw_figures": {"1": "stem"}},
        )
        with (
            mock.patch("core.management.commands.run_worker.SingleInstance"),
            mock.patch("core.management.commands.run_worker.apply_saved_settings"),
            mock.patch("core.management.commands.run_worker.clean_saved_example_labels"),
        ):
            call_command("run_worker", once=True)
        job.refresh_from_db()
        self.assertEqual(job.status, FigureJob.Status.DONE)
        q.refresh_from_db()
        self.assertEqual(len(q.figures), 1)

    def test_cancel_figure_job_endpoint_clears_pending_flag_in_db(self):
        q = self._question(
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}], state=Question.State.YELLOW
        )
        q.flags = [pipeline.FLAG_PARALLEL_FIGURE_PENDING]
        q.save(update_fields=["flags"])
        figure_jobs.enqueue(q, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=False)
        res = Client().post(
            f"/api/questions/{q.pk}/cancel-figure-job", data=json.dumps({}), content_type="application/json", **HEADERS
        )
        self.assertEqual(res.status_code, 200, res.content)
        q.refresh_from_db()
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q.flags)

    def test_classify_bind_persists_layout_and_scratch_and_mineru_mode_enqueues_vision(self):
        q = self._question(
            number=3,
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}],
            state=Question.State.GREEN,
        )
        q.read_a = {"stem": "如图", "figures": {"1": "stem"}}
        q.save(update_fields=["read_a", "updated_at"])
        job = figure_jobs.enqueue(
            q,
            kind=FigureJob.Kind.CLASSIFY_BIND,
            paper_revision=1,
            vision_authorized=True,
            payload={"raw_figures": {"1": "stem"}},
        )
        fake_result = {
            "figures": [{"slot": "stem", "page_idx": 0, "bbox": [100, 100, 400, 260], "source": "auto"}],
            "figure_review": {"status": "ok", "source": "automatic"},
            "figure_flags": [],
            "foreign_figures": [],
            "layout_diag": {"stem_ratio": 0.45, "figure_count": 1},
            "scratch": {"2": "handwritten"},
        }
        with mock.patch("core.pipeline.compute_deferred_figure_binding", return_value=fake_result):
            figure_jobs.execute_job(figure_jobs.claim_next())
        q.refresh_from_db()
        job.refresh_from_db()
        self.assertEqual(job.status, FigureJob.Status.DONE)
        self.assertEqual(q.read_a.get("figure_layout"), {"stem_ratio": 0.45, "figure_count": 1})
        self.assertEqual(q.read_a.get("figures_handwritten"), {"2": "handwritten"})

    def test_lease_expiry_and_retry_guards_and_chunked_encoding_retry(self):
        q1 = self._question(
            number=1,
            candidates=[{"label": "1", "page_idx": 0, "bbox": [100, 100, 400, 260]}],
            state=Question.State.YELLOW,
        )
        q1.flags = [pipeline.FLAG_PARALLEL_FIGURE_PENDING]
        q1.save(update_fields=["flags"])
        expired = figure_jobs.enqueue(q1, kind=FigureJob.Kind.CLASSIFY_BIND, paper_revision=1, vision_authorized=False)
        FigureJob.objects.filter(pk=expired.pk).update(
            status=FigureJob.Status.RUNNING,
            attempts=expired.max_attempts,
            leased_until=timezone.now() - timezone.timedelta(seconds=30),
        )
        self.assertIsNone(figure_jobs.claim_next())
        expired.refresh_from_db()
        q1.refresh_from_db()
        self.assertEqual(expired.status, FigureJob.Status.FAILED)
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q1.flags)

        # Retry guards
        unauth = figure_jobs.enqueue(q1, kind=FigureJob.Kind.MINERU_FOLLOWUP, paper_revision=1, mineru_authorized=False)
        FigureJob.objects.filter(pk=unauth.pk).update(status=FigureJob.Status.FAILED)
        with self.assertRaises(ValueError):
            figure_jobs.retry_question(q1)

        q1.state = Question.State.READING
        q1.save(update_fields=["state", "updated_at"])
        with self.assertRaises(ValueError):
            figure_jobs.retry_question(q1)

        # readers._post retries ChunkedEncodingError
        import requests as req

        ok_resp = mock.Mock(status_code=200)
        with (
            mock.patch.object(
                readers.requests, "post", side_effect=[req.exceptions.ChunkedEncodingError("reset"), ok_resp]
            ) as mock_post,
            mock.patch.object(readers, "_reader_pause"),
            mock.patch.object(readers, "_check_request"),
        ):
            resp = readers._post("http://127.0.0.1/chat", "key", {}, (5, 5))
        self.assertIs(resp, ok_resp)
        self.assertEqual(mock_post.call_count, 2)


class SingleImageRereadFigureJobTests(TransactionTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        override = override_settings(DATA_ROOT=self.root)
        override.enable()
        self.addCleanup(override.disable)
        self.page_path = self.root / "page_0.png"
        _make_page(self.page_path)

    def _single_image_paper(self, **plan_overrides):
        plan = {
            "schema": 1,
            "revision": 1,
            "mode": "vision_direct",
            "requested_mode": "auto",
            "cloud_authorized": True,
            "figure_followup": True,
            "auto_fallback": True,
            "fallback_reason": "单张图片先整图识读；MinerU 后台补原图。",
            "pages": [{"page_idx": 0, "mode": "vision_direct"}],
        }
        plan.update(plan_overrides)
        return Paper.objects.create(
            filename="单图重读补图测试.png",
            kind="image",
            source_path=str(self.page_path),
            render_path=str(self.page_path),
            pages=[{"page_idx": 0, "width": 800, "height": 1000, "path": str(self.page_path)}],
            status=Paper.Status.READY,
            total=1,
            progress=1,
            processing_plan=plan,
        )

    def _single_image_question(self, paper, **overrides):
        defaults = {
            "paper": paper,
            "number": 1,
            "question_type": "free_response",
            "regions": [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            "regions_auto": [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            "start_source": "single_image",
            "body_mode": "text",
            "processing_mode": "auto",
            "state": Question.State.YELLOW,
            "stem": "",
        }
        defaults.update(overrides)
        return Question.objects.create(**defaults)

    def test_reread_single_image_after_quota_fallback_queues_and_runs_mineru_followup(self):
        paper = self._single_image_paper()
        paper.status = Paper.Status.READING
        paper.progress = 0
        paper.save(update_fields=["status", "progress"])
        q = self._single_image_question(paper, state=Question.State.WAITING)
        engine = _engine()

        with (
            mock.patch.object(pipeline, "_start_mineru_ahead", return_value=None),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(readers, "read_multi_question", side_effect=readers.ReaderQuotaExhausted("quota")),
            mock.patch.object(readers, "read_question", side_effect=readers.ReaderQuotaExhausted("quota")),
        ):
            pipeline.process_paper(paper)

        paper.refresh_from_db()
        q.refresh_from_db()
        self.assertEqual(paper.status, Paper.Status.READY)
        self.assertEqual(paper.processing_plan["mode"], "manual")
        self.assertTrue(paper.processing_plan.get("fallback_auto_manual"))
        self.assertEqual(q.processing_mode, "manual")
        self.assertEqual(q.body_mode, "source_image")

        client = Client()
        reading_payload = {
            "type": "free_response",
            "stem": "如图2，求阴影部分面积。",
            "options": {},
            "figures": {},
            "missing_figure": True,
            "number_seen": 1,
        }
        with (
            mock.patch.object(readers, "configured", side_effect=lambda name: name in {"mineru", "siliconflow"}),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(readers, "assistant_mode", return_value=False),
            mock.patch("core.views._vision_ready", return_value=True),
        ):
            res = client.post(
                f"/api/questions/{q.pk}/reread",
                data=json.dumps({"revision": q.content_revision}),
                content_type="application/json",
                **HEADERS,
            )
            self.assertEqual(res.status_code, 200, res.content)

            with (
                figure_jobs.async_mode(True),
                mock.patch.object(readers, "read_multi_question", return_value=[reading_payload]),
                mock.patch.object(readers, "read_question", return_value=reading_payload),
            ):
                self.assertEqual(pipeline.process_rereads(), 1)

        q.refresh_from_db()
        self.assertEqual(q.body_mode, "text")
        self.assertEqual(q.stem, "如图2，求阴影部分面积。")
        self.assertIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q.flags)
        job = FigureJob.objects.get(question=q, kind=FigureJob.Kind.MINERU_FOLLOWUP)
        self.assertEqual(job.status, FigureJob.Status.QUEUED)
        self.assertTrue(job.mineru_authorized)
        self.assertTrue(job.vision_authorized)

        # Teacher edits text concurrently while MinerU runs
        q.stem = "如图2，求阴影部分面积（已校对）。"
        q.edited = True
        q.save(update_fields=["stem", "edited", "updated_at"])

        with (
            mock.patch.object(
                pipeline,
                "request_extract_file_from_pool",
                side_effect=lambda r, d, p, cancel=None, **_kw: _mineru_zip(d),
            ),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch("core.figure_ink.classify_candidates", return_value={}),
        ):
            self.assertEqual(figure_jobs.process_pending(), 1)

        job.refresh_from_db()
        q.refresh_from_db()
        self.assertEqual(job.status, FigureJob.Status.DONE)
        self.assertEqual(q.stem, "如图2，求阴影部分面积（已校对）。")
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["source"], "mineru_parallel")
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q.flags)

    def test_reread_single_image_vision_direct_queues_async_and_attaches_cached_inline(self):
        paper = self._single_image_paper()
        q = self._single_image_question(paper, state=Question.State.RED, reread_requested=True)
        engine = _engine()
        payload_a = {
            "type": "free_response",
            "stem": "如图，求角A。",
            "options": {},
            "figures": {},
            "missing_figure": True,
            "number_seen": 1,
        }
        with (
            figure_jobs.async_mode(True),
            mock.patch.object(readers, "configured", side_effect=lambda name: name == "mineru"),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(readers, "read_multi_question", return_value=[payload_a]),
            mock.patch.object(readers, "read_question", return_value=payload_a),
        ):
            self.assertEqual(pipeline.process_rereads(), 1)
        job = FigureJob.objects.get(question=q, kind=FigureJob.Kind.MINERU_FOLLOWUP)
        self.assertEqual(job.status, FigureJob.Status.QUEUED)

        # Inline reread reuses cached mineru_result.zip immediately without remote call
        paper2 = self._single_image_paper()
        q2 = self._single_image_question(paper2, state=Question.State.RED, reread_requested=True)
        _mineru_zip(pipeline.paper_dir(paper2) / "mineru_result.zip")
        payload_b = {
            "type": "free_response",
            "stem": "如图，求面积。",
            "options": {},
            "figures": {},
            "missing_figure": True,
            "number_seen": 1,
        }
        with (
            figure_jobs.async_mode(False),
            mock.patch.object(readers, "configured", return_value=False),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch("core.figure_ink.classify_candidates", return_value={}),
            mock.patch.object(
                pipeline, "request_extract_file_from_pool", side_effect=AssertionError("should reuse archive")
            ),
            mock.patch.object(readers, "read_multi_question", return_value=[payload_b]),
            mock.patch.object(readers, "read_question", return_value=payload_b),
        ):
            self.assertEqual(pipeline.process_rereads(), 1)
        q2.refresh_from_db()
        self.assertEqual(len(q2.figures), 1)

    def test_reread_and_retry_respect_explicit_manual_stop_and_cloud_authorization(self):
        from . import intake

        engine = _engine()
        payload = {
            "type": "free_response",
            "stem": "如图，求新值。",
            "options": {},
            "figures": {},
            "missing_figure": True,
            "number_seen": 1,
        }
        # 1. Explicit switch_to_manual stops MinerU permanently for this paper
        paper_stopped = self._single_image_paper()
        q_stopped = self._single_image_question(paper_stopped, stem="如图，求值。")
        intake.switch_to_manual(paper_stopped)
        q_stopped.refresh_from_db()
        q_stopped.reread_requested = True
        q_stopped.ocr_pending = True
        q_stopped.save(update_fields=["reread_requested", "ocr_pending"])
        with (
            figure_jobs.async_mode(True),
            mock.patch.object(readers, "configured", side_effect=lambda name: name == "mineru"),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(readers, "read_multi_question", return_value=[payload]),
            mock.patch.object(readers, "read_question", return_value=payload),
        ):
            pipeline.process_rereads()
            self.assertFalse(FigureJob.objects.filter(question=q_stopped).exists())
            q_stopped.refresh_from_db()
            self.assertEqual(q_stopped.stem, "如图，求新值。")
            self.assertFalse(figure_jobs.can_mineru_figure_followup(q_stopped))
            with self.assertRaises(ValueError):
                figure_jobs.retry_question(q_stopped)

        # 2. Explicit select_manual (even without CANCEL_FILE) also sets mineru_stopped
        paper_sel = self._single_image_paper()
        q_sel = self._single_image_question(paper_sel, stem="如图，求值。")
        intake.select_manual(paper_sel)
        q_sel.refresh_from_db()
        with mock.patch.object(readers, "configured", return_value=True):
            self.assertFalse(figure_jobs.can_mineru_figure_followup(q_sel))

        # 3. Unauthorized paper never escalates to MinerU
        paper_unauth = self._single_image_paper(cloud_authorized=False)
        q_unauth = self._single_image_question(
            paper_unauth, stem="如图，求值。", reread_requested=True, state=Question.State.WAITING
        )
        with (
            figure_jobs.async_mode(True),
            mock.patch.object(readers, "configured", return_value=True),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch.object(readers, "read_multi_question", return_value=[payload]),
            mock.patch.object(readers, "read_question", return_value=payload),
        ):
            pipeline.process_rereads()
            self.assertFalse(FigureJob.objects.filter(question=q_unauth).exists())
            q_unauth.refresh_from_db()
            self.assertEqual(q_unauth.stem, "如图，求新值。")
            self.assertFalse(figure_jobs.can_mineru_figure_followup(q_unauth))
            with self.assertRaises(ValueError):
                figure_jobs.retry_question(q_unauth)

    def test_legacy_quota_fallback_card_exposes_can_mineru_followup_and_retry_endpoint(self):
        paper = self._single_image_paper(
            mode="manual",
            revision=2,
            fallback_reason="所选识读服务未完成，原页与已有成果已保留，可继续手工处理。",
            pages=[{"page_idx": 0, "mode": "manual"}],
        )
        q = self._single_image_question(
            paper,
            processing_mode="manual",
            body_mode="text",
            stem="(3) 如图2，点F在第三象限，求t的值。",
            state=Question.State.YELLOW,
        )
        client = Client()
        engine = _engine()
        with mock.patch.object(readers, "configured", side_effect=lambda name: name == "mineru"):
            detail = client.get(f"/api/papers/{paper.pk}")
            self.assertEqual(detail.status_code, 200)
            q_data = detail.json()["questions"][0]
            self.assertEqual(q_data["figure_review"]["status"], "blocked_missing")
            self.assertTrue(q_data["can_mineru_figure_followup"])

            rev_before = q.content_revision
            res = client.post(
                f"/api/questions/{q.pk}/retry-figure-job",
                data=json.dumps({}),
                content_type="application/json",
                **HEADERS,
            )
            self.assertEqual(res.status_code, 200, res.content)
            updated = res.json()["question"]
            self.assertTrue(updated["figure_job_pending"])
            self.assertTrue(updated["parallel_figure_pending"])
            self.assertEqual(updated["figure_job"]["kind"], "mineru_followup")
            self.assertFalse(updated["can_mineru_figure_followup"])

        q.refresh_from_db()
        self.assertEqual(q.content_revision, rev_before)

        with (
            mock.patch.object(
                pipeline,
                "request_extract_file_from_pool",
                side_effect=lambda r, d, p, cancel=None, **_kw: _mineru_zip(d),
            ),
            mock.patch.object(readers, "primary_engine", return_value=engine),
            mock.patch("core.figure_ink.classify_candidates", return_value={}),
        ):
            self.assertEqual(figure_jobs.process_pending(), 1)

        q.refresh_from_db()
        self.assertEqual(len(q.figures), 1)
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q.flags)
