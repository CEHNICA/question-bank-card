"""视觉模型读题：誊录、第二次独立识读、分歧裁决、缺号定位。

模型输出一律用【标签】分段的纯文本，不用 JSON——LaTeX 的反斜杠放进 JSON 字符串
经常被模型写坏（\\f、\\b 会被当成转义），纯文本就没有这个问题。
"""

from __future__ import annotations

import contextvars
import json
import os
import random
import re
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, TimeoutError as FutureTimeout, wait
from contextlib import contextmanager
from dataclasses import dataclass
from urllib.parse import urlsplit

import requests

from . import features, library_ai_settings, preferences, printed_answers, provider_catalog, qtypes
from .account_pool import (
    MINIMAX_PLANS,
    AccountPoolCancelled,
    AccountPoolError,
    account_pool,
    minimax_plan,
    provider_answered,
    provider_resting,
    rest_provider,
    secrets_from_environment,
)
from .textnorm import clean_option, clean_stem, fix_symbols, strip_type_label

MINIMAX_MODEL = preferences.DEFAULT_MODELS["minimax"]  # legacy public constant
MINIMAX_DEFAULT_URL = "https://api.minimax.cn/v1/chat/completions"
MINIMAX_HOSTS = frozenset({"api.minimax.cn", "api.minimax.io", "api.minimaxi.com"})
SILICONFLOW_URL = "https://api.siliconflow.cn/v1/chat/completions"
SILICONFLOW_MODEL = preferences.DEFAULT_MODELS["siliconflow"]  # legacy public constant
MODELSCOPE_URL = "https://api-inference.modelscope.cn/v1/chat/completions"
NVIDIA_URL = provider_catalog.NVIDIA_BASE + "/chat/completions"
GEMINI_URL = provider_catalog.GEMINI_BASE + "/chat/completions"
ZHIPU_URL = provider_catalog.ZHIPU_BASE + "/chat/completions"
OPENCODE_GO_URL = provider_catalog.OPENCODE_GO_BASE + "/chat/completions"
# 529 is MiniMax's "overloaded" answer (seen live during benchmarking); 520-524
# are CDN-edge failures.  All are transient server-side conditions.
SERVER_RETRYABLE = frozenset({500, 502, 503, 504, 520, 521, 522, 523, 524, 529})
BACKOFF = (2.0, 5.0, 12.0)
RATE_LIMIT_ROUNDS = 3
# With no other service to hand the question to, a busy free model is waited
# out longer before the card is given up on.
PATIENT_RATE_LIMIT_ROUNDS = 8
MAX_RESPONSE_BYTES = 200_000
OPTION_KEYS = ("A", "B", "C", "D", "E", "F", "G", "H")
TAG = re.compile(r"【\s*(内容类型|题号|题型|选项数|题干|A|B|C|D|E|F|G|H|答案|解析|配图|刻度)\s*】")


MAX_PARALLEL_CARDS = 16


def _parallel_limit() -> int:
    """How many cards are read at the same time (each card makes 1–3 calls)."""
    try:
        value = int(os.environ.get("QB_PARALLEL", "4"))
    except (TypeError, ValueError):
        value = 4
    return max(1, min(MAX_PARALLEL_CARDS, value))


# A process-wide safety cap on simultaneous HTTP requests.  Per-provider
# limits are enforced by the account pools; this only stops a runaway fan-out.
_IN_FLIGHT = threading.BoundedSemaphore(min(2 * MAX_PARALLEL_CARDS, 2 * _parallel_limit()))


class ReaderError(RuntimeError):
    """可以直接给用户看的失败原因（不含密钥、不含原始返回）。"""


class ReaderModelUnavailable(ReaderError):
    """上游明确说模型 ID 不存在/已下线；同服务内可尝试目录给出的替代模型一次。"""


class ReaderUnavailable(ReaderError):
    """The service could not answer now (rate limit, outage, no working key).

    Another configured service may still answer: ``chat`` then tries it.
    """


class ReaderQuotaExhausted(ReaderUnavailable):
    """The provider confirmed a non-transient plan quota exhaustion.

    This is deliberately separate from an ordinary HTTP 429.  Callers use it
    to pause a whole paper instead of turning every queued card red.  The
    exception message is fixed and never contains the provider response body.
    """


class ReaderRequestStopped(ReaderError):
    """A bounded interactive read expired or was locally cancelled."""


# 上游报错里「模型 ID 不存在 / 已下线」的典型措辞（小写匹配）。
_MODEL_NOT_FOUND_TOKENS = (
    "not found",
    "no such model",
    "does not exist",
    "model not",
    "unknown model",
    "model is unavailable",
    "not available",
    "has no provider supported",
    "no provider supported",
    "model_not_found",
    "model is not supported",
    "invalid model",
)


def _is_model_not_found(status: int, detail: str) -> bool:
    """404 或上游明确说模型不存在时，按「模型 ID 不对」处理，而不是参数或网络问题。"""

    if status == 404:
        return True
    lowered = (detail or "").lower()
    return bool(lowered) and any(token in lowered for token in _MODEL_NOT_FOUND_TOKENS)


_REQUEST_LIMITS = contextvars.ContextVar("qb_reader_request_limits", default=None)
_SELECTED_SERVICES_ONLY = contextvars.ContextVar("qb_selected_services_only", default=False)
_SPECULATIVE_DUPLICATES = contextvars.ContextVar("qb_speculative_duplicates", default=True)


@contextmanager
def without_speculative_duplicates():
    """Single-reading tasks keep normal timeouts/recovery, without a hedge."""
    token = _SPECULATIVE_DUPLICATES.set(False)
    try:
        yield
    finally:
        _SPECULATIVE_DUPLICATES.reset(token)


@contextmanager
def selected_services_only(enabled: bool = True):
    """Auto imports may use their configured reader roles, never new fallbacks."""
    token = _SELECTED_SERVICES_ONLY.set(_SELECTED_SERVICES_ONLY.get() or enabled)
    try:
        yield
    finally:
        _SELECTED_SERVICES_ONLY.reset(token)


@contextmanager
def cancellable_request(cancel):
    """Add local cancellation without changing a whole-card request policy."""
    token = _REQUEST_LIMITS.set({"deadline": float("inf"), "cancel": cancel, "cancel_only": True})
    try:
        _check_request()
        yield
    finally:
        _REQUEST_LIMITS.reset(token)


@contextmanager
def bounded_request(seconds: float, *, cancel=None):
    """Interactive reads use the chosen service only, with one total budget."""
    token = _REQUEST_LIMITS.set({"deadline": time.monotonic() + max(0, seconds), "cancel": cancel})
    try:
        _check_request()
        yield
    finally:
        _REQUEST_LIMITS.reset(token)


def _request_cancelled() -> bool:
    limits = _REQUEST_LIMITS.get()
    return limits is not None and (
        time.monotonic() >= limits["deadline"] or (limits["cancel"] is not None and limits["cancel"]())
    )


def _check_request() -> None:
    if _request_cancelled():
        raise ReaderRequestStopped("本次框选识读已取消或超过等待时限；原题未修改，可重新框选或手动编辑")


def _reader_pause(seconds: float) -> None:
    if _REQUEST_LIMITS.get() is None:
        time.sleep(seconds)
        return
    remaining = seconds
    while remaining > 0:
        _check_request()
        duration = min(remaining, 0.25)
        time.sleep(duration)
        remaining -= duration
    _check_request()


@contextmanager
def _http_slot():
    if _REQUEST_LIMITS.get() is None:
        with _IN_FLIGHT:
            yield
        return
    while True:
        _check_request()
        if _IN_FLIGHT.acquire(timeout=0.25):
            break
    try:
        _check_request()
        yield
    finally:
        _IN_FLIGHT.release()


@dataclass(frozen=True)
class Engine:
    provider: str  # a provider_catalog.VISION key: minimax | modelscope | siliconflow
    model: str

    @property
    def label(self) -> str:
        return self.model.split("/")[-1]

    @property
    def key(self) -> str:
        # Engine keys are stable provider slots.  The concrete model ID is a
        # separate preference and may change without breaking stored roles.
        spec = provider_catalog.VISION.get(self.provider)
        return spec["engine"] if spec else f"{self.provider}:{self.model}"

    @property
    def vendor(self) -> str:
        spec = provider_catalog.VISION.get(self.provider)
        return spec["label"] if spec else self.provider


def configured(service: str) -> bool:
    """网页进程拿不到密钥，只拿到"已配置"的标记；工作者进程拿到真正的密钥。"""
    if os.environ.get(f"QB_{service.upper()}_CONFIGURED") == "1":
        return True
    try:
        return bool(secrets_from_environment(service))
    except AccountPoolError:
        return False


def _reported_pool_size(service: str) -> int:
    try:
        return max(0, min(8, int(os.environ.get(f"QB_{service.upper()}_POOL_SIZE", "0"))))
    except (TypeError, ValueError):
        return 0


ENGINE_CHOICES = dict(provider_catalog.ENGINES)
ASSISTANT = provider_catalog.ASSISTANT_ENGINE

# A paper's import can ask for the stronger reader without changing the global
# model choice.  The override is a ContextVar so it follows the read through
# the panel ThreadPoolExecutor without affecting any other paper's request.
_FORCED_ENGINE: contextvars.ContextVar[Engine | None] = contextvars.ContextVar("qb_forced_reader", default=None)


@contextmanager
def using_engine(engine: Engine | None):
    token = _FORCED_ENGINE.set(engine)
    try:
        yield
    finally:
        _FORCED_ENGINE.reset(token)


def strong_engine(configuration: dict | None = None) -> Engine | None:
    """The best configured vision reader, in provider preference order.

    A photographed full page can contain 20+ questions; the normal primary may
    be a fast model chosen for single cards.  This is used only for a large
    single image, not for ordinary reads.
    """
    if assistant_mode(configuration):
        return None
    for provider in provider_catalog.PRIMARY_ORDER:
        if configured(provider):
            return Engine(provider, provider_model(provider, configuration))
    return None


def provider_model(provider: str, configuration: dict | None = None) -> str:
    """Read the current task snapshot from the environment with safe fallback."""
    environment_key = provider_catalog.model_environment(provider)
    if configuration is not None:
        models = configuration.get("models") if isinstance(configuration, dict) else None
        value = models.get(provider) if isinstance(models, dict) else None
        value = value or preferences.DEFAULT_MODELS[provider]
    else:
        value = os.environ.get(environment_key, preferences.DEFAULT_MODELS[provider])
    normalized = preferences.normalize_models({provider: value})
    return normalized[provider] if normalized is not None else preferences.DEFAULT_MODELS[provider]


def _selected(name: str, default: str, allowed: set[str]) -> str:
    value = os.environ.get(name, default).strip().lower()
    return value if value in allowed else default


def _configured_selection(
    configuration: dict | None, role: str, environment_name: str, default: str, allowed: set[str]
) -> str:
    if configuration is None:
        return _selected(environment_name, default, allowed)
    roles = configuration.get("roles") if isinstance(configuration, dict) else None
    value = roles.get(role) if isinstance(roles, dict) else None
    return value if value in allowed else default


def engine_by_key(key: str, configuration: dict | None = None) -> Engine | None:
    provider = ENGINE_CHOICES.get(key)
    if provider is None:
        return None
    return Engine(provider, provider_model(provider, configuration)) if configured(provider) else None


def _primary_selection(configuration: dict | None = None) -> str:
    return _configured_selection(
        configuration, "primary_engine", "QB_PRIMARY_ENGINE", "minimax_m3", {ASSISTANT, *ENGINE_CHOICES}
    )


def assistant_mode(configuration: dict | None = None) -> bool:
    """No vision model: cards start as MinerU's text and an AI assistant checks them."""
    return _primary_selection(configuration) == ASSISTANT


def _first_configured(order, configuration: dict | None = None, *, skip: str = "") -> Engine | None:
    for provider in order:
        if provider != skip and configured(provider):
            return Engine(provider, provider_model(provider, configuration))
    return None


