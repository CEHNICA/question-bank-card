"""局域网访问（第一期）：配对码生命周期、凭据哈希、来源与 Host 判定、中间件闸门与白名单。

设计对齐 ChalkLee 0.7.0「远程访问」的公开说明，实现是独立的；这里只测本仓库的行为：
默认关闭、6 位配对码 10 分钟有效且一次性、错 5 次换码、凭据只存 SHA-256、
同一地址失败 10 次封 10 分钟、局域网设备只能看题库 / 组卷 / 导出。
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase, TestCase, override_settings
from qb_server import lan as lan_middleware

from . import lan_access, lan_views

QUESTION = "11111111-1111-4111-8111-111111111111"
LAN_IP = "192.168.10.50"
LAN_HOST = "192.168.10.5:8768"
GOOD_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"


def _wrong_for(code: str) -> str:
    return f"{(int(code) + 1) % 1_000_000:06d}"


class LanStateTestCase(SimpleTestCase):
    """每个用例一个独立的 DATA_ROOT，节流表清空；结束后恢复。"""

    def setUp(self):
        super().setUp()
        self.root = Path(tempfile.mkdtemp(prefix="lan-access-test-"))
        self.addCleanup(shutil.rmtree, self.root, True)
        override = override_settings(DATA_ROOT=self.root)
        override.enable()
        self.addCleanup(override.disable)
        lan_access.reset_throttle()
        self.addCleanup(lan_access.reset_throttle)
        with lan_access.LOCK:
            lan_access._cache.clear()

    def state_json(self) -> dict:
        return json.loads((self.root / lan_access.STATE_FILENAME).read_text(encoding="utf-8"))

    def rewrite_state(self, change):
        def apply(state):
            change(state)
            return state

        lan_access._mutate(apply)


class PairingCodeTests(LanStateTestCase):
    def test_off_by_default_and_nothing_is_listed(self):
        settings = lan_access.describe_settings()
        self.assertFalse(settings["enabled"])
        self.assertEqual(settings["devices"], [])
        self.assertIsNone(settings["pairing"])
        self.assertFalse((self.root / lan_access.STATE_FILENAME).exists(), "没开过开关就不该落盘")
        with self.assertRaises(lan_access.LanError) as caught:
            lan_access.pair("123456", "手机", ip=LAN_IP)
        self.assertEqual(caught.exception.status, 403)

    def test_enable_issues_a_six_digit_code_valid_for_ten_minutes(self):
        settings = lan_access.enable()
        self.assertTrue(settings["enabled"])
        pairing = settings["pairing"]
        self.assertRegex(pairing["code"], r"^\d{6}$")
        self.assertEqual(pairing["remainingSeconds"], lan_access.PAIRING_CODE_LIFETIME_SECONDS)
        self.assertEqual(pairing["remainingAttempts"], lan_access.PAIRING_CODE_ATTEMPTS)
        self.assertTrue(lan_access.is_enabled())

    def test_disable_keeps_paired_devices_and_clears_the_code(self):
        code = lan_access.enable()["pairing"]["code"]
        lan_access.pair(code, "iPad", ip="192.168.10.21")
        settings = lan_access.disable()
        self.assertFalse(settings["enabled"])
        self.assertIsNone(settings["pairing"])
        self.assertEqual([device["name"] for device in settings["devices"]], ["iPad"])
        self.assertEqual(self.state_json()["devices"][0]["name"], "iPad")

    def test_a_code_works_exactly_once(self):
        code = lan_access.enable()["pairing"]["code"]
        first = lan_access.pair(code, "第一台", ip="192.168.10.21")
        self.assertRegex(first["token"], r"^[0-9a-f]{64}$")
        self.assertEqual(first["name"], "第一台")
        self.assertEqual(len(lan_access.describe_settings()["devices"]), 1)
        with self.assertRaises(lan_access.LanError) as caught:
            lan_access.pair(code, "第二台", ip="192.168.10.21")
        self.assertEqual(caught.exception.status, 400)
        self.assertIn("不正确", caught.exception.message)
        self.assertEqual(len(lan_access.describe_settings()["devices"]), 1)

    def test_five_wrong_codes_rotate_the_code_without_leaking_it(self):
        code = lan_access.enable()["pairing"]["code"]
        wrong = _wrong_for(code)
        for attempt in range(1, 5):
            with self.assertRaises(lan_access.LanError) as caught:
                lan_access.pair(wrong, "手机", ip=LAN_IP)
            self.assertEqual(caught.exception.status, 400)
            self.assertIn(f"还可以再试 {5 - attempt} 次", caught.exception.message)
            self.assertNotIn(code, caught.exception.message)
            self.assertEqual(lan_access.describe_settings()["pairing"]["remainingAttempts"], 5 - attempt)
        with self.assertRaises(lan_access.LanError) as caught:
            lan_access.pair(wrong, "手机", ip=LAN_IP)
        self.assertIn("换了一个新码", caught.exception.message)
        fresh = lan_access.describe_settings()["pairing"]
        self.assertEqual(fresh["remainingAttempts"], 5, "换码后错误次数清零")
        with self.assertRaises(lan_access.LanError):
            lan_access.pair(code, "手机", ip=LAN_IP)  # 旧码作废
        issued = lan_access.pair(fresh["code"], "手机", ip=LAN_IP)
        self.assertEqual(issued["name"], "手机")

    def test_an_expired_code_is_replaced_and_refused(self):
        code = lan_access.enable()["pairing"]["code"]
        self.rewrite_state(lambda state: state["pairing"].update({"expiresAt": 1.0}))
        with self.assertRaises(lan_access.LanError) as caught:
            lan_access.pair(code, "手机", ip=LAN_IP)
        self.assertIn("过期", caught.exception.message)
        fresh = lan_access.describe_settings()["pairing"]
        self.assertEqual(fresh["remainingAttempts"], 5)
        self.assertEqual(fresh["remainingSeconds"], lan_access.PAIRING_CODE_LIFETIME_SECONDS)
        with self.assertRaises(lan_access.LanError):
            lan_access.pair(code, "手机", ip=LAN_IP)
        self.assertTrue(lan_access.pair(fresh["code"], "手机", ip=LAN_IP)["token"])

    def test_describing_settings_replaces_an_expired_code(self):
        lan_access.enable()
        self.rewrite_state(lambda state: state["pairing"].update({"expiresAt": 1.0}))
        pairing = lan_access.describe_settings()["pairing"]
        self.assertEqual(pairing["remainingAttempts"], 5)
        self.assertEqual(pairing["remainingSeconds"], lan_access.PAIRING_CODE_LIFETIME_SECONDS)
        self.assertRegex(pairing["code"], r"^\d{6}$")
        self.assertTrue(lan_access.pair(pairing["code"], "手机", ip=LAN_IP)["token"])

    def test_refresh_pairing_code_rotates_and_requires_enabled(self):
        with self.assertRaises(lan_access.LanError) as caught:
            lan_access.refresh_pairing_code()
        self.assertEqual(caught.exception.status, 409)
        lan_access.enable()
        first = lan_access.describe_settings()["pairing"]["code"]
        rotated = lan_access.refresh_pairing_code()["pairing"]["code"]
        self.assertRegex(rotated, r"^\d{6}$")
        with self.assertRaises(lan_access.LanError):
            lan_access.pair(first, "手机", ip=LAN_IP)

    def test_corrupt_state_file_reads_as_switched_off(self):
        (self.root / lan_access.STATE_FILENAME).write_text("{not json", encoding="utf-8")
        self.assertFalse(lan_access.is_enabled())
        self.assertFalse(lan_access.describe_settings()["enabled"])
        lan_access.enable()
        self.assertTrue(lan_access.is_enabled())


class TokenStorageTests(LanStateTestCase):
    def test_only_the_sha256_of_the_token_is_stored(self):
        token = lan_access.pair(lan_access.enable()["pairing"]["code"], "手机", ip=LAN_IP)["token"]
        raw = (self.root / lan_access.STATE_FILENAME).read_text(encoding="utf-8")
        self.assertNotIn(token, raw, "凭据明文不能落盘")
        stored = self.state_json()["devices"][0]
        self.assertEqual(stored["tokenHash"], hashlib.sha256(token.encode("utf-8")).hexdigest())
        self.assertNotIn("token", stored)

    def test_authenticate_accepts_the_token_and_rejects_everything_else(self):
        token = lan_access.pair(lan_access.enable()["pairing"]["code"], "手机", ip=LAN_IP)["token"]
        device = lan_access.authenticate(token)
        self.assertEqual(device["name"], "手机")
        self.assertIsNone(lan_access.authenticate("0" * 64))
        self.assertIsNone(lan_access.authenticate(token[:-1] + ("0" if token[-1] != "0" else "1")))
        self.assertIsNone(lan_access.authenticate(""))
        self.assertIsNone(lan_access.authenticate(None))
        self.assertIsNone(lan_access.authenticate(token.upper()))

    def test_a_disabled_switch_rejects_existing_tokens_until_re_enabled(self):
        token = lan_access.pair(lan_access.enable()["pairing"]["code"], "手机", ip=LAN_IP)["token"]
        lan_access.disable()
        self.assertIsNone(lan_access.authenticate(token))
        lan_access.enable()
        self.assertEqual(lan_access.authenticate(token)["name"], "手机", "重新打开开关后设备不用重配")

    def test_last_seen_is_touched_at_most_once_a_minute(self):
        base = lan_access.time.time()
        token = lan_access.pair(lan_access.enable()["pairing"]["code"], "手机", ip=LAN_IP, now=base)["token"]
        first = lan_access.authenticate(token, now=base + 10)
        self.assertEqual(first["lastSeenAt"], lan_access._iso(base))
        touched = lan_access.authenticate(token, now=base + 120)
        self.assertEqual(touched["lastSeenAt"], lan_access._iso(base + 120))
        again = lan_access.authenticate(token, now=base + 150)
        self.assertEqual(again["lastSeenAt"], lan_access._iso(base + 120), "一分钟内不重复落盘")

    def test_revoking_a_device_cuts_its_token_and_keeps_the_others(self):
        code = lan_access.enable()["pairing"]["code"]
        first = lan_access.pair(code, "手机 A", ip=LAN_IP)
        second = lan_access.pair(lan_access.describe_settings()["pairing"]["code"], "手机 B", ip=LAN_IP)
        settings = lan_access.revoke_device(first["device"]["id"])
        self.assertEqual([device["name"] for device in settings["devices"]], ["手机 B"])
        self.assertIsNone(lan_access.authenticate(first["token"]))
        self.assertEqual(lan_access.authenticate(second["token"])["name"], "手机 B")
        # 再删一次是幂等的
        self.assertEqual(lan_access.revoke_device(first["device"]["id"])["devices"][0]["name"], "手机 B")

    def test_device_names_are_cleaned_trimmed_and_guessed_from_user_agent(self):
        self.assertEqual(lan_access.clean_device_name("  My \n iPhone  ", ""), "My iPhone")
        self.assertEqual(lan_access.clean_device_name("", GOOD_UA), "iPhone")
        self.assertEqual(lan_access.clean_device_name("", "... iPad ..."), "iPad")
        self.assertEqual(
            lan_access.clean_device_name("", "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240505.004) Mobile"),
            "Pixel 8",
        )
        self.assertEqual(lan_access.clean_device_name("", "Mozilla/5.0 (Linux; Android 14; wv) Mobile"), "Android 设备")
        self.assertEqual(lan_access.clean_device_name("", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "Windows 电脑")
        self.assertEqual(lan_access.clean_device_name("", ""), "未命名设备")
        self.assertEqual(len(lan_access.clean_device_name("长" * 80, "")), lan_access.DEVICE_NAME_LIMIT)
        self.assertLessEqual(len(lan_access.clean_device_name("长" * 80, "")), 40)

    def test_pairing_without_a_name_uses_the_user_agent(self):
        code = lan_access.enable()["pairing"]["code"]
        result = lan_access.pair(code, "   ", ip=LAN_IP, user_agent=GOOD_UA)
        self.assertEqual(result["name"], "iPhone")

    def test_device_table_has_an_upper_bound(self):
        lan_access.enable()

        def fill(state):
            state["devices"] = [
                {"id": f"d{index}", "name": f"设备{index}", "tokenHash": "a" * 64, "pairedAt": "", "lastSeenAt": ""}
                for index in range(lan_access.MAX_DEVICES)
            ]

        self.rewrite_state(fill)
        with self.assertRaises(lan_access.LanError) as caught:
            lan_access.pair(lan_access.describe_settings()["pairing"]["code"], "多出来的一台", ip=LAN_IP)
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(len(self.state_json()["devices"]), lan_access.MAX_DEVICES)


class ThrottleTests(SimpleTestCase):
    def test_ten_failures_in_ten_minutes_block_for_ten_minutes(self):
        throttle = lan_access.FailureThrottle()
        for attempt in range(9):
            self.assertEqual(throttle.fail("192.168.10.9", now=1000 + attempt), 0)
        self.assertEqual(throttle.wait("192.168.10.9", now=1010), 0)
        self.assertEqual(throttle.fail("192.168.10.9", now=1012), lan_access.THROTTLE_BLOCK_SECONDS)
        self.assertEqual(throttle.wait("192.168.10.9", now=1012), lan_access.THROTTLE_BLOCK_SECONDS)
        self.assertEqual(throttle.wait("192.168.10.9", now=1012 + 599), 1)
        self.assertEqual(throttle.wait("192.168.10.9", now=1012 + 600), 0, "封满 10 分钟就放出来")
        self.assertEqual(throttle.wait("192.168.10.8", now=1012), 0, "封的是这个地址，不连坐别人")

    def test_failures_outside_the_window_do_not_add_up(self):
        throttle = lan_access.FailureThrottle(limit=3, window_seconds=60, block_seconds=30)
        self.assertEqual(throttle.fail("10.0.0.1", now=0), 0)
        self.assertEqual(throttle.fail("10.0.0.1", now=10), 0)
        self.assertEqual(throttle.fail("10.0.0.1", now=70), 0, "第一次失败已经滑出 60 秒窗口")
        self.assertEqual(throttle.fail("10.0.0.1", now=80), 0)
        self.assertEqual(throttle.fail("10.0.0.1", now=90), 30)

    def test_pairing_failures_count_toward_the_same_block(self):
        root = Path(tempfile.mkdtemp(prefix="lan-access-throttle-"))
        self.addCleanup(shutil.rmtree, root, True)
        with override_settings(DATA_ROOT=root):
            lan_access.reset_throttle()
            self.addCleanup(lan_access.reset_throttle)
            lan_access.enable()
            ip = "192.168.10.77"
            for _ in range(10):
                current = lan_access.describe_settings()["pairing"]["code"]
                with self.assertRaises(lan_access.LanError) as caught:
                    lan_access.pair(_wrong_for(current), "手机", ip=ip)
                self.assertEqual(caught.exception.status, 400)
            self.assertEqual(lan_access.throttle_wait(ip), lan_access.THROTTLE_BLOCK_SECONDS)
            with self.assertRaises(lan_access.LanError) as caught:
                lan_access.pair(lan_access.describe_settings()["pairing"]["code"], "手机", ip=ip)
            self.assertEqual(caught.exception.status, 429)
            self.assertGreater(caught.exception.retry_after, 0)
            # 另一个地址不受影响
            fresh = lan_access.describe_settings()["pairing"]["code"]
            self.assertTrue(lan_access.pair(fresh, "手机", ip="192.168.10.78")["token"])


class AddressAndRuleTests(SimpleTestCase):
    def test_private_and_tailscale_sources_are_allowed_public_ones_are_not(self):
        for address in (
            "127.0.0.1",
            "::1",
            "192.168.1.20",
            "10.0.0.8",
            "172.16.5.4",
            "172.31.255.1",
            "169.254.10.10",
            "100.101.102.103",
            "fd7a:115c:a1e0::1",
            "fe80::1",
            "::ffff:192.168.1.9",
        ):
            with self.subTest(address=address):
                self.assertTrue(lan_access.is_allowed_source(address))
        for address in ("", "8.8.8.8", "203.0.113.5", "172.32.0.1", "192.0.2.1", "not-an-ip", "2001:db8::1"):
            with self.subTest(address=address):
                self.assertFalse(lan_access.is_allowed_source(address))

    def test_host_header_only_accepts_ip_literals_localhost_and_tailscale_names(self):
        for host in (
            "192.168.1.5",
            "192.168.1.5:8768",
            "10.0.0.2:8768",
            "[fd7a:115c::1]:8768",
            "[::1]:8768",
            "localhost",
            "localhost:8768",
            "mybox.tail1234.ts.net",
            "mybox.tail1234.ts.net:8768",
        ):
            with self.subTest(host=host):
                self.assertTrue(lan_access.host_is_allowed(host))
        for host in (
            "",
            "evil.example",
            "192.168.1.5.evil.example",
            "ts.net",
            ".ts.net",
            "localhost.evil.example",
            "user@localhost",
            "localhost:bad",
            "[::1",
        ):
            with self.subTest(host=host):
                self.assertFalse(lan_access.host_is_allowed(host))

    def test_lan_addresses_skip_virtual_adapters_and_mark_tailscale(self):
        adapters = [
            {"ip": "127.0.0.1", "name": "Loopback"},
            {"ip": "0.0.0.0", "name": "Realtek PCIe GbE"},
            {"ip": "172.20.0.1", "name": "vEthernet (WSL (Hyper-V firewall))"},
            {"ip": "192.168.56.1", "name": "VirtualBox Host-Only Ethernet Adapter"},
            {"ip": "169.254.3.3", "name": "Intel Wi-Fi"},
            {"ip": "192.168.1.5", "name": "Intel(R) Wi-Fi 6 AX200"},
            {"ip": "192.168.1.5", "name": "Intel(R) Wi-Fi 6 AX200"},
            {"ip": "100.101.102.103", "name": "Tailscale Tunnel"},
            {"ip": "fe80::1", "name": "Intel(R) Wi-Fi 6 AX200"},
        ]
        self.assertEqual(
            lan_access.lan_addresses(adapters),
            [
                {"ip": "192.168.1.5", "kind": "lan", "name": "Intel(R) Wi-Fi 6 AX200"},
                {"ip": "100.101.102.103", "kind": "tailscale", "name": "Tailscale Tunnel"},
            ],
        )

    def test_lan_addresses_runs_against_real_adapters(self):
        found = lan_access.lan_addresses()
        self.assertIsInstance(found, list)
        for entry in found:
            self.assertEqual(set(entry), {"ip", "kind", "name"})
            self.assertIn(entry["kind"], {"lan", "tailscale"})

    def test_request_whitelist_covers_browse_basket_export_and_nothing_private(self):
        allowed = [
            ("GET", "/eagle"),
            ("GET", "/eagle/"),
            ("GET", "/eagle-print-preview.html"),
            ("GET", "/eagle/workbench.js"),
            ("GET", "/eagle/workbench.css"),
            ("GET", "/vendor/katex/katex.min.js"),
            ("GET", "/static/feedback.css"),
            ("GET", "/api/health"),
            ("GET", "/api/library"),
            ("POST", "/api/library/batch"),
            ("GET", "/api/library/folders"),
            ("GET", "/api/library/tags"),
            ("GET", "/api/library/tag-groups"),
            ("GET", "/api/papers"),
            ("GET", "/api/sync/revision"),
            ("GET", "/api/library/drafts"),
            ("POST", "/api/library/drafts"),
            ("GET", f"/api/library/drafts/{QUESTION}"),
            ("PUT", f"/api/library/drafts/{QUESTION}"),
            ("DELETE", f"/api/library/drafts/{QUESTION}"),
            ("GET", f"/api/library/{QUESTION}"),
            ("GET", f"/api/library/{QUESTION}/solution"),
            ("GET", f"/api/library/{QUESTION}/figures/fig-1.png"),
            ("GET", f"/api/library/{QUESTION}/question-images/q1.png"),
            ("GET", f"/api/library/{QUESTION}/solution-images/{QUESTION}"),
            ("GET", f"/api/library/{QUESTION}/evidence/ev-1.png"),
            ("GET", f"/api/documents/{QUESTION}/pages/3/preview"),
            ("POST", "/api/library/export-docx"),
            ("POST", "/api/library/export-pdf"),
            # 手写白板：平板 / 手机可看、可写、可存
            ("GET", "/whiteboard"),
            ("GET", "/whiteboard/"),
            ("GET", "/whiteboard.js"),
            ("GET", "/whiteboard-ink-engine.js"),
            ("GET", "/whiteboard/whiteboard.css"),
            ("GET", "/api/whiteboards"),
            ("POST", "/api/whiteboards"),
            ("GET", f"/api/whiteboards/{QUESTION}"),
            ("PUT", f"/api/whiteboards/{QUESTION}"),
            ("PATCH", f"/api/whiteboards/{QUESTION}"),
            ("DELETE", f"/api/whiteboards/{QUESTION}"),
            ("GET", f"/api/whiteboards/{QUESTION}/preview.png"),
        ]
        for method, path in allowed:
            with self.subTest(method=method, path=path):
                if (method == "POST" and path == "/api/whiteboards") or (
                    method in {"PUT", "PATCH"} and path.startswith("/api/whiteboards/")
                ):
                    self.assertFalse(
                        lan_access.request_allowed(method, path, whiteboard_write=False),
                        "默认只读模式下不应允许写入白板",
                    )
                    self.assertTrue(lan_access.request_allowed(method, path, whiteboard_write=True))
                elif method == "DELETE" and path.startswith("/api/whiteboards/"):
                    self.assertFalse(
                        lan_access.request_allowed(method, path, whiteboard_write=False), "删除白板始终仅限电脑端"
                    )
                    self.assertFalse(
                        lan_access.request_allowed(method, path, whiteboard_write=True),
                        "开启手写协作后删除白板仍仅限电脑端",
                    )
                else:
                    self.assertTrue(lan_access.request_allowed(method, path))
        denied = [
            ("GET", "/"),
            ("GET", "/settings"),
            # 经典题库页（/library）早已废弃，手机端只给 Eagle 工作台
            ("GET", "/library"),
            ("GET", "/../secret.js"),
            ("GET", "/library.js/../settings"),
            ("GET", "/api/status"),
            ("GET", "/api/settings/credentials"),
            ("POST", "/api/settings/api-config"),
            ("POST", "/api/settings/api-config/key/reveal"),
            ("GET", "/api/settings/library-ai"),
            ("GET", "/api/export-preferences"),
            ("POST", "/api/export-preferences"),
            ("POST", "/api/backup/export"),
            ("POST", "/api/library/copy-image"),
            ("POST", f"/api/library/{QUESTION}/onenote/create"),
            ("POST", f"/api/library/{QUESTION}/withdraw"),
            ("POST", f"/api/library/{QUESTION}/purge"),
            ("DELETE", f"/api/library/{QUESTION}"),
            ("POST", "/api/library/tags"),
            ("GET", "/api/library/jobs"),
            ("POST", "/api/library/jobs"),
            ("POST", "/api/library/export-docx/extra"),
            ("GET", f"/api/library/{QUESTION}/figures/../../credentials"),
            ("PUT", "/api/library"),
            ("POST", "/api/lan/enable"),
            ("GET", "/api/lan/settings"),
            ("PUT", "/api/library"),
            ("GET", f"/api/library/{QUESTION}/solution-images/not-a-uuid"),
            # 白板里的 AI 伴侣、存为解析图、上传贴纸、监控投屏页面都只限本机
            ("GET", "/api/whiteboards/companion/status"),
            ("GET", "/api/whiteboards/companion/settings"),
            ("GET", "/api/whiteboards/companion/avatar"),
            ("GET", "/api/whiteboards/companion/handwriting"),
            ("POST", "/api/whiteboards/companion/handwriting"),
            ("GET", "/api/whiteboards/companion/handwriting/sheet.png"),
            ("GET", "/api/whiteboards/companion/handwriting/samples/smp_aabbccddeeff.png"),
            ("POST", "/api/whiteboards/companion/handwriting/quiz"),
            ("POST", "/api/whiteboards/companion/handwriting/distill"),
            ("POST", "/api/whiteboards/companion/handwriting/feedback"),
            ("DELETE", "/api/whiteboards/companion/handwriting/feedback"),
            ("POST", f"/api/whiteboards/{QUESTION}/companion/check"),
            ("POST", f"/api/whiteboards/{QUESTION}/companion/prethink"),
            ("POST", f"/api/whiteboards/{QUESTION}/save-solution-image"),
            ("GET", "/api/whiteboards/companion/monitor/stream"),
            ("GET", "/whiteboard/monitor"),
            ("GET", "/whiteboard-monitor.js"),
            ("GET", "/whiteboard-monitor.css"),
            ("GET", "/static/companion-plugin-settings.js"),
            ("DELETE", f"/api/whiteboards/{QUESTION}"),
            ("POST", f"/api/whiteboards/{QUESTION}"),
            ("GET", "/api/whiteboards/not-a-uuid"),
            ("GET", f"/api/whiteboards/{QUESTION}/preview.png/extra"),
            ("GET", "/api/whiteboards/archive/status"),
            ("POST", f"/api/whiteboards/{QUESTION}/archive/events"),
        ]
        for method, path in denied:
            with self.subTest(method=method, path=path):
                self.assertFalse(lan_access.request_allowed(method, path))

    def test_public_paths_need_no_credential(self):
        self.assertTrue(lan_access.is_public("GET", "/pair"))
        self.assertTrue(lan_access.is_public("HEAD", "/pair"))
        self.assertTrue(lan_access.is_public("POST", "/api/lan/pair"))
        self.assertFalse(lan_access.is_public("GET", "/api/lan/pair"))
        self.assertFalse(lan_access.is_public("POST", "/pair"))
        self.assertFalse(lan_access.is_public("GET", "/api/library"))

    def test_loopback_host_verdict(self):
        for host in ("127.0.0.1:8768", "localhost:8768", "[::1]:8768", "testserver", "0.0.0.0:8768", ""):
            with self.subTest(host=host):
                self.assertEqual(lan_middleware._loopback_host_verdict(host), "ok")
        for host in ("example.com", "evil.example:8768", "127.0.0.1.example.com", "mybox.ts.net"):
            with self.subTest(host=host):
                self.assertEqual(lan_middleware._loopback_host_verdict(host), "reject")
        for host in ("user@localhost", "localhost:bad"):
            with self.subTest(host=host):
                self.assertEqual(lan_middleware._loopback_host_verdict(host), "pass")


class LanViewTests(LanStateTestCase):
    def test_settings_payload_has_addresses_qr_and_countdown(self):
        self.client.post(
            "/api/lan/enable",
            data="{}",
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
            HTTP_HOST="127.0.0.1:8768",
        )
        adapters = [
            {"ip": "192.168.10.5", "kind": "lan", "name": "Wi-Fi"},
            {"ip": "100.101.102.103", "kind": "tailscale", "name": "Tailscale Tunnel"},
        ]
        with mock.patch.object(lan_views.lan_access, "lan_addresses", return_value=adapters):
            response = self.client.get("/api/lan/settings", HTTP_HOST="127.0.0.1:8768")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertTrue(payload["enabled"])
        self.assertRegex(payload["pairing"]["code"], r"^\d{6}$")
        self.assertEqual(payload["pairing"]["remainingSeconds"], 600)
        self.assertEqual(payload["pairing"]["remainingAttempts"], 5)
        self.assertEqual([entry["ip"] for entry in payload["addresses"]], ["192.168.10.5", "100.101.102.103"])
        first = payload["addresses"][0]
        self.assertEqual(first["url"], "http://192.168.10.5:8768/pair")
        self.assertTrue(first["qr"].lstrip().startswith("<svg"), "二维码 SVG 应嵌在地址里")
        self.assertIn("</svg>", first["qr"])

    def test_qr_renders_for_a_pairing_link(self):
        svg = lan_views._qr_svg("http://192.168.10.5:8768/pair#123456")
        self.assertTrue(svg.lstrip().startswith("<svg"))
        self.assertIn("</svg>", svg)

    def test_local_only_endpoints_refuse_remote_peers_even_when_loopback_passes(self):
        for method, path in (("GET", "/api/lan/settings"), ("POST", "/api/lan/enable"), ("POST", "/api/lan/disable")):
            with self.subTest(path=path):
                response = getattr(self.client, method.lower())(
                    path,
                    data="{}" if method == "POST" else None,
                    content_type="application/json",
                    HTTP_X_QB_REQUEST="1",
                    REMOTE_ADDR="192.168.10.50",
                    HTTP_HOST="192.168.10.5:8768",
                )
                self.assertEqual(response.status_code, 403)

    def test_local_mutations_need_the_request_header_and_json(self):
        response = self.client.post("/api/lan/enable", data="{}", content_type="application/json")
        self.assertEqual(response.status_code, 403)
        response = self.client.post("/api/lan/enable", data="{}", content_type="text/plain", HTTP_X_QB_REQUEST="1")
        self.assertEqual(response.status_code, 415)
        response = self.client.get("/api/lan/enable")
        self.assertEqual(response.status_code, 405)


class LanGatewayTests(LanStateTestCase, TestCase):
    """中间件闸门：来源、Host、开关、配对、凭据、白名单，从请求走到响应。"""

    def lan(self, method: str, path: str, **extra):
        extra.setdefault("HTTP_HOST", LAN_HOST)
        extra.setdefault("REMOTE_ADDR", LAN_IP)
        return getattr(self.client, method.lower())(path, **extra)

    def enable(self) -> dict:
        response = self.client.post(
            "/api/lan/enable", data="{}", content_type="application/json", HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(response.status_code, 200)
        return response.json()

    def pair_phone(self, *, name="测试手机", **extra):
        code = extra.pop("code", None) or lan_access.describe_settings()["pairing"]["code"]
        return self.lan(
            "post",
            "/api/lan/pair",
            data=json.dumps({"code": code, "name": name}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
            HTTP_USER_AGENT=GOOD_UA,
            **extra,
        )

    def test_paired_mobile_photos_create_manual_tasks_once(self):
        from io import BytesIO

        from django.core.files.uploadedfile import SimpleUploadedFile
        from PIL import Image

        from .models import Paper

        buf = BytesIO()
        Image.new("RGB", (720, 1024), "white").save(buf, "PNG")

        def send(content, **fields):
            return self.lan(
                "post",
                "/api/lan/photo",
                HTTP_X_QB_REQUEST="1",
                data={"photo": SimpleUploadedFile("mobile.png", content, content_type="image/png"), **fields},
            )

        self.enable()
        self.assertEqual(send(buf.getvalue()).status_code, 401)
        self.pair_phone()
        self.assertEqual(send(buf.getvalue()).status_code, 403)
        extra = {"content_type": "application/json", "HTTP_X_QB_REQUEST": "1"}
        switch = "/api/lan/photo-access"
        self.assertEqual(self.lan("post", switch, data='{"enabled":true}', **extra).status_code, 403)
        self.assertEqual(self.client.post(switch, data='{"enabled":true}', **extra).status_code, 200)
        self.assertTrue(self.lan("get", "/api/lan/device").json()["photoEnabled"])
        self.assertEqual(send(b"not-photo").status_code, 400)
        self.assertEqual(send(buf.getvalue(), allow_cloud="1").status_code, 400)
        self.assertFalse(Paper.objects.exists())
        result = send(buf.getvalue())
        self.assertEqual(result.status_code, 201, result.content[:200])
        self.assertTrue(result.json()["received"])
        self.assertFalse(result.json()["needs_attention"])
        self.assertTrue(send(buf.getvalue()).json()["duplicate"])
        paper = Paper.objects.get()
        self.assertEqual(paper.processing_plan["mode"], "manual")
        self.assertTrue(Path(paper.source_path).is_file())
        self.assertEqual(len(paper.pages), 1)
        lan_access.disable()
        self.enable()
        self.assertFalse(lan_access.is_photo_enabled())

    def test_folder_scope_and_app_metadata(self):
        from . import library_folders
        from .models import PublishedQuestion

        self.enable()
        manifest = self.lan("get", "/lan/app.webmanifest")
        self.assertEqual(json.loads(manifest.content)["start_url"], "/eagle")
        self.assertEqual(self.lan("get", "/lan/icon-192.png").status_code, 200)
        self.pair_phone()
        for i in range(1, 4):
            pub = PublishedQuestion.objects.create(
                number=i,
                version=1,
                source_filename="qa",
                question_type="single",
                content_hash=str(i),
                search_text=f"demo{i}",
                content={"stem": f"demo{i}"},
            )
        state = library_folders._empty_state()
        state["user_folders"] = [
            {"id": "parent", "name": "集合", "questionIds": []},
            {"id": "child", "name": "子集", "parentId": "parent", "questionIds": [str(pub.id)]},
        ]
        with mock.patch.object(library_folders, "_load_unlocked", return_value=state):
            url = "/api/library?bulk=1&mobile_folder=parent"
            result = self.lan("get", url).json()
            self.assertEqual(result["total"], 1)
            self.assertEqual(result["items"][0]["id"], str(pub.id))
            self.assertEqual(self.lan("get", url + "&q=absent").json()["total"], 0)
            self.assertEqual(self.lan("get", url + "x").status_code, 404)

    def test_mobile_workspace_and_tutor_consent(self):
        self.enable()
        self.pair_phone()
        for path in ["/eagle", "/whiteboard"]:
            mobile = self.lan("get", path).content
            self.assertIn(b"/lan/mobile.js", mobile)
            self.assertNotIn(b"/eagle/workbench.js", mobile)
            self.assertNotIn(b"/lan/mobile.js", self.client.get(path).content)
        extra = {"content_type": "application/json", "HTTP_X_QB_REQUEST": "1"}
        ask = "/api/lan/tutor"
        switch = "/api/lan/tutor-access"
        payload = json.dumps({"message": "why", "model": "ignored"})
        self.assertEqual(self.lan("post", ask, data=payload, **extra).status_code, 403)
        self.assertEqual(self.lan("post", switch, data='{"enabled":true}', **extra).status_code, 403)
        with mock.patch("core.lan_views._tutor_available", return_value=True):
            self.assertEqual(self.client.post(switch, data='{"enabled":true}', **extra).status_code, 200)
            self.assertTrue(self.lan("get", "/api/lan/device").json()["tutorEnabled"])
            cfg = {
                "provider": "minimax",
                "base_url": "https://example.invalid/v1",
                "model": "selected",
                "api_keys": ["test-key"],
                "thinking": False,
            }
            with (
                mock.patch("core.companion_client.resolve_brains_context", return_value=({}, {"deep": cfg})),
                mock.patch("core.lan_views.requests.post") as send,
            ):
                send.return_value.status_code = 200
                send.return_value.json.return_value = {"choices": [{"message": {"content": "answer"}}], "private": 1}
                self.assertEqual(self.lan("post", ask, data=payload, **extra).json(), {"answer": "answer"})
                self.assertEqual(send.call_args.kwargs["json"]["model"], "selected")
            self.assertEqual(self.lan("get", "/api/whiteboards/companion/settings").status_code, 403)
            lan_access.disable()
            self.enable()
            self.assertFalse(lan_access.is_tutor_enabled())

    def test_loopback_requests_pass_untouched(self):
        self.assertEqual(self.client.get("/api/health", HTTP_HOST="127.0.0.1:8768").status_code, 200)
        self.assertEqual(self.client.get("/library", HTTP_HOST="127.0.0.1:8768").status_code, 200)
        self.assertEqual(self.client.get("/library", HTTP_HOST="localhost:8768").status_code, 200)

    def test_dns_rebinding_style_host_on_loopback_is_refused(self):
        for host in ("evil.example", "evil.example:8768", "mybox.ts.net", "127.0.0.1.example.com"):
            with self.subTest(host=host):
                response = self.client.get("/api/health", HTTP_HOST=host)
                self.assertEqual(response.status_code, 403)
                self.assertIn("地址", response.json()["error"])
        # 语法不对的 Host 还是交给 Django 报 400
        self.assertEqual(self.client.get("/api/health", HTTP_HOST="user@localhost").status_code, 400)

    def test_public_source_is_refused_and_told_to_use_the_local_page(self):
        response = self.client.get("/api/health", REMOTE_ADDR="203.0.113.5", HTTP_HOST="203.0.113.5:8768")
        self.assertEqual(response.status_code, 403)
        self.assertIn("本机", response.json()["error"])
        self.assertIn("no-store", response["Cache-Control"])
        self.assertIn("private", response["Cache-Control"])

    def test_lan_source_with_a_foreign_host_is_refused(self):
        for host in ("evil.example:8768", "192.168.10.5.evil.example:8768", "ts.net"):
            with self.subTest(host=host):
                response = self.lan("get", "/api/health", HTTP_HOST=host)
                self.assertEqual(response.status_code, 403)
                self.assertIn("地址", response.json()["error"])

    def test_switch_off_denies_lan_except_the_pair_page(self):
        health = self.lan("get", "/api/health")
        self.assertEqual(health.status_code, 403)
        self.assertIn("没有开启局域网访问", health.json()["error"])
        page = self.lan("get", "/library")
        self.assertEqual(page.status_code, 403)
        self.assertEqual(page["Content-Type"].split(";")[0], "text/html")
        self.assertIn("局域网访问未开启", page.content.decode("utf-8"))
        pair_page = self.lan("get", "/pair")
        self.assertEqual(pair_page.status_code, 200)
        self.assertEqual(pair_page["Content-Type"].split(";")[0], "text/html")
        # 开关没开时配对接口本身也拒绝
        refused = self.pair_phone(code="123456")
        self.assertEqual(refused.status_code, 403)
        self.assertIn("没有开启", refused.json()["error"])

    def test_unpaired_lan_request_gets_401_and_pages_go_to_pair(self):
        self.enable()
        api = self.lan("get", "/api/library")
        self.assertEqual(api.status_code, 401)
        self.assertEqual(api.json()["unpaired"], True)
        page = self.lan("get", "/eagle")
        self.assertEqual(page.status_code, 302)
        self.assertEqual(page["Location"], "/pair")
        static = self.lan("get", "/eagle/workbench.js")
        self.assertEqual(static.status_code, 302)
        self.assertEqual(self.lan("get", "/pair").status_code, 200)
        self.assertEqual(self.lan("get", "/api/lan/device").status_code, 401)

    def test_pair_api_needs_the_request_header_and_json(self):
        self.enable()
        code = lan_access.describe_settings()["pairing"]["code"]
        body = json.dumps({"code": code, "name": "手机"})
        no_header = self.lan("post", "/api/lan/pair", data=body, content_type="application/json")
        self.assertEqual(no_header.status_code, 403)
        form = self.lan(
            "post",
            "/api/lan/pair",
            data="code=123456",
            content_type="application/x-www-form-urlencoded",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(form.status_code, 415)
        wrong = self.lan(
            "post",
            "/api/lan/pair",
            data=json.dumps({"code": _wrong_for(code), "name": "手机"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(wrong.status_code, 400)
        self.assertIn("不正确", wrong.json()["error"])
        self.assertEqual(len(lan_access.describe_settings()["devices"]), 0)

    def test_discovery_is_desktop_only_and_never_pairs(self):
        response = self.client.get("/api/assistant/capabilities")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(set(response.json()["lan"]), {"enabled", "listening", "whiteboard_write"})
        self.assertFalse(response.json()["lan"]["enabled"])
        self.enable()
        self.pair_phone()
        self.assertEqual(self.lan("get", "/api/assistant/capabilities").status_code, 403)

    def test_paired_phone_can_browse_search_open_basket_and_export(self):
        self.enable()
        paired = self.pair_phone()
        self.assertEqual(paired.status_code, 200)
        body = paired.json()
        token = body["token"]
        self.assertRegex(token, r"^[0-9a-f]{64}$")
        self.assertEqual(body["name"], "测试手机")
        morsel = paired.cookies[lan_access.DEVICE_COOKIE]
        self.assertEqual(morsel.value, token)
        output = morsel.output().lower()
        self.assertIn("httponly", output)
        self.assertIn("samesite=lax", output.replace(" ", ""))

        self.assertEqual(self.lan("get", "/api/health").status_code, 200)
        self.assertEqual(self.lan("get", "/eagle").status_code, 200)
        self.assertEqual(self.lan("get", "/eagle-print-preview.html").status_code, 200)
        self.assertEqual(self.lan("get", "/eagle/workbench.js").status_code, 200)
        self.assertEqual(self.lan("get", "/library").status_code, 403, "废弃的经典题库页不对手机开放")
        listing = self.lan("get", "/api/library?limit=5&q=函数")
        self.assertEqual(listing.status_code, 200)
        self.assertIn("items", listing.json())
        drafts = self.lan("get", "/api/library/drafts")
        self.assertEqual(drafts.status_code, 200)
        self.assertIn("drafts", drafts.json())
        export = self.lan(
            "post",
            "/api/library/export-docx",
            data=json.dumps({"ids": []}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertNotIn(export.status_code, {401, 403}, "配对的手机应能走到导出视图（内容为空由视图自己报错）")
        device = self.lan("get", "/api/lan/device")
        self.assertEqual(device.status_code, 200)
        self.assertEqual(device.json()["device"]["name"], "测试手机")

    def test_paired_tablet_can_open_write_and_save_a_whiteboard(self):
        """平板 / 手机默认只读查看白板；开启手写协作后可新建并修改自己的演草页，删除始终仅限电脑端。"""
        from unittest.mock import patch

        from .models import WhiteboardBoard

        self.enable()
        device_a = self.pair_phone(name="测试平板 A").json()["device"]
        page = self.lan("get", "/whiteboard")
        self.assertEqual(page.status_code, 200)
        self.assertEqual(page["Content-Type"].split(";")[0], "text/html")
        self.assertIn(b'data-qb-lan="1"', page.content)
        self.assertIn(b'data-qb-lan-write="0"', page.content)
        # 确保不影响共享模板缓存与本机访问
        desktop_page = self.client.get("/whiteboard/")
        self.assertNotIn(b"data-qb-lan", desktop_page.content)
        self.assertEqual(self.client.get("/whiteboard/").content, desktop_page.content)
        eagle_lan = self.lan("get", "/eagle")
        self.assertIn(b'data-qb-lan="1"', eagle_lan.content)
        self.assertNotIn(b"data-qb-lan", self.client.get("/eagle").content)

        # 白板页引用的每个脚本 / 样式（含合并进来的档案、回放、性能模块）都必须放行，否则平板上白板会缺功能
        refs = re.findall(r'(?:src|href)="(/[^"]+\.(?:js|css)(?:\?[^"]*)?)"', page.content.decode("utf-8"))
        self.assertTrue(refs, "白板页应引用静态脚本 / 样式")
        for ref in refs:
            with self.subTest(asset=ref):
                self.assertEqual(
                    self.lan("get", ref).status_code, 200, f"局域网配对后应能取到白板页引用的静态资源：{ref}"
                )

        # 局域网请求伴学脚本只返回开源空桩，绝不尝试拉起闭源 Sidecar
        with patch("core.plugins.ensure_companion_running") as ensure_mock:
            stub_resp = self.lan("get", "/whiteboard-companion.js?v=4")
            self.assertEqual(stub_resp.status_code, 200)
            self.assertEqual(self.lan("get", "/whiteboard-stickers.js").status_code, 200)
            ensure_mock.assert_not_called()
        for blocked_asset in (
            "/whiteboard-monitor.js",
            "/whiteboard-monitor.css",
            "/static/companion-plugin-settings.js",
            "/static/companion-plugin-settings.css",
            "/whiteboard-companion-ui.js",
            "/whiteboard-companion-ui.css",
            "/whiteboard/avatars/gentle.webp",
        ):
            self.assertEqual(self.lan("get", blocked_asset).status_code, 403)

        # 默认只读模式下，禁止新建/修改/删除白板
        extra = {"content_type": "application/json", "HTTP_X_QB_REQUEST": "1"}
        ro_create = self.lan("post", "/api/whiteboards", data=json.dumps({"paper_style": "grid"}), **extra)
        self.assertEqual(ro_create.status_code, 403)
        self.assertEqual(ro_create.json().get("code"), "lan_read_only")

        # 电脑端新建白板并写入合成私有伴学数据
        desktop_board = self.client.post("/api/whiteboards", data=json.dumps({"title": "电脑原稿"}), **extra).json()[
            "board"
        ]
        desktop_id = desktop_board["id"]
        fields = {"question_placed": True, "stroke_timeline": []}
        private = {
            **fields,
            "tips": [{"suggestion": "local-only-tip"}],
            "blackboard": {
                "prethink": {"verified_solution": "local-only-solution"},
                "problem_state": {"student_method": "local-only-method"},
            },
        }
        WhiteboardBoard.objects.filter(pk=desktop_id).update(companion_state=private)

        # 只读模式下可查看但看不到伴学私有字段，也不能改或删
        listed = self.lan("get", "/api/whiteboards?standalone=1")
        self.assertEqual(listed.status_code, 200)
        self.assertTrue(listed.json()["ok"])
        fetched_desktop = self.lan("get", f"/api/whiteboards/{desktop_id}")
        self.assertEqual(fetched_desktop.status_code, 200)
        self.assertEqual(fetched_desktop.json()["board"]["companion_state"], fields)
        self.assertTrue(fetched_desktop.json()["board"]["lan_access"]["read_only"])
        self.assertFalse(fetched_desktop.json()["board"]["lan_access"]["can_delete"])
        self.assertEqual(
            self.lan("put", f"/api/whiteboards/{desktop_id}", data='{"stroke_count":9}', **extra).status_code, 403
        )
        self.assertEqual(self.lan("delete", f"/api/whiteboards/{desktop_id}", HTTP_X_QB_REQUEST="1").status_code, 403)

        # 开启手写协作开关（仅本机允许操作）
        self.assertEqual(
            self.lan("post", "/api/lan/whiteboard-write", data='{"enabled":true}', **extra).status_code, 403
        )
        toggle = self.client.post("/api/lan/whiteboard-write", data='{"enabled":true}', **extra)
        self.assertEqual(toggle.status_code, 200)
        self.assertTrue(toggle.json()["whiteboardWriteEnabled"])
        self.assertIn(b'data-qb-lan-write="1"', self.lan("get", "/whiteboard/").content)
        self.assertTrue(self.lan("get", "/api/lan/device").json()["whiteboardWriteEnabled"])

        # 开启后仍保护电脑端已有白板
        prot = self.lan("put", f"/api/whiteboards/{desktop_id}", data='{"stroke_count":9}', **extra)
        self.assertEqual(prot.status_code, 403)
        self.assertEqual(prot.json().get("code"), "lan_board_protected")
        self.assertEqual(self.lan("delete", f"/api/whiteboards/{desktop_id}", HTTP_X_QB_REQUEST="1").status_code, 403)

        # 平板 A 新建自己的白板并写入/读取，不含私有伴学字段和 _lan_origin
        created = self.lan(
            "post", "/api/whiteboards", data=json.dumps({"publication_id": None, "paper_style": "grid"}), **extra
        )
        self.assertEqual(created.status_code, 201, created.content[:200])
        board_id = created.json()["board"]["id"]
        self.assertTrue(created.json()["board"]["lan_access"]["can_write"])
        self.assertFalse(created.json()["board"]["lan_access"]["can_delete"])
        self.assertNotIn("_lan_origin", created.json()["board"]["companion_state"])

        # 模拟本机后来在该平板白板上追加了伴学记录，平板保存和读取仍须隔离且不破坏本机原记录
        merged_private = {
            "_lan_origin": {
                "device_id": device_a["id"],
                "device_name": "测试平板 A",
                "created_at": "2026-12-20T00:00:00+00:00",
            },
            **private,
        }
        WhiteboardBoard.objects.filter(pk=board_id).update(companion_state=merged_private)
        for method in ("get", "patch", "put"):
            args = (
                {}
                if method == "get"
                else {
                    "data": json.dumps(
                        {
                            "title": "平板随笔",
                            "stroke_count": 3,
                            "svg": "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
                        }
                    ),
                    **extra,
                }
            )
            resp = self.lan(method, f"/api/whiteboards/{board_id}", **args)
            self.assertEqual(resp.status_code, 200, resp.content[:200])
            self.assertEqual(resp.json()["board"]["companion_state"], fields)
            self.assertNotIn(b"local-only", resp.content)
            self.assertNotIn(b"_lan_origin", resp.content)
        self.assertEqual(WhiteboardBoard.objects.get(pk=board_id).companion_state, merged_private)
        self.assertIn(b"local-only-tip", self.client.get(f"/api/whiteboards/{board_id}").content)
        self.assertEqual(
            self.lan("get", f"/api/whiteboards/{board_id}/preview.png").status_code,
            404,
            "没画过预览图的板走到视图自己报 404，而不是被网关 403",
        )
        # 删除自己的白板仍限制在电脑端
        self.assertEqual(self.lan("delete", f"/api/whiteboards/{board_id}", HTTP_X_QB_REQUEST="1").status_code, 403)
        self.assertEqual(
            self.lan("delete", f"/api/whiteboards/{board_id}", HTTP_X_QB_REQUEST="1").json().get("code"),
            "lan_delete_forbidden",
        )

        # 配对第二台设备 B：也不能覆盖设备 A 的白板
        token_b = self.pair_phone(name="测试平板 B").json()["token"]
        self.assertEqual(
            self.lan(
                "put",
                f"/api/whiteboards/{board_id}",
                data='{"stroke_count":99}',
                HTTP_AUTHORIZATION=f"Bearer {token_b}",
                **extra,
            ).status_code,
            403,
        )

        # 伴学 / 档案 / 存为解析图 / 监控接口一律拒绝，档案接口带 local_only
        for method, path in (
            ("get", "/api/whiteboards/companion/status"),
            ("get", "/api/whiteboards/companion/settings"),
            ("post", f"/api/whiteboards/{board_id}/save-solution-image"),
            ("get", "/whiteboard/monitor"),
            ("post", "/api/internal/checkpoint"),
            ("get", "/api/whiteboards/archive/status"),
            ("post", f"/api/whiteboards/{board_id}/archive/events"),
        ):
            with self.subTest(path=path):
                opts = {"HTTP_X_QB_REQUEST": "1", "content_type": "application/json"} if method == "post" else {}
                response = self.lan(method, path, **opts)
                self.assertEqual(response.status_code, 403)
                if "/archive" in path:
                    self.assertEqual(response.json().get("code"), "local_only")
                else:
                    self.assertIn("局域网访问只开放", response.json()["error"])

    def test_lan_backup_excludes_pairing_state(self):
        from . import library_transfer

        self.assertIn(lan_access.STATE_FILENAME, library_transfer.SKIP_NAMES)

    def test_lan_server_starts_only_when_enabled_and_stops_immediately(self):
        import urllib.error
        import urllib.request

        from django.core.handlers.wsgi import WSGIHandler

        from . import lan_server

        self.addCleanup(lan_server.stop)
        lan_server.stop()
        # 构造一个最小 WSGI 应用经 LanAccessMiddleware 校验
        with mock.patch.object(lan_server, "get_wsgi_application", return_value=WSGIHandler()):
            # 默认关闭：不会启动监听
            st_off = lan_server.sync(0, force=True, bind_addresses=["127.0.0.1"])
            self.assertFalse(st_off["active"])
            # 找一个临时空闲端口，模拟开启后在指定地址动态启动
            import socket

            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind(("127.0.0.1", 0))
                port = probe.getsockname()[1]
            self.enable()
            st_on = lan_server.sync(port, force=True, bind_addresses=["127.0.0.1"])
            self.assertTrue(st_on["active"])
            self.assertEqual(st_on["addresses"], [{"ip": "127.0.0.1", "port": port}])
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=3) as resp:
                self.assertEqual(resp.status, 200)
            # 关闭后立即停止监听并拒绝连接
            lan_access.disable()
            st_after = lan_server.stop()
            self.assertFalse(st_after["active"])
            with self.assertRaises((urllib.error.URLError, ConnectionRefusedError, OSError)):
                urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1)

    def test_paired_phone_is_still_shut_out_of_local_only_features(self):
        self.enable()
        self.assertEqual(self.pair_phone().status_code, 200)
        for method, path in (
            ("get", "/api/settings/credentials"),
            ("get", "/api/settings/api-config"),
            ("get", "/api/export-preferences"),
            ("post", "/api/backup/export"),
            ("post", "/api/library/copy-image"),
            ("get", "/settings"),
            ("get", "/"),
            ("post", "/api/lan/enable"),
            ("get", "/api/lan/settings"),
            ("get", "/api/whiteboards/companion/handwriting"),
            ("get", "/api/whiteboards/companion/handwriting/sheet.png"),
            ("post", "/api/whiteboards/companion/handwriting/quiz"),
            ("post", "/api/whiteboards/companion/handwriting/feedback"),
        ):
            with self.subTest(path=path):
                extra = {"HTTP_X_QB_REQUEST": "1", "content_type": "application/json"} if method == "post" else {}
                response = self.lan(method, path, **extra)
                self.assertEqual(response.status_code, 403)
                self.assertIn("局域网访问只开放", response.json()["error"])

    def test_ui_bridge_reply_tells_the_page_to_stop_retrying(self):
        """界面桥只给本机 CLI/MCP 用；手机上的 ui-bridge.js 收到 code=local_only 就不再重试注册。"""
        self.enable()
        self.assertEqual(self.pair_phone().status_code, 200)
        for method, path in (
            ("post", "/api/ui/page/register"),
            ("post", "/api/ui/page/state"),
            ("get", "/api/ui/page/poll?tab_id=x&wait=20"),
            ("get", "/api/ui/agent/status"),
        ):
            with self.subTest(path=path):
                extra = {"HTTP_X_QB_REQUEST": "1", "content_type": "application/json"} if method == "post" else {}
                response = self.lan(method, path, **extra)
                self.assertEqual(response.status_code, 403)
                self.assertEqual(response.json()["code"], "local_only")
                self.assertIn("本机", response.json()["error"])
                self.assertIn("no-store", response["Cache-Control"])

    def test_bearer_token_authenticates_without_cookies(self):
        self.enable()
        token = self.pair_phone().json()["token"]
        self.client.cookies.clear()
        self.assertEqual(self.lan("get", "/api/health").status_code, 401)
        ok = self.lan("get", "/api/lan/device", HTTP_AUTHORIZATION=f"Bearer {token}")
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()["device"]["name"], "测试手机")

    def test_wrong_tokens_are_counted_and_the_source_is_blocked_after_ten(self):
        self.enable()
        for _ in range(10):
            response = self.lan("get", "/api/health", HTTP_AUTHORIZATION="Bearer " + "0" * 64)
            self.assertEqual(response.status_code, 401)
        blocked = self.lan("get", "/api/health", HTTP_AUTHORIZATION="Bearer " + "0" * 64)
        self.assertEqual(blocked.status_code, 429)
        self.assertIn("Retry-After", blocked.headers)
        self.assertIn("尝试次数过多", blocked.json()["error"])
        other = self.lan("get", "/api/health", REMOTE_ADDR="192.168.10.51", HTTP_AUTHORIZATION="Bearer " + "0" * 64)
        self.assertEqual(other.status_code, 401, "封的是这个地址，不连坐别的设备")

    def test_disabling_cuts_access_and_enabling_again_keeps_the_phone_paired(self):
        self.enable()
        self.assertEqual(self.pair_phone().status_code, 200)
        self.assertEqual(self.lan("get", "/api/health").status_code, 200)
        disabled = self.client.post(
            "/api/lan/disable", data="{}", content_type="application/json", HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(disabled.status_code, 200)
        cut = self.lan("get", "/api/health")
        self.assertEqual(cut.status_code, 403)
        self.assertIn("没有开启", cut.json()["error"])
        self.enable()
        self.assertEqual(self.lan("get", "/api/health").status_code, 200, "重新打开后不用让手机重新配对")

    def test_removing_a_device_cuts_its_cookie(self):
        self.enable()
        pair = self.pair_phone().json()
        removed = self.client.post(
            f"/api/lan/devices/{pair['device']['id']}/remove",
            data="{}",
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(removed.status_code, 200)
        self.assertEqual(self.lan("get", "/api/health").status_code, 401)

    def test_a_lan_device_can_never_write_into_the_configured_export_folder(self):
        from . import export_preferences

        request = mock.Mock(headers={"X-QB-Export-Delivery": "configured"}, lan_device={"id": "phone"})
        response = mock.Mock(headers={})
        with mock.patch.object(export_preferences, "desktop_capable", return_value=True):
            delivered = export_preferences.deliver(request, response, b"PK\x03\x04", "练习.docx", count=1)
        self.assertIs(delivered, response, "局域网设备只走浏览器下载，不落到电脑的导出目录")
