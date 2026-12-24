"""整页直出 fast-intake 的 CLI 与 MCP 单元测试（FakeClient，不连真实后端）。"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tiyouju  # noqa: E402
import tiyouju_cli  # noqa: E402
from tiyouju import fast_intake  # noqa: E402
from tiyouju.core import EXIT_NEEDS_USER, CliError  # noqa: E402

PAPER_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
TOKEN = "secret-token-value"


def _question(qid: int, number: int, state: str = "yellow", flags: list[str] | None = None) -> dict:
    return {
        "id": qid,
        "number": number,
        "state": state,
        "stem": f"第 {number} 题题干",
        "options": {"A": "1", "B": "2"},
        "regions": [],
        "flags": flags or [],
        "body_mode": "text",
    }


def _fast_report(number: int = 1) -> dict:
    return {
        "fast": {
            "strategy": "block_guided",
            "flagged": [{"number": number, "flags": ["选项 B 可能读错"]}],
            "reread": [{"number": number, "ok": True, "result": "same"}],
            "reread_limit": 6,
            "pages": {"0": {"strategy": "block_guided"}},
        },
        "count": 3,
    }


class _FastClient:
    def __init__(
        self,
        *,
        config: dict | None = None,
        mineru: bool = False,
        pages: int = 2,
        job: dict | None = None,
        questions: list[dict] | None = None,
        running_polls: int = 0,
        fail_message: str | None = None,
    ):
        self.agent = "TestAgent"
        self.config = config or {
            "config": {
                "ready": True,
                "provider": "minimax",
                "model": "MiniMax-M3",
                "vision": True,
                "token": TOKEN,
                "key_configured": True,
                "verified": True,
            },
            "max_pages": 40,
        }
        self.mineru = mineru
        self.pages = pages
        self.questions = (
            questions
            if questions is not None
            else [_question(1, 1, "yellow", ["选项 B 可能读错"]), _question(2, 2, "green"), _question(3, 3, "green")]
        )
        self.running_polls = running_polls
        self.fail_message = fail_message
        self.job = dict(job) if job else None
        self.count = 0 if self.job is None else int(self.job.pop("_count", 0))
        self.uploads: list[tuple[list[Path], dict]] = []
        self.posts: list[tuple[str, dict]] = []
        self.agent_gets = 0
        self._polls_left = running_polls
        self.paper = {
            "id": PAPER_ID,
            "name": "2026 期中测试",
            "status": "ready",
            "status_label": "已就绪",
            "material_type": "exam",
            "created_at": "2026-12-24T00:00:00",
            "counts": {"total": 3, "approved": 0, "published": 0, "yellow": 3, "red": 0},
            "processing_plan": {"schema": 1, "scan_only": True},
            "notes": [],
        }

    def _state(self) -> dict:
        return {
            "job": dict(self.job) if self.job else None,
            "pages": self.pages,
            "status": "ready",
            "name": self.paper["name"],
            "kind": "exam",
            "count": self.count,
            "archived": False,
            "has_text": False,
            "status_label": "已就绪",
        }

    def get(self, path: str, timeout: int = 30):
        if path == "/api/intake-agent":
            return self.config
        if path == "/api/status":
            return {"mineru": self.mineru}
        if path == "/api/papers":
            return {"papers": [self.paper]}
        if path == f"/api/papers/{PAPER_ID}":
            return {"paper": self.paper, "questions": self.questions}
        if path == f"/api/papers/{PAPER_ID}/intake-agent":
            self.agent_gets += 1
            if self.job and self.job.get("state") == "running":
                if self._polls_left > 0:
                    self._polls_left -= 1
                elif self.fail_message:
                    self.job["state"] = "failed"
                    self.job["message"] = self.fail_message
                else:
                    self.job["state"] = "done"
                    self.job["progress"] = self.pages
                    self.job["report"] = _fast_report()
                    self.count = len(self.questions)
            return self._state()
        raise AssertionError(f"unexpected GET {path}")

    def post(self, path: str, body: dict, timeout: int = 30):
        self.posts.append((path, dict(body)))
        if path == f"/api/papers/{PAPER_ID}/intake-agent":
            action = body.get("action")
            if action == "resume":
                self.job = {**(self.job or {}), "state": "running", "progress": 0, "message": "继续"}
            else:
                self.job = {
                    "run": "run-1",
                    "state": "running",
                    "mode": "fast",
                    "model": "MiniMax-M3",
                    "calls": 0,
                    "budget": body.get("budget"),
                    "progress": 0,
                    "report": {},
                    "message": "开始整页直出",
                    "updated_at": "2026-12-24T00:00:01",
                }
            self._polls_left = self.running_polls
            return self._state()
        raise AssertionError(f"unexpected POST {path}")

    def upload(self, files: list[Path], parameters: dict):
        self.uploads.append((files, dict(parameters)))
        return {"paper": self.paper, "duplicate": False}


class FastIntakeCliMcpTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.pdf = Path(temp.name) / "卷子.pdf"
        self.pdf.write_bytes(b"%PDF-1.4\n")

    def _args(self, *argv: str):
        return tiyouju_cli.build_parser().parse_args(["fast-intake", *argv, "--json"])

    def test_core_profile_exposes_fast_intake_paper(self):
        self.assertIn("fast_intake_paper", tiyouju.MCP_CORE_TOOL_NAMES)
        names = [tool[0] for tool in tiyouju.mcp.MCP_TOOLS]
        self.assertEqual(names.count("fast_intake_paper"), 1)
        tool = next(tool for tool in tiyouju.mcp.MCP_TOOLS if tool[0] == "fast_intake_paper")
        self.assertIn("paths", tool[2]["properties"])
        self.assertIn("paper", tool[2]["properties"])
        self.assertIn("allow_cloud", tool[2]["properties"])
        self.assertIn("strategy", tool[2]["properties"])
        self.assertEqual(
            len([name for name in names if name in tiyouju.MCP_CORE_TOOL_NAMES]), len(tiyouju.MCP_CORE_TOOL_NAMES)
        )

    def test_cli_uploads_scan_only_starts_fast_and_returns_review_cards(self):
        client = _FastClient()
        result = tiyouju_cli.cmd_fast_intake(client, self._args(str(self.pdf), "--allow-cloud"))
        self.assertEqual(len(client.uploads), 1)
        files, params = client.uploads[0]
        self.assertEqual([path.name for path in files], ["卷子.pdf"])
        self.assertEqual(params["material_type"], "exam")
        self.assertEqual(params["parse_mode"], "native")
        self.assertEqual(params["scan_only"], "1")
        self.assertEqual(params["allow_cloud"], "1")
        self.assertNotIn("cut_only", params)
        self.assertEqual(len(client.posts), 1)
        path, body = client.posts[0]
        self.assertEqual(path, f"/api/papers/{PAPER_ID}/intake-agent")
        self.assertEqual(body["action"], "start")
        self.assertEqual(body["mode"], "fast")
        self.assertTrue(body["allow_cloud"])
        self.assertEqual(body["token"], TOKEN)
        self.assertEqual(body["budget"], 12)
        self.assertTrue(result["done"])
        self.assertEqual(result["fast"]["strategy"], "block_guided")
        self.assertEqual(result["fast"]["flagged"][0]["number"], 1)
        self.assertEqual(result["todo_numbers"], [1])
        self.assertEqual(result["summary"]["total"], 3)
        self.assertIsInstance(result["elapsed_seconds"], float)
        self.assertNotIn(TOKEN, json.dumps(result, ensure_ascii=False))
        text = tiyouju_cli.show_fast_intake(result)
        self.assertIn("整页直出完成", text)
        self.assertIn("块引导", text)
        self.assertIn("第 1 题", text)
        self.assertIn("未自动通过或入库", text)
        self.assertIn("用时约", text)

    def test_auto_parse_mode_prefers_mineru_when_available_without_cli_double_wait(self):
        client = _FastClient(mineru=True)
        detail_gets = 0
        orig_get = client.get

        def tracking_get(path: str, timeout: int = 30):
            nonlocal detail_gets
            if path == f"/api/papers/{PAPER_ID}":
                detail_gets += 1
            return orig_get(path, timeout)

        client.get = tracking_get  # type: ignore[method-assign]
        result = tiyouju_cli.cmd_fast_intake(client, self._args(str(self.pdf), "--allow-cloud", "--parse-mode", "auto"))
        self.assertTrue(result["done"])
        self.assertEqual(client.uploads[0][1]["parse_mode"], "mineru")
        # Only one GET /api/papers/{id} happens inside cmd_cards AFTER completion — no pre-start wait loop.
        self.assertEqual(detail_gets, 1)
        self.assertEqual(client.posts[0][1]["fast_strategy"], "block_guided")
        self.assertEqual(result["upload"]["strategy"], "block_guided")

    def test_strategy_vision_then_snap_and_mineru_native_resolution(self):
        # auto + vision_then_snap -> uploads mineru (when available), starts vision_then_snap immediately.
        client = _FastClient(mineru=True)
        result = tiyouju_cli.cmd_fast_intake(
            client, self._args(str(self.pdf), "--allow-cloud", "--strategy", "vision_then_snap")
        )
        self.assertTrue(result["done"])
        self.assertEqual(client.uploads[0][1]["parse_mode"], "mineru")
        self.assertEqual(client.posts[0][1]["fast_strategy"], "vision_then_snap")
        self.assertEqual(result["upload"]["strategy"], "vision_then_snap")

        # Explicit --parse-mode mineru defaults to block_guided baseline.
        mineru_client = _FastClient(mineru=True)
        tiyouju_cli.cmd_fast_intake(mineru_client, self._args(str(self.pdf), "--allow-cloud", "--parse-mode", "mineru"))
        self.assertEqual(mineru_client.uploads[0][1]["parse_mode"], "mineru")
        self.assertEqual(mineru_client.posts[0][1]["fast_strategy"], "block_guided")

        # show_fast_intake formats vision_then_snap clearly.
        snap_result = dict(result, fast={**result["fast"], "strategy": "vision_then_snap"})
        self.assertIn("纯视觉+本地块校准", tiyouju_cli.show_fast_intake(snap_result))

    def test_missing_allow_cloud_stops_before_any_network_or_upload(self):
        client = _FastClient()
        with self.assertRaises(CliError) as caught:
            tiyouju_cli.cmd_fast_intake(client, self._args(str(self.pdf)))
        self.assertEqual(caught.exception.code, EXIT_NEEDS_USER)
        self.assertIn("--allow-cloud", str(caught.exception))
        self.assertEqual(client.uploads, [])
        self.assertEqual(client.posts, [])

    def test_vision_model_is_required(self):
        bad = _FastClient(config={"config": {"ready": True, "vision": False, "token": TOKEN}, "max_pages": 40})
        with self.assertRaises(CliError) as caught:
            tiyouju_cli.cmd_fast_intake(bad, self._args(str(self.pdf), "--allow-cloud"))
        self.assertEqual(caught.exception.code, EXIT_NEEDS_USER)
        self.assertIn("看图", str(caught.exception))
        self.assertEqual(bad.uploads, [])

    def test_paused_fast_job_resumes_and_other_mode_is_not_overwritten(self):
        client = _FastClient(
            pages=4,
            job={
                "run": "run-old",
                "state": "paused",
                "mode": "fast",
                "calls": 5,
                "budget": 8,
                "progress": 1,
                "report": {},
            },
        )
        result = tiyouju_cli.cmd_fast_intake(client, self._args("--paper", PAPER_ID, "--allow-cloud"))
        self.assertTrue(result["done"])
        self.assertEqual(len(client.posts), 1)
        body = client.posts[0][1]
        self.assertEqual(body["action"], "resume")
        self.assertEqual(body["run"], "run-old")
        self.assertEqual(body["budget"], 13)

        other = _FastClient(
            job={
                "run": "run-cut",
                "state": "paused",
                "mode": "cut_only",
                "calls": 1,
                "budget": 8,
                "progress": 1,
                "report": {},
            }
        )
        with self.assertRaises(CliError) as caught:
            tiyouju_cli.cmd_fast_intake(other, self._args("--paper", PAPER_ID, "--allow-cloud"))
        self.assertEqual(caught.exception.code, EXIT_NEEDS_USER)
        self.assertIn("其它录题任务", str(caught.exception))
        self.assertEqual(other.posts, [])

    def test_failed_job_reports_retry_command_and_keeps_paper(self):
        client = _FastClient(fail_message="模型额度不足")
        with self.assertRaises(CliError) as caught:
            tiyouju_cli.cmd_fast_intake(client, self._args(str(self.pdf), "--allow-cloud"))
        self.assertIn("模型额度不足", str(caught.exception))
        self.assertIn("--budget", str(caught.exception))
        self.assertIn("--paper", str(caught.exception))
        self.assertEqual(caught.exception.details["paper_id"], PAPER_ID)

    def test_paused_result_is_not_done_and_can_be_polled_again(self):
        client = _FastClient(
            job={
                "run": "run-p",
                "state": "paused",
                "mode": "fast",
                "calls": 1,
                "budget": 12,
                "progress": 1,
                "report": {},
                "message": "等待续跑",
            }
        )
        # paused fast 会先自动 resume；这里模拟 POST 后再次进入 paused（轮询拿到 paused）。
        client.post = lambda path, body, timeout=30: client._state()  # type: ignore[method-assign]
        result = tiyouju_cli.cmd_fast_intake(client, self._args("--paper", PAPER_ID, "--allow-cloud", "--timeout", "5"))
        self.assertFalse(result["done"])
        self.assertEqual(result["stage"], "paused")
        self.assertIn("--paper", result["next"]["wait"])
        self.assertIn("尚未结束", tiyouju_cli.show_fast_intake(result))

    def test_existing_done_paper_returns_cards_without_restarting(self):
        client = _FastClient(
            job={
                "run": "run-done",
                "state": "done",
                "mode": "fast",
                "calls": 4,
                "budget": 12,
                "progress": 2,
                "report": _fast_report(),
                "_count": 3,
            }
        )
        result = tiyouju_cli.cmd_fast_intake(client, self._args("--paper", PAPER_ID, "--allow-cloud"))
        self.assertTrue(result["done"])
        self.assertEqual(client.posts, [])
        self.assertEqual(result["summary"]["total"], 3)

    def test_mcp_fast_intake_paper_dispatches_and_requires_explicit_cloud_consent(self):
        client = _FastClient(mineru=True)
        result, images = tiyouju.mcp_call(
            client, "fast_intake_paper", {"paths": [str(self.pdf)], "allow_cloud": True, "strategy": "vision_then_snap"}
        )
        self.assertEqual(images, [])
        self.assertTrue(result["done"])
        self.assertEqual(client.posts[0][1]["mode"], "fast")
        self.assertEqual(client.posts[0][1]["fast_strategy"], "vision_then_snap")
        with self.assertRaises(CliError) as caught:
            tiyouju.mcp_call(client, "fast_intake_paper", {"paths": [str(self.pdf)]})
        self.assertEqual(caught.exception.code, EXIT_NEEDS_USER)

    def test_cli_waits_for_delayed_pages_after_upload(self):
        client = _FastClient(mineru=True, pages=4)
        orig_get = client.get
        prep_polls = 0

        def delayed_pages_get(path: str, timeout: int = 30):
            nonlocal prep_polls
            if path == f"/api/papers/{PAPER_ID}/intake-agent" and client.job is None:
                prep_polls += 1
                state = orig_get(path, timeout)
                if prep_polls <= 2:
                    state["pages"] = 0
                    state["status"] = "queued" if prep_polls == 1 else "parsing"
                else:
                    state["pages"] = 4
                    state["status"] = "parsing"
                return state
            return orig_get(path, timeout)

        client.get = delayed_pages_get  # type: ignore[method-assign]
        with mock.patch.object(fast_intake.time, "sleep") as sleep_mock:
            result = tiyouju_cli.cmd_fast_intake(
                client,
                self._args(str(self.pdf), "--allow-cloud", "--parse-mode", "auto", "--strategy", "vision_then_snap"),
            )
        self.assertTrue(result["done"])
        self.assertEqual(prep_polls, 3)
        self.assertEqual(sleep_mock.call_count, 2)
        self.assertEqual(client.posts[0][1]["fast_strategy"], "vision_then_snap")

        empty_client = _FastClient(pages=0)
        with mock.patch.object(fast_intake.time, "sleep") as sleep_empty:
            with self.assertRaises(CliError) as caught:
                tiyouju_cli.cmd_fast_intake(empty_client, self._args(str(self.pdf), "--allow-cloud"))
        self.assertIn("没有可处理的页面", str(caught.exception))
        sleep_empty.assert_not_called()

    def test_assistant_vision_routing_and_cut_snap_blocks_cli_mcp(self):
        # MCP instructions & core instructions must prioritize assistant-eyes direct cut
        # for <=8-page papers to save the user's app API quota, routing >8-page/background to fast_intake_paper.
        self.assertIn("cut_questions", tiyouju.mcp.CORE_INSTRUCTIONS)
        self.assertIn("snap_blocks=true", tiyouju.mcp.CORE_INSTRUCTIONS)
        self.assertIn("≤8 页", tiyouju.mcp.CORE_INSTRUCTIONS)
        self.assertIn("第 1 顺位", tiyouju.mcp.MCP_INSTRUCTIONS)
        self.assertIn("第 2 顺位", tiyouju.mcp.MCP_INSTRUCTIONS)
        self.assertIn("snap_blocks=true", tiyouju.mcp.MCP_INSTRUCTIONS)
        self.assertLess(
            tiyouju.mcp.MCP_INSTRUCTIONS.index("cut_questions"), tiyouju.mcp.MCP_INSTRUCTIONS.index("fast_intake_paper")
        )
        cut_tool = next(tool for tool in tiyouju.mcp.MCP_TOOLS if tool[0] == "cut_questions")
        self.assertIn("snap_blocks", cut_tool[2]["properties"])

        captured: list[tuple[str, dict]] = []

        class _CutClient:
            agent = "豆包"

            def get(self, path: str, timeout: int = 30):
                if path == "/api/papers":
                    return {"papers": [{"id": PAPER_ID, "name": "test.pdf", "pages": [{"page_idx": 0}]}]}
                raise AssertionError(path)

            def post(self, path: str, body: dict | None = None, timeout: int = 30):
                captured.append((path, dict(body or {})))
                return {
                    "paper": {"id": PAPER_ID, "name": "test.pdf", "status": "ready", "pages": [{"page_idx": 0}]},
                    "layout_revision": 2,
                    "operation": {"id": 9, "after_snapshot": {"snapped_questions": 1}},
                    "created_ids": [101],
                    "replaced_ids": [],
                    "skipped_protected": [],
                    "questions": [{"id": 101, "number": 1, "stem": "hello"}],
                }

        client = _CutClient()
        mcp_res, _ = tiyouju.mcp_call(
            client,
            "cut_questions",
            {
                "paper": PAPER_ID,
                "snap_blocks": True,
                "questions": [{"regions": [{"page_idx": 0, "bbox": [50, 50, 900, 200]}], "stem": "hello"}],
            },
        )
        self.assertEqual(captured[-1][0], f"/api/papers/{PAPER_ID}/agent-cut")
        self.assertTrue(captured[-1][1]["snap_blocks"])
        self.assertEqual(mcp_res["snapped_questions"], 1)

        cli_args = tiyouju_cli.build_parser().parse_args(
            ["cut", PAPER_ID, "--region", "0:50,50,900,200", "--stem", "hello", "--snap-blocks", "--json"]
        )
        self.assertTrue(cli_args.snap_blocks)
        tiyouju_cli.cmd_cut(client, cli_args)
        self.assertTrue(captured[-1][1]["snap_blocks"])


if __name__ == "__main__":
    unittest.main()