def primary_readiness(configuration: dict | None = None) -> dict:
    """Why the primary reader can or cannot be used, in one place.

    The entry points and the worker used to answer this question separately:
    the entry point fell back to any configured service while the worker, under
    ``selected_services_only``, refused. That is how a photo could be reported
    as readable and then fail with “没有配置所选主读模型的 API Key”. Both now ask
    here, and the answer says which service was actually chosen and whether a
    usable fallback exists.

    ``selected_services_only`` guards *the request*, not the *choice*. A
    configured service that is already answering must not be swapped out when
    its call fails — that is the case that costs a second fee and can leave a
    card half-read.  A service that was never usable at all is a different
    problem: the teacher filled 魔搭 and asked for a photo to be read, and
    refusing to read it because the *selected* service has no key helps nobody.
    So a missing credential falls back to a configured service even in a
    selected-only round, and ``used`` names who will actually read.
    """
    selected = _primary_selection(configuration)
    label = _service_label(selected)
    if selected == ASSISTANT:
        return {
            "ready": False,
            "reason": "assistant_mode",
            "selected": selected,
            "label": label,
            "engine": None,
            "used": "",
            "fallback_available": False,
        }
    chosen = engine_by_key(selected, configuration)
    if chosen is not None:
        return {
            "ready": True,
            "reason": "",
            "selected": selected,
            "label": chosen.label,
            "engine": chosen,
            "used": chosen.provider,
            "fallback_available": False,
        }
    fallback = _first_configured(provider_catalog.PRIMARY_ORDER, configuration)
    return {
        "ready": fallback is not None,
        "reason": "" if fallback is not None else "none_configured",
        "selected": selected,
        "label": label,
        "engine": fallback,
        "used": fallback.provider if fallback is not None else "",
        # The page shows the service that will really read, so a switch the
        # user did not type is visible rather than silent.
        "fallback_available": fallback is not None and fallback.provider != selected,
    }


def _service_label(key: str) -> str:
    """The provider name a teacher would recognise, for the message they read.

    “所选主读模型” told them something was wrong but not which key to paste, so
    they had to open the settings and compare lists themselves.
    """
    if key == ASSISTANT:
        return "AI 助手读题"
    provider = ENGINE_CHOICES.get(key)
    spec = provider_catalog.VISION.get(provider) if provider else None
    return str(spec["label"]) if spec else (provider or key)


def primary_engine(configuration: dict | None = None) -> Engine | None:
    """The first reader.  When the chosen service has no key, the first one in
    provider_catalog.PRIMARY_ORDER that has a key reads instead, so a teacher
    who only filled the free 魔搭 key never meets “没有配置主读模型”."""
    forced = _FORCED_ENGINE.get()
    if forced is not None:
        return forced
    return primary_readiness(configuration)["engine"]


def checker_engine(configuration: dict | None = None) -> Engine | None:
    """第二位读者：优先用另一家（独立复核），没有就用主读的模型再独立读一遍。"""
    if assistant_mode(configuration):
        return None
    selected = _configured_selection(
        configuration, "checker_engine", "QB_CHECKER_ENGINE", "auto", {"auto", *ENGINE_CHOICES}
    )
    if selected != "auto":
        return engine_by_key(selected, configuration)
    primary = primary_engine(configuration)
    # “自动”按提供商选择另一家，而不是写死某一家。
    other = _first_configured(
        provider_catalog.CHECKER_ORDER, configuration, skip=primary.provider if primary is not None else ""
    )
    return other or (None if _SELECTED_SERVICES_ONLY.get() else primary)


def arbiter_engine(
    primary: Engine | None = None, checker: Engine | None = None, configuration: dict | None = None
) -> Engine | None:
    """分歧裁决模型；默认沿用主读，也可显式选择复核或某一已配置引擎。"""
    selected = _configured_selection(
        configuration, "arbiter_engine", "QB_ARBITER_ENGINE", "primary", {"primary", "checker", *ENGINE_CHOICES}
    )
    if selected == "primary":
        return primary if primary is not None else primary_engine(configuration)
    if selected == "checker":
        return checker if checker is not None else checker_engine(configuration)
    return engine_by_key(selected, configuration)


def engine_settings(configuration: dict | None = None) -> dict:
    """给本机设置页的非秘密模型信息。"""
    selected = {
        "primary": _primary_selection(configuration),
        "checker": _configured_selection(
            configuration, "checker_engine", "QB_CHECKER_ENGINE", "auto", {"auto", *ENGINE_CHOICES}
        ),
        "arbiter": _configured_selection(
            configuration, "arbiter_engine", "QB_ARBITER_ENGINE", "primary", {"primary", "checker", *ENGINE_CHOICES}
        ),
    }
    primary = primary_engine(configuration)
    checker = checker_engine(configuration)
    arbiter = arbiter_engine(primary, checker, configuration)
    models = {provider: provider_model(provider, configuration) for provider in preferences.DEFAULT_MODELS}
    if isinstance(configuration, dict):
        plans = preferences.normalize_plans(configuration.get("plans")) or dict(preferences.DEFAULT_PLANS)
    else:
        plans = {"minimax": minimax_plan()}
    return {
        "selected": selected,
        "models": models,
        "plans": plans,
        # (start, ceiling) of simultaneous requests per MiniMax key for each plan.
        "plan_concurrency": {key: list(value) for key, value in MINIMAX_PLANS.items()},
        "primary": primary.key if primary else None,
        "checker": checker.key if checker else None,
        "arbiter": arbiter.key if arbiter else None,
        "assistant": assistant_mode(configuration),
        "configured": {provider: configured(provider) for provider in provider_catalog.VISION},
        "pool_sizes": {provider: _reported_pool_size(provider) for provider in provider_catalog.VISION},
        "choices": [
            {
                "key": spec["engine"],
                "provider": spec["label"],
                "provider_key": provider,
                "model": models[provider],
                "available": configured(provider),
                "free": models[provider] in spec["free_models"],
                "note": spec["note"],
            }
            for provider, spec in provider_catalog.VISION.items()
        ],
        "suggested_models": preferences.SUGGESTED_MODELS,
        "free_models": preferences.FREE_MODELS,
        "signup": {
            "mineru": provider_catalog.MINERU["signup"],
            **{provider: spec["signup"] for provider, spec in provider_catalog.VISION.items()},
        },
    }


# ---------------------------------------------------------------- 提示词

TRANSCRIBE_RULES = """你是数学资料誊录员。图片是从数学试卷或教材中裁下的一段候选内容；若由几段拼成，灰色横线是拼接处，按从上到下的顺序阅读。
只誊录印刷体内容：
- 学生的手写字、批改符号、圈画、划线、草稿一律忽略；括号或横线里手写填的答案不要写，保留空括号（ ）或横线 ____。
- 数学式用 LaTeX，行内公式用 $...$ 包住；中文和中文标点照原卷。
- 数轴、函数图象、平面/立体几何图（包括棱柱）、统计图、流程图等视觉内容不得改写成“[图：……]”“图片中……”或其他文字说明，也不要重排成字符图或项目列表。只誊录图外真正印刷的题干文字。
- 格子里只有文字、数字和公式的表格（数据表、列联表、分布列、填空用的空表等）是题目文字：在题干里它印的位置，按 Markdown 表格逐格照抄。每行一行，格子用 | 隔开，第一行后面加一行 |---|---|；空格子就空着，不要填；格子里的公式照样用 $...$。被分页或拼接处切成两截的同一张表，接起来写成一张表。有合并单元格的表写成 HTML：<table><tr><td rowspan="2">…</td>…</tr></table>。表格里画着图形的，仍当作配图。
- 某个选项只有图时，对应的原卷选项字母（【A】【B】【C】【D】或【E】）留空；图内的数字、字母和刻度仍属于配图，不要另抄成选项文字。
- 逐字照抄印刷内容：原卷有错字、漏字、语句不通、字母顺序或大小写特别（如 FE、边长为 C）、人名书名与常识不符时也原样照抄，不要改正、补字、删字或调换顺序。
- 原卷印的是平行四边形符号时写成 ▱（例如 ▱ABCD），不要写成 \\square、\\Box 或 □；原卷印的是汉字“平行四边形”就照写汉字。
- 向量按原卷字重照录：印为黑体/黑斜体的向量与零向量（如 **a**、**b**、**e**₁、**0**）写成 $\\boldsymbol{a}$、$\\boldsymbol{e}_1$、$\\boldsymbol{0}$（下标放在花括号外，不要写成 \\boldsymbol{e_1}，不要退化成普通 $a$、$e_1$、$0$，也不要另造 \\bm）；印成带箭头的写成 $\\overrightarrow{AB}$ 或 $\\vec{a}$。文字层提取的版面文本常丢粗体，判断字重一律以图片原印刷为准。
- 题号不要写进题干，教材里“例1”“例题2”这类例题标号也不要写进题干；分值（如"（15分）"）不要写。
- 小问 (1)(2)… 各起一行。
- 选择题先按本题原图独立数一遍实际选项，在【选项数】写整数。纯图选项和能确认存在但看不清内容的选项都算一个，不按已誊出的条数倒推；看不全、无法确认总数时写“不确定”，非选择题写“无”。
- 逐个按原卷字母写【A】【B】等选项。只写真正存在的选项，非选择题省略选项行。
- 题干开头印的“（多项选择题）”“（多选）”“（单选题）”这类题型标注不要写进题干，写在【题型】里。
- 【题型】先检查本题是否列出了答案选项。只列 A、B、C 也是选择题；即使题干有空括号或横线，只要题后列出供作答的选项，就标单选题或多选题。没有选项时，有明确填空位（横线 ____、空括号（ ）或“填表/填入/填在…上”）才标填空题；要求判断正误/对错的标判断题；没有选项也没有填空位、直接要求求值/计算/化简/证明/解方程/作图/比较/说明的题目一律标解答题。
- 看不清、无法确定的字写成 [?]，不要猜。
- 若图里还露出了别的题目的印刷内容（例如上一题的末尾或下一题的开头），不要誊录它。
- 原卷印刷答案与解析（例如菁优网、学科网或解析版试卷截图）：
  1. **只有当图中明确印有印刷体的答案或解析栏目**（如【答案】/答案：、【解析】/解析：、【分析】/分析：、【解答】/解答：、【详解】、【考点】、【专题】、【点评】、解：等）时，才把这些内容从题干中剥离，分别原样誊录到【答案】（只写最终答案或选项字母）和【解析】（按原图顺序保留考点/分析/解答/点评等，数学式照样用 $...$）；绝不要把答案或解析混写进【题干】或选项里。
  2. **严禁自己解题**：如果原图没有印答案或解析（普通空白试卷、或只有学生手写答案/草稿），【答案】和【解析】必须留空或直接省略，绝不允许自行计算、推导、补写答案或抄录学生手写答案。
  3. 网页截图里的站点水印、版权声明（如“菁优网”“著作权属…所有”）、按钮栏（收藏/下载/组卷/纠错/查看解析）一律忽略。
- 独立判断候选内容的性质，不要因为程序提供了候选编号就把教材小标题或讲解正文硬说成题目：
  “例1/例题2”开头的是例题；练习、习题中的作答任务是练习题；概念说明、性质讲解等是教材正文；只有章节或小节名称的是标题；确实无法确定才写不确定。"""

FIGURE_RULES = """图中蓝色框和编号标出的是候选配图。请在【配图】里逐个判断：
编号=题干（属于本题题干的印刷图）、编号=A/B/C/D/E（某个选项的印刷图）、
编号=第N题（印刷的图，但属于别的题，例如图下印着"第14题图"）、编号=无关（手写、草图、涂画）、
编号=表格（这是一张只有文字和数字的表格，已经按上面的规则写进题干）。
例如：1=题干, 2=第14题, 3=无关, 4=表格。没有蓝框且本题确实没有任何配图时才写"无"。
数轴、几何图、立体图、统计图等只在【配图】里标为题干或 A/B/C/D/E；纯图片选项的文字标签必须留空，不得描述或重排图片内容。
如果原卷本题有需要保留的配图（包括几何图、阴影/着色面积图、函数图象、坐标系、数轴、立体图、统计图、流程图、示意图，无论白底还是深色/黑板/视频背景，即使题干没有写“如图”），却没有被任何蓝框框住，必须在【配图】末尾加上"缺图"（没有蓝框时直接写"缺图"）。注意：仅印在【答案】/【解析】/【解答】区域里的解答配图不算题干配图，蓝框标为“无关”。
几张图并排时，逐张核对图中的字母、数字标注是否与本题题干提到的点、线、数据一致；对不上的图属于别的题，写“无关”。"""

