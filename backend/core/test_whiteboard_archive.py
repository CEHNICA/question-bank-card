"""Tests for whiteboard permanent archive proxy endpoints (P0)."""

from __future__ import annotations

import base64
import io
import json
import tempfile
import threading
import urllib.parse
import zipfile
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest.mock import patch

from django.test import TestCase, override_settings
from PIL import Image

from . import companion_client, library_whiteboard
from .models import Paper, PublishedQuestion, Question, WhiteboardBoard


def _png_data_url() -> str:
    img = Image.new("RGB", (24, 16), (255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


class _ArchiveMockSidecar:
    def __init__(self, expected_token: str = "archive-token") -> None:
        self.expected_token = expected_token
        self.requests: list[tuple[str, str, dict[str, Any] | None]] = []
        self.export_hits: list[str] = []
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

            def _send_raw(self, status: int, raw: bytes, mime: str) -> None:
                self.send_response(status)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(raw)

            def _read_json(self) -> dict[str, Any]:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0:
                    return {}
                return json.loads(self.rfile.read(length).decode("utf-8"))

            def _authorized(self) -> bool:
                if self.headers.get("X-Companion-Token") != parent.expected_token:
                    self._send_json(401, {"ok": False, "error": "unauthorized"})
                    return False
                return True

            def do_GET(self) -> None:  # noqa: N802
                parsed = urllib.parse.urlsplit(self.path)
                path = parsed.path
                if path == "/health":
                    self._send_json(200, {"ok": True, "engine": "tiyouju-companion", "version": "3.6.0"})
                    return
                if not self._authorized():
                    return
                parent.requests.append(("GET", self.path, None))
                if path == "/v1/archive/status":
                    self._send_json(200, {"ok": True, "integrity": "ok", "counts": {"messages": 3}})
                    return
                if path == "/v1/archive/backups":
                    self._send_json(200, {"ok": True, "backups": [{"name": "b1.sqlite3"}]})
                    return
                if path == "/v1/archive/export":
                    parent.export_hits.append(parsed.query)
                    buf = io.BytesIO()
                    with zipfile.ZipFile(buf, "w") as zf:
                        zf.writestr("思考档案.md", "# 档案\n")
                    self._send_raw(200, buf.getvalue(), "application/zip")
                    return
                if path.startswith("/v1/archive/snapshots/"):
                    self._send_raw(200, b"\x89PNG\r\n\x1a\nsnap", "image/png")
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_POST(self) -> None:  # noqa: N802
                parsed = urllib.parse.urlsplit(self.path)
                path = parsed.path
                if not self._authorized():
                    return
                body = self._read_json()
                parent.requests.append(("POST", path, body))
                if path == "/v1/archive/events":
                    ids = [str(e.get("event_id") or "") for e in body.get("events") or []]
                    self._send_json(
                        200, {"ok": True, "accepted_ids": ids, "inserted": len(ids), "duplicates": 0, "rejected": []}
                    )
                    return
                if path == "/v1/archive/replay":
                    self._send_json(200, {"ok": True, "board_id": body["board_id"], "events": []})
                    return
                if path == "/v1/archive/board":
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "registered": True,
                            "current_board_id": body.get("board_id"),
                            "counts": {"messages": 2},
                            "attempts": [],
                            "timeline": [],
                        },
                    )
                    return
                if path == "/v1/archive/notes":
                    self._send_json(201, {"ok": True, "note": {"note_id": "note_1", **(body.get("note") or {})}})
                    return
                if path == "/v1/archive/snapshots":
                    self._send_json(200, {"ok": True, "stored": True, "snapshot_id": "snp_1"})
                    return
                if path == "/v1/archive/search":
                    self._send_json(200, {"ok": True, "query": body.get("q"), "hits": [], "total": 0})
                    return
                if path == "/v1/archive/backup":
                    self._send_json(200, {"ok": True, "name": "companion-archive-test.sqlite3"})
                    return
                if path == "/v1/archive/restore":
                    self._send_json(200, {"ok": True, "restored_from": body.get("name")})
                    return
                if path == "/v1/archive/migrate/legacy":
                    boards = body.get("boards") or []
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "totals": {
                                "boards_processed": len(boards),
                                "messages_inserted": len(boards) * 2,
                                "snapshots_inserted": len(boards),
                            },
                            "pre_migrate_backup": "companion-archive-pre-migrate.sqlite3",
                        },
                    )
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_PATCH(self) -> None:  # noqa: N802
                if not self._authorized():
                    return
                body = self._read_json()
                parent.requests.append(("PATCH", self.path, body))
                if self.path.startswith("/v1/archive/notes/"):
                    self._send_json(200, {"ok": True, "note": {"note_id": self.path.rsplit("/", 1)[-1], **body}})
                    return
                self._send_json(404, {"ok": False, "error": "not_found"})

            def do_DELETE(self) -> None:  # noqa: N802
                if not self._authorized():
                    return
                body = self._read_json()
                parent.requests.append(("DELETE", self.path, body))
                if self.path.startswith("/v1/archive/notes/"):
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "note": {"note_id": self.path.rsplit("/", 1)[-1], "deleted_at": "2026-12-20T00:00:00Z"},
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

    def find(self, method: str, path: str) -> list[dict[str, Any] | None]:
        return [body for m, p, body in self.requests if m == method and p.startswith(path)]


