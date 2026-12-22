"""LAN 拍照卷在电脑端「整图 AI 识读」：CAS、权限、绝不覆盖已有成果、走 vision_direct 管线。"""

import hashlib
import io
import json
import tempfile
from pathlib import Path
from unittest import mock

from django.test import TestCase, override_settings
from PIL import Image

from . import pipeline, readers, single_image_read
from .models import Block, Paper, Question, QuestionGroup


def jpeg_bytes(width=400, height=600):
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (250, 250, 248)).save(buffer, "JPEG", quality=85)
    return buffer.getvalue()


class SingleImageReadTests(TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        setting = override_settings(DATA_ROOT=self.root)
        setting.enable()
        self.addCleanup(setting.disable)

    def photo_paper(
        self,
        *,
        mode="manual",
        status=Paper.Status.READY,
        with_group=True,
        material_type="exam",
        pages=None,
        archived=False,
    ):
        data = jpeg_bytes()
        paper = Paper.objects.create(
            filename="拍照录题-20261221-221740.jpg",
            kind="image",
            material_type=material_type,
            sha256=hashlib.sha256(data).hexdigest(),
            status=status,
            archived=archived,
            processing_plan={"schema": 1, "mode": mode, "revision": 0},
        )
        folder = self.root / str(paper.pk)
        folder.mkdir()
        source = folder / "source.jpg"
        source.write_bytes(data)
        paper.source_path = str(source)
        paper.pages = pages if pages is not None else [{"page_idx": 0, "width": 400, "height": 600}]
        paper.save()
        if with_group:
            QuestionGroup.objects.create(
                paper=paper,
                title=paper.display_name,
                kind="exam",
                sequence=0,
                page_start=1,
                page_end=1,
                metadata={"pages": [0], "source": "manual"},
            )
        return paper

    def post(self, paper, payload=None, *, vision_ready=True, cloud_ready=False, configured=False):
        if payload is None:
            payload = {"revision": 0, "allow_cloud": True}
        with (
            mock.patch("core.views._vision_ready", return_value=vision_ready),
            mock.patch("core.views._cloud_cut_ready", return_value=cloud_ready),
            mock.patch("core.views._reader_unavailable_sentence", return_value="还没有可用的看图读题模型。"),
            mock.patch.object(readers, "configured", return_value=configured),
            mock.patch.object(pipeline, "request_extract_file_from_pool") as cloud,
            mock.patch("requests.sessions.Session.request", side_effect=AssertionError("No endpoint network")),
        ):
            result = self.client.post(
                f"/api/papers/{paper.pk}/single-image-read",
                json.dumps(payload),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
        cloud.assert_not_called()
        return result

    def test_endpoint_has_local_json_guard_method_and_payload_contract(self):
        paper = self.photo_paper()
        path = f"/api/papers/{paper.pk}/single-image-read"
        self.assertEqual(self.client.get(path).status_code, 405)
        self.assertEqual(self.client.post(path, "{}", content_type="application/json").status_code, 403)
        self.assertEqual(
            self.client.post(path, "{}", content_type="text/plain", HTTP_X_QB_REQUEST="1").status_code, 415
        )
        self.assertEqual(
            self.client.post(path, "[]", content_type="application/json", HTTP_X_QB_REQUEST="1").status_code, 400
        )
        for payload in (
            {},
            {"revision": None},
            {"revision": True},
            {"revision": "0"},
            {"revision": -1},
            {"revision": 0, "allow_cloud": 1},
            {"revision": 0, "allow_cloud": "true"},
            {"revision": 0, "expected_mode": []},
            {"revision": 0, "expected_mode": "auto"},
            {"revision": 0, "model": "paid"},
        ):
            with self.subTest(payload=payload):
                self.assertEqual(self.post(paper, payload).status_code, 400)
        paper.refresh_from_db()
        self.assertEqual(paper.processing_plan["revision"], 0)
        self.assertEqual(paper.status, Paper.Status.READY)
        self.assertFalse(paper.questions.exists())

    def test_starts_vision_direct_on_the_existing_manual_group_without_cloud_at_click(self):
        paper = self.photo_paper()
        response = self.post(paper)
        self.assertEqual(response.status_code, 200, response.content)
        data = response.json()
        self.assertEqual(data["action"], "queued_vision_direct")
        self.assertTrue(data["changed"])
        self.assertTrue(data["requires_cloud"])
        self.assertEqual(data["paper"]["parse_mode"], "vision_direct")
        self.assertEqual(data["paper"]["status"], Paper.Status.READING)

        paper.refresh_from_db()
        plan = paper.processing_plan
        self.assertEqual(paper.status, Paper.Status.READING)
        self.assertEqual(paper.total, 1)
        self.assertEqual(paper.progress, 0)
        self.assertEqual(plan["mode"], "vision_direct")
        self.assertEqual(plan["revision"], 1)
        self.assertEqual(plan["requested_mode"], "auto")
        self.assertTrue(plan["cloud_authorized"])
        self.assertTrue(plan["auto_fallback"])
        self.assertFalse(plan["figure_followup"])
        self.assertIn("整张图片", plan["fallback_reason"])
        self.assertEqual(plan["vision_single_digest"], hashlib.sha256(jpeg_bytes()).hexdigest())

        self.assertEqual(paper.question_groups.count(), 1, "LAN 手工卷自带的题组必须原样复用，不能再建一个")
        group = paper.question_groups.get()
        self.assertEqual(group.metadata.get("source"), "manual")
        question = paper.questions.get()
        self.assertEqual(question.group_id, group.pk)
        self.assertEqual(question.number, 1)
        self.assertEqual(question.start_source, "single_image")
        self.assertEqual(question.body_mode, "text")
        self.assertEqual(question.processing_mode, "auto")
        self.assertEqual(question.state, Question.State.WAITING)
        self.assertEqual(question.regions, [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}])
        self.assertEqual(question.regions_auto, question.regions)
        self.assertIn(single_image_read.VISION_SINGLE_FLAG, question.flags)

        # 版本号已变，重复提交旧版本必须被挡住
        again = self.post(paper)
        self.assertEqual(again.status_code, 409)
        self.assertEqual(again.json()["reason"], "stale_revision")
        self.assertEqual(paper.questions.count(), 1)
        self.assertEqual(paper.question_groups.count(), 1)

    def test_creates_one_group_only_when_manual_task_has_none(self):
        paper = self.photo_paper(with_group=False)
        response = self.post(paper)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(paper.question_groups.count(), 1)
        group = paper.question_groups.get()
        self.assertEqual(group.kind, "exam")
        self.assertEqual(group.metadata, {"pages": [0], "source": "single_image"})
        self.assertEqual(paper.questions.get().group_id, group.pk)

    def test_cloud_ready_turns_on_background_figure_followup(self):
        paper = self.photo_paper()
        response = self.post(paper, cloud_ready=True)
        self.assertEqual(response.status_code, 200, response.content)
        paper.refresh_from_db()
        self.assertTrue(paper.processing_plan["figure_followup"])
        self.assertIn("MinerU", paper.processing_plan["fallback_reason"])

    def test_requires_explicit_cloud_authorization(self):
        paper = self.photo_paper()
        for payload in ({"revision": 0}, {"revision": 0, "allow_cloud": False}):
            with self.subTest(payload=payload):
                response = self.post(paper, payload)
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["reason"], "cloud_authorization")
                self.assertEqual(response.json()["paper"]["parse_mode"], "manual")
        paper.refresh_from_db()
        self.assertEqual(paper.processing_plan["mode"], "manual")
        self.assertEqual(paper.processing_plan["revision"], 0)
        self.assertFalse(paper.questions.exists())

    def test_rejects_when_no_vision_reader_is_configured(self):
        paper = self.photo_paper()
        response = self.post(paper, vision_ready=False)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["reason"], "missing_reader")
        paper.refresh_from_db()
        self.assertEqual(paper.processing_plan["revision"], 0)
        self.assertEqual(paper.status, Paper.Status.READY)

    def test_never_touches_saved_cards_or_cuts(self):
        paper = self.photo_paper()
        Question.objects.create(paper=paper, number=1, processing_mode="manual", state=Question.State.YELLOW)
        response = self.post(paper)
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["reason"], "has_questions")
        self.assertEqual(paper.questions.count(), 1)

        paper2 = self.photo_paper()
        Block.objects.create(paper=paper2, seq=0, type="text", page_idx=0, bbox=[0, 0, 10, 10], text="题")
        self.assertEqual(self.post(paper2).json()["reason"], "has_questions")
        self.assertFalse(paper2.questions.exists())

    def test_rejects_other_shapes_modes_statuses_and_stale_revision(self):
        self.assertEqual(
            self.post(self.photo_paper(), {"revision": 1, "allow_cloud": True}).json()["reason"], "stale_revision"
        )
        self.assertEqual(self.post(self.photo_paper(mode="vision_direct")).json()["reason"], "wrong_mode")
        self.assertEqual(self.post(self.photo_paper(status=Paper.Status.READING)).json()["reason"], "busy")
        self.assertEqual(self.post(self.photo_paper(archived=True)).json()["reason"], "archived")
        self.assertEqual(
            self.post(
                self.photo_paper(
                    pages=[{"page_idx": 0, "width": 400, "height": 600}, {"page_idx": 1, "width": 400, "height": 600}]
                )
            ).json()["reason"],
            "not_single_image",
        )
        # PDF 卷不走整图识读（只有单张完整图片可以）
        pdf_paper = self.photo_paper()
        pdf_paper.kind = "pdf"
        pdf_paper.save(update_fields=["kind"])
        self.assertEqual(self.post(pdf_paper).json()["reason"], "not_single_image")

    def test_started_paper_drains_through_the_normal_vision_direct_worker_path(self):
        paper = self.photo_paper()
        self.assertEqual(self.post(paper).status_code, 200)
        paper.refresh_from_db()
        with (
            mock.patch.object(pipeline, "_read_questions_for_paper") as read,
            mock.patch.object(pipeline, "_start_mineru_ahead", return_value=None),
            mock.patch.object(pipeline, "_guard_router_missed_split"),
            mock.patch.object(pipeline, "_audit_choice_options"),
            mock.patch.object(pipeline, "attach_mineru_split_regions", return_value=False),
            mock.patch.object(pipeline, "_supplement_single_card_paper", return_value=False),
            mock.patch.object(pipeline, "attach_parallel_figures"),
        ):
            pipeline.process_paper(paper)
        read.assert_called_once()
        _paper, pending, *_rest = read.call_args.args
        self.assertEqual([question.pk for question in pending], [paper.questions.get().pk])
        paper.refresh_from_db()
        self.assertEqual(paper.status, Paper.Status.READY)
        self.assertEqual(paper.processing_plan["mode"], "vision_direct")