UNBOXED_FIGURE_RULES = """这张图没有预先画蓝色候选框。请直接观察图片，判断本题是否带有需要保留的配图，并在【配图】里作答：
- 只要本题题干或选项带有几何图形、阴影/着色面积图、函数图象、坐标系、数轴、立体图、统计图、流程图、示意图、实物图或纯图选项（无论白底、拍照还是深色/黑板/视频截图背景，即使题干没有写“如图”），都在【配图】里写：缺图
- 只有当本题题干与选项完全是纯文字、纯公式或已写成 Markdown 表格的纯文字表、确实没有任何需要保留的配图时（仅解答/解析区有辅助图而题干本身无图也不算题干配图），才在【配图】里写：无
- 手机状态栏、播放器按钮、标题横幅、网页操作栏或纯手写草稿不算配图。"""

OUTPUT_FORMAT = """只按下面的格式输出，不要输出别的内容：
【内容类型】例题/练习题/教材正文/标题/不确定
【题号】印刷题号
【题型】单选题/多选题/填空题/判断题/解答题
【选项数】原图中的选项总数/不确定/无
【题干】
题干文字
【A】…
【B】…
【C】…（原卷只有两个选项就只写到【B】）
【D】…（原卷有 D 才写这一行）
【E】…（原卷有 E 才写这一行）
【答案】…（仅原图明确印有印刷答案时填写，否则省略此行）
【解析】…（仅原图明确印有印刷分析/解答/解析/考点/点评时填写，否则省略此行）
【配图】…"""

MULTI_QUESTION_RULES = """这张截图里可能只有一道题，也可能并排或上下排了几道互相独立的题。
先看题号：只有出现同一级的印刷题号（例如 1. 2. 3.，或 1、2、3），并且每个题号各自领起一道完整题目时，才算多道题。
“一、二、三、”这种大题标题不是题号；一道题内部的 (1)(2)(3)、①②③、A/B/C/D 选项、解答步骤里的编号也不算新题；同一道题的小问必须留在同一段里。
页面最上面、紧挨着大题标题的那道题也是完整题目，必须单独成段；不要因为标题、页边距或它排在页面最上方就把它当成导语/标题漏掉。
分不清是两道题还是一道题时，按一道题输出，不要猜；不要为了凑数硬拆。
上面“若图里还露出了别的题目的印刷内容……不要誊录它”这一条，在多题截图里改为：每一道完整题目都要分别誊录到各自的段落；只忽略被截断的半道题（例如上一题只剩末尾，或下一题只露出开头）。"""

MULTI_OUTPUT_NOTE = """有几道互相独立的题就输出几段，每段以“==== 第N题 ====”单独一行开头，N 用原卷印的题号（例如第一段开头写“==== 第1题 ====”）；原卷没印题号时，并排的题从左到右、上下排的题从上到下写 1、2、3。
每段内部仍按下面的格式誊录；段与段之间空一行。只输出这些段落，不要解释。
每段的【配图】按上面的规则判断属于这一段题目的配图：有蓝框时只认领属于本题的蓝框（别的题的图写“无关”或“第N题”）；若这一段题目带有配图却没有蓝框框住，必须在【配图】里写“缺图”。"""


def transcribe_prompt(
    number: int, with_figures: bool, source_kind: str = "unknown", *, has_candidate_boxes: bool = True
) -> str:
    parts = [TRANSCRIBE_RULES]
    if with_figures:
        parts.append(FIGURE_RULES if has_candidate_boxes else UNBOXED_FIGURE_RULES)
    parts.append(OUTPUT_FORMAT if with_figures else re.sub(r"\n?【配图】[^\n]*", "", OUTPUT_FORMAT))
    expected = {
        "example": "本地版面规则检测到“例N/例题N”起点；请核对它是否确为例题。",
        "exercise": "本地版面规则检测到练习或习题中的题目起点；请核对它是否确为练习题。",
        "manual": "这段范围由人手工框出；请按原图独立判断内容类型。",
    }.get(source_kind, "这是程序切出的候选范围；它也可能是教材正文或标题，请独立判断。")
    parts.append(f"候选显示编号为 {number}。{expected}不要为了迎合候选编号而虚构题目性质或印刷题号。")
    return "\n\n".join(parts)


def multi_transcribe_prompt(
    number: int, with_figures: bool, source_kind: str = "unknown", *, has_candidate_boxes: bool = False
) -> str:
    """One call for a whole screenshot that may hold several independent questions.

    The model numbers the questions itself.  Keeping this to one request is what
    makes the multi-question path as fast as the single-question one: no layout
    pass, no second call per card.
    """
    parts = [TRANSCRIBE_RULES, MULTI_QUESTION_RULES]
    if with_figures:
        parts.append(FIGURE_RULES if has_candidate_boxes else UNBOXED_FIGURE_RULES)
    parts.append(MULTI_OUTPUT_NOTE)
    parts.append(OUTPUT_FORMAT if with_figures else re.sub(r"\n?【配图】[^\n]*", "", OUTPUT_FORMAT))
    expected = {
        "example": "本地版面规则检测到“例N/例题N”起点；请核对它是否确为例题。",
        "exercise": "本地版面规则检测到练习或习题中的题目起点；请核对它是否确为练习题。",
        "manual": "这张截图由人手工提供；请按原图独立判断内容类型。",
    }.get(source_kind, "这是整张截图，不是程序切出的单题范围；请按原图独立判断内容类型。")
    parts.append(f"本图显示编号为 {number}，仅作兜底。{expected}不要为了迎合编号而虚构题目性质或印刷题号。")
    return "\n\n".join(parts)


def arbiter_prompt(number: int, first: dict, second: dict, witness: str = "") -> str:
    def show(reading: dict) -> str:
        lines = [reading.get("stem", "")]
        for key in OPTION_KEYS:
            if (reading.get("options") or {}).get(key):
                lines.append(f"【{key}】{reading['options'][key]}")
        return "\n".join(lines)

    return "\n\n".join(
        [
            TRANSCRIBE_RULES,
            f"这段候选内容（显示编号 {number}）已经被独立誊录了两次，两次有出入。请对照原图逐字核对，给出正确的誊录和内容类型。"
            "两次都对的地方照抄；有出入的地方以原图印刷体为准。",
            f"【读法甲】\n{show(first)}",
            f"【读法乙】\n{show(second)}",
            *(
                [
                    "【另一识别引擎的文字】（MinerU 按版面识别，可能混入手写、漏字或把公式写乱，只作参考；"
                    "有出入处以原图印刷体为准，但它常能帮你发现两种读法里被“改正”过的字）\n" + witness.strip()[:1500]
                ]
                if witness and witness.strip()
                else []
            ),
            "只按下面的格式输出正确结果，不要解释：\n【内容类型】例题/练习题/教材正文/标题/不确定"
            "\n【选项数】原图中的选项总数/不确定/无"
            "\n【题干】\n…\n【A】…\n【B】…\n【C】…\n【D】…\n【E】…（只写原卷有的选项）",
        ]
    )


def spot_check_prompt(spots: list[dict]) -> tuple[str, list[dict]]:
    """An either/or question per disputed spot, neither side marked as ours.

    Presented as “the first transcription” versus “another engine”, the model
    kept its own reading every time in testing; asked neutrally which of two
    spellings is printed, it found the misread 需用/需要 and x²/x³.
    """
    order = []
    lines = []
    for index, spot in enumerate(spots, 1):
        # A stable, content-dependent side so neither engine is always 甲.
        reading_first = sum(map(ord, spot["before"] + spot["after"] + str(index))) % 2 == 0
        first, second = (spot["reading"], spot["mineru"]) if reading_first else (spot["mineru"], spot["reading"])
        order.append({"甲": "reading" if reading_first else "mineru", "乙": "mineru" if reading_first else "reading"})
        lines.append(f"第{index}处：…{spot['before']}＿{spot['after']}…　甲：{first}　乙：{second}")
    prompt = (
        "请只看图片中的印刷体（忽略手写和涂画），判断下面每一处空位上印的是甲还是乙。"
        "文字已去掉空格、标点和 LaTeX 写法，只比较字符本身。两种写法都可能是对的，请放大看清，"
        "不要根据常识、上下文或哪种更通顺来猜。\n"
        + "\n".join(lines)
        + "\n\n每处一行，只写序号和甲或乙，例如“1=乙”。看不清就写“1=不确定”。"
    )
    return prompt, order


def parse_spot_answers(raw: str, order: list[dict]) -> list[str | None]:
    text = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.S)
    answers: list[str | None] = [None] * len(order)
    for match in re.finditer(r"(?:第\s*)?(\d{1,2})\s*处?\s*[=＝:：]\s*(甲|乙)", text):
        index = int(match.group(1)) - 1
        if 0 <= index < len(order) and answers[index] is None:
            answers[index] = order[index][match.group(2)]
    return answers


def locate_prompt(number: int) -> str:
    return (
        "图片左侧有红绿相间的编号刻度（01、02、…），每个编号对应它右侧的一条横带。"
        f'这张图里有几道印刷题目。请找出第 {number} 题的印刷题号（"{number}."）所在的横带编号。'
        "手写的数字不算。\n只输出一行：【刻度】编号。找不到就输出：【刻度】无"
    )


LAYOUT_PLAN_PROMPT = (
    "这是一页试卷照片，可能分左右两栏。请按阅读顺序（先左栏自上而下，再右栏自上而下）"
    "列出页面上所有印刷题目，手写不算。只回位置和结构，不要抄题干、选项或答案。"
    '只输出一个 JSON 数组，每项格式 {"col": 1或2(1左2右), "section": 大题标题原文, '
    '"number": 印刷题号整数, "y": 题号上边缘在整页高度的千分比(0-1000整数)}。'
    "找不到印刷题号的题不要列。不要输出 JSON 以外的任何文字。"
)


def parse_cut_layout(raw: object) -> list[dict]:
    """Parse the layout planner's JSON; invalid rows are dropped, never guessed."""
    text = re.sub(r"think.*?</think>", "", str(raw or ""), flags=re.S)
    text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text.strip())
    text = re.sub(r"^.*?(\[|\{)", r"\1", text, count=1, flags=re.S)
    start, end = text.find("["), text.rfind("]")
    if start < 0 or end <= start:
        return []
    try:
        data = json.loads(text[start : end + 1])
    except (ValueError, TypeError):
        return []
    if isinstance(data, dict):
        data = data.get("items") or data.get("questions") or []
    if not isinstance(data, list):
        return []
    found: list[dict] = []
    seen: set[tuple[int, int, int]] = set()
    for entry in data:
        if not isinstance(entry, dict):
            continue
        try:
            col = int(entry.get("col"))
            number = int(entry.get("number"))
            y = float(entry.get("y"))
        except (TypeError, ValueError):
            continue
        if col not in (1, 2) or number <= 0 or not 0 <= y <= 1000:
            continue
        key = (col, number, round(y / 20))
        if key in seen:
            continue
        seen.add(key)
        found.append({"col": col, "number": number, "y": round(y, 1), "section": str(entry.get("section") or "")[:120]})
    return found[:200]


def plan_cut_layout(engine: Engine, image_url: str, max_tokens: int = 2500) -> list[dict]:
    """Whole page in, a small structure-only cut plan out."""
    return parse_cut_layout(chat(engine, LAYOUT_PLAN_PROMPT, [image_url], max_tokens=max_tokens))


# ---------------------------------------------------------------- 解析


