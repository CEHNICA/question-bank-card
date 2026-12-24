"""Live HTTP end-to-end test: `tiyouju fast-intake` against the real API and worker."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import LiveServerTestCase, override_settings
from PIL import Image, ImageDraw

from . import intake_agent as agent
from .models import Block, Paper, PublishedQuestion, Question
from .test_agent_cutting import _make_pdf_bytes

ROOT = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("tiyouju_cli_live", ROOT / "tiyouju_cli.py")
cli = importlib.util.module_from_spec(_spec)
sys.modules.setdefault("tiyouju_cli_live", cli)
_spec.loader.exec_module(cli)


def run_json(*argv: str):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), mock.patch.object(cli, "configure_streams"):
        code = cli.main([*argv, "--json"])
    return code, json.loads(out.getvalue()) if out.getvalue().strip() else None


@override_settings(STATIC_URL="/static/")
class FastIntakeLiveTests(LiveServerTestCase):
    host = "127.0.0.1"

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        deadline = time.monotonic() + 20
        last_error: Exception | None = None
        while time.monotonic() < deadline:
            try:
                with urllib.request.urlopen(f"{cls.live_server_url}/api/status", timeout=2):
                    return
            except urllib.error.HTTPError:
                return
            except Exception as error:  # noqa: BLE001
                last_error = error
            time.sleep(0.1)
        raise RuntimeError(f"本地测试服务器 20 秒内没有起来：{last_error}")

    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name) / "data")
        override.enable()
        self.addCleanup(override.disable)
        environment = mock.patch.dict(os.environ, {"TIYOUJU_URL": self.live_server_url, "TIYOUJU_AGENT": ""})
        environment.start()
        self.addCleanup(environment.stop)

        doc = _make_pdf_bytes([["1. Calculate 6 + 9.", "2. Solve x - 2 = 0."], ["3. Find the even number."]])
        response = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("math.pdf", doc)},
            HTTP_X_QB_REQUEST="1",
        )
        self.assertIn(response.status_code, (200, 201), response.content)
        self.paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        Block.objects.create(
            paper=self.paper, seq=10, type="text", page_idx=0, bbox=[80, 80, 900, 160], text="1. Calculate 6 + 9."
        )
        Block.objects.create(
            paper=self.paper, seq=11, type="text", page_idx=0, bbox=[80, 170, 900, 260], text="2. Solve x - 2 = 0."
        )
        Block.objects.create(
            paper=self.paper, seq=21, type="text", page_idx=1, bbox=[80, 120, 900, 190], text="3. Find the even number."
        )

        config = {"ready": True, "token": "cfg", "vision": True, "model": "test"}
        self.enterContext(mock.patch.object(agent, "settings_info", return_value=config))
        self.enterContext(
            mock.patch.object(
                agent.agent_settings,
                "load",
                return_value={
                    "provider": "test",
                    "model": "test",
                    "base_url": "",
                    "supports_images": True,
                    "thinking": True,
                    "reasoning_effort": "high",
                },
            )
        )
        self.enterContext(mock.patch.object(agent, "FAST_CONCURRENCY", 1))
        self.request = self.enterContext(mock.patch.object(agent.ai, "intake_request"))

    def _page_zero(self) -> str:
        return json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "block_ids": [10],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "block_ids": [11],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

    def _page_one(self) -> str:
        return json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "",
                        "question_type": "single_choice",
                        "block_ids": [21],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

    def test_cli_fast_intake_runs_real_http_job_and_returns_cards(self):
        self.request.side_effect = [self._page_zero(), self._page_one()]
        stop = threading.Event()

        def worker():
            try:
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline and not stop.is_set():
                    if agent.process_next():
                        break
                    time.sleep(0.05)
            finally:
                connection.close()

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        try:
            code, result = run_json(
                "fast-intake", "--paper", str(self.paper.pk)[:8], "--allow-cloud", "--timeout", "15"
            )
        finally:
            stop.set()
            thread.join(timeout=5)

        self.assertEqual(code, 0, result)
        self.assertTrue(result["done"])
        self.assertEqual(result["stage"], "done")
        self.assertEqual(len(result["cards"]), 3)
        self.assertEqual(result["fast"]["strategy"], "block_guided")
        self.assertEqual(result["job"]["mode"], "fast")
        self.assertEqual(result["job"]["calls"], 2)
        self.assertEqual(self.request.call_count, 2)
        self.paper.refresh_from_db()
        self.assertEqual(self.paper.questions.count(), 3)
        self.assertFalse(PublishedQuestion.objects.exists())
        self.assertFalse(self.paper.questions.exclude(state=Question.State.YELLOW).exists())
        self.assertNotIn("cfg", json.dumps(result, ensure_ascii=False))

    def test_cli_fast_intake_uploads_photo_and_uses_vision_fallback(self):
        temp_dir = Path(tempfile.mkdtemp(dir=os.environ.get("TEMP") or None))
        photo = temp_dir / "photo.png"
        image = Image.new("RGB", (900, 1200), "white")
        ImageDraw.Draw(image).rectangle((60, 80, 840, 220), outline="black", width=3)
        image.save(photo)
        self.request.side_effect = [
            json.dumps(
                {
                    "questions": [
                        {
                            "number": 1,
                            "section": "",
                            "question_type": "free_response",
                            "boxes": [[60, 80, 840, 220]],
                            "stem": "Solve $x=1$.",
                            "options": {},
                            "confidence": 0.95,
                            "warnings": [],
                        }
                    ],
                    "warnings": [],
                },
                ensure_ascii=False,
            )
        ]
        stop = threading.Event()

        def worker():
            try:
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline and not stop.is_set():
                    if agent.process_next():
                        break
                    time.sleep(0.05)
            finally:
                connection.close()

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        try:
            code, result = run_json(
                "fast-intake", str(photo), "--allow-cloud", "--parse-mode", "native", "--timeout", "15"
            )
        finally:
            stop.set()
            thread.join(timeout=5)
            for item in temp_dir.glob("*"):
                item.unlink(missing_ok=True)
            temp_dir.rmdir()

        self.assertEqual(code, 0, result)
        self.assertTrue(result["done"])
        self.assertTrue(result["upload"]["uploaded"])
        self.assertEqual(result["upload"]["parse_mode"], "native")
        self.assertEqual(result["fast"]["strategy"], "vision_fallback")
        self.assertEqual(len(result["cards"]), 1)
        self.assertEqual(result["job"]["calls"], 1)
        self.assertNotIn("cfg", json.dumps(result, ensure_ascii=False))

    def test_cli_fast_intake_vision_then_snap_end_to_end(self):
        # Pure-vision responses with shifted boxes; blocks already exist on self.paper.
        page0 = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[70, 95, 910, 190]],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[70, 195, 910, 275]],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "",
                        "question_type": "single_choice",
                        "boxes": [[70, 130, 910, 210]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [page0, page1]
        stop = threading.Event()

        def worker():
            try:
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline and not stop.is_set():
                    if agent.process_next():
                        break
                    time.sleep(0.05)
            finally:
                connection.close()

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        try:
            code, result = run_json(
                "fast-intake",
                "--paper",
                str(self.paper.pk)[:8],
                "--strategy",
                "vision_then_snap",
                "--allow-cloud",
                "--timeout",
                "15",
            )
        finally:
            stop.set()
            thread.join(timeout=5)

        self.assertEqual(code, 0, result)
        self.assertTrue(result["done"])
        self.assertEqual(result["fast"]["strategy"], "vision_then_snap")
        self.assertEqual(result["fast"]["snapped_pages"], [0, 1])
        self.assertEqual(result["job"]["calls"], 2)
        self.assertEqual(self.request.call_count, 2)
        cards = {q.number: q for q in self.paper.questions.all()}
        self.assertEqual(cards[1].regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(cards[2].regions[0]["bbox"], [80.0, 170.0, 900.0, 260.0])
        self.assertEqual(cards[3].regions[0]["bbox"], [80.0, 120.0, 900.0, 190.0])
