"""P1.4 Django 侧可靠性单元测试：取消代理端点 + 生成期间画布并发修改版本保护。"""

from __future__ import annotations

import json
from unittest.mock import patch

from django.test import TestCase

from . import library_whiteboard
from .models import WhiteboardBoard


class CompanionReliabilityDjangoTests(TestCase):
    def test_persist_companion_state_invalidates_stale_vision_when_board_mutated_during_wait(self) -> None:
        """在伴学生成期间若用户修改了画布（stroke_count 变化），旧图核验结果必须自动标 stale 且不覆盖新时间轴。"""
        board = WhiteboardBoard.objects.create(
            title="并发修改测试页", stroke_count=100, companion_state={"stroke_timeline": [{"id": "s1"}, {"id": "s2"}]}
        )
        # 模拟生成期间前端又画了 15 笔并保存了更新后的 stroke_timeline
        WhiteboardBoard.objects.filter(pk=board.pk).update(
            stroke_count=115, companion_state={"stroke_timeline": [{"id": "s1"}, {"id": "s2"}, {"id": "s3"}]}
        )
        incoming_state = {
            "stroke_timeline": [{"id": "s1"}, {"id": "s2"}],
            "blackboard": {
                "problem_state": {
                    "board_version": {"vision_verified": True, "stroke_count": 100, "snapshot_sha256": "oldsha"},
                    "verified_facts": [
                        {
                            "fact": "题干条件 x>y>=0",
                            "source_type": "question_condition",
                            "scope": "question",
                            "status": "active",
                        },
                        {
                            "fact": "第 1 行板书正确",
                            "source_type": "derived_conclusion",
                            "scope": "board",
                            "status": "active",
                        },
                    ],
                    "unverified_hypotheses": ["旧推测"],
                }
            },
        }
        library_whiteboard._persist_companion_state(board, incoming_state, expected_stroke_count=100)
        board.refresh_from_db()
        cs = board.companion_state
        # 最新 3 条时间轴必须被完整保留，未被旧状态覆盖
        self.assertEqual(len(cs["stroke_timeline"]), 3)
        ps = cs["blackboard"]["problem_state"]
        self.assertFalse(ps["board_version"]["vision_verified"])
        self.assertEqual(ps["board_version"]["stroke_count"], 115)
        self.assertEqual(ps["unverified_hypotheses"], [])
        q_fact = next(f for f in ps["verified_facts"] if f["scope"] == "question")
        b_fact = next(f for f in ps["verified_facts"] if f["scope"] == "board")
        self.assertEqual(q_fact["status"], "active")
        self.assertEqual(b_fact["status"], "stale")
        self.assertTrue(b_fact["stale"])

    def test_companion_cancel_endpoint_forwards_request_id_to_sidecar(self) -> None:
        """POST /api/whiteboards/<id>/companion/cancel 应立即转发 request_id 到 Sidecar。"""
        board = WhiteboardBoard.objects.create(title="取消测试页", stroke_count=5)
        with patch(
            "core.companion_client.request_json",
            return_value=(200, {"ok": True, "cancelled": True, "closed_upstream_count": 1}),
        ) as mocked:
            resp = self.client.post(
                f"/api/whiteboards/{board.id}/companion/cancel",
                data=json.dumps({"request_id": "req_abc123"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertTrue(body["cancelled"])
        mocked.assert_called_once()
        args, _ = mocked.call_args
        self.assertEqual(args[0], "POST")
        self.assertEqual(args[1], "/v1/check/cancel")
        self.assertEqual(args[2]["request_id"], "req_abc123")
