"""Figure boxes from the model overview get snapped to real ink."""

from django.test import SimpleTestCase
from PIL import Image, ImageDraw

from .intake_geometry import refine_page


def _page():
    image = Image.new("RGB", (2000, 1400), "white")
    draw = ImageDraw.Draw(image)
    # Text lines above the figure.
    for top in (120, 170, 220):
        draw.rectangle([200, top, 1500, top + 18], fill="black")
    # A triangle figure below the text.
    draw.polygon([(700, 520), (1100, 520), (900, 860)], outline="black", width=6)
    draw.line([(700, 520), (900, 860)], fill="black", width=6)
    draw.line([(1100, 520), (900, 860)], fill="black", width=6)
    return image


class RefineFigureTests(SimpleTestCase):
    def test_shifted_figure_box_snaps_to_the_drawing(self):
        image = _page()
        # Predicted box is shifted right/down and too small — the usual
        # overview-estimate error.  True drawing spans x 700-1100, y 520-860
        # on a 2000x1400 page -> normalised [350, 371, 550, 614].
        card = {
            "number": 1,
            "stem": "题干",
            "regions": [{"page_idx": 0, "bbox": [80, 60, 920, 700]}],
            "figures": [{"slot": "stem", "page_idx": 0, "bbox": [400, 420, 560, 580]}],
        }
        notes = refine_page(image, [card], 0)
        fig = card["figures"][0]["bbox"]
        self.assertLess(abs(fig[0] - 350), 25)
        self.assertLess(abs(fig[1] - 371), 25)
        self.assertLess(abs(fig[2] - 550), 25)
        self.assertLess(abs(fig[3] - 614), 25)
        self.assertTrue(any("配图框已" in note for note in notes))

    def test_figure_far_from_any_ink_keeps_prediction(self):
        image = _page()
        card = {
            "number": 1,
            "stem": "题干",
            "regions": [{"page_idx": 0, "bbox": [80, 60, 920, 700]}],
            "figures": [{"slot": "stem", "page_idx": 0, "bbox": [60, 900, 200, 980]}],
        }
        refine_page(image, [card], 0)
        self.assertEqual(card["figures"][0]["bbox"], [60, 900, 200, 980])
