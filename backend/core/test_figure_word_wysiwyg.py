"""Word-grade question figure size/position metadata, display-only API, and native Word wrapSquare export tests."""

from __future__ import annotations

import io
import json
import zipfile

from django.test import TestCase
from lxml import etree
from PIL import Image

from . import library, library_drafts, library_question_editor
from .models import PublishedQuestion, Question
from .test_library_export import ExportFixture
from .test_library_export_ooxml import order_problems

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
}

ANCHOR_CHILD_ORDER = [
    "simplePos",
    "positionH",
    "positionV",
    "extent",
    "effectExtent",
    "wrapNone",
    "wrapSquare",
    "wrapTight",
    "wrapThrough",
    "wrapTopAndBottom",
    "docPr",
    "cNvGraphicFramePr",
    "graphic",
]


def _read_docx_root(docx_bytes: bytes):
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as archive:
        return etree.fromstring(archive.read("word/document.xml"))


def _attach_figure(root_dir, publication: PublishedQuestion, *, width=300, height=220, **extra):
    folder = root_dir / "library" / str(publication.id)
    folder.mkdir(parents=True, exist_ok=True)
    figures = list(publication.content.get("figures") or [])
    name = f"figure-{len(figures)}.png"
    img = Image.new("RGB", (width, height), (60, 120, 200))
    img.save(folder / name, format="PNG")
    # Also seed the source paper's figures cache so library_question_editor asset checks match.
    question = Question.objects.get(pk=publication.question_id)
    q_entry = {
        "slot": extra.get("slot", "stem"),
        "page_idx": 0,
        "bbox": extra.get("bbox", [100, 100, 400, 320]),
        "source": "manual",
    }
    for key in ("layout", "width_mm", "align", "caption", "anchor", "anchor_host", "row_group"):
        if key in extra:
            q_entry[key] = extra[key]
    q_figs = list(question.figures or [])
    q_figs.append(q_entry)
    question.figures = q_figs
    # Also write the cached crop file where library.figure_file() expects it.
    digest = library.figure_cache_digest(q_entry, 12)
    cache_path = root_dir / str(question.paper_id) / "figures" / f"q{question.id}_{digest}.png"
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(cache_path, format="PNG")
    # Synchronize publication content & question approval cleanly (matching library.publish).
    question.origin = publication.content.get("origin", "")
    pub_entry = {**library._content_figure(q_entry), "file": name}
    figures.append(pub_entry)
    content = {**library.final_content(question), "figures": figures}
    publication.content = content
    publication.content_hash = library.content_hash(content)
    publication.save(update_fields=["content", "content_hash"])
    question.approved = True
    question.approved_content_hash = library.approval_hash(question)
    question.save(update_fields=["figures", "origin", "approved", "approved_content_hash"])
    return question, publication


