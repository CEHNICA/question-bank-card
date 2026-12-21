"""远端模型目录：校验、缓存兜底、自动迁移、自愈重试与刷新接口。"""

from __future__ import annotations

import json
import os
import tempfile
import time
import urllib.error
from pathlib import Path
from unittest import mock

from django.test import Client, SimpleTestCase, TestCase

from . import (
    account_pool,
    api_config,
    companion_client,
    credential_settings,
    intake_agent_settings,
    library_ai_settings,
    model_catalog,
    preferences,
    provider_catalog,
    readers,
)


def _sample_document() -> dict:
    return {
        "schema_version": 1,
        "updated_at": "2026-12-22T01:02:03Z",
        "providers": {
            "modelscope": {
                "reading_default_model": "Qwen/Qwen4-Plus",
                "reading_suggested_models": ["Qwen/Qwen4-Plus", "Qwen/Qwen3.8-Flash-Next"],
                "reading_free_models": ["Qwen/Qwen4-Plus", "Qwen/Qwen3.8-Flash-Next"],
                "answer_default_model": "Qwen/Qwen4-Plus",
                "answer_suggested_models": ["Qwen/Qwen4-Plus", "Qwen/Qwen3.8-27B"],
                "fast_models": ["Qwen/Qwen4-Plus", "Qwen/Qwen3.8-Flash-Next"],
                "retired_models": {"Qwen/Qwen4-35B-A3B": "Qwen/Qwen4-Plus"},
            },
            "minimax": {
                "answer_default_model": "MiniMax-M5",
                "answer_suggested_models": ["MiniMax-M5", "MiniMax-M3"],
                "fast_models": ["MiniMax-M5", "DeepSeek-Flash"],
                "retired_models": {"MiniMax-M4": "MiniMax-M5"},
            },
        },
    }


class _FakeHTTPResponse:
    def __init__(self, body: bytes, url: str, *, status: int = 200, headers: dict | None = None):
        self._body = body
        self._url = url
        self.status = status
        self.headers = headers or {"Content-Type": "application/json", "ETag": '"catalog-v1"'}

    def geturl(self) -> str:
        return self._url

    def read(self, amount: int = -1) -> bytes:
        return self._body if amount < 0 else self._body[:amount]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class _Response:
    def __init__(self, status: int, *, text: str = "【题干】有效结果"):
        self.status_code = status
        self.headers = {}
        self.content = b"{}"
        self._text = text

    def json(self):
        return {"choices": [{"message": {"content": self._text}, "finish_reason": "stop"}]}


def _reading_keys(**services):
    environment = {
        "QB_HEDGE_AFTER": "0",
        "QB_PRIMARY_ENGINE": "modelscope_qwen",
        "QB_CHECKER_ENGINE": "auto",
        "QB_ARBITER_ENGINE": "primary",
    }
    for service in provider_catalog.VISION:
        pool, single = provider_catalog.environment_names()[service]
        environment[pool] = json.dumps([f"{service}-key"]) if service in services else "[]"
        environment[single] = ""
        environment[f"QB_{service.upper()}_CONFIGURED"] = "1" if service in services else "0"
    return mock.patch.dict("os.environ", environment)


