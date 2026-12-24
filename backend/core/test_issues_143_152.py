"""回归测试：覆盖 GitHub Issues #143–#149, #151, #152。"""

from __future__ import annotations

import json
import sys
import tempfile
import urllib.error
from pathlib import Path
from unittest import mock

_REPO_ROOT = str(Path(__file__).resolve().parents[2])
if _REPO_ROOT not in sys.path:
    sys.path.insert(0, _REPO_ROOT)

from django.test import Client as DjangoClient, TestCase, override_settings
from django.utils import timezone

from . import agent_cutting, assistant_workbench, figure_policy, library, library_folders, tables, views
from .models import Block, Paper, PublishedQuestion, Question, QuestionGroup


class Issues143To152Tests(TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        override = override_settings(DATA_ROOT=self.root)
        override.enable()
        self.addCleanup(override.disable)
        self.client = DjangoClient()
        self.headers = {"HTTP_X_QB_REQUEST": "1", "HTTP_HOST": "127.0.0.1:8768", "REMOTE_ADDR": "127.0.0.1"}
        self.paper = Paper.objects.create(
            filename="rja-book.pdf",
            kind="pdf",
            material_type=Paper.MaterialType.BOOK,
            sha256="a" * 64,
            source_path=str(self.root / "rja-book.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1400}, {"page_idx": 1, "width": 1000, "height": 1400}],
            status=Paper.Status.READY,
        )
        self.group = QuestionGroup.objects.create(
            paper=self.paper,
            title="第8章 成对数据的统计分析",
            kind=QuestionGroup.Kind.CHAPTER,
            sequence=0,
            page_start=1,
            page_end=2,
            metadata={"pages": [0, 1]},
        )

    # ---- #143: MinerU HTML 表格（含 rowspan/colspan）转 LaTeX + 防静默丢表 ----

    def test_issue_143_html_merged_table_to_latex_blocks_and_missing_table_warning(self) -> None:
        merged_html = (
            "<table>"
            '<tr><th rowspan="2">组别</th><th colspan="2">疗效</th></tr>'
            "<tr><th>有效</th><th>无效</th></tr>"
            "<tr><td>甲组</td><td>$20$</td><td>5</td></tr>"
            "</table>"
        )
        latex = tables.to_latex(merged_html)
        self.assertIn(r"\begin{array}{|c|c|c|}", latex)
        self.assertIn(r"\text{组别}", latex)
        self.assertIn(r"\text{疗效}", latex)
        self.assertIn("20", latex)
        self.assertTrue(tables.has_merged_cells(merged_html))
        self.assertTrue(tables.has_table(latex))

        # paper_blocks 暴露 table_latex 与 has_merged_cells
        Block.objects.create(
            paper=self.paper, seq=10, type="table", page_idx=0, bbox=[100, 300, 900, 520], text="", html=merged_html
        )
        resp = self.client.get(f"/api/papers/{self.paper.pk}/blocks")
        self.assertEqual(resp.status_code, 200)
        b = resp.json()["blocks"][0]
        self.assertEqual(b["table_latex"], latex)
        self.assertTrue(b["has_merged_cells"])

        # 「得到如下列联表：」但表体丢失时，figure_policy 必须捕捉 cue，不能静默绿卡
        cues = figure_policy.cue_matches("抽样调查得到如下列联表：\n\n单位：人\n\n请检验。")
        self.assertTrue(any("列联表" in c for c in cues), cues)

        # 直录切题时范围覆盖 MinerU 表格块却丢了表格且无配图 -> 挂缺失表格提醒
        cut_missing = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut",
            data=json.dumps(
                {
                    "agent": "test-agent",
                    "questions": [
                        {
                            "number": 1,
                            "group_id": self.group.pk,
                            "regions": [{"page_idx": 0, "bbox": [50, 200, 950, 600]}],
                            "question_type": "free_response",
                            "stem": "抽样调查得到如下列联表：\n\n单位：人\n\n请检验。",
                        }
                    ],
                }
            ),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(cut_missing.status_code, 200)
        q_missing = Question.objects.get(pk=cut_missing.json()["created_ids"][0])
        self.assertIn(agent_cutting.MISSING_TABLE_FLAG, q_missing.flags)

        # 若题干已带 LaTeX 表格，则不误报漏表
        cut_ok = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut",
            data=json.dumps(
                {
                    "agent": "test-agent",
                    "questions": [
                        {
                            "number": 2,
                            "group_id": self.group.pk,
                            "regions": [{"page_idx": 0, "bbox": [50, 200, 950, 600]}],
                            "question_type": "free_response",
                            "stem": f"抽样调查得到如下列联表：\n\n{latex}\n\n请检验。",
                        }
                    ],
                }
            ),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(cut_ok.status_code, 200)
        q_ok = Question.objects.get(pk=cut_ok.json()["created_ids"][0])
        self.assertNotIn(agent_cutting.MISSING_TABLE_FLAG, q_ok.flags)

    # ---- #144: layout regions --region 帮助文案明确整表替换语义 ----

    def test_issue_144_layout_regions_help_explains_replace_not_append(self) -> None:
        from tiyouju import commands as cli_commands

        parser = cli_commands.build_parser()
        sub = next(a for a in parser._actions if hasattr(a, "choices") and "layout" in (a.choices or {}))  # noqa: SLF001
        layout_parser = sub.choices["layout"]
        layout_sub = next(a for a in layout_parser._actions if hasattr(a, "choices") and "regions" in (a.choices or {}))  # noqa: SLF001
        help_text = layout_sub.choices["regions"].format_help()
        self.assertIn("替换全部旧区域", help_text)
        self.assertIn("不是追加", help_text)

    # ---- #145: /api/library/assistant/proposals 支持 question_id / publication_id 过滤 ----

    def test_issue_145_proposals_endpoint_and_workbench_filter_by_question_and_publication(self) -> None:
        q1 = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=1,
            question_type="free_response",
            stem="求 $1+1$。",
            state=Question.State.GREEN,
            approved=True,
            approved_at=timezone.now(),
        )
        q2 = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=2,
            question_type="free_response",
            stem="求 $2+2$。",
            state=Question.State.GREEN,
            approved=True,
            approved_at=timezone.now(),
        )
        library.approve(q1, now=timezone.now(), source="human", agent="")
        q1.save()
        library.approve(q2, now=timezone.now(), source="human", agent="")
        q2.save()
        pub1, _ = library.publish(q1, queue_enrichment=False)
        pub2, _ = library.publish(q2, queue_enrichment=False)

        assistant_workbench.propose(
            {"publication_id": str(pub1.pk), "agent": "助手A", "fields": {"stem": "求 $1+2$。"}}
        )
        assistant_workbench.propose(
            {"publication_id": str(pub2.pk), "agent": "助手B", "fields": {"stem": "求 $2+3$。"}}
        )

        by_q = self.client.get(f"/api/library/assistant/proposals?question_id={q1.pk}", **self.headers)
        self.assertEqual(by_q.status_code, 200)
        self.assertEqual(by_q.json()["total"], 1)
        self.assertEqual(by_q.json()["proposals"][0]["question_id"], q1.pk)
        self.assertEqual(by_q.json()["proposals"][0]["publication_id"], str(pub1.pk))

        # 同时支持 32 位 hex 与 Q-短码
        by_hex = self.client.get(f"/api/library/assistant/proposals?publication_id={pub2.pk.hex}", **self.headers)
        self.assertEqual(by_hex.status_code, 200)
        self.assertEqual(by_hex.json()["total"], 1)
        self.assertEqual(by_hex.json()["proposals"][0]["question_id"], q2.pk)

        wb_filtered = self.client.get(
            f"/api/library/assistant/workbench?publication_id={library.short_id_for(pub1.pk)}", **self.headers
        )
        self.assertEqual(wb_filtered.status_code, 200)
        self.assertEqual(len(wb_filtered.json()["proposals"]), 1)
        self.assertEqual(wb_filtered.json()["proposals"][0]["publication_id"], str(pub1.pk))

    # ---- #146: SKILL.md 精简为导航页 ----

    def test_issue_146_skill_md_is_concise_navigation_hub(self) -> None:
        skill_path = Path(__file__).resolve().parents[2] / "skills" / "tiyouju" / "SKILL.md"
        text = skill_path.read_text(encoding="utf-8")
        self.assertTrue(text.startswith("---\nname: tiyouju\n"))
        self.assertLess(len(text.encode("utf-8")), 4500, "SKILL.md 应保持为精简导航页")
        for ref in (
            "references/assistant-operations.md",
            "references/intake-review.md",
            "references/fast-intake.md",
            "references/question-workflow.md",
            "references/library-operations.md",
            "references/commands.md",
        ):
            self.assertIn(ref, text)

    # ---- #147: cut 请求体放宽至 2MB，超限时返回 413 明确字节数而非笼统「请求内容不正确」 ----

    def test_issue_147_cut_body_limit_accepts_250kb_and_reports_413_when_exceeded(self) -> None:
        # 250KB 正常大批量请求不再被旧 200KB 卡住
        big_questions = [
            {
                "number": idx + 1,
                "group_id": self.group.pk,
                "regions": [{"page_idx": 0, "bbox": [50, 50, 950, 200]}],
                "question_type": "free_response",
                "stem": f"第 {idx + 1} 题：" + ("已知函数性质分析。" * 280),
            }
            for idx in range(40)
        ]
        raw_250k = json.dumps({"agent": "test-agent", "questions": big_questions}, ensure_ascii=False).encode("utf-8")
        self.assertGreater(len(raw_250k), 200_000)
        ok_resp = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut", data=raw_250k, content_type="application/json", **self.headers
        )
        self.assertEqual(ok_resp.status_code, 200, ok_resp.content)
        self.assertEqual(len(ok_resp.json()["created_ids"]), 40)

        # 超过限制时必须返回 413 且明确报实际字节与上限
        with mock.patch.object(views, "AGENT_CUT_BODY_LIMIT", 1024):
            too_big = self.client.post(
                f"/api/papers/{self.paper.pk}/agent-cut",
                data=json.dumps({"agent": "a", "questions": [{"stem": "x" * 2048}]}).encode("utf-8"),
                content_type="application/json",
                **self.headers,
            )
        self.assertEqual(too_big.status_code, 413)
        err_body = too_big.json()
        self.assertEqual(err_body["code"], "payload_too_large")
        self.assertIn("超过", err_body["error"])
        self.assertGreater(err_body["actual_bytes"], 1024)
        self.assertEqual(err_body["limit_bytes"], 1024)

    # ---- #148: CLI 读超时明确提示可能已提交 + agent-cut 近期内容指纹防盲目重试重复入库 ----

    def test_issue_148_cli_read_timeout_warning_and_server_duplicate_retry_guard(self) -> None:
        from tiyouju.core import Client as CliClient, CliError

        cli = CliClient("http://127.0.0.1:8768")
        with mock.patch.object(cli.opener, "open", side_effect=urllib.error.URLError(TimeoutError("timed out"))):
            with self.assertRaises(CliError) as ctx:
                cli.post("/api/papers/demo/agent-cut", {"questions": []})
        self.assertEqual(ctx.exception.error_code, "read_timeout")
        self.assertIn("可能仍在处理或已提交成功", str(ctx.exception))
        self.assertNotIn("连不上题有据", str(ctx.exception))

        # 服务端：未传 client_request_id 连续提交完全相同的 cut 批次，不制造重复题
        payload = {
            "agent": "test-agent",
            "questions": [
                {
                    "number": 1,
                    "group_id": self.group.pk,
                    "regions": [{"page_idx": 0, "bbox": [50, 50, 950, 220]}],
                    "question_type": "free_response",
                    "stem": "求导数 $f'(x)$。",
                }
            ],
        }
        first = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut",
            data=json.dumps(payload),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(first.status_code, 200)
        self.assertFalse(first.json()["already_applied"])
        second = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut",
            data=json.dumps(payload),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(second.status_code, 200)
        self.assertTrue(second.json()["already_applied"])
        self.assertEqual(second.json()["created_ids"], first.json()["created_ids"])
        self.assertEqual(Question.objects.filter(paper=self.paper).count(), 1)

        # 软删除后再次切题，正常新建
        Question.objects.filter(pk__in=first.json()["created_ids"]).update(deleted_at=timezone.now())
        third = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut",
            data=json.dumps(payload),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(third.status_code, 200)
        self.assertFalse(third.json()["already_applied"])
        self.assertNotEqual(third.json()["created_ids"], first.json()["created_ids"])

    # ---- #149: folders apply-tree 同时兼容带横线 UUID 与 32 位 hex ----

    def test_issue_149_apply_tree_accepts_32_char_hex_uuids(self) -> None:
        q = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=1,
            question_type="free_response",
            stem="向量坐标运算。",
            state=Question.State.GREEN,
            approved=True,
            approved_at=timezone.now(),
        )
        library.approve(q, now=timezone.now(), source="human", agent="")
        q.save()
        pub, _ = library.publish(q, queue_enrichment=False)

        res = library_folders.mutate(
            {
                "action": "apply_tree",
                "root": f"book:{self.paper.pk}",
                "tree": [{"name": "1.1 空间向量", "questions": [pub.pk.hex, pub.pk.hex.upper(), str(pub.pk)]}],
            }
        )
        self.assertEqual(res["summary"]["questions_assigned"], 1)
        overview = library_folders.overview()
        folder = next(f for f in overview["user_folders"] if f["name"] == "1.1 空间向量")
        self.assertEqual(folder["questionIds"], [str(pub.pk)])

    # ---- #151: 题干含 LaTeX 表格（\begin{array}）时，propose -> accept -> approve 不被「下表」误拦 ----

    def test_issue_151_proposal_accept_with_latex_array_table_does_not_block_approve(self) -> None:
        q = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=5,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [50, 50, 950, 400]}],
            stem="某研究得到下表：| A | B |\n|---|---|\n| 1 | 2 |",
            state=Question.State.GREEN,
            approved=True,
            approved_at=timezone.now(),
        )
        library.approve(q, now=timezone.now(), source="human", agent="")
        q.save()
        pub, _ = library.publish(q, queue_enrichment=False)

        latex_stem = (
            "某研究得到如下列联表：\n\n"
            "$$\n\\begin{array}{|c|c|c|}\n\\hline\n"
            " & \\text{A} & \\text{B} \\\\ \\hline\n"
            "\\text{甲} & 10 & 20 \\\\ \\hline\n"
            "\\end{array}\n$$\n\n试求独立性检验统计量。"
        )
        prop = assistant_workbench.propose(
            {"publication_id": str(pub.pk), "agent": "助手A", "fields": {"stem": latex_stem}}
        )["proposal"]
        decided = assistant_workbench.decide({"proposal_id": prop["id"], "action": "accept", "by": "老师"})
        self.assertTrue(decided["applied"])

        q.refresh_from_db()
        self.assertNotEqual((q.figure_review or {}).get("status"), figure_policy.BLOCKED_MISSING)

        approve_resp = self.client.post(
            f"/api/questions/{q.pk}/approve",
            data=json.dumps({"approved": True, "by": "human"}),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(approve_resp.status_code, 200, approve_resp.content)

        # 分段函数 \left\{\begin{array} 不得误判为表格
        piecewise = r"已知下表所示函数 $f(x)=\left\{\begin{array}{l}x+1, x\ge 0\\ x-1, x<0\end{array}\right.$"
        self.assertFalse(tables.has_table(piecewise))
        self.assertTrue(figure_policy.has_figure_cue(piecewise))

        # 真正缺图拦截时 400 提示给出 figures --none 指令
        q_real_missing = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=6,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [50, 420, 950, 620]}],
            stem="如图，求三角形面积。",
            state=Question.State.YELLOW,
        )
        blocked_resp = self.client.post(
            f"/api/questions/{q_real_missing.pk}/approve",
            data=json.dumps({"approved": True, "by": "human"}),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(blocked_resp.status_code, 400)
        self.assertIn(f"tiyouju figures {self.paper.pk} #{q_real_missing.pk} --none", blocked_resp.json()["error"])

    # ---- #152: assistant 直切自动写 source_anchor_seq + backfill-anchors 兜底 ----

    def test_issue_152_assistant_cut_writes_source_anchor_seq_and_backfill_fixes_legacy_nulls(self) -> None:
        Block.objects.create(paper=self.paper, seq=12, type="text", page_idx=0, bbox=[80, 100, 900, 140], text="探究")
        Block.objects.create(
            paper=self.paper, seq=13, type="text", page_idx=0, bbox=[80, 150, 900, 210], text="观察下列函数的变化规律。"
        )
        Block.objects.create(
            paper=self.paper, seq=25, type="text", page_idx=0, bbox=[80, 400, 900, 460], text="2. 求函数定义域。"
        )

        cut_resp = self.client.post(
            f"/api/papers/{self.paper.pk}/agent-cut",
            data=json.dumps(
                {
                    "agent": "test-agent",
                    "questions": [
                        {
                            "number": 1,
                            "group_id": self.group.pk,
                            "section": "1.1 探究",
                            "regions": [{"page_idx": 0, "bbox": [60, 90, 920, 230]}],
                            "question_type": "free_response",
                            "stem": "观察下列函数的变化规律。",
                        },
                        {
                            "number": 2,
                            "group_id": self.group.pk,
                            "regions": [{"page_idx": 0, "bbox": [60, 390, 920, 500]}],
                            "question_type": "free_response",
                            "stem": "求函数定义域。",
                        },
                    ],
                }
            ),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(cut_resp.status_code, 200, cut_resp.content)
        q1, q2 = [Question.objects.get(pk=pk) for pk in cut_resp.json()["created_ids"]]
        self.assertEqual(q1.source_anchor_seq, 12, "无数字题号的探究题也应回落取首个重叠块 seq")
        self.assertEqual(q2.source_anchor_seq, 25, "有数字题号的题目优先命中题号块 seq")

        # 模拟历史漏填的 NULL 锚点卡，通过 backfill-anchors 接口补齐
        legacy = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=1,
            start_source="assistant",
            regions=[{"page_idx": 0, "bbox": [60, 90, 920, 230]}],
            stem="历史探究卡",
            source_anchor_seq=None,
            state=Question.State.YELLOW,
        )
        bf_resp = self.client.post(
            f"/api/papers/{self.paper.pk}/backfill-anchors",
            data=json.dumps({}),
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(bf_resp.status_code, 200, bf_resp.content)
        self.assertEqual(bf_resp.json()["updated"], 1)
        self.assertEqual(bf_resp.json()["question_ids"], [legacy.pk])
        legacy.refresh_from_db()
        self.assertEqual(legacy.source_anchor_seq, 12)
