"""Dedicated intake engine/model choice. No network and no real keys."""

import tempfile
from pathlib import Path
from unittest.mock import patch

from django.test import SimpleTestCase

from . import intake_agent_settings as settings, library_ai_settings as ai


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
