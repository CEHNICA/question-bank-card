"""Tests for stem figure layout inference, caption crop guard, metadata sync, and Word/PDF parity."""

from __future__ import annotations

import io
import uuid

from django.test import SimpleTestCase, TestCase
from PIL import Image, ImageDraw

from . import figure_layout_infer, imaging, library, library_export, library_pdf, library_question_editor
from .models import Paper, PublishedQuestion, Question


def _png_bytes(width: int, height: int, color=(20, 20, 20)) -> bytes:
    img = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(img)
    draw.rectangle((4, 4, max(5, width - 5), max(5, height - 5)), outline=color, width=2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


PHYSICS_STEM = (
    "某同学想把一个有清晰刻度，但量程和内阻未知的电流表 $A_x$ 改装成一个大量程的电压表，"
    "他设计如图甲的电路测量 $A_x$ 的量程及内阻，可供使用的器材如下。\n"
    "A、待测电流表 $A_x$；B、标准电流表 $A_0$（内阻未知）；C、电阻箱 $R_0$；D、定值电阻 $R_1$\n"
    "（1）请在图乙的实物图中，用笔画线将电路连接完整。\n"
    "（2）处理实验数据，得到如图丙所示的线性关系图像。"
)


class FigureLayoutInferenceTests(SimpleTestCase):
    def test_four_horizontal_stem_figures_cluster_sort_anchor_and_bind_external_captions(self):
        # Intentionally pass figures out of left-to-right order (丁, 甲, 丙, 乙).
        figures = [
            {"slot": "stem", "page_idx": 0, "bbox": [700, 210, 910, 350], "source": "auto"},
            {"slot": "stem", "page_idx": 0, "bbox": [60, 215, 270, 355], "source": "auto"},
            {"slot": "stem", "page_idx": 0, "bbox": [520, 205, 670, 368], "source": "auto"},  # 丙 baked inside crop
            {"slot": "stem", "page_idx": 0, "bbox": [290, 210, 495, 352], "source": "auto"},
        ]
        blocks = [
            {
                "seq": 1,
                "type": "text",
                "page_idx": 0,
                "bbox": [50, 80, 920, 180],
                "text": "12.（9分）某同学想把一个有清晰刻度……可供使用的器材如下。",
            },
            # Strictly external captions for 甲, 乙, 丁; 丙's text sits INSIDE figure 丙's bbox.
            {"seq": 2, "type": "text", "page_idx": 0, "bbox": [150, 360, 180, 382], "text": "甲"},
            {"seq": 3, "type": "text", "page_idx": 0, "bbox": [375, 358, 405, 380], "text": "乙"},
            {"seq": 4, "type": "text", "page_idx": 0, "bbox": [580, 342, 610, 364], "text": "丙"},
            {"seq": 5, "type": "text", "page_idx": 0, "bbox": [790, 356, 820, 378], "text": "丁"},
            # Question-number label must never be bound as subfigure caption.
            {"seq": 6, "type": "text", "page_idx": 0, "bbox": [130, 386, 210, 408], "text": "（第12题）"},
            {
                "seq": 7,
                "type": "text",
                "page_idx": 0,
                "bbox": [50, 420, 920, 560],
                "text": "A、待测电流表 Ax；B、标准电流表 A0……（1）请在图乙的实物图中连线。",
            },
        ]

        enriched = figure_layout_infer.enrich_stem_figure_layout(PHYSICS_STEM, figures, blocks=blocks)
        # Sorted left-to-right: 甲, 乙, 丙, 丁
        self.assertEqual([f["bbox"][0] for f in enriched], [60, 290, 520, 700])
        # All 4 share one row_group and the same mid-stem anchor
        self.assertEqual(len({f.get("row_group") for f in enriched}), 1)
        self.assertTrue(enriched[0]["row_group"].startswith("r"))
        self.assertEqual(len({f.get("anchor") for f in enriched}), 1)
        self.assertTrue(enriched[0]["anchor"].endswith("可供使用的器材如下。"))
        # External captions bound for 甲, 乙, 丁; 丙 NOT duplicated because its text is inside the crop!
        self.assertEqual([f.get("caption") for f in enriched], ["甲", "乙", None, "丁"])
        self.assertEqual(enriched[0]["caption_top_y"], 360.0)
        self.assertNotIn("caption_top_y", enriched[2])

    def test_guards_against_choice_options_side_by_side_and_cross_column(self):
        # 1. Choice question: text below figure is options (not in stem) -> must NOT set anchor.
        choice_stem = "如图，关于电路说法正确的是（ ）"
        choice_figs = [{"slot": "stem", "page_idx": 0, "bbox": [200, 150, 500, 300], "source": "auto"}]
        choice_blocks = [
            {"seq": 1, "type": "text", "page_idx": 0, "bbox": [50, 80, 900, 130], "text": choice_stem},
            {
                "seq": 2,
                "type": "text",
                "page_idx": 0,
                "bbox": [50, 320, 900, 420],
                "text": "A. 增大 B. 减小 C. 不变 D. 无法判断",
            },
        ]
        out_choice = figure_layout_infer.enrich_stem_figure_layout(choice_stem, choice_figs, blocks=choice_blocks)
        self.assertNotIn("anchor", out_choice[0])

        # 2. Side-by-side left-text right-figure -> must NOT mid-paragraph split, and SHOULD infer layout="right".
        geom_stem = "如图，在△ABC中，点D为BC中点。\n求证：AD⊥BC。"
        geom_figs = [{"slot": "stem", "page_idx": 0, "bbox": [650, 100, 900, 280], "source": "auto"}]
        geom_blocks = [
            {
                "seq": 1,
                "type": "text",
                "page_idx": 0,
                "bbox": [50, 100, 600, 260],
                "text": "如图，在△ABC中，点D为BC中点。",
            },
            {"seq": 2, "type": "text", "page_idx": 0, "bbox": [50, 300, 600, 360], "text": "求证：AD⊥BC。"},
        ]
        out_geom = figure_layout_infer.enrich_stem_figure_layout(geom_stem, geom_figs, blocks=geom_blocks)
        self.assertNotIn("anchor", out_geom[0])
        self.assertEqual(out_geom[0].get("layout"), "right")

        # 3. Two-column figures separated by page split -> must NOT merge into one row_group.
        col_figs = [
            {"slot": "stem", "page_idx": 0, "bbox": [100, 200, 350, 320], "source": "auto"},
            {"slot": "stem", "page_idx": 0, "bbox": [580, 205, 830, 325], "source": "auto"},
        ]
        out_col = figure_layout_infer.infer_row_groups(col_figs, page_splits={0: [500.0]})
        self.assertNotIn("row_group", out_col[0])
        self.assertNotIn("row_group", out_col[1])

    def test_crop_figure_max_bottom_y_prevents_swallowing_external_caption(self):
        # White paper margins around an interior diagram, with a small ink tail touching y=149..168.
        page = Image.new("RGB", (300, 220), "white")
        draw = ImageDraw.Draw(page)
        draw.rectangle((80, 80, 160, 130), outline="black", width=2)
        draw.line((115, 148, 115, 162), fill="black", width=2)
        draw.rectangle((100, 158, 140, 168), fill="black")  # external caption band
        unbounded = imaging.crop_figure(page, (40, 60, 200, 150), slack=30)
        bounded = imaging.crop_figure(page, (40, 60, 200, 150), slack=30, max_bottom_y=154)
        self.assertGreater(unbounded.height, 100)
        self.assertLessEqual(bounded.height, 94)

    def test_rebind_figure_anchors_keeps_attachment_after_paragraph_edit(self):
        figs = [{"slot": "stem", "anchor": "可供使用的器材如下。", "anchor_host": "stem", "row_group": "r1"}]
        edited = PHYSICS_STEM.replace("可供使用的器材如下。", "可选用的实验器材如下：")
        rebound = library.rebind_figure_anchors_after_stem_edit(PHYSICS_STEM, edited, figs)
        self.assertTrue(rebound[0]["anchor"].endswith("可选用的实验器材如下："))
        chunks = library.resolve_stem_figure_anchors(edited, rebound)
        self.assertEqual(len(chunks), 2)
        self.assertEqual(len(chunks[0]["figures"]), 1)


class FigureMetadataHashAndWordExportTests(TestCase):
    def test_row_group_and_anchor_do_not_change_content_hash_and_sync_in_place(self):
        base_fig = {"slot": "stem", "page_idx": 0, "bbox": [60, 215, 270, 355], "source": "auto"}
        plain = {"number": 12, "question_type": "free_response", "stem": PHYSICS_STEM, "figures": [base_fig]}
        rich = {
            **plain,
            "figures": [
                library._content_figure(
                    {**base_fig, "anchor": "可供使用的器材如下。", "row_group": "r1", "layout": "block"}
                )
            ],
        }
        self.assertEqual(library.content_hash(plain), library.content_hash(rich))
        pub = PublishedQuestion(
            id=uuid.uuid4(),
            number=12,
            question_type="free_response",
            version=1,
            content=plain,
            content_hash=library.content_hash(plain),
            status=PublishedQuestion.Status.PUBLISHED,
        )
        # In-place metadata sync updates content without changing hash.
        pub.save()
        self.assertTrue(library.sync_figure_display_metadata(pub, rich))
        pub.refresh_from_db()
        self.assertEqual(pub.content["figures"][0]["row_group"], "r1")
        self.assertEqual(pub.content["figures"][0]["anchor"], "可供使用的器材如下。")
        self.assertEqual(pub.content_hash, library.content_hash(plain))
        self.assertFalse(library.sync_figure_display_metadata(pub, rich))

    def test_word_export_interleaves_mid_stem_row_group_with_two_row_bottom_aligned_table(self):
        from docx import Document
        from docx.enum.table import WD_ALIGN_VERTICAL

        doc = Document()
        # Simulate 4 large 256-dpi diagrams (420px wide each -> 71mm at 150dpi -> 284mm > 178mm)
        # sharing one row_group, with 3 captions and 1 empty caption (mixed).
        pics = [
            {
                "slot": "stem",
                "bytes": _png_bytes(420, 300),
                "size": (420, 300),
                "name": "figure-1.png",
                "caption": "甲",
                "row_group": "r1",
                "anchor": "可供使用的器材如下。",
            },
            {
                "slot": "stem",
                "bytes": _png_bytes(410, 260),
                "size": (410, 260),
                "name": "figure-2.png",
                "caption": "乙",
                "row_group": "r1",
                "anchor": "可供使用的器材如下。",
            },
            {
                "slot": "stem",
                "bytes": _png_bytes(320, 340),
                "size": (320, 340),
                "name": "figure-3.png",
                "caption": "",
                "row_group": "r1",
                "anchor": "可供使用的器材如下。",
            },
            {
                "slot": "stem",
                "bytes": _png_bytes(410, 280),
                "size": (410, 280),
                "name": "figure-4.png",
                "caption": "丁",
                "row_group": "r1",
                "anchor": "可供使用的器材如下。",
            },
        ]
        # 1. Packing keeps all 4 in ONE row ([4]) instead of shattering into [2, 2].
        lines = library_export._figure_row_lines(pics, text_width_mm=178)
        self.assertEqual(lines, [4])

        # 2. Writing that row produces an atomic 1-row x 4-col cantSplit borderless table
        #    with BOTTOM-aligned cells so images and captions stay bottom-aligned and can NEVER
        #    orphan captions onto the next page across a Word/LibreOffice page break.
        library_export._write_figure_rows(doc, pics, lines, align="center", text_width_mm=178)
        self.assertEqual(len(doc.tables), 1)
        tbl = doc.tables[0]
        self.assertEqual(len(tbl.rows), 1)
        self.assertEqual(len(tbl.columns), 4)
        for col in range(4):
            self.assertEqual(tbl.cell(0, col).vertical_alignment, WD_ALIGN_VERTICAL.BOTTOM)
        self.assertEqual([tbl.cell(0, c).text.strip() for c in range(4)], ["甲", "乙", "", "丁"])
        self.assertIsNotNone(
            tbl.rows[0]._tr.find(".//{http://schemas.openxmlformats.org/wordprocessingml/2006/main}cantSplit")
        )
        # Total table width fits inside A4 body width (plus outer center gap <= ~182mm).
        total_w_mm = sum(col.width.mm for col in tbl.columns)
        self.assertLessEqual(total_w_mm, 183.0)

        # 3. _slice_rendered_blocks splits stem blocks cleanly at anchor offset.
        stem = "第一段，可供使用的器材如下。\n第二段，继续做实验。"
        blocks = [
            {
                "type": "text",
                "py_start": 0,
                "py_end": len(stem),
                "segments": [{"type": "text", "raw": stem, "py_start": 0, "py_end": len(stem)}],
            }
        ]
        chunks = library.resolve_stem_figure_anchors(stem, pics)
        self.assertEqual(len(chunks), 2)
        first = library_export._slice_rendered_blocks(blocks, chunks[0]["start"], chunks[0]["end"])
        second = library_export._slice_rendered_blocks(blocks, chunks[1]["start"], chunks[1]["end"])
        self.assertEqual(first[0]["segments"][0]["raw"], "第一段，可供使用的器材如下。")
        self.assertEqual(second[0]["segments"][0]["raw"], "第二段，继续做实验。")

    def test_pdf_payload_forwards_anchor_and_row_group(self):
        # Verify library_pdf reconstructs figures with anchor, anchor_host, row_group, bbox and applies overrides.
        import inspect

        src = inspect.getsource(library_pdf)
        self.assertIn('"row_group": image["row_group"]', src)
        self.assertIn('"anchor": image["anchor"]', src)
        self.assertIn("apply_figure_layout_overrides", src)

    def test_per_paper_figure_overrides_draft_validation_and_override_application(self):
        from . import library_drafts

        # 1. Valid per-paper anchor + same_row accepted and normalized.
        valid = library_drafts._figure_overrides(
            {
                "q1": {"anchor": "可供使用的器材如下。", "same_row": True, "align": "center"},
                "q2": {"anchor": "", "same_row": False},
            }
        )
        self.assertEqual(valid["q1"], {"align": "center", "anchor": "可供使用的器材如下。", "same_row": True})
        self.assertEqual(valid["q2"], {"anchor": "", "same_row": False})

        # 2. Bad same_row / overlong anchor rejected cleanly.
        for bad in ({"same_row": "yes"}, {"same_row": 1}, {"anchor": "a" * 121}, {"anchor": 123}):
            with self.subTest(bad=bad):
                with self.assertRaises(library_drafts.DraftError):
                    library_drafts._figure_overrides({"q1": bad})

        # 3. Old ungrouped 4-figure card becomes mid-stem 1-row [4] with per-paper overrides without mutating source.
        raw_pics = [
            {"slot": "stem", "bytes": _png_bytes(420, 300), "size": (420, 300), "caption": c}
            for c in ("甲", "乙", "丙", "丁")
        ]
        overridden = library.apply_figure_layout_overrides(
            raw_pics, {"anchor": "可供使用的器材如下。", "same_row": True}
        )
        self.assertNotIn("row_group", raw_pics[0])
        self.assertEqual(library_export._figure_row_lines(overridden, text_width_mm=178), [4])
        chunks = library.resolve_stem_figure_anchors(PHYSICS_STEM, overridden)
        self.assertEqual(len(chunks), 2)
        self.assertEqual(len(chunks[0]["figures"]), 4)

        # 4. Overriding an anchored/grouped card with anchor="" + same_row=False reverts to trailing + wrapped.
        reverted = library.apply_figure_layout_overrides(overridden, {"anchor": "", "same_row": False})
        self.assertEqual(len(library.resolve_stem_figure_anchors(PHYSICS_STEM, reverted)), 1)
        self.assertEqual(library_export._figure_row_lines(reverted, text_width_mm=178), [2, 2])

        # 5. same_row alone (no explicit anchor) gathers figures hanging after different paragraphs
        #    at the first figure's position, so they really share one row; input is not mutated.
        scattered = [
            {"slot": "stem", "size": (420, 300), "anchor": "第一段。", "anchor_host": "stem"},
            {"slot": "stem", "size": (420, 300), "anchor": "第二段。", "anchor_host": "stem"},
            {"slot": "A", "size": (100, 100)},
        ]
        gathered = library.apply_figure_layout_overrides(scattered, {"same_row": True})
        self.assertEqual(gathered[1]["anchor"], "第一段。")
        self.assertEqual(gathered[1]["row_group"], "paper_r1")
        self.assertEqual(scattered[1]["anchor"], "第二段。")
        self.assertNotIn("anchor", gathered[2])
        tail_first = library.apply_figure_layout_overrides(
            [
                {"slot": "stem", "size": (420, 300)},
                {"slot": "stem", "size": (420, 300), "anchor": "第二段。", "anchor_host": "stem"},
            ],
            {"same_row": True},
        )
        self.assertNotIn("anchor", tail_first[1])
        self.assertNotIn("anchor_host", tail_first[1])

    def test_gaokao_real_world_captions_math_safe_anchor_and_top_text_crop_guard(self):
        # 1. Explicit '图1'..'图4' captions match while bare digits '1'/'2' still do not.
        for ok in ("图1", "图 2", "图3", "图4", "图10", "图1a", "图Ⅰ"):
            self.assertTrue(figure_layout_infer.is_subfigure_caption_text(ok), ok)
        for bad in ("1", "2", "12", "第12题", "题图"):
            self.assertFalse(figure_layout_infer.is_subfigure_caption_text(bad), bad)

        # 2. Math-safe anchor slicing never leaves unbalanced '$' from a sliced formula.
        stem = (
            "（4）测得不同压力 $F$ 下的电阻 $R$，算出对应的电阻率 $\\rho$，作出 $\\rho-F$ 图像如图 3 所示。\n"
            "（5）基于以上结论，设计压力报警系统，电路如图 4 所示。"
        )
        blocks = [
            {
                "type": "text",
                "page_idx": 0,
                "bbox": [100, 286, 850, 303],
                "text": "（4）测得不同压力F下的电阻R，算出对应的电阻率ρ，作出ρ–F图像如图3所示。",
            },
            {"type": "text", "page_idx": 0, "bbox": [208, 415, 240, 428], "text": "图3"},
            {"type": "text", "page_idx": 0, "bbox": [408, 415, 440, 429], "text": "图4"},
            {
                "type": "text",
                "page_idx": 0,
                "bbox": [100, 440, 850, 500],
                "text": "（5）基于以上结论，设计压力报警系统，电路如图4所示。",
            },
        ]
        figs = [
            {"slot": "stem", "page_idx": 0, "bbox": [167, 317, 294, 412], "source": "auto"},
            {"slot": "stem", "page_idx": 0, "bbox": [337, 305, 568, 404], "source": "auto"},
        ]
        enriched = figure_layout_infer.enrich_stem_figure_layout(stem, figs, blocks)
        self.assertEqual([f["caption"] for f in enriched], ["图3", "图4"])
        self.assertEqual(enriched[0]["row_group"], enriched[1]["row_group"])
        self.assertEqual(enriched[0]["text_bottom_y"], 303.0)
        self.assertEqual(enriched[1]["text_bottom_y"], 303.0)
        # Anchor must have even count of '$' (never starting inside $\rho-F$!)
        anchor = enriched[0]["anchor"]
        self.assertTrue(anchor.endswith("图像如图 3 所示。"), anchor)
        self.assertEqual(anchor.count("$") % 2, 0, anchor)

        # 3. crop_figure(..., min_top_y=...) prevents upward expansion into a text line above.
        page = Image.new("RGB", (300, 220), "white")
        draw = ImageDraw.Draw(page)
        draw.rectangle((80, 42, 220, 54), fill="black")  # preceding text line above diagram
        draw.line((100, 54, 100, 72), fill="black", width=2)  # tall thin rod touching text descender
        draw.rectangle((90, 72, 200, 140), outline="black", width=2)
        unbounded = imaging.crop_figure(page, (80, 68, 210, 150), slack=30)
        bounded = imaging.crop_figure(page, (80, 68, 210, 150), slack=30, min_top_y=57)
        self.assertGreater(unbounded.height, 104)
        self.assertLessEqual(bounded.height, 94)