class ModelCatalogValidationTests(SimpleTestCase):
    def setUp(self):
        model_catalog.reset_for_tests()
        self.addCleanup(model_catalog.reset_for_tests)

    def test_static_website_catalog_is_valid_and_matches_bundled_baseline(self):
        path = Path(__file__).resolve().parents[2] / "website" / "public" / "model-catalog.json"
        parsed = json.loads(path.read_text(encoding="utf-8"))
        document = model_catalog.normalize_document(parsed)
        before = provider_catalog.catalog_fingerprint()
        self.assertFalse(provider_catalog.apply_catalog_overlay(document))
        self.assertEqual(provider_catalog.catalog_fingerprint(), before)
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-35B-A3B")

    def test_normalize_document_strips_to_whitelisted_fields(self):
        document = model_catalog.normalize_document(_sample_document())
        self.assertEqual(document["schema_version"], 1)
        self.assertEqual(document["updated_at"], "2026-12-22T01:02:03Z")
        self.assertEqual(document["providers"]["modelscope"]["reading_default_model"], "Qwen/Qwen4-Plus")
        self.assertEqual(document["providers"]["minimax"]["retired_models"], {"MiniMax-M4": "MiniMax-M5"})

    def test_rejects_unknown_fields_and_providers(self):
        cases = [
            {**_sample_document(), "schema_version": 2},
            {**_sample_document(), "unexpected": True},
            {"schema_version": 1, "providers": {"unknown_provider": {}}},
            {"schema_version": 1, "providers": {"modelscope": {"base_url": "https://evil.example/v1"}}},
            {"schema_version": 1, "providers": {"deepseek": {"reading_default_model": "deepseek-chat"}}},
            {"schema_version": 1, "providers": {"modelscope": {"reading_default_model": "Qwen/Invalid Model"}}},
            {"schema_version": 1, "providers": {"modelscope": {"reading_default_model": "https://evil.example/model"}}},
        ]
        for raw in cases:
            with self.subTest(raw=raw):
                with self.assertRaises(model_catalog.ModelCatalogValidationError):
                    model_catalog.normalize_document(raw)

    def test_rejects_a_default_that_is_retired(self):
        raw = {
            "schema_version": 1,
            "updated_at": "2026-12-22T00:00:00Z",
            "providers": {
                "modelscope": {
                    "reading_default_model": "Qwen/Qwen3.5-35B-A3B",
                    "retired_models": {"Qwen/Qwen3.5-35B-A3B": ""},
                }
            },
        }
        with self.assertRaises(model_catalog.ModelCatalogValidationError):
            model_catalog.normalize_document(raw)

    def test_overlay_updates_shared_aliases_and_reset_restores(self):
        baseline = {
            "modelscope": provider_catalog.VISION["modelscope"]["default_model"],
            "minimax_answer": provider_catalog.ANSWER_DEFAULTS["minimax"]["model"],
        }
        document = model_catalog.normalize_document(_sample_document())
        self.assertTrue(provider_catalog.apply_catalog_overlay(document))

        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-Plus")
        self.assertEqual(provider_catalog.VISION["modelscope"]["suggested"][0], "Qwen/Qwen4-Plus")
        self.assertNotIn("Qwen/Qwen4-35B-A3B", provider_catalog.VISION["modelscope"]["suggested"])
        self.assertEqual(preferences.DEFAULT_MODELS["modelscope"], "Qwen/Qwen4-Plus")
        self.assertEqual(preferences.SUGGESTED_MODELS["modelscope"][0], "Qwen/Qwen4-Plus")
        self.assertEqual(credential_settings.store.DEFAULT_MODEL_IDS["modelscope"], "Qwen/Qwen4-Plus")
        self.assertEqual(library_ai_settings.DEFAULTS["minimax"]["model"], "MiniMax-M5")
        self.assertEqual(provider_catalog.MINIMAX_ANSWER_MODEL, "MiniMax-M5")
        self.assertEqual(companion_client.FAST_MODEL_SUGGESTIONS["minimax"], ["MiniMax-M5", "DeepSeek-Flash"])
        payload = provider_catalog.catalog_payload()
        minimax = next(item for item in payload["services"] if item["key"] == "minimax")
        self.assertEqual(minimax["answer_defaults"]["model"], "MiniMax-M5")
        self.assertEqual(minimax["answer_suggested_models"][0], "MiniMax-M5")

        # 旧偏好里的下架模型读取时自动迁移到替代模型。
        migrated = preferences.normalize_models({**preferences.DEFAULT_MODELS, "modelscope": "Qwen/Qwen4-35B-A3B"})
        self.assertEqual(migrated["modelscope"], "Qwen/Qwen4-Plus")
        migrated_ids = credential_settings.store.normalize_model_ids({"modelscope": "Qwen/Qwen4-35B-A3B"})
        self.assertEqual(migrated_ids["modelscope"], "Qwen/Qwen4-Plus")

        provider_catalog.reset_catalog_to_bundled()
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], baseline["modelscope"])
        self.assertEqual(provider_catalog.ANSWER_DEFAULTS["minimax"]["model"], baseline["minimax_answer"])
        self.assertEqual(preferences.DEFAULT_MODELS["modelscope"], baseline["modelscope"])


