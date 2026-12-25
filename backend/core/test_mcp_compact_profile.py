"""MCP compact（88→30 工具聚合）档位与双轨兼容专项测试。"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest import TestCase, mock

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tiyouju  # noqa: E402
from tiyouju.capabilities import discover  # noqa: E402
from tiyouju.mcp.compact import build_compact_registry  # noqa: E402
from tiyouju.mcp.registry import McpRegistry  # noqa: E402


class McpCompactProfileTests(TestCase):
    def test_compact_profile_has_30_tools_and_covers_all_88_legacy_tools(self):
        self.assertEqual(len(tiyouju.MCP_TOOLS), 88)
        self.assertEqual(len(tiyouju.MCP_COMPACT_TOOLS), 30)
        self.assertEqual(len(tiyouju.MCP_COMPACT_TOOL_NAMES), 30)
        self.assertEqual(len(tiyouju.mcp_tools_for_profile("compact")), 30)

        legacy_names = [name for name, _, _ in tiyouju.MCP_TOOLS]
        covered: list[str] = []
        for members in tiyouju.COMPACT_TOOL_MAPPING.values():
            covered.extend(members)
        self.assertEqual(len(covered), len(legacy_names))
        self.assertEqual(set(covered), set(legacy_names))
        self.assertEqual(set(tiyouju.LEGACY_TO_COMPACT), set(legacy_names))

        for name, desc, schema in tiyouju.MCP_COMPACT_TOOLS:
            self.assertTrue(desc.strip(), f"{name} description empty")
            self.assertEqual(schema.get("type"), "object")
            self.assertFalse(schema.get("additionalProperties", True))
            self.assertIsInstance(schema.get("properties"), dict)

    def test_compact_profile_resolution_initialize_and_capabilities_discovery(self):
        self.assertEqual(tiyouju.resolve_mcp_profile("compact"), "compact")
        with mock.patch.dict(os.environ, {"TIYOUJU_MCP_PROFILE": "compact"}):
            self.assertEqual(tiyouju.resolve_mcp_profile(None), "compact")
            self.assertEqual(len(tiyouju.mcp_tools_for_profile(None)), 30)

        client = mock.Mock(agent="test-agent")
        init_reply = tiyouju.mcp_handle(
            client,
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
            profile="compact",
        )
        assert init_reply is not None
        self.assertEqual(init_reply["result"]["instructions"], tiyouju.COMPACT_INSTRUCTIONS)

        list_reply = tiyouju.mcp_handle(client, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, profile="compact")
        assert list_reply is not None
        self.assertEqual(len(list_reply["result"]["tools"]), 30)

        cap = discover(None, "compact")
        self.assertEqual(cap["profile"], "compact")
        self.assertEqual(cap["tool_count"], 30)
        self.assertEqual(cap["tools"], [name for name, _, _ in tiyouju.MCP_COMPACT_TOOLS])

        # 按旧工具名查询也能在 compact 档位命中对应聚合工具
        for legacy_name, expected_compact in (
            ("upload_paper", "manage_paper"),
            ("read_onenote_note", "manage_onenote"),
            ("decide_workbench_batch", "manage_workbench"),
            ("apply_folder_tree", "manage_folder"),
        ):
            found = {item["name"] for item in discover(None, "compact", legacy_name)["tools"]}
            self.assertIn(expected_compact, found, f"query={legacy_name} 未命中 {expected_compact}")

    def test_compact_routers_forward_arguments_correctly(self):
        calls: list[tuple[str, dict]] = []
        fake_base = McpRegistry()
        for name, desc, schema in tiyouju.MCP_TOOLS:

            def _make_stub(tool_name: str):
                def _stub(client, a, profile):
                    calls.append((tool_name, dict(a)))
                    return {"tool": tool_name, "args": dict(a)}, []

                return _stub

            fake_base.add(name, desc, schema, _make_stub(name))

        compact_reg, _, _ = build_compact_registry(fake_base)
        client = mock.Mock()

        def invoke(tool_name: str, args: dict):
            calls.clear()
            res, _ = compact_reg.handlers[tool_name](client, args, "compact")
            return res

        # 1. 标准 action 路由
        self.assertEqual(invoke("manage_system", {"action": "status"})["tool"], "status")
        self.assertEqual(
            invoke("manage_system", {"action": "backup", "dest": "d.zip"}),
            {"tool": "create_backup", "args": {"dest": "d.zip"}},
        )
        self.assertEqual(invoke("manage_paper", {"action": "upload", "paths": ["a.pdf"]})["tool"], "upload_paper")
        self.assertEqual(
            invoke("inspect_paper_scan", {"mode": "pages", "paper": "latest", "grid": True})["tool"], "get_paper_pages"
        )
        self.assertEqual(
            invoke("inspect_cards", {"action": "show", "paper": "latest", "card": "1"})["tool"], "show_card"
        )
        self.assertEqual(
            invoke("review_cards", {"action": "approve", "paper": "latest", "green": True})["tool"], "approve_cards"
        )
        self.assertEqual(
            invoke("batch_question_figures", {"action": "export", "out_dir": "out"})["tool"], "export_question_figures"
        )
        self.assertEqual(
            invoke("inspect_figure_layout", {"action": "check", "paper": "latest"})["tool"], "check_layout"
        )
        self.assertEqual(invoke("read_library_question", {"action": "stats"})["tool"], "library_stats")
        self.assertEqual(
            invoke("manage_library_trash", {"action": "purge", "refs": ["Q-1"], "confirm": True})["tool"],
            "purge_library_question",
        )
        self.assertEqual(
            invoke("manage_question_metadata", {"action": "regroup", "refs": ["Q-1"]})["tool"], "regroup_questions"
        )
        self.assertEqual(
            invoke("manage_question_relations", {"action": "tree", "publication_id": "p1"})["tool"], "get_question_tree"
        )
        self.assertEqual(invoke("manage_onenote", {"action": "read", "ref": "Q-1"})["tool"], "read_onenote_note")
        self.assertEqual(invoke("manage_drafts", {"action": "exam_usage", "limit": 5})["tool"], "list_exam_usage")
        self.assertEqual(
            invoke("manage_enrichment", {"action": "configure_auto", "tags": True, "answer": False})["tool"],
            "configure_enrichment_auto",
        )
        self.assertEqual(
            invoke("manage_enrichment", {"action": "submit", "job_id": "j1", "fingerprint": "fp", "tags": ["函数"]})[
                "tool"
            ],
            "submit_enrichment",
        )
        self.assertEqual(invoke("manage_solutions", {"action": "undo", "batch_id": "b1"})["tool"], "undo_solutions")
        self.assertEqual(invoke("inspect_ui_presence", {"action": "whereami"})["tool"], "where_is_the_teacher")

        # 2. fix_cards 单题 / 批量 / 冲突校验
        self.assertEqual(invoke("fix_cards", {"paper": "latest", "card": "1", "stem": "x"})["tool"], "fix_card")
        self.assertEqual(invoke("fix_cards", {"paper": "latest", "items": [{"card": "1"}]})["tool"], "batch_fix_cards")
        with self.assertRaises(tiyouju.CliError):
            invoke("fix_cards", {"paper": "latest"})
        with self.assertRaises(tiyouju.CliError):
            invoke("fix_cards", {"paper": "latest", "card": "1", "items": [{"card": "1"}]})

        # 3. manage_scan_layout 兼容 edit_question_layout 原 action + read_cuts
        res_regions = invoke("manage_scan_layout", {"paper": "latest", "action": "regions", "card": "1"})
        self.assertEqual(res_regions["tool"], "edit_question_layout")
        self.assertEqual(res_regions["args"]["action"], "regions")
        res_read = invoke("manage_scan_layout", {"paper": "latest", "action": "read_cuts", "wait": True})
        self.assertEqual(res_read, {"tool": "read_cut_questions", "args": {"paper": "latest", "wait": True}})

        # 4. manage_folder 保留原 action + 4 个扩展 action
        res_rename = invoke("manage_folder", {"action": "rename", "folder_id": "f1", "name": "新名"})
        self.assertEqual(res_rename["tool"], "manage_folder")
        self.assertEqual(res_rename["args"]["action"], "rename")
        self.assertEqual(invoke("manage_folder", {"action": "list"}), {"tool": "list_folders", "args": {}})
        self.assertEqual(
            invoke("manage_folder", {"action": "apply_tree", "tree": [], "mode": "merge"})["tool"], "apply_folder_tree"
        )
        self.assertEqual(
            invoke("manage_folder", {"action": "set_sections", "section": "一"})["tool"], "set_question_sections"
        )
        self.assertEqual(
            invoke("manage_folder", {"action": "update_paper_folder", "paper": "latest", "name": "卷"})["tool"],
            "update_paper_folder",
        )

        # 5. manage_workbench 无 action 冲突
        self.assertEqual(
            invoke("manage_workbench", {"action": "read", "include_images": True})["tool"], "read_workbench"
        )
        res_acc = invoke("manage_workbench", {"action": "accept", "proposal_id": "pr1"})
        self.assertEqual(
            res_acc, {"tool": "decide_workbench_proposal", "args": {"proposal_id": "pr1", "action": "accept"}}
        )
        res_brej = invoke("manage_workbench", {"action": "batch_reject", "proposal_ids": ["pr1"], "reason": "bad"})
        self.assertEqual(
            res_brej,
            {"tool": "decide_workbench_batch", "args": {"proposal_ids": ["pr1"], "reason": "bad", "action": "reject"}},
        )

        # 6. manage_handoff figure_action 透传
        res_stage = invoke("manage_handoff", {"action": "stage_figure", "staged_path": "a.png", "figure_action": "add"})
        self.assertEqual(
            res_stage, {"tool": "stage_figure_restoration", "args": {"staged_path": "a.png", "action": "add"}}
        )
        self.assertEqual(
            invoke("manage_handoff", {"action": "material_handoff", "paper_id": "p1"})["tool"], "material_handoff"
        )

        # 7. 非法 action 报错
        for bad_tool in ("manage_system", "manage_scan_layout", "manage_workbench", "manage_handoff"):
            with self.assertRaises(tiyouju.CliError):
                invoke(bad_tool, {"action": "nonexistent"})

    def test_cross_profile_tools_call_compatibility(self):
        class StubClient:
            agent = "test-agent"

            def get(self, path: str) -> dict:
                if path.startswith("/api/library/usage"):
                    return {"batches": []}
                raise AssertionError(f"Unexpected GET {path}")

        client = StubClient()
        # 在 compact 档位下仍可直接调用旧工具名
        legacy_reply = tiyouju.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {"name": "list_exam_usage", "arguments": {}},
            },
            profile="compact",
        )
        assert legacy_reply is not None
        self.assertFalse(legacy_reply["result"]["isError"])

        # 在 core 档位下也可直接调用新 compact 聚合工具名
        compact_reply = tiyouju.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {"name": "manage_drafts", "arguments": {"action": "exam_usage"}},
            },
            profile="core",
        )
        assert compact_reply is not None
        self.assertFalse(compact_reply["result"]["isError"])
