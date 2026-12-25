"""P0 专项测试：MCP core/full 分层、换图+版式原子保存、wait_for 状态与停滞字段。"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path
from unittest import TestCase, mock

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tiyouju_cli as cli  # noqa: E402


class McpProfileTests(TestCase):
    def test_dynamic_capabilities_match_live_profiles_and_strip_secrets(self):
        from tiyouju.capabilities import cmd_lan_status, discover

        client = mock.Mock(url="http://127.0.0.1:8768")
        client.get.return_value = {
            "app_version": "old",
            "schema_version": 1,
            "lan": {"pairing": "secret", "enabled": True, "listening": False},
        }
        self.assertNotIn("secret", str(cmd_lan_status(client, None)))
        for profile in ["full", "core"]:
            result = discover(client, profile)
            self.assertEqual(set(result["commands"]), set(cli.build_parser()._subparsers._group_actions[0].choices))
            self.assertEqual(result["tools"], [name for name, _, _ in cli.mcp_tools_for_profile(profile)])
            self.assertFalse(result["runtime"]["version_match"])
            self.assertNotIn("secret", str(result))
            matches = {tool["name"] for tool in discover(None, profile, "局域网")["tools"]}
            self.assertIn("lan_status", matches)
            self.assertIn("skill_guide", matches)
            self.assertEqual([s["name"] for s in discover(None, profile, "lan_status")["tools"]], ["lan_status"])
        client.get.side_effect = [cli.CliError("404"), {"app_version": "old"}]
        self.assertEqual(discover(client)["runtime"]["state"], "unverified")

    def test_core_profile_is_default_and_subset_of_all_tools(self):
        all_names = {name for name, _, _ in cli.MCP_TOOLS}
        self.assertTrue(all_names >= cli.MCP_CORE_TOOL_NAMES)
        self.assertEqual(cli.resolve_mcp_profile(None), "core")
        core_tools = cli.mcp_tools_for_profile("core")
        full_tools = cli.mcp_tools_for_profile("full")
        self.assertEqual({name for name, _, _ in core_tools}, set(cli.MCP_CORE_TOOL_NAMES))
        self.assertEqual(len(full_tools), len(cli.MCP_TOOLS))
        self.assertGreater(len(full_tools), len(core_tools))

    def test_env_profile_and_invalid_profile(self):
        with mock.patch.dict(os.environ, {"TIYOUJU_MCP_PROFILE": "full"}):
            self.assertEqual(cli.resolve_mcp_profile(None), "full")
            self.assertEqual(len(cli.mcp_tools_for_profile(None)), len(cli.MCP_TOOLS))
        with self.assertRaises(cli.CliError):
            cli.resolve_mcp_profile("invalid-profile")

    def test_mcp_handle_filters_list_but_allows_calling_full_tools(self):
        class StubClient:
            agent = "test-agent"

            def get(self, path: str) -> dict:
                if path.startswith("/api/library/usage"):
                    return {"batches": []}
                raise AssertionError(f"Unexpected GET {path}")

        client = StubClient()
        core_reply = cli.mcp_handle(client, {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, profile="core")
        self.assertIsNotNone(core_reply)
        assert core_reply is not None
        self.assertEqual({tool["name"] for tool in core_reply["result"]["tools"]}, set(cli.MCP_CORE_TOOL_NAMES))

        # core profile 必须成对包含高频读写工具，避免“能写不能查”
        for essential in ("list_folders", "list_tags", "import_solutions", "library_stats", "get_question_detail"):
            self.assertIn(essential, cli.MCP_CORE_TOOL_NAMES)
        self.assertNotIn("list_exam_usage", cli.MCP_CORE_TOOL_NAMES)

        full_reply = cli.mcp_handle(client, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, profile="full")
        assert full_reply is not None
        self.assertEqual(len(full_reply["result"]["tools"]), len(cli.MCP_TOOLS))

        call_reply = cli.mcp_handle(
            client,
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_exam_usage", "arguments": {}}},
            profile="core",
        )
        assert call_reply is not None
        self.assertFalse(call_reply["result"]["isError"])

    def test_mcp_tools_documented_in_commands_md_and_no_stale_skill_phrases(self):
        commands_md = (ROOT / "skills" / "tiyouju" / "references" / "commands.md").read_text(encoding="utf-8")
        self.assertIn("## MCP 工具", commands_md)
        mcp_section = commands_md.split("## MCP 工具", 1)[1]
        missing = [name for name, _, _ in cli.MCP_TOOLS if name not in mcp_section]
        self.assertEqual(missing, [], f"commands.md 的 MCP 工具列表缺少：{missing}")

        banned_phrases = (
            "旧版没有 fast-intake",
            "无 fast-intake 的旧版",
            "旧版没有 fast_intake_paper",
            "删除题卡、撤回入库由用户在软件中决定",
            "已入库的题不能直接改字",
            "已入库题需用户确认后再写回",
            "录卷前一次性确认清单含配图清稿",
            "设置 → 服务与密钥",
            "设置 → 常用",
        )
        skill_root = ROOT / "skills" / "tiyouju"
        for md_file in sorted(skill_root.rglob("*.md")):
            text = md_file.read_text(encoding="utf-8")
            for phrase in banned_phrases:
                self.assertNotIn(phrase, text, f"{md_file.relative_to(ROOT)} 残留过时表述：{phrase}")
        self.assertNotIn("旧版没有 fast_intake_paper", cli.MCP_INSTRUCTIONS)
        self.assertNotIn("设置 → 常用", cli.MCP_INSTRUCTIONS)

    def test_skill_markdown_links_and_anchors_exist(self):
        import re

        def slugify(heading: str) -> str:
            text = heading.strip().lower()
            text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
            text = re.sub(r"[`*_~]", "", text)
            text = re.sub(r"[^\w\u4e00-\u9fff\s-]", "", text)
            return re.sub(r"\s", "-", text)

        skill_root = ROOT / "skills" / "tiyouju"
        md_files = sorted(skill_root.rglob("*.md"))
        headings: dict[Path, set[str]] = {}
        for md_file in md_files:
            in_fence = False
            slugs: set[str] = set()
            for line in md_file.read_text(encoding="utf-8").splitlines():
                if line.strip().startswith("```"):
                    in_fence = not in_fence
                    continue
                if in_fence:
                    continue
                match = re.match(r"^#{1,6}\s+(.+?)\s*#*$", line)
                if match:
                    slugs.add(slugify(match.group(1)))
            headings[md_file.resolve()] = slugs

        broken: list[str] = []
        for md_file in md_files:
            rel = md_file.relative_to(skill_root).as_posix()
            text = md_file.read_text(encoding="utf-8")
            for match in re.finditer(r"\[[^\]]+\]\(([^)]+)\)", text):
                href = match.group(1).strip()
                if href.startswith(("http://", "https://", "mailto:")):
                    continue
                file_part, sep, anchor = href.partition("#")
                target = (md_file.parent / file_part).resolve() if file_part else md_file.resolve()
                if not target.exists():
                    broken.append(f"{rel} -> {href} (missing file)")
                elif sep and anchor and target in headings and anchor.lower() not in headings[target]:
                    broken.append(f"{rel} -> {href} (missing anchor)")
        self.assertEqual(broken, [], f"skills/tiyouju 存在断链或失效锚点：{broken}")

    def test_hyphenated_primary_cli_names_keep_underscore_aliases(self):
        parser = cli.build_parser()
        sub = parser._subparsers._group_actions[0]  # noqa: SLF001
        primary_help_metavars = [action.dest for action in sub._choices_actions]  # noqa: SLF001
        underscored = [name for name in primary_help_metavars if "_" in name]
        self.assertEqual(underscored, [], f"CLI 顶级主命令不应含下划线：{underscored}")
        self.assertIn("figure-layout", primary_help_metavars)
        self.assertIn("layout-check", primary_help_metavars)
        self.assertNotIn("figure_layout", primary_help_metavars)
        self.assertNotIn("layout_check", primary_help_metavars)
        self.assertIs(sub.choices["figure-layout"], sub.choices["figure_layout"])
        self.assertIs(sub.choices["layout-check"], sub.choices["layout_check"])

    def test_cli_commands_documented_skill_topics_valid_and_dry_run_apply_guards(self):
        import json
        import re

        from tiyouju import figures_batch, ingest, library, startup

        parser = cli.build_parser()
        sub = parser._subparsers._group_actions[0]  # noqa: SLF001
        primaries = [action.dest for action in sub._choices_actions]  # noqa: SLF001

        # 1) commands.md 覆盖全部顶级 CLI 主命令
        commands_md = (ROOT / "skills" / "tiyouju" / "references" / "commands.md").read_text(encoding="utf-8")
        missing_cli = [name for name in primaries if not re.search(rf"`{re.escape(name)}(?:\s|`|\|)", commands_md)]
        self.assertEqual(missing_cli, [], f"commands.md 缺少 CLI 主命令：{missing_cli}")

        # 2) SKILL_TOPICS 全部映射到存在且非空的文档
        skill_root = ROOT / "skills" / "tiyouju"
        for topic, rel in startup.SKILL_TOPICS.items():
            target = skill_root / rel
            self.assertTrue(target.is_file(), f"SKILL_TOPICS[{topic!r}] 文件缺失：{rel}")
            self.assertTrue(target.read_text(encoding="utf-8").strip(), f"SKILL_TOPICS[{topic!r}] 文件为空：{rel}")

        # 3) --apply 类命令支持显式 --dry-run，并与 --apply 互斥
        parsed_clear = parser.parse_args(["clear-ai-answers", "--all", "--dry-run"])
        self.assertTrue(parsed_clear.dry_run)
        self.assertFalse(parsed_clear.apply)
        with self.assertRaises(cli.CliError):
            library.cmd_clear_ai_answers(
                mock.Mock(agent="test"), parser.parse_args(["clear-ai-answers", "--all", "--apply", "--dry-run"])
            )

        with tempfile.TemporaryDirectory() as tmpdir:
            manifest = Path(tmpdir) / "manifest.json"
            manifest.write_text(json.dumps({"kind": "tiyouju_figures_batch", "items": []}), encoding="utf-8")
            parsed_fig = parser.parse_args(["figures-apply", "--manifest", str(manifest), "--dry-run"])
            self.assertTrue(parsed_fig.dry_run)
            with self.assertRaises(cli.CliError):
                figures_batch.cmd_figures_apply(
                    mock.Mock(agent="test"),
                    parser.parse_args(["figures-apply", "--manifest", str(manifest), "--apply", "--dry-run"]),
                )

        parsed_approve = parser.parse_args(["approve", "latest", "--text-only", "--dry-run"])
        self.assertTrue(parsed_approve.dry_run)
        with mock.patch("tiyouju.ingest.find_paper", return_value={"id": "p1", "name": "期中"}):
            with self.assertRaises(cli.CliError):
                ingest.cmd_approve(
                    mock.Mock(agent="test"),
                    parser.parse_args(["approve", "latest", "--text-only", "--apply", "--dry-run"]),
                )
            with self.assertRaises(cli.CliError):
                ingest.cmd_approve(mock.Mock(agent="test"), parser.parse_args(["approve", "latest", "1", "--dry-run"]))


class WaitForStatusTests(TestCase):
    def test_wait_for_includes_remaining_source_image_and_stall_fields(self):
        class ReadyClient:
            agent = "test-agent"

            def get(self, path: str) -> dict:
                return {
                    "paper": {
                        "id": "p1",
                        "name": "期中",
                        "status": "ready",
                        "status_label": "已完成",
                        "progress": 2,
                        "total": 2,
                    },
                    "questions": [
                        {"id": "q1", "number": 1, "body_mode": "source_image", "state": "yellow"},
                        {"id": "q2", "number": 2, "body_mode": "text", "state": "green"},
                    ],
                }

        result = cli.wait_for(ReadyClient(), {"id": "p1"}, timeout=5, quiet=True, interval=0.01)
        self.assertTrue(result["done"])
        self.assertEqual(result["stage"], "ready")
        self.assertEqual(result["remaining_source_image_count"], 1)
        self.assertEqual(result["stalled_seconds"], 0)
        self.assertFalse(result["stalled"])
        self.assertIn("仍有 1 道原图题待识读", cli.show_wait(result))


class AtomicFigureReplaceTests(TestCase):
    def test_replace_figure_with_layout_on_draft_and_published(self):
        class StubClient:
            agent = "test-agent"

            def __init__(self):
                self.calls: list[tuple] = []

            def get(self, path: str) -> dict:
                self.calls.append(("GET", path))
                if path == "/api/papers":
                    return {"papers": [{"id": "p1", "name": "期中", "status": "ready", "status_label": "已完成"}]}
                if path == "/api/papers/p1":
                    return {
                        "paper": {"id": "p1", "name": "期中", "status": "ready", "status_label": "已完成"},
                        "questions": [
                            {
                                "id": "q1",
                                "number": 1,
                                "stem": "求面积",
                                "figures": [{"slot": "stem", "word_asset": "old.png"}],
                                "figure_review": {"status": "ok"},
                            },
                            {
                                "id": "q2",
                                "number": 2,
                                "stem": "求周长",
                                "publication": {"id": "pub-1"},
                                "figures": [{"slot": "stem", "file": "f1.png"}],
                                "figure_review": {"status": "ok"},
                            },
                        ],
                    }
                if path == "/api/library/pub-1/question":
                    return {
                        "editable": True,
                        "revision": 1,
                        "content_hash": "h1",
                        "stem": "求周长",
                        "options": {},
                        "question_type": "解答题",
                        "body_mode": "text",
                        "figures": [{"file": "f1.png", "slot": "stem", "layout": "auto"}],
                    }
                raise AssertionError(f"Unexpected GET {path}")

            def upload_image(self, path: str, file_path: Path, fields: dict) -> dict:
                self.calls.append(("UPLOAD", path, fields))
                if "/library/" in path:
                    return {"figure": {"uploaded_asset": "pasted-pub.png"}}
                return {
                    "question": {
                        "id": "q1",
                        "number": 1,
                        "stem": "求面积",
                        "figures": [{"slot": "stem", "word_asset": "pasted-draft.png"}],
                        "figure_review": {"status": "ok"},
                    }
                }

            def post(self, path: str, body: dict) -> dict:
                self.calls.append(("POST", path, body))
                if path.endswith("/figure-display"):
                    return {
                        "question": {
                            "id": "q1",
                            "number": 1,
                            "stem": "求面积",
                            "figures": [
                                {"slot": "stem", "word_asset": "pasted-draft.png", "width_mm": 62.0, "layout": "right"}
                            ],
                            "figure_review": {"status": "ok"},
                        }
                    }
                if path == "/api/library/pub-1/question":
                    return {"publication": {"id": "pub-2", "version": 2, "content": {"figures": body["figures"]}}}
                raise AssertionError(f"Unexpected POST {path}")

        parser = cli.build_parser()
        client = StubClient()
        with tempfile.TemporaryDirectory() as td:
            img = Path(td) / "clean.png"
            img.write_bytes(b"\x89PNG\r\n\x1a\n")

            args_draft = parser.parse_args(
                [
                    "figures",
                    "期中",
                    "1",
                    "--replace-figure",
                    f"1={img}",
                    "--width",
                    "1=62mm",
                    "--mode",
                    "1=wrap",
                    "--align",
                    "1=right",
                ]
            )
            res_draft = cli.cmd_figures(client, args_draft)
            self.assertTrue(res_draft["uploaded"])
            self.assertFalse(res_draft["published"])
            post_fd = [c for c in client.calls if c[0] == "POST" and c[1].endswith("/figure-display")]
            self.assertEqual(len(post_fd), 1)
            self.assertEqual(
                post_fd[0][2]["figures"], [{"index": 0, "width": "62mm", "mode": "wrap", "align": "right"}]
            )

            client.calls.clear()
            args_pub = parser.parse_args(
                [
                    "figures",
                    "期中",
                    "2",
                    "--replace-figure",
                    f"1={img}",
                    "--width",
                    "1=50%",
                    "--mode",
                    "1=block",
                    "--align",
                    "1=center",
                    "--caption",
                    "1=入库图1",
                ]
            )
            res_pub = cli.cmd_figures(client, args_pub)
            self.assertTrue(res_pub["uploaded"])
            self.assertTrue(res_pub["published"])
            self.assertEqual(res_pub["version"], 2)
            post_lib = [c for c in client.calls if c[0] == "POST" and c[1] == "/api/library/pub-1/question"]
            self.assertEqual(len(post_lib), 1)
            fig = post_lib[0][2]["figures"][0]
            self.assertEqual(fig["uploaded_asset"], "pasted-pub.png")
            self.assertEqual(fig["width_mm"], 89.0)
            self.assertEqual(fig["layout"], "block")
            self.assertEqual(fig["align"], "center")
            self.assertEqual(fig["caption"], "入库图1")