class ModelCatalogFetchTests(SimpleTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "QB_MODEL_CATALOG_FILE": str(self.root / "model-catalog-cache.json"),
                "QB_MODEL_PREFERENCES_FILE": str(self.root / "model-preferences.json"),
                "QB_MODEL_CATALOG_URL": "https://tiyouju.com/api/model-catalog",
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)
        model_catalog.reset_for_tests()
        self.addCleanup(model_catalog.reset_for_tests)

    def test_fetch_reads_json_and_rejects_redirect_to_other_host(self):
        body = json.dumps(_sample_document()).encode("utf-8")
        url = "https://tiyouju.com/api/model-catalog"
        with mock.patch.object(model_catalog.urllib.request, "urlopen", return_value=_FakeHTTPResponse(body, url)):
            raw, etag, not_modified = model_catalog._fetch(url, "", None)
        self.assertEqual(raw, body)
        self.assertEqual(etag, '"catalog-v1"')
        self.assertFalse(not_modified)
        with mock.patch.object(
            model_catalog.urllib.request,
            "urlopen",
            return_value=_FakeHTTPResponse(body, "https://evil.example/api/model-catalog"),
        ):
            with self.assertRaises(model_catalog.ModelCatalogError):
                model_catalog._fetch(url, "", None)

    def test_fetch_handles_304_without_body(self):
        error = urllib.error.HTTPError("https://tiyouju.com/api/model-catalog", 304, "Not Modified", {}, None)
        with mock.patch.object(model_catalog.urllib.request, "urlopen", side_effect=error):
            raw, etag, not_modified = model_catalog._fetch("https://tiyouju.com/api/model-catalog", '"v1"', None)
        self.assertIsNone(raw)
        self.assertEqual(etag, '"v1"')
        self.assertTrue(not_modified)

    def test_refresh_writes_cache_and_bootstrap_restores_last_known_good_offline(self):
        body = json.dumps(_sample_document()).encode("utf-8")
        with mock.patch.object(model_catalog, "_fetch", return_value=(body, '"v1"', False)):
            result = model_catalog.refresh_catalog(force=True)
        self.assertTrue(result["ok"])
        self.assertTrue(result["changed"])
        self.assertEqual(result["source"], "remote")
        self.assertEqual(result["updated_at"], "2026-12-22T01:02:03Z")
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-Plus")
        cache_file = self.root / "model-catalog-cache.json"
        self.assertTrue(cache_file.is_file())
        cached = json.loads(cache_file.read_text(encoding="utf-8"))
        self.assertEqual(cached["document"]["providers"]["modelscope"]["reading_default_model"], "Qwen/Qwen4-Plus")

        # 模拟重启离线：清空进程状态，bootstrap 只读缓存恢复。
        model_catalog.reset_for_tests()
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-35B-A3B")
        status = model_catalog.bootstrap()
        self.assertEqual(status["source"], "cache")
        self.assertEqual(status["updated_at"], "2026-12-22T01:02:03Z")
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-Plus")

    def test_failed_refresh_keeps_last_known_good_and_cache(self):
        body = json.dumps(_sample_document()).encode("utf-8")
        with mock.patch.object(model_catalog, "_fetch", return_value=(body, '"v1"', False)):
            model_catalog.refresh_catalog(force=True)
        cache_before = (self.root / "model-catalog-cache.json").read_bytes()
        with mock.patch.object(
            model_catalog, "_fetch", side_effect=model_catalog.ModelCatalogError("连不上模型目录服务，稍后再试")
        ):
            with self.assertRaises(model_catalog.ModelCatalogError):
                model_catalog.refresh_catalog(force=True)
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-Plus")
        self.assertEqual((self.root / "model-catalog-cache.json").read_bytes(), cache_before)
        status = model_catalog.status()
        self.assertIn("连不上模型目录服务", status["last_error"])
        self.assertFalse(status["refreshing"])

    def test_fresh_catalog_skips_network_and_304_extends_ttl(self):
        now = time.time()
        cache = {
            "version": 1,
            "fetched_at": model_catalog._iso_from_epoch(now),
            "fetched_epoch": now,
            "etag": '"v1"',
            "source_url": "https://tiyouju.com/api/model-catalog",
            "document": model_catalog.normalize_document(_sample_document()),
        }
        (self.root / "model-catalog-cache.json").write_text(json.dumps(cache), encoding="utf-8")
        model_catalog.bootstrap()
        with mock.patch.object(model_catalog, "_fetch", side_effect=AssertionError("fresh cache must not hit network")):
            result = model_catalog.refresh_catalog(force=False)
        self.assertFalse(result["changed"])
        with mock.patch.object(model_catalog, "_fetch", return_value=(None, '"v1"', True)) as fetch:
            result = model_catalog.refresh_catalog(force=True)
        fetch.assert_called_once()
        self.assertTrue(result["not_modified"])
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-Plus")

    def test_corrupt_cache_is_ignored_and_bundled_default_remains(self):
        (self.root / "model-catalog-cache.json").write_text("{broken", encoding="utf-8")
        status = model_catalog.bootstrap()
        self.assertEqual(status["source"], "bundled")
        self.assertIn("损坏", status["last_error"])
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-35B-A3B")