class WhiteboardArchiveProxyTests(TestCase):
    def test_legacy_engine_needs_upgrade_without_masking_specific_errors(self) -> None:
        with patch.object(companion_client, "request_json", return_value=(404, {"ok": False, "error": "not_found"})):
            response = self.client.get("/api/whiteboards/archive/status")
            self.assertEqual(response.status_code, 503)
            self.assertEqual(response.json()["code"], "archive_upgrade_required")
            self.assertIn("检查更新", response.json()["error"])
        missing = {"ok": False, "error": "note_not_found"}
        with patch.object(companion_client, "request_json", return_value=(404, missing)):
            self.assertEqual(
                library_whiteboard._archive_sidecar_request("DELETE", "/v1/archive/notes/1", {}), (404, missing)
            )

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._override = override_settings(DATA_ROOT=Path(self._tmp.name))
        self._override.enable()
        self.addCleanup(self._override.disable)
        companion_client.set_override_endpoint(None, None)
        self.addCleanup(companion_client.set_override_endpoint, None, None)
        self.hdr = {"HTTP_X_QB_REQUEST": "1"}

        self.paper = Paper.objects.create(filename="测试数学卷.pdf", status="done")
        self.question = Question.objects.create(
            paper=self.paper,
            number=6,
            stem="已知正实数 $x,y$ 满足 $1/x+1/y=2$。",
            question_type="free_response",
            state="approved",
        )
        self.pub = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.question,
            source_filename=self.paper.filename,
            number=6,
            question_type="free_response",
            content={"stem": "已知正实数 $x,y$ 满足 $1/x+1/y=2$。", "options": {}, "section": "第11节 基本量法"},
            content_hash="b" * 64,
            version=1,
            status=PublishedQuestion.Status.PUBLISHED,
            tags_text="|基本量法|最值|",
        )
        self.board = WhiteboardBoard.objects.create(publication=self.pub, title="草稿 1 · 12-19", paper_style="blank")

    def _use_mock(self) -> _ArchiveMockSidecar:
        mock = _ArchiveMockSidecar()
        self.addCleanup(mock.close)
        companion_client.set_override_endpoint(mock.url, mock.expected_token)
        return mock

    def test_archive_events_proxy_requires_guard_and_forwards_question_context(self) -> None:
        mock = self._use_mock()
        body = {
            "events": [
                {
                    "event_id": "ev-1",
                    "kind": "stroke_add",
                    "at": "2026-12-19T10:00:01Z",
                    "seq": 1,
                    "payload": {"count": 1},
                },
                {"event_id": "ev-2", "kind": "undo", "at": "2026-12-19T10:00:03Z", "seq": 2, "payload": {}},
            ]
        }
        url = f"/api/whiteboards/{self.board.pk}/archive/events"
        denied = self.client.post(url, data=json.dumps(body), content_type="application/json")
        self.assertIn(denied.status_code, {403, 400, 409})
        ok = self.client.post(url, data=json.dumps(body), content_type="application/json", **self.hdr)
        self.assertEqual(ok.status_code, 200)
        payload = ok.json()
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["accepted_ids"], ["ev-1", "ev-2"])
        forwarded = mock.find("POST", "/v1/archive/events")[-1]
        assert forwarded is not None
        self.assertEqual(forwarded["board_id"], str(self.board.pk))
        ctx = forwarded["context"]
        self.assertEqual(ctx["publication_id"], str(self.pub.pk))
        self.assertEqual(ctx["question_key"], f"pub:{str(self.pub.pk).lower()}")
        self.assertEqual(ctx["question_label"], "第 6 题")
        self.assertEqual(ctx["page_index"], 1)
        self.assertEqual(ctx["question_snapshot"]["short_id"], f"Q-{str(self.pub.pk).replace('-', '')[:8]}")
        self.assertIn("1/x+1/y=2", ctx["question_snapshot"]["content"]["stem"])
        self.assertEqual(ctx["question_snapshot"]["tags"], ["基本量法", "最值"])
        self.assertNotIn("reference_solution", ctx["question_snapshot"])

        bad = self.client.post(
            url, data=json.dumps({"events": [{"kind": "evil_kind"}]}), content_type="application/json", **self.hdr
        )
        self.assertEqual(bad.status_code, 400)

    def test_put_save_with_archive_snapshot_flag_pushes_saved_board_files(self) -> None:
        mock = self._use_mock()
        url = f"/api/whiteboards/{self.board.pk}"
        body = {
            "svg": '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10"/></svg>',
            "scene_json": {"version": 1, "elements": [{"type": "stroke", "id": "s1"}]},
            "preview_data_url": _png_data_url(),
            "stroke_count": 1,
            "archive_snapshot": "leave",
            "archive_label": "切页前",
        }
        resp = self.client.put(url, data=json.dumps(body), content_type="application/json", **self.hdr)
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertTrue(data["archive_snapshot"]["stored"])
        forwarded = mock.find("POST", "/v1/archive/snapshots")[-1]
        assert forwarded is not None
        self.assertEqual(forwarded["reason"], "leave")
        self.assertEqual(forwarded["label"], "切页前")
        self.assertEqual(forwarded["scene_json"]["elements"][0]["id"], "s1")
        self.assertIn("<svg", forwarded["svg"])
        self.assertTrue(base64.b64decode(forwarded["preview_png_b64"]).startswith(b"\x89PNG"))

        # A normal autosave without the flag must not spam snapshots.
        before = len(mock.find("POST", "/v1/archive/snapshots"))
        body.pop("archive_snapshot")
        resp2 = self.client.put(url, data=json.dumps(body), content_type="application/json", **self.hdr)
        self.assertEqual(resp2.status_code, 200)
        self.assertNotIn("archive_snapshot", resp2.json())
        self.assertEqual(len(mock.find("POST", "/v1/archive/snapshots")), before)

    def test_replay_only_for_requested_page(self) -> None:
        mock = self._use_mock()
        url = f"/api/whiteboards/{self.board.pk}/archive?replay=1"
        self.assertEqual(self.client.get(url + "&cursor=-1").status_code, 400)
        self.assertEqual(self.client.get(url + "&cursor=5&end=3").status_code, 400)
        detail = self.client.get(url + "&cursor=2&end=7")
        self.assertEqual(detail.status_code, 200)
        self.assertIn("no-store", detail["Cache-Control"])
        self.assertEqual(
            mock.find("POST", "/v1/archive/replay"), [{"board_id": str(self.board.pk), "cursor": 2, "end": 7}]
        )

    def test_archive_board_notes_search_export_and_snapshot_file_proxy(self) -> None:
        mock = self._use_mock()
        board_id = self.board.pk
        detail = self.client.get(f"/api/whiteboards/{board_id}/archive?limit=120")
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(detail.json()["current_board_id"], str(board_id))
        forwarded_board = mock.find("POST", "/v1/archive/board")[-1]
        assert forwarded_board is not None
        self.assertEqual(forwarded_board["limit"], 120)

        created = self.client.post(
            f"/api/whiteboards/{board_id}/archive/notes",
            data=json.dumps({"kind": "inspiration", "text": "换基之后更对称", "private": False}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(created.status_code, 201)
        self.assertEqual(created.json()["note"]["text"], "换基之后更对称")
        forwarded_note = mock.find("POST", "/v1/archive/notes")[-1]
        assert forwarded_note is not None
        self.assertEqual(forwarded_note["context"]["question_key"], f"pub:{str(self.pub.pk).lower()}")

        patched = self.client.patch(
            f"/api/whiteboards/{board_id}/archive/notes/note_1",
            data=json.dumps({"text": "改过的灵感", "kind": "question"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(patched.status_code, 200)
        self.assertEqual(patched.json()["note"]["text"], "改过的灵感")
        deleted = self.client.delete(
            f"/api/whiteboards/{board_id}/archive/notes/note_1",
            data=json.dumps({}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(deleted.status_code, 200)
        self.assertTrue(deleted.json()["note"]["deleted_at"])

        search = self.client.get("/api/whiteboards/archive/search?q=" + urllib.parse.quote("换基"))
        self.assertEqual(search.status_code, 200)
        self.assertEqual(mock.find("POST", "/v1/archive/search")[-1]["q"], "换基")

        status = self.client.get("/api/whiteboards/archive/status")
        self.assertEqual(status.status_code, 200)
        self.assertEqual(status.json()["integrity"], "ok")
        backups = self.client.get("/api/whiteboards/archive/backups")
        self.assertEqual(backups.status_code, 200)
        self.assertEqual(backups.json()["backups"][0]["name"], "b1.sqlite3")
        backup = self.client.post(
            "/api/whiteboards/archive/backup",
            data=json.dumps({"label": "unit"}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(backup.status_code, 200)
        self.assertEqual(backup.json()["name"], "companion-archive-test.sqlite3")
        restore = self.client.post(
            "/api/whiteboards/archive/restore",
            data=json.dumps({"name": backup.json()["name"], "confirm": True}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(restore.status_code, 200)
        self.assertTrue(restore.json()["ok"])

        exported = self.client.get(f"/api/whiteboards/{board_id}/archive/export")
        self.assertEqual(exported.status_code, 200)
        self.assertEqual(exported["Content-Type"], "application/zip")
        self.assertIn("attachment;", exported["Content-Disposition"])
        self.assertIn("filename*=UTF-8''", exported["Content-Disposition"])
        with zipfile.ZipFile(io.BytesIO(exported.content)) as zf:
            self.assertIn("思考档案.md", zf.namelist())
        self.assertEqual(
            mock.export_hits[-1], "question_key=" + urllib.parse.quote(f"pub:{str(self.pub.pk).lower()}", safe="")
        )
        self.client.get(f"/api/whiteboards/{board_id}/archive/export?include_private=1")
        self.assertTrue(mock.export_hits[-1].endswith("&include_private=1"))

        snap = self.client.get("/api/whiteboards/archive/snapshots/snp_1/preview")
        self.assertEqual(snap.status_code, 200)
        self.assertEqual(snap["Content-Type"], "image/png")
        self.assertTrue(snap.content.startswith(b"\x89PNG"))
        bad = self.client.get("/api/whiteboards/archive/snapshots/bad..id/preview")
        self.assertEqual(bad.status_code, 404)

        snap_manual = self.client.post(
            f"/api/whiteboards/{board_id}/archive/snapshot",
            data=json.dumps({"reason": "manual", "label": "记下此刻"}),
            content_type="application/json",
            **self.hdr,
        )
        # No files on disk yet for this brand-new board.
        self.assertEqual(snap_manual.status_code, 200)
        self.assertTrue(snap_manual.json().get("skipped") or snap_manual.json().get("stored"))

    def test_free_board_archive_uses_board_scoped_key(self) -> None:
        mock = self._use_mock()
        free_board = WhiteboardBoard.objects.create(publication=None, title="自由白板 · 12-19")
        resp = self.client.post(
            f"/api/whiteboards/{free_board.pk}/archive/events",
            data=json.dumps({"events": [{"event_id": "f1", "kind": "board_open", "seq": 1}]}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(resp.status_code, 200)
        ctx = mock.find("POST", "/v1/archive/events")[-1]["context"]
        self.assertEqual(ctx["question_key"], f"free:{str(free_board.pk).lower()}")
        self.assertEqual(ctx["publication_id"], "")
        self.assertEqual(ctx["question_snapshot"], {})

    def test_legacy_migration_collects_all_boards_with_scene_and_companion_state(self) -> None:
        mock = self._use_mock()
        second = WhiteboardBoard.objects.create(publication=self.pub, title="重做 2 · 12-19", paper_style="grid")
        # Fast Windows runners can create both rows inside the same timestamp tick,
        # falling back to random UUID ordering and flipping page_index.
        WhiteboardBoard.objects.filter(pk=self.board.pk).update(created_at=second.created_at - timedelta(seconds=60))
        self.board.refresh_from_db(fields=["created_at"])
        folder = library_whiteboard._board_dir(self.board.pk)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "scene.json").write_text(json.dumps({"version": 1, "elements": [{"id": "e1"}]}), encoding="utf-8")
        (folder / "scene.svg").write_text(
            '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>', encoding="utf-8"
        )
        (folder / "preview.png").write_bytes(b"\x89PNG\r\n\x1a\npreview")
        self.board.companion_state = {
            "question_placed": True,
            "tips": [
                {
                    "id": "t1",
                    "at": "2026-12-19T10:00:00Z",
                    "turn_id": 1,
                    "user_message": "第一句话",
                    "suggestion": "老师在。",
                    "brain": "fast",
                    "trigger": "user_question",
                }
            ],
            "blackboard": {"transcript": [{"role": "user", "text": "第一句话", "at": "2026-12-19T10:00:00Z"}]},
        }
        self.board.save(update_fields=["companion_state"])

        resp = self.client.post(
            "/api/whiteboards/archive/migrate-legacy", data="{}", content_type="application/json", **self.hdr
        )
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertTrue(data["ok"])
        self.assertEqual(data["boards"], 2)
        self.assertEqual(data["totals"]["boards_processed"], 2)
        self.assertEqual(data["totals"]["messages_inserted"], 4)
        self.assertEqual(data["backups"], ["companion-archive-pre-migrate.sqlite3"])
        batches = mock.find("POST", "/v1/archive/migrate/legacy")
        self.assertEqual(len(batches), 1)  # 2 boards fit in one batch of 4
        bundles = {b["board_id"]: b for b in batches[0]["boards"]}
        b1 = bundles[str(self.board.pk)]
        b2 = bundles[str(second.pk)]
        self.assertEqual(b1["page_index"], 1)
        self.assertEqual(b2["page_index"], 2)
        self.assertEqual(b1["question_label"], "第 6 题")
        self.assertEqual(b1["scene_json"]["elements"][0]["id"], "e1")
        self.assertIn("<svg", b1["svg"])
        self.assertTrue(base64.b64decode(b1["preview_png_b64"]).startswith(b"\x89PNG"))
        self.assertEqual(b1["companion_state"]["tips"][0]["user_message"], "第一句话")
        self.assertNotIn("reference_solution", b1["question_snapshot"])

    def test_sidecar_unavailable_degrades_gracefully(self) -> None:
        companion_client.set_override_endpoint(None, None)
        resp = self.client.get("/api/whiteboards/archive/status")
        self.assertEqual(resp.status_code, 503)
        self.assertFalse(resp.json()["ok"])
        resp2 = self.client.post(
            f"/api/whiteboards/{self.board.pk}/archive/events",
            data=json.dumps({"events": [{"event_id": "x", "kind": "board_open"}]}),
            content_type="application/json",
            **self.hdr,
        )
        self.assertEqual(resp2.status_code, 503)
        self.assertFalse(resp2.json()["engine_installed"])
