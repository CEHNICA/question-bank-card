"""官网更新：只认 tiyouju.com，安装包必须对上 SHA-256。"""

import hashlib
import json
import os
import re
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlparse

from django.test import SimpleTestCase, override_settings

from core import app_update, auto_backups
from core.version import APP_VERSION


class _Body:
    def __init__(self, payload: bytes, url: str, status: int = 200, headers: dict | None = None):
        self.payload = payload
        self.url = url
        self.status = status
        self.headers = headers or {}
        self.offset = 0

    def geturl(self):
        return self.url

    def read(self, size=-1):
        if size is None or size < 0:
            size = len(self.payload) - self.offset
        chunk = self.payload[self.offset : self.offset + size]
        self.offset += len(chunk)
        return chunk

    def close(self):
        return None

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


def _response_for(url: str, latest: str, installer: bytes, checksum: str, final_url: str | None = None):
    path = urlparse(url).path
    final = final_url or url
    if path == "/api/latest-release":
        body = json.dumps(
            {
                "version": latest,
                "published_at": "2026-11-26",
                "release_url": "https://github.com/CEHNICA/question-bank-card/releases/tag/v9.9.9",
                "notes": "## 更新亮点\n1. 新增右下角悬浮更新弹窗。",
                "highlights": ["新增右下角悬浮更新弹窗", "自动接入国内 AI Agent", 123, "  "],
            }
        ).encode()
    elif path == "/download/SHA256SUMS.txt":
        body = f"{checksum} *TiYouJu-Setup-{latest}.exe\n".encode()
    elif path == "/download/installer":
        body = installer
    else:
        raise AssertionError(path)
    return _Body(body, final)


