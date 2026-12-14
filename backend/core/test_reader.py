"""Tests for the Document Reader plugin (资料阅读器 / tiyouju-reader)."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import tempfile
from pathlib import Path

from django.test import TestCase, override_settings
from PIL import Image

from . import library_solutions, library_transfer, plugins, reader
from .models import (
    LibraryTag,
    LibraryTagAssignment,
    Paper,
    PublishedQuestion,
    Question,
    QuestionGroup,
    QuestionLayoutOperation,
)


def _make_tiny_png_data_url() -> str:
    img = Image.new("RGB", (64, 48), color=(250, 250, 248))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


class DocumentReaderPluginTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp_root = Path(self._tmp.name)
        self.data_root = self.tmp_root / "data"
        self.plugins_root = self.tmp_root / "plugins"
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.plugins_root.mkdir(parents=True, exist_ok=True)

        # Isolated dummy source file (never mutated by reader)
        self.source_bytes = b"%PDF-1.4\n% synthetic isolated fixture\n"
        self.source_file = self.data_root / "fixture_book.pdf"
        self.source_file.write_bytes(self.source_bytes)
        self.source_sha = hashlib.sha256(self.source_bytes).hexdigest()

        self.paper = Paper.objects.create(
            filename="高中数学选修教辅.pdf",
            task_name="选修二导数精讲",
            kind="pdf",
            material_type=Paper.MaterialType.BOOK,
            sha256=self.source_sha,
            source_path=str(self.source_file),
            pages=[
                {"page_idx": 0, "width": 595, "height": 842},
                {"page_idx": 1, "width": 595, "height": 842},
                {"page_idx": 2, "width": 595, "height": 842},
            ],
            status=Paper.Status.READY,
        )
        self.group = QuestionGroup.objects.create(
            paper=self.paper,
            title="第一章 · 导数的概念与运算",
            kind=QuestionGroup.Kind.CHAPTER,
            sequence=0,
            page_start=1,
            page_end=2,
        )
        self.question = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=1,
            section="一、选择题",
            question_type="single_choice",
            regions=[{"page_idx": 1, "bbox": [80, 120, 920, 340]}],
            stem=r"已知 $f(x)=x^2$，则 $f'(1)=$",
            options={"A": "1", "B": "2", "C": "3", "D": "4"},
            answer="B",
            analysis=r"$f'(x)=2x$，代入 $x=1$ 得 $2$。",
            approved=True,
            state=Question.State.GREEN,
        )
        self.pub_hash = "c" * 64
        self.pub = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.question,
            source_filename=self.paper.filename,
            number=1,
            question_type="single_choice",
            version=1,
            status=PublishedQuestion.Status.PUBLISHED,
            content={
                "stem": self.question.stem,
                "options": self.question.options,
                "answer": self.question.answer,
                "analysis": self.question.analysis,
            },
            content_hash=self.pub_hash,
        )
        self.tag = LibraryTag.objects.create(name="导数的几何意义", kind=LibraryTag.Kind.KNOWLEDGE)
        LibraryTagAssignment.objects.create(publication=self.pub, tag=self.tag)

    def _headers(self) -> dict[str, str]:
        return {"HTTP_X_QB_REQUEST": "1"}

    def _enable_reader(self) -> None:
        resp = self.client.post(
            f"/api/plugins/{plugins.PLUGIN_READER}/toggle",
            data=json.dumps({"enabled": True}),
            content_type="application/json",
            **self._headers(),
        )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()["plugin"]["enabled"])

    def test_zero_ghost_ui_disabled_by_default_and_gated(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self.assertFalse(plugins.is_plugin_enabled(plugins.PLUGIN_READER))
            api_resp = self.client.get("/api/reader/documents")
            self.assertEqual(api_resp.status_code, 403)
            self.assertTrue(api_resp.json()["plugin_disabled"])

            page_resp = self.client.get("/reader")
            self.assertEqual(page_resp.status_code, 200)
            self.assertIn("rdDisabledGate", page_resp.content.decode("utf-8"))

    def test_full_non_destructive_layered_workflow_and_question_linkage(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self._enable_reader()

            # 1) List shelf documents
            list_resp = self.client.get("/api/reader/documents")
            self.assertEqual(list_resp.status_code, 200)
            docs = list_resp.json()["documents"]
            self.assertEqual(len(docs), 1)
            self.assertEqual(docs[0]["paper_id"], str(self.paper.id))
            self.assertEqual(docs[0]["page_count"], 3)
            self.assertEqual(docs[0]["published_count"], 1)

            # 2) Fetch document manifest (pages, TOC chapters, default layers, normalized question anchors)
            detail_resp = self.client.get(f"/api/reader/documents/{self.paper.id}")
            self.assertEqual(detail_resp.status_code, 200)
            detail = detail_resp.json()
            self.assertEqual(len(detail["pages"]), 3)
            self.assertEqual(len(detail["meta"]["layers"]), 2)
            self.assertEqual(len(detail["anchors"]), 1)
            self.assertEqual(detail["anchors"][0]["question_id"], self.question.id)
            self.assertEqual(detail["anchors"][0]["regions"][0]["page_idx"], 1)
            self.assertTrue(any(item["source"] == "group" for item in detail["toc"]))

            # 3) Update document meta (add 3rd layer, bookmark, warm tint, zoom)
            layers = list(detail["meta"]["layers"])
            layers.append(
                {"id": "layer_class2", "name": "高三2班板书", "visible": True, "locked": False, "opacity": 0.9}
            )
            meta_resp = self.client.put(
                f"/api/reader/documents/{self.paper.id}/meta",
                data=json.dumps(
                    {
                        "layers": layers,
                        "active_layer_id": "layer_class2",
                        "bookmarks": [{"page_idx": 1, "label": "重点例题页"}],
                        "last_page_idx": 1,
                        "zoom": 1.25,
                        "paper_tint": "warm",
                    }
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(meta_resp.status_code, 200)
            saved_meta = meta_resp.json()["meta"]
            self.assertEqual(len(saved_meta["layers"]), 3)
            self.assertEqual(saved_meta["active_layer_id"], "layer_class2")
            self.assertEqual(saved_meta["paper_tint"], "warm")

            # 4) Save per-page independent layer annotations (ink strokes + KaTeX text + answer mask)
            page_payload = {
                "strokes": [
                    {
                        "id": "st_1",
                        "layer_id": "layer_class2",
                        "nib": "fountain",
                        "color": "#1c242b",
                        "width": 3.2,
                        "alpha": 1.0,
                        "points": [[120.5, 200.2, 3.2, 10], [180.0, 202.0, 3.0, 26], [160.0, 260.0, 2.4, 42]],
                    },
                    {
                        "id": "st_2",
                        "layer_id": "layer_notes",
                        "nib": "highlighter",
                        "color": "#eab308",
                        "width": 22.0,
                        "alpha": 0.36,
                        "points": [[100, 140, 22, 0], [420, 142, 22, 30]],
                    },
                ],
                "texts": [
                    {
                        "id": "tx_1",
                        "layer_id": "layer_notes",
                        "x": 540,
                        "y": 160,
                        "width": 260,
                        "font_size": 15,
                        "color": "#c93b2b",
                        "text": r"易错提醒：先求导 $f'(x)=2x$ 再代值",
                    }
                ],
                "masks": [
                    {
                        "id": "mk_1",
                        "layer_id": "layer_notes",
                        "x": 120,
                        "y": 350,
                        "w": 680,
                        "h": 95,
                        "style": "frost",
                        "label": "点击揭晓答案",
                    }
                ],
            }
            put_ann = self.client.put(
                f"/api/reader/documents/{self.paper.id}/pages/1/annotations",
                data=json.dumps(page_payload),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(put_ann.status_code, 200)
            self.assertEqual(put_ann.json()["count"], 4)

            get_ann = self.client.get(f"/api/reader/documents/{self.paper.id}/pages/1/annotations")
            self.assertEqual(get_ann.status_code, 200)
            loaded_ann = get_ann.json()["annotations"]
            self.assertEqual(len(loaded_ann["strokes"]), 2)
            self.assertEqual(len(loaded_ann["texts"]), 1)
            self.assertEqual(len(loaded_ann["masks"]), 1)

            # Verify ZERO mutation of original source PDF or formal question content hash
            self.assertEqual(self.source_file.read_bytes(), self.source_bytes)
            self.pub.refresh_from_db()
            self.assertEqual(self.pub.content_hash, self.pub_hash)

            # 5) Question linkage detail
            q_resp = self.client.get(f"/api/reader/questions/{self.question.id}")
            self.assertEqual(q_resp.status_code, 200)
            q_data = q_resp.json()["question"]
            self.assertTrue(q_data["published"])
            self.assertEqual(q_data["tags"][0]["name"], "导数的几何意义")
            self.assertEqual(q_data["solution"]["answer"], "B")
            self.assertEqual(q_data["whiteboard_url"], f"/whiteboard?qid={self.pub.id}")

            # 6) Append text annotation to question metadata note (never alters content_hash or version)
            note_resp = self.client.post(
                f"/api/reader/publications/{self.pub.id}/append-note",
                data=json.dumps({"text": "课堂重点讲解：导数定义与求导公式对比"}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(note_resp.status_code, 200)
            self.pub.refresh_from_db()
            self.assertIn("课堂重点讲解", self.pub.note)
            self.assertEqual(self.pub.content_hash, self.pub_hash)
            self.assertEqual(self.pub.version, 1)

            # 7) Save reader region snapshot as versioned solution figure
            fig_resp = self.client.post(
                f"/api/reader/publications/{self.pub.id}/save-solution-figure",
                data=json.dumps({"snapshot_data_url": _make_tiny_png_data_url()}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(fig_resp.status_code, 200)
            self.assertTrue(fig_resp.json()["ok"])
            self.pub.refresh_from_db()
            sol = library_solutions.selected(self.pub)
            self.assertIsNotNone(sol)
            self.assertEqual(len(sol.figures), 1)

            # 8) Full library backup automatically includes tiyouju-reader plugin data
            bundled = {p.relative_to(self.data_root).as_posix() for p in library_transfer._bundle_files(self.data_root)}
            self.assertIn(f"plugins/tiyouju-reader/data/docs/{self.paper.id}/meta.json", bundled)
            self.assertIn(f"plugins/tiyouju-reader/data/docs/{self.paper.id}/annotations/p_1.json", bundled)

    def test_photo_reorder_keeps_stable_page_key(self) -> None:
        photo_paper = Paper.objects.create(
            filename="数学作业照片",
            kind="image",
            material_type=Paper.MaterialType.EXAM,
            sha256="d" * 64,
            source_path=str(self.source_file),
            pages=[{"page_idx": 0, "width": 1000, "height": 1400}, {"page_idx": 1, "width": 1000, "height": 1400}],
            photos={
                "files": [{"file": "photo_a.jpg", "name": "a.jpg"}, {"file": "photo_b.jpg", "name": "b.jpg"}],
                "order": [0, 1],
            },
            status=Paper.Status.READY,
        )
        key_a_before = reader.page_key_for(photo_paper, 0)
        key_b_before = reader.page_key_for(photo_paper, 1)
        self.assertNotEqual(key_a_before, key_b_before)

        # Swap photo order -> photo_b moves to index 0 and retains its exact key!
        photo_paper.photos["order"] = [1, 0]
        self.assertEqual(reader.page_key_for(photo_paper, 0), key_b_before)
        self.assertEqual(reader.page_key_for(photo_paper, 1), key_a_before)

    def test_snip_question_adds_unapproved_manual_card_without_ocr_or_publish(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self._enable_reader()
            pub_count_before = PublishedQuestion.objects.filter(paper=self.paper).count()

            # Reject tiny accidental drag
            tiny_resp = self.client.post(
                f"/api/reader/documents/{self.paper.id}/snip-question",
                data=json.dumps({"page_idx": 2, "bbox": [100, 100, 105, 104]}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(tiny_resp.status_code, 400)

            # Snip a full question region on page 3 (page_idx=2)
            resp = self.client.post(
                f"/api/reader/documents/{self.paper.id}/snip-question",
                data=json.dumps(
                    {
                        "page_idx": 2,
                        "bbox": [90, 140, 880, 420],
                        "number": 2,
                        "question_type": "free_response",
                        "section": "二、解答题",
                    }
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(resp.status_code, 201)
            payload = resp.json()
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["anchor"]["number"], 2)
            self.assertEqual(payload["anchor"]["section"], "二、解答题")
            self.assertFalse(payload["anchor"]["approved"])
            self.assertFalse(payload["anchor"]["published"])

            created = Question.objects.get(pk=payload["question_id"])
            self.assertFalse(created.approved)
            self.assertFalse(created.ocr_pending)
            self.assertEqual(created.body_mode, "source_image")
            self.assertEqual(created.processing_mode, "manual")
            self.assertEqual(created.regions, [{"page_idx": 2, "bbox": [90.0, 140.0, 880.0, 420.0]}])
            self.assertEqual(PublishedQuestion.objects.filter(paper=self.paper).count(), pub_count_before)
            self.assertTrue(QuestionLayoutOperation.objects.filter(paper=self.paper, kind="add").exists())

    def test_export_annotated_pdf_scopes_layers_masks_and_keeps_source_readonly(self) -> None:
        import pymupdf as fitz

        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self._enable_reader()

            # Build a real isolated 3-page PDF fixture
            src_doc = fitz.open()
            for idx in range(3):
                p = src_doc.new_page(width=595, height=842)
                p.insert_text((72, 72), f"Synthetic Book Page {idx + 1}", fontsize=14)
            real_pdf_bytes = src_doc.tobytes()
            src_doc.close()

            real_pdf_path = self.data_root / "real_synthetic_book.pdf"
            real_pdf_path.write_bytes(real_pdf_bytes)
            real_sha = hashlib.sha256(real_pdf_bytes).hexdigest()
            self.paper.source_path = str(real_pdf_path)
            self.paper.sha256 = real_sha
            self.paper.save(update_fields=["source_path", "sha256"])

            # Add custom layer + save strokes/text/mask on page 1
            detail = self.client.get(f"/api/reader/documents/{self.paper.id}").json()
            layers = list(detail["meta"]["layers"])
            layers.append(
                {"id": "layer_class2", "name": "高三2班板书", "visible": True, "locked": False, "opacity": 0.9}
            )
            self.client.put(
                f"/api/reader/documents/{self.paper.id}/meta",
                data=json.dumps({"layers": layers, "active_layer_id": "layer_class2"}),
                content_type="application/json",
                **self._headers(),
            )

            ann_payload = {
                "strokes": [
                    {
                        "id": "st_v1",
                        "layer_id": "layer_class2",
                        "nib": "fountain",
                        "color": "#c93b2b",
                        "width": 3.4,
                        "alpha": 1.0,
                        "points": [[120, 200, 3.4, 0], [220, 205, 3.2, 16], [260, 260, 2.2, 32]],
                    },
                    {
                        "id": "st_hi",
                        "layer_id": "layer_notes",
                        "nib": "highlighter",
                        "color": "#eab308",
                        "width": 24.0,
                        "alpha": 0.36,
                        "points": [[100, 150, 24, 0], [420, 152, 24, 24]],
                    },
                ],
                "texts": [
                    {
                        "id": "tx_cn",
                        "layer_id": "layer_notes",
                        "x": 520,
                        "y": 180,
                        "width": 160,
                        "font_size": 15,
                        "color": "#1c242b",
                        "text": "先求导再代入数值\n注意隐含定义域限制，切线斜率即该点导数值，别漏检验端点！",
                    }
                ],
                "masks": [
                    {
                        "id": "mk_ans",
                        "layer_id": "layer_notes",
                        "x": 100,
                        "y": 400,
                        "w": 600,
                        "h": 80,
                        "style": "frost",
                        "label": "答案遮罩",
                    }
                ],
            }
            put_resp = self.client.put(
                f"/api/reader/documents/{self.paper.id}/pages/1/annotations",
                data=json.dumps(ann_payload),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(put_resp.status_code, 200)

            # 1) Export ALL pages with notes + class2 layers + masks
            all_resp = self.client.post(
                f"/api/reader/documents/{self.paper.id}/export-pdf",
                data=json.dumps(
                    {"layer_ids": ["layer_notes", "layer_class2"], "page_scope": "all", "include_masks": True}
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(all_resp.status_code, 200)
            self.assertEqual(all_resp["Content-Type"], "application/pdf")
            self.assertIn("attachment;", all_resp["Content-Disposition"])
            with fitz.open(stream=all_resp.content, filetype="pdf") as exported:
                self.assertEqual(len(exported), 3)
                self.assertGreater(len(exported[1].get_drawings()), 0)
                page_txt = "".join(exported[1].get_text().split())
                self.assertIn("先求导再代入数值", page_txt)
                self.assertIn("别漏检验端点", page_txt)

            # 2) Export ONLY annotated pages for layer_class2 -> exact 1 page
            ann_only = self.client.post(
                f"/api/reader/documents/{self.paper.id}/export-pdf",
                data=json.dumps({"layer_ids": ["layer_class2"], "page_scope": "annotated", "include_masks": False}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(ann_only.status_code, 200)
            with fitz.open(stream=ann_only.content, filetype="pdf") as exported:
                self.assertEqual(len(exported), 1)
                self.assertIn("Synthetic Book Page 2", exported[0].get_text())
                self.assertGreater(len(exported[0].get_drawings()), 0)

            # 3) Export ONLY annotated pages for empty layer_board -> 400
            empty_ann = self.client.post(
                f"/api/reader/documents/{self.paper.id}/export-pdf",
                data=json.dumps({"layer_ids": ["layer_board"], "page_scope": "annotated", "include_masks": True}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(empty_ann.status_code, 400)

            # 4) Export ONLY current page (page_idx=0)
            cur_resp = self.client.post(
                f"/api/reader/documents/{self.paper.id}/export-pdf",
                data=json.dumps(
                    {"layer_ids": ["layer_notes"], "page_scope": "current", "page_idx": 0, "include_masks": False}
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(cur_resp.status_code, 200)
            with fitz.open(stream=cur_resp.content, filetype="pdf") as exported:
                self.assertEqual(len(exported), 1)
                self.assertIn("Synthetic Book Page 1", exported[0].get_text())

            # Source PDF file remains 100% byte-identical and untouched
            self.assertEqual(real_pdf_path.read_bytes(), real_pdf_bytes)
            self.assertEqual(hashlib.sha256(real_pdf_path.read_bytes()).hexdigest(), real_sha)
