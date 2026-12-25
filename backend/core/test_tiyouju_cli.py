"""tiyouju (the command line and MCP server for AI assistants) against a live app."""

from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

import pymupdf as fitz
from django.test import LiveServerTestCase, SimpleTestCase, override_settings
from PIL import Image, ImageDraw

from . import provider_catalog
from .models import Paper, PublishedQuestion, Question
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
    code, out, err = run(*argv, "--json")
    return code, json.loads(out) if out.strip() else None


# The app has no static files; Django's live server still wants a STATIC_URL.
@override_settings(STATIC_URL="/static/")
class TiyoujuCliTests(LiveServerTestCase):
    # Match the app's IPv4-only listener. On Windows, localhost may try ::1
    # for a full connection timeout before falling back on every CLI request.
    host = "127.0.0.1"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        # 机器忙的时候（比如同时在建安装包），LiveServerTestCase 偶尔还没绑定端口
        # 就开始跑第一个用例，整批测试就败在「连不上题有据」上 —— 单跑又是通的。
        # 先探到端口真的应答再放行。
        deadline = time.monotonic() + 20
        last_error: Exception | None = None
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f"{cls.live_server_url}/api/status", timeout=2) as reply:
                    if reply.status < 500:
                        return
            except urllib.error.HTTPError:
                return  # 端口已经应答（哪怕是 4xx 权限拦截）就算起来了
            except Exception as error:  # noqa: BLE001 - 还在启动，继续等
                last_error = error
            time.sleep(0.1)
        raise RuntimeError(f"本地测试服务器 20 秒内没有起来：{last_error}")

    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        override = override_settings(DATA_ROOT=self.temp / "data")
        override.enable()
        self.addCleanup(override.disable)
        environment = mock.patch.dict(
            os.environ,
            {
                "TIYOUJU_URL": self.live_server_url,
                "TIYOUJU_AGENT": "",
                "QB_MINERU_CONFIGURED": "1",
                "QB_MINIMAX_CONFIGURED": "1",
            },
        )
        environment.start()
        self.addCleanup(environment.stop)
        self.paper = Paper.objects.create(
            filename="期中卷.pdf",
            kind="pdf",
            sha256="b" * 64,
            source_path=str(self.temp / "s.pdf"),
            render_path=str(self.temp / "s.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        pages = paper_dir(self.paper) / "pages"
        pages.mkdir(parents=True)
        image = Image.new("RGB", (1000, 1000), "white")
        ImageDraw.Draw(image).rectangle((600, 300, 900, 600), outline="black", width=4)
        image.save(pages / "page_0.png")
        candidate = {"page_idx": 0, "bbox": [600, 300, 900, 600]}
        self.q1 = Question.objects.create(
            paper=self.paper,
            number=1,
            question_type="single_choice",
            state=Question.State.GREEN,
            stem="计算 $1+1$。",
            options={"A": "1", "B": "2"},
            regions=[{"page_idx": 0, "bbox": [50, 50, 950, 250]}],
        )
        self.q2 = Question.objects.create(
            paper=self.paper,
            number=2,
            question_type="free_response",
            state=Question.State.YELLOW,
            stem="如图，求 $x$。",
            flags=["两次识读不一致，请核对题面中标黄的位置"],
            regions=[{"page_idx": 0, "bbox": [50, 260, 950, 700]}],
            figure_candidates=[candidate],
            read_a={"stem": "如图，求 $x$。"},
            read_b={"stem": "如图，求 $y$。"},
        )
        self.q3 = Question.objects.create(
            paper=self.paper,
            number=3,
            question_type="fill_blank",
            state=Question.State.GREEN,
            stem="$2+2=$____。",
            regions=[{"page_idx": 0, "bbox": [50, 710, 950, 900]}],
        )

    def test_status_papers_and_card_lists(self):
        code, status = run_json("status")
        self.assertEqual(code, 0)
        self.assertTrue(status["running"])
        self.assertTrue(status["keys"]["mineru"])
        code, items = run_json("papers")
        self.assertEqual([item["name"] for item in items], ["期中卷.pdf"])
        for ref in (str(self.paper.pk)[:8], "期中", "latest"):
            code, cards = run_json("cards", ref, "--filter", "todo")
            self.assertEqual(code, 0, cards)
            self.assertEqual([card["number"] for card in cards["cards"]], [2])
        self.assertTrue(any("两次识读不一致" in issue for issue in cards["cards"][0]["issues"]))
        self.assertTrue(any(issue.startswith("可能漏图") for issue in cards["cards"][0]["issues"]))
        code, text, _err = run("cards", "期中")
        self.assertIn("第 2 题", text)
        code, missing = run_json("cards", "没有这份")
        self.assertEqual(code, 1)
        self.assertIn("找不到试卷", missing["error"])

    def test_provider_check_reports_each_service_and_exits_when_one_fails(self):
        # 设置页「保存并测试」的后端路径搬到了命令行：一次一个，或 --all 全测。
        # 这里把真正的网络探测换掉，只验证命令怎么走、怎么报、退出码对不对。
        from . import reader_test
        from .test_free_providers import keys

        seen: list[str] = []

        def fake(service):
            seen.append(service)
            if service == "minimax":
                return {"ok": True, "model": "MiniMax-M3", "message": "连接正常"}
            return {"ok": False, "model": "Qwen/Qwen4-35B-A3B", "message": "这家服务商拒绝了这次请求"}

        with mock.patch.object(reader_test, "test_reading_connection", side_effect=fake):
            code, good = run_json("provider-check", "minimax")
            self.assertEqual(code, 0, good)
            self.assertTrue(good["ok"])
            self.assertEqual(good["results"][0]["service"], "minimax")
            self.assertEqual(good["results"][0]["model"], "MiniMax-M3")

            code, bad = run_json("provider-check", "modelscope")
            self.assertEqual(code, 3, bad)  # EXIT_NEEDS_USER：要使用者改配置
            self.assertFalse(bad["ok"])
            self.assertIn("拒绝了这次请求", bad["results"][0]["message"])

            with keys(minimax=1, opencode_go=1):
                code, all_results = run_json("provider-check", "--all")
            self.assertEqual(code, 3, all_results)
            self.assertEqual([row["service"] for row in all_results["results"]], ["minimax", "opencode_go"])

        self.assertEqual(seen, ["minimax", "modelscope", "minimax", "opencode_go"])

    def test_cards_summary_option(self):
        code, cards = run_json("cards", "期中", "--summary")
        self.assertEqual(code, 0)
        self.assertEqual(cards["cards"], [])
        self.assertIn("summary", cards)
        summary = cards["summary"]
        self.assertEqual(summary["total"], 3)
        self.assertEqual(summary["approved"], 0)
        self.assertEqual(summary["todo"], 1)
        self.assertEqual(summary["green"], 2)
        code, text, _err = run("cards", "期中", "--summary")
        self.assertEqual(code, 0)
        self.assertIn("审核状态：已通过 0", text)
        self.assertIn("待核对 1", text)
        self.assertIn("就绪绿卡 2", text)
        self.assertNotIn("第 2 题", text)

    def test_show_saves_the_crop_and_numbered_candidates(self):
        out = self.temp / "images"
        code, card = run_json("show", "期中", "2", "--out", str(out))
        self.assertEqual(code, 0, card)
        self.assertEqual(card["candidates"][0]["number"], 1)
        self.assertEqual(card["candidates"][0]["key"], "0:600,300,900,600")
        self.assertEqual(Image.open(card["images"]["crop"]).size, (900, 440))
        self.assertTrue(Path(card["images"]["candidates"]).is_file())
        self.assertEqual(set(card["readings"]), {"a", "b"})
        code, text, _err = run("show", "期中", "2", "--out", str(out))
        self.assertIn("候选图编号", text)
        self.assertIn("几次识读", text)

    def test_show_multiple_cards_in_one_call(self):
        out = self.temp / "batch_show"
        code, shown = run_json("show", "期中", "1", "2", "3", "--out", str(out))
        self.assertEqual(code, 0, shown)
        self.assertEqual([card["number"] for card in shown["cards"]], [1, 2, 3])
        self.assertEqual(shown["paper"]["name"], "期中卷.pdf")
        for card in shown["cards"]:
            self.assertTrue(Path(card["images"]["crop"]).is_file())
        self.assertTrue(Path(shown["cards"][1]["images"]["candidates"]).is_file())
        code, text, _err = run("show", "期中", "1", "3", "--out", str(out))
        self.assertEqual(code, 0)
        self.assertIn("共 2 道题", text)
        self.assertIn("第 1 题", text)
        self.assertIn("第 3 题", text)

    def test_fix_figures_approve_and_publish_as_an_assistant(self):
        stem = self.temp / "2.txt"
        stem.write_text("如图，求 $y$ 的值。", encoding="utf-8")
        code, fixed = run_json("fix", "期中", "2", "--stem-file", str(stem), "--agent", "豆包")
        self.assertEqual(code, 0, fixed)
        self.q2.refresh_from_db()
        self.assertEqual((self.q2.stem, self.q2.text_source), ("如图，求 $y$ 的值。", "assistant"))

        code, figures = run_json("figures", "期中", "2", "--use", "1", "--agent", "豆包")
        self.assertEqual(code, 0, figures)
        self.q2.refresh_from_db()
        self.assertEqual(self.q2.figures[0]["candidate_key"], "0:600,300,900,600")
        self.assertEqual((self.q2.figure_review["decided_by"], self.q2.figure_review["agent"]), ("ai", "豆包"))
        code, none = run_json("figures", "期中", "3", "--none")
        self.assertEqual(code, 0, none)

        code, approved = run_json("approve", "期中", "1", "2", "9", "--agent", "豆包")
        self.assertEqual(code, 0)
        self.assertEqual(approved["approved"], 2)
        self.assertIn("没有第 9 题", approved["results"][2]["error"])
        self.q2.refresh_from_db()
        self.assertEqual((self.q2.approval_source, self.q2.approval_agent), ("ai", "豆包"))
        code, green = run_json("approve", "期中", "--green")
        self.assertEqual(green["approved"], 1)

        versions = list(PublishedQuestion.objects.order_by("number").values_list("pk", "version"))
        self.assertEqual(len(versions), 3)
        self.assertEqual([version for _identity, version in versions], [1, 1, 1])
        code, published = run_json("publish", "期中")
        self.assertEqual((code, published["created"], published["unchanged"], published["not_approved"]), (0, 0, 3, []))
        self.assertEqual(list(PublishedQuestion.objects.order_by("number").values_list("pk", "version")), versions)
        self.assertEqual(set(PublishedQuestion.objects.values_list("review_source", flat=True)), {"ai"})
        code, found = run_json("library", "--review", "ai")
        self.assertEqual(found["total"], 3)

    def test_figures_none_multiple_cards_in_one_call(self):
        code, result = run_json("figures", "期中", "1", "3", "--none", "--agent", "豆包")
        self.assertEqual(code, 0, result)
        self.assertTrue(result["batch"])
        self.assertEqual(result["action"], "confirm_no_figure")
        self.assertEqual((result["updated"], result["failed"]), (2, 0))
        self.assertEqual([item["figure_status"] for item in result["results"]], ["confirmed_no_figure"] * 2)
        self.q1.refresh_from_db()
        self.q3.refresh_from_db()
        self.assertEqual(self.q1.figure_review["status"], "confirmed_no_figure")
        self.assertEqual(self.q3.figure_review["status"], "confirmed_no_figure")
        code, text, _err = run("figures", "期中", "1", "3", "--none")
        self.assertEqual(code, 0)
        self.assertIn("批量确认无图：成功 2 道", text)
        code, failed = run_json("figures", "期中", "1", "9", "--none")
        self.assertEqual(code, 0, failed)
        self.assertEqual((failed["updated"], failed["failed"]), (1, 1))
        self.assertFalse(failed["results"][1]["ok"])
        code, rejected = run_json("figures", "期中", "1", "2", "--use", "1")
        self.assertEqual(code, 1, rejected)
        self.assertIn("--none", rejected["error"])

    def test_figures_replace_and_add_with_local_images(self):
        """清稿图换进题卡：草稿题原地替换，入库后走题库编辑器生成新版本。"""
        run_json("figures", "期中", "2", "--use", "1", "--agent", "豆包")
        first = self.temp / "第2题_清稿.png"
        Image.new("RGB", (180, 120), (20, 90, 200)).save(first)

        code, replaced = run_json("figures", "期中", "2", "--replace-figure", f"1={first}", "--agent", "豆包")
        self.assertEqual(code, 0, replaced)
        self.assertTrue(replaced["uploaded"])
        self.assertFalse(replaced["published"])
        self.assertEqual(replaced["replaced"], [1])
        self.assertEqual(replaced["figures"], 1)
        self.q2.refresh_from_db()
        self.assertEqual(len(self.q2.figures), 1)
        self.assertTrue(self.q2.figures[0]["word_asset"].startswith("pasted-"))
        self.assertEqual(self.q2.figures[0]["slot"], "stem")
        self.assertNotIn("candidate_key", self.q2.figures[0])

        added = self.temp / "第1题_选项A.png"
        Image.new("RGB", (120, 120), (200, 90, 40)).save(added)
        code, result = run_json("figures", "期中", "1", "--add-figure", f"A={added}", "--agent", "豆包")
        self.assertEqual(code, 0, result)
        self.assertFalse(result["published"])
        self.assertEqual(result["added"], ["A"])
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.figures[0]["slot"], "A")
        self.assertTrue(self.q1.figures[0]["word_asset"].startswith("pasted-"))
        old_asset = self.q1.figures[0]["word_asset"]
        mcp_clean = self.temp / "第1题_MCP清稿.png"
        Image.new("RGB", (130, 130), (30, 30, 200)).save(mcp_clean)
        mcp_client = cli.Client(self.live_server_url, agent="mcp-test")
        mcp_result, _ = cli.mcp_call(
            mcp_client, "set_figures", {"paper": "期中", "card": "1", "replace_figure": {"1": str(mcp_clean)}}
        )
        self.assertTrue(mcp_result.get("uploaded"), mcp_result)
        self.q1.refresh_from_db()
        self.assertNotEqual(self.q1.figures[0]["word_asset"], old_asset)

        code, _approved = run_json("approve", "期中", "2", "--agent", "豆包")
        self.assertEqual(code, 0)
        run_json("publish", "期中")
        self.q2.refresh_from_db()
        old_pub = PublishedQuestion.objects.get(question=self.q2, status=PublishedQuestion.Status.PUBLISHED)
        old_file = old_pub.content["figures"][0]["file"]
        old_path = self.temp / "data" / "library" / str(old_pub.pk) / old_file
        old_bytes = old_path.read_bytes()

        second = self.temp / "第2题_清稿_v2.png"
        Image.new("RGB", (220, 140), (40, 160, 80)).save(second)
        code, published = run_json("figures", "期中", "2", "--replace-figure", f"1={second}", "--agent", "豆包")
        self.assertEqual(code, 0, published)
        self.assertTrue(published["published"])
        self.assertEqual(published["replaced"], [1])
        self.assertEqual(published["version"], 2, published)
        self.assertNotEqual(published["publication_id"], str(old_pub.pk))
        self.assertEqual(published["figures"], 1)

        self.q2.refresh_from_db()
        self.assertTrue(self.q2.figures[0]["word_asset"].startswith("pasted-"))
        self.assertEqual(self.q2.figures[0]["slot"], "stem")
        self.assertEqual(self.q2.approval_source, "human")
        old_pub.refresh_from_db()
        self.assertEqual(old_pub.content["figures"][0]["file"], old_file)
        self.assertEqual(old_path.read_bytes(), old_bytes)
        new_pub = PublishedQuestion.objects.get(pk=published["publication_id"])
        self.assertEqual(new_pub.version, 2)
        new_figure = new_pub.content["figures"][0]
        self.assertEqual(new_figure["slot"], "stem")
        frozen = self.temp / "data" / "library" / str(new_pub.pk) / new_figure["file"]
        self.assertTrue(frozen.is_file())
        with Image.open(frozen) as img:
            self.assertEqual(img.convert("RGB").getpixel((5, 5)), (40, 160, 80))

    def test_an_assistant_proposes_instead_of_changing_a_published_question(self):
        run_json("approve", "期中", "1", "--agent", "豆包")
        run_json("publish", "期中")
        publication = PublishedQuestion.objects.get(number=1)
        code, proposed = run_json("propose", str(publication.pk), "--stem", "改过的题干", "--agent", "豆包")
        self.assertEqual(code, 0, proposed)
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.stem, "计算 $1+1$。", "提案不能动题面")
        code, board = run_json("workbench")
        self.assertEqual(code, 0)
        self.assertEqual(board["pending"]["text"], 1)
        self.assertEqual(board["proposals"][0]["agent"], "豆包")
        self.assertEqual(board["proposals"][0]["changed"], ["stem"])
        code, where = run_json("whereami")
        self.assertEqual(code, 0)
        self.assertFalse(where["teacher"]["here"])

    def test_question_relation_cli_and_mcp(self):
        run_json("approve", "期中", "1", "3", "--agent", "测试")
        run_json("publish", "期中")
        parent, child = (str(PublishedQuestion.objects.get(number=n).pk) for n in (1, 3))
        code, result = run_json("relation", "add", parent, child, "--order", "7")
        self.assertEqual(code, 0, result)
        client = cli.Client(self.live_server_url, agent="mcp-test")
        tree, _ = cli.mcp_call(client, "get_question_tree", {"publication_id": parent})
        self.assertEqual(tree["edges"][0]["sort_order"], 7)
        ids = {"parent_id": parent, "child_id": child}
        cli.mcp_call(client, "unlink_questions", ids)
        self.assertEqual(run_json("relation", "tree", parent)[1]["edges"], [])
        cli.mcp_call(client, "link_questions", {**ids, "note": "引导"})
        self.assertEqual(run_json("relation", "tree", parent)[1]["edges"][0]["note"], "引导")

    def test_solutions_batch_import_undo_and_workbench_clear_cli_and_mcp(self):
        from . import library_solutions

        run_json("approve", "期中", "1", "3", "--agent", "豆包")
        run_json("publish", "期中")
        pub1 = PublishedQuestion.objects.get(number=1)
        pub3 = PublishedQuestion.objects.get(number=3)

        # 1) CLI 干跑 + 正式导入 + 列表 + 撤销
        batch_file = self.temp / "answers.json"
        batch_file.write_text(
            json.dumps(
                {
                    "items": [
                        {"publication_id": str(pub1.pk), "answer": "B", "analysis": "$1+1=2$"},
                        {
                            "publication_id": f"Q-{str(pub3.pk).replace('-', '')[:8]}",
                            "answer": "4",
                            "analysis": "$2+2=4$",
                        },
                    ]
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        code, dry = run_json("solutions", "import", "--file", str(batch_file), "--dry-run", "--agent", "书本整理")
        self.assertEqual(code, 0, dry)
        self.assertTrue(dry["dry_run"])
        self.assertEqual(dry["would_create"], 2)

        code, imported = run_json(
            "solutions", "import", "--file", str(batch_file), "--note", "测试批次", "--agent", "书本整理"
        )
        self.assertEqual(code, 0, imported)
        self.assertEqual(imported["created"], 2)
        pub1.refresh_from_db()
        self.q1.refresh_from_db()
        self.assertTrue(self.q1.approved, "批量写解析不能打回源题卡")
        self.assertEqual(library_solutions.selected(pub1).answer, "B")

        code, batches = run_json("solutions", "batches")
        self.assertEqual(code, 0, batches)
        self.assertEqual(batches["batches"][0]["batch_id"], imported["batch_id"])

        code, undone = run_json("solutions", "undo", "--batch-id", imported["batch_id"])
        self.assertEqual(code, 0, undone)
        self.assertEqual(undone["restored"], 2)
        pub1.refresh_from_db()
        self.assertIsNone(library_solutions.selected(pub1))

        # 2) workbench --clear 批量清理指定助手的提案
        run_json("propose", str(pub1.pk), "--analysis", "旧方案", "--agent", "海鸥")
        run_json("propose", str(pub3.pk), "--stem", "保留这条", "--agent", "另一助手")
        code, cleared = run_json("workbench", "--clear", "--from-agent", "海鸥", "--reason", "改走批量接口")
        self.assertEqual(code, 0, cleared)
        self.assertEqual(cleared["processed"], 1)
        self.assertEqual(cleared["remaining"], 1)

        # 3) MCP import_solutions 与 undo_solutions
        client = cli.Client(self.live_server_url, agent="mcp-test")
        mcp_res, _ = cli.mcp_call(
            client,
            "import_solutions",
            {"items": [{"publication_id": str(pub1.pk), "answer": "B", "analysis": "MCP 导入"}], "note": "mcp"},
        )
        self.assertEqual(mcp_res["created"], 1)
        mcp_undo, _ = cli.mcp_call(client, "undo_solutions", {"batch_id": mcp_res["batch_id"]})
        self.assertEqual(mcp_undo["restored"], 1)

    def test_agent_full_library_access_cli_and_mcp(self):
        from django.conf import settings

        from . import library_solutions

        mcp_names = {tool[0] for tool in cli.MCP_TOOLS}
        self.assertTrue(
            {
                "edit_library_question",
                "decide_workbench_proposal",
                "decide_workbench_batch",
                "list_library_trash",
                "withdraw_library_question",
                "restore_library_question",
                "purge_library_question",
            }
            <= mcp_names
        )
        edit_tool = next(tool for tool in cli.MCP_TOOLS if tool[0] == "edit_library_question")
        self.assertIn("agent", edit_tool[2]["properties"])

        run_json("approve", "期中", "1", "3", "--agent", "豆包")
        run_json("publish", "期中")
        pub1 = PublishedQuestion.objects.get(number=1)
        pub3 = PublishedQuestion.objects.get(number=3)

        # 1) CLI 直接编辑已入库题：题面/选项 + 答案/解析，生成新版本并记录 AI 来源
        code, edited = run_json(
            "edit-library",
            str(pub1.pk),
            "--stem",
            "修改后的题干",
            "--option",
            "A=甲",
            "--option",
            "B=乙",
            "--answer",
            "42",
            "--analysis",
            "新解析",
            "--agent",
            "WorkBuddy",
        )
        self.assertEqual(code, 0, edited)
        new_pub1_id = edited["publication_id"]
        self.assertNotEqual(new_pub1_id, str(pub1.pk))
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.stem, "修改后的题干")
        self.assertEqual(self.q1.options["A"], "甲")
        self.assertEqual(self.q1.approval_source, "ai")
        self.assertEqual(self.q1.text_source, "assistant")
        new_pub1 = PublishedQuestion.objects.get(pk=new_pub1_id)
        self.assertEqual(new_pub1.version, 2)
        self.assertEqual(new_pub1.review_source, "ai")
        self.assertEqual(library_solutions.selected(new_pub1).answer, "42")

        code, preview = run_json("edit-library", new_pub1_id, "--stem", "预览不改库", "--dry-run")
        self.assertEqual(code, 0, preview)
        self.assertTrue(preview["dry_run"])
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.stem, "修改后的题干")

        # 2) MCP 直接编辑已入库题
        client = cli.Client(self.live_server_url, agent="mcp-test")
        mcp_edit, _ = cli.mcp_call(
            client, "edit_library_question", {"ref": str(pub3.pk), "stem": "MCP 改题干", "analysis": "MCP 解析"}
        )
        self.assertEqual(mcp_edit["ok"], True)
        pub3_ms = mcp_edit["publication_id"]
        self.q3.refresh_from_db()
        self.assertEqual(self.q3.stem, "MCP 改题干")
        self.assertEqual(self.q3.approval_source, "ai")

        # 3) 待处理提案：CLI 采纳题面提案（默认直接发布生效），并验证 MCP 图片回传与上限保护
        code, proposed = run_json("propose", new_pub1_id, "--stem", "助手采纳的题干", "--agent", "海鸥")
        self.assertEqual(code, 0, proposed)
        proposal_id = proposed["proposal"]["id"]
        (settings.DATA_ROOT / "library" / new_pub1_id / "crop.png").write_bytes(b"png")
        (settings.DATA_ROOT / "library" / new_pub1_id / "figure-1.png").write_bytes(b"png")
        board, image_paths = cli.mcp_call(client, "read_workbench", {"include_images": True})
        self.assertTrue(board["proposals"])
        self.assertTrue(image_paths, "read_workbench 应附带题目原图/配图")
        self.assertTrue(board["proposals"][0].get("local_images"))
        if len(image_paths) >= 2:
            capped_board, capped_paths = cli.mcp_call(
                client, "read_workbench", {"include_images": True, "max_images": 1}
            )
            self.assertEqual(len(capped_paths), 1)
            self.assertTrue(capped_board.get("images_truncated"))

        code, accepted = run_json("workbench", "--accept", proposal_id, "--agent", "WorkBuddy")
        self.assertEqual(code, 0, accepted)
        self.assertEqual(accepted["results"][0]["applied"], True)
        self.assertEqual(accepted["results"][0]["published"], True)
        pub1_v3_id = accepted["results"][0]["publication_id"]
        self.assertNotEqual(pub1_v3_id, new_pub1_id)
        pub1_v3 = PublishedQuestion.objects.get(pk=pub1_v3_id)
        self.assertEqual(pub1_v3.version, 3)
        self.assertEqual(pub1_v3.content["stem"], "助手采纳的题干")
        self.assertEqual(pub1_v3.review_source, "ai")
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.stem, "助手采纳的题干")
        self.assertEqual(self.q1.state, Question.State.GREEN)
        proposal = self.q1.assistant_proposals.get(pk=proposal_id)
        self.assertEqual(proposal.status, "accepted")
        self.assertEqual(proposal.decided_by, "WorkBuddy")

        # 4) MCP：提案列表 + 批量采纳题面提案（默认直接发布生效）
        proposed3, _ = cli.mcp_call(
            client,
            "propose_question_change",
            {"publication_id": pub3_ms, "agent": "海鸥", "fields": {"stem": "MCP 批量采纳题干"}},
        )
        pending_id = proposed3["proposal"]["id"]
        batch_res, _ = cli.mcp_call(
            client, "decide_workbench_batch", {"action": "accept", "proposal_ids": [pending_id], "by": "mcp-test"}
        )
        self.assertEqual(batch_res["face_applied"], 1)
        self.assertEqual(batch_res["published"], 1)
        self.assertEqual(len(batch_res["published_ids"]), 1)
        pub3_v3 = PublishedQuestion.objects.get(pk=batch_res["published_ids"][0])
        self.assertEqual(pub3_v3.content["stem"], "MCP 批量采纳题干")
        self.q3.refresh_from_db()
        self.assertEqual(self.q3.stem, "MCP 批量采纳题干")

        # 5) 撤回、回收站、恢复、永久删除（CLI + MCP）+ 不可编辑题 dry-run 拦截
        code, withdrawn = run_json("withdraw", pub1_v3_id, "--agent", "WorkBuddy")
        self.assertEqual(code, 0, withdrawn)
        self.assertEqual(withdrawn["withdrawn_count"], 1)
        code, dry_blocked = run_json("edit-library", pub1_v3_id, "--stem", "已撤回题 dry-run", "--dry-run")
        self.assertEqual(code, 1)
        self.assertIn("不能编辑", dry_blocked["error"])
        code, trash = run_json("library-trash", "--summary")
        self.assertEqual(code, 0, trash)
        self.assertGreaterEqual(trash["counts"]["questions"], 1)
        code, restored = run_json("restore", pub1_v3_id)
        self.assertEqual(code, 0, restored)
        self.assertEqual(restored["restored_count"], 1)
        self.assertEqual(PublishedQuestion.objects.get(pk=pub1_v3_id).status, "published")

        mcp_withdraw, _ = cli.mcp_call(client, "withdraw_library_question", {"refs": [pub1_v3_id]})
        self.assertEqual(mcp_withdraw["withdrawn_count"], 1)
        code, refused = run_json("purge", pub1_v3_id)
        self.assertEqual(code, 1)
        self.assertIn("confirm", refused["error"])
        code, purged = run_json("purge", pub1_v3_id, "--confirm")
        self.assertEqual(code, 0, purged)
        self.assertEqual(purged["purged_count"], 1)
        self.assertFalse(PublishedQuestion.objects.filter(pk=pub1_v3_id).exists())

    def test_claiming_work_leases_it_and_an_expired_lease_comes_back(self):
        from . import library
        from .models import LibraryJob

        run_json("approve", "期中", "1", "--agent", "豆包")
        run_json("publish", "期中")
        publication = PublishedQuestion.objects.get(number=1)
        job = LibraryJob.objects.create(
            publication=publication,
            kind="answer",
            executor="assistant",
            fingerprint=library.generation_fingerprint(publication.content or {}, publication.pk),
        )
        code, claimed = run_json("claim", "--limit", "5", "--agent", "豆包")
        self.assertEqual(code, 0, claimed)
        self.assertEqual(claimed["count"], 1)
        self.assertEqual(claimed["claimed"][0]["job_id"], str(job.pk))
        job.refresh_from_db()
        self.assertEqual(job.agent, "豆包")
        self.assertIsNotNone(job.lease_expires_at)
        code, blocked = run_json("claim", "--limit", "5", "--agent", "另一个助手")
        self.assertEqual(blocked["count"], 0, "别人还占着的活不能抢")
        code, released = run_json("release", "--job-id", str(job.pk), "--agent", "豆包")
        self.assertEqual(code, 0, released)
        self.assertEqual(released["released"], 1)
        job.refresh_from_db()
        self.assertEqual(job.agent, "", "交回之后活回到池子，别的助手能接着领")
        code, again = run_json("claim", "--limit", "5", "--agent", "另一个助手")
        self.assertEqual(again["count"], 1)

    def test_an_undecided_type_is_chosen_before_approving_and_origin_is_shown(self):
        Question.objects.filter(pk=self.q1.pk).update(question_type="unknown", origin="2025·北京海淀·期中")
        code, cards = run_json("cards", "期中", "--filter", "todo")
        card = next(item for item in cards["cards"] if item["number"] == 1)
        self.assertTrue(card["type_blocked"])
        self.assertTrue(card["issues"][0].startswith("题型还没定"))
        code, approved = run_json("approve", "期中", "1")
        self.assertEqual(approved["approved"], 0)
        self.assertIn("题型还没定", approved["results"][0]["error"])
        code, text, _err = run("show", "期中", "1", "--no-images")
        self.assertIn("题源：2025·北京海淀·期中", text)
        # Only --type: the type action, nothing else touched.
        code, fixed = run_json("fix", "期中", "1", "--type", "single_choice", "--agent", "豆包")
        self.assertEqual(code, 0, fixed)
        self.q1.refresh_from_db()
        self.assertEqual((self.q1.question_type, self.q1.edited, self.q1.text_source), ("single_choice", False, ""))
        code, approved = run_json("approve", "期中", "1")
        self.assertEqual(approved["approved"], 1)
        code, fixed = run_json("fix", "期中", "2", "--origin", "【2026·滕州二中月考】")
        self.q2.refresh_from_db()
        self.assertEqual(self.q2.origin, "2026·滕州二中月考")

    def test_a_persons_approval_is_left_alone(self):
        self.client.post(
            f"/api/questions/{self.q1.pk}/approve",
            data=json.dumps({"approved": True}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        code, result = run_json("fix", "期中", "1", "--stem", "改掉")
        self.assertEqual(code, cli.EXIT_NEEDS_USER)
        self.assertIn("人工通过", result["error"])
        code, result = run_json("unapprove", "期中", "1")
        self.assertEqual(code, 1)
        self.assertIn("人工通过", result["error"])
        code, approved = run_json("approve", "期中", "1")
        self.assertEqual(approved["results"][0]["approved_by"], "human")
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.approval_source, "human")

    def test_explicit_force_can_reread_manual_text_without_changing_published_version(self):
        self.q1.processing_mode = "manual"
        self.q1.save()
        result = self.client.post(
            f"/api/questions/{self.q1.pk}/approve",
            data=json.dumps({"approved": True}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(result.status_code, 200, result.content)
        code, published = run_json("publish", "期中")
        self.assertEqual(code, 0, published)
        publication = PublishedQuestion.objects.get(question=self.q1)
        content = json.dumps(publication.content, ensure_ascii=False, sort_keys=True)
        with (
            mock.patch("core.views._vision_ready", return_value=True),
            mock.patch("core.readers.assistant_mode", return_value=False),
        ):
            code, refused = run_json("reread", "期中", "1")
            self.assertEqual(code, cli.EXIT_NEEDS_USER, refused)
            code, requested = run_json("reread", "期中", "1", "--force")
        self.assertEqual(code, 0, requested)
        self.q1.refresh_from_db()
        self.assertTrue(self.q1.ocr_pending and self.q1.reread_requested)
        self.assertFalse(self.q1.approved)
        publication.refresh_from_db()
        self.assertEqual(json.dumps(publication.content, ensure_ascii=False, sort_keys=True), content)

    def test_upload_sends_the_file_and_spots_a_duplicate(self):
        pdf = self.temp / "新卷.pdf"
        document = fitz.open()
        document.new_page().insert_text((72, 72), "1. 1+1=?")
        document.save(pdf)
        code, first = run_json("upload", str(pdf))
        self.assertEqual(code, 0, first)
        self.assertEqual(first["paper"]["name"], "新卷.pdf")
        self.assertFalse(first["duplicate"])
        code, again = run_json("upload", str(pdf))
        self.assertTrue(again["duplicate"])
        code, missing = run_json("upload", str(self.temp / "nope.pdf"))
        self.assertIn("找不到文件", missing["error"])

    def test_upload_defaults_to_local_auto_and_manual_remains_explicit(self):
        for mode in (None, "manual"):
            pdf = self.temp / f"policy-{mode}.pdf"
            with fitz.open() as document:
                document.new_page().insert_text((72, 72), f"1. Local question {mode}")
                document.save(pdf)
            arguments = ("--parse-mode", mode) if mode else ()
            code, result = run_json("upload", str(pdf), *arguments)
            self.assertEqual(code, 0, result)
            paper = Paper.objects.get(filename=pdf.name)
            self.assertEqual(paper.processing_plan["mode"], "manual" if mode else "native")
            self.assertEqual(paper.status, "ready")
            self.assertFalse(paper.processing_plan.get("cloud_authorized", False))

    def test_mcp_auto_cloud_authorization_is_explicit(self):
        tool = next(tool for tool in cli.MCP_TOOLS if tool[0] == "upload_paper")
        self.assertIn("auto", tool[2]["properties"]["parse_mode"]["enum"])
        self.assertEqual(tool[2]["properties"]["allow_cloud"]["type"], "boolean")
        pdf = self.temp / "policy-mcp.pdf"
        with fitz.open() as document:
            document.new_page()
            document.save(pdf)
        fake_client = mock.Mock()
        fake_client.upload.return_value = {"paper": {"id": "example", "filename": "example.pdf", "status": "ready"}}
        for allowed in (False, True):
            # Dispatch is the same path used by tools/call; no cloud request.
            cli.mcp_call(fake_client, "upload_paper", {"paths": [str(pdf)], "allow_cloud": allowed})
            parameters = fake_client.upload.call_args.args[1]
            self.assertEqual(parameters["parse_mode"], "auto")
            self.assertEqual(parameters["allow_cloud"], "1" if allowed else "0")

    def test_mcp_lists_tools_and_returns_the_crop_as_an_image(self):
        lines = [
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {"protocolVersion": "2025-06-18", "clientInfo": {"name": "cherry-studio"}},
            },
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "show_card", "arguments": {"paper": "期中", "card": "2"}},
            },
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "approve_cards", "arguments": {"paper": "期中", "cards": ["1"]}},
            },
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {"name": "list_cards", "arguments": {"paper": "不存在"}},
            },
            {"jsonrpc": "2.0", "id": 6, "method": "nope"},
        ]
        stdin = io.StringIO("\n".join(json.dumps(line, ensure_ascii=False) for line in lines) + "\n")
        stdout = io.StringIO()
        client = cli.Client(agent=cli.DEFAULT_AGENT)
        self.assertEqual(cli.run_mcp(client, stdin, stdout), 0)
        replies = {reply["id"]: reply for reply in map(json.loads, stdout.getvalue().splitlines())}
        self.assertEqual(sorted(replies), [1, 2, 3, 4, 5, 6])
        self.assertEqual(replies[1]["result"]["serverInfo"]["name"], "tiyouju")
        names = {tool["name"] for tool in replies[2]["result"]["tools"]}
        self.assertTrue(
            {"upload_paper", "show_card", "fix_card", "set_figures", "approve_cards", "publish_paper"} <= names
        )
        content = replies[3]["result"]["content"]
        self.assertEqual([item["type"] for item in content], ["text", "image"])
        self.assertEqual(content[1]["mimeType"], "image/png")
        self.assertFalse(replies[4]["result"]["isError"])
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.approval_agent, "cherry-studio")
        self.assertTrue(replies[5]["result"]["isError"])
        self.assertEqual(replies[6]["error"]["code"], -32601)

    def test_mcp_batch_show_none_and_fast_topic(self):
        tool = next(tool for tool in cli.MCP_TOOLS if tool[0] == "show_card")
        self.assertIn("cards", tool[2]["properties"])
        self.assertEqual(tool[2]["required"], ["paper"])
        figures_tool = next(tool for tool in cli.MCP_TOOLS if tool[0] == "set_figures")
        self.assertIn("cards", figures_tool[2]["properties"])
        skill_tool = next(tool for tool in cli.MCP_TOOLS if tool[0] == "skill_guide")
        self.assertIn("fast", skill_tool[2]["properties"]["topic"]["enum"])

        client = cli.Client(self.live_server_url, agent="mcp-batch")
        shown, paths = cli.mcp_call(client, "show_card", {"paper": "期中", "cards": ["1", "2"]})
        self.assertEqual([card["number"] for card in shown["cards"]], [1, 2])
        self.assertEqual(len(paths), 2)  # 第 1 题裁片 + 第 2 题候选图编号截图
        self.assertTrue(any(path.endswith("-candidates.png") for path in paths))
        self.assertTrue(all(Path(path).is_file() for path in paths))
        single, single_paths = cli.mcp_call(client, "show_card", {"paper": "期中", "card": "2"})
        self.assertEqual(single["number"], 2)
        self.assertTrue(single_paths)
        with self.assertRaises(cli.CliError):
            cli.mcp_call(client, "show_card", {"paper": "期中"})

        result, _ = cli.mcp_call(client, "set_figures", {"paper": "期中", "cards": ["1", "3"], "none": True})
        self.assertTrue(result["batch"])
        self.assertEqual(result["updated"], 2)
        self.q1.refresh_from_db()
        self.q3.refresh_from_db()
        self.assertEqual(self.q1.figure_review["status"], "confirmed_no_figure")
        self.assertEqual(self.q3.figure_review["status"], "confirmed_no_figure")
        with self.assertRaises(cli.CliError):
            cli.mcp_call(client, "set_figures", {"paper": "期中", "cards": ["1", "3"], "keep": True})

        guide, _ = cli.mcp_call(client, "skill_guide", {"topic": "fast"})
        self.assertEqual(guide["topic"], "fast")
        self.assertIn("整页直出", guide["guide"])

    def test_status_names_the_free_keys_still_missing(self):
        nothing = {"QB_MODEL_PREFERENCES_FILE": str(self.temp / "prefs.json")}
        for service, (pool, single) in provider_catalog.environment_names().items():
            nothing.update({pool: "[]", single: "", f"QB_{service.upper()}_CONFIGURED": "0"})
        with mock.patch.dict(os.environ, nothing):
            code, status = run_json("status")
            self.assertEqual(code, 0)
            self.assertTrue(status["upload_enabled"])
            self.assertFalse(status["automatic_parse_ready"])
            self.assertEqual([item["what"] for item in status["missing"]], ["mineru", "vision"])
            self.assertIn("mineru.net", status["missing"][0]["signup"])
            self.assertEqual(
                [item["service"] for item in status["missing"][1]["options"]],
                ["modelscope", "nvidia", "gemini", "zhipu"],
            )
            code, text, _err = run("status")
            self.assertIn("modelscope.cn", text)
            self.assertIn("bigmodel.cn", text)
            self.assertIn("tiyouju config --reader assistant", text)
            # AI 助手读题 needs MinerU only.
            run_json("config", "--reader", "assistant")
            code, status = run_json("status")
            self.assertEqual([item["what"] for item in status["missing"]], ["mineru"])

    def test_config_switches_reading_without_touching_keys(self):
        preferences_file = self.temp / "prefs.json"
        with mock.patch.dict(os.environ, {"QB_MODEL_PREFERENCES_FILE": str(preferences_file)}):
            code, result = run_json("config")
            self.assertEqual(code, 0)
            self.assertFalse(result["changed"])
            self.assertFalse(result["assistant_mode"])
            self.assertEqual(result["reader"], "MiniMax MiniMax-M3")
            code, result = run_json("config", "--reader", "assistant", "--agent", "豆包")
            self.assertTrue(result["changed"])
            self.assertTrue(result["assistant_mode"])
            self.assertIsNone(result["reader"])
            saved = json.loads(preferences_file.read_text(encoding="utf-8"))
            self.assertEqual(saved["roles"]["primary_engine"], "assistant")
            code, text, _err = run("config", "--reader", "modelscope", "--minimax-plan", "max")
            self.assertEqual(code, 0)
            self.assertIn("已保存", text)
            self.assertIn("modelscope", text)
            saved = json.loads(preferences_file.read_text(encoding="utf-8"))
            self.assertEqual((saved["roles"]["primary_engine"], saved["plans"]["minimax"]), ("modelscope_qwen", "max"))
            self.assertNotIn("key", json.dumps(saved).lower().replace("minimax", ""))


