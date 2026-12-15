"""End-to-end tests for #90: CLI/MCP figure layout, readback, layout_check, batch + undo, and Word export parity."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from django.test import LiveServerTestCase, override_settings
from django.utils import timezone
from docx import Document
from docx.oxml.ns import qn
from PIL import Image, ImageDraw

from . import library, library_export
from .models import Paper, Question
from .pipeline import paper_dir

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("tiyouju_cli", ROOT / "tiyouju_cli.py")
cli = importlib.util.module_from_spec(_spec)
sys.modules.setdefault("tiyouju_cli", cli)
_spec.loader.exec_module(cli)


def run(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), mock.patch.object(cli, "configure_streams"):
        code = cli.main(list(argv))
    return code, out.getvalue(), err.getvalue()


def run_json(*argv: str):
    code, out, _err = run(*argv, "--json")
    return code, json.loads(out) if out.strip() else None


def mcp_call_tool(client: cli.Client, tool_name: str, arguments: dict) -> tuple[bool, dict]:
    reply = cli.mcp_handle(
        client,
        {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool_name, "arguments": arguments}},
    )
    res = reply["result"]
    text = res["content"][0]["text"]
    return bool(res.get("isError")), json.loads(text)


def first_picture_width_mm(docx_bytes: bytes) -> float | None:
    doc = Document(io.BytesIO(docx_bytes))
    for drawing in doc.element.body.iter(qn("w:drawing")):
        extent = next(drawing.iter(qn("wp:extent")), None)
        if extent is not None:
            return int(extent.get("cx")) / 36000.0
    return None


@override_settings(STATIC_URL="/static/")
class FigureLayoutCliMcpTests(LiveServerTestCase):
    host = "127.0.0.1"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        deadline = time.monotonic() + 20
        last_error: Exception | None = None
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f"{cls.live_server_url}/api/status", timeout=2) as reply:
                    if reply.status < 500:
                        return
            except urllib.error.HTTPError:
                return
            except Exception as error:  # noqa: BLE001
                last_error = error
            time.sleep(0.1)
        raise RuntimeError(f"本地测试服务器未能启动：{last_error}")

    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        override = override_settings(DATA_ROOT=self.temp / "data")
        override.enable()
        self.addCleanup(override.disable)
        env = mock.patch.dict(
            os.environ,
            {
                "TIYOUJU_URL": self.live_server_url,
                "TIYOUJU_AGENT": "豆包",
                "QB_MINERU_CONFIGURED": "1",
                "QB_MINIMAX_CONFIGURED": "1",
            },
        )
        env.start()
        self.addCleanup(env.stop)

        self.paper = Paper.objects.create(
            filename="几何专题卷.pdf",
            kind="pdf",
            sha256="c" * 64,
            source_path=str(self.temp / "geo.pdf"),
            render_path=str(self.temp / "geo.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        pages = paper_dir(self.paper) / "pages"
        pages.mkdir(parents=True)
        img = Image.new("RGB", (1000, 1000), "white")
        ImageDraw.Draw(img).rectangle((600, 200, 900, 440), outline="black", width=4)
        img.save(pages / "page_0.png")

        self.cand1 = {"page_idx": 0, "bbox": [600, 200, 900, 440]}
        self.cand2 = {"page_idx": 0, "bbox": [100, 500, 400, 740]}
        self.stem_text = (
            "如图3，已知直线 $y=kx+b$ 过点 $A(2,0)$ 与点 $B(0,4)$。\n"
            "求 △AOB 的面积。\n"
            "若点 $P$ 在线段 $AB$ 上运动，求 $OP$ 的最小值。"
        )
        self.q1 = Question.objects.create(
            paper=self.paper,
            number=1,
            question_type="free_response",
            state=Question.State.GREEN,
            stem=self.stem_text,
            regions=[{"page_idx": 0, "bbox": [40, 40, 960, 900]}],
            figure_candidates=[self.cand1, self.cand2],
        )

    def test_1_and_2_set_readback_and_idempotency(self):
        # 1) figures --use 1 --width 1=62mm --mode 1=wrap --align 1=right --after 1=... --number 1=图3
        code, res1 = run_json(
            "figures",
            "latest",
            "1",
            "--use",
            "1",
            "--width",
            "1=62mm",
            "--mode",
            "1=wrap",
            "--align",
            "1=right",
            "--after",
            "1=求 △AOB 的面积。",
            "--number",
            "1=图3",
        )
        self.assertEqual(code, 0, res1)
        self.assertTrue(res1["saved"])
        self.assertFalse(res1["unchanged"])

        # Readback via CLI figure_layout and MCP get_figure_layout
        code, readback = run_json("figure_layout", "latest", "1")
        self.assertEqual(code, 0, readback)
        self.assertEqual(readback["figures_count"], 1)
        fig = readback["figures"][0]
        self.assertEqual(fig["index"], 1)
        self.assertEqual(fig["slot"], "stem")
        self.assertEqual(fig["width_mm"], 62.0)
        self.assertEqual(fig["mode"], "wrap")
        self.assertEqual(fig["align"], "right")
        self.assertEqual(fig["anchor"], "求 △AOB 的面积。")
        self.assertTrue(fig["anchor_matched"])
        self.assertEqual(fig["number"], "图3")

        client = cli.Client(url=self.live_server_url, agent="豆包")
        is_err, mcp_readback = mcp_call_tool(client, "get_figure_layout", {"paper": "latest", "card": "1"})
        self.assertFalse(is_err)
        self.assertEqual(mcp_readback["figures"][0], fig)

        # 2) Repeat identical command -> idempotent (unchanged=True, updated_at untouched)
        self.q1.refresh_from_db()
        first_updated_at = self.q1.updated_at
        time.sleep(0.05)

        code2, res2 = run_json(
            "figures",
            "latest",
            "1",
            "--use",
            "1",
            "--width",
            "1=62mm",
            "--mode",
            "1=wrap",
            "--align",
            "1=right",
            "--after",
            "1=求 △AOB 的面积。",
            "--number",
            "1=图3",
        )
        self.assertEqual(code2, 0, res2)
        self.assertTrue(res2["unchanged"])
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.updated_at, first_updated_at)

    def test_3_out_of_range_width_rejects_without_silent_clamp(self):
        code, _ = run_json("figures", "latest", "1", "--use", "1", "--width", "1=62mm")
        self.assertEqual(code, 0)
        self.q1.refresh_from_db()
        before_figures = list(self.q1.figures)

        code_err, err = run_json("figures", "latest", "1", "--width", "1=300mm")
        self.assertNotEqual(code_err, 0)
        self.assertEqual(err.get("error_code"), "width_out_of_range")
        self.assertEqual(err.get("valid_range"), {"min_mm": 5.0, "max_mm": 178.0})

        self.q1.refresh_from_db()
        self.assertEqual(self.q1.figures, before_figures)

        # Same check via MCP set_figures
        client = cli.Client(url=self.live_server_url, agent="豆包")
        is_err, mcp_err = mcp_call_tool(
            client, "set_figures", {"paper": "latest", "card": "1", "widths": {"1": "300mm"}}
        )
        self.assertTrue(is_err)
        self.assertEqual(mcp_err.get("code"), "width_out_of_range")
        self.assertEqual(mcp_err.get("valid_range"), {"min_mm": 5.0, "max_mm": 178.0})

    def test_4_nonexistent_anchor_rejects_with_candidates(self):
        code, _ = run_json("figures", "latest", "1", "--use", "1", "--width", "1=60mm")
        self.assertEqual(code, 0)
        self.q1.refresh_from_db()
        before_figures = list(self.q1.figures)

        code_err, err = run_json("figures", "latest", "1", "--after", "1=这段文字题干里根本没有")
        self.assertNotEqual(code_err, 0)
        self.assertEqual(err.get("error_code"), "anchor_not_found")
        candidates = err.get("candidates") or []
        self.assertGreaterEqual(len(candidates), 1)
        self.assertLessEqual(len(candidates), 5)
        self.assertTrue(any("求 △AOB 的面积。" in c for c in candidates))

        self.q1.refresh_from_db()
        self.assertEqual(self.q1.figures, before_figures)

    def test_5_layout_check_detects_wrap_downgrade_and_recovers(self):
        # 139mm / 178mm = 78.1% -> triggers wrap_downgraded=True
        code, _ = run_json(
            "figures", "latest", "1", "--use", "1", "--width", "1=139mm", "--mode", "1=wrap", "--align", "1=right"
        )
        self.assertEqual(code, 0)

        code_chk, report = run_json("layout_check", "latest", "--cards", "1", "--paper", "a4", "--columns", "1")
        self.assertEqual(code_chk, 0, report)
        self.assertFalse(report["ok"])
        self.assertEqual(report["wrap_downgraded_count"], 1)
        item = report["items"][0]
        self.assertTrue(item["wrap_downgraded"])
        self.assertAlmostEqual(item["width_ratio"], 0.781, places=2)
        self.assertAlmostEqual(item["remaining_text_mm"], 39.0, places=1)
        self.assertIn("mode=block", item["suggestion"])

        # Follow suggestion: reduce width to 60mm -> wrap_downgraded flips to False
        code_fix, _ = run_json("figures", "latest", "1", "--width", "1=60mm")
        self.assertEqual(code_fix, 0)

        client = cli.Client(url=self.live_server_url, agent="豆包")
        is_err, report2 = mcp_call_tool(
            client, "check_layout", {"paper": "latest", "cards": ["1"], "paper_size": "a4", "columns": 1}
        )
        self.assertFalse(is_err)
        self.assertTrue(report2["ok"])
        self.assertFalse(report2["items"][0]["wrap_downgraded"])

    def test_6_a3_two_col_cross_column_wrap_rejected(self):
        code, _ = run_json("figures", "latest", "1", "--use", "1", "--width", "1=60mm")
        self.assertEqual(code, 0)

        code_err, err = run_json(
            "figures",
            "latest",
            "1",
            "--mode",
            "1=wrap",
            "--align",
            "1=right",
            "--span-columns",
            "1=true",
            "--paper-size",
            "a3",
            "--columns",
            "2",
        )
        self.assertNotEqual(code_err, 0)
        self.assertEqual(err.get("error_code"), "column_conflict")

        # Block mode IS allowed to span columns on A3 2-column
        code_ok, _ = run_json(
            "figures",
            "latest",
            "1",
            "--mode",
            "1=block",
            "--span-columns",
            "1=true",
            "--paper-size",
            "a3",
            "--columns",
            "2",
        )
        self.assertEqual(code_ok, 0)

    def test_7_batch_from_file_partial_isolation_and_layout_undo(self):
        # Create 10 cards with 1 figure each
        cards = [self.q1]
        self.q1.figures = [{**self.cand1, "slot": "stem", "source": "manual"}]
        self.q1.figure_review = {"status": "ok", "source": "human", "reason": "ok"}
        self.q1.save()
        for num in range(2, 11):
            q = Question.objects.create(
                paper=self.paper,
                number=num,
                question_type="free_response",
                state=Question.State.GREEN,
                stem=f"第 {num} 题题干，求图形面积。",
                regions=[{"page_idx": 0, "bbox": [40, 40, 960, 900]}],
                figures=[{**self.cand1, "slot": "stem", "source": "manual"}],
                figure_review={"status": "ok", "source": "human", "reason": "ok"},
            )
            cards.append(q)

        before_snapshots = {q.pk: list(q.figures) for q in cards}

        # 10 items: 9 valid, 1 invalid (width=300mm on card 5)
        items = []
        for num in range(1, 11):
            if num == 5:
                items.append({"card": str(num), "figures": [{"index": 1, "width": "300mm", "mode": "wrap"}]})
            else:
                items.append(
                    {"card": str(num), "figures": [{"index": 1, "width": "58mm", "mode": "wrap", "align": "right"}]}
                )
        batch_file = self.temp / "layout.json"
        batch_file.write_text(json.dumps({"items": items}, ensure_ascii=False), encoding="utf-8")

        code, res = run_json("figures", "latest", "--from-file", str(batch_file))
        self.assertEqual(code, 0, res)
        self.assertTrue(res["batch"])
        self.assertEqual(res["succeeded"], 9)
        self.assertEqual(res["failed"], 1)
        self.assertTrue(res["operation_id"])
        failed_entry = next(r for r in res["results"] if not r["ok"])
        self.assertEqual(failed_entry["card"], "5")
        self.assertEqual(failed_entry["code"], "width_out_of_range")

        # Verify 9 updated, card 5 untouched
        for q in cards:
            q.refresh_from_db()
            if q.number == 5:
                self.assertEqual(q.figures, before_snapshots[q.pk])
            else:
                self.assertEqual(q.figures[0]["width_mm"], 58.0)
                self.assertEqual(q.figures[0]["layout"], "right")

        # Undo entire batch via `tiyouju layout undo latest`
        code_undo, undo_res = run_json("layout", "undo", "latest")
        self.assertEqual(code_undo, 0, undo_res)
        self.assertIsNotNone(undo_res["operation"]["undone_at"])
        for q in cards:
            q.refresh_from_db()
            self.assertEqual(q.figures, before_snapshots[q.pk])

    def test_8_and_9_approval_and_hash_preserved_and_word_export_width_parity(self):
        # Use a plain-text stem (no $...$ needing browser KaTeX MathML) to verify real Word DOCX export end-to-end
        self.q1.stem = "如图3，已知直角三角形 AOB，求三角形 AOB 的面积。"
        self.q1.save(update_fields=["stem"])

        # Configure figure first, then approve (without publishing so AI can still tune layout on card)
        code, _ = run_json("figures", "latest", "1", "--use", "1", "--width", "1=50mm")
        self.assertEqual(code, 0)
        self.q1.refresh_from_db()
        library.approve(self.q1, now=timezone.now(), source="human", agent="")
        self.q1.save()
        self.q1.refresh_from_db()
        orig_hash = self.q1.approved_content_hash
        orig_stem = self.q1.stem
        self.assertTrue(self.q1.approved)

        # Pure layout edit: 62mm, block, center, number=图3 -> approval & content hash unchanged!
        code2, res2 = run_json(
            "figures",
            "latest",
            "1",
            "--width",
            "1=62mm",
            "--mode",
            "1=block",
            "--align",
            "1=center",
            "--number",
            "1=图3",
        )
        self.assertEqual(code2, 0, res2)
        self.q1.refresh_from_db()
        self.assertTrue(self.q1.approved)
        self.assertEqual(self.q1.approved_content_hash, orig_hash)
        self.assertEqual(library.approval_hash(self.q1), orig_hash)
        self.assertEqual(self.q1.stem, orig_stem)

        # Publish and export to Word -> picture width in DOCX equals 62mm (±1mm)
        pub, _ = library.publish(self.q1, queue_enrichment=False)
        stem_src = str((pub.content or {}).get("stem") or "")
        rendered_fields = {
            str(pub.pk): {
                "stem": {
                    "source": stem_src,
                    "blocks": [
                        {
                            "type": "text",
                            "start": 0,
                            "end": len(stem_src),
                            "segments": [{"type": "text", "start": 0, "end": len(stem_src)}],
                        }
                    ],
                },
                "answer": {"source": "", "blocks": []},
                "analysis": {"source": "", "blocks": []},
            }
        }
        docx_bytes, _filename, _mime, _count = library_export.export(
            {
                "ids": [str(pub.pk)],
                "title": "配图导出测试",
                "print_options": {"document": "questions"},
                "rendered_fields": rendered_fields,
            }
        )
        actual_mm = first_picture_width_mm(docx_bytes)
        self.assertIsNotNone(actual_mm)
        self.assertLessEqual(abs(actual_mm - 62.0), 1.0, f"expected ~62mm in DOCX, got {actual_mm:.2f}mm")
