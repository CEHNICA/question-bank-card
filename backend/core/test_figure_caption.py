"""Phase 3: optional per-figure caption (`figure.caption`) tests."""

from __future__ import annotations

import hashlib
import io
import json
import tempfile
from pathlib import Path
from unittest import mock

from django.test import Client, TestCase, override_settings
from django.utils import timezone
from PIL import Image, ImageDraw

from . import library, library_clipboard, library_export, library_pdf, library_question_editor, library_recrop
from .models import Paper, PublishedQuestion, Question

HEADERS = {"HTTP_X_QB_REQUEST": "1"}


def _png_bytes(width=180, height=110) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buf, format="PNG")
    return buf.getvalue()


def _fake_page(path: Path) -> None:
    img = Image.new("RGB", (600, 800), "white")
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 560, 320), outline="black", width=3)
    draw.rectangle((60, 120, 300, 280), fill="navy")
    img.save(path, format="PNG")


class FigureCaptionValidationAndHashTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        override = override_settings(DATA_ROOT=self.root)
        override.enable()
        self.addCleanup(override.disable)

        page_path = self.root / "page_0.png"
        _fake_page(page_path)
        self.paper = Paper.objects.create(
            filename="2026图注测试卷.pdf",
            kind="pdf",
            source_path=str(page_path),
            render_path=str(page_path),
            pages=[{"page_idx": 0, "width": 600, "height": 800, "path": str(page_path)}],
            status=Paper.Status.READY,
        )

    def test_clean_figure_caption_normalization_and_limits(self):
        self.assertEqual(library.clean_figure_caption("  甲图\r\n\t示意图  "), "甲图 示意图")
        self.assertEqual(library.clean_figure_caption("   \n\t "), "")
        max_ok = "a" * library.MAX_FIGURE_CAPTION_LENGTH
        self.assertEqual(library.clean_figure_caption(max_ok), max_ok)
        for bad in (
            "a" * (library.MAX_FIGURE_CAPTION_LENGTH + 1),
            123,
            "abc\x00def",
            "\ud800",
            "😀" * 41,  # 82 UTF-16 code units
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    library.clean_figure_caption(bad)

    def test_content_hash_invariance_history_and_identity(self):
        base_fig = {"slot": "stem", "page_idx": 0, "bbox": [100, 120, 400, 300], "source": "manual"}
        content_none = {
            "number": 1,
            "section": "",
            "question_type": "free_response",
            "stem": "如图所示。",
            "options": {},
            "answer": "",
            "analysis": "",
            "origin": "",
            "figures": [base_fig],
            "sources": [{"page_idx": 0, "bbox": [50, 50, 900, 380], "type": "text", "source": "manual"}],
            "document_id": str(self.paper.id),
            "source_filename": self.paper.filename,
        }
        content_blank = {**content_none, "figures": [{**base_fig, "caption": "   "}]}
        content_with_caption = {**content_none, "figures": [{**base_fig, "caption": "甲图"}]}
        self.assertEqual(library.content_hash(content_none), library.content_hash(content_blank))
        self.assertNotEqual(library.content_hash(content_none), library.content_hash(content_with_caption))
        self.assertEqual(library.figure_identity(base_fig), library.figure_identity({**base_fig, "caption": "甲图"}))

        item = library._content_figure({**base_fig, "caption": "  "})
        self.assertNotIn("caption", item)
        item_set = library._content_figure({**base_fig, "caption": "乙图"})
        self.assertEqual(item_set["caption"], "乙图")

        hist_old = library._history_value(content_none, "figures")
        hist_new = library._history_value(content_with_caption, "figures")
        self.assertNotEqual(hist_old, hist_new)
        self.assertEqual(hist_new[0]["caption"], "甲图")

    def test_views_figures_caption_save_inherit_clear_and_reset(self):
        cand_a = "0:100,120,300,260"
        cand_b = "0:320,120,520,260"
        q = Question.objects.create(
            paper=self.paper,
            number=1,
            question_type="free_response",
            stem="看图解题。",
            regions=[{"page_idx": 0, "bbox": [50, 50, 900, 380]}],
            figure_candidates=[
                {"page_idx": 0, "bbox": [100, 120, 300, 260]},
                {"page_idx": 0, "bbox": [320, 120, 520, 260]},
            ],
            figures=[],
            state=Question.State.GREEN,
            approved=True,
            approved_content_hash="x" * 64,
        )
        client = Client()
        # 1. Set caption
        res = client.post(
            f"/api/questions/{q.pk}/figures",
            data=json.dumps(
                {
                    "figures": [
                        {
                            "slot": "stem",
                            "page_idx": 0,
                            "bbox": [100, 120, 300, 260],
                            "candidate_key": cand_a,
                            "caption": "  甲图\n装置 ",
                        }
                    ],
                    "ignored_candidates": [cand_b],
                }
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 200)
        q.refresh_from_db()
        self.assertFalse(q.approved)
        self.assertEqual(q.figures[0]["caption"], "甲图 装置")

        # 2. Omitting caption preserves by candidate_key; another box on same slot does NOT inherit!
        res = client.post(
            f"/api/questions/{q.pk}/figures",
            data=json.dumps(
                {
                    "figures": [
                        {"slot": "stem", "page_idx": 0, "bbox": [100, 120, 300, 260], "candidate_key": cand_a},
                        {"slot": "stem", "page_idx": 0, "bbox": [320, 120, 520, 260], "candidate_key": cand_b},
                    ],
                    "ignored_candidates": [],
                }
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 200)
        q.refresh_from_db()
        self.assertEqual(q.figures[0].get("caption"), "甲图 装置")
        self.assertNotIn("caption", q.figures[1])

        # 3. confirm_no_figure + reset preserves caption
        res = client.post(
            f"/api/questions/{q.pk}/figure-review",
            data=json.dumps({"decision": "confirm_no_figure"}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 200)
        res = client.post(
            f"/api/questions/{q.pk}/figure-review",
            data=json.dumps({"decision": "reset"}),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 200)
        q.refresh_from_db()
        self.assertEqual(q.figures[0].get("caption"), "甲图 装置")

        # 4. Explicit empty caption clears it (key omitted)
        res = client.post(
            f"/api/questions/{q.pk}/figures",
            data=json.dumps(
                {
                    "figures": [
                        {
                            "slot": "stem",
                            "page_idx": 0,
                            "bbox": [100, 120, 300, 260],
                            "candidate_key": cand_a,
                            "caption": "",
                        }
                    ],
                    "ignored_candidates": [cand_b],
                }
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 200)
        q.refresh_from_db()
        self.assertNotIn("caption", q.figures[0])

        # 5. Over-length caption returns 400
        res = client.post(
            f"/api/questions/{q.pk}/figures",
            data=json.dumps(
                {
                    "figures": [
                        {
                            "slot": "stem",
                            "page_idx": 0,
                            "bbox": [100, 120, 300, 260],
                            "candidate_key": cand_a,
                            "caption": "字" * 81,
                        }
                    ],
                    "ignored_candidates": [cand_b],
                }
            ),
            content_type="application/json",
            **HEADERS,
        )
        self.assertEqual(res.status_code, 400)


class FigureCaptionEditorRecropExportTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        override = override_settings(DATA_ROOT=self.root)
        override.enable()
        self.addCleanup(override.disable)

        page_path = self.root / "page_0.png"
        _fake_page(page_path)
        self.paper = Paper.objects.create(
            filename="2026图注编辑卷.pdf",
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
            stem="已知图示规律，求结论。",
            options={"A": "1", "B": "2", "C": "3", "D": "4"},
            regions=[{"page_idx": 0, "bbox": [50, 50, 900, 380]}],
            figures=[
                {"page_idx": 0, "bbox": [100, 120, 300, 260], "source": "manual", "slot": "stem", "caption": "原图注"}
            ],
            state=Question.State.GREEN,
        )
        library.approve(self.question, now=timezone.now(), source="human")
        self.question.save()
        self.pub, _ = library.publish(self.question)

    def test_library_question_editor_updates_preserves_and_clears_caption(self):
        fig_file = self.pub.content["figures"][0]["file"]
        # Update caption
        pub2, created2, _ = library_question_editor.save(
            self.pub,
            {
                "revision": self.question.content_revision,
                "content_hash": self.pub.content_hash,
                "body_mode": "text",
                "stem": self.question.stem,
                "options": self.question.options,
                "question_type": "single_choice",
                "figures": [{"file": fig_file, "slot": "stem", "layout": "block", "caption": "图①"}],
            },
        )
        self.assertTrue(created2)
        self.assertEqual(pub2.content["figures"][0]["caption"], "图①")

        # Omit caption -> preserve 图①
        self.question.refresh_from_db()
        pub3, _, _ = library_question_editor.save(
            pub2,
            {
                "revision": self.question.content_revision,
                "content_hash": pub2.content_hash,
                "body_mode": "text",
                "stem": self.question.stem,
                "options": self.question.options,
                "question_type": "single_choice",
                "figures": [{"file": pub2.content["figures"][0]["file"], "slot": "A"}],
            },
        )
        self.assertEqual(pub3.content["figures"][0]["slot"], "A")
        self.assertEqual(pub3.content["figures"][0]["caption"], "图①")

        # Empty caption -> cleared
        self.question.refresh_from_db()
        pub4, _, _ = library_question_editor.save(
            pub3,
            {
                "revision": self.question.content_revision,
                "content_hash": pub3.content_hash,
                "body_mode": "text",
                "stem": self.question.stem,
                "options": self.question.options,
                "question_type": "single_choice",
                "figures": [{"file": pub3.content["figures"][0]["file"], "slot": "A", "caption": "  "}],
            },
        )
        self.assertNotIn("caption", pub4.content["figures"][0])

    def test_library_recrop_preserves_and_overrides_caption(self):
        res1 = library_recrop.replace_or_add_figure(
            self.pub.pk, {"action": "replace_figure", "figure_index": 0, "page_idx": 0, "bbox": [110, 130, 310, 270]}
        )
        pub2 = PublishedQuestion.objects.get(pk=res1["publication"]["id"])
        self.assertEqual(pub2.content["figures"][0]["caption"], "原图注")

        res2 = library_recrop.replace_or_add_figure(
            pub2.pk,
            {
                "action": "add_figure",
                "page_idx": 0,
                "bbox": [340, 130, 500, 270],
                "slot": "stem",
                "caption": "追加图注",
            },
        )
        pub3 = PublishedQuestion.objects.get(pk=res2["publication"]["id"])
        self.assertEqual(pub3.content["figures"][1]["caption"], "追加图注")

        res3 = library_recrop.replace_or_add_figure(
            pub3.pk,
            {"action": "replace_figure", "figure_index": 0, "page_idx": 0, "bbox": [115, 135, 315, 275], "caption": ""},
        )
        pub4 = PublishedQuestion.objects.get(pk=res3["publication"]["id"])
        self.assertNotIn("caption", pub4.content["figures"][0])

    def test_word_export_zero_footprint_when_empty_and_writes_caption_when_present(self):
        from docx import Document

        raw_png = _png_bytes(180, 110)

        # 1. Lone stem figure: empty vs non-empty
        doc_empty = Document()
        library_export._write_images(
            doc_empty, {"id": "q1", "images": [{"slot": "stem", "bytes": raw_png, "size": (180, 110)}]}, "stem"
        )
        doc_cap = Document()
        library_export._write_images(
            doc_cap,
            {"id": "q1", "images": [{"slot": "stem", "bytes": raw_png, "size": (180, 110), "caption": "甲图"}]},
            "stem",
        )
        self.assertEqual(len(doc_empty.paragraphs), 1)
        self.assertEqual(len(doc_cap.paragraphs), 2)
        self.assertEqual(doc_cap.paragraphs[1].text, "甲图")
        self.assertTrue(doc_cap.paragraphs[0].paragraph_format.keep_with_next)

        # Verify _pagination preserves keepNext between drawing paragraph and caption in compact mode
        library_export._pagination(doc_cap, 0, "compact", 11)
        from docx.oxml.ns import qn

        keep_next = doc_cap.paragraphs[0]._p.get_or_add_pPr().find(qn("w:keepNext"))
        self.assertIsNotNone(keep_next)
        self.assertEqual(keep_next.get(qn("w:val")), "1")

        # 2. Multi-figure row table: caption lives inside same cantSplit cell
        doc_row = Document()
        library_export._write_images(
            doc_row,
            {
                "id": "q2",
                "images": [
                    {"slot": "stem", "bytes": raw_png, "size": (180, 110), "caption": "左图"},
                    {"slot": "stem", "bytes": raw_png, "size": (180, 110)},
                ],
            },
            "stem",
            lines=[2],
        )
        self.assertEqual(len(doc_row.tables), 1)
        row_tbl = doc_row.tables[0]
        self.assertEqual(len(row_tbl.cell(0, 0).paragraphs), 2)
        self.assertEqual(row_tbl.cell(0, 0).paragraphs[1].text, "左图")
        self.assertEqual(len(row_tbl.cell(0, 1).paragraphs), 1)

        # 3. Option figure in compact option table renders caption inside option cell
        doc_opt = Document()
        library_export._write_compact_options(
            doc_opt,
            {
                "id": "q3",
                "images": [{"slot": "B", "bytes": raw_png, "size": (180, 110), "caption": "图B"}],
                "fields": {
                    "options.A": [{"type": "text", "raw": "A项", "segments": []}],
                    "options.B": [{"type": "text", "raw": "如图", "segments": []}],
                },
            },
            10.5,
            2,
        )
        texts = [p.text for tbl in doc_opt.tables for row in tbl.rows for cell in row.cells for p in cell.paragraphs]
        self.assertIn("图B", texts)

    def test_pdf_and_clipboard_forward_caption_and_cache_key_changes(self):
        captured = [
            {
                "id": str(self.pub.pk),
                "type": "single_choice",
                "content": self.pub.content,
                "images": [
                    {"slot": "stem", "bytes": _png_bytes(), "size": (180, 110), "caption": "原图注"},
                    {"slot": "B", "bytes": _png_bytes(), "size": (180, 110)},
                ],
                "selected": {},
                "solution_images": [],
                "ai": False,
            }
        ]
        html = library_pdf._html_document(
            captured,
            "测试卷",
            {
                "document": "questions",
                "paper_size": "A4",
                "margins": "normal",
                "font_size": "medium",
                "question_gap": "normal",
                "answer_space": "medium",
                "pagination": "compact",
                "answers": False,
                "figure_align": "right",
                "group_mode": "by_type",
            },
        )
        self.assertIn('"caption": "原图注"', html)
        # Empty/missing caption is not emitted as empty caption key
        self.assertNotIn('"caption": ""', html)

        with mock.patch.object(library_clipboard.word, "_images", return_value=captured[0]["images"]):
            payload, imgs = library_clipboard._collect(self.pub, mode="combined")
            self.assertEqual(imgs, [])
            self.assertEqual(payload["figures"][0]["caption"], "原图注")
            self.assertNotIn("caption", payload["figures"][1])

        cache_before = library_clipboard._cache_path(self.pub, mode="combined")
        pub2 = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.question,
            source_filename=self.paper.filename,
            number=2,
            question_type="single_choice",
            content=self.pub.content,
            content_hash=hashlib.sha256(b"changed-caption").hexdigest(),
            version=2,
            status=PublishedQuestion.Status.PUBLISHED,
        )
        cache_after = library_clipboard._cache_path(pub2, mode="combined")
        self.assertNotEqual(cache_before, cache_after)


class FigureCaptionCliAndMcpTests(TestCase):
    def test_cli_figures_caption_and_mcp_mapping(self):
        import sys
        from types import SimpleNamespace

        root = str(Path(__file__).resolve().parents[2])
        if root not in sys.path:
            sys.path.insert(0, root)
        from tiyouju import commands, ingest, mcp

        parser = commands.build_parser()
        parsed = parser.parse_args(["figures", "paper-1", "1", "--use", "1:stem", "--caption", "1=甲图"])
        self.assertEqual(parsed.caption, ["1=甲图"])

        fake_q = {
            "id": 99,
            "number": 1,
            "approved": False,
            "approved_by": "",
            "figure_candidates": [
                {"page_idx": 0, "bbox": [100, 100, 300, 260]},
                {"page_idx": 0, "bbox": [320, 100, 500, 260]},
            ],
            "figures": [{"slot": "stem", "page_idx": 0, "bbox": [100, 100, 300, 260], "caption": "旧注"}],
        }
        posts = []

        class FakeClient:
            agent = "test-agent"

            def get(self, path):
                return {
                    "papers": [{"id": "p1", "filename": "测试卷.pdf"}],
                    "paper": {"id": "p1"},
                    "questions": [fake_q],
                }

            def post(self, path, body):
                posts.append((path, body))
                return {"question": {**fake_q, "figures": body.get("figures", []), "figure_review": {"reason": "ok"}}}

        # 1. --use with --caption
        client = FakeClient()
        ingest.cmd_figures(
            client,
            SimpleNamespace(
                paper="测试卷.pdf", card="1", use=["1:stem"], keep=False, none=False, force=False, caption=["1=甲图"]
            ),
        )
        self.assertEqual(posts[-1][1]["figures"][0]["caption"], "甲图")

        # 2. --keep without --caption preserves existing caption; --caption 1= clears it
        ingest.cmd_figures(
            client,
            SimpleNamespace(paper="测试卷.pdf", card="1", use=[], keep=True, none=False, force=False, caption=[]),
        )
        self.assertEqual(posts[-1][1]["figures"][0]["caption"], "旧注")

        ingest.cmd_figures(
            client,
            SimpleNamespace(paper="测试卷.pdf", card="1", use=[], keep=True, none=False, force=False, caption=["1="]),
        )
        self.assertEqual(posts[-1][1]["figures"][0]["caption"], "")

        # 3. --none + --caption rejects cleanly
        with self.assertRaises(ingest.CliError):
            ingest.cmd_figures(
                client,
                SimpleNamespace(
                    paper="测试卷.pdf", card="1", use=[], keep=False, none=True, force=False, caption=["1=错"]
                ),
            )

        # 4. MCP set_figures forwards captions dict
        mcp.mcp_call(
            client, "set_figures", {"paper": "测试卷.pdf", "card": "1", "use": ["2:A"], "captions": {"2": "乙图"}}
        )
        self.assertEqual(posts[-1][1]["figures"][0]["slot"], "A")
        self.assertEqual(posts[-1][1]["figures"][0]["caption"], "乙图")
