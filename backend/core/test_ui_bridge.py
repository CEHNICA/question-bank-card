"""Read-only UI bridge: broker, guards, redaction, text tree, and waiting."""

from __future__ import annotations

import json
import sys
import threading
import time
from pathlib import Path

from django.test import SimpleTestCase

from . import ui_bridge, ui_bridge_text

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def snapshot(revision: int = 1, *, title: str = "题有据 · 测试页", **overrides) -> dict:
    payload = {
        "schema": "qb-ui/1",
        "bridge_version": 1,
        "revision": revision,
        "generated_at": "2026-12-01T09:41:00+08:00",
        "page": {
            "url": "/eagle",
            "title": title,
            "kind": "eagle",
            "ready": True,
            "viewport": {"w": 1440, "h": 900, "dpr": 1.25, "zoom": 1},
        },
        "context": {"shown": 24, "total": 386, "basket": 2, "filters": {"type": "single_choice"}},
        "dialogs": [],
        "focus": {"ref": "e3", "role": "searchbox", "name": "搜索题目"},
        "notices": [{"kind": "success", "text": "已显示 24 道", "at": "09:41:07"}],
        "errors": [{"kind": "console", "text": "保存失败：题库正在忙", "at": "09:41:08"}],
        "recent": [{"at": "09:41:02", "action": "click", "target": "筛选"}],
        "tree": [
            {
                "ref": "e1",
                "role": "button",
                "name": "保存并下一题",
                "actionable": True,
                "state": {"disabled": True},
                "disabled_reason": "题库正在忙，请稍候",
            },
            {
                "ref": "e2",
                "role": "textbox",
                "name": "API 密钥",
                "value": "sk-should-never-leak",
                "secret": True,
                "input_type": "password",
            },
            {"ref": "e3", "role": "searchbox", "name": "搜索题目", "value": "", "actionable": True},
            {"ref": "e4", "role": "button", "name": "通过", "actionable": True, "human_only": True},
            {"ref": "e5", "role": "button", "name": "获取密钥", "actionable": True},
        ],
        "hidden": [{"ref": "h1", "role": "button", "name": "批量通过", "reason": "当前筛选下没有可入库的题"}],
        "stats": {"nodes": 7, "actions": 3, "truncated": False, "omitted": 0},
    }
    payload.update(overrides)
    return payload