def split_tags(text: str) -> dict[str, str]:
    text = re.sub(r"<think>.*?</think>", "", str(text or ""), flags=re.S)
    text = re.sub(r"^```[a-zA-Z]*\s*|\s*```$", "", text.strip())
    parts = TAG.split(text)
    result: dict[str, str] = {}
    for index in range(1, len(parts) - 1, 2):
        key = parts[index]
        value = parts[index + 1].strip().strip("*").strip()
        value = re.sub(r"^[：:]\s*", "", value).strip()
        if key not in result:
            result[key] = value
        elif key == "解析" and value:
            result[key] = f"{result[key]}\n【解析】{value}".strip()
    return result


# 读题模型写的【题型】按共用词表认（见 qtypes.TYPE_WORDS）：“计算题”“证明题”也是解答题。
TYPE_NAMES = dict(qtypes.TYPE_WORDS)
CONTENT_KIND_NAMES = {
    "例题": "example",
    "练习题": "exercise",
    "习题": "exercise",
    "题目": "exercise",
    "教材正文": "prose",
    "正文": "prose",
    "标题": "heading",
    "不确定": "unknown",
}

# 视觉模型偶尔会把纯图片选项改写成无障碍式说明。这里只处理完整包裹、带冒号的
# 明确占位说明；“如图……”“图 1”或数学区间 [a,b] 等真实印刷文字不会命中。
FIGURE_DESCRIPTION = re.compile(
    r"^\s*(?:"
    r"\[\s*(?:图|图片|图形|图示|示意图|表|表格)\s*[:：]\s*\S[\s\S]*\]|"
    r"【\s*(?:图|图片|图形|图示|示意图|表|表格)\s*[:：]\s*\S[\s\S]*】|"
    r"[（(]\s*(?:图|图片|图形|图示|示意图|表|表格)\s*[:：]\s*\S[\s\S]*[）)]"
    r")\s*[。.]?\s*$"
)

BRACKETED_FIGURE_DESCRIPTION = re.compile(
    r"(?:"
    # 同一行取到最后一个 ]，允许说明内部出现模型的不确定标记 [?]。
    r"\[\s*(?:图|图片|图形|图示|示意图|表|表格)\s*[:：][^\r\n]*\]|"
    r"【\s*(?:图|图片|图形|图示|示意图|表|表格)\s*[:：]\s*[^】]+】|"
    r"[（(]\s*(?:图|图片|图形|图示|示意图|表|表格)\s*[:：]\s*[^）)]+[）)]|"
    # 不带冒号的占位说明：“（原卷此处为配图，无印刷文字）”“（此处为图片）”“（无印刷文字）”。
    # 第 11 题 A 选项被手写的 × 盖住，裁决把它写成了这样一句，看着像读出了选项。
    r"[（(\[【]\s*(?:原卷|原题|该选项|本选项)?\s*(?:此处|这里)?\s*(?:为|是|只有|仅有|仅为)\s*"
    r"(?:配图|图片|图形|图像|示意图)\s*(?:[，,；;]\s*[^（()）\[\]【】\r\n]{0,12})?[）)\]】]|"
    r"[（(\[【]\s*(?:此处|这里)?\s*无(?:印刷)?文字\s*[）)\]】]"
    r")"
)
# 旧模型在数轴图片选项上还会省略“[图：]”，但使用非常固定的说明句式。
# 只接受包含至少三个数值/未知标记的完整“标号依次为”句，避免把“数轴上点 A
# 表示……”这类真正的印刷选项误删。
NUMBER_LINE_DESCRIPTION = re.compile(
    r"^\s*(?:一条)?数轴上(?:从左到右)?标有(?:若干个?)?点\s*[，,]?\s*标号依次为\s*"
    r"(?:\$?\s*[−-]?\s*(?:\d+(?:\.\d+)?|\[\?\])\s*\$?\s*[、，,]\s*){2,}"
    r"\$?\s*[−-]?\s*(?:\d+(?:\.\d+)?|\[\?\])\s*\$?\s*[。.]?\s*$"
)
MARKDOWN_TABLE_SEPARATOR = re.compile(r"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*$")


def is_figure_description(value: str) -> bool:
    """是否为证据充分的模型图片说明，而不是原卷上的选项文字。"""
    text = str(value or "")
    return bool(FIGURE_DESCRIPTION.fullmatch(text) or NUMBER_LINE_DESCRIPTION.fullmatch(text))