class TiyoujuOfflineTests(SimpleTestCase):
    def test_onenote_review_skill_topic_is_complete_and_offline(self):
        root = ROOT / "skills" / "tiyouju" / "references" / "onenote-review"
        expected = "\n\n---\n\n".join(
            (root / name).read_text(encoding="utf-8")
            for name in ("SKILL.md", "eli5/SKILL.md", "windows-access.md", "mathml.md")
        )
        with mock.patch.object(cli, "Client", side_effect=AssertionError("skill must stay offline")):
            code, result = run_json("skill", "--topic", "onenote-review")
        self.assertEqual(code, 0)
        self.assertEqual(result["topic"], "onenote-review")
        self.assertEqual(result["guide"], expected)

    def test_onenote_review_skill_missing_eli5_is_actionable(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "references" / "onenote-review"
            root.mkdir(parents=True)
            for name in ("SKILL.md", "windows-access.md", "mathml.md"):
                (root / name).write_text(name, encoding="utf-8")
            with mock.patch.object(cli.setup, "bundled_skill", return_value=Path(folder)):
                code, _text, err = run("skill", "--topic", "onenote-review")
        self.assertEqual(code, cli.EXIT_NEEDS_USER)
        self.assertIn("批改指南不完整", err)

    def test_assistant_setup_does_not_connect_to_the_app(self):
        report = {
            "software": {"installed": True, "version": "1.10.14", "version_verified": True},
            "skill": {"verified": False, "available": True},
            "desktop": {"changed": False, "verified": True, "status": "hidden"},
            "questions": [
                {"id": "install_skill", "text": "要安装技能吗？"},
                {"id": "desktop_icon", "text": "桌面图标要显示还是隐藏？"},
            ],
            "invitation": "以后有题目可以发给我。",
        }
        with (
            mock.patch.object(cli, "Client", side_effect=AssertionError("setup must stay offline")),
            mock.patch.object(cli.startup, "app_executable", return_value=Path("C:/Apps/QuestionBankCard.exe")),
            mock.patch.object(cli.setup, "assistant_setup", return_value=report) as finish,
        ):
            code, result = run_json("assistant-setup")
            self.assertEqual(code, 0)
            self.assertEqual(result, report)
            self.assertEqual(finish.call_args.kwargs, {"skill_dir": None, "replace_skill": False, "desktop": None})
            code, text, _err = run("assistant-setup")
            self.assertEqual(code, 0)
            self.assertIn("1.10.14", text)
            self.assertIn("要安装技能吗", text)
            self.assertIn("桌面图标要显示还是隐藏", text)

    def test_assistant_setup_passes_only_explicit_choices_and_reports_safety_failures(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            mock.patch.object(cli, "Client", side_effect=AssertionError("setup must stay offline")),
            mock.patch.object(cli.startup, "app_executable", return_value=None),
            mock.patch.object(
                cli.setup, "assistant_setup", side_effect=cli.setup.SetupError("未覆盖用户技能")
            ) as finish,
        ):
            code, result = run_json("assistant-setup", "--skill-dir", folder, "--replace-skill", "--desktop", "hide")
        self.assertEqual(code, cli.EXIT_NEEDS_USER)
        self.assertEqual(result["code"], cli.EXIT_NEEDS_USER)
        self.assertIn("未覆盖", result["error"])
        self.assertEqual(finish.call_args.kwargs, {"skill_dir": Path(folder), "replace_skill": True, "desktop": "hide"})

    def test_a_closed_app_is_reported_with_its_own_exit_code(self):
        with mock.patch.dict(os.environ, {"TIYOUJU_URL": "http://127.0.0.1:9"}):
            code, result = run_json("status")
        self.assertEqual(code, cli.EXIT_NOT_RUNNING)
        self.assertIn("tiyouju start", result["error"])

    def test_the_port_comes_from_the_launchers_instance_file(self):
        with tempfile.TemporaryDirectory() as folder:
            runtime = Path(folder) / "QuestionBankCard" / "runtime"
            runtime.mkdir(parents=True)
            (runtime / "instance.json").write_text(json.dumps({"pid": 1, "port": 8790}), encoding="utf-8")
            with mock.patch.dict(os.environ, {"LOCALAPPDATA": folder, "TIYOUJU_URL": ""}):
                self.assertEqual(cli.base_url(), "http://127.0.0.1:8790")
            with mock.patch.dict(os.environ, {"LOCALAPPDATA": str(Path(folder) / "none"), "TIYOUJU_URL": ""}):
                self.assertEqual(cli.base_url(), "http://127.0.0.1:8768")

    def test_candidate_keys_match_the_app(self):
        from .figure_policy import candidate_key

        for item in (
            {"page_idx": 0, "bbox": [600, 300, 900, 600]},
            {"page_idx": 2, "bbox": [142.04, 233.0, 843.25, 294.96]},
            {"page_idx": 1, "bbox": [-5, 0, 1004, 2]},
        ):
            self.assertEqual(cli.candidate_key(item), candidate_key(item))

    def test_figure_choices_are_parsed(self):
        self.assertEqual(cli.parse_uses(["1", "2:a，图3:stem"]), [(1, "stem"), (2, "A"), (3, "stem")])
        with self.assertRaises(cli.CliError):
            cli.parse_uses(["1:F"])

    def test_figure_upload_arguments_are_parsed(self):
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp) / "清稿.png"
            image.write_bytes(b"png")
            self.assertEqual(cli.parse_replace_figures([f"图1={image}"]), {1: image})
            self.assertEqual(cli.parse_add_figures([f"a={image}", f"stem={image}"]), [("A", image), ("stem", image)])
            with self.assertRaises(cli.CliError):
                cli.parse_replace_figures(["1=找不到.png"])
            with self.assertRaises(cli.CliError):
                cli.parse_replace_figures(["0=abc.png"])
            with self.assertRaises(cli.CliError):
                cli.parse_add_figures([f"F={image}"])

    def test_help_explains_the_workflow(self):
        code, out, _err = run()
        self.assertEqual(code, 0)
        self.assertIn("处理一份试卷的标准步骤", out)

    def test_skill_and_setup_agents_stay_offline_and_emit_guide(self):
        with mock.patch.object(cli, "Client", side_effect=AssertionError("offline command")):
            code, out, _err = run("skill")
            self.assertEqual(code, 0)
            self.assertIn(f"v{cli.VERSION}", out)
            self.assertIn("[tiyouju:skill] end of guide", out)

            report = {
                "canonical": {"path": "C:/data/skills/tiyouju", "status": "synced"},
                "agents": [{"agent": "universal_agents", "status": "linked", "target": "C:/h/.agents/skills/tiyouju"}],
                "path": {"status": "added", "dir": "C:/app"},
            }
            with (
                mock.patch.object(cli.startup, "app_executable", return_value=Path("C:/app/QuestionBankCard.exe")),
                mock.patch.object(cli.setup, "setup_agents", return_value=report) as patched,
            ):
                code, payload = run_json("setup-agents", "--no-path")
                self.assertEqual(code, 0)
                self.assertEqual(payload["canonical"]["status"], "synced")
                self.assertFalse(patched.call_args.kwargs["update_path"])
                code, silent_out, _err = run("setup-agents", "--quiet")
                self.assertEqual(code, 0)
                self.assertEqual(silent_out.strip(), "")

    def test_skill_guide_is_composed_from_the_bundled_files(self):
        """接管指南必须逐字来自技能包原文件 —— 手册只有一份，不再手抄命令清单。"""
        root = ROOT / "skills" / "tiyouju"
        parts = [(root / name).read_text(encoding="utf-8") for name in cli.GUIDE_FILES]
        with mock.patch.object(cli, "Client", side_effect=AssertionError("offline command")):
            code, out, _err = run("skill")
        self.assertEqual(code, 0)
        for part in parts:
            self.assertIn(part, out)
        self.assertIn("[tiyouju:skill] end of guide", out)

    def test_every_command_named_in_the_skill_package_exists(self):
        """技能包里写到的每个 tiyouju 子命令都必须在 argparse 里存在（防手册漂移）。"""
        parser = cli.build_parser()
        known = set()
        for action in parser._actions:  # noqa: SLF001
            if isinstance(action, argparse._SubParsersAction):
                known.update(action.choices.keys())
        root = ROOT / "skills" / "tiyouju"
        mentioned = set()
        for path in sorted(root.rglob("*.md")):
            text = path.read_text(encoding="utf-8")
            mentioned.update(re.findall(r"tiyouju ([a-z][a-z-]*)", text))
        unknown = sorted(name for name in mentioned if name not in known)
        self.assertEqual(unknown, [], f"技能包里提到不存在的命令：{unknown}")

    def test_locate_resolves_short_id_via_api(self):
        sample = {
            "publication": {
                "id": "c65f1f5f-0d23-4291-a72d-246d5b2eabc1",
                "short_id": "Q-c65f1f5f",
                "question_type": "single_choice",
                "version": 1,
                "content": {"stem": "已知集合 $A$", "options": {"A": "1"}, "answer": "A"},
                "tags": [{"name": "集合的运算"}],
            },
            "locator": {
                "short_id": "Q-c65f1f5f",
                "copy_text": "[题有据题目 Q-c65f1f5f] 《2026模拟卷》第1题 (id: c65f1f5f-0d23-4291-a72d-246d5b2eabc1)",
            },
            "local_images": [],
        }
        fake = mock.Mock()
        fake.get.return_value = sample
        with mock.patch.object(cli, "Client", return_value=fake):
            code, out, _err = run("locate", "Q-c65f1f5f")
            self.assertEqual(code, 0)
            self.assertIn("Q-c65f1f5f", out)
            self.assertIn("已知集合", out)
            self.assertIn("集合的运算", out)

    def test_onenote_cli_and_mcp_read_tools(self):
        pub_uuid = "c65f1f5f-0d23-4291-a72d-246d5b2eabc1"
        fake = mock.Mock()

        def fake_get(path, **_kwargs):
            if path.startswith("/api/papers"):
                return {
                    "papers": [
                        {
                            "id": "11111111-1111-1111-1111-111111111111",
                            "name": "高三一模.pdf",
                            "filename": "高三一模.pdf",
                            "created_at": "2026-11-27T08:00:00Z",
                        }
                    ]
                }
            if path.startswith("/api/library/locate"):
                return {
                    "publication": {
                        "id": pub_uuid,
                        "short_id": "Q-c65f1f5f",
                        "question_type": "single_choice",
                        "version": 1,
                        "content": {"stem": "已知函数 $f(x)$"},
                        "extras": {"onenote": {"page_id": "{p1}", "title": "导数笔记"}},
                    },
                    "locator": {"short_id": "Q-c65f1f5f", "copy_text": "[题有据题目 Q-c65f1f5f]"},
                    "local_images": ["C:/tmp/crop.png"],
                }
            if path.startswith("/api/library/onenote/notes"):
                return {
                    "ok": True,
                    "total": 1,
                    "items": [
                        {
                            "publication_id": pub_uuid,
                            "short_id": "Q-c65f1f5f",
                            "source_filename": "高三一模",
                            "number": 12,
                            "stem_preview": "已知函数 f(x)",
                            "onenote": {"title": "导数笔记", "notebook_name": "数学", "section_name": "导数"},
                        }
                    ],
                }
            if path.startswith(f"/api/library/{pub_uuid}/onenote/read"):
                return {
                    "ok": True,
                    "publication_id": pub_uuid,
                    "short_id": "Q-c65f1f5f",
                    "source_filename": "高三一模",
                    "number": 12,
                    "title": "导数笔记",
                    "stem_preview": "已知函数 f(x)",
                    "text": "思路：先求导再分类讨论",
                    "blocks": ["思路：先求导再分类讨论"],
                    "image_paths": ["C:/tmp/step-1.png"],
                    "image_warning": "",
                }
            if path.startswith("/api/library?"):
                return {
                    "total": 1,
                    "items": [
                        {
                            "id": pub_uuid,
                            "source_filename": "高三一模.pdf",
                            "number": 12,
                            "question_type": "single_choice",
                            "version": 1,
                            "content": {"stem": "已知函数"},
                        }
                    ],
                }
            raise AssertionError(f"unexpected path: {path}")

        fake.get.side_effect = fake_get
        with mock.patch.object(cli, "Client", return_value=fake):
            code, out, _err = run("onenote", "list", "--paper", "高三一模", "--q", "导数", "--days", "7")
            self.assertEqual(code, 0)
            self.assertIn("Q-c65f1f5f", out)
            self.assertIn("导数笔记", out)
            self.assertTrue(any("days=7" in str(c.args[0]) for c in fake.get.call_args_list))

            code2, out2, _err2 = run("onenote", "read", "Q-c65f1f5f")
            self.assertEqual(code2, 0)
            self.assertIn("先求导再分类讨论", out2)
            self.assertIn("step-1.png", out2)

            loc_res, loc_imgs = cli.mcp_call(fake, "locate_question", {"ref": "Q-c65f1f5f"})
            self.assertEqual(loc_res["publication"]["id"], pub_uuid)
            self.assertEqual(loc_imgs, ["C:/tmp/crop.png"])

            lib_res, _ = cli.mcp_call(fake, "search_library", {"paper": "高三一模", "type": "single_choice"})
            self.assertEqual(lib_res["total"], 1)

            on_list_res, _ = cli.mcp_call(fake, "list_onenote_notes", {"q": "导数", "days": 7})
            self.assertEqual(on_list_res["total"], 1)

            on_read_res, on_imgs = cli.mcp_call(fake, "read_onenote_note", {"ref": "Q-c65f1f5f"})
            self.assertIn("先求导再分类讨论", on_read_res["text"])
            self.assertEqual(on_imgs, ["C:/tmp/step-1.png"])

    def test_expanded_cli_mcp_analytics_drafts_dedup_variants_and_onenote_actions(self):
        from urllib.parse import parse_qs, urlparse

        pub_a = "c65f1f5f-0d23-4291-a72d-246d5b2eabc1"
        pub_b = "d75f1f5f-0d23-4291-a72d-246d5b2eabc2"
        draft_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        fake = mock.Mock()
        seen_gets = []
        seen_posts = []
        seen_puts = []

        def fake_get(path, **_kwargs):
            seen_gets.append(path)
            if path.startswith("/api/papers"):
                return {
                    "papers": [
                        {
                            "id": "11111111-1111-1111-1111-111111111111",
                            "name": "高三一模.pdf",
                            "filename": "高三一模.pdf",
                            "created_at": "2026-11-27T08:00:00Z",
                        }
                    ]
                }
            if path.startswith("/api/library/locate"):
                ref = parse_qs(urlparse(path).query).get("ref", [""])[0]
                pid = pub_b if "d75f" in ref else pub_a
                sid = "Q-d75f1f5f" if pid == pub_b else "Q-c65f1f5f"
                return {
                    "publication": {
                        "id": pid,
                        "short_id": sid,
                        "question_type": "single_choice",
                        "version": 2,
                        "content": {"stem": "函数题"},
                    },
                    "locator": {"short_id": sid},
                    "local_images": [f"C:/tmp/{sid}-crop.png"],
                }
            if path.startswith("/api/library/tags"):
                return {
                    "published_questions": 20,
                    "tagged_questions": 15,
                    "questions_pending_review": 2,
                    "tags": [
                        {"id": "t1", "name": "导数", "kind": "knowledge", "count": 8, "subtree_count": 12},
                        {"id": "t2", "name": "分类讨论", "kind": "method", "count": 5, "subtree_count": 5},
                    ],
                }
            if path.startswith("/api/library/usage"):
                return {
                    "total": 1,
                    "batches": [
                        {
                            "id": "u1",
                            "title": "周测一",
                            "ids": [pub_a],
                            "paper_spec": "a4",
                            "created_at": "2026-11-26T10:00:00Z",
                        }
                    ],
                }
            if path == "/api/library/drafts":
                return {
                    "total": 1,
                    "drafts": [
                        {
                            "id": draft_id,
                            "title": "周测草稿",
                            "ids": [pub_a],
                            "revision": 2,
                            "updated_at": "2026-11-27T09:00:00Z",
                            "print_options": {
                                "paper_spec": "a3_2col",
                                "document": "questions",
                                "scoring_enabled": True,
                            },
                        }
                    ],
                }
            if path == f"/api/library/drafts/{draft_id}":
                return {
                    "draft": {
                        "id": draft_id,
                        "title": "周测草稿",
                        "ids": [pub_a],
                        "revision": 2,
                        "print_options": {"paper_spec": "a3_2col", "document": "questions", "scoring_enabled": True},
                    }
                }
            if path.startswith("/api/library/dedup/scan"):
                return {
                    "duplicate_groups": [
                        {
                            "score": 0.96,
                            "items": [{"id": pub_a, "short_id": "Q-c65f1f5f"}, {"id": pub_b, "short_id": "Q-d75f1f5f"}],
                        }
                    ],
                    "variant_suggestions": [
                        {"score": 0.82, "a": {"short_id": "Q-c65f1f5f"}, "b": {"short_id": "Q-d75f1f5f"}}
                    ],
                    "variant_groups": [],
                }
            if path == f"/api/library/{pub_a}":
                return {
                    "publication": {
                        "id": pub_a,
                        "source_filename": "高三一模.pdf",
                        "number": 4,
                        "version": 2,
                        "question_type": "single_choice",
                        "content": {"stem": "函数题"},
                    },
                    "history": [{"id": pub_a, "version": 2}, {"id": "old", "version": 1}],
                    "versions": [{"id": "old", "version": 1}],
                    "sources": [{"paper_id": "p1"}],
                }
            if path == f"/api/library/{pub_a}/solution":
                return {"solution": {"answer": "B", "analysis": "求导即可"}, "previous_solution": None}
            if path.startswith("/api/library/onenote/notes"):
                return {"ok": True, "total": 3, "items": []}
            if path.startswith("/api/library?"):
                return {
                    "total": 20,
                    "offset": 10,
                    "has_more": True,
                    "next_offset": 20,
                    "facets": {
                        "type": {"single_choice": 12},
                        "review": {"human": 18, "ai": 2},
                        "answer": {"yes": 15, "no": 5},
                    },
                    "presence": {},
                    "tag_work": {},
                    "items": [
                        {
                            "id": pub_a,
                            "source_filename": "高三一模.pdf",
                            "number": 4,
                            "question_type": "single_choice",
                            "version": 2,
                            "content": {"stem": "函数题"},
                        }
                    ],
                }
            raise AssertionError(f"unexpected GET: {path}")

        def fake_post(path, body=None, **_kwargs):
            seen_posts.append((path, body))
            if path == "/api/library/drafts":
                return {
                    "draft": {
                        "id": draft_id,
                        "title": body["title"],
                        "ids": body["ids"],
                        "revision": 1,
                        "print_options": body.get("print_options") or {},
                    }
                }
            if path == "/api/library/variants/bind":
                return {"variant_group_id": "vg1", "items": [{"short_id": "Q-c65f1f5f"}, {"short_id": "Q-d75f1f5f"}]}
            if path == "/api/library/variants/unbind":
                return {"ok": True}
            if path.endswith("/onenote/open?wait=1"):
                return {
                    "ok": True,
                    "opened": True,
                    "onenote": {"title": "导数笔记", "notebook_name": "数学", "section_name": "导数"},
                }
            if path.endswith("/onenote/create"):
                return {"ok": True, "onenote": {"title": "新建页", "notebook_name": "数学", "section_name": "导数"}}
            if path == "/api/backup/export":
                return {"name": "backup.zip", "size": 2048}
            raise AssertionError(f"unexpected POST: {path}")

        def fake_put(path, body=None, **_kwargs):
            seen_puts.append((path, body))
            return {
                "draft": {
                    "id": draft_id,
                    "title": body["title"],
                    "ids": body["ids"],
                    "revision": 3,
                    "print_options": body.get("print_options") or {},
                }
            }

        fake.get.side_effect = fake_get
        fake.post.side_effect = fake_post
        fake.put.side_effect = fake_put
        with mock.patch.object(cli, "Client", return_value=fake), tempfile.TemporaryDirectory() as tmp_dir:
            # 1) library extended filters + skill guide check
            code_lib, lib_json = run_json(
                "library",
                "--paper",
                "高三一模",
                "--sort",
                "number",
                "--offset",
                "10",
                "--exclude-used-days",
                "7",
                "--has-analysis",
                "--untagged",
            )
            self.assertEqual(code_lib, 0)
            self.assertTrue(lib_json["has_more"])
            self.assertIn("exclude_used_days=7", seen_gets[-1])
            self.assertIn("has_analysis=yes", seen_gets[-1])
            self.assertIn("untagged_knowledge=1", seen_gets[-1])

            # 2) stats, detail, tags, usage, dedup
            code_st, out_st, _ = run("stats", "--paper", "高三一模")
            self.assertEqual(code_st, 0)
            self.assertIn("共 20 道已入库题目", out_st)
            self.assertIn("OneNote 已关联笔记：3 道", out_st)

            code_det, out_det, _ = run("detail", "Q-c65f1f5f")
            self.assertEqual(code_det, 0)
            self.assertIn("求导即可", out_det)
            self.assertIn("共 2 个版本", out_det)

            code_tags, out_tags, _ = run("tags", "--kind", "method")
            self.assertEqual(code_tags, 0)
            self.assertIn("分类讨论", out_tags)
            self.assertNotIn("导数（直接", out_tags)

            code_usg, out_usg, _ = run("usage")
            self.assertEqual(code_usg, 0)
            self.assertIn("周测一", out_usg)

            code_dup, out_dup, _ = run("dedup", "scan")
            self.assertEqual(code_dup, 0)
            self.assertIn("疑似重题簇 1 组", out_dup)

            # 3) drafts create / update + variants bind / unbind + onenote open / create
            code_dc, out_dc, _ = run(
                "drafts",
                "create",
                "--title",
                "新周测",
                "--questions",
                "Q-c65f1f5f",
                "Q-d75f1f5f",
                "--paper-spec",
                "a3_2col",
                "--scoring",
            )
            self.assertEqual(code_dc, 0)
            self.assertIn("新周测", out_dc)
            self.assertEqual(seen_posts[-1][1]["ids"], [pub_a, pub_b])

            code_du, _ = run_json("drafts", "update", draft_id, "--title", "修订周测", "--no-scoring")
            self.assertEqual(code_du, 0)
            self.assertEqual(seen_puts[-1][1]["revision"], 2)
            self.assertFalse(seen_puts[-1][1]["print_options"]["scoring_enabled"])

            code_vb, out_vb, _ = run("variants", "bind", "Q-c65f1f5f", "Q-d75f1f5f")
            self.assertEqual(code_vb, 0)
            self.assertIn("vg1", out_vb)

            code_vu, _ = run_json("variants", "unbind", "Q-c65f1f5f")
            self.assertEqual(code_vu, 0)

            code_oo, out_oo, _ = run("onenote", "open", "Q-c65f1f5f")
            self.assertEqual(code_oo, 0)
            self.assertIn("已在桌面版 OneNote 中打开", out_oo)

            code_oc, out_oc, _ = run("onenote", "create", "Q-c65f1f5f")
            self.assertEqual(code_oc, 0)
            self.assertIn("创建并绑定笔记页：新建页（数学/导数）", out_oc)

            # 4) All new MCP tools dispatch cleanly
            det_res, det_imgs = cli.mcp_call(fake, "get_question_detail", {"ref": "Q-c65f1f5f"})
            self.assertEqual(det_res["solution"]["answer"], "B")
            self.assertEqual(det_imgs, ["C:/tmp/Q-c65f1f5f-crop.png"])
            self.assertEqual(cli.mcp_call(fake, "library_stats", {})[0]["total_questions"], 20)
            self.assertEqual(cli.mcp_call(fake, "list_tags", {"kind": "knowledge"})[0]["total"], 1)
            self.assertEqual(cli.mcp_call(fake, "scan_duplicates", {})[0]["duplicate_groups"][0]["score"], 0.96)
            self.assertEqual(
                cli.mcp_call(fake, "bind_variants", {"question_ids": ["Q-c65f1f5f", "Q-d75f1f5f"]})[0][
                    "variant_group_id"
                ],
                "vg1",
            )
            self.assertTrue(cli.mcp_call(fake, "unbind_variant", {"question_id": "Q-c65f1f5f"})[0]["ok"])
            self.assertTrue(cli.mcp_call(fake, "open_onenote_note", {"ref": "Q-c65f1f5f"})[0]["opened"])
            self.assertTrue(cli.mcp_call(fake, "create_onenote_note", {"ref": "Q-c65f1f5f"})[0]["ok"])
            self.assertEqual(cli.mcp_call(fake, "list_exam_usage", {})[0]["total"], 1)
            self.assertEqual(cli.mcp_call(fake, "list_drafts", {})[0]["total"], 1)
            self.assertEqual(cli.mcp_call(fake, "get_draft", {"draft_id": draft_id})[0]["draft"]["id"], draft_id)
            self.assertEqual(
                cli.mcp_call(fake, "save_draft", {"title": "AI 卷", "question_ids": ["Q-c65f1f5f"]})[0]["draft"][
                    "title"
                ],
                "AI 卷",
            )
            self.assertEqual(cli.mcp_call(fake, "create_backup", {"dest": tmp_dir})[0]["name"], "backup.zip")

        with mock.patch.object(cli, "Client", side_effect=AssertionError("offline command")):
            code_sk, skill_out, _ = run("skill")
            self.assertEqual(code_sk, 0)
            for token in (
                "tiyouju stats",
                "tiyouju detail",
                "tiyouju tags",
                "tiyouju dedup scan",
                "tiyouju variants bind",
                "tiyouju onenote read",
                "tiyouju usage",
                "tiyouju drafts",
                "tiyouju export",
                "tiyouju mcp-config",
                "tiyouju skill-pack",
            ):
                self.assertIn(token, skill_out)

            with tempfile.TemporaryDirectory() as home_tmp:
                home_dir = Path(home_tmp)
                (home_dir / ".qwen").mkdir()
                (home_dir / ".workbuddy").mkdir()
                (home_dir / ".minimax").mkdir()
                code_mc, mc_data = run_json("mcp-config", "--command-name", "--home", str(home_dir))
                self.assertEqual(code_mc, 0)
                self.assertEqual(
                    mc_data["mcp_servers"]["mcpServers"]["tiyouju"], {"command": "tiyouju", "args": ["mcp"]}
                )
                self.assertEqual({item["client"] for item in mc_data["clients"]}, {"qwen_code", "workbuddy", "minimax"})

                code_mc_txt, mc_txt, _ = run("mcp-config", "--command-name", "--home", str(home_dir))
                self.assertEqual(code_mc_txt, 0)
                self.assertIn("codex mcp add tiyouju", mc_txt)
                self.assertIn("WorkBuddy", mc_txt)
                self.assertIn("豆包", mc_txt)

                code_sp, sp_data = run_json("skill-pack", "--out", f"{home_tmp}/")
                self.assertEqual(code_sp, 0)
                self.assertTrue(sp_data["verified"])
                self.assertTrue(Path(sp_data["path"]).is_file())

    def test_transient_5xx_is_retried_then_reported(self):
        client = cli.Client("http://127.0.0.1:9", agent="retry-test")

        def failure():
            return urllib.error.HTTPError("http://127.0.0.1:9", 500, "err", {}, io.BytesIO(b""))

        ok_reply = mock.MagicMock()
        ok_reply.__enter__.return_value.read.return_value = b'{"ok": true}'
        with (
            mock.patch.object(client.opener, "open", side_effect=[failure(), failure(), ok_reply]) as opened,
            mock.patch.object(cli.core.time, "sleep") as slept,
            contextlib.redirect_stderr(io.StringIO()) as stderr,
        ):
            self.assertEqual(client.get("/api/health"), {"ok": True})
        self.assertEqual(opened.call_count, 3)
        self.assertEqual([call.args[0] for call in slept.call_args_list], [1.0, 2.0])
        self.assertIn("1 秒后重试", stderr.getvalue())

        with (
            mock.patch.object(client.opener, "open", side_effect=[failure(), failure(), failure()]) as opened,
            mock.patch.object(cli.core.time, "sleep") as slept,
            contextlib.redirect_stderr(io.StringIO()),
        ):
            with self.assertRaises(cli.CliError) as raised:
                client.post("/api/questions/x/figure-review", {"decision": "none"})
        self.assertEqual(raised.exception.code, cli.EXIT_ERROR)
        self.assertIn("500", str(raised.exception))
        self.assertEqual(opened.call_count, 3)
        self.assertEqual(slept.call_count, 2)

        with mock.patch.dict(os.environ, {"TIYOUJU_RETRIES": "0"}):
            client = cli.Client("http://127.0.0.1:9", agent="retry-test")
        self.assertEqual(client.retries, 0)
        with mock.patch.object(client.opener, "open", side_effect=[failure()]) as opened:
            with self.assertRaises(cli.CliError):
                client.get("/api/health")
        self.assertEqual(opened.call_count, 1)

    def test_fast_skill_topic_is_available_offline(self):
        with mock.patch.object(cli, "Client", side_effect=AssertionError("offline command")):
            code, payload = run_json("skill", "--topic", "fast")
        self.assertEqual(code, 0, payload)
        self.assertEqual(payload["topic"], "fast")
        self.assertIn("整页直出", payload["guide"])

    def test_show_onenote_formats_notebook_and_section_aliases(self):
        import tiyouju.library as cli_lib

        text_open = cli_lib.show_onenote(
            {
                "action": "open",
                "publication_id": "1",
                "onenote": {"title": "第 1 题", "notebook": "题有据", "section": "12-02 · 4 题"},
            }
        )
        self.assertIn("（题有据/12-02 · 4 题）", text_open)

        text_list = cli_lib.show_onenote(
            {
                "total": 1,
                "items": [
                    {
                        "short_id": "Q-12345678",
                        "source_filename": "高三测试卷",
                        "number": 3,
                        "onenote": {"title": "第 3 题", "notebook": "题有据", "section": "练习"},
                    }
                ],
            }
        )
        self.assertIn(" · 题有据/练习", text_list)

    def test_onenote_read_forwards_optional_page_id(self):
        import tiyouju.commands as cli_cmds
        import tiyouju.library as cli_lib

        parser = cli_cmds.build_parser()
        args = parser.parse_args(["onenote", "read", "Q-c65f1f5f", "--page-id", "{page-2}", "--max-pages", "5"])
        seen = {}

        class FakeClient:
            def get(self, url, timeout=None):
                seen["url"] = url
                seen["timeout"] = timeout
                return {"ok": True}

        with mock.patch.object(cli_lib, "resolve_publication_id", return_value="11111111-1111-1111-1111-111111111111"):
            cli_lib.cmd_onenote(FakeClient(), args)
        self.assertIn("page_id=%7Bpage-2%7D", seen["url"])
        self.assertIn("max_pages=5", seen["url"])


