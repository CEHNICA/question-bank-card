"""P2 focused unit tests: draft --caption symmetry, staged figure restoration, and material handoff."""

from __future__ import annotations

import ast
import importlib.util
import sys
import tempfile
import types
import unittest
import uuid
from datetime import UTC, datetime, timezone as dt_timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tiyouju import (
    MCP_CORE_TOOL_NAMES,
    cmd_handoff,
    cmd_stage_figure,
    mcp_tools_for_profile,
    show_handoff,
    show_stage_figure,
)
from tiyouju.ingest import _save_draft_uploaded_figures
from tiyouju.mcp import mcp_call


class _FakeClient:
    def __init__(self):
        self.agent = "豆包助手"
        self.uploads = []
        self.posts = []
        self.gets = []

    def upload_image(self, path, file_path, fields):
        self.uploads.append((path, str(file_path), dict(fields)))
        return {
            "question": {
                "id": 101,
                "number": 1,
                "state": "green",
                "figures": [{"slot": "stem", "path": "fig1.png"}],
                "figure_review": {"status": "ok", "reason": ""},
            }
        }

    def post(self, path, body):
        self.posts.append((path, dict(body)))
        return {
            "saved": True,
            "question": {
                "id": 101,
                "number": 1,
                "state": "green",
                "figures": [{"slot": "stem", "path": "fig1.png", "caption": "甲图"}],
                "figure_review": {"status": "ok", "reason": ""},
            },
        }

    def get(self, path):
        self.gets.append(path)
        return {
            "paper": {"id": "p-1", "name": "高三模拟卷", "total_questions": 2},
            "summary": {
                "pending_draft_count": 2,
                "doubt_count": 0,
                "staged_figure_count": 0,
                "pending_proposal_count": 0,
                "ready_for_approval": True,
            },
        }


