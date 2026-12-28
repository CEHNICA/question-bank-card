"""Dedicated intake engine/model choice. No network and no real keys."""

import json
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.test import SimpleTestCase

from . import intake_agent_settings as settings, library_ai_settings as ai, provider_catalog


class IntakeAgentSettingsTests(SimpleTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "intake-agent-settings.json"
        self.enterContext(patch.object(settings, "path", return_value=self.path))
        self.keys = {"opencode_go": {"configured": True, "count": 1}, "minimax": {"configured": True, "count": 1}}
        self.enterContext(patch.object(settings.ai, "saved_key_status", return_value=self.keys))

    def test_save_and_load_are_independent_from_the_answer_api(self):
        config = settings.save({"provider": "opencode_go", "model": "deepseek-v4.1-flash"})
        self.assertEqual(config["source"], "agent")
        self.assertEqual(config["provider"], "opencode_go")
        self.assertEqual(config["model"], "deepseek-v4.1-flash")
        self.assertTrue(config["key_configured"])
        self.assertFalse(config["verified"])
        self.assertFalse(config["ready"])
        self.assertTrue(config["token"])
        self.assertTrue(self.path.is_file())
        self.assertEqual(settings.load()["model"], "deepseek-v4.1-flash")

    def test_invalid_engine_or_model_is_rejected(self):
        with self.assertRaises(ai.SettingsError):
            settings.save({"provider": "not-a-provider", "model": "x"})
        with self.assertRaises(ai.SettingsError):
            settings.save({"provider": "opencode_go", "model": ""})

    def test_public_lists_configured_engines_and_current_choice(self):
        settings.save({"provider": "opencode_go", "model": "deepseek-v4.1-flash"})
        result = settings.public()
        self.assertEqual(result["config"]["provider"], "opencode_go")
        engine = next(item for item in result["engines"] if item["provider"] == "opencode_go")
        self.assertTrue(engine["available"])
        self.assertIn("deepseek-v4.1-flash", result["models"]["opencode_go"])

    def test_probe_marks_the_choice_verified(self):
        with (
            patch.object(settings, "_probe", return_value=("【答案】2", {"model": "m", "thinking": True}, False)),
            patch.object(settings.ai, "_matches_probe_answer", return_value=True),
            patch.object(settings.ai, "_needs_reasoning_evidence", return_value=False),
        ):
            config = settings.test({"provider": "opencode_go", "model": "deepseek-v4.1-flash"})
        self.assertTrue(config["verified"])
        self.assertTrue(config["ready"])
        self.assertEqual(config["resolved_model"], "m")

    def test_missing_key_is_reported_without_a_request(self):
        self.keys["opencode_go"]["configured"] = False
        with self.assertRaises(ai.SettingsError):
            settings.test({"provider": "opencode_go", "model": "deepseek-v4.1-flash"})

    def test_failed_probe_is_recorded_as_unverified(self):
        with patch.object(settings, "_probe", side_effect=ai.ServiceError("boom")):
            with self.assertRaises(ai.ServiceError):
                settings.test({"provider": "opencode_go", "model": "deepseek-v4.1-flash"})
        config = settings.load()
        self.assertFalse(config["verified"])
        self.assertIn("boom", config["unverified_reason"])

    def test_custom_relay_requires_and_keeps_its_base_url(self):
        self.keys["custom"] = {"configured": True, "count": 1}
        with self.assertRaises(ai.SettingsError):
            settings.save({"provider": "custom", "model": "deepseek-chat"})
        config = settings.save(
            {
                "provider": "custom",
                "model": "deepseek-chat",
                "base_url": "https://relay.example.com/v1/chat/completions",
            }
        )
        self.assertEqual(config["base_url"], "https://relay.example.com/v1")
        self.assertTrue(config["key_configured"])
        self.assertTrue(config["token"])
        self.assertEqual(settings.load()["base_url"], "https://relay.example.com/v1")
        public = settings.public()
        engine = next(item for item in public["engines"] if item["provider"] == "custom")
        self.assertTrue(engine["allows_custom_base_url"])
        self.assertEqual(engine["base_url"], "")

    def test_official_engine_ignores_any_supplied_base_url(self):
        config = settings.save(
            {"provider": "opencode_go", "model": "deepseek-v4.1-flash", "base_url": "https://relay.example.com/v1"}
        )
        self.assertEqual(config["base_url"], provider_catalog.ANSWER_DEFAULTS["opencode_go"]["base_url"])

    def test_changing_relay_url_requires_a_new_test(self):
        self.keys["custom"] = {"configured": True, "count": 1}
        with (
            patch.object(settings, "_probe", return_value=("【答案】2", {"model": "m", "thinking": True}, False)),
            patch.object(settings.ai, "_matches_probe_answer", return_value=True),
            patch.object(settings.ai, "_needs_reasoning_evidence", return_value=False),
        ):
            verified = settings.test(
                {"provider": "custom", "model": "deepseek-chat", "base_url": "https://relay.example.com/v1"}
            )
        self.assertTrue(verified["ready"])
        changed = settings.save(
            {"provider": "custom", "model": "deepseek-chat", "base_url": "https://relay2.example.com/v1"}
        )
        self.assertEqual(changed["base_url"], "https://relay2.example.com/v1")
        self.assertFalse(changed["verified"])
        self.assertFalse(changed["ready"])

    def test_doubao_deepseek_v41_flash_declares_image_input(self):
        self.keys["doubao"] = {"configured": True, "count": 1}
        config = settings.save({"provider": "doubao", "model": "deepseek-v4-1-flash-261214"})
        self.assertTrue(config["supports_images"])

        legacy = settings.save({"provider": "doubao", "model": "ep-20260101-text"})
        self.assertFalse(legacy["supports_images"])

        # 旧版本保存的 supports_images=false 在读取时自动按模型能力纠正
        settings.save({"provider": "doubao", "model": "deepseek-v4-1-flash-261214"})
        data = json.loads(self.path.read_text(encoding="utf-8"))
        data["supports_images"] = False
        self.path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        loaded = settings.load()
        self.assertTrue(loaded["supports_images"])

    def test_relay_probe_actually_uses_the_saved_base_url(self):
        self.keys["custom"] = {"configured": True, "count": 1}
        config = settings.save(
            {"provider": "custom", "model": "deepseek-chat", "base_url": "https://relay.example.com/v1"}
        )
        with patch.object(settings.ai, "_request", return_value=("【答案】2", {"model": "m", "thinking": True})) as req:
            settings._probe(config)
        self.assertEqual(req.call_args.args[0]["base_url"], "https://relay.example.com/v1")
        self.assertEqual(req.call_args.args[0]["provider"], "custom")