def strip_bracketed_figure_descriptions(value: str) -> tuple[str, bool]:
    """移除 AI 插入的 [图：……] 片段，保留同一字段里的真实文字。"""
    text = str(value or "")
    cleaned, count = BRACKETED_FIGURE_DESCRIPTION.subn("", text)
    cleaned = re.sub(r"[ \t]+\n", "\n", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned, bool(count)


def strip_markdown_tables(value: str) -> tuple[str, bool]:
    """移除视觉模型从原卷表格重排出的 Markdown 表；真实表格由裁图保留。"""
    lines = str(value or "").splitlines()
    kept: list[str] = []
    removed = False
    index = 0
    while index < len(lines):
        if index + 1 < len(lines) and "|" in lines[index] and MARKDOWN_TABLE_SEPARATOR.fullmatch(lines[index + 1]):
            removed = True
            index += 2
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                index += 1
            continue
        kept.append(lines[index])
        index += 1
    cleaned = re.sub(r"\n{3,}", "\n\n", "\n".join(kept)).strip()
    return cleaned, removed


_AFFIRMATIVE_UNBOXED_FIGURE = re.compile(r"^(?:有|有图|有配图|带图|含图|需要配图|存在配图)[。．.!！]?$")


def _unboxed_missing_figure(figure_text: str, figures: dict[str, str]) -> bool:
    if "缺图" in figure_text:
        return True
    if figures:
        return False
    return bool(_AFFIRMATIVE_UNBOXED_FIGURE.fullmatch(figure_text.strip()))


def parse_reading(text: str, number: int) -> dict:
    tags = split_tags(text)
    if "题干" not in tags:
        raise ValueError("缺少【题干】")
    options = {}
    figure_descriptions = []
    for key in OPTION_KEYS:
        value = fix_symbols(clean_option(tags.get(key, ""), key))
        value, described = strip_bracketed_figure_descriptions(value)
        if described:
            figure_descriptions.append(key)
        if value and value not in {"无", "…", "..."}:
            options[key] = value
    kind = qtypes.from_words(tags.get("题型", ""))
    content_kind = "unknown"
    content_kind_text = tags.get("内容类型", "")
    for word, value in CONTENT_KIND_NAMES.items():
        if word in content_kind_text:
            content_kind = value
            break
    figures: dict[str, str] = {}
    figure_text = tags.get("配图", "")
    for label, role in re.findall(r"(\d{1,2})\s*[=＝:：]\s*(题干|无关|表格|第\s*\d{1,3}\s*题|[A-HＡ-Ｈ])", figure_text):
        if role.startswith("第"):
            other = int(re.search(r"\d+", role).group(0))
            figures[label] = "stem" if other == number else f"q{other}"
        else:
            figures[label] = {"题干": "stem", "无关": "none", "表格": "table"}.get(
                role, role.translate(str.maketrans("ＡＢＣＤＥＦＧＨ", "ABCDEFGH"))
            )
    seen = re.findall(r"\d{1,2}", tags.get("题号", ""))
    stem = fix_symbols(clean_stem(tags["题干"], number))
    stem, labelled_kind = strip_type_label(stem)
    stem = stem.strip()
    if labelled_kind:
        # The paper's own “（多项选择题）” outranks the model's guess.
        kind = labelled_kind
    stem, stem_described = strip_bracketed_figure_descriptions(stem)
    if stem_described:
        figure_descriptions.append("stem")
    if options:
        # 模型偶尔把选项也写进题干末尾：从独占一行的 "A." / "（A）" / "A)" 起截掉。
        cut = re.search(r"\n\s*(?:[（(]\s*[AＡ]\s*[)）]|[AＡ]\s*[.．、:：)）])", stem)
        if cut:
            stem = stem[: cut.start()].rstrip()
    elif kind in {"single_choice", "multiple_choice", "unknown"}:
        # 另一种写法：选项全写在【题干】里（“…（ ）A. √23 B. √5 C. √26 D. √11”
        # 或小学三选题 “…（ ）\nA. …\nB. …\nC. …”），【A】–【D】为空。拆出来，否则两次识读只因写法不同而“不一致”。
        split_stem, split_options = split_inline_options(stem, allow_two=kind in {"single_choice", "multiple_choice"})
        if split_options:
            stem, options = split_stem, split_options
            if kind == "unknown" and len(options) >= 3:
                kind = "multiple_choice" if "多选" in stem else "single_choice"
    stem = drop_filled_choice(stem)
    answer = printed_answers.clean_web_solution_noise(fix_symbols(tags.get("答案", "")))
    analysis = printed_answers.clean_web_solution_noise(fix_symbols(tags.get("解析", "")))
    # 兜底：若视觉模型仍把【分析】/【解答】/【答案】混写在了题干末尾，自动剥离归位
    stripped_stem, leaked_ans, leaked_ana, leaked = printed_answers.split_printed_solution_from_stem(stem)
    if leaked:
        stem = stripped_stem
        if leaked_ans and not answer:
            answer = leaked_ans
        if leaked_ana:
            analysis = (
                f"{leaked_ana}\n{analysis}".strip()
                if analysis and leaked_ana not in analysis
                else (analysis or leaked_ana)
            )
    else:
        stem = stripped_stem
    # 菁优网选择题常只在【解答】末尾写「故选：B。」而不单列【答案】行：从印刷原文确定性提取
    if not answer and analysis:
        inferred_choice = printed_answers.extract_choice_conclusion(analysis, kind, options)
        if inferred_choice:
            answer = inferred_choice
    count_match = re.fullmatch(r"([1-8１-８])(?:\s*[个项])?", tags.get("选项数", ""))
    result: dict = {
        "stem": stem,
        "options": options,
        "option_count": int(count_match[1]) if count_match else None,
        "type": kind,
        "content_kind": content_kind,
        # 题型与内容类型同时是“未知”，是识读自己在说「我没读出来」：它会照着
        # 这种截图回一句「（无法识别图片内容）」加上“请提供清晰的题目图片”。
        # 只有 content_kind 未知是不够的——48周第 12、21 题都是 content_kind
        # 未知但题面读得好好的；两个都未知时，全库 241 张卡只命中真出问题的
        # 那一张（202510 答案版第 18 题：同一张图隔一会儿重读就对）。
        "unreadable": kind == "unknown" and content_kind == "unknown",
        "figures": figures,
        "missing_figure": _unboxed_missing_figure(figure_text, figures),
        "number_seen": int(seen[0]) if seen else None,
        "figure_descriptions": figure_descriptions,
        "unclear": "[?]" in stem or any("[?]" in v for v in options.values()),
    }
    if answer:
        result["answer"] = answer
    if analysis:
        result["analysis"] = analysis
    return result


_MULTI_HEADING = re.compile(
    r"^\s*(?:(?:={2,}|-{2,})\s*第\s*(\d{1,3})\s*题\s*(?:={2,}|-{2,})|【\s*第\s*(\d{1,3})\s*题\s*】)\s*$", re.M
)
_CONTENT_BLOCK = re.compile(r"(?m)^\s*【内容类型】")


def parse_multi_readings(text: str, fallback_number: int = 1) -> list[dict]:
    """Split one model answer into per-question readings.

    A missing heading means the model saw one question, so the whole answer is
    parsed as one card.  Once headings are present every block must parse; a
    broken block raises instead of silently dropping a question, and the caller
    falls back to the ordinary single-question read.
    """
    raw = re.sub(r"<think>.*?</think>", "", str(text or ""), flags=re.S)
    # Models sometimes wrap the whole answer in a Markdown fence; the fence
    # lines are not part of any question.
    raw = re.sub(r"^\s*```[a-zA-Z]*\s*$", "", raw, flags=re.M)
    matches = list(_MULTI_HEADING.finditer(raw))
    if not matches:
        # Some vision models omit the ``==== 第N题 ====`` heading but still
        # emit one complete ``【内容类型】…【题号】…【配图】`` block per question.
        # Without this fallback the whole answer was parsed as one card: the
        # first stem was kept and every other question silently disappeared.
        starts = [match.start() for match in _CONTENT_BLOCK.finditer(raw)]
        if len(starts) > 1:
            readings = []
            for index, start in enumerate(starts):
                end = starts[index + 1] if index + 1 < len(starts) else len(raw)
                block = raw[start:end].strip()
                if not block:
                    continue
                number = fallback_number + index
                reading = parse_reading(block, number)
                if not str(reading.get("stem") or "").strip():
                    continue
                if not isinstance(reading.get("number_seen"), int) or reading["number_seen"] <= 0:
                    reading["number_seen"] = number
                reading["raw"] = block[:6000]
                readings.append(reading)
            if len(readings) > 1:
                return readings
        reading = parse_reading(raw, fallback_number)
        reading["raw"] = raw[:6000]
        return [reading]
    readings: list[dict] = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(raw)
        block = raw[match.end() : end].strip()
        if not block:
            continue
        number = int(match.group(1) or match.group(2))
        reading = parse_reading(block, number)
        if not str(reading.get("stem") or "").strip():
            raise ValueError(f"第 {number} 题没有题干")
        if not isinstance(reading.get("number_seen"), int) or reading["number_seen"] <= 0:
            reading["number_seen"] = number
        reading["raw"] = block[:6000]
        readings.append(reading)
    if not readings:
        raise ValueError("没有按格式拆出题目")
    return readings


_FULLWIDTH_OPTION_TRANS = str.maketrans("ＡＢＣＤＥＦＧＨ", "ABCDEFGH")
_INLINE_OPT_MARKER = re.compile(
    r"(?:^|(?<=[\s)）　。．？！?!：:；;]))"
    r"(?:(?P<open>[（(])\s*(?P<l1>[A-HＡ-Ｈ])\s*[)）]|(?P<l2>[A-HＡ-Ｈ])\s*(?P<sep>[.．、:：)）]))"
)


def split_inline_options(stem: str, *, allow_two: bool = False) -> tuple[str, dict[str, str]]:
    """Split trailing choice options from a stem into ``(stem, options)``.

    Supports 3-option (A–C) and 4–8 option (A–H) choices written inline or across
    lines with ``A.`` / ``A．`` / ``A、`` / ``A:`` / ``A：`` / ``A)`` / ``A）`` /
    ``(A)`` / ``（A）``.  When ``allow_two`` is True and options start on separate
    lines, 2-option (A–B) choices are also split.  Leaves geometry prose such as
    ``点A. B两点间的距离`` and bare picture placeholders ``A. B. C. D.`` untouched.
    """
    text = str(stem or "")
    if not text:
        return text, {}
    markers = list(_INLINE_OPT_MARKER.finditer(text))
    if len(markers) < (2 if allow_two else 3):
        return text, {}

    def _marker_letter(match: re.Match[str]) -> str:
        raw = match.group("l1") or match.group("l2") or ""
        return raw.translate(_FULLWIDTH_OPTION_TRANS)

    def _marker_style(match: re.Match[str]) -> str:
        if match.group("open"):
            return "paren"
        sep = match.group("sep") or ""
        if sep in {".", "．"}:
            return "dot"
        if sep in {":", "："}:
            return "colon"
        if sep in {")", "）"}:
            return "rparen"
        return sep

    # Search from the last A marker backward so an earlier "(A)" in prose does not shadow real options.
    for start_idx in range(len(markers) - 1, -1, -1):
        first = markers[start_idx]
        if _marker_letter(first) != "A":
            continue
        if first.start() == 0:
            continue
        style = _marker_style(first)
        chain: list[tuple[str, re.Match[str]]] = [("A", first)]
        next_expected_idx = 1
        for candidate in markers[start_idx + 1 :]:
            if next_expected_idx >= len(OPTION_KEYS):
                break
            letter = _marker_letter(candidate)
            expected = OPTION_KEYS[next_expected_idx]
            if letter != expected:
                continue
            # Non-A options must be preceded by whitespace so prose like "点B." never splits mid-option.
            prev_char = text[candidate.start() - 1]
            if not (prev_char.isspace() or prev_char == "\u3000"):
                continue
            cand_style = _marker_style(candidate)
            if cand_style != style and not (cand_style in {"dot", "、"} and style in {"dot", "、"}):
                continue
            chain.append((letter, candidate))
            next_expected_idx += 1

        min_needed = 3
        if allow_two and len(chain) == 2:
            # For 2-option splits, require both A and B to start their own lines.
            a_pos = chain[0][1].start()
            b_pos = chain[1][1].start()
            if "\n" in text[max(0, a_pos - 4) : a_pos] and "\n" in text[max(0, b_pos - 4) : b_pos]:
                min_needed = 2
        if len(chain) < min_needed:
            continue

        options: dict[str, str] = {}
        valid = True
        for idx, (letter, match) in enumerate(chain):
            val_start = match.end()
            val_end = chain[idx + 1][1].start() if idx + 1 < len(chain) else len(text)
            value = fix_symbols(text[val_start:val_end].strip())
            if not value:
                valid = False
                break
            options[letter] = value
        if not valid:
            continue
        new_stem = text[: first.start()].rstrip()
        if not new_stem:
            continue
        return new_stem, options

    return text, {}


FILLED_CHOICE = re.compile(r"(?<=[\u4e00-\u9fff\s，,。：:$=＝])([（(])\s*[A-HＡ-Ｈ]{1,8}\s*([)）])(?=\s*[。．.]?\s*$)")


def drop_filled_choice(stem: str) -> str:
    """题干末尾括号里的选项字母一定是学生手写的答案（印刷卷只会是空括号），清成空括号。

    只处理位于题干末尾、前面是汉字或标点的括号，所以 P(A) 这类数学记号不受影响。
    """
    return FILLED_CHOICE.sub(lambda m: "（　）" if m.group(1) == "（" else "(　)", stem)


def parse_band(text: str) -> int | None:
    tags = split_tags(text)
    match = re.search(r"\d{1,2}", tags.get("刻度", text))
    return int(match.group(0)) if match else None


# ---------------------------------------------------------------- 接口调用


def _minimax_url() -> str:
    raw = os.environ.get("MINIMAX_BASE_URL", "").strip() or MINIMAX_DEFAULT_URL
    parts = urlsplit(raw)
    if parts.scheme != "https" or parts.hostname not in MINIMAX_HOSTS:
        raise ReaderError("MiniMax 接口地址必须是官方 HTTPS 域名")
    return f"https://{parts.hostname}/v1/chat/completions"


def _post(url: str, key: str, payload: dict, timeout=(10, 150)) -> requests.Response:
    response = None
    for attempt in range(len(BACKOFF) + 1):
        _check_request()
        try:
            with _http_slot():
                limits = _REQUEST_LIMITS.get()
                actual_timeout = timeout
                if limits is not None and not limits.get("cancel_only"):
                    remaining = max(0.1, limits["deadline"] - time.monotonic())
                    actual_timeout = (min(timeout[0], remaining), min(timeout[1], remaining, 30))
                response = requests.post(
                    url,
                    json=payload,
                    timeout=actual_timeout,
                    allow_redirects=False,
                    headers={
                        "Authorization": f"Bearer {key}",
                        "Content-Type": "application/json",
                        **provider_catalog.request_headers(url),
                    },
                )
        except (
            requests.Timeout,
            requests.ConnectionError,
            requests.exceptions.ChunkedEncodingError,
            requests.exceptions.ContentDecodingError,
        ):
            if attempt == len(BACKOFF):
                raise ReaderUnavailable("连接模型服务超时或中断") from None
            _reader_pause(BACKOFF[attempt] * (0.8 + 0.4 * random.random()))
            continue
        # 429 belongs to one account, not the whole provider.  Return it at
        # once so ``chat`` can cool down that account and lease another one.
        _check_request()
        if response.status_code not in SERVER_RETRYABLE or attempt == len(BACKOFF):
            return response
        _reader_pause(BACKOFF[attempt] * (0.8 + 0.4 * random.random()))
    return response


def _retry_after_seconds(value: object, *, fallback: float | None = None) -> float:
    """Return a bounded rate-limit delay without ever reflecting header text.

    MiniMax currently sends delta seconds.  Invalid, missing, or deliberately
    huge values fall back to the caller's bounded exponential delay.
    """

    text = value.strip() if isinstance(value, str) else ""
    if not re.fullmatch(r"[0-9]{1,4}(?:\.[0-9]{1,2})?", text):
        return BACKOFF[-1] if fallback is None else min(60.0, max(0.0, float(fallback)))
    return min(60.0, float(text))


TOKEN_PLAN_EXHAUSTED_CODE = re.compile(r"\(2056\)\s*$")
TOKEN_PLAN_EXHAUSTED_MESSAGE = "MiniMax Token Plan 额度已用尽；补充额度后点“重试”即可续跑"


def _minimax_token_plan_exhausted(response: requests.Response) -> bool:
    """Recognise MiniMax's structured, non-transient Token Plan exhaustion.

    MiniMax currently returns HTTP 429 with ``type=error`` and a nested
    ``rate_limit_error``.  Its numeric code is present only as the final token
    in the message.  Match that code only after validating the surrounding
    structure, and never return or log the provider message itself.
    """

    if response.status_code != 429 or len(response.content) > 64_000:
        return False
    try:
        payload = response.json()
    except (ValueError, TypeError):
        return False
    if not isinstance(payload, dict) or payload.get("type") != "error":
        return False
    error = payload.get("error")
    if not isinstance(error, dict):
        return False
    if str(error.get("http_code", "")).strip() != "429" or error.get("type") != "rate_limit_error":
        return False
    message = error.get("message")
    return isinstance(message, str) and TOKEN_PLAN_EXHAUSTED_CODE.search(message) is not None


def _hedge_after() -> float:
    """Seconds before a straggling request gets a duplicate (0 disables)."""
    try:
        value = float(os.environ.get("QB_HEDGE_AFTER", "18"))
    except (TypeError, ValueError):
        value = 18.0
    return value if value > 0 else 0.0


_HEDGE_EXECUTOR = ThreadPoolExecutor(max_workers=64, thread_name_prefix="qb-reader")


# The engine that actually answered the last ``chat`` in this context (a
# fallback service may have stood in for the chosen one).
_ANSWERED_BY: contextvars.ContextVar[Engine | None] = contextvars.ContextVar("qb_answered_by", default=None)


def answered_by(default: Engine) -> Engine:
    return _ANSWERED_BY.get() or default


def _fallback_enabled() -> bool:
    if os.environ.get("QB_PROVIDER_FALLBACK", "1").strip() == "0":
        return False
    if features.enabled("ai_auto_route"):
        return True
    return not _SELECTED_SERVICES_ONLY.get()


def fallback_engines(engine: Engine) -> list[Engine]:
    """Other services with a key, in provider_catalog.CHECKER_ORDER."""
    return [
        Engine(provider, provider_model(provider))
        for provider in provider_catalog.CHECKER_ORDER
        if provider != engine.provider and configured(provider)
    ]


def _model_replacement(engine: Engine) -> Engine | None:
    """只对目录明确登记为已下架的模型做同服务自愈，不猜用户写错的模型 ID。"""
    target = provider_catalog.migration_target(engine.provider, engine.model, purpose="reading")
    if not target or target == engine.model or not provider_catalog.is_valid_model_id(target):
        return None
    return Engine(engine.provider, target)


def _chat_once_healing(
    engine: Engine, prompt: str, image_urls: list[str], max_tokens: int = 3000
) -> tuple[str, Engine]:
    try:
        return _chat_once(engine, prompt, image_urls, max_tokens), engine
    except ReaderModelUnavailable:
        replacement = _model_replacement(engine)
        if replacement is None:
            raise
        return _chat_once(replacement, prompt, image_urls, max_tokens), replacement


def _chat_hedged_healing(
    engine: Engine, prompt: str, image_urls: list[str], max_tokens: int = 3000
) -> tuple[str, Engine]:
    try:
        return _chat_hedged(engine, prompt, image_urls, max_tokens), engine
    except ReaderModelUnavailable:
        replacement = _model_replacement(engine)
        if replacement is None:
            raise
        return _chat_hedged(replacement, prompt, image_urls, max_tokens), replacement


def chat(engine: Engine, prompt: str, image_urls: list[str], max_tokens: int = 3000) -> str:
    """One model answer.  When the service is unavailable (persistent rate
    limits, an outage, a used-up free quota, no working key), the other
    configured services answer instead, so a free tier running dry does not
    turn the rest of the paper red.  A content error (HTTP 400…) is not retried
    elsewhere.  ``QB_PROVIDER_FALLBACK=0`` turns this off."""
    _ANSWERED_BY.set(None)
    limits = _REQUEST_LIMITS.get()
    if limits is not None and not limits.get("cancel_only"):
        # A person chose this reader for one small crop. Neither duplicate
        # hedges nor another configured/paid service are implicitly authorised.
        _check_request()
        text, used = _chat_once_healing(engine, prompt, image_urls, max_tokens)
        _check_request()
        _ANSWERED_BY.set(used)
        return text
    if not _fallback_enabled():
        text, used = _chat_hedged_healing(engine, prompt, image_urls, max_tokens)
        _ANSWERED_BY.set(used)
        return text
    # A service that just failed rests a few minutes (account_pool.rest_provider)
    # and is not asked meanwhile: the rest of the paper goes to another service,
    # or, when there is none (only 魔搭, its free quota used up), fails at once
    # so the card starts as MinerU's draft instead of sitting through retries.
    candidates = [engine, *fallback_engines(engine)]
    errors: dict[str, ReaderUnavailable] = {}
    for candidate in candidates:
        if provider_resting(candidate.provider) and candidate.provider in _REST_ERRORS:
            last = _REST_ERRORS[candidate.provider]
            errors[candidate.provider] = type(last)(str(last))
            continue
        try:
            text, used = _chat_hedged_healing(candidate, prompt, image_urls, max_tokens)
        except ReaderUnavailable as error:
            errors[candidate.provider] = error
            _REST_ERRORS[candidate.provider] = error
            rest_provider(candidate.provider)
            continue
        provider_answered(used.provider)
        _ANSWERED_BY.set(used)
        return text
    # Nobody could answer: report the asked service's reason (a used-up
    # MiniMax plan pauses the paper, see pipeline).
    raise errors.get(engine.provider) or next(iter(errors.values()))


# Why each resting service last failed, so a skipped call reports the same.
_REST_ERRORS: dict[str, ReaderUnavailable] = {}


def _chat_hedged(engine: Engine, prompt: str, image_urls: list[str], max_tokens: int = 3000) -> str:
    """One model answer, with a duplicate request for rare stragglers.

    Measured on MiniMax: median 4.3 s, p90 ~8 s, but about one call in thirty
    stalls for 40–65 s while producing ~100 tokens, and a single straggler
    holds up the whole paper.  After ``QB_HEDGE_AFTER`` seconds a second,
    identical request is sent and whichever answers first is used.  At
    temperature 0 both answers are equivalent, so this changes latency only.
    """
    delay = _hedge_after() if _SPECULATIVE_DUPLICATES.get() else 0
    if not delay:
        return _chat_once(engine, prompt, image_urls, max_tokens)
    started = threading.Event()
    first = _HEDGE_EXECUTOR.submit(
        contextvars.copy_context().run, _chat_once, engine, prompt, image_urls, max_tokens, started
    )
    # The clock starts when the request is on the wire.  Counting the time it
    # waited for a free account slot duplicated requests that were merely
    # queued; the duplicates took the slots, and a 30-page book ran with 20
    # requests waiting behind one.
    while not started.wait(0.5):
        if first.done():
            return first.result()
    try:
        return first.result(timeout=delay)
    except FutureTimeout:
        pass
    if not _has_spare_slot(engine):
        return first.result()
    second = _HEDGE_EXECUTOR.submit(contextvars.copy_context().run, _chat_once, engine, prompt, image_urls, max_tokens)
    pending = {first, second}
    failure: BaseException | None = None
    while pending:
        done, pending = wait(pending, return_when=FIRST_COMPLETED)
        for future in done:
            error = future.exception()
            if error is None:
                return future.result()
            failure = failure or error
    assert failure is not None
    raise failure


def _request(engine: Engine, messages: list[dict], max_tokens: int) -> tuple[str, dict, tuple[str, ...]]:
    """(URL, payload, optional payload keys) for one service.

    Every service is asked for plain, deterministic answers without a
    reasoning phase: thinking roughly triples the time and the free quota a
    transcription takes, and it does not make the copy more faithful.
    """
    base = {"model": engine.model, "messages": messages, "stream": False}
    if engine.provider == "minimax":
        return (
            _minimax_url(),
            {
                **base,
                "temperature": 0,
                "thinking": {"type": "disabled"},
                "reasoning_split": True,
                "max_completion_tokens": max_tokens,
            },
            (),
        )
    if engine.provider == "modelscope":
        return (
            MODELSCOPE_URL,
            {**base, "temperature": 0, "max_tokens": max_tokens, "enable_thinking": False},
            ("enable_thinking",),
        )
    if engine.provider == "nvidia":
        return (
            NVIDIA_URL,
            {**base, "temperature": 0, "max_tokens": max_tokens, "chat_template_kwargs": {"enable_thinking": False}},
            ("chat_template_kwargs",),
        )
    if engine.provider == "gemini":
        return (
            GEMINI_URL,
            {**base, "temperature": 0, "max_tokens": max_tokens, "reasoning_effort": "none"},
            ("reasoning_effort",),
        )
    if engine.provider == "zhipu":
        return (
            ZHIPU_URL,
            {**base, "temperature": 0, "max_tokens": max_tokens, "thinking": {"type": "disabled"}},
            ("thinking",),
        )
    if engine.provider == "opencode_go":
        # OpenCode Go 是聚合网关：DeepSeek 等模型默认带思考，誊录只要正文。
        return (
            OPENCODE_GO_URL,
            {**base, "temperature": 0, "max_tokens": max_tokens, "reasoning_effort": "none"},
            ("reasoning_effort",),
        )
    return SILICONFLOW_URL, {**base, "temperature": 0, "max_tokens": max_tokens}, ()


_OUTPUT_LIMITS: dict[tuple[str, str], int] = {}
_OUTPUT_LIMIT = re.compile(r"max_(?:completion_)?tokens[^\[\]]{0,40}\[\s*\d+\s*,\s*(\d+)\s*\]", re.I)


def _output_limit(response) -> int | None:
    """The largest max_tokens a service accepts, when its 400 says so
    (e.g. “max_tokens参数非法：限制数值范围[1,1024]”)."""
    try:
        text = response.text[:2000]
    except (AttributeError, TypeError, ValueError):
        return None
    match = _OUTPUT_LIMIT.search(text or "")
    return int(match.group(1)) if match and int(match.group(1)) > 0 else None


def _max_tokens(payload: dict) -> int:
    return int(payload.get("max_tokens") or payload.get("max_completion_tokens") or 0)


def _with_max_tokens(payload: dict, limit: int) -> dict:
    key = "max_completion_tokens" if "max_completion_tokens" in payload else "max_tokens"
    return {**payload, key: min(_max_tokens(payload) or limit, limit)}


def _has_spare_slot(engine: Engine) -> bool:
    try:
        return account_pool(engine.provider).spare > 0
    except AccountPoolError:
        return False


def _chat_once(
    engine: Engine, prompt: str, image_urls: list[str], max_tokens: int = 3000, started: threading.Event | None = None
) -> str:
    content = [{"type": "text", "text": prompt}] + [
        {"type": "image_url", "image_url": {"url": url}} for url in image_urls
    ]
    messages = [{"role": "user", "content": content}]
    name = engine.vendor
    url, payload, optional = _request(engine, messages, max_tokens)
    if (known := _OUTPUT_LIMITS.get((engine.provider, engine.model))) is not None:
        payload = _with_max_tokens(payload, known)
    # Free services change their parameters often.  When one answers HTTP 400,
    # retry without the optional switches.
    variants = [payload]
    if optional:
        variants.append({key: value for key, value in payload.items() if key not in optional})
    variant = 0
    rounds = RATE_LIMIT_ROUNDS if _fallback_enabled() and fallback_engines(engine) else PATIENT_RATE_LIMIT_ROUNDS
    try:
        pool = account_pool(engine.provider)
    except AccountPoolError as exc:
        raise ReaderUnavailable(str(exc)) from None
    response = None
    attempted: set[int] = set()
    plan_exhausted_slots: set[int] = set()
    rate_limit_round = 0
    round_had_rate_limit = False
    rate_limit_exhausted = False
    while True:
        try:
            _check_request()
            with pool.lease(
                exclude=attempted, **({"cancel": _request_cancelled} if _REQUEST_LIMITS.get() is not None else {})
            ) as lease:
                if started is not None:
                    started.set()
                response = _post(url, lease.secret, variants[variant])
                if (
                    response.status_code == 400
                    and (limit := _output_limit(response)) is not None
                    and limit < _max_tokens(variants[variant])
                ):
                    # Some free models answer at most 1024 tokens.  Remembered,
                    # so the next question does not pay for the same refusal.
                    _OUTPUT_LIMITS[(engine.provider, engine.model)] = limit
                    variants = [_with_max_tokens(item, limit) for item in variants]
                    continue
                if response.status_code == 400 and variant < len(variants) - 1:
                    variant += 1
                    continue
                if response.status_code in (401, 403):
                    attempted.add(lease.slot)
                    lease.disable()
                    continue
                if response.status_code == 429:
                    if engine.provider == "minimax" and _minimax_token_plan_exhausted(response):
                        # This account's plan cannot recover after a short
                        # cooldown.  Disable it, but still try every other pool
                        # account before escalating to a task-wide pause.
                        attempted.add(lease.slot)
                        plan_exhausted_slots.add(lease.slot)
                        lease.disable("quota")
                        continue
                    attempted.add(lease.slot)
                    retry_after = response.headers.get("Retry-After", "")
                    fallback = BACKOFF[min(rate_limit_round, len(BACKOFF) - 1)]
                    lease.cooldown(_retry_after_seconds(retry_after, fallback=fallback))
                    round_had_rate_limit = True
                    continue
                break
        except AccountPoolCancelled:
            raise ReaderRequestStopped("本次框选识读等待超时或已取消；原题未修改") from None
        except AccountPoolError:
            if (
                pool.quota_exhausted
                or (plan_exhausted_slots and pool.enabled_size == 0)
                or len(plan_exhausted_slots) >= pool.size
            ):
                raise ReaderQuotaExhausted(TOKEN_PLAN_EXHAUSTED_MESSAGE) from None
            # A round tries every enabled account once, so a second account is
            # still an immediate failover.  Only after the whole pool reports
            # 429 do we clear the exclusions and let AccountPool wait for the
            # earliest account cooldown.  The lease is already released by the
            # context manager, and AccountPool's exclusive in_use flag means a
            # single-key pool cannot wake a herd of concurrent HTTP requests.
            if round_had_rate_limit and pool.enabled_size > 0:
                rate_limit_round += 1
                if rate_limit_round >= rounds:
                    rate_limit_exhausted = True
                    break
                attempted.clear()
                round_had_rate_limit = False
                continue
            break
    if response is None or response.status_code in (401, 403):
        raise ReaderUnavailable(f"{name} 账号池中没有可用密钥")
    if rate_limit_exhausted:
        raise ReaderUnavailable(f"{name} 接口持续限流，已自动等待并重试")
    if response.status_code >= 500:
        raise ReaderUnavailable(f"{name} 接口返回 HTTP {response.status_code}")
    if response.status_code != 200:
        detail = library_ai_settings._upstream_error_detail(response)
        if _is_model_not_found(response.status_code, detail):
            raise ReaderModelUnavailable(
                f"{name} 模型「{engine.model}」在该渠道不可用：模型 ID 不存在或已下线，"
                f"请回到模型配置从推荐模型列表重选（HTTP {response.status_code}"
                + (f"，{detail}" if detail else "")
                + "）。"
            )
        reason = f"，{detail}" if detail else ""
        raise ReaderError(f"{name} 接口返回 HTTP {response.status_code}{reason}")
    if len(response.content) > MAX_RESPONSE_BYTES:
        raise ReaderError(f"{name} 返回内容过大")
    try:
        data = response.json()
        choice = data["choices"][0]
        text = choice["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError):
        raise ReaderError(f"{name} 返回格式不正确") from None
    if isinstance(text, list):  # some services answer in content parts
        text = "".join(part.get("text", "") for part in text if isinstance(part, dict))
    if not isinstance(text, str) or not text.strip():
        raise ReaderError(f"{name} 没有返回内容")
    if choice.get("finish_reason") == "length":
        raise ReaderError(f"{name} 返回内容被截断")
    return text


def read_question(
    engine: Engine,
    image_url: str,
    number: int,
    with_figures: bool,
    source_kind: str = "unknown",
    *,
    has_candidate_boxes: bool = True,
) -> dict:
    prompt = transcribe_prompt(number, with_figures, source_kind, has_candidate_boxes=has_candidate_boxes)
    last_error = ""
    for attempt in range(2):
        raw = chat(
            engine,
            prompt if not last_error else prompt + f"\n\n（上次输出不合格式：{last_error}。请严格按格式重写。）",
            [image_url],
        )
        try:
            reading = parse_reading(raw, number)
        except ValueError as error:
            last_error = str(error)
            continue
        if reading["unreadable"] and attempt == 0:
            # 识读偶尔对着完全正常的截图回一句「（无法识别图片内容）」（202510
            # 答案版第 18 题）。这张图本身没问题：把它原样重发一次，两次都读对
            # 了，范围里 1857 字的印刷正文一字不差。所以重发一次比标黄管用，
            # 而且只在它自己说「读不出来」时才重发，正常题不多花调用。
            last_error = "没能读出这道题的内容，只回了「无法识别」之类的话"
            continue
        reading["engine"] = answered_by(engine).label
        reading["raw"] = raw[:6000]
        # 留下来是为了日后能查「重试到底有没有触发」：真卷上重跑一次，分不清
        # 是重发救回来的还是它这次自己读对了，没有这个标记就只能靠猜。
        if attempt:
            reading["retried_after_refusal"] = True
        return reading
    raise ReaderError(f"{engine.label} 两次输出都不合格式")


def recheck_prompt(number: int) -> str:
    """An independent close read of one enlarged card, with no first draft shown.

    The normal prompt is reused for the transcription rules and output shape;
    the extra paragraph explains why the image is larger and tells the model
    not to "help" by copying a remembered or expected question.
    """
    return "\n\n".join(
        [
            TRANSCRIBE_RULES,
            "这是一次独立复核：原图已按本题范围裁出并放大。不要参考任何已有的识读结果，也不要为了迎合显示编号而补写题号；"
            "逐字核对小号印刷体、上下标、分数线和选项中容易混淆的字。看不清的仍写 [?]，不要猜。",
            re.sub(r"\n?【配图】[^\n]*", "", OUTPUT_FORMAT),
            f"本图显示编号为 {number}，仅作兜底。请按原图独立判断题目性质，不要虚构印刷题号。",
        ]
    )


def recheck_question(engine: Engine, image_url: str, number: int) -> dict:
    """Read an enlarged card once for a doubtful card.

    This is evidence, not a replacement decision: the caller compares it with
    the first reading and MinerU's witness before anything is written back.
    """
    prompt = recheck_prompt(number)
    last_error = ""
    for attempt in range(2):
        raw = chat(
            engine,
            prompt if not last_error else prompt + f"\n\n（上次输出不合格式：{last_error}。请严格按格式重写。）",
            [image_url],
            # A full primary-school page can hold 20+ questions and each reading
            # includes the stem and every option.  6000 tokens truncated MiniMax
            # on a two-page spread; the caller then fell back to a single card.
            max_tokens=12000,
        )
        try:
            reading = parse_reading(raw, number)
        except ValueError as error:
            last_error = str(error)
            continue
        if reading["unreadable"] and attempt == 0:
            last_error = "没能读出这道题的内容，只回了「无法识别」之类的话"
            continue
        reading["engine"] = answered_by(engine).label
        reading["raw"] = raw[:6000]
        reading["recheck"] = True
        return reading
    raise ReaderError(f"{engine.label} 两次输出都不合格式")


def read_multi_question(
    engine: Engine,
    image_url: str,
    with_figures: bool,
    source_kind: str = "unknown",
    fallback_number: int = 1,
    *,
    has_candidate_boxes: bool = False,
    force_multi: bool = False,
) -> list[dict]:
    """Read a whole screenshot once and return every independent question.

    One request, one image.  The model is asked to number the questions itself;
    a single-question screenshot returns a one-item list and follows the same
    path as before.  ``force_multi`` is used only for a deliberate retry after
    the first answer collapsed a known multi-question image into one block.
    """
    prompt = multi_transcribe_prompt(
        fallback_number, with_figures, source_kind, has_candidate_boxes=has_candidate_boxes
    )
    if force_multi:
        prompt += (
            "\n\n这张图已经确认包含多道互相独立的题目。"
            "请务必让每一道完整题目单独成段，以“==== 第N题 ====”开头；不要把两道题合成一段。"
        )
    last_error = ""
    for attempt in range(2):
        raw = chat(
            engine,
            prompt if not last_error else prompt + f"\n\n（上次输出不合格式：{last_error}。请严格按格式重写。）",
            [image_url],
            max_tokens=12000,
        )
        try:
            readings = parse_multi_readings(raw, fallback_number)
        except ValueError as error:
            last_error = str(error)
            continue
        if any(reading.get("unreadable") for reading in readings) and attempt == 0:
            # Same rare refusal as read_question: the image is fine, the model
            # answered “无法识别”.  One resend is cheaper than a yellow card.
            last_error = "有一道题只回了「无法识别」之类的话"
            continue
        label = answered_by(engine).label
        for reading in readings:
            reading["engine"] = label
            if not isinstance(reading.get("raw"), str) or not reading["raw"]:
                reading["raw"] = raw[:6000]
        return readings
    raise ReaderError(f"{engine.label} 两次都没有按多题格式输出")


SPREAD_CUTS_PROMPT = """这是一张试卷图片。请判断它是不是横向跨了两页（A3 双页、两栏，或两页拼在一张图里）。
如果是，只回答两个 0 到 1000 的整数，用逗号分隔：左切,右切。
左切 = 裁左边这页时的右边界：要包含左边所有题目，可以多带一点右边页边，但不要把右边整道题带进来。
右切 = 裁右边这页时的左边界：要包含右边所有题目，可以多带一点左边页边，但不要把左边整道题带进来。
左切应当大于右切，两条线之间允许少量重叠；只有一页、一栏或看不出中缝时，只回答 0,0。
不要解释，不要输出单位、百分号或其他文字。"""


def locate_spread_cuts(engine: Engine, image_url: str) -> tuple[float, float] | None:
    """Ask the vision model for the two crop boundaries of a two-page spread.

    The answer is only a hint.  The caller still checks that each boundary sits
    in a blank/near-blank corridor and that the overlap is not absurdly wide;
    ``None`` means “not a spread” or an answer that cannot be trusted.
    """
    raw = chat(engine, SPREAD_CUTS_PROMPT, [image_url], max_tokens=30)
    numbers = re.findall(r"(?<!\d)(\d{1,4})(?!\d)", raw)
    if len(numbers) < 2:
        return None
    left, right = int(numbers[0]), int(numbers[1])
    if left == 0 and right == 0:
        return None
    if not (200 <= left <= 800 and 200 <= right <= 800):
        return None
    if left <= right:
        return None
    return float(left), float(right)


# 一道题读不出文字时，先问清楚这块范围里到底有没有印刷出来的内容。
# 判据和「插图是不是整幅手写」那道闸门用同一把尺子：只要有一个印刷出来的元素
# 就算「有」—— 印刷题里混着学生的手写批注时，誊录仍然只取印刷体。这条不能松：
# 一旦让模型去读手写，印在纸上的那道题反而读不成（老师 2026-10-28 的原话：
# 「印刷题目有时候会混杂着大量的手写，如果他真的能把手写看出来，那题目基本上
# 就没法看了」）。
PRINTED_TEXT_PROMPT = """这块范围里有没有印刷出来的内容？
判断标准很硬：只要有任何一个印刷出来的元素——印上去的字、字母、数字、线条、标注、表格边框、书页照片——就算「有」，哪怕上面还压着学生用铅笔写的字、辅助线和批注。
整块从头到尾都是手写板书、草稿、涂画，才算「没有」。
截图软件的工具栏、按钮、页码这类界面上的东西不是题目内容，也算「没有」。

只回答「有」或「没有」。不要解释。"""


def _parse_printed_yes_no(raw: str) -> bool | None:
    raw = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.S).strip()
    first = raw.split("\n")[0].strip() if raw else ""
    if not first:
        return None
    if re.search(r"没有|无印刷|不存在|全是手写|^无$", first):
        return False
    if "有" in first:
        return True
    return None


def has_printed_text(engine: Engine, image_url: str) -> bool | None:
    """这块范围里有没有印刷出来的内容；``None`` 是没判出来。

    判不出来时不能往「手写」那边倒：猜错一次，印刷题就会被说成手写题，
    老师照着提示去手写誊录，反而把一道本来读得出来的题弄坏。
    """
    return _parse_printed_yes_no(chat(engine, PRINTED_TEXT_PROMPT, [image_url], max_tokens=20))


FIGURE_PRINTED_INK_PROMPT = """这是一张单独裁出来的候选配图（图外没有任何程序边框）。请判断这张图里有没有一笔印刷出来的内容？
判断标准很硬：只要有任何一个印刷出来的元素——印刷线条、几何图形、坐标轴、刻度、印刷字母 A B C D、印刷数字、表格边框、照片——就算「有」，哪怕上面还压着学生用铅笔写的字、辅助线或答案。
整张图从头到尾都是学生手写算式、草稿、涂画、划线，一笔印刷内容都没有，才算「没有」。

只回答「有」或「没有」。不要解释。"""


def figure_has_printed_ink(engine: Engine, image_url: str) -> bool | None:
    """单张干净裁图里是否至少有一笔印刷内容；``None`` 表示无法判断。"""
    return _parse_printed_yes_no(chat(engine, FIGURE_PRINTED_INK_PROMPT, [image_url], max_tokens=20))


def classify_candidate_ink_prompt(count: int) -> str:
    """批量逐张区分印刷图、手写草稿与非配图界面/黑边；不带题干文字，避免把草稿带偏。"""
    return (
        f"下面是从同一道题范围内裁下来的 {count} 张候选图。每张图上方灰白标题条里的「图 1」「图 2」等是程序标注，不算图片内容。\n"
        "请逐张只看图片本身，判断它是「印刷」「手写」「非配图」还是「不确定」：\n"
        "- 印刷：包含任何正式印刷或电子课件绘制的几何图、阴影/着色面积图、函数图象、数轴、刻度、坐标网格、印刷字母或数字、表格边框、照片等。"
        "黑板、深色护眼模式或视频截图里的白色/彩色几何图、坐标系与函数图也属于「印刷」；"
        "印刷图上被学生用铅笔/红笔写了答案、画了辅助线或批注，仍然算「印刷」。\n"
        "- 手写：整张图都是学生手写算式、演算草稿、涂画或随手画的草图，一笔印刷内容都没有。\n"
        "- 非配图：手机状态栏、相册黑边、播放/下载/关闭按钮栏、软件界面控件、纯黑或深色遮罩色块等明显不属于试题插图的元素。\n"
        "- 不确定：图太糊、过小或实在看不清。\n\n"
        "请逐张输出编号和结论，每张一行，只用下面格式：\n"
        "1=印刷\n"
        "2=手写\n"
        "3=非配图\n"
        "4=不确定\n"
        "不要解释。"
    )


_INK_VERDICT_MAP = {"印刷": "printed", "手写": "handwritten", "非配图": "non_figure", "不确定": "uncertain"}


def parse_candidate_ink(raw: str, count: int) -> dict[int, str] | None:
    """解析批量墨迹分类输出；缺失或互相矛盾的编号安全落为 ``uncertain``。"""
    if count < 1:
        return None
    text = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.S)
    text = re.sub(r"^\s*```[a-zA-Z]*\s*|\s*```\s*$", "", text.strip(), flags=re.M)
    parsed: dict[int, str] = {}
    for num_text, label_text in re.findall(
        r"(?:图\s*)?(\d{1,2})\s*[=＝:：]\s*(印刷|手写|非配图|不确定)(?![\u4e00-\u9fffA-Za-z0-9])", text
    ):
        index = int(num_text)
        if not 1 <= index <= count:
            continue
        verdict = _INK_VERDICT_MAP[label_text]
        if index in parsed and parsed[index] != verdict:
            parsed[index] = "uncertain"
        else:
            parsed.setdefault(index, verdict)
    if not parsed:
        return None
    return {index: parsed.get(index, "uncertain") for index in range(1, count + 1)}


