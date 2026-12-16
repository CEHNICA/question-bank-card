from __future__ import annotations

import io
import json
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.utils import timezone
from PIL import Image

from . import intake_agent, library, library_question_editor, readers
from .models import Paper, Question

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A_NS = "{http://schemas.openxmlformats.org/drawingml/2006/main}"


def _png_bytes(width: int = 120, height: int = 80, color: tuple[int, int, int] = (30, 120, 210)) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", (width, height), color)
    img.save(buf, format="PNG")
    return buf.getvalue()


class ChoiceOptionExtractionTests(TestCase):
    def test_split_inline_options_supports_three_option_and_various_delimiters(self):
        cases = [
            (
                "下面两个角相比，哪个角大？（ ）\nA. 第一个角\nB. 第二个角\nC. 一样大",
                "下面两个角相比，哪个角大？（ ）",
                {"A": "第一个角", "B": "第二个角", "C": "一样大"},
            ),
            (
                "估算 39×21 的结果最接近（ ） A. 600  B. 800  C. 1000",
                "估算 39×21 的结果最接近（ ）",
                {"A": "600", "B": "800", "C": "1000"},
            ),
            (
                "下列图形中是轴对称图形的是（ ）\n（A）长方形 （B）平行四边形 （C）直角梯形",
                "下列图形中是轴对称图形的是（ ）",
                {"A": "长方形", "B": "平行四边形", "C": "直角梯形"},
            ),
            (
                "计算 $1+2$ 等于（ ）\nA：2\nB：3\nC：4\nD：5",
                "计算 $1+2$ 等于（ ）",
                {"A": "2", "B": "3", "C": "4", "D": "5"},
            ),
            ("选出正确的数（ ）\nＡ．10\nＢ．20\nＣ．30", "选出正确的数（ ）", {"A": "10", "B": "20", "C": "30"}),
        ]
        for raw, expected_stem, expected_opts in cases:
            with self.subTest(raw=raw[:30]):
                stem, opts = readers.split_inline_options(raw)
                self.assertEqual(stem, expected_stem)
                self.assertEqual(opts, expected_opts)

    def test_split_inline_options_avoids_geometry_and_empty_false_positives(self):
        for text in [
            "点A. B两点间的距离为 5 cm。",
            "已知点 A、B、C 在同一直线上，求 AB 的长。",
            "A. B. C. D.",
            "判断下列说法是否正确",
        ]:
            with self.subTest(text=text):
                stem, opts = readers.split_inline_options(text)
                self.assertEqual(stem, text)
                self.assertEqual(opts, {})

    def test_parse_reading_infers_choice_and_extracts_three_options_when_unknown(self):
        raw = "【题型】题型未定\n【题干】下列各数中最大的是（ ）\nA. 3\nB. 5\nC. 4"
        parsed = readers.parse_reading(raw, 1)
        self.assertEqual(parsed["type"], "single_choice")
        self.assertEqual(parsed["stem"], "下列各数中最大的是（ ）")
        self.assertEqual(parsed["options"], {"A": "3", "B": "5", "C": "4"})

    def test_intake_agent_parse_page_extracts_options_from_stem_and_strips_duplicates(self):
        paper = Paper.objects.create(
            filename="mock-choice.pdf",
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "width": 1000, "height": 1400}],
        )
        payload = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "boxes": [[50, 50, 950, 260]],
                        "type": "single_choice",
                        "stem": "一个三角形最多有几个钝角？（ ）\nA. 1个  B. 2个  C. 3个",
                        "options": {},
                    },
                    {
                        "number": 2,
                        "boxes": [[50, 300, 950, 550]],
                        "type": "single_choice",
                        "stem": "1+1=（ ）\nA. 1\nB. 2\nC. 3\nD. 4",
                        "options": {"a": "A. 1", "B": "B. 2", "C": "3", "D": "4"},
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        cards, warnings = intake_agent.parse_page(payload, paper, 0, None)
        self.assertEqual(warnings, [])
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0]["stem"], "一个三角形最多有几个钝角？（ ）")
        self.assertEqual(cards[0]["options"], {"A": "1个", "B": "2个", "C": "3个"})
        self.assertEqual(cards[1]["stem"], "1+1=（ ）")
        self.assertEqual(cards[1]["options"], {"A": "1", "B": "2", "C": "3", "D": "4"})