class ModelCatalogMigrationTests(SimpleTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "QB_CREDENTIAL_FILE": str(self.root / "credentials.dat"),
                "QB_MODEL_PREFERENCES_FILE": str(self.root / "model-preferences.json"),
                "QB_LIBRARY_AI_SETTINGS_FILE": str(self.root / "library-ai-settings.json"),
                "QB_MODEL_CATALOG_FILE": str(self.root / "model-catalog-cache.json"),
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)
        model_catalog.reset_for_tests()
        self.addCleanup(model_catalog.reset_for_tests)
        provider_catalog.apply_catalog_overlay(model_catalog.normalize_document(_sample_document()))

    def test_answer_settings_migrate_retired_model_and_require_retest(self):
        settings_path = self.root / "library-ai-settings.json"
        settings_path.write_text(
            json.dumps(
                {
                    "version": 2,
                    "mode": "api",
                    "provider": "minimax",
                    "model": "MiniMax-M4",
                    "base_url": provider_catalog.ANSWER_DEFAULTS["minimax"]["base_url"],
                    "supports_images": True,
                    "thinking": True,
                    "reasoning_effort": "high",
                    "verified": True,
                    "verified_at": "2026-12-20T00:00:00Z",
                    "resolved_model": "MiniMax-M4",
                }
            ),
            encoding="utf-8",
        )
        loaded = library_ai_settings._load()
        self.assertEqual(loaded["model"], "MiniMax-M5")
        self.assertFalse(loaded["verified"])
        self.assertEqual(loaded["resolved_model"], "")
        self.assertIn("已下架", loaded["unverified_reason"])

    def test_intake_agent_settings_migrate_retired_model(self):
        (self.root / "intake-agent-settings.json").write_text(
            json.dumps(
                {
                    "version": 1,
                    "provider": "minimax",
                    "model": "MiniMax-M4",
                    "base_url": provider_catalog.ANSWER_DEFAULTS["minimax"]["base_url"],
                    "supports_images": True,
                    "thinking": True,
                    "reasoning_effort": "high",
                    "verified": True,
                    "verified_at": "2026-12-20T00:00:00Z",
                    "resolved_model": "MiniMax-M4",
                }
            ),
            encoding="utf-8",
        )
        loaded = intake_agent_settings.load()
        self.assertEqual(loaded["model"], "MiniMax-M5")
        self.assertFalse(loaded["verified"])
        self.assertIn("已下架", loaded["unverified_reason"])


class ReaderModelHealingTests(SimpleTestCase):
    def setUp(self):
        account_pool.reset_account_pools()
        self.addCleanup(account_pool.reset_account_pools)
        self.addCleanup(readers._OUTPUT_LIMITS.clear)
        model_catalog.reset_for_tests()
        self.addCleanup(model_catalog.reset_for_tests)

    def test_modelscope_retired_reading_model_self_heals_once_within_same_provider(self):
        provider_catalog.apply_catalog_overlay(model_catalog.normalize_document(_sample_document()))
        sent = []
        answers = [_Response(404), _Response(200, text="【题干】新模型读的")]

        def post(url, key, payload, timeout=(10, 150)):
            sent.append((url, payload["model"]))
            return answers.pop(0)

        old_engine = readers.Engine("modelscope", "Qwen/Qwen4-35B-A3B")
        with _reading_keys(modelscope=1), mock.patch.object(readers, "_post", side_effect=post):
            text = readers.chat(old_engine, "读题", ["data:image/png;base64,QUJD"])
            used = readers.answered_by(old_engine)
        self.assertEqual(text, "【题干】新模型读的")
        self.assertEqual(used.provider, "modelscope")
        self.assertEqual(used.model, "Qwen/Qwen4-Plus")
        self.assertEqual(
            sent, [(readers.MODELSCOPE_URL, "Qwen/Qwen4-35B-A3B"), (readers.MODELSCOPE_URL, "Qwen/Qwen4-Plus")]
        )

    def test_modelscope_has_no_provider_supported_is_recognized_as_model_not_found(self):
        self.assertTrue(readers._is_model_not_found(400, "Model id Qwen/Qwen3.5-35B-A3B has no provider supported"))


