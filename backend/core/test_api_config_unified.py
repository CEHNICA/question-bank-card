"""统一 API 配置接口、凭据池迁移与安全契约的离线单元测试。"""

from __future__ import annotations

import base64
import json
import os
import tempfile
from pathlib import Path
from unittest import mock

from django.test import Client, TestCase, override_settings

from . import api_config, credential_settings, intake_agent_settings, library_ai_settings, provider_catalog, reader_test


def _fake_dpapi(data: bytes, *, protect: bool) -> bytes:
    """跨平台离线测试用的可逆伪 DPAPI 加密边界。"""

    return b"dpapi:" + base64.b64encode(data) if protect else base64.b64decode(data.removeprefix(b"dpapi:"))


class UnifiedApiConfigTests(TestCase):
    """覆盖 /api/settings/api-config 全流程及历史密钥无损迁移。"""

    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        env_patch = mock.patch.dict(
            os.environ,
            {
                "QB_CREDENTIAL_FILE": str(self.root / "credentials.dat"),
                "QB_MODEL_PREFERENCES_FILE": str(self.root / "model-preferences.json"),
                "QB_LIBRARY_AI_SETTINGS_FILE": str(self.root / "library-ai-settings.json"),
                "QB_FEATURES_FILE": str(self.root / "features.json"),
                # 统一模式下清除独立 legacy credential 覆盖，触发与 credentials.dat 的合一路径
                "QB_LIBRARY_AI_CREDENTIAL_FILE": "",
                **{
                    name: val
                    for service in provider_catalog.ALL_SERVICES
                    for name, val in (
                        (f"QB_{service.upper()}_CONFIGURED", "0"),
                        (f"QB_{service.upper()}_POOL_SIZE", "0"),
                    )
                },
            },
        )
        env_patch.start()
        self.addCleanup(env_patch.stop)
        transform_patch = mock.patch.object(credential_settings.store, "_transform", side_effect=_fake_dpapi)
        self.transform_mock = transform_patch.start()
        self.addCleanup(transform_patch.stop)
        self.client = Client()

    def _same_origin_headers(self) -> dict[str, str]:
        return {
            "HTTP_X_QB_REQUEST": "1",
            "HTTP_HOST": "127.0.0.1:8768",
            "HTTP_ORIGIN": "http://127.0.0.1:8768",
            "HTTP_SEC_FETCH_SITE": "same-origin",
        }

    def test_get_never_decrypts_credentials_and_exposes_all_seven_services(self) -> None:
        credential_settings.save_all_actions(
            {
                "mineru": {"action": "replace", "accounts": ["secret-mineru-token-abc"]},
                "deepseek": {"action": "replace", "accounts": ["sk-deepseek-secret-xyz"]},
            }
        )
        credential_settings.refresh_public_environment(include_all=True)

        with mock.patch.object(
            credential_settings.store, "load_credentials", side_effect=AssertionError("GET 不得解密凭据")
        ):
            response = self.client.get("/api/settings/api-config")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(set(body["credentials"]), set(provider_catalog.ALL_SERVICES))
        self.assertTrue(body["credentials"]["mineru"]["configured"])
        self.assertTrue(body["credentials"]["deepseek"]["configured"])
        self.assertFalse(body["credentials"]["minimax"]["configured"])
        raw_text = response.content.decode("utf-8")
        self.assertNotIn("secret-mineru", raw_text)
        self.assertNotIn("sk-deepseek", raw_text)

    def test_single_save_persists_credentials_reading_and_answering(self) -> None:
        response = self.client.post(
            "/api/settings/api-config",
            data=json.dumps(
                {
                    "credentials": {
                        "mineru": {"action": "replace", "accounts": ["mineru-tok-1"]},
                        "modelscope": {"action": "replace", "accounts": ["ms-key-1", "ms-key-2"]},
                        "deepseek": {"action": "replace", "accounts": ["ds-key-1"]},
                    },
                    "reading": {
                        "primary": "modelscope_qwen",
                        "models": {"modelscope": "Qwen/Qwen4-35B-A3B"},
                        "plans": {"minimax": "plus"},
                    },
                    "answering": {
                        "mode": "api",
                        "provider": "deepseek",
                        "model": "deepseek-v4-pro",
                        "base_url": "https://api.deepseek.com",
                        "supports_images": False,
                        "thinking": True,
                        "features": {"ai_answer": True},
                        "on_intake": {"answer": True},
                    },
                }
            ),
            content_type="application/json",
            **self._same_origin_headers(),
        )
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data["credentials"]["mineru"]["count"], 1)
        self.assertEqual(data["credentials"]["modelscope"]["count"], 2)
        self.assertEqual(data["credentials"]["deepseek"]["count"], 1)
        self.assertEqual(data["reading"]["primary"], "modelscope_qwen")
        self.assertEqual(data["answering"]["mode"], "api")
        self.assertEqual(data["answering"]["provider"], "deepseek")
        self.assertTrue(data["answering"]["key_configured"])
        self.assertTrue(data["answering"]["on_intake"]["answer"])
        self.assertTrue(data["answering"]["features"]["ai_answer"])

    def test_invalid_save_does_not_partially_mutate_credentials(self) -> None:
        response = self.client.post(
            "/api/settings/api-config",
            data=json.dumps(
                {
                    "credentials": {"mineru": {"action": "replace", "accounts": ["mineru-tok-ok"]}},
                    "reading": {"primary": "nonexistent_engine"},
                }
            ),
            content_type="application/json",
            **self._same_origin_headers(),
        )
        self.assertEqual(response.status_code, 400)
        self.assertFalse((self.root / "credentials.dat").exists())

    def test_inactive_key_edit_preserves_verified_while_active_key_change_invalidates(self) -> None:
        api_config.save_payload(
            {
                "credentials": {"deepseek": {"action": "replace", "accounts": ["sk-deepseek-v1"]}},
                "answering": {
                    "mode": "api",
                    "provider": "deepseek",
                    "model": "deepseek-v4-pro",
                    "base_url": "https://api.deepseek.com",
                    "supports_images": False,
                    "thinking": True,
                },
            }
        )
        probe_response = mock.Mock(status_code=200)
        probe_response.json.return_value = {
            "model": "deepseek-v4-pro",
            "choices": [{"finish_reason": "stop", "message": {"content": "【答案】2", "reasoning_content": "1+1=2"}}],
        }
        with mock.patch.object(library_ai_settings.requests, "post", return_value=probe_response):
            test_res = self.client.post(
                "/api/settings/api-config/test",
                data=json.dumps({"target": "answering", "confirm": True}),
                content_type="application/json",
                **self._same_origin_headers(),
            )
        self.assertEqual(test_res.status_code, 200)
        self.assertTrue(test_res.json()["ok"])

        # 修改未激活的服务（doubao / mineru），不应清掉当前 deepseek 的 verified 状态
        update_other = api_config.save_payload(
            {
                "credentials": {
                    "mineru": {"action": "replace", "accounts": ["mineru-new"]},
                    "doubao": {"action": "replace", "accounts": ["doubao-new"]},
                }
            }
        )
        self.assertTrue(update_other["answering"]["verified"])

        # 修改当前激活的服务（deepseek），必须重置 verified 为 False
        update_active = api_config.save_payload(
            {"credentials": {"deepseek": {"action": "replace", "accounts": ["sk-deepseek-v2"]}}}
        )
        self.assertFalse(update_active["answering"]["verified"])

    def test_unified_reveal_enforces_local_same_origin_and_returns_saved_key(self) -> None:
        api_config.save_payload(
            {
                "credentials": {
                    "deepseek": {"action": "replace", "accounts": ["sk-reveal-deepseek-99"]},
                    "doubao": {"action": "replace", "accounts": ["sk-reveal-doubao-11"]},
                }
            }
        )
        # 跨站来源拒绝
        forbidden = self.client.post(
            "/api/settings/api-config/key/reveal",
            data=json.dumps({"service": "deepseek", "index": 0}),
            content_type="application/json",
            HTTP_HOST="127.0.0.1:8768",
            HTTP_ORIGIN="https://evil.example",
            HTTP_SEC_FETCH_SITE="cross-site",
        )
        self.assertEqual(forbidden.status_code, 403)

        ok = self.client.post(
            "/api/settings/api-config/key/reveal",
            data=json.dumps({"service": "deepseek", "index": 0}),
            content_type="application/json",
            **self._same_origin_headers(),
        )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()["key"], "sk-reveal-deepseek-99")

    def test_lossless_migration_from_legacy_library_ai_dat_files(self) -> None:
        # 模拟历史遗留的两份独立 DPAPI 密钥文件（doubao 放在 library-ai.dat，deepseek 放在 library-ai-deepseek.dat）
        doubao_dat = self.root / "library-ai.dat"
        deepseek_dat = self.root / "library-ai-deepseek.dat"
        doubao_dat.write_bytes(
            _fake_dpapi(json.dumps({"version": 1, "revision": "r1", "key": "legacy-doubao-k"}).encode(), protect=True)
        )
        deepseek_dat.write_bytes(
            _fake_dpapi(json.dumps({"version": 1, "revision": "r2", "key": "legacy-ds-k"}).encode(), protect=True)
        )

        # 统一池里已有另一把 minimax 密钥，迁移绝不能覆盖已有服务
        credential_settings.save_all_actions({"minimax": {"action": "replace", "accounts": ["existing-minimax"]}})

        first = self.client.get("/api/settings/api-config")
        self.assertEqual(first.status_code, 200)
        body = first.json()
        self.assertTrue(body["credentials"]["doubao"]["configured"])
        self.assertTrue(body["credentials"]["deepseek"]["configured"])
        self.assertTrue(body["credentials"]["minimax"]["configured"])
        self.assertEqual(credential_settings.reveal_saved_key("doubao", 0), "legacy-doubao-k")
        self.assertEqual(credential_settings.reveal_saved_key("deepseek", 0), "legacy-ds-k")
        # 原文件保留作为只读备份
        self.assertTrue(doubao_dat.exists())
        self.assertTrue(deepseek_dat.exists())

        # 用户后续从统一池清除了 deepseek 后，再次 GET 不得从旧备份复活
        api_config.save_payload({"credentials": {"deepseek": {"action": "clear"}}})
        second = self.client.get("/api/settings/api-config")
        self.assertFalse(second.json()["credentials"]["deepseek"]["configured"])

    def test_reading_connection_probe_requires_explicit_confirm(self) -> None:
        no_confirm = self.client.post(
            "/api/settings/api-config/test",
            data=json.dumps({"target": "reading", "service": "modelscope"}),
            content_type="application/json",
            **self._same_origin_headers(),
        )
        self.assertEqual(no_confirm.status_code, 400)

        with mock.patch.object(
            reader_test, "test_reading_connection", return_value={"ok": True, "service": "modelscope", "message": "ok"}
        ) as probe:
            ok = self.client.post(
                "/api/settings/api-config/test",
                data=json.dumps({"target": "reading", "service": "modelscope", "confirm": True}),
                content_type="application/json",
                **self._same_origin_headers(),
            )
        self.assertEqual(ok.status_code, 200)
        probe.assert_called_once_with("modelscope")

    def test_worker_sees_newly_saved_and_verified_unified_api_after_hot_reload(self) -> None:
        from .management.commands import run_worker

        api_config.save_payload(
            {
                "credentials": {"minimax": {"action": "replace", "accounts": ["sk-minimax-unified-1"]}},
                "answering": {
                    "mode": "api",
                    "provider": "minimax",
                    "model": "MiniMax-M3.1-Flash-Preview",
                    "base_url": provider_catalog.MINIMAX_API_BASE,
                    "supports_images": True,
                    "thinking": True,
                },
            }
        )
        probe_response = mock.Mock(status_code=200)
        probe_response.json.return_value = {
            "model": "MiniMax-M3.1-Flash",
            "choices": [
                {"finish_reason": "stop", "message": {"content": "【答案】2【图示】2", "reasoning_content": "ok"}}
            ],
        }
        with mock.patch("core.library_ai_settings.requests.post", return_value=probe_response):
            tested = library_ai_settings.test_connection({"confirm": True})
        self.assertTrue(tested["api_ready"])

        # 模拟 Worker 进程在用户配置密钥前启动，初始环境里只有 QB_MINIMAX_CONFIGURED=0。
        with mock.patch.dict(
            os.environ, {"QB_CREDENTIAL_HOT_RELOAD": "1", "QB_MINIMAX_CONFIGURED": "0", "QB_MINIMAX_POOL_SIZE": "0"}
        ):
            with self.assertRaises(library_ai_settings.ServiceError):
                library_ai_settings.ensure_api_ready()

            run_worker.SETTINGS_APPLIED["signature"] = None
            with mock.patch.object(run_worker, "apply_saved_model_preferences"):
                self.assertTrue(run_worker.apply_saved_settings())

            ready = library_ai_settings.ensure_api_ready()
            self.assertTrue(ready["api_ready"])
            self.assertEqual(ready["provider"], "minimax")
            self.assertEqual(os.environ.get("QB_MINIMAX_CONFIGURED"), "1")
            self.assertEqual(os.environ.get("QB_MINIMAX_POOL_SIZE"), "1")

    def test_unified_save_supports_nvidia_nim_with_multimodal_defaults(self) -> None:
        resp = self.client.post(
            "/api/settings/api-config",
            data=json.dumps(
                {
                    "credentials": {"nvidia": {"action": "replace", "accounts": ["nvapi-synthetic-unified-001"]}},
                    "answering": {
                        "mode": "api",
                        "provider": "nvidia",
                        "model": provider_catalog.NVIDIA_ANSWER_MODEL,
                        "base_url": provider_catalog.NVIDIA_BASE,
                        "supports_images": True,
                        "thinking": True,
                        "features": {"ai_answer": True, "knowledge_tags": True},
                    },
                }
            ),
            content_type="application/json",
            **self._same_origin_headers(),
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertTrue(body["credentials"]["nvidia"]["configured"])
        self.assertEqual(body["answering"]["provider"], "nvidia")
        self.assertEqual(body["answering"]["model"], "nvidia/nemotron-3.5-super-vl-120b-a12b")
        self.assertEqual(body["answering"]["base_url"], "https://integrate.api.nvidia.com/v1")
        self.assertTrue(body["answering"]["supports_images"])
        self.assertTrue(body["answering"]["thinking"])
        self.assertNotIn("nvapi-synthetic", resp.content.decode("utf-8"))

    def test_unified_save_supports_opencode_go_with_multimodal_defaults(self) -> None:
        resp = self.client.post(
            "/api/settings/api-config",
            data=json.dumps(
                {
                    "credentials": {"opencode_go": {"action": "replace", "accounts": ["ocgo-synthetic-unified-001"]}},
                    "answering": {
                        "mode": "api",
                        "provider": "opencode_go",
                        "model": provider_catalog.OPENCODE_GO_ANSWER_MODEL,
                        "base_url": provider_catalog.OPENCODE_GO_BASE,
                        "supports_images": True,
                        "thinking": True,
                        "features": {"ai_answer": True, "knowledge_tags": True},
                    },
                }
            ),
            content_type="application/json",
            **self._same_origin_headers(),
        )
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        self.assertTrue(body["credentials"]["opencode_go"]["configured"])
        self.assertEqual(body["answering"]["provider"], "opencode_go")
        self.assertEqual(body["answering"]["model"], "deepseek-v4.1-flash")
        self.assertEqual(body["answering"]["base_url"], "https://opencode.ai/inference/go/openai/v1")
        self.assertTrue(body["answering"]["supports_images"])
        self.assertTrue(body["answering"]["thinking"])
        self.assertNotIn("ocgo-synthetic", resp.content.decode("utf-8"))

    def test_unified_save_supports_companion_dual_brain_and_persona(self) -> None:
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        from . import companion_client

        # Without Sidecar configured, companion section degrades cleanly to None
        with override_settings(DATA_ROOT=self.root):
            companion_client.set_override_endpoint(None, None)
            self.assertIsNone(self.client.get("/api/settings/api-config").json()["companion"])

        stored = {
            "dual_mode": "dual",
            "fast_mode": "auto",
            "fast_provider": "",
            "fast_model": "",
            "persona": "lively",
            "custom_persona_name": "",
            "custom_persona_prompt": "",
        }
        labels = {"lively": "活泼同桌", "gentle": "温柔学姐", "mentor": "沉稳名师", "minimal": "极简安静"}

        def _validate(payload: dict, configured: dict) -> tuple[int, dict]:
            persona = str(payload.get("persona") or stored["persona"])
            if persona not in {*labels, "custom"}:
                return 400, {"ok": False, "error": "伴学性格选项不受支持"}
            next_cfg = {**stored, **payload, "persona": persona}
            if next_cfg.get("fast_mode") == "custom" and not configured.get(next_cfg.get("fast_provider")):
                return 400, {"ok": False, "error": "缺少快脑密钥"}
            return 200, {"ok": True, "normalized": next_cfg}

        def _status() -> dict:
            p = stored["persona"]
            label = stored["custom_persona_name"] if p == "custom" else labels.get(p, "活泼同桌")
            return {"ok": True, "engine_installed": True, "persona": p, "persona_label": label}

        class _SettingsSidecar(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args) -> None:  # noqa: A002
                pass

            def _send(self, code: int, obj: dict) -> None:
                raw = json.dumps(obj, ensure_ascii=False).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/v1/settings/raw":
                    self._send(200, {"ok": True, "settings": dict(stored)})
                    return
                self._send(404, {"ok": False})

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
                if self.path == "/v1/settings/payload":
                    self._send(
                        200,
                        {
                            "engine_installed": True,
                            "settings": dict(stored),
                            "status": _status(),
                            "engines": body.get("engines") or [],
                            "personas": [{"key": k, "label": v} for k, v in labels.items()],
                            "memory": {},
                            "stickers": {},
                        },
                    )
                elif self.path == "/v1/settings/validate":
                    code, res = _validate(body.get("payload") or {}, body.get("configured_providers") or {})
                    self._send(code, res)
                elif self.path == "/v1/settings/save":
                    code, res = _validate(body.get("payload") or {}, body.get("configured_providers") or {})
                    if code == 200:
                        stored.update(res["normalized"])
                        self._send(200, {"ok": True, "settings": dict(stored), "status": _status()})
                    else:
                        self._send(code, res)
                else:
                    self._send(404, {"ok": False})

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), _SettingsSidecar)
        httpd.daemon_threads = True
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        companion_client.set_override_endpoint(f"http://127.0.0.1:{httpd.server_address[1]}", "tok")
        self.addCleanup(companion_client.set_override_endpoint, None, None)

        with override_settings(DATA_ROOT=self.root):
            initial = self.client.get("/api/settings/api-config")
            self.assertEqual(initial.status_code, 200)
            init_body = initial.json()
            self.assertEqual(init_body["companion"]["settings"]["dual_mode"], "dual")
            self.assertEqual(init_body["companion"]["settings"]["persona"], "lively")
            self.assertEqual(len(init_body["companion"]["personas"]), 4)

            resp = self.client.post(
                "/api/settings/api-config",
                data=json.dumps(
                    {
                        "credentials": {"minimax": {"action": "replace", "accounts": ["sk-mm-fast-1"]}},
                        "companion": {
                            "dual_mode": "dual",
                            "fast_mode": "custom",
                            "fast_provider": "minimax",
                            "fast_model": "MiniMax-M3",
                            "persona": "gentle",
                        },
                    }
                ),
                content_type="application/json",
                **self._same_origin_headers(),
            )
            self.assertEqual(resp.status_code, 200, resp.content)
            saved = resp.json()["companion"]
            self.assertEqual(saved["settings"]["fast_mode"], "custom")
            self.assertEqual(saved["settings"]["fast_provider"], "minimax")
            self.assertEqual(saved["settings"]["fast_model"], "MiniMax-M3")
            self.assertEqual(saved["settings"]["persona"], "gentle")
            self.assertEqual(saved["status"]["persona_label"], "温柔学姐")

            # Custom persona persists name & prompt cleanly through unified API config
            custom_resp = self.client.post(
                "/api/settings/api-config",
                data=json.dumps(
                    {
                        "companion": {
                            "persona": "custom",
                            "custom_persona_name": "毒舌学长",
                            "custom_persona_prompt": "数学满分的傲娇学长，嘴硬心软爱吐槽",
                        }
                    }
                ),
                content_type="application/json",
                **self._same_origin_headers(),
            )
            self.assertEqual(custom_resp.status_code, 200, custom_resp.content)
            custom_saved = custom_resp.json()["companion"]
            self.assertEqual(custom_saved["settings"]["persona"], "custom")
            self.assertEqual(custom_saved["settings"]["custom_persona_name"], "毒舌学长")
            self.assertEqual(custom_saved["status"]["persona_label"], "毒舌学长")

            # Invalid companion payload rejects atomically before mutating credentials
            bad = self.client.post(
                "/api/settings/api-config",
                data=json.dumps(
                    {
                        "credentials": {"deepseek": {"action": "replace", "accounts": ["sk-should-not-write"]}},
                        "companion": {"persona": "robot_unknown"},
                    }
                ),
                content_type="application/json",
                **self._same_origin_headers(),
            )
            self.assertEqual(bad.status_code, 400)
            self.assertFalse(
                self.client.get("/api/settings/api-config").json()["credentials"]["deepseek"]["configured"]
            )

    def test_reading_probe_auto_syncs_intake_and_key_replace_invalidates(self) -> None:
        api_config.save_payload(
            {
                "credentials": {
                    "modelscope": {"action": "replace", "accounts": ["ms-sync-key-1"]},
                    "zhipu": {"action": "replace", "accounts": ["zp-sync-key-1"]},
                },
                "reading": {
                    "primary": "modelscope_qwen",
                    "models": {"modelscope": "Qwen/Qwen4-35B-A3B", "zhipu": "glm-4.6v-flash"},
                },
            }
        )
        with mock.patch.object(
            reader_test,
            "test_reading_connection",
            return_value={"ok": True, "model": "Qwen/Qwen4-35B-A3B", "message": "连接成功。"},
        ):
            res = self.client.post(
                "/api/settings/api-config/test",
                data=json.dumps({"target": "reading", "service": "modelscope", "confirm": True}),
                content_type="application/json",
                **self._same_origin_headers(),
            )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["intake_synced"])
        self.assertIn("已自动同步用于整页直出录题", body["message"])
        loaded = intake_agent_settings.load()
        self.assertTrue(loaded["ready"])
        self.assertEqual(loaded["provider"], "modelscope")
        self.assertEqual(loaded["model"], "Qwen/Qwen4-35B-A3B")
        self.assertTrue(loaded["supports_images"])
        self.assertEqual(loaded["synced_from"], "reading")
        self.assertEqual(body["intake"]["config"]["provider"], "modelscope")
        self.assertTrue(body["intake"]["config"]["ready"])

        # 切换到智谱视觉模型并测试：原为 reading 自动同步，应平滑跟随到智谱并保留看图能力
        with mock.patch.object(
            reader_test,
            "test_reading_connection",
            return_value={"ok": True, "model": "glm-4.6v-flash", "message": "连接成功。"},
        ):
            zhipu_res = self.client.post(
                "/api/settings/api-config/test",
                data=json.dumps({"target": "reading", "service": "zhipu", "confirm": True}),
                content_type="application/json",
                **self._same_origin_headers(),
            )
        self.assertEqual(zhipu_res.status_code, 200)
        self.assertTrue(zhipu_res.json()["intake_synced"])
        loaded_zhipu = intake_agent_settings.load()
        self.assertTrue(loaded_zhipu["ready"])
        self.assertEqual(loaded_zhipu["provider"], "zhipu")
        self.assertEqual(loaded_zhipu["model"], "glm-4.6v-flash")
        self.assertTrue(loaded_zhipu["supports_images"])

        # 替换当前录题服务（智谱）的密钥后，必须清除已测试状态并在响应里返回最新 intake 状态
        replaced = api_config.save_payload(
            {"credentials": {"zhipu": {"action": "replace", "accounts": ["zp-sync-key-2"]}}}
        )
        self.assertFalse(replaced["intake"]["config"]["verified"])
        self.assertFalse(replaced["intake"]["config"]["ready"])

    def test_reading_probe_preserves_verified_independent_intake_engine(self) -> None:
        api_config.save_payload(
            {
                "credentials": {
                    "minimax": {"action": "replace", "accounts": ["mm-indep-1"]},
                    "modelscope": {"action": "replace", "accounts": ["ms-read-1"]},
                },
                "reading": {"primary": "modelscope_qwen"},
            }
        )
        with (
            mock.patch.object(
                intake_agent_settings,
                "_probe",
                return_value=("【答案】2【图示】2", {"model": "MiniMax-M3", "thinking": True}, True),
            ),
            mock.patch.object(library_ai_settings, "_matches_probe_answer", return_value=True),
            mock.patch.object(library_ai_settings, "_needs_reasoning_evidence", return_value=False),
        ):
            independent = intake_agent_settings.test({"provider": "minimax", "model": "MiniMax-M3"})
        self.assertTrue(independent["ready"])
        self.assertEqual(independent["synced_from"], "")

        with mock.patch.object(
            reader_test,
            "test_reading_connection",
            return_value={"ok": True, "model": "Qwen/Qwen4-35B-A3B", "message": "连接成功。"},
        ):
            res = self.client.post(
                "/api/settings/api-config/test",
                data=json.dumps({"target": "reading", "service": "modelscope", "confirm": True}),
                content_type="application/json",
                **self._same_origin_headers(),
            )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertFalse(body["intake_synced"])
        current = intake_agent_settings.load()
        self.assertEqual(current["provider"], "minimax")
        self.assertEqual(current["model"], "MiniMax-M3")
        self.assertTrue(current["ready"])

    def test_reading_probe_skips_non_thinking_provider_without_writing_unready_intake(self) -> None:
        api_config.save_payload(
            {
                "credentials": {"siliconflow": {"action": "replace", "accounts": ["sf-key-1"]}},
                "reading": {"primary": "siliconflow_qwen3"},
            }
        )
        with mock.patch.object(
            reader_test,
            "test_reading_connection",
            return_value={"ok": True, "model": "Qwen/Qwen3-VL-32B-Instruct", "message": "连接成功。"},
        ):
            res = self.client.post(
                "/api/settings/api-config/test",
                data=json.dumps({"target": "reading", "service": "siliconflow", "confirm": True}),
                content_type="application/json",
                **self._same_origin_headers(),
            )
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.json()["intake_synced"])
        self.assertFalse(intake_agent_settings.path().exists())