class PasteAndAnswerImageBackendTests(TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        state = override_settings(DATA_ROOT=self.root)
        state.enable()
        self.addCleanup(state.disable)

        page_path = self.root / "source-page-0.png"
        page_path.write_bytes(_png_bytes(1000, 1400, (255, 255, 255)))
        self.paper = Paper.objects.create(
            filename="draw-and-paste.pdf",
            kind="image",
            source_path=str(page_path),
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "path": str(page_path), "width": 1000, "height": 1400}],
        )

        self.question = Question.objects.create(
            paper=self.paper,
            number=1,
            stem="1. 按要求画一画。",
            options={},
            question_type="free_response",
            state=Question.State.GREEN,
            approved=True,
            approved_at=timezone.now(),
            regions=[{"page_idx": 0, "bbox": [40, 40, 960, 400]}],
            figures=[],
        )
        self.question.approved_content_hash = library.approval_hash(self.question)
        self.question.save(update_fields=["approved_content_hash"])
        self.pub, _ = library.publish(self.question)

    def test_answer_position_image_saves_and_exports_under_answer_in_docx(self):
        ans_upload = SimpleUploadedFile("ans.png", _png_bytes(220, 140, (20, 160, 90)), content_type="image/png")
        ana_upload = SimpleUploadedFile("ana.png", _png_bytes(260, 160, (180, 70, 50)), content_type="image/png")

        res1 = self.client.post(
            f"/api/library/{self.pub.pk}/solution-images", {"image": ans_upload}, HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(res1.status_code, 201, res1.content)
        ans_fig_id = res1.json()["figure"]["id"]

        res2 = self.client.post(
            f"/api/library/{self.pub.pk}/solution-images", {"image": ana_upload}, HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(res2.status_code, 201, res2.content)
        ana_fig_id = res2.json()["figure"]["id"]

        bad = self.client.post(
            f"/api/library/{self.pub.pk}/solution",
            data=json.dumps(
                {
                    "answer": "",
                    "analysis": "",
                    "figures": [{"id": ans_fig_id, "display_width": 60, "position": "bogus", "paragraph": 0}],
                    "base_revision": None,
                    "sync_library": True,
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(bad.status_code, 400)

        saved_res = self.client.post(
            f"/api/library/{self.pub.pk}/solution",
            data=json.dumps(
                {
                    "answer": "",
                    "analysis": "画图步骤说明。",
                    "figures": [
                        {
                            "id": ans_fig_id,
                            "display_width": 60,
                            "layout": "block",
                            "position": "answer",
                            "paragraph": 0,
                        },
                        {"id": ana_fig_id, "display_width": 70, "layout": "block", "position": "after", "paragraph": 0},
                    ],
                    "base_revision": None,
                    "sync_library": True,
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(saved_res.status_code, 201, saved_res.content)
        saved_figs = saved_res.json()["solution"]["figures"]
        self.assertEqual(saved_figs[0]["position"], "answer")
        self.assertEqual(saved_figs[1]["position"], "after")

        def _field(value: str) -> dict:
            n = len(value.encode("utf-16-le")) // 2
            return {
                "source": value,
                "blocks": [{"type": "text", "start": 0, "end": n, "segments": [{"type": "text", "start": 0, "end": n}]}]
                if value
                else [],
            }

        export_res = self.client.post(
            "/api/library/export-docx",
            data=json.dumps(
                {
                    "ids": [str(self.pub.pk)],
                    "title": "画图题测试",
                    "print_options": {"document": "combined", "answer_space": "none"},
                    "rendered_fields": {
                        str(self.pub.pk): {
                            "stem": _field(self.pub.content["stem"]),
                            "origin": _field(""),
                            "answer": _field(""),
                            "analysis": _field("画图步骤说明。"),
                        }
                    },
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(export_res.status_code, 200, export_res.content[:300])
        self.assertEqual(export_res["X-Question-Count"], "1")
        with zipfile.ZipFile(io.BytesIO(export_res.content)) as zf:
            xml = ET.fromstring(zf.read("word/document.xml"))
            media = [n for n in zf.namelist() if n.startswith("word/media/")]
        self.assertEqual(len(media), 2)

        body = xml.find(f"{W_NS}body")
        assert body is not None
        tokens: list[str] = []
        for elem in body.iter():
            if elem.tag == f"{W_NS}t" and elem.text:
                tokens.append(elem.text)
            elif elem.tag == f"{A_NS}blip":
                tokens.append("<IMG>")
        joined = "".join(tokens)
        self.assertIn("答案：", joined)
        self.assertIn("解析：", joined)
        ans_idx = joined.index("答案：")
        ana_idx = joined.index("解析：")
        first_img = joined.index("<IMG>", ans_idx)
        second_img = joined.index("<IMG>", ana_idx)
        self.assertLess(ans_idx, first_img)
        self.assertLess(first_img, ana_idx)
        self.assertLess(ana_idx, second_img)

    def test_published_question_figure_upload_and_versioned_publish(self):
        stem_png = SimpleUploadedFile("stem.png", _png_bytes(160, 90, (40, 80, 200)), content_type="image/png")
        opt_png = SimpleUploadedFile("opt.png", _png_bytes(100, 100, (200, 80, 40)), content_type="image/png")

        r1 = self.client.post(
            f"/api/library/{self.pub.pk}/question-figures", {"image": stem_png, "slot": "stem"}, HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(r1.status_code, 201, r1.content)
        fig1 = r1.json()["figure"]
        self.assertTrue(fig1["uploaded_asset"].startswith("pasted-"))
        self.assertEqual(fig1["slot"], "stem")

        preview_res = self.client.get(fig1["url"])
        self.assertEqual(preview_res.status_code, 200)
        self.assertEqual(preview_res["Content-Type"], "image/png")
        self.assertTrue(preview_res.content.startswith(b"\x89PNG"))

        bad_preview = self.client.get(f"/api/library/{self.pub.pk}/staged-question-figures/../secret.png")
        self.assertEqual(bad_preview.status_code, 404)

        r2 = self.client.post(
            f"/api/library/{self.pub.pk}/question-figures", {"image": opt_png, "slot": "B"}, HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(r2.status_code, 201, r2.content)
        fig2 = r2.json()["figure"]
        self.assertEqual(fig2["slot"], "B")

        info = library_question_editor.editor_data(self.pub)
        save_res = self.client.post(
            f"/api/library/{self.pub.pk}/question",
            data=json.dumps(
                {
                    "revision": info["revision"],
                    "content_hash": info["content_hash"],
                    "body_mode": "text",
                    "question_type": "single_choice",
                    "stem": "1. 看图选择。",
                    "options": {"A": "甲", "B": "乙", "C": "丙"},
                    "figures": [
                        {"uploaded_asset": fig1["uploaded_asset"], "slot": "stem", "layout": "auto"},
                        {"uploaded_asset": fig2["uploaded_asset"], "slot": "B", "layout": "auto"},
                    ],
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(save_res.status_code, 201, save_res.content)
        new_pub_data = save_res.json()["publication"]
        self.assertNotEqual(new_pub_data["id"], str(self.pub.pk))
        pub_figs = new_pub_data["content"]["figures"]
        self.assertEqual(len(pub_figs), 2)
        self.assertEqual(pub_figs[0]["slot"], "stem")
        self.assertEqual(pub_figs[1]["slot"], "B")
        for f in pub_figs:
            frozen = self.root / "library" / new_pub_data["id"] / f["file"]
            self.assertTrue(frozen.is_file(), f"Missing frozen asset {frozen}")

        self.pub.refresh_from_db()
        self.assertEqual(self.pub.content["figures"], [], "Old published version remains immutable")

        # Round-trip: editing the newly published version again retains the pasted figures cleanly
        from .models import PublishedQuestion

        new_pub = PublishedQuestion.objects.get(pk=new_pub_data["id"])
        info2 = library_question_editor.editor_data(new_pub)
        res_v3 = self.client.post(
            f"/api/library/{new_pub.pk}/question",
            data=json.dumps(
                {
                    "revision": info2["revision"],
                    "content_hash": info2["content_hash"],
                    "body_mode": "text",
                    "question_type": "single_choice",
                    "stem": "1. 看图选择（修订）。",
                    "options": {"A": "甲", "B": "乙", "C": "丙"},
                    "figures": [
                        {"file": pub_figs[0]["file"], "slot": "stem", "layout": "auto"},
                        {"file": pub_figs[1]["file"], "slot": "B", "layout": "auto"},
                    ],
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res_v3.status_code, 201, res_v3.content)
        self.assertEqual(len(res_v3.json()["publication"]["content"]["figures"]), 2)

    def test_draft_question_figure_upload_appends_figure_and_updates_revision(self):
        before_rev = self.question.content_revision
        upload = SimpleUploadedFile("clip.png", _png_bytes(140, 100, (120, 40, 180)), content_type="image/png")
        res = self.client.post(
            f"/api/questions/{self.question.pk}/figures/upload", {"image": upload, "slot": "C"}, HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.question.refresh_from_db()
        self.assertEqual(self.question.content_revision, before_rev + 1)
        self.assertEqual(len(self.question.figures), 1)
        self.assertEqual(self.question.figures[0]["slot"], "C")
        self.assertTrue(self.question.figures[0]["word_asset"].startswith("pasted-"))
        self.assertTrue(library.figure_file(self.question, 0).is_file())

    def test_draft_question_figure_upload_can_replace_an_existing_figure_in_place(self):
        self.question.figures = [
            {
                "slot": "stem",
                "page_idx": 0,
                "bbox": [100, 100, 500, 300],
                "source": "manual",
                "candidate_key": "0:100,100,500,300",
                "layout": "right",
                "caption": "甲图",
                "number": "图3",
                "width_mm": 55.0,
                "anchor": "如图",
                "anchor_host": "stem",
                "row_group": "r1",
                "span_columns": True,
            },
            {"slot": "A", "page_idx": 0, "bbox": [100, 350, 400, 500], "source": "manual"},
        ]
        self.question.save(update_fields=["figures"])
        before_rev = self.question.content_revision
        upload = SimpleUploadedFile("clean.png", _png_bytes(140, 100, (120, 40, 180)), content_type="image/png")
        res = self.client.post(
            f"/api/questions/{self.question.pk}/figures/upload",
            {"image": upload, "replace_index": "0"},
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res.status_code, 201, res.content)
        self.question.refresh_from_db()
        self.assertEqual(self.question.content_revision, before_rev + 1)
        self.assertEqual(len(self.question.figures), 2)
        replaced, untouched = self.question.figures
        self.assertTrue(replaced["word_asset"].startswith("pasted-"))
        self.assertNotIn("candidate_key", replaced)
        self.assertEqual(replaced["bbox"], [0, 0, 0, 0])
        for key, value in {
            "slot": "stem",
            "layout": "right",
            "caption": "甲图",
            "number": "图3",
            "width_mm": 55.0,
            "anchor": "如图",
            "anchor_host": "stem",
            "row_group": "r1",
            "span_columns": True,
        }.items():
            self.assertEqual(replaced.get(key), value, key)
        self.assertEqual(untouched, {"slot": "A", "page_idx": 0, "bbox": [100, 350, 400, 500], "source": "manual"})
        self.assertTrue(library.figure_file(self.question, 0).is_file())
        self.assertFalse(self.question.approved)

        bad = self.client.post(
            f"/api/questions/{self.question.pk}/figures/upload",
            {"image": upload, "replace_index": "5"},
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(bad.status_code, 409, bad.content)
        self.assertIn("要替换的配图不存在", bad.json()["error"])
