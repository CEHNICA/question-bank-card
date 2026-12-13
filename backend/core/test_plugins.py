"""Tests for the TiYouJu (TUG) Plugin Manager, archive install, override key, and backup boundaries."""

from __future__ import annotations

import io
import json
import tempfile
import zipfile
from pathlib import Path
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings

from . import companion_client, library_transfer, plugins
from .models import Paper, PublishedQuestion, Question


def _make_zip_bytes(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


class PluginSystemTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp_root = Path(self._tmp.name)
        self.data_root = self.tmp_root / "data"
        self.plugins_root = self.tmp_root / "plugins"
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.plugins_root.mkdir(parents=True, exist_ok=True)
        companion_client.set_override_endpoint(None, None)
        companion_client.set_managed_endpoint(None, None)
        self.addCleanup(companion_client.set_override_endpoint, None, None)
        self.addCleanup(companion_client.set_managed_endpoint, None, None)

    def _headers(self) -> dict[str, str]:
        return {"HTTP_X_QB_REQUEST": "1"}

    def test_default_plugin_states_and_free_entitlements(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            with mock.patch.object(plugins, "_sibling_companion_repo", return_value=None):
                resp = self.client.get("/api/plugins")
                self.assertEqual(resp.status_code, 200)
                body = resp.json()
                self.assertTrue(body["ok"])
                by_id = {item["id"]: item for item in body["plugins"]}
                self.assertTrue(by_id[plugins.PLUGIN_WHITEBOARD]["enabled"])
                self.assertTrue(by_id[plugins.PLUGIN_ASSISTANT]["enabled"])
                self.assertFalse(by_id[plugins.PLUGIN_ONENOTE]["enabled"])
                self.assertFalse(by_id[plugins.PLUGIN_COMPANION]["enabled"])
                self.assertFalse(by_id[plugins.PLUGIN_COMPANION]["installed"])
                self.assertTrue(by_id[plugins.PLUGIN_COMPANION]["entitlement"]["granted"])
                self.assertFalse(by_id[plugins.PLUGIN_COMPANION]["entitlement"]["requires_code"])

    def test_existing_onenote_usage_auto_enables_onenote_plugin(self) -> None:
        paper = Paper.objects.create(filename="OneNote-Old.pdf", status="done")
        card = Question.objects.create(paper=paper, number=1, stem="x+1=2", state="approved")
        PublishedQuestion.objects.create(
            paper=paper,
            question=card,
            source_filename=paper.filename,
            number=1,
            content={"stem": "x+1=2"},
            content_hash="b" * 64,
            version=1,
            extras={"onenote": {"page_id": "{page-123}", "url": "onenote:test"}},
        )
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            state = plugins.load_state()
            self.assertTrue(state["enabled"][plugins.PLUGIN_ONENOTE])

    def test_toggle_and_dependency_cascade_and_prompt_dismiss(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            # Dismiss OneNote prompt permanently
            d_resp = self.client.post(f"/api/plugins/{plugins.PLUGIN_ONENOTE}/dismiss-prompt", **self._headers())
            self.assertEqual(d_resp.status_code, 200)
            self.assertIn(plugins.PLUGIN_ONENOTE, d_resp.json()["dismissed_prompts"])

            # Enable OneNote
            on_resp = self.client.post(
                f"/api/plugins/{plugins.PLUGIN_ONENOTE}/toggle",
                data=json.dumps({"enabled": True}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(on_resp.status_code, 200)
            self.assertTrue(on_resp.json()["plugin"]["enabled"])

            # Simulate companion installed & enabled, then disable whiteboard -> cascades companion off
            fake_exe = self.plugins_root / plugins.PLUGIN_COMPANION / "runtime" / "tiyouju-companion.exe"
            fake_exe.parent.mkdir(parents=True, exist_ok=True)
            fake_exe.write_bytes(b"stub")
            with mock.patch.object(plugins, "ensure_companion_running", return_value=True):
                en_comp = self.client.post(
                    f"/api/plugins/{plugins.PLUGIN_COMPANION}/toggle",
                    data=json.dumps({"enabled": True}),
                    content_type="application/json",
                    **self._headers(),
                )
                self.assertEqual(en_comp.status_code, 200)
                self.assertTrue(en_comp.json()["plugin"]["enabled"])

            off_wb = self.client.post(
                f"/api/plugins/{plugins.PLUGIN_WHITEBOARD}/toggle",
                data=json.dumps({"enabled": False}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(off_wb.status_code, 200)
            self.assertIn(plugins.PLUGIN_COMPANION, off_wb.json()["cascade_disabled"])
            self.assertFalse(plugins.is_plugin_enabled(plugins.PLUGIN_COMPANION))

    def test_archive_install_security_and_uninstall_preserves_user_data(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            # 1) Zip-slip rejected
            bad_zip = _make_zip_bytes({"../evil.exe": b"boom"})
            resp_bad = self.client.post(
                f"/api/plugins/{plugins.PLUGIN_COMPANION}/install-archive",
                data={"archive": SimpleUploadedFile("bad.tugplugin", bad_zip, content_type="application/zip")},
                **self._headers(),
            )
            self.assertEqual(resp_bad.status_code, 400)

            # 2) Missing tiyouju-companion.exe rejected
            no_exe_zip = _make_zip_bytes({"README.txt": b"hello"})
            resp_missing = self.client.post(
                f"/api/plugins/{plugins.PLUGIN_COMPANION}/install-archive",
                data={"archive": SimpleUploadedFile("noexe.tugplugin", no_exe_zip, content_type="application/zip")},
                **self._headers(),
            )
            self.assertEqual(resp_missing.status_code, 400)

            # 3) Valid single-folder .tugplugin installs cleanly into runtime/
            good_zip = _make_zip_bytes(
                {
                    "tiyouju-companion/tiyouju-companion.exe": b"tiny-stub",
                    "tiyouju-companion/manifest.json": json.dumps({"version": "3.5.0"}).encode("utf-8"),
                }
            )
            with mock.patch.object(plugins, "ensure_companion_running", return_value=True):
                resp_ok = self.client.post(
                    f"/api/plugins/{plugins.PLUGIN_COMPANION}/install-archive",
                    data={
                        "archive": SimpleUploadedFile("companion.tugplugin", good_zip, content_type="application/zip")
                    },
                    **self._headers(),
                )
            self.assertEqual(resp_ok.status_code, 200)
            self.assertEqual(resp_ok.json()["plugin"]["version"], "3.5.0")
            self.assertTrue(
                (self.plugins_root / plugins.PLUGIN_COMPANION / "runtime" / "tiyouju-companion.exe").is_file()
            )

            # Create user companion data, then uninstall -> runtime deleted, user data preserved!
            mem_file = self.data_root / "plugins" / plugins.PLUGIN_COMPANION / "data" / "companion-memory.json"
            mem_file.parent.mkdir(parents=True, exist_ok=True)
            mem_file.write_text('{"items":["keep-me"]}', encoding="utf-8")

            un_resp = self.client.post(f"/api/plugins/{plugins.PLUGIN_COMPANION}/uninstall", **self._headers())
            self.assertEqual(un_resp.status_code, 200)
            self.assertTrue(un_resp.json()["data_preserved"])
            self.assertFalse((self.plugins_root / plugins.PLUGIN_COMPANION / "runtime").exists())
            self.assertTrue(mem_file.is_file())

    def test_companion_override_key_encrypted_and_backup_filters_plugin_runtime(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            save_resp = self.client.put(
                "/api/plugins/tiyouju-companion/override-key",
                data=json.dumps({"provider": "deepseek", "model": "deepseek-chat", "api_key": "sk-secret-test-9999"}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(save_resp.status_code, 200)
            ov = save_resp.json()["override_key"]
            self.assertTrue(ov["configured"])
            self.assertEqual(ov["provider"], "deepseek")
            self.assertNotIn("api_key", ov)
            self.assertNotIn("sk-secret-test-9999", json.dumps(ov))

            # Prepare plugin data, runtime, monitor, and state files under DATA_ROOT
            keep_mem = self.data_root / "plugins" / plugins.PLUGIN_COMPANION / "data" / "companion-memory.json"
            keep_mem.parent.mkdir(parents=True, exist_ok=True)
            keep_mem.write_text("{}", encoding="utf-8")
            skip_rt = self.data_root / "plugins" / plugins.PLUGIN_COMPANION / "runtime" / "tiyouju-companion.exe"
            skip_rt.parent.mkdir(parents=True, exist_ok=True)
            skip_rt.write_bytes(b"exe")
            skip_mon = self.data_root / "plugins" / plugins.PLUGIN_COMPANION / "monitor" / "sidecar.log"
            skip_mon.parent.mkdir(parents=True, exist_ok=True)
            skip_mon.write_text("log", encoding="utf-8")
            plugins.load_state(persist_if_missing=True)

            bundled = {p.relative_to(self.data_root).as_posix() for p in library_transfer._bundle_files(self.data_root)}
            self.assertIn("plugins/tiyouju-companion/data/companion-memory.json", bundled)
            self.assertNotIn("plugins/state.json", bundled)
            self.assertNotIn("plugins/tiyouju-companion/runtime/tiyouju-companion.exe", bundled)
            self.assertNotIn("plugins/tiyouju-companion/monitor/sidecar.log", bundled)
            self.assertNotIn("plugins/tiyouju-companion/data/companion-override-key.dat", bundled)

            del_resp = self.client.delete("/api/plugins/tiyouju-companion/override-key", **self._headers())
            self.assertEqual(del_resp.status_code, 200)
            self.assertFalse(del_resp.json()["override_key"]["configured"])

    def test_host_llm_models_catalog_exposes_no_secrets(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            resp = self.client.get("/api/plugins/host/models")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["ok"])
            self.assertIsInstance(body["engines"], list)
            for item in body["engines"]:
                self.assertNotIn("api_key", item)
                self.assertNotIn("api_keys", item)