class OfficialUpdateTests(SimpleTestCase):
    def setUp(self):
        app_update._CANCEL_DOWNLOAD.clear()
        app_update._READY_INSTALLER = None
        app_update._reset_progress(status="idle")
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.database = self.root / "db.sqlite3"
        import contextlib
        import sqlite3

        with contextlib.closing(sqlite3.connect(self.database)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("CREATE TABLE sample (id INTEGER PRIMARY KEY, val TEXT)")
            conn.execute("INSERT INTO sample (val) VALUES ('base')")
            conn.commit()
        self.settings = override_settings(
            DATA_ROOT=self.root / "data",
            DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": str(self.database)}},
        )
        self.settings.enable()

    def tearDown(self):
        self.settings.disable()
        self.tmp.cleanup()

    def test_a_newer_official_version_is_offered(self):
        installer = b"installer-bytes"
        digest = hashlib.sha256(installer).hexdigest()

        def urlopen(request, timeout):
            return _response_for(request.full_url, "9.9.9", installer, digest)

        with patch.object(app_update.urllib.request, "urlopen", side_effect=urlopen):
            info = app_update.describe_latest()
        self.assertEqual(info["current"], APP_VERSION)
        self.assertTrue(info["update_available"])
        self.assertEqual(info["latest"], "9.9.9")
        self.assertTrue(info["auto_check"])
        self.assertEqual(info["highlights"], ["新增右下角悬浮更新弹窗", "自动接入国内 AI Agent"])
        self.assertIn("悬浮更新弹窗", info["notes"])
        self.assertEqual(info["release_url"], "https://github.com/CEHNICA/question-bank-card/releases/tag/v9.9.9")
        self.assertEqual(app_update._safe_release_url("https://evil.example/payload"), "https://tiyouju.com/")
        self.assertEqual(urlparse(app_update.INSTALLER_URL).query, "source=cn")
        self.assertEqual(urlparse(app_update.INSTALLER_FALLBACK_URL).query, "source=r2")

    def test_auto_check_can_be_turned_off_and_skips_the_network(self):
        app_update.set_auto_check(False)
        self.assertFalse(app_update.auto_check_enabled())
        request = self.client.post("/api/update/check?auto=1", HTTP_X_QB_REQUEST="1")
        self.assertEqual(request.status_code, 200)
        self.assertTrue(request.json()["skipped"])

    def test_install_rejects_a_bad_checksum_and_accepts_the_official_file(self):
        installer = b"official-installer"
        digest = hashlib.sha256(installer).hexdigest()
        calls = []

        def urlopen(request, timeout):
            calls.append(request.full_url)
            return _response_for(request.full_url, "9.9.9", installer, "0" * 64)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=urlopen),
            patch.object(app_update.subprocess, "Popen") as launched,
        ):
            with self.assertRaises(app_update.UpdateError):
                app_update.install_latest()
        launched.assert_not_called()

        def good_open(request, timeout):
            return _response_for(request.full_url, "9.9.9", installer, digest)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=good_open),
            patch.object(app_update.subprocess, "Popen") as launched,
            patch.object(app_update.os, "name", "nt"),
        ):
            result = app_update.install_latest()
        self.assertEqual(result["version"], "9.9.9")
        self.assertTrue(result["can_install"])
        launched.assert_not_called()  # 下载校验完成绝不自行安装
        self.assertEqual(app_update.get_install_progress()["status"], "ready")
        with (
            patch.object(app_update.subprocess, "Popen") as launched,
            patch.object(app_update.os, "name", "nt"),
            patch.object(app_update, "_backup_database") as backup,
        ):
            app_update._install_ready()
        launched.assert_called_once()
        backup.assert_called_once()

    def test_a_redirect_away_from_the_official_site_is_refused(self):
        def urlopen(request, timeout):
            return _response_for(
                request.full_url, "9.9.9", b"x", "ab" * 32, final_url="https://example.invalid/setup.exe"
            )

        with patch.object(app_update.urllib.request, "urlopen", side_effect=urlopen):
            with self.assertRaises(app_update.UpdateError) as caught:
                app_update.describe_latest()
        self.assertIn("tiyouju.com", str(caught.exception))

        # 版本清单与校验码绝不允许跳转到加速 CDN，只认 tiyouju.com。
        def cdn_meta(request, timeout):
            return _response_for(
                request.full_url,
                "9.9.9",
                b"x",
                "ab" * 32,
                final_url="https://1831911687.cdn.123clouddisk.cn/1831911687/tiyouju-releases/latest.json",
            )

        with patch.object(app_update.urllib.request, "urlopen", side_effect=cdn_meta):
            with self.assertRaises(app_update.UpdateError) as caught_cdn:
                app_update.describe_latest()
        self.assertIn("tiyouju.com", str(caught_cdn.exception))

    def test_installer_accepts_trusted_cdn_redirect_and_reuses_resolved_url_for_ranges(self):
        installer = bytes((i % 251) for i in range(150_000))
        digest = hashlib.sha256(installer).hexdigest()
        cdn_url = "https://1831911687.cdn.123clouddisk.cn/1831911687/tiyouju-releases/TiYouJu-Setup-9.9.9.exe"
        seen_urls: list[str] = []

        def cdn_open(request, timeout):
            seen_urls.append(request.full_url)
            parsed = urlparse(request.full_url)
            if parsed.path in {"/api/latest-release", "/download/SHA256SUMS.txt"}:
                return _response_for(request.full_url, "9.9.9", installer, digest)
            range_hdr = request.headers.get("Range") or ""
            match = re.match(r"^bytes=(\d+)-(\d+)$", range_hdr)
            self.assertIsNotNone(match)
            start = int(match.group(1))
            end = min(len(installer) - 1, int(match.group(2)))
            slice_bytes = installer[start : end + 1]
            return _Body(
                slice_bytes,
                cdn_url,
                status=206,
                headers={
                    "Content-Range": f"bytes {start}-{end}/{len(installer)}",
                    "Content-Length": str(len(slice_bytes)),
                },
            )

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update, "_DOWNLOAD_CHUNK_BYTES", 32_768),
            patch.object(app_update, "_READ_BLOCK_BYTES", 8_192),
            patch.object(app_update.urllib.request, "urlopen", side_effect=cdn_open),
        ):
            result = app_update.install_latest()

        self.assertEqual(result["version"], "9.9.9")
        self.assertTrue(result["can_install"])
        self.assertEqual((self.root / "TiYouJu-Setup-9.9.9.exe").read_bytes(), installer)
        # 仅首片经官网 302，后续所有分片直连解析后的高速 CDN 地址，避免重复跨洋跳转。
        self.assertEqual(seen_urls.count(app_update.INSTALLER_URL), 1)
        self.assertGreater(seen_urls.count(cdn_url), 1)

    def test_installer_refuses_untrusted_redirect_without_fallback(self):
        installer = b"official-installer"
        digest = hashlib.sha256(installer).hexdigest()
        seen_urls: list[str] = []

        def evil_redirect(request, timeout):
            seen_urls.append(request.full_url)
            if urlparse(request.full_url).path == "/download/installer":
                return _Body(installer, "https://evil.example/TiYouJu-Setup-9.9.9.exe")
            return _response_for(request.full_url, "9.9.9", installer, digest)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=evil_redirect),
        ):
            with self.assertRaises(app_update.UpdateError) as caught:
                app_update.install_latest()
        self.assertIn("受信任的官方下载源", str(caught.exception))
        self.assertNotIn(app_update.INSTALLER_FALLBACK_URL, seen_urls)

    def test_installer_falls_back_to_r2_when_fast_cdn_fails_or_corrupts(self):
        installer = b"verified-r2-installer-bytes"
        digest = hashlib.sha256(installer).hexdigest()
        cdn_url = "https://1831911687.cdn.123clouddisk.cn/1831911687/tiyouju-releases/TiYouJu-Setup-9.9.9.exe"
        seen_urls: list[str] = []

        def flaky_cdn_then_r2(request, timeout):
            seen_urls.append(request.full_url)
            parsed = urlparse(request.full_url)
            if parsed.path != "/download/installer":
                return _response_for(request.full_url, "9.9.9", installer, digest)
            if parsed.query == "source=cn":
                return _Body(b"corrupted-cdn-payload", cdn_url)
            return _Body(installer, request.full_url)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=flaky_cdn_then_r2),
        ):
            result = app_update.install_latest()

        self.assertEqual(result["version"], "9.9.9")
        self.assertTrue(result["can_install"])
        self.assertIn(app_update.INSTALLER_URL, seen_urls)
        self.assertIn(app_update.INSTALLER_FALLBACK_URL, seen_urls)
        self.assertEqual((self.root / "TiYouJu-Setup-9.9.9.exe").read_bytes(), installer)

    def test_proxy_ssl_eof_automatically_falls_back_to_direct_connection(self):
        """系统代理握手触发 SSL EOF 断链时，版本检查、校验码与安装包应自动切换无代理直连并记住直连偏好。"""
        import ssl
        import urllib.error

        installer = b"direct-bypassed-installer-bytes"
        digest = hashlib.sha256(installer).hexdigest()
        proxy_calls: list[str] = []
        direct_calls: list[str] = []

        def flaky_proxy(request, timeout):
            proxy_calls.append(request.full_url)
            raise urllib.error.URLError(ssl.SSLEOFError("EOF occurred in violation of protocol"))

        def good_direct(request, timeout):
            direct_calls.append(request.full_url)
            return _response_for(request.full_url, "9.9.9", installer, digest)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update, "_can_fallback_direct", return_value=True),
            patch.object(app_update.urllib.request, "urlopen", side_effect=flaky_proxy),
            patch.object(app_update, "_open_direct", side_effect=good_direct),
        ):
            result = app_update.install_latest()

        self.assertEqual(result["version"], "9.9.9")
        self.assertTrue(result["can_install"])
        # 仅首次访问经代理失败后立刻切直连，后续校验码与安装包直接走直连，避免重复撞代理 EOF。
        self.assertEqual(proxy_calls, [app_update.LATEST_URL])
        self.assertIn(app_update.LATEST_URL, direct_calls)
        self.assertIn(app_update.CHECKSUM_URL, direct_calls)
        self.assertIn(app_update.INSTALLER_URL, direct_calls)
        self.assertEqual((self.root / "TiYouJu-Setup-9.9.9.exe").read_bytes(), installer)

    def test_parallel_range_download_and_async_progress_endpoints(self):
        installer = bytes((i % 251) for i in range(150_000))
        digest = hashlib.sha256(installer).hexdigest()
        seen_ranges: list[str] = []

        def ranged_open(request, timeout):
            path = urlparse(request.full_url).path
            if path != "/download/installer":
                return _response_for(request.full_url, "9.9.9", installer, digest)
            range_hdr = request.headers.get("Range") or ""
            seen_ranges.append(range_hdr)
            match = re.match(r"^bytes=(\d+)-(\d+)$", range_hdr)
            self.assertIsNotNone(match)
            start = int(match.group(1))
            end = min(len(installer) - 1, int(match.group(2)))
            slice_bytes = installer[start : end + 1]
            return _Body(
                slice_bytes,
                request.full_url,
                status=206,
                headers={
                    "Content-Range": f"bytes {start}-{end}/{len(installer)}",
                    "Content-Length": str(len(slice_bytes)),
                },
            )

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update, "_DOWNLOAD_CHUNK_BYTES", 32_768),
            patch.object(app_update, "_READ_BLOCK_BYTES", 8_192),
            patch.object(app_update.urllib.request, "urlopen", side_effect=ranged_open),
            patch.object(app_update.subprocess, "Popen") as launched,
            patch.object(app_update.os, "name", "nt"),
        ):
            start_resp = self.client.post("/api/update/install/start", HTTP_X_QB_REQUEST="1")
            self.assertEqual(start_resp.status_code, 200)
            self.assertTrue(start_resp.json()["ok"])
            progress = {}
            for _ in range(100):
                p_resp = self.client.get("/api/update/progress", HTTP_X_QB_REQUEST="1")
                self.assertEqual(p_resp.status_code, 200)
                progress = p_resp.json()
                if not progress["active"] and progress["status"] in {"ready", "succeeded", "failed"}:
                    break
                time.sleep(0.02)

        self.assertEqual(progress["status"], "ready", progress)
        self.assertEqual(progress["percent"], 100.0)
        self.assertEqual(progress["bytes_downloaded"], len(installer))
        self.assertEqual(progress["bytes_total"], len(installer))
        self.assertGreater(len(seen_ranges), 1)
        launched.assert_not_called()
        written_exe = self.root / "TiYouJu-Setup-9.9.9.exe"
        self.assertEqual(written_exe.read_bytes(), installer)

    def test_a_transient_chunk_failure_is_retried_instead_of_failing_the_download(self):
        installer = bytes((i % 251) for i in range(150_000))
        digest = hashlib.sha256(installer).hexdigest()
        flaky_range = "bytes=32768-65535"
        failures = {"count": 0}
        lock = threading.Lock()

        def ranged_open(request, timeout):
            path = urlparse(request.full_url).path
            if path != "/download/installer":
                return _response_for(request.full_url, "9.9.9", installer, digest)
            range_hdr = request.headers.get("Range") or ""
            if range_hdr == flaky_range:
                with lock:
                    failures["count"] += 1
                    if failures["count"] <= 5:
                        raise TimeoutError("transient connection reset")
            match = re.match(r"^bytes=(\d+)-(\d+)$", range_hdr)
            self.assertIsNotNone(match)
            start = int(match.group(1))
            end = min(len(installer) - 1, int(match.group(2)))
            slice_bytes = installer[start : end + 1]
            return _Body(
                slice_bytes,
                request.full_url,
                status=206,
                headers={"Content-Range": f"bytes {start}-{end}/{len(installer)}"},
            )

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update, "_DOWNLOAD_CHUNK_BYTES", 32_768),
            patch.object(app_update, "_READ_BLOCK_BYTES", 8_192),
            patch.object(app_update, "_CHUNK_RETRY_BASE_SECONDS", 0),
            patch.object(app_update.urllib.request, "urlopen", side_effect=ranged_open),
            patch.object(app_update.subprocess, "Popen") as launched,
            patch.object(app_update.os, "name", "nt"),
        ):
            start_resp = self.client.post("/api/update/download/start", HTTP_X_QB_REQUEST="1")
            self.assertEqual(start_resp.status_code, 200)
            progress = self.wait_for_update()

        self.assertGreaterEqual(failures["count"], 6)
        self.assertEqual(progress["status"], "ready", progress)
        self.assertEqual(progress["bytes_downloaded"], len(installer))
        self.assertEqual((self.root / "TiYouJu-Setup-9.9.9.exe").read_bytes(), installer)
        launched.assert_not_called()

    def test_cached_verified_installer_skips_redownload_and_launches_visible_autostart(self):
        installer = b"cached-official-installer-9.9.9"
        digest = hashlib.sha256(installer).hexdigest()
        cached_file = self.root / "TiYouJu-Setup-9.9.9.exe"
        cached_file.write_bytes(installer)
        fetched_urls: list[str] = []

        def fake_open(request, timeout):
            fetched_urls.append(request.full_url)
            if urlparse(request.full_url).path == "/download/installer":
                raise AssertionError("Should not re-download installer when cached SHA-256 matches")
            return _response_for(request.full_url, "9.9.9", installer, digest)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=fake_open),
            patch.object(app_update.subprocess, "Popen") as launched,
            patch.object(app_update.os, "name", "nt"),
        ):
            result = app_update.install_latest()

        self.assertEqual(result["version"], "9.9.9")
        self.assertNotIn(app_update.INSTALLER_URL, fetched_urls)
        launched.assert_not_called()
        self.assertEqual(app_update.get_install_progress()["status"], "ready")
        with (
            patch.object(app_update.subprocess, "Popen") as launched,
            patch.object(app_update.os, "name", "nt"),
            patch.object(app_update, "_backup_database"),
        ):
            app_update._install_ready()
        launched.assert_called_once()
        cmd = launched.call_args.args[0]
        self.assertIn("/SILENT", cmd)
        self.assertIn("/AUTOSTART=1", cmd)
        self.assertNotIn("/VERYSILENT", cmd)

    def test_breakaway_denied_keeps_app_open_and_reports_manual_installer(self):
        installer = b"cached-official-installer-9.9.9"
        digest = hashlib.sha256(installer).hexdigest()
        cached_file = self.root / "TiYouJu-Setup-9.9.9.exe"
        cached_file.write_bytes(installer)

        def fake_open(request, timeout):
            return _response_for(request.full_url, "9.9.9", installer, digest)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root), "TMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=fake_open),
            patch.object(app_update.subprocess, "Popen", side_effect=PermissionError("breakaway denied")) as launched,
            patch.object(app_update.os, "name", "nt"),
            patch.object(app_update, "_backup_database"),
        ):
            app_update.install_latest()
            self.assertEqual(app_update.get_install_progress()["status"], "ready")
            with self.assertRaisesMessage(app_update.UpdateError, str(cached_file)):
                app_update._install_ready()

        launched.assert_called_once()  # 不能回退到仍属于旧 Job 的进程。
        self.assertTrue(cached_file.is_file())
        progress = app_update.get_install_progress()
        self.assertEqual(progress["status"], "failed")
        self.assertIn("软件将保持打开", progress["error"])
        self.assertIn("手动运行", progress["error"])

    def test_update_backup_shares_limit_with_migration_backups(self):
        folder = self.root / "backups"
        folder.mkdir(parents=True, exist_ok=True)
        now = time.time()
        for offset, name in [
            (300, "before-update-20261220-080000.sqlite3"),
            (200, "before-update-20261222-080000.sqlite3"),
            (100, "pre-migrate-20261221-080000-11111111.sqlite3"),
        ]:
            target = folder / name
            target.write_bytes(b"x" * 1024)
            os.utime(target, (now - offset, now - offset))
        manual = folder / "before-1.27.0-20261025-023315.sqlite3"
        manual.write_bytes(b"manual")

        app_update._backup_database()

        names = sorted(path.name for path in folder.iterdir())
        self.assertEqual(len([name for name in names if auto_backups.is_auto_backup_name(name)]), 2)
        self.assertTrue(manual.is_file())
        self.assertTrue(
            any(name.startswith("before-update-") and name != "before-update-20261220-080000.sqlite3" for name in names)
        )
        self.assertIn("pre-migrate-20261221-080000-11111111.sqlite3", names)

    def test_update_backup_refuses_when_disk_space_is_low(self):
        with patch.object(
            auto_backups.shutil, "disk_usage", return_value=SimpleNamespace(total=100, used=99, free=1024 * 1024)
        ):
            with self.assertRaises(app_update.UpdateError) as caught:
                app_update._backup_database()
        message = str(caught.exception)
        self.assertIn("磁盘剩余空间不足", message)
        self.assertIn("更新前备份题库", message)
        folder = self.root / "backups"
        self.assertEqual(list(folder.glob("before-update-*.sqlite3")) if folder.exists() else [], [])

    def test_install_ready_reports_backup_size_and_cancels_when_backup_fails(self):
        exe = self.root / "ready.exe"
        exe.write_bytes(b"installer")
        app_update._READY_INSTALLER = (exe, hashlib.sha256(b"installer").hexdigest(), "9.9.9")
        seen = {}

        def fake_backup():
            seen.update(app_update.get_install_progress())

        with (
            patch.object(app_update.os, "name", "nt"),
            patch.object(app_update, "_backup_database", side_effect=fake_backup),
            patch.object(app_update, "_launch_detached_installer") as launch,
        ):
            app_update._install_ready()
        launch.assert_called_once()
        label = seen.get("stage_label", "")
        self.assertIn("正在备份本地题库（约", label)
        self.assertIn("请稍候", label)

        app_update._READY_INSTALLER = (exe, hashlib.sha256(b"installer").hexdigest(), "9.9.9")
        with (
            patch.object(app_update.os, "name", "nt"),
            patch.object(
                app_update,
                "_backup_database",
                side_effect=app_update.UpdateError("磁盘剩余空间不足：更新前备份题库至少需要 2.00 GB"),
            ),
            patch.object(app_update, "_launch_detached_installer") as launch,
        ):
            with self.assertRaises(app_update.UpdateError):
                app_update._install_ready()
        launch.assert_not_called()

    def wait_for_update(self):
        for _ in range(250):
            if not app_update._INSTALL_LOCK.locked():
                return app_update.get_install_progress()
            time.sleep(0.01)
        self.fail("更新任务未结束")

    def test_download_waits_for_explicit_confirmation_and_rechecks_file(self):
        installer = b"download-without-install"
        digest = hashlib.sha256(installer).hexdigest()
        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root)}),
            patch.object(
                app_update.urllib.request,
                "urlopen",
                side_effect=lambda request, timeout: _response_for(request.full_url, "9.9.9", installer, digest),
            ),
            patch.object(app_update, "_launch_detached_installer") as launch,
            patch.object(app_update, "_backup_database") as backup,
        ):
            started = self.client.post("/api/update/download/start", HTTP_X_QB_REQUEST="1").json()
            progress = self.wait_for_update()
            self.assertTrue(started["download_id"])
            self.assertEqual(progress["download_id"], started["download_id"])
            self.assertEqual(progress["status"], "ready")
            self.assertEqual(progress["percent"], 100)
            self.assertTrue(progress["can_install"])
            launch.assert_not_called()
            backup.assert_not_called()
            self.assertEqual(self.client.post("/api/update/install/confirm", HTTP_X_QB_REQUEST="1").status_code, 400)
            stale = self.client.post(
                "/api/update/install/confirm",
                data={"confirmed": True, "download_id": "older-download"},
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
            self.assertEqual(stale.status_code, 400)
            self.assertEqual(app_update.get_install_progress()["status"], "ready")
            # 下载后被改写的文件不可安装，即使原来的校验通过了。
            (self.root / "TiYouJu-Setup-9.9.9.exe").write_bytes(b"tampered")
            result = self.client.post(
                "/api/update/install/confirm",
                data={"confirmed": True, "download_id": started["download_id"]},
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
            self.assertEqual(result.status_code, 200)
            progress = self.wait_for_update()
            self.assertEqual(progress["status"], "failed")
            self.assertFalse(progress["can_install"])
            launch.assert_not_called()
            backup.assert_not_called()

    def test_confirmed_install_uses_verified_download_without_network(self):
        installer = b"ready-for-confirmation"
        digest = hashlib.sha256(installer).hexdigest()
        destination = self.root / "ready.exe"
        destination.write_bytes(installer)
        app_update._READY_INSTALLER = (destination, digest, "9.9.9")
        with (
            patch.object(app_update, "_launch_detached_installer") as launch,
            patch.object(app_update, "_backup_database") as backup,
            patch.object(app_update.urllib.request, "urlopen") as network,
            patch.object(app_update.os, "name", "nt"),
        ):
            result = self.client.post(
                "/api/update/install/confirm",
                data=json.dumps({"confirmed": True}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
            self.assertEqual(result.status_code, 200)
            progress = self.wait_for_update()
        self.assertEqual(progress["status"], "succeeded")
        backup.assert_called_once()
        launch.assert_called_once()
        self.assertEqual(launch.call_args.args[0][0], str(destination))
        network.assert_not_called()

    def test_cancel_download_cleans_partial_file_and_prevents_duplicate_worker(self):
        self.cancel_download_case(ranged=False)

    def test_cancel_parallel_ranges_stops_all_workers(self):
        self.cancel_download_case(ranged=True)

    def cancel_download_case(self, *, ranged):
        entered = threading.Event()
        release = threading.Event()
        installer = b"cancel-this-download" * 10_000
        digest = hashlib.sha256(installer).hexdigest()
        reads = []

        class BlockingBody(_Body):
            def read(body_self, size=-1):
                entered.set()
                if not release.wait(3):
                    raise TimeoutError("test response was not released")
                reads.append(True)
                return super().read(size)

        def fake_open(request, timeout):
            if urlparse(request.full_url).path != "/download/installer":
                return _response_for(request.full_url, "9.9.9", installer, digest)
            if ranged:
                match = re.match(r"bytes=(\d+)-(\d+)", request.headers["Range"])
                start, end = int(match[1]), min(int(match[2]), len(installer) - 1)
                return BlockingBody(
                    installer[start : end + 1],
                    request.full_url,
                    status=206,
                    headers={"Content-Range": f"bytes {start}-{end}/{len(installer)}"},
                )
            return BlockingBody(installer, request.full_url)

        with (
            patch.dict(app_update.os.environ, {"TEMP": str(self.root)}),
            patch.object(app_update.urllib.request, "urlopen", side_effect=fake_open),
            patch.object(app_update, "_DOWNLOAD_CHUNK_BYTES", 32_768),
            patch.object(app_update, "_launch_detached_installer") as launch,
            patch.object(app_update, "_backup_database") as backup,
        ):
            try:
                self.client.post("/api/update/download/start", HTTP_X_QB_REQUEST="1")
                self.assertTrue(entered.wait(2))
                again = self.client.post("/api/update/download/start", HTTP_X_QB_REQUEST="1").json()
                self.assertTrue(again["already_running"])
                cancelled = self.client.post("/api/update/download/cancel", HTTP_X_QB_REQUEST="1").json()
                self.assertEqual(cancelled["status"], "cancelling")
                self.assertTrue(cancelled["active"])
            finally:
                release.set()
                progress = self.wait_for_update()
            self.assertEqual(progress["status"], "cancelled")
            self.assertFalse(progress["can_install"])
            self.assertEqual(list(self.root.glob("*.part")), [])
            self.assertFalse((self.root / "TiYouJu-Setup-9.9.9.exe").exists())
            launch.assert_not_called()
            backup.assert_not_called()

    def test_new_update_routes_require_local_page_and_confirmation(self):
        for route in ("download/start", "download/cancel", "install/confirm"):
            self.assertEqual(self.client.get("/api/update/" + route).status_code, 405)
            self.assertEqual(self.client.post("/api/update/" + route).status_code, 403)
            self.assertEqual(
                self.client.post("/api/update/" + route, HTTP_X_QB_REQUEST="1", REMOTE_ADDR="192.0.2.1").status_code,
                403,
            )
        self.assertEqual(
            self.client.post(
                "/api/update/install/confirm",
                data='{"confirmed":true}',
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            ).status_code,
            400,
        )
        self.assertEqual(self.client.get("/qb-update.js").status_code, 200)
        self.assertEqual(self.client.get("/api/update/assistant-clients").status_code, 403)
        clients = self.client.get("/api/update/assistant-clients", HTTP_X_QB_REQUEST="1")
        self.assertEqual(clients.status_code, 200)
        self.assertTrue(clients.json()["ok"])
        self.assertIsInstance(clients.json()["count"], int)
        self.assertIsInstance(clients.json()["names"], list)
        with patch.object(
            app_update,
            "active_assistant_clients",
            return_value={"ok": True, "count": 2, "names": ["tiyouju.exe", "tiyouju.exe"]},
        ):
            self.assertEqual(self.client.get("/api/update/assistant-clients", HTTP_X_QB_REQUEST="1").json()["count"], 2)


if __name__ == "__main__":
    unittest.main()