class ExportCommandTests(SimpleTestCase):
    def _fake(self, seen):
        class Client:
            def get(self, path, timeout=None):
                if path.startswith("/api/library/drafts/"):
                    return {
                        "draft": {
                            "id": "draft-1",
                            "title": "二次函数周测",
                            "ids": ["11111111-1111-1111-1111-111111111111"],
                            "print_options": {"document": "combined", "answer_layout": "appendix"},
                            "solutions": {"11111111-1111-1111-1111-111111111111": "origin"},
                        }
                    }
                raise AssertionError(path)

            def download(self, path, body=None, timeout=None):
                seen.append((path, body, timeout))
                fmt = body["format"]
                if fmt == "pdf":
                    return b"%PDF-1.7\n%%EOF", {
                        "content-type": "application/pdf",
                        "content-disposition": "attachment; filename=practice.pdf; filename*=UTF-8''%E4%BA%8C%E6%AC%A1%E5%87%BD%E6%95%B0%E5%91%A8%E6%B5%8B.pdf",
                        "x-question-count": "1",
                        "x-page-count": "2",
                    }
                return b"PK\x03\x04fake-docx", {
                    "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    "content-disposition": "attachment; filename=practice.docx; filename*=UTF-8''%E4%BA%8C%E6%AC%A1%E5%87%BD%E6%95%B0%E5%91%A8%E6%B5%8B.docx",
                    "x-question-count": "1",
                    "x-qb-layout-warning": "%E9%80%89%E9%A1%B9%E9%99%8D%E4%B8%BA%E4%B8%A4%E5%88%97",
                }

        return Client()

    def test_export_draft_both_formats_reports_paths(self):
        seen = []
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(cli, "Client", return_value=self._fake(seen)):
                code, out, _ = run("export", "--draft", "draft-1", "--formats", "pdf", "docx", "--out", tmp, "--json")
        self.assertEqual(code, 0, out)
        result = json.loads(out)
        self.assertEqual(result["question_count"], 1)
        self.assertEqual([item["format"] for item in result["exported"]], ["pdf", "docx"])
        self.assertEqual(seen[0][0], "/api/library/export-auto")
        self.assertEqual(seen[0][1]["ids"], ["11111111-1111-1111-1111-111111111111"])
        self.assertEqual(seen[0][1]["print_options"]["document"], "combined")
        self.assertEqual(seen[0][1]["solutions"], {"11111111-1111-1111-1111-111111111111": "origin"})
        self.assertEqual(result["exported"][0]["pages"], 2)
        self.assertEqual(Path(result["exported"][0]["path"]).name, "二次函数周测.pdf")
        self.assertEqual(result["exported"][1]["warning"], "选项降为两列")
        with tempfile.TemporaryDirectory() as tmp:
            target = str(Path(tmp) / "自定义名.pdf")
            with mock.patch.object(cli, "Client", return_value=self._fake(seen)):
                code2, out2, _ = run(
                    "export",
                    "--draft",
                    "draft-1",
                    "--formats",
                    "pdf",
                    "--out",
                    target,
                    "--answer-space",
                    "0",
                    "--origin",
                )
            self.assertEqual(code2, 0, out2)
            self.assertTrue(Path(target).is_file())
        self.assertEqual(seen[-1][1]["print_options"]["answer_space"], 0)
        self.assertIs(seen[-1][1]["print_options"]["origin"], True)

    def test_export_questions_and_mcp_dispatch(self):
        import tiyouju.mcp as mcp

        seen = []
        client = self._fake(seen)
        with mock.patch.object(cli, "Client", return_value=client), tempfile.TemporaryDirectory() as tmp:
            code, out, _ = run(
                "export",
                "--questions",
                "11111111-1111-1111-1111-111111111111",
                "--formats",
                "docx",
                "--out",
                tmp,
                "--json",
            )
            self.assertEqual(code, 0, out)
            cli_result = json.loads(out)
            result, paths = mcp.mcp_call(
                client,
                "export_paper",
                {
                    "questions": ["11111111-1111-1111-1111-111111111111"],
                    "formats": ["pdf"],
                    "out": tmp,
                    "paper_spec": "a4",
                    "document": "questions",
                },
            )
        self.assertEqual(cli_result["exported"][0]["format"], "docx")
        self.assertEqual(result["exported"][0]["format"], "pdf")
        self.assertEqual(len(paths), 1)
        self.assertTrue(paths[0].endswith(".pdf"))
        self.assertEqual(seen[0][1]["ids"], ["11111111-1111-1111-1111-111111111111"])
        self.assertEqual(seen[1][1]["print_options"]["paper_spec"], "a4")
        self.assertEqual(seen[1][1]["print_options"]["document"], "questions")
