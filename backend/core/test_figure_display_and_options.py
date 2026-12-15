"""Tests for #89 display-mode figure metadata API & #72 5-option single-row layout."""

import json
import uuid

from django.test import Client, TestCase

from core.library_drafts import _print_options
from core.library_export import _option_columns
from core.models import Paper, PublishedQuestion, Question


class FigureDisplayAndOptionsTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.paper = Paper.objects.create(
            filename="figure-display-test.pdf",
            sha256="f" * 64,
            source_path="/tmp/figure-display-test.pdf",
        )
        self.question = Question.objects.create(
            paper=self.paper,
            number=1,
            stem="已知几何图形如图所示，求面积。",
            options={"A": "1", "B": "2", "C": "3", "D": "4", "E": "5"},
            figures=[
                {
                    "slot": "stem",
                    "page_idx": 0,
                    "bbox": [0.1, 0.2, 0.5, 0.5],
                    "url": "/media/test/fig0.png",
                    "file": "fig0.png",
                }
            ],
            approved=True,
        )
        self.pub = PublishedQuestion.objects.create(
            id=uuid.uuid4(),
            paper=self.paper,
            question=self.question,
            number=1,
            question_type="single_choice",
            version=1,
            content_hash="abc123def456",
            content={
                "stem": self.question.stem,
                "options": self.question.options,
                "figures": list(self.question.figures),
            },
        )

    def test_human_figure_display_update_preserves_hash_and_version(self):
        resp = self.client.post(
            f"/api/library/{self.pub.id}/figure-display",
            data=json.dumps(
                {
                    "figures": [
                        {
                            "index": 0,
                            "width_mm": 64.5,
                            "layout": "right",
                            "align": "right",
                        }
                    ]
                }
            ),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["figures"][0]["width_mm"], 64.5)
        self.assertEqual(body["figures"][0]["layout"], "right")

        self.pub.refresh_from_db()
        self.question.refresh_from_db()
        self.assertEqual(self.pub.version, 1)
        self.assertEqual(self.pub.content_hash, "abc123def456")
        self.assertEqual(self.pub.content["figures"][0]["width_mm"], 64.5)
        self.assertEqual(self.pub.content["figures"][0]["layout"], "right")
        self.assertEqual(self.question.figures[0]["width_mm"], 64.5)
        self.assertEqual(self.question.figures[0]["layout"], "right")

    def test_ai_actor_cannot_mutate_published_figure_display(self):
        resp = self.client.post(
            f"/api/library/{self.pub.id}/figure-display",
            data=json.dumps({"figures": [{"index": 0, "width_mm": 50}]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
            HTTP_X_QB_ACTOR="agent",
        )
        self.assertEqual(resp.status_code, 409)
        self.pub.refresh_from_db()
        self.assertNotIn("width_mm", self.pub.content["figures"][0])

    def test_single_row_option_layout_and_five_options(self):
        cleaned = _print_options(
            {"option_layout": "single_row", "option_overrides": {str(self.pub.id): "single_row"}},
            ids=[str(self.pub.id)],
        )
        self.assertEqual(cleaned["option_layout"], "single_row")
        self.assertEqual(cleaned["option_overrides"][str(self.pub.id)], "single_row")

        item = {
            "id": str(self.pub.id),
            "content": {"options": {"A": "1", "B": "2", "C": "3", "D": "4", "E": "5"}},
            "images": [],
            "fields": {},
        }
        cols = _option_columns(item, {"option_layout": "auto", "font_size": 10.5}, text_width_mm=178.0)
        self.assertEqual(cols, 5)

        cols_single = _option_columns(item, {"option_layout": "single_row", "font_size": 10.5}, text_width_mm=178.0)
        self.assertEqual(cols_single, 5)
