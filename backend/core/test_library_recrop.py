"""Tests for in-library original-page recropping and AI re-OCR (library_recrop)."""

from __future__ import annotations

import json
import os
import tempfile
import uuid
from pathlib import Path
from unittest import mock

from django.test import Client, TestCase, override_settings
from PIL import Image, ImageDraw

from . import library, library_solutions, library_tagging, readers, recrop_jobs
from .models import LibrarySolution, LibraryTag, Paper, PublishedQuestion, Question, RecropOcrJob

HEADERS = {"HTTP_X_QB_REQUEST": "1"}


def _fake_page(path: Path, color: str = "white") -> None:
    img = Image.new("RGB", (600, 800), color)
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 560, 320), outline="black", width=3)
    draw.rectangle((60, 120, 300, 280), fill="navy")
    img.save(path, format="PNG")


class LibraryRecropTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data_root = Path(self.tmp.name)
        self.override = override_settings(DATA_ROOT=self.data_root)
        self.override.enable()
        self.addCleanup(self.override.disable)

        page_path = self.data_root / "page_0.png"
        _fake_page(page_path)
        self.paper = Paper.objects.create(
            filename="2026测试卷.pdf",
            kind="pdf",
            source_path=str(page_path),
            render_path=str(page_path),
            pages=[{"page_idx": 0, "width": 600, "height": 800, "path": str(page_path)}],
            status=Paper.Status.READY,
        )
        self.question = Question.objects.create(
            paper=self.paper,
            number=1,
            question_type="single_choice",
            body_mode="text",
            stem="已知几何图形如图所示（少裁了一角），求面积。",
            options={"A": "1", "B": "2", "C": "3", "D": "4"},
            regions=[{"page_idx": 0, "bbox": [50, 50, 900, 380]}],
            figures=[{"page_idx": 0, "bbox": [100, 150, 400, 300], "source": "manual", "slot": "stem"}],
            state=Question.State.GREEN,
            approved=True,
            approved_content_hash="",
        )
        from django.utils import timezone

        library.approve(self.question, now=timezone.now(), source="human")
        self.question.save()
        self.pub, _ = library.publish(self.question)

        # 挂载正式标签、OneNote 元数据与激活解析，验证新版本发布后全部保留。
        tag = LibraryTag.objects.create(name="函数与几何", kind="knowledge")
        library_tagging.assign(
            {
                "publication_ids": [str(self.pub.pk)],
                "add": [str(tag.pk)],
                "remove": [],
                "expected_revisions": {str(self.pub.pk): self.pub.tag_revision},
                "request_id": str(uuid.uuid4()),
            }
        )
        library.save_extras(self.pub, {**(self.pub.extras or {}), "onenote": {"page_id": "pg-1", "title": "第1题笔记"}})
        library_solutions.save(
            self.pub,
            {
                "base_revision": None,
                "answer": "C",
                "analysis": "既有解析需要跟着新版一起走。",
                "figures": [],
                "sync_library": True,
            },
        )
        self.pub.refresh_from_db()
        self.client = Client()

    def test_replace_figure_publishes_new_version_and_preserves_metadata(self):
        resp = self.client.post(
            f"/api/library/{self.pub.pk}/recrop",
            data=json.dumps(
                {"action": "replace_figure", "page_idx": 0, "bbox": [80, 140, 520, 360], "figure_index": 0}
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(resp.status_code, 200, resp.content.decode())
        body = resp.json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["previous_id"], str(self.pub.pk))
        new_id = body["publication"]["id"]
        self.assertNotEqual(new_id, str(self.pub.pk))

        old_pub = PublishedQuestion.objects.get(pk=self.pub.pk)
        new_pub = PublishedQuestion.objects.get(pk=new_id)
        self.assertEqual(old_pub.status, PublishedQuestion.Status.SUPERSEDED)
        self.assertEqual(new_pub.status, PublishedQuestion.Status.PUBLISHED)
        self.assertEqual(new_pub.version, 2)
        self.assertEqual(new_pub.content["figures"][0]["bbox"], [80.0, 140.0, 520.0, 360.0])
        self.assertEqual((new_pub.extras or {}).get("onenote", {}).get("page_id"), "pg-1")
        self.assertEqual(len(body["publication"]["tags"]), 1)
        sol = LibrarySolution.objects.get(pk=new_pub.extras["solution_id"])
        self.assertEqual(sol.publication_id, new_pub.pk)
        self.assertEqual(sol.analysis, "既有解析需要跟着新版一起走。")

    def test_replace_source_image_updates_regions_and_publishes_source_image(self):
        resp = self.client.post(
            f"/api/library/{self.pub.pk}/recrop",
            data=json.dumps(
                {"action": "replace_source_image", "regions": [{"page_idx": 0, "bbox": [40, 40, 950, 420]}]}
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(resp.status_code, 200, resp.content.decode())
        body = resp.json()
        new_pub = PublishedQuestion.objects.get(pk=body["publication"]["id"])
        self.assertEqual(new_pub.content["body_mode"], "source_image")
        self.assertEqual(len(new_pub.content["question_images"]), 1)
        self.assertEqual(new_pub.content["question_images"][0]["bbox"], [40.0, 40.0, 950.0, 420.0])

    @mock.patch("core.library_recrop.readers.assistant_mode", return_value=False)
    @mock.patch("core.library_recrop.readers.primary_engine", return_value=mock.Mock())
    @mock.patch("core.library_recrop.readers.chat", return_value="仅这一行：$x=2$")
    def test_ocr_fragment_returns_draft_text_without_changing_question(self, mock_chat, _engine, _assistant):
        before = self.pub.content
        self.question.refresh_from_db()
        revision = self.question.content_revision
        url = f"/api/library/{self.pub.pk}/recrop"
        region = {"page_idx": 0, "bbox": [40, 40, 950, 420]}

        def post(regions, **extra):
            return self.client.post(
                url,
                data=json.dumps({"action": "ocr_fragment", "regions": regions, **extra}),
                content_type="application/json",
                **HEADERS,
            )

        self.assertEqual(post([region, region]).status_code, 400)
        self.assertEqual(post([region], target="answer").status_code, 400)
        mock_chat.assert_not_called()
        result = post([region])
        self.assertEqual(result.status_code, 200, result.content.decode())
        self.assertEqual(result.json()["text"], "仅这一行：$x=2$")
        self.assertTrue(result.json()["image_data_url"].startswith("data:image/jpeg;base64,"))
        _, prompt, images = mock_chat.call_args.args
        self.assertIn("题干的一部分", prompt)
        self.assertEqual(len(images), 1)
        mock_chat.return_value = "B. $2$"
        self.assertEqual(post([region], target="B").json()["text"], "$2$")
        self.assertIn("选项 B", mock_chat.call_args.args[1])
        mock_chat.return_value = "无"
        self.assertEqual(post([region]).status_code, 409)
        self.pub.refresh_from_db()
        self.question.refresh_from_db()
        self.assertEqual(self.pub.status, PublishedQuestion.Status.PUBLISHED)
        self.assertEqual(self.pub.content, before)
        self.assertEqual(self.question.content_revision, revision)
        self.assertEqual(self.question.publications.count(), 1)

    @mock.patch("core.library_recrop.readers.assistant_mode", return_value=False)
    @mock.patch("core.library_recrop.readers.primary_engine")
    @mock.patch("core.library_recrop.readers.read_question")
    def test_ocr_preview_and_apply_ocr_flow(self, mock_read, mock_engine, _mock_assist):
        mock_engine.return_value = mock.MagicMock(label="TestVision")
        mock_read.return_value = {
            "stem": "补全之后的新题干：已知 $\\triangle ABC$，求角度。",
            "options": {"A": "30°", "B": "45°", "C": "60°", "D": "90°"},
            "question_type": "single_choice",
            "engine": "TestVision",
            "unreadable": False,
        }

        preview_resp = self.client.post(
            f"/api/library/{self.pub.pk}/recrop",
            data=json.dumps({"action": "ocr_preview", "regions": [{"page_idx": 0, "bbox": [40, 40, 950, 420]}]}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(preview_resp.status_code, 200, preview_resp.content.decode())
        preview_data = preview_resp.json()["preview"]
        self.assertIn("补全之后的新题干", preview_data["stem"])
        self.assertTrue(preview_data["image_data_url"].startswith("data:image/jpeg;base64,"))
        # 预览阶段绝不提前覆盖正式题库版本
        self.pub.refresh_from_db()
        self.assertEqual(self.pub.status, PublishedQuestion.Status.PUBLISHED)
        self.assertIn("少裁了一角", self.pub.content["stem"])

        apply_resp = self.client.post(
            f"/api/library/{self.pub.pk}/recrop",
            data=json.dumps(
                {
                    "action": "apply_ocr",
                    "regions": preview_data["regions"],
                    "stem": preview_data["stem"],
                    "options": preview_data["options"],
                    "question_type": preview_data["question_type"],
                }
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(apply_resp.status_code, 200, apply_resp.content.decode())
        applied = apply_resp.json()["publication"]
        self.assertEqual(applied["version"], 2)
        self.assertIn("补全之后的新题干", applied["content"]["stem"])
        self.pub.refresh_from_db()
        self.assertEqual(self.pub.status, PublishedQuestion.Status.SUPERSEDED)

    @mock.patch.dict(os.environ, {"QB_CREDENTIAL_HOT_RELOAD": "1"}, clear=False)
    @mock.patch("core.library_recrop.readers.assistant_mode", return_value=False)
    @mock.patch("core.library_recrop.readers.primary_engine")
    @mock.patch("core.library_recrop.readers.read_question")
    def test_desktop_web_queues_ocr_for_worker_and_returns_preview(self, mock_read, mock_engine, _assist):
        """桌面网页进程没有密钥：提交任务后由 worker 执行并取回预览（不再误报未配置账号）。"""
        mock_engine.return_value = mock.MagicMock(label="MiniMax-M3")
        mock_read.return_value = {
            "stem": "按新框重识后的完整题干。",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "question_type": "single_choice",
            "engine": "MiniMax-M3",
            "unreadable": False,
        }
        region = {"page_idx": 0, "bbox": [40, 40, 950, 420]}
        sleeps = []

        def run_worker_once(_seconds):
            sleeps.append(_seconds)
            self.assertEqual(recrop_jobs.process_pending(), 1)

        with mock.patch("core.library_recrop.time.sleep", side_effect=run_worker_once):
            resp = self.client.post(
                f"/api/library/{self.pub.pk}/recrop",
                data=json.dumps({"action": "ocr_preview", "regions": [region]}),
                content_type="application/json",
                **HEADERS,
            )
        self.assertEqual(resp.status_code, 200, resp.content.decode())
        preview = resp.json()["preview"]
        self.assertEqual(preview["stem"], "按新框重识后的完整题干。")
        self.assertEqual(preview["engine"], "MiniMax-M3")
        self.assertEqual(preview["regions"], [region])
        self.assertEqual(len(sleeps), 1)
        self.assertEqual(mock_read.call_count, 1)
        job = RecropOcrJob.objects.get(publication=self.pub)
        self.assertEqual(job.status, RecropOcrJob.Status.DONE)
        self.assertFalse(job.payload["fragment"])
        self.assertEqual(job.payload["regions"], [region])

    @mock.patch.dict(os.environ, {"QB_CREDENTIAL_HOT_RELOAD": "1"}, clear=False)
    @mock.patch("core.library_recrop.readers.assistant_mode", return_value=False)
    @mock.patch("core.library_recrop.readers.primary_engine")
    @mock.patch("core.library_recrop.readers.read_question")
    def test_desktop_web_timeout_does_not_call_ai_without_worker(self, mock_read, mock_engine, _assist):
        mock_engine.return_value = mock.MagicMock(label="MiniMax-M3")
        region = {"page_idx": 0, "bbox": [40, 40, 950, 420]}
        with (
            mock.patch("core.library_recrop._OCR_QUEUE_WAIT_SECONDS", 0.0),
            mock.patch("core.library_recrop._OCR_QUEUE_POLL_SECONDS", 0.0),
        ):
            resp = self.client.post(
                f"/api/library/{self.pub.pk}/recrop",
                data=json.dumps({"action": "ocr_preview", "regions": [region]}),
                content_type="application/json",
                **HEADERS,
            )
        self.assertEqual(resp.status_code, 504)
        self.assertIn("后台识读服务未响应", resp.json()["error"])
        mock_read.assert_not_called()
        job = RecropOcrJob.objects.get(publication=self.pub)
        self.assertEqual(job.status, RecropOcrJob.Status.FAILED)
        self.assertIn("后台识读服务未响应", job.error)

    @mock.patch("core.library_recrop.readers.assistant_mode", return_value=False)
    @mock.patch("core.library_recrop.readers.primary_engine")
    @mock.patch("core.library_recrop.readers.chat", return_value="B. $2$")
    def test_worker_processes_recrop_fragment_job(self, mock_chat, mock_engine, _assist):
        mock_engine.return_value = mock.MagicMock(label="MiniMax-M3")
        region = {"page_idx": 0, "bbox": [40, 40, 950, 420]}
        job = RecropOcrJob.objects.create(
            publication=self.pub, payload={"regions": [region], "fragment": True, "target": "B"}
        )
        self.assertEqual(recrop_jobs.process_pending(), 1)
        job.refresh_from_db()
        self.assertEqual(job.status, RecropOcrJob.Status.DONE)
        self.assertEqual(job.result["text"], "$2$")
        self.assertTrue(job.result["image_data_url"].startswith("data:image/jpeg;base64,"))
        self.assertIn("选项 B", mock_chat.call_args.args[1])

    @mock.patch("core.library_recrop.readers.assistant_mode", return_value=False)
    @mock.patch("core.library_recrop.readers.primary_engine")
    @mock.patch(
        "core.library_recrop.readers.read_question", side_effect=readers.ReaderUnavailable("未配置 minimax 账号")
    )
    def test_worker_records_reader_failure_without_crashing_lane(self, _read, mock_engine, _assist):
        mock_engine.return_value = mock.MagicMock(label="MiniMax-M3")
        job = RecropOcrJob.objects.create(
            publication=self.pub, payload={"regions": [{"page_idx": 0, "bbox": [40, 40, 950, 420]}], "fragment": False}
        )
        self.assertEqual(recrop_jobs.process_pending(), 1)
        job.refresh_from_db()
        self.assertEqual(job.status, RecropOcrJob.Status.FAILED)
        self.assertEqual(job.error, "未配置 minimax 账号")
