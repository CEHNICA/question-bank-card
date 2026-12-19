"""A figure may carry the sentence that refers to it, so the card can show it there."""

from __future__ import annotations

import uuid

from django.test import SimpleTestCase, TestCase

from . import library
from .models import PublishedQuestion

BASE = {"slot": "stem", "page_idx": 161, "bbox": [675, 214, 896, 330], "source": "manual"}


class ContentFigureAnchorTests(SimpleTestCase):
    def test_anchor_and_host_are_kept(self):
        item = library._content_figure({**BASE, "anchor": "营造璀璨夺目的视觉效果。", "anchor_host": "analysis"})
        self.assertEqual(item["anchor"], "营造璀璨夺目的视觉效果。")
        self.assertEqual(item["anchor_host"], "analysis")

    def test_host_defaults_to_stem(self):
        item = library._content_figure({**BASE, "anchor": "如图①"})
        self.assertEqual(item["anchor_host"], "stem")

    def test_unknown_host_falls_back_to_stem(self):
        item = library._content_figure({**BASE, "anchor": "如图①", "anchor_host": "nonsense"})
        self.assertEqual(item["anchor_host"], "stem")

    def test_figure_without_anchor_gains_no_field(self):
        item = library._content_figure(BASE)
        self.assertNotIn("anchor", item)
        self.assertNotIn("anchor_host", item)

    def test_blank_anchor_is_dropped(self):
        item = library._content_figure({**BASE, "anchor": "   "})
        self.assertNotIn("anchor", item)
        self.assertNotIn("anchor_host", item)

    def test_anchor_does_not_change_version_identity(self):
        """锚点只决定图摆在哪，不该让同一张图被当成另一张。"""
        with_anchor = library._content_figure({**BASE, "anchor": "如图①"})
        without = library._content_figure(BASE)
        self.assertEqual(
            library.generation_fingerprint({"figures": [with_anchor]}, "pub"),
            library.generation_fingerprint({"figures": [without]}, "pub"),
        )

    def test_crop_box_still_changes_version_identity(self):
        """换裁框是换图，必须算作新版本。"""
        moved = library._content_figure({**BASE, "bbox": [675, 214, 896, 331]})
        self.assertNotEqual(
            library.generation_fingerprint({"figures": [moved]}, "pub"),
            library.generation_fingerprint({"figures": [library._content_figure(BASE)]}, "pub"),
        )


class SyncFigureAnchorsTests(TestCase):
    """锚点是渲染元数据：内容身份没变时，publish 会沿用旧快照，得单独同步进去。"""

    def publication(self, figures):
        content = {"number": 1, "question_type": "fill_blank", "stem": "如图。", "figures": figures}
        return PublishedQuestion(
            id=uuid.uuid4(),
            number=1,
            question_type="fill_blank",
            version=1,
            content=content,
            content_hash=library.content_hash(content),
            status=PublishedQuestion.Status.PUBLISHED,
        )

    def test_anchor_is_written_into_the_snapshot(self):
        pub = self.publication([{"slot": "stem", "page_idx": 1, "bbox": [0, 0, 10, 10], "source": "manual"}])
        content = {"figures": [library._content_figure({**BASE, "anchor": "如图。", "anchor_host": "stem"})]}
        self.assertTrue(library.sync_figure_anchors(pub, content))
        self.assertEqual(pub.content["figures"][0]["anchor"], "如图。")
        self.assertEqual(pub.content["figures"][0]["anchor_host"], "stem")

    def test_nothing_to_do_returns_false(self):
        pub = self.publication([{"slot": "stem", "page_idx": 1, "bbox": [0, 0, 10, 10], "source": "manual"}])
        content = {"figures": [library._content_figure(BASE)]}
        self.assertFalse(library.sync_figure_anchors(pub, content))

    def test_other_fields_are_left_alone(self):
        old = {"slot": "stem", "page_idx": 1, "bbox": [0, 0, 10, 10], "source": "manual", "file": "figure-1.png"}
        pub = self.publication([old])
        pub.content = {**pub.content, "stem": "题干原样"}
        pub.content_hash = library.content_hash(pub.content)
        content = {"figures": [library._content_figure({**BASE, "anchor": "如图。"})]}
        self.assertTrue(library.sync_figure_anchors(pub, content))
        figure = pub.content["figures"][0]
        self.assertEqual(figure["file"], "figure-1.png")
        self.assertEqual(figure["bbox"], [0, 0, 10, 10])
        self.assertEqual(pub.content["stem"], "题干原样")

    def test_version_identity_is_untouched(self):
        """锚点不进 content_hash，同步之后快照身份必须不变。"""
        pub = self.publication([{"slot": "stem", "page_idx": 1, "bbox": [0, 0, 10, 10], "source": "manual"}])
        before = pub.content_hash
        content = {"figures": [library._content_figure({**BASE, "anchor": "如图。"})]}
        library.sync_figure_anchors(pub, content)
        self.assertEqual(pub.content_hash, before)
        self.assertEqual(library.content_hash(pub.content), before)

    def test_anchorless_analysis_host_survives_sync_and_clears_on_stem(self):
        """无锚点的「解析」配图标记在 sync_figure_anchors / sync_figure_display_metadata 中不丢失。"""
        pub = self.publication([{"slot": "stem", "page_idx": 1, "bbox": [0, 0, 10, 10], "source": "manual"}])
        analysis_content = {"figures": [library._content_figure({**BASE, "anchor_host": "analysis"})]}
        self.assertTrue(library.sync_figure_anchors(pub, analysis_content))
        self.assertEqual(pub.content["figures"][0].get("anchor_host"), "analysis")
        self.assertNotIn("anchor", pub.content["figures"][0])
        self.assertFalse(library.sync_figure_anchors(pub, analysis_content))

        pub2 = self.publication([{"slot": "stem", "page_idx": 1, "bbox": [0, 0, 10, 10], "source": "manual"}])
        self.assertTrue(library.sync_figure_display_metadata(pub2, analysis_content))
        self.assertEqual(pub2.content["figures"][0].get("anchor_host"), "analysis")
        self.assertFalse(library.sync_figure_display_metadata(pub2, analysis_content))

        stem_content = {"figures": [library._content_figure({**BASE, "anchor_host": "stem"})]}
        self.assertTrue(library.sync_figure_display_metadata(pub2, stem_content))
        self.assertNotIn("anchor_host", pub2.content["figures"][0])

    def test_figure_layout_api_reports_anchorless_analysis_host(self):
        from types import SimpleNamespace

        from . import figure_layout_api

        pid = uuid.uuid4()
        question = SimpleNamespace(
            pk=1,
            number=1,
            paper_id=pid,
            paper=SimpleNamespace(pk=pid, pages=[]),
            stem="已知函数如图。",
            figures=[{**BASE, "anchor_host": "analysis"}],
        )
        info = figure_layout_api.serialize_figure_layout(question)
        self.assertEqual(info["figures"][0]["anchor_host"], "analysis")
        self.assertEqual(info["figures"][0]["anchor"], "")
