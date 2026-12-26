"""Tests for the TiYouJu (TUG) Plugin Manager, archive install, override key, and backup boundaries."""

from __future__ import annotations

import hashlib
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
                self.assertFalse(by_id[plugins.PLUGIN_KNOWLEDGE_GRAPH]["enabled"])
                self.assertTrue(by_id[plugins.PLUGIN_KNOWLEDGE_GRAPH]["open_source"])
                self.assertFalse(by_id[plugins.PLUGIN_READER]["enabled"])
                self.assertTrue(by_id[plugins.PLUGIN_READER]["open_source"])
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

    def test_online_check_update_and_in_place_upgrade_preserves_user_data(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            # 1) Install v3.5.0 via archive first
            old_zip = _make_zip_bytes(
                {
                    "tiyouju-companion/tiyouju-companion.exe": b"stub-v350",
                    "tiyouju-companion/manifest.json": json.dumps({"version": "3.5.0"}).encode("utf-8"),
                }
            )
            with mock.patch.object(plugins, "ensure_companion_running", return_value=True):
                resp_init = self.client.post(
                    f"/api/plugins/{plugins.PLUGIN_COMPANION}/install-archive",
                    data={"archive": SimpleUploadedFile("v350.tugplugin", old_zip, content_type="application/zip")},
                    **self._headers(),
                )
            self.assertEqual(resp_init.status_code, 200)
            self.assertEqual(resp_init.json()["plugin"]["version"], "3.5.0")

            # Seed user companion data that must survive online upgrade untouched
            mem_file = self.data_root / "plugins" / plugins.PLUGIN_COMPANION / "data" / "companion-memory.json"
            mem_file.parent.mkdir(parents=True, exist_ok=True)
            mem_file.write_text('{"items":["user-precious-memory"]}', encoding="utf-8")

            # 2) Build v3.5.1 archive & mock online catalog pointing to it
            new_zip = _make_zip_bytes(
                {
                    "tiyouju-companion/tiyouju-companion.exe": b"stub-v351-upgraded",
                    "tiyouju-companion/manifest.json": json.dumps({"version": "3.5.1"}).encode("utf-8"),
                }
            )
            new_sha = hashlib.sha256(new_zip).hexdigest()
            catalog_payload = {
                "plugins": [
                    {
                        "id": plugins.PLUGIN_COMPANION,
                        "version": "3.5.1",
                        "download_url": "https://downloads.tiyouju.com/plugins/tiyouju-companion-3.5.1.tugplugin",
                        "sha256": new_sha,
                    }
                ]
            }

            with mock.patch.object(plugins, "_fetch_online_plugin_catalog", return_value=catalog_payload):
                chk_resp = self.client.get(f"/api/plugins/{plugins.PLUGIN_COMPANION}/check-update")
            self.assertEqual(chk_resp.status_code, 200)
            chk_body = chk_resp.json()
            self.assertTrue(chk_body["ok"])
            self.assertTrue(chk_body["has_update"])
            self.assertEqual(chk_body["current_version"], "3.5.0")
            self.assertEqual(chk_body["latest_version"], "3.5.1")

            # Builtin plugin check-update returns has_update=False cleanly
            builtin_chk = self.client.get(f"/api/plugins/{plugins.PLUGIN_WHITEBOARD}/check-update")
            self.assertEqual(builtin_chk.status_code, 200)
            self.assertFalse(builtin_chk.json()["has_update"])

            # 3) Tampered SHA-256 download must be rejected without clobbering existing v3.5.0 runtime
            tampered_catalog = {
                "plugins": [
                    {
                        "id": plugins.PLUGIN_COMPANION,
                        "version": "3.5.1",
                        "download_url": "https://downloads.tiyouju.com/plugins/tiyouju-companion-3.5.1.tugplugin",
                        "sha256": "0" * 64,
                    }
                ]
            }
            fake_resp = mock.MagicMock()
            fake_resp.__enter__.return_value = fake_resp
            fake_resp.read.return_value = new_zip
            with (
                mock.patch.object(plugins, "_fetch_online_plugin_catalog", return_value=tampered_catalog),
                mock.patch.object(plugins.urllib.request, "urlopen", return_value=fake_resp),
            ):
                bad_upd = self.client.post(f"/api/plugins/{plugins.PLUGIN_COMPANION}/update", **self._headers())
            self.assertEqual(bad_upd.status_code, 502)
            self.assertEqual(
                (self.plugins_root / plugins.PLUGIN_COMPANION / "runtime" / "tiyouju-companion.exe").read_bytes(),
                b"stub-v350",
            )

            # 4) Valid online upgrade swaps runtime atomically, bumps version to 3.5.1, preserves user data
            with (
                mock.patch.object(plugins, "_fetch_online_plugin_catalog", return_value=catalog_payload),
                mock.patch.object(plugins.urllib.request, "urlopen", return_value=fake_resp),
                mock.patch.object(plugins, "ensure_companion_running", return_value=True),
            ):
                ok_upd = self.client.post(f"/api/plugins/{plugins.PLUGIN_COMPANION}/update", **self._headers())
            self.assertEqual(ok_upd.status_code, 200)
            upd_body = ok_upd.json()
            self.assertTrue(upd_body["ok"])
            self.assertTrue(upd_body["updated"])
            self.assertEqual(upd_body["previous_version"], "3.5.0")
            self.assertEqual(upd_body["version"], "3.5.1")
            self.assertEqual(upd_body["plugin"]["version"], "3.5.1")
            self.assertTrue(upd_body["data_preserved"])
            self.assertEqual(
                (self.plugins_root / plugins.PLUGIN_COMPANION / "runtime" / "tiyouju-companion.exe").read_bytes(),
                b"stub-v351-upgraded",
            )
            self.assertEqual(mem_file.read_text(encoding="utf-8"), '{"items":["user-precious-memory"]}')

            # 5) Re-checking update after upgrade reports up to date
            with mock.patch.object(plugins, "_fetch_online_plugin_catalog", return_value=catalog_payload):
                after_chk = self.client.get(f"/api/plugins/{plugins.PLUGIN_COMPANION}/check-update")
            self.assertEqual(after_chk.status_code, 200)
            self.assertFalse(after_chk.json()["has_update"])
            self.assertFalse(after_chk.json()["local_newer"])
            catalog_payload["plugins"][0]["version"] = "3.5.0"
            with mock.patch.object(plugins, "_fetch_online_plugin_catalog", return_value=catalog_payload):
                ahead = self.client.get(f"/api/plugins/{plugins.PLUGIN_COMPANION}/check-update").json()
            self.assertTrue(ahead["local_newer"])
            self.assertFalse(ahead["has_update"])

    def test_plugin_versions_whiteboard_settings_and_external_sidecar_stop_for_upgrade(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            with mock.patch.object(plugins, "_sibling_companion_repo", return_value=None):
                resp = self.client.get("/api/plugins")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body.get("app_version"))
            by_id = {item["id"]: item for item in body["plugins"]}
            self.assertEqual(by_id[plugins.PLUGIN_WHITEBOARD]["version"], plugins.APP_VERSION)
            self.assertTrue(by_id[plugins.PLUGIN_WHITEBOARD]["has_settings"])
            self.assertEqual(by_id[plugins.PLUGIN_ONENOTE]["version"], plugins.APP_VERSION)

            # Stopping external launcher-owned sidecar clears loopback env vars so upgrade can replace runtime
            with (
                mock.patch.dict(
                    plugins.os.environ,
                    {
                        "QB_COMPANION_URL": "http://127.0.0.1:41999",
                        "QB_COMPANION_TOKEN": "tok-launcher",
                        "QB_COMPANION_PID": "999999",
                    },
                    clear=False,
                ),
                mock.patch.object(plugins, "_request_http_shutdown") as m_shut,
                mock.patch.object(plugins, "_terminate_pid") as m_pid,
                mock.patch.object(plugins, "_terminate_runtime_sidecar_processes", return_value=1) as m_rt,
            ):
                plugins.stop_companion_sidecar(stop_external=True)
                m_shut.assert_called_once_with("http://127.0.0.1:41999", "tok-launcher")
                m_pid.assert_called_once_with(999999)
                m_rt.assert_called_once()
                self.assertNotIn("QB_COMPANION_URL", plugins.os.environ)
                self.assertNotIn("QB_COMPANION_TOKEN", plugins.os.environ)
                self.assertNotIn("QB_COMPANION_PID", plugins.os.environ)

            # _replace_dir_with_retry survives transient Windows PermissionError on directory swap
            src = self.tmp_root / "stage_dir"
            dst = self.tmp_root / "final_dir"
            src.mkdir()
            (src / "ok.txt").write_text("hi", encoding="utf-8")
            real_replace = plugins.os.replace
            attempts = {"n": 0}

            def flaky_replace(a, b):
                attempts["n"] += 1
                if attempts["n"] < 3:
                    raise PermissionError("locked by antivirus")
                return real_replace(a, b)

            with (
                mock.patch.object(plugins.os, "replace", side_effect=flaky_replace),
                mock.patch.object(plugins.time, "sleep"),
                mock.patch.object(plugins, "_terminate_runtime_sidecar_processes", return_value=0),
            ):
                plugins._replace_dir_with_retry(src, dst, runtime_root=dst, retries=5, delay=0.01)
            self.assertEqual(attempts["n"], 3)
            self.assertTrue((dst / "ok.txt").is_file())

    def test_companion_settings_assets_proxy_and_graceful_fallback(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            with mock.patch.object(plugins, "_sibling_companion_repo", return_value=None):
                # 1) 未安装/未启动 Sidecar 时返回开源优雅降级桩（带 __stub 标记）
                js_resp = self.client.get("/static/companion-plugin-settings.js")
                self.assertEqual(js_resp.status_code, 200)
                self.assertIn("javascript", js_resp["Content-Type"])
                self.assertIn(b"__stub: true", js_resp.content)
                css_resp = self.client.get("/static/companion-plugin-settings.css")
                self.assertEqual(css_resp.status_code, 200)
                self.assertIn("text/css", css_resp["Content-Type"])

                # 2) 旧版 Sidecar 返回 404 时同样回退为优雅降级桩，不报错
                companion_client.set_override_endpoint("http://127.0.0.1:49999", "tok")
                with mock.patch.object(
                    companion_client,
                    "request_bytes",
                    return_value=(404, b'{"ok":false}', "application/json", "no-store"),
                ):
                    legacy_js = self.client.get("/static/companion-plugin-settings.js")
                    self.assertEqual(legacy_js.status_code, 200)
                    self.assertIn(b"__stub: true", legacy_js.content)

                # 3) 新版 Sidecar 返回 200 时原样透传闭源插件提供的设置脚本与样式
                with mock.patch.object(
                    companion_client,
                    "request_bytes",
                    return_value=(
                        200,
                        b"/* proprietary-settings-js */",
                        "application/javascript; charset=utf-8",
                        "no-cache",
                    ),
                ):
                    live_js = self.client.get("/static/companion-plugin-settings.js")
                    self.assertEqual(live_js.status_code, 200)
                    self.assertEqual(live_js.content, b"/* proprietary-settings-js */")
                with mock.patch.object(
                    companion_client,
                    "request_bytes",
                    return_value=(200, b".tug-companion-settings-root{}", "text/css; charset=utf-8", "no-cache"),
                ):
                    live_css = self.client.get("/static/companion-plugin-settings.css")
                    self.assertEqual(live_css.status_code, 200)
                    self.assertEqual(live_css.content, b".tug-companion-settings-root{}")

    def test_entitlement_enforcement_and_min_host_version_guard(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            with mock.patch.object(plugins, "_sibling_companion_repo", return_value=None):
                # 1) 未授权时，离线包安装、开关启用与启动 Sidecar 均被 403 拦截
                denied = {"mode": "paid", "granted": False, "requires_code": True, "label": "需激活"}
                archive_ok = _make_zip_bytes(
                    {
                        "tiyouju-companion/tiyouju-companion.exe": b"stub-ok",
                        "tiyouju-companion/manifest.json": json.dumps({"version": "3.10.0"}).encode("utf-8"),
                    }
                )
                with mock.patch.object(plugins, "check_entitlement", return_value=denied):
                    with self.assertRaises(plugins.PluginError) as ctx_arch:
                        plugins.install_plugin_archive(plugins.PLUGIN_COMPANION, archive_ok)
                    self.assertEqual(ctx_arch.exception.status, 403)
                    with self.assertRaises(plugins.PluginError) as ctx_en:
                        plugins.set_plugin_enabled(plugins.PLUGIN_COMPANION, True)
                    self.assertEqual(ctx_en.exception.status, 403)

                # 2) 离线插件包声明的 min_host_version 高于主程序版本时拒绝安装
                archive_future = _make_zip_bytes(
                    {
                        "tiyouju-companion/tiyouju-companion.exe": b"stub-future",
                        "tiyouju-companion/manifest.json": json.dumps(
                            {"version": "9.0.0", "min_host_version": "99.0.0"}
                        ).encode("utf-8"),
                    }
                )
                with self.assertRaises(plugins.PluginError) as ctx_min:
                    plugins.install_plugin_archive(plugins.PLUGIN_COMPANION, archive_future)
                self.assertIn("99.0.0", str(ctx_min.exception))

                # 3) 云端目录新版要求更高主程序版本时，check_plugin_update 标记 requires_host_upgrade 且不开放升级
                plugins.install_plugin_archive(plugins.PLUGIN_COMPANION, archive_ok)
                future_catalog = {
                    "plugins": [
                        {
                            "id": plugins.PLUGIN_COMPANION,
                            "version": "9.0.0",
                            "min_host_version": "99.0.0",
                            "download_url": "https://example.invalid/future.zip",
                        }
                    ]
                }
                with mock.patch.object(plugins, "_fetch_online_plugin_catalog", return_value=future_catalog):
                    chk = plugins.check_plugin_update(plugins.PLUGIN_COMPANION)
                    self.assertFalse(chk["compatible"])
                    self.assertTrue(chk["requires_host_upgrade"])
                    self.assertFalse(chk["has_update"])
                    with self.assertRaises(plugins.PluginError):
                        plugins.update_plugin(plugins.PLUGIN_COMPANION)

                # 4) Sidecar 偶发断连（ConnectionError）时自动重拉一次并成功恢复请求
                companion_client.set_managed_endpoint("http://127.0.0.1:41234", "tok-a")
                resp_ok = mock.Mock(status_code=200)
                resp_ok.json.return_value = {"ok": True, "recovered": True}
                with (
                    mock.patch.object(
                        companion_client.requests,
                        "request",
                        side_effect=[companion_client.requests.ConnectionError("refused"), resp_ok],
                    ) as m_req,
                    mock.patch.object(plugins, "ensure_companion_running", return_value=True) as m_ensure,
                ):
                    code, payload = companion_client.request_json("GET", "/v1/status")
                self.assertEqual(code, 200)
                self.assertTrue(payload.get("recovered"))
                m_ensure.assert_called_once()
                self.assertEqual(m_req.call_count, 2)