def classify_candidate_ink(engine: Engine, image_url: str, count: int) -> dict[int, str] | None:
    """对一批最多 4 张候选图做逐张墨迹分类；``None`` 表示答复不可解析。"""
    if count < 1:
        return None
    raw = chat(engine, classify_candidate_ink_prompt(count), [image_url], max_tokens=200)
    return parse_candidate_ink(raw, count)


HANDWRITING_RULES = """你是数学资料誊录员。这块内容整块都是手写的（老师写在纸上或白板上、板书、草稿、拍照），没有印刷文字。请把上面的手写内容誊录成文字：
- 手写的题目、条件、选项、算式都誊录下来；数学式用 LaTeX，行内公式用 $...$ 包住；中文照原样。
- 图里手画的示意图（几何图、函数图象、坐标系、数轴、表格）不要改写成文字说明；如果它被蓝框编号标出了，在【配图】里写「编号=题干」。
- 看不清、拿不准的字写成 [?]，不要猜、不要补。
- 题号不要写进题干；小问 (1)(2)… 各起一行。
- 【题型】按作答形式判断：有选项标单选题/多选题；含明确填空位（横线 ____、空括号（ ））才标填空题；要求判断对错标判断题；没有选项也没有填空位、直接求值/计算/化简/证明/解方程的题目（即使只有一句话）标解答题。
- 【选项数】按原图数本题实际选项，纯图选项也计数。总数无法确认写“不确定”，非选择题写“无”。
- 逐字照抄：老师写错的地方也照抄，不要改正。"""