class FigureDisplayMetadataApiTests(ExportFixture, TestCase):
    def _create_approved_question(self):
        pub = self.publication(
            stem="如图，在△ABC 中，已知 AB = AC，D 为 BC 中点，求证 AD ⊥ BC。",
            kind="single_choice",
            options={"A": "30°", "B": "45°", "C": "60°", "D": "90°"},
        )
        return _attach_figure(self.root, pub, width=300, height=200)

    def test_width_mm_and_align_do_not_change_content_hash(self):
        question, pub = self._create_approved_question()
        hash_before = library.approval_hash(question)
        question.figures[0]["width_mm"] = 62.5
        question.figures[0]["align"] = "left"
        question.figures[0]["layout"] = "block"
        self.assertEqual(library.approval_hash(question), hash_before)
        self.assertEqual(library.content_hash(library.final_content(question)), pub.content_hash)

    def test_figure_display_action_saves_without_clearing_approval_and_syncs_publication(self):
        question, pub = self._create_approved_question()
        old_pub_count = PublishedQuestion.objects.filter(question=question).count()
        res = self.client.post(
            f"/api/questions/{question.id}/figure-display",
            data=json.dumps(
                {"by": "human", "figures": [{"index": 0, "width_mm": 58.5, "layout": "right", "align": "left"}]}
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res.status_code, 200)
        question.refresh_from_db()
        pub.refresh_from_db()
        self.assertTrue(library.approval_is_current(question))
        self.assertEqual(PublishedQuestion.objects.filter(question=question).count(), old_pub_count)
        self.assertEqual(question.figures[0]["width_mm"], 58.5)
        self.assertEqual(question.figures[0]["layout"], "right")
        self.assertNotIn("align", question.figures[0])
        self.assertEqual(pub.content["figures"][0]["width_mm"], 58.5)
        self.assertEqual(pub.content["figures"][0]["layout"], "right")

    def test_figure_display_validation_and_ai_guard(self):
        question, _ = self._create_approved_question()
        bad_w = self.client.post(
            f"/api/questions/{question.id}/figure-display",
            data=json.dumps({"by": "human", "figures": [{"index": 0, "width_mm": 250}]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(bad_w.status_code, 400)
        ai_res = self.client.post(
            f"/api/questions/{question.id}/figure-display",
            data=json.dumps({"by": "ai", "figures": [{"index": 0, "width_mm": 60}]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(ai_res.status_code, 409)

    def test_library_question_editor_persists_width_mm_and_align_without_new_version(self):
        question, pub = self._create_approved_question()
        fig_file = pub.content["figures"][0]["file"]
        updated, created, _ = library_question_editor.save(
            pub,
            {
                "revision": question.content_revision,
                "content_hash": pub.content_hash,
                "stem": pub.content["stem"],
                "options": pub.content["options"],
                "question_type": pub.question_type,
                "figures": [{"file": fig_file, "slot": "stem", "layout": "block", "width_mm": 74.0, "align": "center"}],
            },
        )
        self.assertFalse(created)
        self.assertEqual(updated.pk, pub.pk)
        self.assertEqual(updated.content["figures"][0]["width_mm"], 74.0)
        self.assertEqual(updated.content["figures"][0]["align"], "center")

    def test_draft_figure_overrides_accepts_layout(self):
        _, pub = self._create_approved_question()
        checked = library_drafts._figure_overrides(
            {str(pub.pk): {"width": {"0": 65}, "layout": "right", "align": "center"}}
        )
        self.assertEqual(checked[str(pub.pk)]["layout"], "right")
        self.assertEqual(checked[str(pub.pk)]["width"][0], 65.0)


class WordNativeWrapAndSizeExportTests(ExportFixture, TestCase):
    def _export_docx(self, pub, print_options=None) -> bytes:
        res = self.post(self.payload([pub], print_options=print_options or {"document": "questions"}))
        self.assertEqual(res.status_code, 200, res.content.decode("utf-8", errors="ignore"))
        return res.content

    def test_persisted_width_mm_and_align_apply_to_word_export(self):
        pub = self.publication(stem="已知几何体如图所示，求其体积。")
        _, pub = _attach_figure(self.root, pub, width=400, height=300, layout="block", width_mm=52.5, align="left")
        docx_bytes = self._export_docx(pub)
        self.assertEqual(order_problems(docx_bytes), [])
        root = _read_docx_root(docx_bytes)

        extents = root.findall(".//wp:inline/wp:extent", NS)
        self.assertEqual(len(extents), 1)
        width_mm = int(extents[0].get("cx")) / 36000.0
        self.assertAlmostEqual(width_mm, 52.5, delta=0.2)

        pic_para = extents[0].xpath("ancestor::w:p[1]", namespaces=NS)[0]
        jc = pic_para.find("w:pPr/w:jc", NS)
        self.assertIsNotNone(jc)
        self.assertEqual(jc.get(f"{{{NS['w']}}}val"), "left")

    def test_explicit_right_wrap_emits_valid_native_wp_anchor_wrapSquare(self):
        pub = self.publication(
            stem="如图，在平面直角坐标系中，已知点 A(1,2) 与点 B(3,4)，直线 l 经过两点并交坐标轴于 C、D 两点，求 △OCD 的面积。",
            kind="single_choice",
            options={"A": "1", "B": "2", "C": "3", "D": "4"},
        )
        _, pub = _attach_figure(self.root, pub, width=300, height=260, layout="right", width_mm=54.0)
        docx_bytes = self._export_docx(pub)
        self.assertEqual(order_problems(docx_bytes), [])
        root = _read_docx_root(docx_bytes)

        anchors = root.findall(".//wp:anchor", NS)
        self.assertEqual(len(anchors), 1, "显式右上环绕应生成 Word 原生 wp:anchor 浮动图")
        anchor = anchors[0]
        child_locals = [etree.QName(child).localname for child in anchor]
        positions = [ANCHOR_CHILD_ORDER.index(name) for name in child_locals]
        self.assertEqual(positions, sorted(positions), f"wp:anchor 子元素顺序不合 ECMA-376: {child_locals}")

        pos_h = anchor.find("wp:positionH", NS)
        self.assertEqual(pos_h.get("relativeFrom"), "column")
        self.assertEqual(pos_h.findtext("wp:align", namespaces=NS), "right")
        wrap_sq = anchor.find("wp:wrapSquare", NS)
        self.assertIsNotNone(wrap_sq)
        self.assertEqual(wrap_sq.get("wrapText"), "left")

        width_mm = int(anchor.find("wp:extent", NS).get("cx")) / 36000.0
        self.assertAlmostEqual(width_mm, 54.0, delta=0.2)

        anchor_p = anchor.xpath("ancestor::w:p[1]", namespaces=NS)[0]
        self.assertIsNotNone(anchor_p.find("w:pPr/w:keepLines", NS))

        clear_breaks = root.findall(".//w:br[@w:type='textWrapping'][@w:clear='all']", NS)
        self.assertGreaterEqual(len(clear_breaks), 1)

    def test_wide_wrapped_figure_falls_back_cleanly_to_block(self):
        pub = self.publication(stem="如图，这是一道带有超宽示意图的物理实验题，请根据图示数据完成计算。")
        _, pub = _attach_figure(self.root, pub, width=800, height=300, layout="right", width_mm=140.0)
        docx_bytes = self._export_docx(pub)
        self.assertEqual(order_problems(docx_bytes), [])
        root = _read_docx_root(docx_bytes)
        self.assertEqual(len(root.findall(".//wp:anchor", NS)), 0)
        self.assertEqual(len(root.findall(".//wp:inline", NS)), 1)

    def test_wrapped_figure_with_caption_uses_valid_borderless_panel(self):
        pub = self.publication(stem="如图 1 所示，质量为 m 的小球沿光滑斜面下滑，求到达底端时的速度大小。")
        _, pub = _attach_figure(self.root, pub, width=300, height=220, layout="left", width_mm=50.0, caption="图 1")
        docx_bytes = self._export_docx(pub)
        self.assertEqual(order_problems(docx_bytes), [])
        root = _read_docx_root(docx_bytes)
        tables = root.findall(".//w:tbl", NS)
        self.assertGreaterEqual(len(tables), 1)
        all_text = "".join(root.itertext())
        self.assertIn("图 1", all_text)

    def test_table_and_right_wrapped_figure_export_side_by_side_panel_and_valid_ooxml(self):
        from . import library_export as export
        from .test_library_export import field, units

        intro = "某校数学兴趣小组对问卷测试成绩分为 A、B、C、D 四组，绘制了如下统计图表：\n问卷测试成绩统计表\n"
        raw_table = "| 组别 | 分数/分 | 频数 |\n| --- | --- | --- |\n| A | 60 < x ≤ 70 | 38 |\n| B | 70 < x ≤ 80 | 72 |"
        trailing = "\n依据以上统计信息，解答下列问题：\n(1) 求得 m 的值；"
        stem = intro + raw_table + trailing

        pub = self.publication(stem=stem, kind="free_response")
        _, pub = _attach_figure(self.root, pub, width=320, height=280, layout="auto")

        rows = export._table_source(raw_table, "合成表格")
        for row in rows:
            for cell in row:
                cell["segments"] = field(cell["source"])["blocks"][0]["segments"] if cell["source"] else []
        intro_u = units(intro)
        table_u = units(raw_table)
        total_u = units(stem)
        stem_rendered = {
            "source": stem,
            "blocks": [
                {
                    "type": "text",
                    "start": 0,
                    "end": intro_u,
                    "segments": [{"type": "text", "start": 0, "end": intro_u}],
                },
                {"type": "table", "start": intro_u, "end": intro_u + table_u, "rows": rows},
                {
                    "type": "text",
                    "start": intro_u + table_u,
                    "end": total_u,
                    "segments": [{"type": "text", "start": intro_u + table_u, "end": total_u}],
                },
            ],
        }
        payload = self.payload(
            [pub],
            print_options={
                "document": "questions",
                "figure_overrides": {
                    str(pub.id): {"anchor": "问卷测试成绩统计表", "layout": "right", "width": {"0": 52.0}}
                },
            },
        )
        payload["rendered_fields"][str(pub.id)]["stem"] = stem_rendered
        res = self.post(payload)
        self.assertEqual(res.status_code, 200, res.content.decode("utf-8", errors="ignore"))
        docx_bytes = res.content
        self.assertEqual(order_problems(docx_bytes), [])
        root = _read_docx_root(docx_bytes)
        body = root.find("w:body", NS)
        top_tables = body.findall("w:tbl", NS)
        self.assertEqual(len(top_tables), 1, "表格与右侧配图应合成一个顶层无边框双栏面板")
        panel = top_tables[0]
        row = panel.find("w:tr", NS)
        self.assertIsNotNone(row.find("w:trPr/w:cantSplit", NS), "并排面板行应声明 w:cantSplit 防止跨页拆分")
        cells = row.findall("w:tc", NS)
        self.assertEqual(len(cells), 2)
        left_cell, right_cell = cells

        # 左侧单元格：首内容直接是嵌套统计表（上方无空白段），且末尾保留合法 w:p（符合 ECMA-376）
        left_children = [el for el in left_cell if etree.QName(el).localname != "tcPr"]
        self.assertEqual(etree.QName(left_children[0]).localname, "tbl")
        self.assertEqual(etree.QName(left_children[-1]).localname, "p")
        self.assertIn("组别", "".join(left_cell.itertext()))

        # 右侧单元格：包含指定 52mm 宽度的配图
        extents = right_cell.findall(".//wp:inline/wp:extent", NS)
        self.assertEqual(len(extents), 1)
        self.assertAlmostEqual(int(extents[0].get("cx")) / 36000.0, 52.0, delta=0.2)

        # 表格之后的小问正文应接在双栏面板下方（整栏宽，不挤进表格格子里）
        self.assertNotIn("依据以上统计信息", "".join(left_cell.itertext()))
        body_children = list(body)
        panel_idx = body_children.index(panel)
        trailing_text = "".join("".join(el.itertext()) for el in body_children[panel_idx + 1 :])
        self.assertIn("依据以上统计信息", trailing_text)
        self.assertIn("求得m的值", trailing_text)

    def test_multi_figure_per_item_overrides_export_independent_positions_in_word_and_pdf_html(self):
        from . import library_drafts, library_export as export, library_pdf

        stem = "第一段已知条件如图所示。\n第二段补充测量结果如下。\n第三段根据上述图形完成推理与计算过程。"
        pub = self.publication(stem=stem, kind="free_response")
        # 挂载两张题干配图
        _, pub = _attach_figure(self.root, pub, width=320, height=240, layout="auto", bbox=[60, 100, 380, 340])
        _, pub = _attach_figure(self.root, pub, width=300, height=220, layout="auto", bbox=[420, 100, 720, 320])

        per_item_override = {
            str(pub.id): {
                "items": {
                    "0": {"anchor": "第一段已知条件如图所示。", "layout": "block", "align": "left", "width_mm": 46.0},
                    "1": {"anchor": "第二段补充测量结果如下。", "layout": "right", "width_mm": 54.0},
                }
            }
        }
        # 1. 草稿校验放行合法 items，拒绝非法子字段
        checked = library_drafts._figure_overrides(per_item_override)
        self.assertEqual(checked[str(pub.id)]["items"][0]["align"], "left")
        self.assertEqual(checked[str(pub.id)]["items"][1]["layout"], "right")
        with self.assertRaises(library_drafts.DraftError):
            library_drafts._figure_overrides({str(pub.id): {"items": {"0": {"bad_key": 1}}}})

        # 2. Word 导出：图 0 靠左整行 46mm、图 1 右上环绕 54mm，OOXML 结构完全合法
        docx_bytes = self._export_docx(
            pub, print_options={"document": "questions", "figure_overrides": per_item_override}
        )
        self.assertEqual(order_problems(docx_bytes), [])
        root = _read_docx_root(docx_bytes)
        inlines = root.findall(".//wp:inline/wp:extent", NS)
        anchors = root.findall(".//wp:anchor/wp:extent", NS)
        self.assertEqual(len(inlines), 1, "图 0 应按 block 整行导出")
        self.assertEqual(len(anchors), 1, "图 1 应按 right 环绕导出")
        self.assertAlmostEqual(int(inlines[0].get("cx")) / 36000.0, 46.0, delta=0.2)
        self.assertAlmostEqual(int(anchors[0].get("cx")) / 36000.0, 54.0, delta=0.2)
        inline_jc = inlines[0].xpath("ancestor::w:p[1]", namespaces=NS)[0].find("w:pPr/w:jc", NS)
        self.assertIsNotNone(inline_jc)
        self.assertEqual(inline_jc.get(f"{{{NS['w']}}}val"), "left")

        # 3. PDF HTML 渲染文档：准确透传两张图各自的 anchor / layout / align / width_mm
        options = library_drafts._print_options(
            {"document": "questions", "figure_overrides": per_item_override},
            {"answer_layout": "appendix"},
            ids=[str(pub.id)],
        )
        captured, _ = export._capture([str(pub.id)], self.payload([pub])["rendered_fields"], options, "pdf")
        html_doc = library_pdf._html_document(captured, "测试卷", options)
        self.assertIn('"width_mm": 46.0', html_doc)
        self.assertIn('"align": "left"', html_doc)
        self.assertIn('"width_mm": 54.0', html_doc)
        self.assertIn('"layout": "right"', html_doc)
        self.assertIn("columnWidthMm:colWidthMm", html_doc)
