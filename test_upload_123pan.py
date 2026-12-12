"""Unit tests for packaging/upload-123pan.py (offline, mocked HTTP opener)."""

from __future__ import annotations

import importlib.util
import io
import os
import tempfile
import unittest
import urllib.error
from email.message import Message
from pathlib import Path
from unittest import mock

SCRIPT_PATH = Path(__file__).resolve().parent / "packaging" / "upload-123pan.py"
_SPEC = importlib.util.spec_from_file_location("upload_123pan", SCRIPT_PATH)
assert _SPEC and _SPEC.loader
mod = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(mod)


class _FakeResp:
    def __init__(self, status: int, body: bytes = b"", headers: dict[str, str] | None = None):
        self.status = status
        self._body = body
        msg = Message()
        for k, v in (headers or {}).items():
            msg[k] = v
        self.headers = msg

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def _http_err(url: str, code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError(url, code, f"HTTP {code}", Message(), io.BytesIO(b""))


class FakeWebDavOpener:
    def __init__(self, initial: dict[str, bytes] | None = None, fail_puts: dict[str, list[int]] | None = None):
        self.files: dict[str, bytes] = dict(initial or {})
        self.fail_puts: dict[str, list[int]] = {k: list(v) for k, v in (fail_puts or {}).items()}
        self.calls: list[tuple[str, str]] = []
        self.auth_fail = False

    def open(self, req, timeout=None):
        method = req.get_method().upper()
        url = req.full_url
        self.calls.append((method, url))
        if self.auth_fail:
            raise _http_err(url, 401)
        name = url.rstrip("/").rsplit("/", 1)[-1]

        if method == "MKCOL":
            return _FakeResp(201)
        if method == "HEAD":
            if name in self.files:
                return _FakeResp(200, headers={"Content-Length": str(len(self.files[name]))})
            raise _http_err(url, 404)
        if method == "PUT":
            queued = self.fail_puts.get(name)
            if queued:
                code = queued.pop(0)
                raise _http_err(url, code)
            data = req.data.read() if hasattr(req.data, "read") else bytes(req.data or b"")
            self.files[name] = data
            return _FakeResp(201)
        if method == "PROPFIND":
            items = [
                "<D:response><D:href>/webdav/tiyouju-releases/</D:href></D:response>",
                *[
                    f"<D:response><D:href>/webdav/tiyouju-releases/{fname}</D:href></D:response>"
                    for fname in sorted(self.files)
                ],
            ]
            xml = (
                '<?xml version="1.0" encoding="utf-8"?>'
                '<D:multistatus xmlns:D="DAV:">' + "".join(items) + "</D:multistatus>"
            ).encode()
            return _FakeResp(207, body=xml)
        if method == "DELETE":
            if name in self.files:
                del self.files[name]
                return _FakeResp(204)
            raise _http_err(url, 404)
        raise AssertionError(f"Unexpected method {method}")


class Upload123PanTests(unittest.TestCase):
    def test_select_release_assets_only_picks_binary_packages(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for name in [
                "TiYouJu-Setup-3.3.3.exe",
                "QuestionBankCard-3.3.3-portable.zip",
                "tiyouju-skill.zip",
                "question-bank-card-3.3.3-source.zip",
                "third-party-licenses-3.3.3.zip",
                "SHA256SUMS.txt",
                "manifest.json",
                "install.ps1",
                "release-notes-v3.3.3.md",
            ]:
                (root / name).write_bytes(b"demo")
            picked = [p.name for p in mod.select_release_assets(root)]
            self.assertEqual(
                picked, ["QuestionBankCard-3.3.3-portable.zip", "TiYouJu-Setup-3.3.3.exe", "tiyouju-skill.zip"]
            )

    def test_select_release_assets_installer_only_skips_portable(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for name in ["TiYouJu-Setup-3.3.3.exe", "QuestionBankCard-3.3.3-portable.zip", "tiyouju-skill.zip"]:
                (root / name).write_bytes(b"demo")
            picked = [p.name for p in mod.select_release_assets(root, installer_only=True)]
            self.assertEqual(picked, ["TiYouJu-Setup-3.3.3.exe", "tiyouju-skill.zip"])

    def test_plan_prune_targets_uses_natural_version_order_and_protects_active(self):
        remote = [
            "TiYouJu-Setup-3.2.9.exe",
            "TiYouJu-Setup-3.2.10.exe",
            "QuestionBankCard-3.2.10-portable.zip",
            "TiYouJu-Setup-3.3.1.exe",
            "TiYouJu-Setup-3.3.2.exe",
            "TiYouJu-Setup-3.10.0.exe",
            "tiyouju-skill.zip",
            "README.txt",
        ]
        stale = mod.plan_prune_targets(remote, keep_versions=3, protected_versions={"3.2.9"})
        # Top 3 are 3.10.0, 3.3.2, 3.3.1; 3.2.9 is protected -> only 3.2.10 assets pruned
        self.assertEqual(stale, ["QuestionBankCard-3.2.10-portable.zip", "TiYouJu-Setup-3.2.10.exe"])

    def test_parse_propfind_names_decodes_and_skips_dir(self):
        xml = (
            b'<?xml version="1.0"?>'
            b'<d:multistatus xmlns:d="DAV:">'
            b"<d:response><d:href>/webdav/tiyouju-releases/</d:href></d:response>"
            b"<d:response><d:href>/webdav/tiyouju-releases</d:href></d:response>"
            b"<d:response><d:href>/webdav/tiyouju-releases/TiYouJu-Setup-3.3.2.exe</d:href></d:response>"
            b"<d:response><d:href>/webdav/tiyouju-releases/tiyouju-skill.zip</d:href></d:response>"
            b"</d:multistatus>"
        )
        self.assertEqual(
            mod.parse_propfind_names(xml, "tiyouju-releases"), ["TiYouJu-Setup-3.3.2.exe", "tiyouju-skill.zip"]
        )

    def test_sync_files_skips_identical_versioned_retries_put_overwrites_skill_and_prunes(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            exe_existing = root / "TiYouJu-Setup-3.3.2.exe"
            exe_existing.write_bytes(b"already-there")
            portable_new = root / "QuestionBankCard-3.3.2-portable.zip"
            portable_new.write_bytes(b"portable-bytes-332")
            skill_zip = root / "tiyouju-skill.zip"
            skill_zip.write_bytes(b"NEW-SKILL")

            opener = FakeWebDavOpener(
                initial={
                    "TiYouJu-Setup-3.3.0.exe": b"old0",
                    "TiYouJu-Setup-3.3.1.exe": b"old1",
                    "TiYouJu-Setup-3.3.2.exe": b"already-there",
                    "tiyouju-skill.zip": b"OLD-SKILL",  # same length (9 bytes), MUST still overwrite!
                },
                fail_puts={"QuestionBankCard-3.3.2-portable.zip": [429, 502]},
            )
            summary = mod.sync_files(
                [exe_existing, portable_new, skill_zip],
                opener=opener,
                base_url="https://webdav.123pan.cn/webdav",
                rel_dir="tiyouju-releases",
                auth="Basic ZHVtbXk6ZHVtbXk=",
                retries=3,
                retry_delay=0.0,
                keep_versions=2,
            )
            self.assertEqual(summary["skipped"], ["TiYouJu-Setup-3.3.2.exe"])
            self.assertEqual(summary["uploaded"], ["QuestionBankCard-3.3.2-portable.zip", "tiyouju-skill.zip"])
            self.assertEqual(summary["pruned"], ["TiYouJu-Setup-3.3.0.exe"])
            self.assertEqual(opener.files["tiyouju-skill.zip"], b"NEW-SKILL")
            self.assertEqual(opener.files["QuestionBankCard-3.3.2-portable.zip"], b"portable-bytes-332")
            self.assertNotIn("TiYouJu-Setup-3.3.0.exe", opener.files)

    def test_auth_failure_does_not_retry(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "TiYouJu-Setup-3.3.3.exe"
            p.write_bytes(b"abc")
            opener = FakeWebDavOpener()
            opener.auth_fail = True
            with self.assertRaises(RuntimeError) as ctx:
                mod.sync_files(
                    [p],
                    opener=opener,
                    base_url="https://webdav.123pan.cn/webdav",
                    rel_dir="tiyouju-releases",
                    auth="Basic ZHVtbXk6ZHVtbXk=",
                    retries=3,
                    retry_delay=0.0,
                )
            self.assertIn("401", str(ctx.exception))
            self.assertEqual(len(opener.calls), 1)

    def test_skip_if_unconfigured_returns_zero(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "TiYouJu-Setup-3.3.3.exe"
            p.write_bytes(b"abc")
            clean_env = {k: v for k, v in os.environ.items() if k not in ("PAN123_WEBDAV_USER", "PAN123_WEBDAV_PASS")}
            with mock.patch.dict(os.environ, clean_env, clear=True):
                rc = mod.main([str(p), "--skip-if-unconfigured"])
            self.assertEqual(rc, 0)


if __name__ == "__main__":
    unittest.main()