def _load_assistant_workbench_with_mocks(
    data_root: Path, *, paper=None, questions=None, publications=None, proposals=0
):
    """Load backend/core/assistant_workbench.py with lightweight in-memory Django stubs."""
    django_mod = types.ModuleType("django")
    conf_mod = types.ModuleType("django.conf")
    conf_mod.settings = SimpleNamespace(DATA_ROOT=str(data_root))
    db_mod = types.ModuleType("django.db")
    db_mod.transaction = SimpleNamespace(atomic=lambda fn=None: fn)
    utils_mod = types.ModuleType("django.utils")
    utils_mod.timezone = SimpleNamespace(now=lambda: datetime(2026, 12, 18, 12, 0, tzinfo=UTC))

    core_pkg = types.ModuleType("tug_p2_test_core")
    core_pkg.__path__ = [str(REPO_ROOT / "backend" / "core")]

    lib_mod = types.ModuleType("tug_p2_test_core.library")
    lib_sol_mod = types.ModuleType("tug_p2_test_core.library_solutions")
    models_mod = types.ModuleType("tug_p2_test_core.models")

    q_list = list(questions or [])
    pub_list = list(publications or [])

    class _QS:
        def __init__(self, rows):
            self._rows = list(rows)

        def select_related(self, *_args):
            return self

        def select_for_update(self):
            return self

        def filter(self, **kwargs):
            rows = self._rows
            if "pk" in kwargs:
                rows = [r for r in rows if r.pk == kwargs["pk"]]
            if "paper_id" in kwargs:
                rows = [r for r in rows if r.paper_id == kwargs["paper_id"]]
            if "question_id" in kwargs:
                rows = [r for r in rows if getattr(r, "question_id", None) == kwargs["question_id"]]
            if "status" in kwargs:
                rows = [r for r in rows if getattr(r, "status", None) == kwargs["status"]]
            return _QS(rows)

        def values_list(self, field, flat=False):
            values = [getattr(r, field, None) for r in self._rows]
            return values if flat else [(v,) for v in values]

        def order_by(self, *_args):
            return self

        def first(self):
            return self._rows[0] if self._rows else None

        def count(self):
            return len(self._rows)

        def __iter__(self):
            return iter(self._rows)

    class _ProposalQS:
        def filter(self, **_kwargs):
            return SimpleNamespace(count=lambda: proposals)

    class Paper:
        objects = _QS([paper] if paper is not None else [])

    class Question:
        all_objects = _QS(q_list)

    class PublishedQuestion:
        class Status:
            PUBLISHED = "published"

        objects = _QS(pub_list)

    class AssistantProposal:
        class Status:
            PENDING = "pending"
            ACCEPTED = "accepted"
            REJECTED = "rejected"

        objects = _ProposalQS()

    class LibraryJob:
        class Status:
            QUEUED = "queued"
            RUNNING = "running"
            DONE = "done"

        class Executor:
            ASSISTANT = "assistant"

    class LibraryTagSuggestion:
        class Status:
            PENDING = "pending"

    class TeacherActivity:
        pass

    models_mod.Paper = Paper
    models_mod.Question = Question
    models_mod.PublishedQuestion = PublishedQuestion
    models_mod.AssistantProposal = AssistantProposal
    models_mod.LibraryJob = LibraryJob
    models_mod.LibraryTagSuggestion = LibraryTagSuggestion
    models_mod.TeacherActivity = TeacherActivity

    stub_modules = {
        "django": django_mod,
        "django.conf": conf_mod,
        "django.db": db_mod,
        "django.utils": utils_mod,
        "tug_p2_test_core": core_pkg,
        "tug_p2_test_core.library": lib_mod,
        "tug_p2_test_core.library_solutions": lib_sol_mod,
        "tug_p2_test_core.models": models_mod,
    }
    mod_name = "tug_p2_test_core.assistant_workbench"
    spec = importlib.util.spec_from_file_location(mod_name, REPO_ROOT / "backend" / "core" / "assistant_workbench.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, stub_modules):
        spec.loader.exec_module(module)
    return module


class P2DraftCaptionAndViewsTests(unittest.TestCase):
    def test_draft_upload_accepts_caption_in_same_call(self):
        client = _FakeClient()
        question = {"id": 101, "number": 1, "figures": [{"slot": "stem", "path": "old.png"}]}
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            result = _save_draft_uploaded_figures(
                client, question, {1: Path(tmp.name)}, [], captions={1: "甲图"}, layout_maps=(("width", {1: "62mm"}),)
            )
        self.assertTrue(result["saved"])
        self.assertEqual(len(client.uploads), 1)
        self.assertEqual(len(client.posts), 1)
        self.assertEqual(client.posts[0][0], "/api/questions/101/figure-display")
        self.assertEqual(client.posts[0][1]["figures"], [{"index": 0, "caption": "甲图", "width": "62mm"}])

    def test_views_figure_display_allowed_contains_caption(self):
        views_src = (REPO_ROOT / "backend" / "core" / "views.py").read_text(encoding="utf-8")
        tree = ast.parse(views_src)
        allowed_values = None
        for node in ast.walk(tree):
            if isinstance(node, ast.FunctionDef) and node.name == "_apply_figure_display_patches_to_list":
                for stmt in node.body:
                    if (
                        isinstance(stmt, ast.Assign)
                        and any(isinstance(t, ast.Name) and t.id == "allowed" for t in stmt.targets)
                        and isinstance(stmt.value, ast.Set)
                    ):
                        allowed_values = {elt.value for elt in stmt.value.elts if isinstance(elt, ast.Constant)}
        self.assertIsNotNone(allowed_values)
        self.assertIn("caption", allowed_values)


class P2McpAndCliTests(unittest.TestCase):
    def test_mcp_core_includes_p2_tools(self):
        self.assertIn("stage_figure_restoration", MCP_CORE_TOOL_NAMES)
        self.assertIn("material_handoff", MCP_CORE_TOOL_NAMES)
        core_names = {t[0] for t in mcp_tools_for_profile("core")}
        self.assertIn("stage_figure_restoration", core_names)
        self.assertIn("material_handoff", core_names)

    def test_cli_and_mcp_stage_figure_and_handoff(self):
        client = _FakeClient()
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            args = SimpleNamespace(
                file=tmp.name,
                question_id=101,
                publication_id=None,
                action="replace",
                figure_index=1,
                slot="stem",
                caption="清稿图1",
                note="去除涂鸦",
                source_asset="orig.png",
                agent="豆包",
            )
            with patch.object(
                client,
                "post",
                return_value={
                    "staged": True,
                    "item": {"stage_id": "s-1", "number": 1, "action": "replace", "figure_index": 1},
                    "message": "ok",
                },
            ) as mock_post:
                out = cmd_stage_figure(client, args)
                self.assertTrue(out["staged"])
                mock_post.assert_called_once()
                self.assertIn("已暂存清稿图", show_stage_figure(out))

            res, _ = mcp_call(client, "material_handoff", {"paper_id": "11111111-1111-1111-1111-111111111111"})
            self.assertEqual(res["paper"]["name"], "高三模拟卷")
            self.assertIn("资料交接单", show_handoff(res))

            ho = cmd_handoff(client, SimpleNamespace(paper_id="11111111-1111-1111-1111-111111111111"))
            self.assertTrue(ho["summary"]["ready_for_approval"])


class P2WorkbenchStagingAndHandoffTests(unittest.TestCase):
    def test_stage_list_decide_and_material_handoff(self):
        paper_id = uuid.uuid4()
        pub_id = uuid.uuid4()
        paper = SimpleNamespace(pk=paper_id, name="立体几何专项", status="ready", material_type="paper")

        saved_updates = []

        class _DraftQ:
            def __init__(
                self, pk, number, approved, state, figures, flags=None, figure_review=None, publication_id=None
            ):
                self.pk = pk
                self.paper_id = paper_id
                self.number = number
                self.approved = approved
                self.state = state
                self.question_type = "解答题"
                self.stem = f"第 {number} 题题干内容"
                self.figures = figures
                self.flags = flags or []
                self.figure_review = figure_review or {}
                self.needs_check = False
                self.publication_id = publication_id

            def save(self, update_fields=None):
                saved_updates.append((self.pk, list(update_fields or []), list(self.figures)))

        q1 = _DraftQ(1, 1, False, "green", [{"slot": "stem", "path": "q1.png"}])
        q2 = _DraftQ(
            2, 2, False, "yellow", [{"slot": "stem", "path": "q2.png"}], flags=["missing_answer"], publication_id=pub_id
        )
        pub = SimpleNamespace(pk=pub_id, status="published", question_id=2)

        with tempfile.TemporaryDirectory() as tmpdir:
            data_root = Path(tmpdir) / "data"
            src_img = Path(tmpdir) / "clean.png"
            src_img.write_bytes(b"\x89PNG\r\n\x1a\nfake")

            mod = _load_assistant_workbench_with_mocks(
                data_root, paper=paper, questions=[q1, q2], publications=[pub], proposals=3
            )

            staged = mod.stage_figure_restoration(
                {
                    "question_id": 1,
                    "action": "replace",
                    "figure_index": 1,
                    "staged_path": str(src_img),
                    "caption": "清稿图",
                    "note": "去噪",
                    "agent": "豆包助手",
                }
            )
            self.assertTrue(staged["staged"])
            stage_id = staged["item"]["stage_id"]
            self.assertTrue(Path(staged["item"]["staged_path"]).is_file())

            pending = mod.list_staged_figures(paper_id, status="pending")
            self.assertEqual(len(pending), 1)
            self.assertEqual(pending[0]["stage_id"], stage_id)

            handoff = mod.material_handoff(paper_id)
            self.assertEqual(handoff["paper"]["total_questions"], 2)
            self.assertEqual(handoff["summary"]["pending_draft_count"], 2)
            self.assertEqual(handoff["summary"]["doubt_count"], 1)
            self.assertEqual(handoff["summary"]["staged_figure_count"], 1)
            self.assertEqual(handoff["summary"]["pending_proposal_count"], 3)
            self.assertFalse(handoff["summary"]["ready_for_approval"])

            decided = mod.decide_staged_figure(stage_id, paper_id=paper_id, action="adopt", by="老师")
            self.assertTrue(decided["decided"])
            self.assertEqual(decided["applied_mode"], "draft_replaced")
            self.assertEqual(len(saved_updates), 1)
            self.assertEqual(q1.figures[0]["caption"], "清稿图")
            self.assertEqual(len(mod.list_staged_figures(paper_id, status="pending")), 0)

            staged_pub = mod.stage_figure_restoration(
                {
                    "publication_id": str(pub_id),
                    "action": "replace",
                    "figure_index": 1,
                    "staged_path": str(src_img),
                    "agent": "豆包助手",
                }
            )
            decided_pub = mod.decide_staged_figure(
                staged_pub["item"]["stage_id"], paper_id=paper_id, action="adopt", by="老师"
            )
            self.assertEqual(decided_pub["applied_mode"], "library_new_version_required")
            self.assertEqual(len(saved_updates), 1)  # did NOT mutate published card silently


if __name__ == "__main__":
    unittest.main()
