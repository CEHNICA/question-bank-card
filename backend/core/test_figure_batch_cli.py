"""题库配图批量导出/回填 CLI 与 MCP 的端到端测试。"""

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
from PIL import Image, ImageDraw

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


@override_settings(STATIC_URL="/static/")
class FigureBatchCliTests(LiveServerTestCase):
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
            except Exception as error:  # noqa: BLE001 - 服务还在启动，继续等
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
            filename="配图测试卷.pdf",
            kind="pdf",
            sha256="c" * 64,
            source_path=str(self.temp / "s.pdf"),
            render_path=str(self.temp / "s.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        pages = paper_dir(self.paper) / "pages"
        pages.mkdir(parents=True)
        page = Image.new("RGB", (1000, 1000), "white")
        ImageDraw.Draw(page).rectangle((600, 300, 900, 600), outline="black", width=4)
        page.save(pages / "page_0.png")
        candidate = {"page_idx": 0, "bbox": [600, 300, 900, 600]}
        self.q1 = Question.objects.create(
            paper=self.paper,
            number=1,
            question_type="single_choice",
            state=Question.State.GREEN,
            stem="第 1 题：如图，选一选。",
            options={"A": "1", "B": "2"},
            regions=[{"page_idx": 0, "bbox": [50, 50, 950, 250]}],
        )
        self.q2 = Question.objects.create(
            paper=self.paper,
            number=2,
            question_type="free_response",
            state=Question.State.GREEN,
            stem="第 2 题：如图，求 $x$。",
            regions=[{"page_idx": 0, "bbox": [50, 260, 950, 700]}],
            figure_candidates=[candidate],
            read_a={"stem": "第 2 题：如图，求 $x$。"},
            read_b={"stem": "第 2 题：如图，求 $x$。"},
        )
        self.orig1 = self.temp / "q1_orig.png"
        Image.new("RGB", (120, 120), (200, 90, 40)).save(self.orig1)
        code, added = run_json("figures", "配图测试卷", "1", "--add-figure", f"A={self.orig1}", "--agent", "豆包")
        self.assertEqual(code, 0, added)
        self.orig2 = self.temp / "q2_orig.png"
        Image.new("RGB", (180, 120), (20, 90, 200)).save(self.orig2)
        run_json("figures", "配图测试卷", "2", "--use", "1", "--agent", "豆包")
        code, replaced = run_json(
            "figures",
            "配图测试卷",
            "2",
            "--replace-figure",
            f"1={self.orig2}",
            "--caption",
            "1=甲图",
            "--width",
            "1=62mm",
            "--agent",
            "豆包",
        )
        self.assertEqual(code, 0, replaced)
        run_json("approve", "配图测试卷", "1", "2", "--agent", "豆包")
        code, published = run_json("publish", "配图测试卷")
        self.assertEqual(code, 0, published)
        code, lib = run_json("library")
        self.assertEqual(code, 0, lib)
        self.publications = {item["number"]: item for item in lib["items"]}
        self.assertEqual(set(self.publications), {1, 2})
        self.assertTrue(all(item["figure_count"] == 1 for item in self.publications.values()))
        folder_payload = cli.Client(self.live_server_url).post(
            "/api/library/folders",
            {
                "action": "create",
                "name": "配图测试夹",
                "question_ids": [self.publications[1]["id"], self.publications[2]["id"]],
            },
        )
        self.assertTrue(folder_payload, folder_payload)
        folders = cli.Client(self.live_server_url).get("/api/library/folders").get("user_folders") or []
        self.folder = next(item for item in folders if item.get("name") == "配图测试夹")

    def _make_clean(self, path: Path, color: tuple[int, int, int]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (240, 160), color).save(path)

    def test_folder_export_preview_apply_roundtrip_and_single_question(self):
        out = self.temp / "导出" / "文件夹"
        code, exported = run_json("figures-export", "--folder", "配图测试夹", "--out", str(out))
        self.assertEqual(code, 0, exported)
        self.assertEqual(exported["question_count"], 2)
        self.assertEqual(exported["questions_with_figures"], 2)
        self.assertEqual(exported["figure_count"], 2)
        manifest_path = Path(exported["manifest"])
        self.assertTrue(manifest_path.is_file())
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest["kind"], "tiyouju-figure-batch")
        self.assertEqual(len(manifest["items"]), 2)
        for item in manifest["items"]:
            source = manifest_path.parent / item["source"]
            self.assertTrue(source.is_file(), source)
            self.assertTrue((manifest_path.parent / "清稿").is_dir())
            self.assertTrue(item["sha256"])
            self.assertEqual(item["figure_number"], 1)

        # 还没有清稿：预览只报缺图，不写题库
        code, preview = run_json("figures-apply", "--manifest", str(manifest_path))
        self.assertEqual(code, 0, preview)
        self.assertFalse(preview["applied"])
        self.assertEqual(preview["counts"].get("missing"), 2)
        self.assertEqual(PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).count(), 2)

        # 放入处理后的图片：一张改过、一张与原图相同
        for item in manifest["items"]:
            target = manifest_path.parent / item["target"]
            if item["number"] == 2:
                self._make_clean(target, (40, 160, 80))
            else:
                target.write_bytes((manifest_path.parent / item["source"]).read_bytes())

        code, preview = run_json("figures-apply", "--manifest", str(manifest_path))
        self.assertEqual(code, 0, preview)
        self.assertFalse(preview["applied"])
        self.assertEqual(preview["counts"].get("ready"), 1)
        self.assertEqual(preview["counts"].get("unchanged"), 1)
        self.assertEqual(PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).count(), 2)

        # 只处理第 2 题：--only Q-xxxx
        short2 = self.publications[2]["short_id"]
        code, preview_only = run_json("figures-apply", "--manifest", str(manifest_path), "--only", short2)
        self.assertEqual(code, 0, preview_only)
        self.assertEqual(preview_only["selected_items"], 1)
        self.assertEqual(preview_only["counts"].get("ready"), 1)

        old_pub2 = PublishedQuestion.objects.get(pk=self.publications[2]["id"])
        old_file = self.temp / "data" / "library" / str(old_pub2.pk) / old_pub2.content["figures"][0]["file"]
        old_bytes = old_file.read_bytes()

        code, applied = run_json("figures-apply", "--manifest", str(manifest_path), "--apply")
        self.assertEqual(code, 0, applied)
        self.assertTrue(applied["applied"])
        self.assertEqual(applied["counts"].get("replaced"), 1)
        self.assertEqual(applied["counts"].get("unchanged"), 1)
        self.assertTrue(Path(applied["result_file"]).is_file())
        self.assertTrue((manifest_path.parent / "apply-result.json").is_file())

        self.q2.refresh_from_db()
        new_pub2 = PublishedQuestion.objects.get(question=self.q2, status=PublishedQuestion.Status.PUBLISHED)
        self.assertNotEqual(str(new_pub2.pk), str(old_pub2.pk))
        self.assertEqual(new_pub2.version, 2)
        figure = new_pub2.content["figures"][0]
        self.assertEqual(figure["slot"], "stem")
        self.assertEqual(figure.get("caption"), "甲图")
        self.assertTrue(figure.get("width_mm") == 62 or (figure.get("layout") or {}).get("width_mm") == 62)
        new_file = self.temp / "data" / "library" / str(new_pub2.pk) / figure["file"]
        self.assertTrue(new_file.is_file())
        self.assertNotEqual(new_file.read_bytes(), old_bytes)
        old_pub2.refresh_from_db()
        self.assertEqual(old_pub2.status, PublishedQuestion.Status.SUPERSEDED)
        self.assertEqual(old_file.read_bytes(), old_bytes)

        # 第 1 题因未变化不生成新版本
        self.q1.refresh_from_db()
        pub1 = PublishedQuestion.objects.get(question=self.q1, status=PublishedQuestion.Status.PUBLISHED)
        self.assertEqual(pub1.version, 1)

        # 单题导出（用新短编号）
        new_short2 = f"Q-{str(new_pub2.pk).replace('-', '')[:8].lower()}"
        out_single = self.temp / "导出" / "单题"
        code, single = run_json("figures-export", "--question", new_short2, "--out", str(out_single))
        self.assertEqual(code, 0, single)
        self.assertEqual(single["question_count"], 1)
        self.assertEqual(single["figure_count"], 1)
        self.assertEqual(single["items"][0]["publication_id"], str(new_pub2.pk))
        single_manifest = json.loads(Path(single["manifest"]).read_text(encoding="utf-8"))
        source = Path(single["manifest"]).parent / single_manifest["items"][0]["source"]
        self.assertEqual(source.read_bytes(), new_file.read_bytes())

        # 对照脚本直接读取 figures-export 的清单（旧版也兼容）
        self._make_clean(
            Path(single["manifest"]).parent / "清稿" / Path(single_manifest["items"][0]["target"]).name, (1, 2, 3)
        )
        compare_script = ROOT / "skills" / "tiyouju" / "scripts" / "figure_compare.py"
        compare_out = self.temp / "对照表.png"
        import subprocess

        proc = subprocess.run(
            [sys.executable, str(compare_script), "batch", "--manifest", single["manifest"], "--out", str(compare_out)],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue(compare_out.is_file())

    def test_library_folder_filter_mcp_and_validation(self):
        code, filtered = run_json("library", "--folder", "配图测试夹")
        self.assertEqual(code, 0, filtered)
        self.assertEqual(filtered["total"], 2)
        self.assertTrue(all(item["figure_count"] == 1 for item in filtered["items"]))

        # MCP 工具已注册并且能导出/预览
        names = {tool[0] for tool in cli.MCP_TOOLS}
        self.assertIn("export_question_figures", names)
        self.assertIn("apply_question_figures", names)
        self.assertIn("export_question_figures", cli.MCP_CORE_TOOL_NAMES)
        mcp_client = cli.Client(self.live_server_url, agent="mcp-test")
        out_dir = self.temp / "mcp-export"
        result, _ = cli.mcp_call(
            mcp_client,
            "export_question_figures",
            {"question": self.publications[2]["short_id"], "out_dir": str(out_dir)},
        )
        self.assertEqual(result["figure_count"], 1)
        manifest = Path(result["manifest"])
        clean_target = (
            manifest.parent / "清稿" / Path(json.loads(manifest.read_text(encoding="utf-8"))["items"][0]["target"]).name
        )

        # 格式无效与缺图
        clean_target.write_text("not an image", encoding="utf-8")
        code, preview = run_json("figures-apply", "--manifest", str(manifest))
        self.assertEqual(code, 0, preview)
        self.assertEqual(preview["counts"].get("invalid"), 1)

        # MCP 预览（apply=false 不写入）
        mcp_preview, _ = cli.mcp_call(mcp_client, "apply_question_figures", {"manifest": str(manifest)})
        self.assertFalse(mcp_preview["applied"])
        self.assertEqual(mcp_preview["counts"].get("invalid"), 1)

        # 选择不存在的编号会报错
        code, error = run_json("figures-apply", "--manifest", str(manifest), "--only", "Q-不存在")
        self.assertEqual(code, 1)
        self.assertIn("没有这些编号", error["error"])

        # 改成合法清稿后通过 MCP 写入
        self._make_clean(clean_target, (20, 200, 60))
        mcp_applied, _ = cli.mcp_call(mcp_client, "apply_question_figures", {"manifest": str(manifest), "apply": True})
        self.assertTrue(mcp_applied["applied"])
        self.assertEqual(mcp_applied["counts"].get("replaced"), 1)
        self.q2.refresh_from_db()
        pub2 = PublishedQuestion.objects.get(question=self.q2, status=PublishedQuestion.Status.PUBLISHED)
        self.assertEqual(pub2.version, 2)
