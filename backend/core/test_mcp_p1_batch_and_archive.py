"""P1 MCP/CLI ergonomics unit tests: batch_fix_cards, --archive-only, and soft-scope metadata."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tiyouju  # noqa: E402
import tiyouju_cli  # noqa: E402


class _FakeClient:
    def __init__(self, paper: dict, questions: list[dict]):
        self.agent = "TestAgent"
        self.paper = paper
        self.questions = questions
        self.posts: list[tuple[str, dict]] = []
        self.uploads: list[tuple[list[Path], dict]] = []

    def get(self, path: str, timeout: int = 30):
        if path == "/api/papers":
            return {"papers": [self.paper]}
        if path == f"/api/papers/{self.paper['id']}":
            return {"paper": self.paper, "questions": self.questions}
        raise AssertionError(f"unexpected GET {path}")

    def post(self, path: str, body: dict, timeout: int = 30):
        self.posts.append((path, body))
        parts = path.strip("/").split("/")
        qid = int(parts[2])
        question = next(q for q in self.questions if q["id"] == qid)
        updated = dict(question)
        if path.endswith("/type"):
            updated["question_type"] = body["question_type"]
        elif path.endswith("/section"):
            updated["section"] = body["section"]
        elif path.endswith("/text"):
            updated["stem"] = body.get("stem", updated.get("stem", ""))
            updated["options"] = body.get("options", updated.get("options", {}))
            updated["question_type"] = body.get("question_type", updated.get("question_type"))
            updated["answer"] = body.get("answer", updated.get("answer", ""))
            updated["analysis"] = body.get("analysis", updated.get("analysis", ""))
            if "origin" in body:
                updated["origin"] = body["origin"]
            if "section" in body:
                updated["section"] = body["section"]
        elif path.endswith("/links"):
            updated["links"] = body.get("links", [])
        return {"question": updated}

    def upload(self, files: list[Path], parameters: dict):
        self.uploads.append((files, dict(parameters)))
        paper = {
            **self.paper,
            "processing_plan": {"schema": 1, "mode": parameters.get("parse_mode", "manual"), "archive_only": True},
        }
        return {"paper": paper, "duplicate": False}


def _sample_paper() -> dict:
    return {
        "id": "11111111-2222-3333-4444-555555555555",
        "name": "2026期中测试",
        "status": "ready",
        "status_label": "已就绪",
        "progress": 3,
        "total": 3,
        "approved": 1,
        "published": 1,
        "demo": False,
        "processing_plan": {"schema": 1, "mode": "manual"},
    }


def _sample_questions() -> list[dict]:
    return [
        {
            "id": 101,
            "number": 1,
            "question_type": "single_choice",
            "stem": "原题干1",
            "options": {"A": "1", "B": "2"},
            "answer": "A",
            "analysis": "",
            "origin": "",
            "state": "yellow",
            "approved_by": "",
            "publication": None,
            "figures": [],
            "regions": [{"page_idx": 0, "bbox": [0, 0, 100, 100]}],
        },
        {
            "id": 102,
            "number": 2,
            "question_type": "fill_blank",
            "stem": "已入库题干2",
            "options": {},
            "answer": "42",
            "analysis": "",
            "origin": "",
            "state": "green",
            "approved": True,
            "approved_by": "human",
            "publication": {"id": "pub-uuid-2", "short_code": "Q-12345678"},
            "figures": [],
            "regions": [{"page_idx": 0, "bbox": [0, 100, 100, 200]}],
        },
        {
            "id": 103,
            "number": 3,
            "question_type": "unknown",
            "stem": "人工通过草稿3",
            "options": {},
            "answer": "",
            "analysis": "",
            "origin": "",
            "state": "green",
            "approved": True,
            "approved_by": "human",
            "publication": None,
            "figures": [],
            "regions": [{"page_idx": 0, "bbox": [0, 200, 100, 300]}],
        },
        {
            "id": 104,
            "number": 4,
            "question_type": "unknown",
            "stem": "待定题型草稿4",
            "options": {},
            "answer": "",
            "analysis": "",
            "origin": "",
            "state": "yellow",
            "approved_by": "",
            "publication": None,
            "figures": [],
            "regions": [{"page_idx": 0, "bbox": [0, 300, 100, 400]}],
        },
    ]


class McpP1BatchAndArchiveTests(unittest.TestCase):
    def test_batch_fix_cards_is_exposed_in_core_profile(self):
        self.assertIn("batch_fix_cards", tiyouju.MCP_CORE_TOOL_NAMES)
        reply = tiyouju.mcp_handle(
            _FakeClient(_sample_paper(), []), {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, profile="core"
        )
        names = {tool["name"] for tool in reply["result"]["tools"]}
        self.assertIn("batch_fix_cards", names)
        self.assertEqual(len(names), len(tiyouju.MCP_CORE_TOOL_NAMES))

    def test_batch_fix_cards_updates_drafts_and_refuses_published_and_human_cards_per_item(self):
        client = _FakeClient(_sample_paper(), _sample_questions())
        result, images = tiyouju.mcp_call(
            client,
            "batch_fix_cards",
            {
                "paper": "11111111",
                "items": [
                    {"card": "1", "stem": "修正后题干1", "options": {"B": "20", "A": ""}, "origin": "2026期中"},
                    {"card": "2", "stem": "企图篡改已入库题"},
                    {"card": "3", "stem": "未授权改人工通过题"},
                    {"card": "4", "type": "free_response"},
                ],
            },
        )
        self.assertEqual(images, [])
        self.assertEqual(result["total"], 4)
        self.assertEqual(result["updated_count"], 2)
        self.assertEqual(result["failed_count"], 2)
        self.assertEqual(result["skipped_published_count"], 1)

        # Published card (102) and human-approved draft card (103) were never posted to.
        posted_paths = [path for path, _ in client.posts]
        self.assertEqual(posted_paths, ["/api/questions/101/text", "/api/questions/104/type"])
        self.assertEqual(client.posts[0][1]["stem"], "修正后题干1")
        self.assertEqual(client.posts[0][1]["options"], {"B": "20"})
        self.assertEqual(client.posts[0][1]["origin"], "2026期中")

        failed_by_card = {item["card"]: item for item in result["failed"]}
        self.assertEqual(failed_by_card["2"]["code"], "published_card_readonly")
        self.assertIn("propose_question_change", failed_by_card["2"]["error"])
        self.assertIn("人工通过", failed_by_card["3"]["error"])

    def test_batch_fix_cli_reads_json_file_and_formats_summary(self):
        client = _FakeClient(_sample_paper(), _sample_questions())
        with tempfile.TemporaryDirectory() as tmp:
            payload_file = Path(tmp) / "fixes.json"
            payload_file.write_text(
                json.dumps({"items": [{"card": "4", "type": "fill_blank"}, {"card": "2", "stem": "x"}]}),
                encoding="utf-8",
            )
            parser = tiyouju_cli.build_parser()
            args = parser.parse_args(["batch-fix", "11111111", "--file", str(payload_file), "--json"])
            result = tiyouju.cmd_batch_fix(client, args)
            self.assertEqual(result["updated_count"], 1)
            self.assertEqual(result["skipped_published_count"], 1)
            summary_text = tiyouju.show_batch_fix(result)
            self.assertIn("成功 1 条", summary_text)
            self.assertIn("已入库跳过 1 条", summary_text)

    def test_upload_archive_only_routes_to_manual_without_cloud_or_cut_queue(self):
        client = _FakeClient(_sample_paper(), [])
        with tempfile.TemporaryDirectory() as tmp:
            pdf = Path(tmp) / "archive.pdf"
            pdf.write_bytes(b"%PDF-1.4\n")
            result, _ = tiyouju.mcp_call(client, "upload_paper", {"paths": [str(pdf)], "archive_only": True})
            self.assertTrue(result["archive_only"])
            self.assertEqual(len(client.uploads), 1)
            _, params = client.uploads[0]
            self.assertEqual(params["parse_mode"], "manual")
            self.assertEqual(params["allow_cloud"], "0")
            self.assertEqual(params["archive_only"], "1")
            self.assertNotIn("cut_only", params)
            self.assertNotIn("scan_only", params)
            rendered = tiyouju.show_upload(result)
            self.assertIn("仅收档", rendered)

            # Reject conflicting flags with archive_only
            for bad_args in (
                {"paths": [str(pdf)], "archive_only": True, "parse_mode": "mineru"},
                {"paths": [str(pdf)], "archive_only": True, "cut_only": True},
                {"paths": [str(pdf)], "archive_only": True, "scan_only": True},
                {"paths": [str(pdf)], "archive_only": True, "allow_cloud": True},
            ):
                with self.assertRaises(tiyouju.CliError):
                    tiyouju.mcp_call(client, "upload_paper", bad_args)


if __name__ == "__main__":
    unittest.main()