class UiBridgeHttpTests(SimpleTestCase):
    def setUp(self):
        ui_bridge.reset_for_tests()
        self.tab_id = "tab-test-1"

    def post(self, path: str, payload: dict, **extra):
        return self.client.post(
            path, data=json.dumps(payload), content_type="application/json", HTTP_X_QB_REQUEST="1", **extra
        )

    def register(self, **extra):
        return self.post(
            "/api/ui/page/register",
            {
                "tab_id": self.tab_id,
                "bridge_version": 1,
                "url": "/eagle",
                "title": "题有据 · 测试页",
                "kind": "eagle",
                "ready": True,
                "viewport": {"w": 1440, "h": 900},
            },
            **extra,
        )

    def test_page_registers_and_agent_reads_the_text_tree(self):
        self.assertEqual(self.register().status_code, 200)
        response = self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 1, "snapshot": snapshot(1)})
        self.assertEqual(response.status_code, 200, response.content)
        state = self.client.get("/api/ui/agent/state", HTTP_X_QB_REQUEST="1")
        self.assertEqual(state.status_code, 200)
        body = state.json()
        self.assertIn("保存并下一题", body["text"])
        self.assertIn("不可用：题库正在忙", body["text"])
        self.assertIn("隐藏的控件", body["text"])
        self.assertEqual(body["meta"]["tab_id"], self.tab_id)
        self.assertEqual(body["meta"]["revision"], 1)

    def test_snapshot_can_be_requested_as_json_without_leaking_secrets(self):
        self.register()
        self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 1, "snapshot": snapshot(1)})
        response = self.client.get("/api/ui/agent/state?include_snapshot=1", HTTP_X_QB_REQUEST="1")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        node = next(item for item in body["snapshot"]["tree"] if item["ref"] == "e2")
        self.assertEqual(node["value"], "••••")
        label = next(item for item in body["snapshot"]["tree"] if item["ref"] == "e5")
        self.assertNotIn("secret", label, "a button named 获取密钥 is not a secret field")
        self.assertNotIn("sk-should-never-leak", json.dumps(body, ensure_ascii=False))

    def test_hidden_controls_and_human_only_buttons_are_marked(self):
        self.register()
        self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 1, "snapshot": snapshot(1)})
        body = self.client.get("/api/ui/agent/state", HTTP_X_QB_REQUEST="1").json()
        self.assertIn("批量通过", body["text"])
        self.assertIn("人工确认", body["text"])

    def test_an_out_of_order_snapshot_does_not_overwrite_a_newer_one(self):
        self.register()
        self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 5, "snapshot": snapshot(5, title="新一帧")})
        self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 3, "snapshot": snapshot(3, title="旧一帧")})
        body = self.client.get("/api/ui/agent/state?include_snapshot=1", HTTP_X_QB_REQUEST="1").json()
        self.assertEqual(body["meta"]["revision"], 5)
        self.assertIn("新一帧", body["snapshot"]["page"]["title"])

    def test_wait_returns_when_a_new_revision_arrives(self):
        self.register()
        self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 1, "snapshot": snapshot(1)})

        def later():
            time.sleep(0.15)
            ui_bridge.page_state(
                {"tab_id": self.tab_id, "revision": 2, "snapshot": snapshot(2, title="题有据 · 第二帧")}
            )

        thread = threading.Thread(target=later)
        thread.start()
        response = self.post("/api/ui/agent/wait", {"since": 1, "timeout": 2})
        thread.join(2)
        self.assertEqual(response.status_code, 200, response.content)
        body = response.json()
        self.assertTrue(body["changed"])
        self.assertIn("第二帧", body["text"])

    def test_unknown_tab_and_bad_origin_are_refused(self):
        response = self.client.get("/api/ui/agent/state?tab=missing", HTTP_X_QB_REQUEST="1")
        self.assertEqual(response.status_code, 404)
        refused = self.client.get("/api/ui/agent/state")
        self.assertEqual(refused.status_code, 403)
        remote = self.client.get("/api/ui/agent/state", HTTP_X_QB_REQUEST="1", REMOTE_ADDR="10.0.0.8")
        self.assertEqual(remote.status_code, 403)

    def test_page_state_rejects_an_oversized_snapshot(self):
        self.register()
        huge = snapshot(1)
        huge["blob"] = "x" * 700_000
        response = self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 1, "snapshot": huge})
        self.assertEqual(response.status_code, 413)

    def test_status_and_history_are_available(self):
        self.register()
        self.post("/api/ui/page/state", {"tab_id": self.tab_id, "revision": 1, "snapshot": snapshot(1)})
        status = self.client.get("/api/ui/agent/status", HTTP_X_QB_REQUEST="1")
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json()["tabs"][0]["tab_id"], self.tab_id)
        history = self.client.get("/api/ui/agent/history?limit=10", HTTP_X_QB_REQUEST="1")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.json()["recent"][0]["target"], "筛选")
        self.assertIn("保存失败", history.json()["errors"][0]["text"])


class _FakeMcpClient:
    agent = "测试助手"

    def get(self, path, timeout=30):
        self.last_path = path
        return {"text": "题有据 · 测试页\n[e1] 按钮「保存」", "meta": {"revision": 4}}

    def post(self, path, body=None, timeout=60):
        self.last_body = body
        return {"changed": True, "text": "界面已经变化", "meta": {"revision": 5}}


class UiBridgeMcpTests(SimpleTestCase):
    def test_look_at_screen_returns_plain_text_not_json_escaped(self):
        from tiyouju.mcp import mcp_call, mcp_handle

        client = _FakeMcpClient()
        result, images = mcp_call(client, "look_at_screen", {"detail": "summary"})
        self.assertIn("__mcp_text__", result)
        self.assertEqual(images, [])
        reply = mcp_handle(
            client,
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "look_at_screen", "arguments": {}}},
        )
        content = reply["result"]["content"]
        self.assertEqual(content[0]["type"], "text")
        self.assertTrue(content[0]["text"].startswith("题有据 · 测试页"))

    def test_wait_for_screen_change_uses_the_same_text_channel(self):
        from tiyouju.mcp import mcp_call

        client = _FakeMcpClient()
        result, _ = mcp_call(client, "wait_for_screen_change", {"since": 4, "timeout": 3})
        self.assertEqual(result["__mcp_text__"], "界面已经变化")
        self.assertEqual(client.last_body["timeout"], 3)