HANDWRITING_FORMAT = """只按下面的格式输出，不要输出别的内容：
【内容类型】手写
【题号】手写题号（没有就留空）
【题型】单选题/多选题/填空题/判断题/解答题
【选项数】原图中的选项总数/不确定/无
【题干】
题干文字
【A】…
【B】…
【C】…
【D】…
【E】…（原卷没有 E 选项就不写这一行）
【配图】…"""


def handwriting_prompt(number: int, with_figures: bool = True) -> str:
    parts = [
        HANDWRITING_RULES,
        HANDWRITING_FORMAT if with_figures else re.sub(r"\n?【配图】[^\n]*", "", HANDWRITING_FORMAT),
    ]
    parts.append(f"候选显示编号为 {number}。这是程序切出的候选范围；不要为了迎合编号而虚构题号或题目性质。")
    return "\n\n".join(parts)


def read_handwritten(engine: Engine, image_url: str, number: int, with_figures: bool = True) -> dict:
    """誊录一整块手写内容。读不出正文就算失败，不留半截。"""
    raw = chat(engine, handwriting_prompt(number, with_figures), [image_url])
    try:
        reading = parse_reading(raw, number)
    except ValueError as error:
        raise ReaderError(f"{engine.label} 誊录输出不合格式：{error}") from None
    stem = str(reading.get("stem") or "").strip()
    if not stem or "无法识别" in stem or "无法读取" in stem:
        raise ReaderError(f"{engine.label} 誊录结果里没有正文")
    # 誊出来的是手写，不是「认输了」；题型没写出来也只是手写没标题型，
    # 不该按「识读交了白卷」处理。
    reading["unreadable"] = False
    reading["engine"] = answered_by(engine).label
    reading["raw"] = raw[:6000]
    reading["handwritten"] = True
    return reading