class ModelCatalogRefreshViewTests(TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = mock.patch.dict(
            os.environ,
            {
                "QB_CREDENTIAL_FILE": str(self.root / "credentials.dat"),
                "QB_MODEL_PREFERENCES_FILE": str(self.root / "model-preferences.json"),
                "QB_MODEL_CATALOG_FILE": str(self.root / "model-catalog-cache.json"),
                "QB_LIBRARY_AI_SETTINGS_FILE": str(self.root / "library-ai-settings.json"),
                "QB_FEATURES_FILE": str(self.root / "features.json"),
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
        self.env.start()
        self.addCleanup(self.env.stop)
        transform = mock.patch.object(
            credential_settings.store, "_transform", side_effect=lambda data, *, protect: data
        )
        # GET /api/settings/api-config 不触发凭据解密；这里仅防止保存路径误触 DPAPI。
        transform.start()
        self.addCleanup(transform.stop)
        model_catalog.reset_for_tests()
        self.addCleanup(model_catalog.reset_for_tests)
        self.client = Client()

    def _headers(self) -> dict[str, str]:
        return {
            "HTTP_X_QB_REQUEST": "1",
            "HTTP_HOST": "127.0.0.1:8768",
            "HTTP_ORIGIN": "http://127.0.0.1:8768",
            "HTTP_SEC_FETCH_SITE": "same-origin",
        }

    def test_post_refresh_updates_catalog_and_returns_state(self):
        body = json.dumps(_sample_document()).encode("utf-8")
        with mock.patch.object(model_catalog, "_fetch", return_value=(body, '"v2"', False)):
            response = self.client.post(
                "/api/settings/model-catalog/refresh", data="{}", content_type="application/json", **self._headers()
            )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["changed"])
        self.assertEqual(payload["catalog_status"]["source"], "remote")
        modelscope = next(item for item in payload["state"]["catalog"]["services"] if item["key"] == "modelscope")
        self.assertEqual(modelscope["reading_default_model"], "Qwen/Qwen4-Plus")
        self.assertEqual(payload["state"]["catalog_status"]["updated_at"], "2026-12-22T01:02:03Z")

    def test_refresh_failure_keeps_current_catalog_and_reports_error(self):
        with mock.patch.object(
            model_catalog, "_fetch", side_effect=model_catalog.ModelCatalogError("连不上模型目录服务，稍后再试")
        ):
            response = self.client.post(
                "/api/settings/model-catalog/refresh", data="{}", content_type="application/json", **self._headers()
            )
        self.assertEqual(response.status_code, 502)
        self.assertIn("连不上模型目录服务", response.json()["error"])
        self.assertEqual(provider_catalog.VISION["modelscope"]["default_model"], "Qwen/Qwen4-35B-A3B")

    def test_refresh_endpoint_is_local_post_only_and_guarded(self):
        response = self.client.get("/api/settings/model-catalog/refresh", **self._headers())
        self.assertEqual(response.status_code, 405)
        response = self.client.post(
            "/api/settings/model-catalog/refresh",
            data="{}",
            content_type="application/json",
            REMOTE_ADDR="192.168.1.50",
            **self._headers(),
        )
        self.assertEqual(response.status_code, 403)
        response = self.client.post(
            "/api/settings/model-catalog/refresh",
            data="{}",
            content_type="application/json",
            HTTP_HOST="127.0.0.1:8768",
            HTTP_ORIGIN="http://127.0.0.1:8768",
        )
        self.assertEqual(response.status_code, 403)