class UiBridgeBrokerTests(SimpleTestCase):
    def setUp(self):
        ui_bridge.reset_for_tests()
        self.tab_id = "tab-broker-1"

    def test_a_stale_snapshot_asks_the_page_for_a_fresh_one(self):
        ui_bridge.register_page(
            {"tab_id": self.tab_id, "bridge_version": 1, "url": "/eagle", "title": "测试", "kind": "eagle"}
        )
        ui_bridge.page_state({"tab_id": self.tab_id, "revision": 1, "snapshot": snapshot(1)})
        with ui_bridge._COND:
            ui_bridge._TABS[self.tab_id].updated_at -= 5
        result = {}
        thread = threading.Thread(target=lambda: result.update(ui_bridge.agent_state(tab_id=self.tab_id)))
        thread.start()
        command = {}
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline and not command:
            polled = ui_bridge.page_poll(self.tab_id, wait_seconds=0.5)
            for item in polled["commands"]:
                if item["action"] == "snapshot":
                    command = item
                else:
                    ui_bridge.page_result({"tab_id": self.tab_id, "command_id": item["command_id"], "ok": True})
        self.assertTrue(command, "the broker should enqueue a snapshot command")
        ui_bridge.page_result(
            {
                "tab_id": self.tab_id,
                "command_id": command["command_id"],
                "ok": True,
                "revision": 2,
                "snapshot": snapshot(2, title="题有据 · 刷新后"),
            }
        )
        thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertIn("刷新后", result["text"])

    def test_text_renderer_focuses_one_subtree(self):
        text = ui_bridge_text.render(snapshot(1), focus="e2")
        self.assertIn("位置：", text)
        self.assertIn("已脱敏", text)
        self.assertNotIn("sk-should-never-leak", text)

    def test_text_renderer_full_mode_includes_text_nodes(self):
        payload = snapshot(1)
        payload["tree"].append({"ref": "e9", "role": "paragraph", "text": "这是一段题干预览"})
        text = ui_bridge_text.render(payload, detail="full")
        self.assertIn("这是一段题干预览", text)

    def test_agent_look_sets_a_presence_signal_for_the_page(self):
        ui_bridge.register_page(
            {"tab_id": self.tab_id, "bridge_version": 1, "url": "/eagle", "title": "测试", "kind": "eagle"}
        )
        ui_bridge.page_state({"tab_id": self.tab_id, "revision": 7, "snapshot": snapshot(7)})
        ui_bridge.agent_state(tab_id=self.tab_id, focus="e1")
        polled = ui_bridge.page_poll(self.tab_id, wait_seconds=0)
        self.assertEqual(polled["presence"]["kind"], "look")
        self.assertEqual(polled["presence"]["focus"], "e1")
        self.assertEqual(polled["presence"]["revision"], 7)
        again = ui_bridge.page_poll(self.tab_id, wait_seconds=0)
        self.assertEqual(again["presence"]["id"], polled["presence"]["id"], "同一帧的提示不应重复触发")

    def test_agent_wait_sets_a_watching_presence(self):
        ui_bridge.register_page(
            {"tab_id": self.tab_id, "bridge_version": 1, "url": "/eagle", "title": "测试", "kind": "eagle"}
        )
        ui_bridge.page_state({"tab_id": self.tab_id, "revision": 3, "snapshot": snapshot(3)})
        ui_bridge.agent_wait(tab_id=self.tab_id, since=3, timeout=0.1)
        polled = ui_bridge.page_poll(self.tab_id, wait_seconds=0)
        self.assertEqual(polled["presence"]["kind"], "watch")

    def test_deep_tree_fields_are_not_replaced_by_ellipsis(self):
        leaf = {"ref": "e99", "role": "tab", "name": "深处的选项卡", "actionable": True}
        node = leaf
        for index in range(10):
            node = {"ref": f"e{index}", "role": "group", "name": f"第 {index} 层", "children": [node]}
        clean = ui_bridge.sanitize_snapshot(snapshot(1, tree=[node]))
        found = clean["tree"][0]
        for _ in range(10):
            found = found["children"][0]
        self.assertEqual(found["ref"], "e99")
        self.assertEqual(found["role"], "tab")
        self.assertEqual(found["name"], "深处的选项卡")