def arbitrate(engine: Engine, image_url: str, number: int, first: dict, second: dict, witness: str = "") -> dict:
    raw = chat(engine, arbiter_prompt(number, first, second, witness), [image_url])
    try:
        reading = parse_reading(raw, number)
    except ValueError as error:
        # read_card treats ReaderError as a recoverable arbitration failure:
        # keep the primary reading and leave the card yellow for review.  A
        # raw parser ValueError would otherwise escape the per-card policy and
        # incorrectly turn the whole card red in the worker's outer guard.
        raise ReaderError(f"{engine.label} 裁决输出不合格式：{error}") from None
    reading["engine"] = answered_by(engine).label
    reading["raw"] = raw[:6000]
    return reading


def spot_check(engine: Engine, image_url: str, spots: list[dict]) -> list[str | None]:
    """For each spot: ``"reading"``, ``"mineru"`` or ``None`` (unclear)."""
    prompt, order = spot_check_prompt(spots)
    return parse_spot_answers(chat(engine, prompt, [image_url], max_tokens=600), order)


def classify_figures_prompt(number: int, labels: list[str]) -> str:
    listed = "、".join(labels)
    return (
        f"图中用蓝色框和编号标出了候选配图。这是第 {number} 题的截图。上次没有判断编号 {listed} 的框，"
        "请只判断这几个框：\n"
        "编号=题干（属于本题题干的印刷图）、编号=A/B/C/D/E（某个选项的印刷图）、"
        "编号=第N题（印刷的图，但属于别的题）、编号=无关（手写、草图、涂画、背面透过来的字、装饰）。\n"
        "每个编号一行，例如：2=无关。不要输出别的内容。"
    )


def classify_figures(engine: Engine, image_url: str, number: int, labels: list[str]) -> dict[str, str]:
    """Roles for boxes a reading left unjudged; boxes it still skips stay unjudged."""
    raw = chat(engine, classify_figures_prompt(number, labels), [image_url], max_tokens=300)
    raw = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.S)
    wanted = set(labels)
    result: dict[str, str] = {}
    for label, role in re.findall(r"(\d{1,2})\s*[=＝:：]\s*(题干|无关|表格|第\s*\d{1,3}\s*题|[A-HＡ-Ｈ])", raw):
        if label not in wanted or label in result:
            continue
        if role.startswith("第"):
            other = int(re.search(r"\d+", role).group(0))
            result[label] = "stem" if other == number else f"q{other}"
        else:
            result[label] = {"题干": "stem", "无关": "none", "表格": "table"}.get(
                role, role.translate(str.maketrans("ＡＢＣＤＥＦＧＨ", "ABCDEFGH"))
            )
    return result


def verify_figure_ownership_prompt(stem: str, count: int) -> str:
    """Ask which numbered candidates on one card are printed on the sheet.

    这是反向核验，跟 ``classify_figures`` 正相反：后者在一道题的候选框里给
    每幅图派角色，前者要回答「题目已经配上的这张，是卷面印的还是别的东西」。
    三种几何配图（同行分配、别题转赠、共用图注）都发生在识读之后，那条路上
    没有任何模型看过图，所以手写草稿、试卷标题、背面透过来的字也会被贴上去。

    只问「印的还是不是印的」，不问「是不是这道题的」。实测过问归属：134 张
    真卡里判准很差——菱形图、坐标系、数轴这类配图没有点名，模型对不上就整张
    否掉（shengliesans 第 9 题就是这样被误否的）。归属另有 ``contest_winner``
    和题干提示词在管，闸门不必替它们冒险。

    提示里必须写明「印刷图上被学生写了答案仍算印刷插图」：MinerU 会把印刷图和
    它上面的铅笔答案框成同一块（实测 陈毅初三第 22 题的平行四边形被写满答案），
    不说清楚模型会因为图脏而否掉整幅——判断没错，但撤掉一张脏的印刷图只会让
    题目从「看得见图」变成「要重新框图」，比留着更麻烦。
    """
    listed = "、".join(str(index) for index in range(1, count + 1))
    return (
        "这是一道题和它范围内的几幅图，每幅图左上角用蓝框和编号标出了编号。\n\n"
        f"题目原文（只作参考，判断的是图本身）：\n{str(stem or '').strip()[:300]}\n\n"
        f"只看编号 {listed} 这几幅，逐幅判断它是不是原卷正式印刷的插图。\n"
        "是印刷插图：试卷上排版好的题目配图，比如几何图、函数图象、坐标系、数轴、"
        "实验装置、示意图、照片、统计图。\n"
        "重要：印刷的图上被学生用铅笔写了答案、画了辅助线、加了批注，"
        "它仍然是印刷插图，照样算——原卷就是这样的。\n"
        "不是印刷插图：整幅图都是学生手写的草稿或答案、试卷标题和姓名栏、页眉页脚、"
        "背面透过来的字、涂画、装饰线条、表格线框。\n"
        f"只回答属于印刷插图的编号，多个用逗号分隔；{count} 幅一幅都不是就回答 none。"
        "不要解释。"
    )


def verify_figure_ownership(engine: Engine, image_url: str, stem: str, count: int) -> set[int] | None:
    """Indices the reader calls printed; ``set()`` for an explicit ``none``.

    ``None`` means the answer could not be read as a decision (an error, an empty
    or off-list reply).  Callers must leave the card untouched in that case: a
    dropped figure is a wrong figure, while keeping it only costs one flag.
    """
    if count < 1:
        return None
    raw = chat(engine, verify_figure_ownership_prompt(stem, count), [image_url], max_tokens=60)
    raw = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.S).strip()
    first = raw.split("\n")[0] if raw else ""
    if re.search(r"\bnone\b|没有|都不是", first, re.I):
        return set()
    picked = {int(token) for token in re.findall(r"\d{1,3}", first)}
    picked = {index for index in picked if 1 <= index <= count}
    # An off-list number means the model answered about something we never
    # showed it; that is not a decision either.
    return picked or None


def confirm_all_handwritten_prompt(indices: list[int]) -> str:
    """The harder follow-up, asked only about the ones just called unprinted.

    第一问（是不是印刷插图）实测会翻转：同一批图、同样的问法，加一句话就从不
    认变成全否。撤图是破坏性的动作，判一次不够，所以只对第一问否掉的编号再问
    一次，而且用一条硬标准——「有没有一笔印刷的内容」。带铅笔答案的印刷图里有
    印上去的字母和线条，这一问会答「不是」；整幅手写草稿才会答「是」。
    """
    listed = "、".join(str(index) for index in indices)
    return (
        f"还是刚才这几幅图。只回答一个更窄的问题，关于编号 {listed}：\n\n"
        "有没有哪一幅是【整幅从头到尾都是手写的草稿或涂画，或者是试卷标题、姓名栏】，"
        "一笔印刷的内容都没有？\n\n"
        "判断标准很硬：只要图里有任何一个印刷出来的元素——印上去的线条、"
        "标注字母 A B C D、数字、刻度、表格边框、照片——就不算，哪怕上面还压着"
        "学生用铅笔写的答案和辅助线。\n\n"
        "只回答「整幅手写或标题」的编号；一幅都没有就回答 none。不要解释。"
    )


def confirm_all_handwritten(engine: Engine, image_url: str, indices: list[int]) -> set[int] | None:
    """Which of ``indices`` are handwritten from edge to edge; ``set()`` for ``none``.

    ``None`` again means "no decision": the caller keeps the picture.
    """
    if not indices:
        return set()
    raw = chat(engine, confirm_all_handwritten_prompt(indices), [image_url], max_tokens=60)
    raw = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.S).strip()
    first = raw.split("\n")[0] if raw else ""
    if re.search(r"\bnone\b|没有|都不是", first, re.I):
        return set()
    picked = {int(token) for token in re.findall(r"\d{1,3}", first)}
    return {index for index in picked if index in set(indices)} or None


def locate_band(engine: Engine, image_url: str, number: int) -> int | None:
    return parse_band(chat(engine, locate_prompt(number), [image_url], max_tokens=200))
