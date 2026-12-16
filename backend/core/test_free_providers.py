"""The free reading service (魔搭) and switching to another service when one is down."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase

from . import account_pool, provider_catalog, readers


class _Response:
    def __init__(self, status: int, *, text: str = "【题干】有效结果"):
        self.status_code = status
        self.headers = {}
        self.content = b"{}"
        self._text = text

    def json(self):
        return {"choices": [{"message": {"content": self._text}, "finish_reason": "stop"}]}


def keys(**services):
    """Environment with the given services configured (one key each)."""
    environment = {
        "QB_HEDGE_AFTER": "0",
        "QB_PRIMARY_ENGINE": "minimax_m3",
        "QB_CHECKER_ENGINE": "auto",
        "QB_ARBITER_ENGINE": "primary",
    }
    for service in provider_catalog.VISION:
        pool, single = provider_catalog.environment_names()[service]
        environment[pool] = json.dumps([f"{service}-key"]) if service in services else "[]"
        environment[single] = ""
        environment[f"QB_{service.upper()}_CONFIGURED"] = "1" if service in services else "0"
    return mock.patch.dict("os.environ", environment)


class FreeProviderTests(SimpleTestCase):
    def setUp(self):
        account_pool.reset_account_pools()
        self.addCleanup(account_pool.reset_account_pools)
        self.addCleanup(readers._OUTPUT_LIMITS.clear)

    def test_a_teacher_with_only_the_free_key_reads_with_it(self):
        with keys(modelscope=1):
            primary, checker = readers.primary_engine(), readers.checker_engine()
            self.assertEqual((primary.provider, primary.model), ("modelscope", "Qwen/Qwen3.5-35B-A3B"))
            self.assertEqual(checker.provider, "modelscope")  # nobody else: read twice
        with keys(modelscope=1, siliconflow=1):
            self.assertEqual(readers.primary_engine().provider, "modelscope")
            self.assertEqual(readers.checker_engine().provider, "siliconflow")
        with keys(minimax=1, modelscope=1):
            # A paying user keeps MiniMax first; the free service checks.
            self.assertEqual(readers.primary_engine().provider, "minimax")
            self.assertEqual(readers.checker_engine().provider, "modelscope")
        # 智谱作为免费池兜底保留在视觉目录末尾，但主读与默认复核仍排在魔搭和英伟达之后
        self.assertIn("zhipu", provider_catalog.VISION)
        self.assertGreater(
            provider_catalog.PRIMARY_ORDER.index("zhipu"), provider_catalog.PRIMARY_ORDER.index("modelscope")
        )

    def test_requests_switch_reasoning_off(self):
        sent = []

        def post(url, key, payload, timeout=(10, 150)):
            sent.append((url, key, payload))
            return _Response(200)

        with keys(modelscope=1), mock.patch.object(readers, "_post", side_effect=post):
            readers.chat(readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B"), "读题", ["data:image/jpeg;base64,QUJD"])
        ((url, key, payload),) = sent
        self.assertEqual((url, key), (readers.MODELSCOPE_URL, "modelscope-key"))
        self.assertIs(payload["enable_thinking"], False)
        self.assertEqual(payload["messages"][0]["content"][1]["image_url"]["url"], "data:image/jpeg;base64,QUJD")

    def test_a_rejected_request_is_retried_plainer(self):
        sent = []
        answers = [_Response(400), _Response(200, text="好")]

        def post(url, key, payload, timeout=(10, 150)):
            sent.append(payload)
            return answers.pop(0)

        with keys(modelscope=1), mock.patch.object(readers, "_post", side_effect=post):
            text = readers.chat(
                readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B"), "读题", ["data:image/png;base64,QUJD"]
            )
        self.assertEqual(text, "好")
        self.assertIn("enable_thinking", sent[0])
        self.assertNotIn("enable_thinking", sent[1])

    def test_a_model_with_a_smaller_output_limit_is_asked_within_it(self):
        sent = []
        limited = _Response(400)
        limited.text = '{"error":{"code":"1210","message":"max_tokens参数非法：限制数值范围[1,1024]"}}'
        answers = [limited, _Response(200, text="好")]

        def post(url, key, payload, timeout=(10, 150)):
            sent.append(payload)
            return answers.pop(0)

        engine = readers.Engine("modelscope", "small-model")
        with keys(modelscope=1), mock.patch.object(readers, "_post", side_effect=post):
            text = readers.chat(engine, "读题", ["data:image/png;base64,QUJD"])
            self.assertEqual(text, "好")
            self.assertEqual([payload["max_tokens"] for payload in sent], [3000, 1024])
            self.assertIn("enable_thinking", sent[1])  # nothing else was dropped
            # The next question asks within the limit straight away.
            answers.append(_Response(200, text="又好"))
            readers.chat(engine, "读题", ["data:image/png;base64,QUJD"])
        self.assertEqual(sent[2]["max_tokens"], 1024)

    def test_an_unavailable_service_hands_the_question_to_another(self):
        def post(url, key, payload, timeout=(10, 150)):
            return _Response(503) if url == readers.MODELSCOPE_URL else _Response(200, text="【题干】硅基流动读的")

        with keys(modelscope=1, siliconflow=1), mock.patch.object(readers, "_post", side_effect=post):
            engine = readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B")
            text = readers.chat(engine, "读题", ["data:image/png;base64,QUJD"])
            self.assertEqual(text, "【题干】硅基流动读的")
            self.assertEqual(readers.answered_by(engine).provider, "siliconflow")
            account_pool.reset_account_pools()
            with (
                mock.patch.dict("os.environ", {"QB_PROVIDER_FALLBACK": "0"}),
                self.assertRaises(readers.ReaderUnavailable),
            ):
                readers.chat(engine, "读题", ["data:image/png;base64,QUJD"])

    def test_a_failed_service_rests_so_later_questions_go_elsewhere(self):
        calls = []

        def post(url, key, payload, timeout=(10, 150)):
            calls.append(url)
            return _Response(503) if url == readers.MODELSCOPE_URL else _Response(200, text="好")

        image = ["data:image/png;base64,QUJD"]
        engine = readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B")
        with keys(modelscope=1, siliconflow=1), mock.patch.object(readers, "_post", side_effect=post):
            readers.chat(engine, "读题", image)
            self.assertEqual((calls[0], calls[-1]), (readers.MODELSCOPE_URL, readers.SILICONFLOW_URL))
            calls.clear()
            readers.chat(engine, "读题", image)
            self.assertEqual(calls, [readers.SILICONFLOW_URL])  # no waiting on 魔搭 again
            self.assertEqual(readers.answered_by(engine).provider, "siliconflow")
            # The next paper (or new keys) starts with 魔搭 again.
            account_pool.reset_account_pools()
            calls.clear()
            readers.chat(engine, "读题", image)
            self.assertEqual(calls[0], readers.MODELSCOPE_URL)
            with mock.patch.dict("os.environ", {"QB_PROVIDER_REST": "0"}):
                account_pool.rest_provider("modelscope")
                self.assertFalse(account_pool.provider_resting("modelscope"))

    def test_the_only_service_used_up_fails_fast_for_the_rest_of_the_paper(self):
        calls = []

        def post(url, key, payload, timeout=(10, 150)):
            calls.append(url)
            return _Response(503)

        image = ["data:image/png;base64,QUJD"]
        engine = readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B")
        with keys(modelscope=1), mock.patch.object(readers, "_post", side_effect=post):
            with self.assertRaises(readers.ReaderUnavailable):
                readers.chat(engine, "读题", image)
            asked = len(calls)
            with self.assertRaises(readers.ReaderUnavailable) as again:
                readers.chat(engine, "读题", image)
        self.assertEqual(len(calls), asked)  # not asked while it rests
        self.assertIn("魔搭", str(again.exception))

    def test_a_busy_service_is_left_sooner_when_another_can_read(self):
        calls = []

        def post(url, key, payload, timeout=(10, 150)):
            calls.append(url)
            if url == readers.MODELSCOPE_URL:
                busy = _Response(429)
                busy.headers = {"Retry-After": "0"}
                return busy
            return _Response(200, text="好")

        with keys(modelscope=1, siliconflow=1), mock.patch.object(readers, "_post", side_effect=post):
            readers.chat(readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B"), "读题", ["data:image/png;base64,QUJD"])
        self.assertEqual(calls.count(readers.MODELSCOPE_URL), readers.RATE_LIMIT_ROUNDS)
        self.assertEqual(calls[-1], readers.SILICONFLOW_URL)

    def test_a_content_error_is_not_sent_elsewhere(self):
        calls = []

        def post(url, key, payload, timeout=(10, 150)):
            calls.append(url)
            return _Response(422)

        with keys(modelscope=1, siliconflow=1), mock.patch.object(readers, "_post", side_effect=post):
            with self.assertRaises(readers.ReaderError) as caught:
                readers.chat(readers.Engine("modelscope", "Qwen/Qwen3.5-35B-A3B"), "读题", ["data:,"])
        self.assertNotIsInstance(caught.exception, readers.ReaderUnavailable)
        self.assertEqual(set(calls), {readers.MODELSCOPE_URL})

    def test_a_model_not_found_raises_a_clear_model_error_and_does_not_fallback(self):
        calls = []

        def post(url, key, payload, timeout=(10, 150)):
            calls.append(url)
            return _Response(404)

        with keys(modelscope=1, siliconflow=1), mock.patch.object(readers, "_post", side_effect=post):
            with self.assertRaises(readers.ReaderError) as caught:
                readers.chat(readers.Engine("modelscope", "Qwen/Removed-Model"), "读题", ["data:,"])
        self.assertNotIsInstance(caught.exception, readers.ReaderUnavailable)
        # 模型 ID 不对是配置问题，不能悄悄换别家兜底。
        self.assertEqual(set(calls), {readers.MODELSCOPE_URL})
        self.assertIn("Qwen/Removed-Model", str(caught.exception))
        self.assertIn("模型 ID 不存在或已下线", str(caught.exception))

    def test_the_free_tier_starts_with_few_parallel_requests(self):
        with mock.patch.dict(
            "os.environ", {"QB_MODELSCOPE_ACCOUNT_CONCURRENCY": "", "QB_NVIDIA_ACCOUNT_CONCURRENCY": ""}
        ):
            self.assertEqual(account_pool.concurrency_range("modelscope"), (1, 2))
            self.assertEqual(account_pool.concurrency_range("nvidia"), (1, 2))

    def test_nvidia_nim_can_read_images_with_thinking_disabled_and_400_fallback(self):
        sent = []
        answers = [_Response(400), _Response(200, text="【题干】英伟达读的")]

        def post(url, key, payload, timeout=(10, 150)):
            sent.append((url, key, payload))
            return answers.pop(0)

        with keys(nvidia=1), mock.patch.object(readers, "_post", side_effect=post):
            primary = readers.primary_engine()
            self.assertEqual((primary.provider, primary.model), ("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"))
            text = readers.chat(primary, "读题", ["data:image/png;base64,QUJD"])
        self.assertEqual(text, "【题干】英伟达读的")
        self.assertEqual(sent[0][0], readers.NVIDIA_URL)
        self.assertEqual(sent[0][2]["chat_template_kwargs"], {"enable_thinking": False})
        self.assertNotIn("chat_template_kwargs", sent[1][2])

    def test_gemini_can_read_images_with_reasoning_effort_none(self):
        sent = []

        def post(url, key, payload, timeout=(10, 150)):
            sent.append((url, key, payload))
            return _Response(200, text="【题干】Gemini读的")

        with keys(gemini=1), mock.patch.object(readers, "_post", side_effect=post):
            primary = readers.primary_engine()
            self.assertEqual((primary.provider, primary.model), ("gemini", "gemini-2.5-flash"))
            text = readers.chat(primary, "读题", ["data:image/png;base64,QUJD"])
        self.assertEqual(text, "【题干】Gemini读的")
        self.assertEqual(sent[0][0], readers.GEMINI_URL)
        self.assertEqual(sent[0][2]["reasoning_effort"], "none")

    def test_opencode_go_reads_through_its_gateway_with_thinking_off(self):
        sent = []

        def post(url, key, payload, timeout=(10, 150)):
            sent.append((url, key, payload))
            return _Response(200, text="【题干】OpenCodeGo读的")

        with keys(opencode_go=1), mock.patch.object(readers, "_post", side_effect=post):
            engine = readers.engine_by_key("opencode_go")
            self.assertEqual((engine.provider, engine.model), ("opencode_go", "deepseek-v4.1-flash"))
            text = readers.chat(engine, "读题", ["data:image/png;base64,QUJD"])
        self.assertEqual(text, "【题干】OpenCodeGo读的")
        self.assertEqual(sent[0][0], "https://opencode.ai/inference/go/openai/v1/chat/completions")
        self.assertEqual(sent[0][2]["temperature"], 0)
        self.assertEqual(sent[0][2]["reasoning_effort"], "none")
        # 网关不认这个字段时，去掉它还能再问一次（optional 键就是为此留的）。
        _, payload, optional = readers._request(engine, [{"role": "user", "content": "读题"}], 1024)
        self.assertEqual(optional, ("reasoning_effort",))
        self.assertNotIn("reasoning_effort", {k: v for k, v in payload.items() if k not in optional})

    def test_opencode_go_requests_carry_the_session_header_and_own_user_agent(self):
        # 网关缺 x-opencode-session 会直接 400 MissingSessionID，并要求客户端自报 UA。
        sent = {}

        def post(url, json=None, timeout=None, allow_redirects=None, headers=None):
            sent["url"], sent["headers"] = url, headers or {}
            return _Response(200, text="好")

        with mock.patch.object(readers.requests, "post", side_effect=post):
            readers._post("https://opencode.ai/inference/go/openai/v1/chat/completions", "k", {"model": "x"})
        self.assertEqual(sent["headers"]["x-opencode-session"], provider_catalog.OPENCODE_GO_SESSION)
        self.assertTrue(sent["headers"]["User-Agent"].startswith("TiYouJu/"))
        # 别的服务商不该被塞上这些头
        self.assertEqual(provider_catalog.request_headers("https://api.minimax.cn/v1"), {})

    def test_zhipu_vision_disables_thinking_and_auto_route_allows_fallback_under_selected_only(self):
        from . import features

        sent = []

        def post(url, key, payload, timeout=(10, 150)):
            sent.append((url, key, payload))
            if url == readers.NVIDIA_URL:
                return _Response(503)
            return _Response(200, text="【题干】智谱兜底读的")

        with (
            tempfile.TemporaryDirectory() as folder,
            keys(nvidia=1, zhipu=1),
            mock.patch.object(readers, "_post", side_effect=post),
            mock.patch.dict(
                "os.environ",
                {"QB_FEATURES_FILE": str(Path(folder) / "features.json"), "QB_PRIMARY_ENGINE": "nvidia_nemotron"},
            ),
            readers.selected_services_only(),
        ):
            features.save({"ai_auto_route": True})
            primary = readers.primary_engine()
            text = readers.chat(primary, "读题", ["data:image/png;base64,QUJD"])
        self.assertEqual(text, "【题干】智谱兜底读的")
        self.assertEqual(sent[-1][0], readers.ZHIPU_URL)
        self.assertEqual(sent[-1][2]["thinking"], {"type": "disabled"})

    def test_assistant_mode_needs_no_vision_key(self):
        with keys(), mock.patch.dict("os.environ", {"QB_PRIMARY_ENGINE": "assistant"}):
            self.assertTrue(readers.assistant_mode())
            self.assertIsNone(readers.primary_engine())
            self.assertIsNone(readers.checker_engine())
            settings = readers.engine_settings()
            self.assertTrue(settings["assistant"])
            self.assertEqual(settings["selected"]["primary"], "assistant")


class FreeReaderFormattingTests(SimpleTestCase):
    def test_a_blank_written_as_underline_hspace_is_shown_as_underscores(self):
        from .textnorm import fix_symbols, witness_key

        self.assertEqual(fix_symbols(r"则 $BD$ 的长为 $\underline{\hspace{2em}}$."), "则 $BD$ 的长为 ____.")
        self.assertEqual(fix_symbols(r"是 $\underline{\quad}$ 尺"), "是 ____ 尺")
        # Inside a formula, or underlining real content, nothing changes.
        self.assertEqual(fix_symbols(r"$x=\underline{\qquad}$"), r"$x=\underline{\qquad}$")
        self.assertEqual(fix_symbols(r"$\underline{AB}$"), r"$\underline{AB}$")
        self.assertEqual(witness_key(r"长为$\underline{\hspace{2em}}$"), witness_key("长为____"))
