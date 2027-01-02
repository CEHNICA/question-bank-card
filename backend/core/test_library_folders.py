"""Tests for persistent Eagle folders, book section organization, personal tag groups, CLI & MCP."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
from pathlib import Path
from unittest import mock

from django.test import LiveServerTestCase, override_settings
from django.utils import timezone

from . import library, library_folders, library_question_editor, library_tag_groups
from .models import LibraryTag, LibraryTagGroup, Paper, PublishedQuestion, Question

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("tiyouju_cli", ROOT / "tiyouju_cli.py")
cli = importlib.util.module_from_spec(_spec)
sys.modules.setdefault("tiyouju_cli", cli)
_spec.loader.exec_module(cli)


def _run_cli(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), mock.patch.object(cli, "configure_streams"):
        code = cli.main(list(argv))
    return code, out.getvalue(), err.getvalue()


def _run_json(*argv: str):
    code, out, err = _run_cli(*argv, "--json")
    return code, (json.loads(out) if out.strip() else None), err


@override_settings(STATIC_URL="/static/")
class LibraryFoldersAndTagGroupsTests(LiveServerTestCase):
    host = "127.0.0.1"

    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name)
        override = override_settings(DATA_ROOT=self.temp / "data")
        override.enable()
        self.addCleanup(override.disable)
        env = mock.patch.dict(os.environ, {"TIYOUJU_URL": self.live_server_url, "TIYOUJU_AGENT": ""})
        env.start()
        self.addCleanup(env.stop)

        self.book = Paper.objects.create(
            filename="高中数学思想方法导引.pdf",
            kind="pdf",
            material_type=Paper.MaterialType.BOOK,
            sha256="a" * 64,
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
        )
        self.exam = Paper.objects.create(
            filename="高一期中卷.pdf",
            kind="pdf",
            material_type=Paper.MaterialType.EXAM,
            sha256="b" * 64,
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
        )

        self.q1 = self._publish_question(self.book, 1, "已知 $x > 0$，求 $x + 1/x$ 的最小值。", section="例1")
        self.q2 = self._publish_question(self.book, 2, "解不等式 $x^2 - 3x + 2 < 0$。", section="练习1")
        self.q3 = self._publish_question(self.exam, 1, "求 $\\sin(\\pi/6)$ 的值。", section="一、选择题")

        self.tag_a = LibraryTag.objects.create(name="基本不等式", kind=LibraryTag.Kind.KNOWLEDGE, levels=["高中"])
        self.tag_b = LibraryTag.objects.create(name="配方法", kind=LibraryTag.Kind.METHOD, levels=["高中"])

    def _publish_question(self, paper: Paper, number: int, stem: str, *, section: str = "") -> PublishedQuestion:
        q = Question.objects.create(
            paper=paper,
            number=number,
            section=section,
            question_type="free_response",
            state=Question.State.GREEN,
            stem=stem,
            regions=[{"page_idx": 0, "bbox": [50, 50, 900, 300]}],
        )
        library.approve(q, now=timezone.now(), source="human")
        q.save()
        pub, _ = library.publish(q)
        return pub

    def test_folder_lifecycle_depth_guard_sort_and_undo(self):
        # 1. Create root & child folders via CLI
        code, res1, _ = _run_json("folders", "create", "高一专题")
        self.assertEqual(code, 0, res1)
        root_id = res1["user_folders"][0]["id"]

        code, res2, _ = _run_json("folders", "create", "不等式专题", "--parent", "高一专题")
        self.assertEqual(code, 0, res2)
        child_id = [f["id"] for f in res2["user_folders"] if f["name"] == "不等式专题"][0]

        # 8-level max depth enforcement (1..8 allowed, 9 -> fail)
        parent = child_id
        for level in range(3, 9):
            code, _, _ = _run_json("folders", "create", f"第{level}层", "--parent", parent)
            self.assertEqual(code, 0)
            parent = f"第{level}层"
        code, err9, _ = _run_json("folders", "create", "第9层", "--parent", "第8层")
        self.assertEqual(code, 1)
        self.assertIn("8 层", err9["error"])

        # 2. Prevent cycle move
        code, cycle_err, _ = _run_json("folders", "move", root_id, "--parent", child_id)
        self.assertEqual(code, 1)
        self.assertIn("自身或其子文件夹", cycle_err["error"])

        # 3. Add & remove questions by short ID and UUID, then set sort
        q1_short = library.short_id_for(self.q1.pk)
        code, added, _ = _run_json("folders", "add", "不等式专题", q1_short, str(self.q2.pk))
        self.assertEqual(code, 0, added)
        target_uf = [f for f in added["user_folders"] if f["id"] == child_id][0]
        self.assertEqual(set(target_uf["questionIds"]), {str(self.q1.pk), str(self.q2.pk)})

        code, removed, _ = _run_json("folders", "remove", child_id, q1_short)
        self.assertEqual(code, 0, removed)
        target_uf = [f for f in removed["user_folders"] if f["id"] == child_id][0]
        self.assertEqual(target_uf["questionIds"], [str(self.q2.pk)])

        # Undo remove -> q1 is back in folder
        code, undone, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0, undone)
        target_uf = [f for f in undone["user_folders"] if f["id"] == child_id][0]
        self.assertEqual(set(target_uf["questionIds"]), {str(self.q1.pk), str(self.q2.pk)})

        # Sort mode + default reset
        code, sorted_res, _ = _run_json("folders", "sort", "section:folders", "name")
        self.assertEqual(code, 0, sorted_res)
        self.assertEqual(sorted_res["sort_modes"]["section:folders"], "name")

        code, reset_res, _ = _run_json("folders", "sort", "section:folders", "default")
        self.assertEqual(code, 0, reset_res)
        self.assertNotIn("section:folders", reset_res["sort_modes"])

        # Rename & delete + undo delete
        code, ren_res, _ = _run_json("folders", "rename", child_id, "基本不等式")
        self.assertEqual(code, 0)
        self.assertEqual([f["name"] for f in ren_res["user_folders"] if f["id"] == child_id][0], "基本不等式")

        code, del_res, _ = _run_json("folders", "delete", root_id)
        self.assertEqual(code, 0)
        self.assertEqual(del_res["user_folders"], [])

        code, undo_del, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0)
        self.assertEqual(len(undo_del["user_folders"]), 8)

    def test_set_section_updates_book_tree_keeps_approval_and_supports_undo(self):
        map_file = self.temp / "sections.json"
        map_file.write_text(
            json.dumps(
                {
                    library.short_id_for(self.q1.pk): "第1节 基本不等式 · 例题",
                    str(self.q2.pk): "第1节 基本不等式 · 巩固练习",
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        code, res, _ = _run_json("folders", "set-section", "--map-file", str(map_file))
        self.assertEqual(code, 0, res)

        self.q1.refresh_from_db()
        self.q2.refresh_from_db()
        self.assertEqual(self.q1.content["section"], "第1节 基本不等式 · 例题")
        self.assertEqual(self.q2.content["section"], "第1节 基本不等式 · 巩固练习")
        # Does not create a new publication version and keeps linked Question approval current
        self.assertEqual(PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).count(), 3)
        q1_card = Question.objects.get(pk=self.q1.question_id)
        self.assertEqual(q1_card.section, "第1节 基本不等式 · 例题")
        self.assertTrue(library.approval_is_current(q1_card))

        # Tree endpoint aggregates compound sections for the book
        books = res["tree"]["books"]
        self.assertEqual(len(books), 1)
        self.assertEqual(books[0]["sections"][0]["name"], "第1节 基本不等式")
        sub_names = {c["name"] for c in books[0]["sections"][0]["children"]}
        self.assertEqual(sub_names, {"例题", "巩固练习"})

        # Undo restores original section values
        code, undone, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0, undone)
        self.q1.refresh_from_db()
        self.q2.refresh_from_db()
        self.assertEqual(self.q1.content["section"], "例1")
        self.assertEqual(self.q2.content["section"], "练习1")

    def test_paper_rename_type_switch_and_fix_section(self):
        # Switch exam -> book and rename
        code, res, _ = _run_json("folders", "paper", str(self.exam.pk)[:8], "--name", "高一期中汇编", "--type", "book")
        self.assertEqual(code, 0, res)
        self.exam.refresh_from_db()
        self.assertEqual(self.exam.display_name, "高一期中汇编")
        self.assertEqual(self.exam.material_type, Paper.MaterialType.BOOK)

        # Draft card fix --section
        draft = Question.objects.create(
            paper=self.exam,
            number=99,
            question_type="fill_blank",
            state=Question.State.GREEN,
            stem="填空 $1+1=$____。",
            regions=[{"page_idx": 0, "bbox": [50, 350, 900, 500]}],
        )
        code, fix_res, _ = _run_json("fix", str(self.exam.pk)[:8], f"#{draft.pk}", "--section", "第2章 · 练习")
        self.assertEqual(code, 0, fix_res)
        draft.refresh_from_db()
        self.assertEqual(draft.section, "第2章 · 练习")

    def test_personal_tag_groups_crud_and_undo(self):
        code, created, _ = _run_json(
            "folders", "tag-group", "create", "期末高频", "--tags", "基本不等式", str(self.tag_b.pk)
        )
        self.assertEqual(code, 0, created)
        self.assertEqual(len(created["groups"]), 1)
        gid = created["groups"][0]["id"]
        self.assertEqual({t["name"] for t in created["groups"][0]["tags"]}, {"基本不等式", "配方法"})

        code, removed, _ = _run_json("folders", "tag-group", "remove-tags", "期末高频", "基本不等式")
        self.assertEqual(code, 0, removed)
        self.assertEqual([t["name"] for t in removed["groups"][0]["tags"]], ["配方法"])

        code, renamed, _ = _run_json("folders", "tag-group", "rename", gid, "考前必刷")
        self.assertEqual(code, 0, renamed)
        self.assertEqual(renamed["groups"][0]["name"], "考前必刷")

        code, undone, _ = _run_json("folders", "tag-group", "undo")
        self.assertEqual(code, 0, undone)
        self.assertEqual(undone["groups"][0]["name"], "期末高频")

        # Catalogue endpoint remains free of legacy groups field
        code, cat = 0, self.client.get("/api/library/tags", HTTP_X_QB_REQUEST="1").json()
        self.assertEqual(code, 0)
        self.assertNotIn("groups", cat)

    def test_mcp_folder_tools_and_sync_stale_guard(self):
        client = cli.Client(self.live_server_url, agent="测试MCP")
        # 1. list_folders via MCP
        reply = cli.mcp_handle(
            client,
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_folders", "arguments": {}}},
        )
        self.assertFalse(reply["result"]["isError"])
        data = json.loads(reply["result"]["content"][0]["text"])
        self.assertIn("tree", data)

        # 2. manage_folder create + set_question_sections + update_paper_folder + manage_tag_groups
        reply2 = cli.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "manage_folder",
                    "arguments": {
                        "action": "create",
                        "name": "MCP文件夹",
                        "question_ids": [library.short_id_for(self.q3.pk)],
                    },
                },
            },
        )
        self.assertFalse(reply2["result"]["isError"])
        res2 = json.loads(reply2["result"]["content"][0]["text"])
        self.assertEqual(res2["user_folders"][0]["questionIds"], [str(self.q3.pk)])

        # Stale frontend sync with older revision does not overwrite server changes
        stale_sync = library_folders.mutate({"action": "sync", "revision": 0, "user_folders": []})
        self.assertTrue(stale_sync["stale"])
        self.assertEqual(len(stale_sync["user_folders"]), 1)

        reply3 = cli.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "set_question_sections",
                    "arguments": {"section": "第3章 · 综合", "question_ids": [library.short_id_for(self.q1.pk)]},
                },
            },
        )
        self.assertFalse(reply3["result"]["isError"])
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.content["section"], "第3章 · 综合")

        reply4 = cli.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "update_paper_folder",
                    "arguments": {"paper": str(self.exam.pk)[:8], "material_type": "book"},
                },
            },
        )
        self.assertFalse(reply4["result"]["isError"])
        self.exam.refresh_from_db()
        self.assertEqual(self.exam.material_type, Paper.MaterialType.BOOK)

        reply5 = cli.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "manage_tag_groups",
                    "arguments": {"action": "create_group", "name": "MCP分组", "tag_ids": ["基本不等式"]},
                },
            },
        )
        self.assertFalse(reply5["result"]["isError"])
        self.assertEqual(LibraryTagGroup.objects.filter(name="MCP分组").count(), 1)

    def test_sync_and_remove_preserve_doc_override_sections(self):
        book_id = str(self.book.pk)
        q1_id = str(self.q1.pk)
        synced = library_folders.mutate(
            {
                "action": "sync",
                "revision": 0,
                "doc_overrides": {
                    book_id: {
                        "added": [q1_id],
                        "removed": [],
                        "sections": {
                            q1_id: {
                                "chapterKey": "1",
                                "chapterNo": 1,
                                "sectionName": "1.1 集合的概念",
                                "sectionMatchMode": "exact",
                                "label": "1.1 集合的概念",
                            }
                        },
                    }
                },
            }
        )
        self.assertEqual(synced["doc_overrides"][book_id]["added"], [q1_id])
        self.assertEqual(synced["doc_overrides"][book_id]["sections"][q1_id]["sectionName"], "1.1 集合的概念")

        removed = library_folders.mutate(
            {"action": "remove_questions", "target_id": f"book:{book_id}", "question_ids": [q1_id]}
        )
        self.assertEqual(removed["doc_overrides"][book_id]["removed"], [q1_id])
        self.assertNotIn("sections", removed["doc_overrides"][book_id])

    def test_sync_preserves_sort_order_and_manual_mode(self):
        synced = library_folders.mutate(
            {
                "action": "sync",
                "revision": 0,
                "user_folders": [
                    {"id": "uf_a", "name": "甲", "parentId": None, "questionIds": [], "createdAt": 1, "sortOrder": 20},
                    {"id": "uf_b", "name": "乙", "parentId": None, "questionIds": [], "createdAt": 2, "sortOrder": 10},
                ],
                "smart_folders": [
                    {"id": "csf_a", "name": "视图", "parentId": None, "filter": {}, "createdAt": 3, "sortOrder": 5}
                ],
                "sort_modes": {"section:folders": "manual"},
                "paper_sort_mode": "manual",
            }
        )
        by_id = {f["id"]: f for f in synced["user_folders"]}
        self.assertEqual(by_id["uf_a"]["sortOrder"], 20)
        self.assertEqual(by_id["uf_b"]["sortOrder"], 10)
        self.assertEqual(synced["smart_folders"][0]["sortOrder"], 5)
        self.assertEqual(synced["sort_modes"]["section:folders"], "manual")
        self.assertEqual(synced["paper_sort_mode"], "manual")

        sorted_res = library_folders.mutate({"action": "set_sort", "target_id": "section:folders", "mode": "manual"})
        self.assertEqual(sorted_res["sort_modes"]["section:folders"], "manual")

    def test_move_doc_unified_tree_cycle_depth_and_delete_release(self):
        book_node = f"book:{self.book.pk}"
        exam_node = f"paper:{self.exam.pk}"
        code, created, _ = _run_json("folders", "create", "一轮复习")
        self.assertEqual(code, 0, created)
        topic_id = created["user_folders"][0]["id"]

        # Move book into topic folder -> tree shows it inside placed_docs, parent count includes book's questions
        code, moved, _ = _run_json("folders", "move", book_node, "--parent", topic_id)
        self.assertEqual(code, 0, moved)
        self.assertEqual(moved["doc_placements"][str(self.book.pk)]["parentId"], topic_id)
        topic_tree = moved["tree"]["user_folders"][0]
        self.assertEqual(len(topic_tree["placed_docs"]), 1)
        self.assertEqual(topic_tree["placed_docs"][0]["id"], str(self.book.pk))
        self.assertEqual(topic_tree["count"], 2)

        # Prevent cycle: cannot move topic folder inside book that is already inside topic folder
        code, cycle_err, _ = _run_json("folders", "move", topic_id, "--parent", book_node)
        self.assertEqual(code, 1)
        self.assertIn("自身或其子文件夹", cycle_err["error"])

        # Move exam to section:folders root
        code, root_doc, _ = _run_json("folders", "move", exam_node)
        self.assertEqual(code, 0, root_doc)
        self.assertEqual(root_doc["doc_placements"][str(self.exam.pk)]["parentId"], "section:folders")
        self.assertEqual([d["id"] for d in root_doc["tree"]["root_placed_docs"]], [str(self.exam.pk)])

        # Deleting topic folder releases book back to default group without deleting book or questions
        code, deleted, _ = _run_json("folders", "delete", topic_id)
        self.assertEqual(code, 0, deleted)
        self.assertNotIn(str(self.book.pk), deleted["doc_placements"])
        self.assertEqual(PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).count(), 3)

        # Undo restores both folder and doc placement
        code, undone, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0, undone)
        self.assertEqual(undone["doc_placements"][str(self.book.pk)]["parentId"], topic_id)

        # Reset back to default group
        code, reset_doc, _ = _run_json("folders", "move", book_node, "--parent", "default")
        self.assertEqual(code, 0, reset_doc)
        self.assertNotIn(str(self.book.pk), reset_doc["doc_placements"])

        # Depth limit guard when moving deep subtree into nested folder
        cur_parent = topic_id
        for idx in range(6):
            code, res_c, _ = _run_json("folders", "create", f"深层{idx}", "--parent", cur_parent)
            self.assertEqual(code, 0, res_c)
            cur_parent = res_c["user_folders"][-1]["id"]
        # topic(1) + 6 levels = 7 levels total; placing book under level 7 -> depth 8 ok; placing inside another child fails
        code, deep_ok, _ = _run_json("folders", "move", book_node, "--parent", cur_parent)
        self.assertEqual(code, 0, deep_ok)
        code, err_over, _ = _run_json("folders", "create", "超限子夹", "--parent", book_node)
        self.assertEqual(code, 1)
        self.assertIn("8 层", err_over["error"])

    def test_reorder_mixed_siblings_and_custom_tree_toggle(self):
        code, r1, _ = _run_json("folders", "create", "专题甲")
        self.assertEqual(code, 0, r1)
        code, r2, _ = _run_json("folders", "create", "专题乙")
        self.assertEqual(code, 0, r2)
        exam_node = f"paper:{self.exam.pk}"
        code, _, _ = _run_json("folders", "move", exam_node)
        self.assertEqual(code, 0)

        code, reordered, _ = _run_json("folders", "reorder", "section:folders", exam_node, "专题乙", "专题甲")
        self.assertEqual(code, 0, reordered)
        self.assertEqual(reordered["sort_modes"]["section:folders"], "manual")
        self.assertEqual(reordered["doc_placements"][str(self.exam.pk)]["sortOrder"], 0)
        by_name = {f["name"]: f for f in reordered["user_folders"]}
        self.assertEqual(by_name["专题乙"]["sortOrder"], 10)
        self.assertEqual(by_name["专题甲"]["sortOrder"], 20)

        # Reject non-sibling item in reorder
        code, err_non, _ = _run_json("folders", "reorder", "section:folders", "不存在的文件夹")
        self.assertEqual(code, 1)
        self.assertIn("不属于目标父级", err_non["error"])

        # Custom tree toggle on book
        code, ct_on, _ = _run_json("folders", "custom-tree", str(self.book.pk)[:8], "on")
        self.assertEqual(code, 0, ct_on)
        self.assertIn(str(self.book.pk), ct_on["custom_tree_docs"])
        book_entry = [b for b in ct_on["tree"]["books"] if b["id"] == str(self.book.pk)][0]
        self.assertTrue(book_entry["custom_tree"])
        self.assertEqual(book_entry["sections"], [])

        code, ct_off, _ = _run_json("folders", "custom-tree", str(self.book.pk)[:8], "off")
        self.assertEqual(code, 0, ct_off)
        self.assertNotIn(str(self.book.pk), ct_off["custom_tree_docs"])

    def test_apply_tree_dry_run_id_stability_sync_sections_and_single_undo(self):
        book_node = f"book:{self.book.pk}"
        q1_short = library.short_id_for(self.q1.pk)
        tree_file = self.temp / "book_tree.json"
        tree_payload = [
            {
                "name": "第1篇 函数与不等式",
                "children": [
                    {
                        "name": "第1章 基本不等式",
                        "children": [
                            {
                                "name": "核心题型",
                                "children": [
                                    {"name": "最值问题", "children": [{"name": "例题组", "questions": [q1_short]}]}
                                ],
                            }
                        ],
                    },
                    {"name": "第2章 空章节保留"},
                ],
            }
        ]
        tree_file.write_text(json.dumps(tree_payload, ensure_ascii=False), encoding="utf-8")

        # 1. Dry run leaves state untouched
        code, dry_res, _ = _run_json(
            "folders", "apply-tree", "--file", str(tree_file), "--root", book_node, "--sync-sections", "--dry-run"
        )
        self.assertEqual(code, 0, dry_res)
        self.assertTrue(dry_res["dry_run"])
        self.assertEqual(dry_res["summary"]["folders_created"], 6)
        self.assertEqual(dry_res["summary"]["questions_assigned"], 1)
        self.assertEqual(dry_res["summary"]["sections_to_update"], 1)
        self.assertEqual(dry_res["summary"]["max_depth_used"], 7)  # book(2) + 5 levels = 7 <= 8
        self.assertEqual(library_folders.overview()["user_folders"], [])

        # 2. Real apply with --sync-sections
        code, applied, _ = _run_json(
            "folders", "apply-tree", "--file", str(tree_file), "--root", book_node, "--sync-sections"
        )
        self.assertEqual(code, 0, applied)
        self.assertIn(str(self.book.pk), applied["custom_tree_docs"])
        self.assertEqual(applied["sort_modes"][book_node], "manual")
        self.assertEqual(len(applied["user_folders"]), 6)

        # Verify section synced without creating a new PublishedQuestion version or losing approval
        self.q1.refresh_from_db()
        self.assertIn("第1篇 函数与不等式 / 第1章 基本不等式", self.q1.content["section"])
        self.assertEqual(PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).count(), 3)
        q1_card = Question.objects.get(pk=self.q1.question_id)
        self.assertTrue(library.approval_is_current(q1_card))

        # 3. Re-apply same tree preserves folder IDs (folders_updated=6, created=0)
        old_ids = {f["name"]: f["id"] for f in applied["user_folders"]}
        code, reapplied, _ = _run_json("folders", "apply-tree", "--file", str(tree_file), "--root", book_node)
        self.assertEqual(code, 0, reapplied)
        self.assertEqual(reapplied["summary"]["folders_updated"], 6)
        self.assertEqual(reapplied["summary"]["folders_created"], 0)
        new_ids = {f["name"]: f["id"] for f in reapplied["user_folders"]}
        self.assertEqual(old_ids, new_ids)

        # 4. Merge mode preserves unmentioned sibling
        merge_file = self.temp / "merge_tree.json"
        merge_file.write_text(
            json.dumps([{"name": "第2篇 新增篇", "questions": [str(self.q2.pk)]}], ensure_ascii=False), encoding="utf-8"
        )
        code, merged, _ = _run_json(
            "folders", "apply-tree", "--file", str(merge_file), "--root", book_node, "--mode", "merge"
        )
        self.assertEqual(code, 0, merged)
        self.assertEqual(len(merged["user_folders"]), 7)

        # Undo merge, undo reapplied, undo initial apply (which also rolls back section!)
        _run_json("folders", "undo")
        _run_json("folders", "undo")
        code, final_undo, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0, final_undo)
        self.assertEqual(final_undo["user_folders"], [])
        self.assertNotIn(str(self.book.pk), final_undo["custom_tree_docs"])
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.content["section"], "例1")

    def test_mcp_apply_folder_tree_and_doc_tools(self):
        client = cli.Client(self.live_server_url, agent="测试MCP")
        reply = cli.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "apply_folder_tree",
                    "arguments": {
                        "root": "section:folders",
                        "tree": [
                            {
                                "name": "高一数学总库",
                                "docs": [f"book:{self.book.pk}"],
                                "children": [{"name": "必刷题", "questions": [library.short_id_for(self.q3.pk)]}],
                            }
                        ],
                    },
                },
            },
        )
        self.assertFalse(reply["result"]["isError"], reply)
        res = json.loads(reply["result"]["content"][0]["text"])
        root_uf = [f for f in res["user_folders"] if f["name"] == "高一数学总库"][0]
        self.assertEqual(res["doc_placements"][str(self.book.pk)]["parentId"], root_uf["id"])

        reply2 = cli.mcp_handle(
            client,
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "manage_folder",
                    "arguments": {
                        "action": "reorder",
                        "parent_id": root_uf["id"],
                        "order": [f"book:{self.book.pk}", "必刷题"],
                    },
                },
            },
        )
        self.assertFalse(reply2["result"]["isError"], reply2)
        res2 = json.loads(reply2["result"]["content"][0]["text"])
        self.assertEqual(res2["doc_placements"][str(self.book.pk)]["sortOrder"], 0)
        child_uf = [f for f in res2["user_folders"] if f["name"] == "必刷题"][0]
        self.assertEqual(child_uf["sortOrder"], 10)

    def test_tree_extracts_only_book_section_and_folder_question_ids_queries_once(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        created = library_folders.mutate(
            {"action": "create", "name": "合集", "question_ids": [str(self.q1.pk), str(self.q3.pk)]}
        )
        folder_id = created["user_folders"][0]["id"]
        with CaptureQueriesContext(connection) as tree_queries:
            overview = library_folders.overview()
        sql = " ".join(q["sql"] for q in tree_queries)
        self.assertNotIn('"core_publishedquestion"."content" AS', sql)
        book_entry = next(b for b in overview["tree"]["books"] if b["id"] == str(self.book.pk))
        self.assertEqual({s["name"] for s in book_entry["sections"]}, {"例1", "练习1"})

        with CaptureQueriesContext(connection) as folder_queries:
            ids = library_folders.folder_question_ids(folder_id)
        pub_queries = [q for q in folder_queries if '"core_publishedquestion"' in q["sql"]]
        self.assertEqual(len(pub_queries), 1)
        self.assertEqual(set(ids), {str(self.q1.pk), str(self.q3.pk)})

    def test_tree_counts_only_existing_questions_matching_folder_scope(self):
        """旧教材删除后留下的失效题号引用：树计数只算仍在库的题，与按文件夹筛选结果一致。"""
        stale_a = "00000000-0000-0000-0000-000000000001"
        stale_b = "00000000-0000-0000-0000-000000000002"
        state = library_folders._load_unlocked()
        state["user_folders"].extend(
            [
                {"id": "uf_stale_root", "name": "旧章节", "parentId": None, "questionIds": [str(self.q1.pk), stale_a]},
                {"id": "uf_stale_child", "name": "旧小节", "parentId": "uf_stale_root", "questionIds": [stale_b]},
            ]
        )
        library_folders._save_unlocked(state)

        tree = library_folders.overview()["tree"]
        folder = next(f for f in tree["user_folders"] if f["id"] == "uf_stale_root")
        self.assertEqual(folder["direct_count"], 1)
        self.assertEqual(folder["count"], 1)
        self.assertEqual(folder["children"][0]["count"], 0)
        self.assertEqual(library_folders.folder_question_ids("uf_stale_root"), [str(self.q1.pk)])
        self.assertEqual(library_folders.folder_question_ids("uf_stale_child"), [])

    def _edit_stem(self, publication: PublishedQuestion, stem: str) -> PublishedQuestion:
        data = library_question_editor.editor_data(publication)
        payload = {
            key: data[key] for key in ("revision", "content_hash", "stem", "options", "question_type", "body_mode")
        }
        payload["stem"] = stem
        updated, created, _revision = library_question_editor.save(publication, payload)
        self.assertTrue(created)
        return updated

    def test_question_edit_carries_user_folder_and_doc_override_refs(self):
        created = library_folders.mutate(
            {"action": "create", "name": "二元一次方程组的解法", "question_ids": [str(self.q1.pk), str(self.q2.pk)]}
        )
        folder_id = next(f["id"] for f in created["user_folders"] if f["name"] == "二元一次方程组的解法")
        state = library_folders._load_unlocked()
        state["doc_overrides"][str(self.exam.pk)] = {
            "added": [str(self.q1.pk)],
            "removed": [str(self.q3.pk)],
            "sections": {str(self.q1.pk): {"label": "一、选择题"}},
        }
        library_folders._save_unlocked(state)

        updated = self._edit_stem(self.q1, "修改题干后仍应留在原文件夹中。")
        self.assertNotEqual(str(updated.pk), str(self.q1.pk))
        self.q1.refresh_from_db()
        self.assertEqual(self.q1.status, PublishedQuestion.Status.SUPERSEDED)

        overview = library_folders.overview()
        folder = next(f for f in overview["user_folders"] if f["id"] == folder_id)
        self.assertEqual(folder["questionIds"], [str(updated.pk), str(self.q2.pk)])
        node = next(f for f in overview["tree"]["user_folders"] if f["id"] == folder_id)
        self.assertEqual(node["direct_count"], 2)
        self.assertEqual(node["count"], 2)
        self.assertEqual(set(library_folders.folder_question_ids(folder_id)), {str(updated.pk), str(self.q2.pk)})

        override = overview["doc_overrides"][str(self.exam.pk)]
        self.assertEqual(override["added"], [str(updated.pk)])
        self.assertEqual(override["removed"], [str(self.q3.pk)])
        self.assertEqual(override["sections"], {str(updated.pk): {"label": "一、选择题"}})

    def test_overview_repairs_legacy_superseded_folder_refs(self):
        updated = self._edit_stem(self.q1, "修复旧版本引用，让文件夹计数与列表一致。")
        state = library_folders._load_unlocked()
        revision = state["revision"]
        state["user_folders"].append(
            {
                "id": "uf_legacy_edit_ref",
                "name": "旧引用文件夹",
                "parentId": None,
                "questionIds": [str(self.q1.pk), str(self.q2.pk)],
            }
        )
        state["doc_overrides"][str(self.exam.pk)] = {
            "added": [str(self.q1.pk)],
            "removed": [],
            "sections": {str(self.q1.pk): {"label": "旧章节"}},
        }
        library_folders._save_unlocked(state)

        overview = library_folders.overview()
        self.assertEqual(overview["revision"], revision + 1)
        folder = next(f for f in overview["user_folders"] if f["id"] == "uf_legacy_edit_ref")
        self.assertEqual(folder["questionIds"], [str(updated.pk), str(self.q2.pk)])
        node = next(f for f in overview["tree"]["user_folders"] if f["id"] == "uf_legacy_edit_ref")
        self.assertEqual(node["direct_count"], 2)
        self.assertEqual(node["count"], 2)
        override = overview["doc_overrides"][str(self.exam.pk)]
        self.assertEqual(override["added"], [str(updated.pk)])
        self.assertEqual(override["sections"], {str(updated.pk): {"label": "旧章节"}})

    def test_folder_merge_intersect_cli_and_safe_doc_delete(self):
        # A: q1,q2 + 子夹 C(q3)；B: q2,q3；把教材挂到 A 下，模拟带挂载资料的并集
        res_a = library_folders.mutate(
            {"action": "create", "name": "A", "question_ids": [str(self.q1.pk), str(self.q2.pk)]}
        )
        a_id = next(f["id"] for f in res_a["user_folders"] if f["name"] == "A")
        res_b = library_folders.mutate(
            {"action": "create", "name": "B", "question_ids": [str(self.q2.pk), str(self.q3.pk)]}
        )
        b_id = next(f["id"] for f in res_b["user_folders"] if f["name"] == "B")
        res_c = library_folders.mutate(
            {"action": "create", "name": "C", "parent_id": a_id, "question_ids": [str(self.q3.pk)]}
        )
        c_id = next(f["id"] for f in res_c["user_folders"] if f["name"] == "C")
        library_folders.mutate({"action": "move_doc", "doc_id": str(self.book.pk), "parent_id": a_id})

        # CLI 并集：source A 并入 target B，保留目标名称/位置，子夹与挂载资料改挂，可撤销
        code, merged, _ = _run_json("folders", "merge", "A", "--into", "B", "--name", "B合并")
        self.assertEqual(code, 0, merged)
        self.assertEqual(merged["source_id"], a_id)
        self.assertEqual(merged["target_id"], b_id)
        self.assertEqual(merged["question_count"], 3)
        target = next(f for f in merged["user_folders"] if f["id"] == b_id)
        self.assertEqual(target["name"], "B合并")
        self.assertEqual(set(target["questionIds"]), {str(self.q1.pk), str(self.q2.pk), str(self.q3.pk)})
        self.assertFalse(any(f["id"] == a_id for f in merged["user_folders"]))
        self.assertEqual(next(f for f in merged["user_folders"] if f["id"] == c_id)["parentId"], b_id)
        self.assertEqual(merged["doc_placements"][str(self.book.pk)]["parentId"], b_id)

        # 撤销并集
        code, undone, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0, undone)
        self.assertEqual(next(f for f in undone["user_folders"] if f["id"] == c_id)["parentId"], a_id)
        self.assertEqual(undone["doc_placements"][str(self.book.pk)]["parentId"], a_id)

        # CLI 交集：A(子树含 book 的 q1,q2 + C 的 q3) ∩ B(q2,q3) = q2,q3，新建同级夹不改原夹
        code, inter, _ = _run_json("folders", "intersect", a_id, b_id)
        self.assertEqual(code, 0, inter)
        created = inter["created_folder"]
        self.assertEqual(created["name"], "A ∩ B")
        self.assertEqual(created["parentId"], None)
        self.assertEqual(set(created["questionIds"]), {str(self.q2.pk), str(self.q3.pk)})
        self.assertEqual({f["name"] for f in inter["user_folders"] if f["parentId"] is None}, {"A", "B", "A ∩ B"})
        code, undone, _ = _run_json("folders", "undo")
        self.assertEqual(code, 0, undone)
        self.assertFalse(any(f["name"] == "A ∩ B" for f in undone["user_folders"]))

        # 后端防错：试卷/教材不能移入错配的默认分组；历史错配 placement 读取时自动归位
        with self.assertRaises(library_folders.FolderError):
            library_folders.mutate({"action": "move_doc", "doc_id": str(self.exam.pk), "parent_id": "group:books"})
        state = library_folders._load_unlocked()
        state["doc_placements"][str(self.exam.pk)] = {"parentId": "group:books"}
        library_folders._save_unlocked(state)
        self.assertEqual(
            library_folders._effective_doc_parent(
                str(self.exam.pk),
                Paper.MaterialType.EXAM,
                state["doc_placements"],
                {f["id"] for f in state["user_folders"]},
                {str(self.book.pk): "book", str(self.exam.pk): "exam"},
            ),
            "group:papers",
        )

        # CLI 删除资料文件夹：默认只归档文件夹，不删题
        code, deleted, _ = _run_json("folders", "delete-doc", str(self.book.pk)[:8])
        self.assertEqual(code, 0, deleted)
        self.book.refresh_from_db()
        self.assertTrue(self.book.archived)
        self.assertTrue(self.book.folder_hidden)
        self.assertEqual(deleted["withdrawn_count"], 0)
        self.assertTrue(deleted["folder_hidden"])
        tree = library_folders.overview()["tree"]
        self.assertFalse(any(b["id"] == str(self.book.pk) for b in tree["books"]))
        self.assertEqual(
            PublishedQuestion.objects.filter(paper=self.book, status=PublishedQuestion.Status.PUBLISHED).count(), 2
        )
        # 显式 --delete-questions 才把题目移入回收站
        self.book.archived = False
        self.book.folder_hidden = False
        self.book.save(update_fields=["archived", "folder_hidden"])
        code, deleted2, _ = _run_json("folders", "delete-doc", str(self.book.pk)[:8], "--delete-questions")
        self.assertEqual(code, 0, deleted2)
        self.assertEqual(deleted2["withdrawn_count"], 2)
        self.assertEqual(
            PublishedQuestion.objects.filter(paper=self.book, status=PublishedQuestion.Status.PUBLISHED).count(), 0
        )

    def test_mcp_folder_merge_intersect_and_archive_doc(self):
        client = cli.Client(self.live_server_url, agent="测试MCP")
        res_a = library_folders.mutate(
            {"action": "create", "name": "MCP-A", "question_ids": [str(self.q1.pk), str(self.q2.pk)]}
        )
        a_id = next(f["id"] for f in res_a["user_folders"] if f["name"] == "MCP-A")
        res_b = library_folders.mutate(
            {"action": "create", "name": "MCP-B", "question_ids": [str(self.q2.pk), str(self.q3.pk)]}
        )
        b_id = next(f["id"] for f in res_b["user_folders"] if f["name"] == "MCP-B")

        def call_mcp(rid, name, arguments):
            reply = cli.mcp_handle(
                client,
                {"jsonrpc": "2.0", "id": rid, "method": "tools/call", "params": {"name": name, "arguments": arguments}},
            )
            self.assertFalse(reply["result"]["isError"], reply)
            return json.loads(reply["result"]["content"][0]["text"])

        # MCP 交集
        inter = call_mcp(21, "manage_folder", {"action": "intersect", "source_id": a_id, "target_id": b_id})
        created = inter["created_folder"]
        self.assertEqual(created["name"], "MCP-A ∩ MCP-B")
        self.assertEqual(set(created["questionIds"]), {str(self.q2.pk)})
        # MCP 并集
        merged = call_mcp(22, "manage_folder", {"action": "merge", "source_id": a_id, "target_id": b_id})
        self.assertEqual(merged["target_id"], b_id)
        self.assertFalse(any(f["id"] == a_id for f in merged["user_folders"]))
        # MCP 删除资料文件夹：默认只归档保留题目
        archived = call_mcp(23, "manage_folder", {"action": "archive_doc", "doc_id": str(self.book.pk)[:8]})
        self.assertTrue(archived["archived"])
        self.assertEqual(archived["withdrawn_count"], 0)
        self.book.refresh_from_db()
        self.assertTrue(self.book.archived)
        self.assertTrue(self.book.folder_hidden)
        self.assertTrue(archived["folder_hidden"])
        self.assertEqual(
            PublishedQuestion.objects.filter(paper=self.book, status=PublishedQuestion.Status.PUBLISHED).count(), 2
        )
        # 显式 delete_questions=true 才下架题目
        self.book.archived = False
        self.book.folder_hidden = False
        self.book.save(update_fields=["archived", "folder_hidden"])
        archived2 = call_mcp(
            24, "manage_folder", {"action": "archive_doc", "doc_id": str(self.book.pk), "delete_questions": True}
        )
        self.assertEqual(archived2["withdrawn_count"], 2)
        self.assertEqual(
            PublishedQuestion.objects.filter(paper=self.book, status=PublishedQuestion.Status.PUBLISHED).count(), 0
        )
        # 工具清单里应能看到新动作与新参数
        listed = cli.mcp_handle(client, {"jsonrpc": "2.0", "id": 25, "method": "tools/list", "params": {}})
        tools = {t["name"]: t for t in listed["result"]["tools"]}
        props = tools["manage_folder"]["inputSchema"]["properties"]
        self.assertIn("merge", props["action"]["enum"])
        self.assertIn("intersect", props["action"]["enum"])
        self.assertIn("archive_doc", props["action"]["enum"])
        self.assertIn("source_id", props)
        self.assertIn("delete_questions", props)

    def test_library_has_analysis_yes_and_no(self):
        # q1 有原卷解析，q2 绑定已保存解析版本，q3 无任何解析。
        self.q1.content = {**dict(self.q1.content or {}), "analysis": "使用基本不等式求最小值。"}
        self.q1.save(update_fields=["content"])
        self.q2.extras = {**dict(self.q2.extras or {}), "solution_id": "sol-demo-001"}
        self.q2.save(update_fields=["extras"])

        res_yes = self.client.get("/api/library?has_analysis=yes&slim=1", HTTP_X_QB_REQUEST="1")
        self.assertEqual(res_yes.status_code, 200)
        yes_ids = {item["id"] for item in res_yes.json().get("items", [])}
        self.assertEqual(yes_ids, {str(self.q1.pk), str(self.q2.pk)})

        res_no = self.client.get("/api/library?has_analysis=no&slim=1", HTTP_X_QB_REQUEST="1")
        self.assertEqual(res_no.status_code, 200)
        no_ids = {item["id"] for item in res_no.json().get("items", [])}
        self.assertEqual(no_ids, {str(self.q3.pk)})
