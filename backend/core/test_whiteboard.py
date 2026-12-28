"""Tests for built-in offline whiteboard storage & open Sidecar proxy protocol."""

from __future__ import annotations

import base64
import io
import json
import os
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest.mock import patch

from django.test import TestCase, override_settings
from PIL import Image

from . import companion_client, library_whiteboard
from .models import Paper, PublishedQuestion, Question, WhiteboardBoard


def _sample_png_data_url(width: int = 120, height: int = 80, color=(255, 255, 255)) -> str:
    img = Image.new("RGB", (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class _MockSidecarServer:
    """Minimal in-process HTTP/SSE stub speaking the Sidecar ``/v1/*`` wire contract."""

    def __init__(self, expected_token: str = "secret-sidecar-token") -> None:
        self.expected_token = expected_token
        self.received_requests: list[tuple[str, str, dict[str, Any] | None]] = []
        parent = self

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                pass

            def _send_json(self, status: int, data: dict[str, Any]) -> None:
                raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(raw)

            def _read_json(self) -> dict[str, Any]:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0:
                    return {}
                return json.loads(self.rfile.read(length).decode("utf-8"))

            def _check_auth(self) -> bool:
                if self.headers.get("X-Companion-Token") != parent.expected_token:
                    self._send_json(401, {"ok": False, "error": "unauthorized"})
                    return False
                return True

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/health":
                    self._send_json(
                        200, {"ok": True, "engine": "tiyouju-companion", "version": "1.0.0", "monitor_enabled": False}
                    )
                    return
                if not self._check_auth():
                    return
                parent.received_requests.append(("GET", self.path, None))
                if self.path == "/v1/settings/raw":
                    self._send_json(
                        200, {"ok": True, "settings": {"dual_mode": "dual", "fast_mode": "auto", "persona": "lively"}}
                    )
                    return
                if self.path == "/v1/assets/whiteboard-companion.js":
                    body = b"window.WhiteboardCompanion = { fromSidecar: true };"
                    self.send_response(200)
                    self.send_header("Content-Type", "application/javascript; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path == "/v1/assets/whiteboard-companion-ui.js":
                    body = b"window.TiyoujuCompanionWhiteboardUI = { version: 2, fromSidecar: true };"
                    self.send_response(200)
                    self.send_header("Content-Type", "application/javascript; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path == "/v1/assets/whiteboard-companion-ui.css":
                    body = b".wb-companion { --from-sidecar: 1; }\n"
                    self.send_response(200)
                    self.send_header("Content-Type", "text/css; charset=utf-8")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path in {
                    "/v1/assets/avatars/gentle.webp",
                    "/v1/assets/avatars/lively.webp",
                    "/v1/assets/avatars/mentor.webp",
                    "/v1/assets/avatars/minimal.webp",
                }:
                    body = b"RIFF" + b"\x00" * 2100
                    self.send_response(200)
                    self.send_header("Content-Type", "image/webp")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path == "/v1/assets/monitor.html":
                    self._send_json(404, {"ok": False, "error": "asset_not_found"})
                    return
                if self.path == "/v1/memory":
                    self._send_json(200, {"ok": True, "memory": {"recording_paused": False, "active_items": []}})
                    return
                if self.path == "/v1/stickers":
                    self._send_json(200, {"ok": True, "stickers": {"custom_stickers": [], "custom_count": 0}})
                    return
                if self.path == "/v1/handwriting":
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "handwriting": {"count": 1, "entries": [{"id": "hw_aabbccddeeff", "symbol": "α"}]},
                        },
                    )
                    return
                if self.path.startswith("/v1/handwriting/sheet.png") or self.path.startswith(
                    "/v1/handwriting/samples/"
                ):
                    raw_png = base64.b64decode(_sample_png_data_url(64, 64).split(",", 1)[1])
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(raw_png)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.wfile.write(raw_png)
                    return
                if self.path.startswith("/v1/usage/export.csv"):
                    csv_raw = "\ufeffusage_id,total_tokens\r\nusg_1,1200\r\n".encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/csv; charset=utf-8")
                    self.send_header("Content-Length", str(len(csv_raw)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.wfile.write(csv_raw)
                    return
                if self.path.startswith("/v1/usage"):
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "usage": {
                                "today": {"calls": 1, "total_tokens": 1200},
                                "all_time": {"calls": 1, "total_tokens": 1200},
                                "recent_events": [{"usage_id": "usg_1", "total_tokens": 1200}],
                            },
                        },
                    )
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_PATCH(self) -> None:  # noqa: N802
                if not self._check_auth():
                    return
                body = self._read_json()
                parent.received_requests.append(("PATCH", self.path, body))
                if self.path.startswith("/v1/handwriting/feedback"):
                    self._send_json(200, {"ok": True, "lexicon": {"feedback_summary": {"total_misreads": 0}}})
                    return
                if self.path.startswith("/v1/handwriting/"):
                    self._send_json(
                        200, {"ok": True, "entry": {"id": "hw_aabbccddeeff", "cue_text": body.get("cue_text", "")}}
                    )
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_DELETE(self) -> None:  # noqa: N802
                if not self._check_auth():
                    return
                parent.received_requests.append(("DELETE", self.path, None))
                if self.path == "/v1/usage":
                    self._send_json(200, {"ok": True, "usage": {"all_time": {"calls": 0, "total_tokens": 0}}})
                    return
                if self.path.startswith("/v1/handwriting/feedback"):
                    self._send_json(200, {"ok": True, "lexicon": {"feedback_summary": {"total_misreads": 0}}})
                    return
                if self.path.startswith("/v1/handwriting/"):
                    self._send_json(200, {"ok": True, "deleted": True})
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_POST(self) -> None:  # noqa: N802
                if not self._check_auth():
                    return
                body = self._read_json()
                parent.received_requests.append(("POST", self.path, body))
                if self.path == "/v1/status":
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "engine_installed": True,
                            "api_ready": True,
                            "vision_ready": True,
                            "supports_images": True,
                            "persona": "lively",
                            "persona_label": "活泼同桌",
                            "dual_mode": "dual",
                            "fast_mode": "auto",
                            "fast_brain": {"ready": True, "model": "mock-fast"},
                            "deep_brain": {"ready": True, "model": "mock-deep"},
                        },
                    )
                    return
                if self.path == "/v1/settings/payload":
                    self._send_json(
                        200,
                        {
                            "engine_installed": True,
                            "settings": {"dual_mode": "dual", "fast_mode": "auto", "persona": "lively"},
                            "status": {"ok": True, "engine_installed": True, "api_ready": True},
                            "engines": body.get("engines") or [],
                            "personas": [{"key": "lively", "label": "活泼同桌"}],
                            "memory": {"recording_paused": False, "active_items": []},
                            "stickers": {"custom_stickers": []},
                        },
                    )
                    return
                if self.path == "/v1/check":
                    inner = body.get("payload") or {}
                    updated_state = {
                        "last_stage": "求解中",
                        "last_status": "on_track",
                        "last_action": "soft_whisper",
                        "tips": [{"id": "t1", "suggestion": "第一步很稳！"}],
                        "blackboard": {"latest_turn_id": int(inner.get("turn_id") or 1), "transcript": []},
                    }
                    if inner.get("stream") is True:
                        self.send_response(200)
                        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                        self.send_header("Connection", "close")
                        self.end_headers()
                        frames = [
                            ("start", {"brain": "fast"}),
                            ("delta", {"text": "第一步很稳！"}),
                            ("_state", {"board_id": body["board"]["id"], "companion_state": updated_state}),
                            (
                                "done",
                                {
                                    "ok": True,
                                    "brain": "fast",
                                    "result": {"action": "soft_whisper", "suggestion": "第一步很稳！"},
                                },
                            ),
                        ]
                        for ev, data in frames:
                            self.wfile.write(f"event: {ev}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode())
                            self.wfile.flush()
                        return
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "brain": "deep",
                            "result": {"action": "soft_whisper", "suggestion": "同步核对完成"},
                            "_state_update": updated_state,
                        },
                    )
                    return
                if self.path == "/v1/handwriting":
                    self._send_json(
                        201, {"ok": True, "entry": {"id": "hw_aabbccddeeff", "symbol": body.get("symbol", "")}}
                    )
                    return
                if self.path == "/v1/handwriting/distill":
                    self._send_json(200, {"ok": True, "has_brains": isinstance(body.get("brains"), dict)})
                    return
                if self.path == "/v1/handwriting/quiz":
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "mode": body.get("mode", "local"),
                            "predicted_symbol": "α",
                            "tokens_used": 0,
                            "has_brains": isinstance(body.get("brains"), dict),
                        },
                    )
                    return
                if self.path == "/v1/handwriting/feedback":
                    self._send_json(
                        201,
                        {
                            "ok": True,
                            "actual_symbol": body.get("actual_symbol", ""),
                            "lexicon": {"feedback_summary": {"total_misreads": 1}},
                        },
                    )
                    return
                if self.path == "/v1/prethink":
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "ready": True,
                            "cached": False,
                            "silent": True,
                            "_prethink_patch": {
                                "question_fingerprint": "fp1",
                                "problem_structure": "一元一次方程",
                                "verified_solution": "x = 2",
                                "common_traps": "移项忘变号",
                                "hint_lv1": "先把 +3 移到右边",
                                "updated_at": "2026-12-13T00:00:00Z",
                            },
                        },
                    )
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


class WhiteboardTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._override = override_settings(DATA_ROOT=Path(self._tmp.name))
        self._override.enable()
        self.addCleanup(self._override.disable)
        companion_client.set_override_endpoint(None, None)
        self.addCleanup(companion_client.set_override_endpoint, None, None)

        self.paper = Paper.objects.create(filename="测试数学卷.pdf", status="done")
        self.question = Question.objects.create(
            paper=self.paper, number=1, stem="解方程：$2x + 3 = 7$。", question_type="free_response", state="approved"
        )
        self.pub = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.question,
            source_filename=self.paper.filename,
            number=1,
            question_type="free_response",
            content={
                "stem": "解方程：$2x + 3 = 7$。",
                "options": {},
                "figures": [],
                "answer": "$x = 2$",
                "analysis": "移项得 $2x = 4$，两边同除以 $2$ 得 $x = 2$。",
            },
            content_hash="a" * 64,
            version=1,
            status=PublishedQuestion.Status.PUBLISHED,
        )
        self.hdr = {"HTTP_X_QB_REQUEST": "1"}

    def test_whiteboard_page_and_vendor_assets_served(self) -> None:
        page = self.client.get("/whiteboard")
        self.assertEqual(page.status_code, 200)
        html = page.content.decode("utf-8")
        self.assertIn("js-draw.bundle.js", html)
        self.assertIn("whiteboard.js", html)
        self.assertIn("wbCompanionMount", html)
        self.assertNotIn("whiteboard-companion.js", html)
        self.assertNotIn("wbCompanionPanel", html)

        wb_js_resp = self.client.get("/whiteboard.js")
        self.assertEqual(wb_js_resp.status_code, 200)
        wb_js_bytes = (
            b"".join(wb_js_resp.streaming_content) if getattr(wb_js_resp, "streaming", False) else wb_js_resp.content
        )
        if hasattr(wb_js_resp, "close"):
            wb_js_resp.close()
        self.assertIn(b"recognizeShape", wb_js_bytes)

        ink_resp = self.client.get("/whiteboard-ink-engine.js")
        self.assertEqual(ink_resp.status_code, 200)
        ink_bytes = b"".join(ink_resp.streaming_content) if getattr(ink_resp, "streaming", False) else ink_resp.content
        if hasattr(ink_resp, "close"):
            ink_resp.close()
        self.assertIn(b"recognizeShape", ink_bytes)

        for geo_path, marker in (
            ("/whiteboard-geo-engine.js", b"WhiteboardGeoEngine"),
            ("/whiteboard-geo-ui.js", b"WhiteboardGeoUI"),
        ):
            geo_resp = self.client.get(geo_path)
            self.assertEqual(geo_resp.status_code, 200, geo_path)
            self.assertIn("application/javascript", geo_resp.headers.get("Content-Type", ""), geo_path)
            geo_bytes = (
                b"".join(geo_resp.streaming_content) if getattr(geo_resp, "streaming", False) else geo_resp.content
            )
            if hasattr(geo_resp, "close"):
                geo_resp.close()
            self.assertIn(marker, geo_bytes)

        js_resp = self.client.get("/vendor/js-draw/js-draw.bundle.js")
        self.assertEqual(js_resp.status_code, 200)
        js_bytes = b"".join(js_resp.streaming_content)
        js_resp.close()
        self.assertGreater(len(js_bytes), 100_000)

        css_resp = self.client.get("/vendor/js-draw/Editor.css")
        self.assertEqual(css_resp.status_code, 200)
        css_resp.close()

        bad_resp = self.client.get("/vendor/js-draw/../../secret.txt")
        self.assertEqual(bad_resp.status_code, 404)

    def test_whiteboard_page_every_referenced_asset_is_served(self) -> None:
        """白板页实际输出的每一个本地静态资源都必须 200 且 Content-Type 正确。

        3.10.7 的 404 根因是 HTML 引用了静态文件而 urls.py 漏登记；这里不再只抽查少量文件名，
        而是解析页面 HTML 逐条请求——新增白板脚本/样式若漏注册路由，会在这里直接失败。
        """
        import re
        from urllib.parse import urlsplit

        html = self.client.get("/whiteboard").content.decode("utf-8")
        refs = re.findall(r"""(?:src|href)\s*=\s*["'](/[^"']+)["']""", html)
        asset_suffixes = {"js", "css", "ico", "png", "svg", "woff", "woff2", "ttf"}
        failures: list[str] = []
        checked = 0
        for ref in refs:
            path = urlsplit(ref).path
            if path.startswith(("//", "/api/")):
                continue
            last_segment = path.rsplit("/", 1)[-1]
            suffix = last_segment.rsplit(".", 1)[-1].lower() if "." in last_segment else ""
            if suffix not in asset_suffixes:
                continue
            checked += 1
            response = self.client.get(path)
            body = b""
            if response.status_code == 200:
                body = (
                    b"".join(response.streaming_content) if getattr(response, "streaming", False) else response.content
                )
            content_type = response.headers.get("Content-Type", "")
            if hasattr(response, "close"):
                response.close()
            if response.status_code != 200:
                failures.append(f"{ref} → {response.status_code}")
                continue
            expected_type = {"js": "javascript", "css": "text/css"}.get(suffix, "")
            if expected_type and expected_type not in content_type:
                failures.append(f"{ref} Content-Type={content_type}")
            elif not body.strip():
                failures.append(f"{ref} 内容为空")
        self.assertGreaterEqual(checked, 20, f"白板页应引用至少 20 个本地静态资源（实际 {checked} 个）")
        self.assertEqual(failures, [], "白板页引用的资源取不到或类型不对：" + "、".join(failures))

    def test_board_crud_svg_sanitization_and_anti_spoiler_payload(self) -> None:
        blocked = self.client.post(
            "/api/whiteboards", data=json.dumps({"publication_id": str(self.pub.pk)}), content_type="application/json"
        )
        self.assertEqual(blocked.status_code, 403)

        created = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk), "paper_style": "dot"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(created.status_code, 201)
        body = created.json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["created"])
        board_id = body["board"]["id"]
        q_payload = body["board"]["question"]
        self.assertNotIn("answer", q_payload["content"])
        self.assertNotIn("analysis", q_payload["content"])
        self.assertTrue(q_payload["has_reference_solution"])
        self.assertEqual(q_payload["reference_solution"]["answer"], "$x = 2$")

        reused = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk), "ensure_latest": True}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(reused.status_code, 200)
        self.assertFalse(reused.json()["created"])
        self.assertEqual(reused.json()["board"]["id"], board_id)

        dirty_svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" onload="alert(1)">'
            '<script>alert("xss")</script><path d="M0 0 L10 10" stroke="#000"/></svg>'
        )
        saved = self.client.put(
            f"/api/whiteboards/{board_id}",
            data=json.dumps(
                {
                    "svg": dirty_svg,
                    "preview_data_url": _sample_png_data_url(),
                    "paper_style": "ruled",
                    "stroke_count": 7,
                }
            ),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertEqual(saved.json()["board"]["stroke_count"], 7)
        self.assertTrue(saved.json()["board"]["has_preview"])

        loaded = self.client.get(f"/api/whiteboards/{board_id}").json()
        self.assertNotIn("<script", loaded["board"]["svg"].lower())
        self.assertNotIn("onload=", loaded["board"]["svg"].lower())
        self.assertIn("<path", loaded["board"]["svg"])

        preview = self.client.get(f"/api/whiteboards/{board_id}/preview.png")
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(preview["Content-Type"], "image/png")

        sol_resp = self.client.post(
            f"/api/whiteboards/{board_id}/save-solution-image",
            data=json.dumps({"snapshot_data_url": _sample_png_data_url(300, 200, (240, 248, 244))}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(sol_resp.status_code, 200)
        self.assertTrue(sol_resp.json()["ok"])
        self.assertIn("figure", sol_resp.json())

        folder = Path(self._tmp.name) / "whiteboards" / board_id
        self.assertTrue(folder.is_dir())
        deleted = self.client.delete(f"/api/whiteboards/{board_id}", **self.hdr)
        self.assertEqual(deleted.status_code, 200)
        self.assertFalse(WhiteboardBoard.objects.filter(pk=board_id).exists())
        self.assertFalse(folder.exists())

    def test_standalone_whiteboard_serializes_siblings_without_circular_reference(self) -> None:
        res = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": None, "ensure_latest": False, "paper_style": "blank"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(res.status_code, 201, res.content)
        payload = res.json()
        self.assertTrue(payload["ok"])
        board = payload["board"]
        self.assertIsNone(board["publication_id"])
        self.assertEqual(len(board["siblings"]), 1)
        self.assertEqual(board["siblings"][0]["id"], board["id"])

    def test_mark_question_placed_and_filter_answer_figures(self) -> None:
        self.pub.content = {
            **self.pub.content,
            "figures": [
                {"file": "figure-1.png", "layout": "block", "position": "stem"},
                {"file": "figure-2.png", "layout": "block", "position": "answer"},
            ],
        }
        self.pub.save(update_fields=["content"])
        folder = Path(self._tmp.name) / "library" / str(self.pub.pk)
        folder.mkdir(parents=True, exist_ok=True)
        for fname in ("figure-1.png", "figure-2.png"):
            Image.new("RGB", (80, 60), (255, 255, 255)).save(folder / fname, format="PNG")

        created = self.client.post(
            "/api/whiteboards",
            data=json.dumps({"publication_id": str(self.pub.pk), "paper_style": "blank"}),
            content_type="application/json",
            **self.hdr,
        ).json()
        board_id = created["board"]["id"]
        visible_figs = created["board"]["question"]["content"]["figures"]
        self.assertEqual([f["file"] for f in visible_figs], ["figure-1.png"])

        saved = self.client.put(
            f"/api/whiteboards/{board_id}",
            data=json.dumps(
                {
                    "svg": '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"></svg>',
                    "stroke_count": 0,
                    "mark_question_placed": True,
                }
            ),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(saved.status_code, 200)
        self.assertTrue(saved.json()["board"]["companion_state"]["question_placed"])

    def test_graceful_degradation_when_sidecar_not_installed(self) -> None:
        # Sidecar not configured -> status reports engine_installed=False, settings returns None
        status_resp = self.client.get("/api/whiteboards/companion/status")
        self.assertEqual(status_resp.status_code, 200)
        status_body = status_resp.json()
        self.assertFalse(status_body["engine_installed"])
        self.assertFalse(status_body["api_ready"])
        self.assertIsNone(library_whiteboard.companion_settings_payload())

        # Companion JS routes return clean no-op stubs instead of 500 so whiteboard boots cleanly
        js_stub = self.client.get("/whiteboard-companion.js")
        self.assertEqual(js_stub.status_code, 200)
        self.assertEqual(js_stub.get("Cache-Control"), "no-store")
        js_stub_text = js_stub.content.decode("utf-8")
        self.assertIn("WhiteboardCompanion", js_stub_text)
        self.assertIn("telemetry: snapshot", js_stub_text)
        self.assertIn("analyzeStroke", js_stub_text)
        self.assertIn("clearSnooze", js_stub_text)
        stk_stub = self.client.get("/whiteboard-stickers.js")
        self.assertEqual(stk_stub.status_code, 200)
        self.assertEqual(stk_stub.get("Cache-Control"), "no-store")
        self.assertIn("WhiteboardStickers", stk_stub.content.decode("utf-8"))

        ui_js_stub = self.client.get("/whiteboard-companion-ui.js")
        self.assertEqual(ui_js_stub.status_code, 200)
        self.assertEqual(ui_js_stub.get("Cache-Control"), "no-store")
        self.assertIn("TiyoujuCompanionWhiteboardUI", ui_js_stub.content.decode("utf-8"))
        self.assertIn("__stub: true", ui_js_stub.content.decode("utf-8"))

        ui_css_stub = self.client.get("/whiteboard-companion-ui.css")
        self.assertEqual(ui_css_stub.status_code, 200)
        self.assertIn("wb-companion-upgrade-card", ui_css_stub.content.decode("utf-8"))

        self.assertEqual(self.client.get("/whiteboard/avatars/gentle.webp?v=1").status_code, 404)

        # Monitor pages & endpoints stay 404
        self.assertEqual(self.client.get("/whiteboard/monitor").status_code, 404)
        self.assertEqual(self.client.get("/api/whiteboards/companion/monitor").status_code, 404)

        # Companion check returns clear 503
        board = WhiteboardBoard.objects.create(publication=self.pub, title="离线白板")
        chk = self.client.post(
            f"/api/whiteboards/{board.pk}/companion/check",
            data=json.dumps({"trigger": "manual_check"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(chk.status_code, 503)
        self.assertFalse(chk.json()["engine_installed"])

    def test_sidecar_proxy_sync_sse_state_persistence_and_prethink_merge(self) -> None:
        mock_srv = _MockSidecarServer()
        self.addCleanup(mock_srv.close)
        companion_client.set_override_endpoint(mock_srv.url, mock_srv.expected_token)

        board = WhiteboardBoard.objects.create(
            publication=self.pub, title="Sidecar 代理测试", companion_state={"question_placed": True}
        )

        # 1. Status & Settings & Assets proxy through Sidecar
        st = self.client.get("/api/whiteboards/companion/status").json()
        self.assertTrue(st["engine_installed"])
        self.assertTrue(st["api_ready"])

        js_asset = self.client.get("/whiteboard-companion.js")
        self.assertEqual(js_asset.status_code, 200)
        self.assertIn("fromSidecar", js_asset.content.decode("utf-8"))
        ui_js_asset = self.client.get("/whiteboard-companion-ui.js")
        self.assertEqual(ui_js_asset.status_code, 200)
        self.assertIn("fromSidecar", ui_js_asset.content.decode("utf-8"))
        ui_css_asset = self.client.get("/whiteboard-companion-ui.css")
        self.assertEqual(ui_css_asset.status_code, 200)
        self.assertIn("--from-sidecar", ui_css_asset.content.decode("utf-8"))
        self.assertEqual(self.client.get("/whiteboard/monitor").status_code, 404)

        # 2. Prethink merges _prethink_patch atomically without leaking internal key to browser
        pt = self.client.post(
            f"/api/whiteboards/{board.pk}/companion/prethink",
            data=json.dumps({}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(pt.status_code, 200)
        pt_body = pt.json()
        self.assertTrue(pt_body["ready"])
        self.assertNotIn("_prethink_patch", pt_body)

        board.refresh_from_db()
        self.assertEqual(board.companion_state["blackboard"]["prethink"]["verified_solution"], "x = 2")
        self.assertTrue(board.companion_state["question_placed"])

        # 3. SSE check streams start/delta/done while silently intercepting _state and preserving prethink!
        sse_resp = self.client.post(
            f"/api/whiteboards/{board.pk}/companion/check",
            data=json.dumps({"trigger": "user_question", "brain": "fast", "stream": True, "turn_id": 2}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(sse_resp.status_code, 200)
        raw_sse = b"".join(sse_resp.streaming_content).decode("utf-8")
        self.assertIn("event: start", raw_sse)
        self.assertIn("event: delta", raw_sse)
        self.assertIn("event: done", raw_sse)
        self.assertNotIn("event: _state", raw_sse)

        board.refresh_from_db()
        self.assertEqual(board.companion_state["tips"][0]["suggestion"], "第一步很稳！")
        self.assertEqual(board.companion_state["blackboard"]["prethink"]["verified_solution"], "x = 2")
        self.assertTrue(board.companion_state["question_placed"])

        # 4. Sync check pops _state_update cleanly
        sync_resp = self.client.post(
            f"/api/whiteboards/{board.pk}/companion/check",
            data=json.dumps({"trigger": "manual_check", "brain": "deep", "stream": False}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(sync_resp.status_code, 200)
        sync_body = sync_resp.json()
        self.assertTrue(sync_body["ok"])
        self.assertNotIn("_state_update", sync_body)

        # 5. Memory, Stickers & Usage Metering proxy cleanly
        self.assertEqual(self.client.get("/api/whiteboards/companion/memory").status_code, 200)
        self.assertEqual(self.client.get("/api/whiteboards/companion/stickers").status_code, 200)
        usg_resp = self.client.get("/api/whiteboards/companion/usage?days=7&limit=20")
        self.assertEqual(usg_resp.status_code, 200)
        self.assertEqual(usg_resp.json()["usage"]["all_time"]["total_tokens"], 1200)

        csv_resp = self.client.get("/api/whiteboards/companion/usage/export.csv?days=30")
        self.assertEqual(csv_resp.status_code, 200)
        self.assertIn("attachment", csv_resp["Content-Disposition"])
        self.assertIn("usg_1,1200", csv_resp.content.decode("utf-8-sig"))

        del_resp = self.client.delete("/api/whiteboards/companion/usage", **self.hdr)
        self.assertEqual(del_resp.status_code, 200)
        self.assertEqual(del_resp.json()["usage"]["all_time"]["total_tokens"], 0)

    def test_whiteboard_preset_avatar_assets_served(self) -> None:
        mock_srv = _MockSidecarServer()
        self.addCleanup(mock_srv.close)
        companion_client.set_override_endpoint(mock_srv.url, mock_srv.expected_token)

        for name in ("gentle", "lively", "mentor", "minimal"):
            resp = self.client.get(f"/whiteboard/avatars/{name}.webp?v=1")
            try:
                self.assertEqual(resp.status_code, 200, f"{name}.webp should be proxied from Sidecar")
                self.assertEqual(resp["Content-Type"], "image/webp")
                self.assertIn("immutable", resp["Cache-Control"])
                payload = b"".join(resp.streaming_content) if getattr(resp, "streaming", False) else resp.content
                self.assertGreater(len(payload), 2000)
            finally:
                resp.close()

        bad_resp = self.client.get("/whiteboard/avatars/unknown.webp")
        self.assertEqual(bad_resp.status_code, 404)
        traversal_resp = self.client.get("/whiteboard/avatars/../index.html")
        self.assertEqual(traversal_resp.status_code, 404)

    def test_iter_sse_events_decodes_utf8_when_upstream_omits_charset(self) -> None:
        import requests

        sse_body = 'event: delta\ndata: {"text":"诶，刚坐下就开始刷题啦！"}\n\n'
        resp = requests.Response()
        resp.status_code = 200
        resp.headers["Content-Type"] = "text/event-stream"
        resp.encoding = "ISO-8859-1"
        resp.raw = io.BytesIO(sse_body.encode("utf-8"))

        events = list(companion_client.iter_sse_events(resp))
        self.assertEqual(events, [("delta", {"text": "诶，刚坐下就开始刷题啦！"})])

    def test_minimax_deepseek_flash_fast_brain_uses_low_thinking(self) -> None:
        # P1.3: DeepSeek-Flash 快脑默认极速关闭思考（仅 M3.1 强开），由 Sidecar 按场景动态开启 low 思考
        ds_cfg = companion_client._build_fast_request_config("minimax", "DeepSeek-Flash")
        self.assertFalse(ds_cfg["thinking"])
        self.assertEqual(ds_cfg["reasoning_effort"], "low")
        self.assertTrue(ds_cfg["supports_images"])

        m3_cfg = companion_client._build_fast_request_config("minimax", "MiniMax-M3")
        self.assertFalse(m3_cfg["thinking"])

        deep_cfg = {
            "provider": "minimax",
            "model": "DeepSeek-Flash",
            "base_url": "https://api.minimax.cn/v1",
            "supports_images": True,
            "thinking": True,
            "reasoning_effort": "high",
        }
        with patch("core.library_ai_settings.saved_key_status", return_value={"minimax": {"configured": True}}):
            fast_cfg, label = companion_client._resolve_fast_config({"fast_mode": "auto"}, deep_cfg)
        self.assertIsNotNone(fast_cfg)
        assert fast_cfg is not None
        self.assertEqual(fast_cfg["model"], "DeepSeek-Flash")
        self.assertFalse(fast_cfg["thinking"])
        self.assertEqual(fast_cfg["reasoning_effort"], "low")
        self.assertIn("DeepSeek-Flash 极速档", label)

        with (
            patch(
                "core.companion_client._fetch_raw_prefs",
                return_value={"dual_mode": "dual", "fast_mode": "auto", "persona": "lively"},
            ),
            patch(
                "core.plugins.load_companion_override_key",
                return_value={
                    "configured": True,
                    "provider": "minimax",
                    "model": "DeepSeek-Flash",
                    "base_url": "https://api.minimax.cn/v1",
                    "api_key": "sk-test-only",
                },
            ),
            patch("core.companion_client.get_endpoint", return_value=("http://127.0.0.1:41901", "tok")),
        ):
            _meta, exec_brains = companion_client.resolve_brains_context(include_keys=True)
        self.assertFalse(exec_brains["fast"]["thinking"])
        self.assertEqual(exec_brains["fast"]["reasoning_effort"], "low")

    def test_doubao_deepseek_flash_fast_brain_declares_vision(self) -> None:
        cfg = companion_client._build_fast_request_config("doubao", "deepseek-v4-1-flash-261214")
        self.assertTrue(cfg["supports_images"])
        legacy = companion_client._build_fast_request_config("doubao", "ep-1234")
        self.assertFalse(legacy["supports_images"])

        deep_cfg = {
            "provider": "doubao",
            "model": "deepseek-v4-1-flash-261214",
            "base_url": "https://ark.cn-beijing.volces.com/api/v3",
            "supports_images": False,
            "thinking": True,
            "reasoning_effort": "high",
        }
        with patch("core.library_ai_settings.saved_key_status", return_value={"doubao": {"configured": True}}):
            fast_cfg, _label = companion_client._resolve_fast_config({"fast_mode": "auto"}, deep_cfg)
        self.assertIsNotNone(fast_cfg)
        assert fast_cfg is not None
        self.assertTrue(fast_cfg["supports_images"])

    def test_issue100_fast_fallback_reason_reports_silent_fallback_cause(self) -> None:
        self.assertEqual(companion_client.compute_fast_fallback_reason({"fast_mode": "auto"}, {}), "mode_auto")
        self.assertEqual(
            companion_client.compute_fast_fallback_reason(
                {"fast_mode": "custom", "fast_provider": "", "fast_model": "MiniMax-M3"}, {}
            ),
            "provider_empty",
        )
        self.assertEqual(
            companion_client.compute_fast_fallback_reason(
                {"fast_mode": "custom", "fast_provider": "minimax", "fast_model": ""}, {"minimax": {"configured": True}}
            ),
            "model_empty",
        )
        self.assertEqual(
            companion_client.compute_fast_fallback_reason(
                {"fast_mode": "custom", "fast_provider": "gemini", "fast_model": "gemini-2.5-flash"},
                {"gemini": {"configured": False}},
            ),
            "key_missing",
        )
        self.assertEqual(
            companion_client.compute_fast_fallback_reason(
                {"fast_mode": "custom", "fast_provider": "minimax", "fast_model": "MiniMax-M3"},
                {"minimax": {"configured": True}},
            ),
            "",
        )

    def test_explicit_deep_model_never_falls_through_to_verified_answer(self) -> None:
        cfg = {
            "source": "agent",
            "provider": "minimax",
            "model": "DeepSeek-Flash",
            "base_url": "https://example.invalid",
            "key_configured": True,
            "verified": False,
            "ready": False,
        }
        with (
            patch("core.intake_agent_settings.load", return_value=cfg),
            patch("core.library_ai_settings.public_status", return_value={"api_ready": True}),
            patch("core.library_ai_settings._load", return_value={"provider": "nvidia"}) as answer,
        ):
            self.assertEqual(companion_client._resolve_deep_config(), (cfg, "reasoning", cfg))
            cfg["key_configured"] = False
            self.assertEqual(companion_client._resolve_deep_config(), (None, "reasoning", cfg))
            answer.assert_not_called()
            with (
                patch("core.plugins.load_companion_override_key", return_value={}),
                patch.object(companion_client, "_fetch_raw_prefs", return_value={"fast_mode": "auto"}),
                patch.object(companion_client, "_resolve_fast_config") as automatic,
            ):
                meta, _ = companion_client.resolve_brains_context()
                self.assertIsNone(meta["deep"])
                self.assertIsNone(meta["fast"])
                automatic.assert_not_called()
            # P1.2+: 即使 source="answer"，若槽位已明确填写 provider/model 而缺 key，仍禁止静默跳 NVIDIA
            cfg["source"] = "answer"
            self.assertEqual(companion_client._resolve_deep_config()[0], None)
            # 只有未指定任何 provider/model 时才读取全局已就绪答题服务商
            cfg["provider"] = ""
            cfg["model"] = ""
            self.assertEqual(companion_client._resolve_deep_config()[0]["provider"], "nvidia")

    def test_issue76_deepseek_fast_routing_and_non_blocking_companion_test(self) -> None:
        # 1. Obsolete M3.1-Flash-Preview removed from defaults & fast suggestions
        from . import intake_agent_settings, provider_catalog

        self.assertNotIn("MiniMax-M3.1-Flash-Preview", companion_client.FAST_MODEL_SUGGESTIONS["minimax"])
        self.assertEqual(provider_catalog.MINIMAX_ANSWER_MODEL, "MiniMax-M4")
        self.assertIn("deepseek-chat", companion_client.FAST_MODEL_SUGGESTIONS["deepseek"])
        self.assertIn("deepseek-reasoner", companion_client.FAST_MODEL_SUGGESTIONS["deepseek"])
        self.assertIn("deepseek-chat", intake_agent_settings.public()["models"]["deepseek"])

        # 2. 尊重用户选定的 DeepSeek 同源模型，不再私自切换模型名称或跨商漂移
        deep_ds = {
            "provider": "deepseek",
            "model": "deepseek-reasoner",
            "base_url": "https://api.deepseek.com",
            "supports_images": False,
            "thinking": True,
            "reasoning_effort": "high",
        }
        with patch("core.library_ai_settings.saved_key_status", return_value={"deepseek": {"configured": True}}):
            fast_ds, label_ds = companion_client._resolve_fast_config({"fast_mode": "auto"}, deep_ds)
        self.assertIsNotNone(fast_ds)
        assert fast_ds is not None
        self.assertEqual(fast_ds["model"], "deepseek-reasoner")
        self.assertFalse(fast_ds["thinking"])
        self.assertIn("与慢脑同源", label_ds)

        # 3. Companion deep brain still resolves when key is configured even before probe passes
        unverified_intake = {
            "provider": "deepseek",
            "model": "deepseek-chat",
            "base_url": "https://api.deepseek.com",
            "supports_images": False,
            "thinking": False,
            "verified": False,
            "ready": False,
            "key_configured": True,
            "source": "agent",
        }
        with (
            patch("core.intake_agent_settings.load", return_value=unverified_intake),
            patch("core.library_ai_settings.public_status", return_value={"api_ready": False}),
        ):
            resolved_cfg, src_kind, _ = companion_client._resolve_deep_config()
        self.assertIsNotNone(resolved_cfg)
        self.assertEqual(src_kind, "reasoning")

        # 4. Non-blocking test endpoint returns 200 diagnostic JSON both on success and upstream failure
        ok_resp = type("Resp", (), {"status_code": 200, "json": lambda self: {"model": "deepseek-chat"}})()
        with (
            patch("core.library_ai_settings.saved_key_status", return_value={"deepseek": {"configured": True}}),
            patch("core.library_ai_settings._key", return_value="sk-test"),
            patch("core.companion_client.requests.post", return_value=ok_resp),
        ):
            res_ok = self.client.post(
                "/api/whiteboards/companion/test",
                data=json.dumps({"provider": "deepseek", "model": "deepseek-chat", "role": "fast"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
        self.assertEqual(res_ok.status_code, 200)
        self.assertTrue(res_ok.json()["ok"])
        self.assertIn("latency_ms", res_ok.json())

        fail_resp = type("Resp", (), {"status_code": 502, "json": lambda self: {"error": {"message": "bad gateway"}}})()
        with (
            patch("core.library_ai_settings.saved_key_status", return_value={"deepseek": {"configured": True}}),
            patch("core.library_ai_settings._key", return_value="sk-test"),
            patch("core.companion_client.requests.post", return_value=fail_resp),
        ):
            res_fail = self.client.post(
                "/api/whiteboards/companion/test",
                data=json.dumps({"provider": "deepseek", "model": "deepseek-chat", "role": "slow"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
        self.assertEqual(res_fail.status_code, 200)
        self.assertFalse(res_fail.json()["ok"])
        self.assertIn("仍可正常使用", res_fail.json()["error"])

    def test_handwriting_proxy_and_local_quiz_never_attaches_keys(self) -> None:
        # 1. Sidecar offline -> 503 graceful JSON without crashing
        off_resp = self.client.get("/api/whiteboards/companion/handwriting")
        self.assertEqual(off_resp.status_code, 503)
        self.assertFalse(off_resp.json()["engine_installed"])

        # 2. Invalid IDs / path traversal strictly 404 before touching Sidecar
        self.assertEqual(self.client.get("/api/whiteboards/companion/handwriting/samples/..secret").status_code, 404)
        self.assertEqual(
            self.client.patch(
                "/api/whiteboards/companion/handwriting/bad-id", data="{}", content_type="application/json", **self.hdr
            ).status_code,
            404,
        )

        # 3. With Sidecar running -> full CRUD, sheet PNG, sample PNG, local quiz (no brains), VLM quiz/distill (with brains)
        mock_srv = _MockSidecarServer()
        self.addCleanup(mock_srv.close)
        companion_client.set_override_endpoint(mock_srv.url, mock_srv.expected_token)

        r_get = self.client.get("/api/whiteboards/companion/handwriting")
        self.assertEqual(r_get.status_code, 200)
        self.assertEqual(r_get.json()["handwriting"]["count"], 1)

        r_post = self.client.post(
            "/api/whiteboards/companion/handwriting",
            data=json.dumps({"symbol": "α", "data_url": _sample_png_data_url(64, 64)}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(r_post.status_code, 201)

        r_smp = self.client.get("/api/whiteboards/companion/handwriting/samples/smp_aabbccddeeff.png")
        self.assertEqual(r_smp.status_code, 200)
        self.assertEqual(r_smp["Content-Type"], "image/png")

        r_sheet = self.client.get("/api/whiteboards/companion/handwriting/sheet.png?symbols=α,a")
        self.assertEqual(r_sheet.status_code, 200)
        self.assertEqual(r_sheet["Content-Type"], "image/png")

        with patch.object(
            companion_client, "resolve_brains_context", return_value=({}, {"deep": {"model": "m"}})
        ) as m_br:
            r_local = self.client.post(
                "/api/whiteboards/companion/handwriting/quiz",
                data=json.dumps({"mode": "local", "data_url": _sample_png_data_url(64, 64)}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_local.status_code, 200)
            self.assertFalse(r_local.json()["has_brains"])
            m_br.assert_not_called()

            r_vlm = self.client.post(
                "/api/whiteboards/companion/handwriting/quiz",
                data=json.dumps({"mode": "vlm", "data_url": _sample_png_data_url(64, 64)}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_vlm.status_code, 200)
            self.assertTrue(r_vlm.json()["has_brains"])
            self.assertEqual(m_br.call_count, 1)

            r_distill = self.client.post(
                "/api/whiteboards/companion/handwriting/distill",
                data=json.dumps({"symbols": ["α", "a"]}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_distill.status_code, 200)
            self.assertTrue(r_distill.json()["has_brains"])

        r_patch = self.client.patch(
            "/api/whiteboards/companion/handwriting/hw_aabbccddeeff",
            data=json.dumps({"cue_text": "绕圈交叉"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(r_patch.status_code, 200)
        r_del = self.client.delete("/api/whiteboards/companion/handwriting/hw_aabbccddeeff", **self.hdr)
        self.assertEqual(r_del.status_code, 200)

        r_fb_post = self.client.post(
            "/api/whiteboards/companion/handwriting/feedback",
            data=json.dumps({"kind": "misread", "actual_symbol": "阿尔法", "predicted_symbol": "a"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(r_fb_post.status_code, 201)
        self.assertEqual(r_fb_post.json()["lexicon"]["feedback_summary"]["total_misreads"], 1)

        r_fb_del = self.client.delete("/api/whiteboards/companion/handwriting/feedback", **self.hdr)
        self.assertEqual(r_fb_del.status_code, 200)
        self.assertEqual(r_fb_del.json()["lexicon"]["feedback_summary"]["total_misreads"], 0)

    def test_recognize_formula_uses_builtin_vision_engine_and_validates_input(self):
        # 1. 非法图片格式应返回 400
        r_bad = self.client.post(
            "/api/whiteboards/recognize-formula",
            data=json.dumps({"image_data_url": "not-an-image"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(r_bad.status_code, 400)
        self.assertFalse(r_bad.json()["ok"])

        sample_img = _sample_png_data_url(120, 60)

        # 2. 未配置视觉模型时返回 409 并引导去 API 配置
        with (
            patch("core.readers.primary_engine", return_value=None),
            patch("core.readers.assistant_mode", return_value=False),
        ):
            r_unconf = self.client.post(
                "/api/whiteboards/recognize-formula",
                data=json.dumps({"image_data_url": sample_img}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_unconf.status_code, 409)
            self.assertIn("API 配置", r_unconf.json()["error"])

        # 3. 已配置内置读题视觉模型时，清洗代码块与 $ 符号并返回标准公式
        fake_engine = object()
        with (
            patch("core.readers.primary_engine", return_value=fake_engine),
            patch("core.readers.assistant_mode", return_value=False),
            patch("core.readers.configured", return_value=False),
            patch("core.readers.chat", return_value="```latex\n$y = x^2 - 2x$\n```") as m_chat,
        ):
            r_ok = self.client.post(
                "/api/whiteboards/recognize-formula",
                data=json.dumps({"image_data_url": sample_img}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_ok.status_code, 200)
            self.assertTrue(r_ok.json()["ok"])
            self.assertEqual(r_ok.json()["formula"], "y = x^2 - 2x")
            self.assertEqual(m_chat.call_count, 1)

    def test_recognize_formula_reads_saved_vision_credentials_in_secret_free_web_process(self):
        """桌面 Web 进程环境变量不含明文 API Key（只有 QB_*_CONFIGURED=1），应按需读取本地加密凭据并支持备选看图渠道回落。"""
        from core import readers

        sample_img = _sample_png_data_url(120, 60)
        minimax_engine = readers.Engine("minimax", "MiniMax-M3.1-Flash-Preview")
        zhipu_engine = readers.Engine("zhipu", "glm-4.6v")

        class _FakeResp:
            def __init__(self, status_code: int, payload: dict):
                self.status_code = status_code
                self._payload = payload

            def json(self):
                return self._payload

        seen_calls: list[tuple[str, str]] = []

        def fake_post(url, *, json, timeout, allow_redirects, headers):
            seen_calls.append((url, headers["Authorization"]))
            if "minimax" in url:
                return _FakeResp(
                    200, {"choices": [{"message": {"content": "<think>手写是 x 的平方</think>\n$y = x^2$"}}]}
                )
            return _FakeResp(200, {"choices": [{"message": {"content": "y = \\sin(x)"}}]})

        clean_env = {k: v for k, v in os.environ.items() if "API_KEY" not in k and "ACCOUNTS" not in k}
        clean_env["QB_MINIMAX_CONFIGURED"] = "1"
        with (
            patch.dict(os.environ, clean_env, clear=True),
            patch("core.preferences.load_configuration", return_value=None),
            patch("core.readers.primary_engine", return_value=minimax_engine),
            patch("core.readers.assistant_mode", return_value=False),
            patch("core.readers.configured", side_effect=lambda p: p == "minimax"),
            patch("core.library_whiteboard._saved_vision_keys", return_value=["dpapi-minimax-secret"]),
            patch("requests.post", side_effect=fake_post),
        ):
            r_ok = self.client.post(
                "/api/whiteboards/recognize-formula",
                data=json.dumps({"image_data_url": sample_img}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_ok.status_code, 200)
            self.assertTrue(r_ok.json()["ok"])
            self.assertEqual(r_ok.json()["formula"], "y = x^2")
            self.assertEqual(len(seen_calls), 1)
            self.assertEqual(seen_calls[0][1], "Bearer dpapi-minimax-secret")
            self.assertNotIn("MINIMAX_API_KEY", os.environ)

        # 主看图渠道失败时自动回落到第二个已配置的看图读题渠道（绝不依赖伴学插件）
        def fail_minimax_then_zhipu(url, *, json, timeout, allow_redirects, headers):
            if "minimax" in url:
                return _FakeResp(429, {"error": "rate limit"})
            return _FakeResp(200, {"choices": [{"message": {"content": "y = \\sin(x)"}}]})

        with (
            patch.dict(os.environ, clean_env, clear=True),
            patch("core.preferences.load_configuration", return_value=None),
            patch("core.readers.primary_engine", return_value=minimax_engine),
            patch("core.readers.assistant_mode", return_value=False),
            patch("core.readers.configured", side_effect=lambda p: p in {"minimax", "zhipu"}),
            patch(
                "core.readers.provider_model",
                side_effect=lambda p, _c=None: zhipu_engine.model if p == "zhipu" else minimax_engine.model,
            ),
            patch(
                "core.library_whiteboard._saved_vision_keys",
                side_effect=lambda p: ["k-mini"] if p == "minimax" else ["k-zhipu"],
            ),
            patch("requests.post", side_effect=fail_minimax_then_zhipu),
        ):
            r_fb = self.client.post(
                "/api/whiteboards/recognize-formula",
                data=json.dumps({"image_data_url": sample_img}),
                content_type="application/json",
                **self.hdr,
            )
            self.assertEqual(r_fb.status_code, 200)
            self.assertTrue(r_fb.json()["ok"])
            self.assertEqual(r_fb.json()["formula"], "y = \\sin(x)")
