"""题有据全平台唯一的服务商与模型目录（纯数据与标准库，不依赖 Django）。

桌面启动器、加密凭据存储（``credential_store.py``）、读题模型路由（``preferences.py`` /
``readers.py``）、答题补充服务（``library_ai_settings.py``）以及前端统一配置页均从这里读取
服务商定义，消除多处重复硬编码。
"""

from __future__ import annotations

import copy
import json
import re
import threading
import uuid
from typing import TypedDict

from .version import APP_VERSION

ARK_BASE = "https://ark.cn-beijing.volces.com/api/v3"
MINIMAX_API_BASE = "https://api.minimax.cn/v1"
MINIMAX_ANSWER_MODEL = "MiniMax-M4"
MODELSCOPE_BASE = "https://api-inference.modelscope.cn/v1"
NVIDIA_BASE = "https://integrate.api.nvidia.com/v1"
NVIDIA_ANSWER_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai"
GEMINI_DEFAULT_MODEL = "gemini-2.5-flash"
ZHIPU_BASE = "https://open.bigmodel.cn/api/paas/v4"
OPENROUTER_BASE = "https://openrouter.ai/api/v1"
SILICONFLOW_BASE = "https://api.siliconflow.cn/v1"
# OpenCode Go：一个 Key 走多家模型（DeepSeek / MiniMax / Qwen 等），OpenAI 兼容。
OPENCODE_GO_BASE = "https://opencode.ai/inference/go/openai/v1"
OPENCODE_GO_ANSWER_MODEL = "deepseek-v4.1-flash"

# OpenCode Go 的网关不是裸的 OpenAI 兼容：它要求客户端自报身份，并带一个稳定的会话号，
# 否则直接 400 MissingSessionID（"cannot be routed efficiently"）。会话号只用于路由与
# 提示缓存，不承载任何内容，一个进程共用一个即可。
OPENCODE_GO_SESSION = f"ses_{uuid.uuid4().hex}"
OPENCODE_GO_USER_AGENT = f"TiYouJu/{APP_VERSION} (+https://tiyouju.com)"


def request_headers(base_url: str) -> dict[str, str]:
    """这家服务商额外要求的请求头；只影响网关，不碰密钥。"""
    if not isinstance(base_url, str) or not base_url.startswith(OPENCODE_GO_BASE):
        return {}
    return {"User-Agent": OPENCODE_GO_USER_AGENT, "x-opencode-session": OPENCODE_GO_SESSION}


MINIMAX_TEXT_MODELS = {
    "MiniMax-M2",
    *(f"MiniMax-M2.{version}{speed}" for version in (1, 5, 7) for speed in ("", "-highspeed")),
}

# MiniMax 模型清单单点真源：读题、解题、伴学快脑及前端提示元数据全部由此派生。
MINIMAX_MODELS: tuple[dict[str, object], ...] = (
    {
        "id": "MiniMax-M3.1-Flash-Preview",
        "label": "M3.1 Flash Preview",
        "context": 1_000_000,
        "inputs": ("text", "image", "video"),
        "thinking": "required",
        "note": "原生多模态 / 1M 上下文；思考不可关闭",
        "reading": True,
        "answering": False,
        "fast": False,
    },
    {
        "id": "MiniMax-M3",
        "label": "MiniMax-M3",
        "context": 1_000_000,
        "inputs": ("text", "image"),
        "thinking": "optional",
        "note": "均衡速度与精度；思考可开关",
        "reading": True,
        "answering": True,
        "fast": True,
    },
    {
        "id": "DeepSeek-Flash",
        "label": "DeepSeek-Flash",
        "context": 256_000,
        "inputs": ("text", "image"),
        "thinking": "optional",
        "note": "低延迟极速档",
        "reading": True,
        "answering": True,
        "fast": True,
    },
    {
        "id": "MiniMax-M4",
        "label": "MiniMax-M4",
        "context": 1_000_000,
        "inputs": ("text", "image"),
        "thinking": "optional",
        "note": "主力解题与深度推理模型",
        "reading": True,
        "answering": True,
        "fast": True,
    },
)

MINIMAX_READING_SUGGESTED: list[str] = [str(m["id"]) for m in MINIMAX_MODELS if m.get("reading")]
MINIMAX_ANSWER_SUGGESTED: list[str] = [
    MINIMAX_ANSWER_MODEL,
    *[str(m["id"]) for m in MINIMAX_MODELS if m.get("answering") and str(m["id"]) != MINIMAX_ANSWER_MODEL],
]
MINIMAX_FAST_SUGGESTED: list[str] = [
    "DeepSeek-Flash",
    *[str(m["id"]) for m in MINIMAX_MODELS if m.get("fast") and str(m["id"]) != "DeepSeek-Flash"],
]
MODEL_METADATA: dict[str, dict[str, dict[str, object]]] = {
    "minimax": {
        str(m["id"]): {
            "label": str(m["label"]),
            "context": m["context"],
            "thinking": str(m["thinking"]),
            "note": str(m["note"]),
        }
        for m in MINIMAX_MODELS
    }
}


# 视觉读题服务定义（保留原有 engine 键以兼容既有的模型偏好文件）。
class _Service(TypedDict, total=False):
    label: str
    engine: str
    default_model: str
    suggested: list[str]
    free_models: list[str]
    credential: tuple[str, str]
    environment: tuple[str, str]
    concurrency: tuple[int, int]
    signup: str
    note: str
    base_url: str
    supports_images: bool
    thinking: bool


VISION: dict[str, _Service] = {
    "minimax": {
        "label": "MiniMax",
        "engine": "minimax_m3",
        "default_model": "MiniMax-M3",
        "suggested": list(MINIMAX_READING_SUGGESTED),
        "free_models": [],
        "credential": ("minimax_key", "minimax_keys"),
        "environment": ("MINIMAX_API_KEY", "MINIMAX_API_KEYS_JSON"),
        "concurrency": (6, 6),
        "signup": "https://platform.minimaxi.com",
        "note": "付费（Token Plan 会员）；读得快、读得准",
    },
    "modelscope": {
        "label": "魔搭",
        "engine": "modelscope_qwen",
        "default_model": "Qwen/Qwen4-35B-A3B",
        "suggested": ["Qwen/Qwen4-35B-A3B", "Qwen/Qwen3.8-Flash-Next", "Qwen/Qwen3.8-27B"],
        "free_models": ["Qwen/Qwen4-35B-A3B", "Qwen/Qwen3.8-Flash-Next", "Qwen/Qwen3.8-27B"],
        "credential": ("modelscope_key", "modelscope_keys"),
        "environment": ("MODELSCOPE_API_KEY", "MODELSCOPE_API_KEYS_JSON"),
        "concurrency": (1, 2),
        "signup": "https://www.modelscope.cn/my/myaccesstoken",
        "note": "每天免费几百次（需完成邮箱验证并绑定实名阿里云账号）",
    },
    "siliconflow": {
        "label": "硅基流动",
        "engine": "siliconflow_qwen3",
        "default_model": "Qwen/Qwen3-VL-32B-Instruct",
        "suggested": ["Qwen/Qwen3-VL-30B-A3B-Instruct", "Qwen/Qwen3-VL-30B-A3B-Thinking", "Qwen/Qwen3-VL-32B-Instruct"],
        "free_models": [],
        "credential": ("siliconflow_key", "siliconflow_keys"),
        "environment": ("SILICONFLOW_API_KEY", "SILICONFLOW_API_KEYS_JSON"),
        "concurrency": (2, 2),
        "signup": "https://cloud.siliconflow.cn/account/ak",
        "note": "按量付费（Qwen3-VL），可做复核和备用",
    },
    "nvidia": {
        "label": "英伟达 NIM",
        "engine": "nvidia_nemotron",
        "default_model": NVIDIA_ANSWER_MODEL,
        "suggested": ["nvidia/nemotron-3.5-super-vl-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"],
        "free_models": ["nvidia/nemotron-3.5-super-vl-120b-a12b", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"],
        "credential": ("nvidia_key", "nvidia_keys"),
        "environment": ("NVIDIA_API_KEY", "NVIDIA_API_KEYS_JSON"),
        "concurrency": (1, 2),
        "signup": "https://build.nvidia.com",
        "note": "免费版有并发/速率限制（自动从 1 并发起步）；支持多模态图文读题与解题",
    },
    "gemini": {
        "label": "Google Gemini",
        "engine": "gemini_flash",
        "default_model": GEMINI_DEFAULT_MODEL,
        "suggested": ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"],
        "free_models": ["gemini-2.5-flash", "gemini-2.5-flash-lite"],
        "credential": ("gemini_key", "gemini_keys"),
        "environment": ("GEMINI_API_KEY", "GEMINI_API_KEYS_JSON"),
        "concurrency": (1, 2),
        "signup": "https://aistudio.google.com/apikey",
        "note": "提供长期免费层，数学推理与看图识题均强（需网络可访问 Google API）",
    },
    "zhipu": {
        "label": "智谱 BigModel",
        "engine": "zhipu_glm",
        "default_model": "glm-4.6v-flash",
        "suggested": ["glm-4.6v-flash", "glm-4.1v-thinking-flash"],
        "free_models": ["glm-4.6v-flash", "glm-4.1v-thinking-flash"],
        "credential": ("zhipu_key", "zhipu_keys"),
        "environment": ("ZHIPU_API_KEY", "ZHIPU_API_KEYS_JSON"),
        "concurrency": (1, 2),
        "signup": "https://open.bigmodel.cn/usercenter/apikeys",
        "note": "免费不限总量；高峰期偶发 1305 拥堵，建议配合「跨服务自动路由」作免费兜底",
    },
    "opencode_go": {
        "label": "OpenCode Go",
        "engine": "opencode_go",
        "default_model": OPENCODE_GO_ANSWER_MODEL,
        "suggested": ["deepseek-v4.1-flash", "minimax-m3", "qwen3.8-flash", "glm-5.3-flash", "gemini-4-argon"],
        "free_models": ["minimax-m3.1-flash-free", "step-5-preview-free", "longcat-2.5-free"],
        "credential": ("opencode_go_key", "opencode_go_keys"),
        "environment": ("OPENCODE_API_KEY", "OPENCODE_API_KEYS_JSON"),
        "concurrency": (2, 2),
        "signup": "https://opencode.ai/auth",
        "note": "OpenCode Go 会员；一个 Key 可用 DeepSeek / MiniMax / Qwen 等多家视觉模型（OpenAI 兼容）",
    },
}

# 主读未配置密钥时的兜底优先级（MiniMax 优先保证付费用户默认体验，魔搭为免费主力）。
PRIMARY_ORDER = ("minimax", "modelscope", "siliconflow", "nvidia", "gemini", "zhipu", "opencode_go")
CHECKER_ORDER = ("modelscope", "siliconflow", "nvidia", "gemini", "zhipu", "minimax", "opencode_go")
ASSISTANT_ENGINE = "assistant"
ENGINES = {spec["engine"]: key for key, spec in VISION.items()}

MINERU = {
    "label": "MinerU",
    "credential": ("mineru_token", "mineru_tokens"),
    "environment": ("MINERU_TOKEN", "MINERU_TOKENS_JSON"),
    "signup": "https://mineru.net/apiManage/token",
    "note": "每天 1000 页最高优先级解析额度，超出部分降低优先级；额度和 Token 有效期以 API 管理页为准",
}

# 传统“切题 + 读题”4 家服务（保留该精确元组以兼容历史凭据接口与环境变量契约）。
SERVICES = ("mineru", "minimax", "modelscope", "siliconflow")

# 仅用于正式题库补充标签/参考答案的服务商。
ANSWER_ONLY_SERVICES: dict[str, _Service] = {
    "deepseek": {
        "label": "DeepSeek",
        "credential": ("deepseek_key", "deepseek_keys"),
        "base_url": "https://api.deepseek.com",
        "default_model": "deepseek-v4-pro",
        "suggested": ["deepseek-chat", "deepseek-reasoner", "deepseek-v4-pro"],
        "supports_images": False,
        "thinking": True,
        "signup": "https://platform.deepseek.com/api_keys",
        "note": "独立答题服务（纯文本推理；含配图题请选用支持图文的模型）",
    },
    "openrouter": {
        "label": "OpenRouter 免费池",
        "credential": ("openrouter_key", "openrouter_keys"),
        "base_url": OPENROUTER_BASE,
        "default_model": "openrouter/free",
        "supports_images": True,
        "thinking": False,
        "signup": "https://openrouter.ai/keys",
        "note": "openrouter/free 自动路由免费模型池；免费账号 50 次/天，历史充值 ≥$10 解锁 1000 次/天",
    },
    "doubao": {
        "label": "豆包",
        "credential": ("doubao_key", "doubao_keys"),
        "base_url": ARK_BASE,
        "default_model": "",
        "supports_images": False,
        "thinking": True,
        "signup": "https://console.volcengine.com/ark",
        "note": "火山方舟 Endpoint ID（以 ep- 开头）",
    },
    "custom": {
        "label": "其他兼容服务",
        "credential": ("custom_key", "custom_keys"),
        "base_url": "",
        "default_model": "",
        "supports_images": False,
        "thinking": True,
        "signup": "",
        "note": "填写兼容 OpenAI Chat Completions 协议的地址与模型名",
    },
}

# 答题与标签 API 各服务商默认配置（与视觉读题共用同一服务商目录，不各自维护两份）。
ANSWER_DEFAULTS = {
    "deepseek": {
        "base_url": ANSWER_ONLY_SERVICES["deepseek"]["base_url"],
        "model": ANSWER_ONLY_SERVICES["deepseek"]["default_model"],
        "supports_images": False,
        "thinking": True,
    },
    "nvidia": {"base_url": NVIDIA_BASE, "model": NVIDIA_ANSWER_MODEL, "supports_images": True, "thinking": True},
    "gemini": {"base_url": GEMINI_BASE, "model": GEMINI_DEFAULT_MODEL, "supports_images": True, "thinking": True},
    "zhipu": {"base_url": ZHIPU_BASE, "model": "glm-4.5-flash", "supports_images": False, "thinking": True},
    "openrouter": {"base_url": OPENROUTER_BASE, "model": "openrouter/free", "supports_images": True, "thinking": False},
    "doubao": {"base_url": ARK_BASE, "model": "", "supports_images": False, "thinking": True},
    "minimax": {"base_url": MINIMAX_API_BASE, "model": MINIMAX_ANSWER_MODEL, "supports_images": True, "thinking": True},
    "custom": {"base_url": "", "model": "", "supports_images": False, "thinking": True},
    "modelscope": {
        "base_url": MODELSCOPE_BASE,
        "model": VISION["modelscope"]["default_model"],
        "supports_images": True,
        "thinking": True,
    },
    "siliconflow": {
        "base_url": SILICONFLOW_BASE,
        "model": VISION["siliconflow"]["default_model"],
        "supports_images": True,
        "thinking": False,
    },
    "opencode_go": {
        "base_url": OPENCODE_GO_BASE,
        "model": OPENCODE_GO_ANSWER_MODEL,
        "supports_images": True,
        "thinking": True,
    },
}


def model_supports_images(provider: str, model: object, default: bool = False) -> bool:
    """按具体模型判定能否看图：火山方舟的 DeepSeek-V4.1-Flash 原生支持图片输入。

    豆包（火山方舟）这个服务商历史上多为纯文本 Endpoint，默认仍是 ``default``；
    只有明确支持的模型族才放行，避免给旧的 ``ep-`` 文本 Endpoint 误发图片。
    """
    if provider == "doubao":
        normalized = str(model or "").strip().lower()
        if normalized.startswith(("deepseek-v4-1-flash", "deepseek-v4.1-flash")):
            return True
    return bool(default)


ANSWER_ORDER = (
    "deepseek",
    "opencode_go",
    "minimax",
    "nvidia",
    "zhipu",
    "openrouter",
    "gemini",
    "doubao",
    "custom",
    "modelscope",
    "siliconflow",
)


def _str_list(value: object) -> list[str]:
    if isinstance(value, (list, tuple)):
        return [str(item) for item in value]
    return []


# 答题/伴学快脑推荐模型单点真源，统一通过 catalog_payload() 下发给前端，不再在前端硬编码。
ANSWER_SUGGESTED_MODELS: dict[str, list[str]] = {
    "minimax": list(MINIMAX_ANSWER_SUGGESTED),
    "deepseek": _str_list(ANSWER_ONLY_SERVICES["deepseek"]["suggested"]),
    "nvidia": [
        "nvidia/nemotron-3.5-super-vl-120b-a12b",
        "nvidia/nemotron-3-ultra-550b-a55b",
        "nvidia/nemotron-3.5-lightning-30b-a3b",
    ],
    "zhipu": ["glm-4.5-flash", "glm-4-flash-250414", "glm-4.6v-flash"],
    "openrouter": ["openrouter/free"],
    "gemini": _str_list(VISION["gemini"]["suggested"]),
    "modelscope": _str_list(VISION["modelscope"]["suggested"]),
    "siliconflow": ["Qwen/Qwen3-VL-32B-Instruct", "Qwen/Qwen3-VL-30B-A3B-Thinking", "Qwen/Qwen3-VL-30B-A3B-Instruct"],
    "opencode_go": _str_list(VISION["opencode_go"]["suggested"]),
}

FAST_MODEL_SUGGESTIONS: dict[str, list[str]] = {
    "minimax": list(MINIMAX_FAST_SUGGESTED),
    "modelscope": ["Qwen/Qwen4-35B-A3B", "Qwen/Qwen3.8-Flash-Next", "Qwen/Qwen3.8-27B"],
    "siliconflow": ["Qwen/Qwen3-VL-30B-A3B-Instruct", "Qwen/Qwen3-VL-32B-Instruct"],
    "gemini": ["gemini-2.5-flash-lite", "gemini-2.5-flash"],
    "zhipu": ["glm-4.6v-flash"],
    "opencode_go": ["minimax-m3", "qwen3.8-flash", "glm-5.3-flash", "gemini-4-argon", "deepseek-v4.1-flash"],
    "nvidia": ["nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", NVIDIA_ANSWER_MODEL],
    "doubao": [str(ANSWER_DEFAULTS["doubao"]["model"])],
    "deepseek": _str_list(ANSWER_ONLY_SERVICES["deepseek"]["suggested"]),
    "openrouter": [str(ANSWER_DEFAULTS["openrouter"]["model"])],
}
VISION_ORDER = ("modelscope", "minimax", "siliconflow", "nvidia", "gemini", "zhipu", "opencode_go")
ALL_SERVICES = ("mineru", *VISION_ORDER, "deepseek", "openrouter", "doubao", "custom")
PROVIDER_NAMES = {
    "mineru": MINERU["label"],
    **{key: spec["label"] for key, spec in VISION.items()},
    **{key: spec["label"] for key, spec in ANSWER_ONLY_SERVICES.items()},
}
# 启动器与命令行展示用；远端目录刷新时保持同一个 dict 就地更新，旧引用也能看到新默认模型。
ENGINE_NAMES = {spec["engine"]: f"{spec['label']} {spec['default_model'].split('/')[-1]}" for spec in VISION.values()}
ENGINE_NAMES[ASSISTANT_ENGINE] = "AI 助手（MinerU 文字做初稿）"

# 模型路由与 ID 校验的唯一纯 Python 定义，供 credential_store 与 preferences 共用。
DEFAULT_MODEL_ROLES = {"primary_engine": "minimax_m3", "checker_engine": "auto", "arbiter_engine": "primary"}
MODEL_ROLE_CHOICES = {
    "primary_engine": frozenset((*ENGINES, ASSISTANT_ENGINE)),
    "checker_engine": frozenset(("auto", *ENGINES)),
    "arbiter_engine": frozenset(("primary", "checker", *ENGINES)),
}
# 魔搭已下线的推理模型：2026-12 起 API 直接返回 400 “has no provider supported”。
# 旧偏好文件里还存着这些模型名，读取时自动迁到当前默认，免得升级后仍打旧模型。
RETIRED_VISION_MODELS: dict[str, frozenset[str]] = {
    "modelscope": frozenset(
        {"Qwen/Qwen3.5-35B-A3B", "Qwen/Qwen3.5-122B-A10B", "Qwen/Qwen3.5-397B-A17B", "Qwen/Qwen3.5-27B"}
    )
}
DEFAULT_VISION_MODELS: dict[str, str] = {key: str(spec["default_model"]) for key, spec in VISION.items()}
# 下架模型 -> 替代模型（空串表示走该服务当前默认模型）。远端目录里的 retired_models
# 会并入这里；旧版本内置的下架记录永久保留，不会被远端遗漏“复活”。
RETIRED_MODEL_REPLACEMENTS: dict[str, dict[str, str]] = {
    provider: dict.fromkeys(retired, DEFAULT_VISION_MODELS[provider])
    for provider, retired in RETIRED_VISION_MODELS.items()
}
MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/+\-]{0,159}")


def is_valid_model_id(value: object) -> bool:
    """校验模型 ID（允许 1–160 位安全字符，禁止空格、网址或斜杠开头）。"""
    return isinstance(value, str) and MODEL_ID.fullmatch(value) is not None and "://" not in value


def _pair(value: object) -> tuple[str, str]:
    items = tuple(value) if isinstance(value, (tuple, list)) else ()
    return (str(items[0]), str(items[1]))


def credential_fields() -> dict[str, tuple[str, str]]:
    """仅返回切题 + 看图读题 4 家服务的凭据字段映射（保持既有契约）。"""
    return {"mineru": _pair(MINERU["credential"]), **{key: _pair(spec["credential"]) for key, spec in VISION.items()}}


def all_credential_fields() -> dict[str, tuple[str, str]]:
    """返回全平台 7 家服务的统一凭据字段映射（同一家在统一加密文件中只存一份池）。"""
    return {**credential_fields(), **{key: _pair(spec["credential"]) for key, spec in ANSWER_ONLY_SERVICES.items()}}


def environment_names() -> dict[str, tuple[str, str]]:
    """service -> (账号池 JSON 环境变量, 单账号旧环境变量)，供 worker 读取。"""
    fields = {"mineru": MINERU["environment"], **{key: spec["environment"] for key, spec in VISION.items()}}
    return {service: (pool, single) for service, (single, pool) in fields.items()}


def model_environment(provider: str) -> str:
    return f"QB_{provider.upper()}_MODEL"


def catalog_payload() -> dict[str, object]:
    """下发给统一前端 API 配置界面的完整服务商目录。"""
    services = []
    services.append(
        {
            "key": "mineru",
            "label": MINERU["label"],
            "roles": ["cutting"],
            "recommended": False,
            "signup": MINERU["signup"],
            "note": MINERU["note"],
            "input_label": "新的 Token（留空就不改）",
            "placeholder": "粘贴 MinerU 官网里复制的 Token",
            "supports_test": False,
        }
    )
    for key in VISION_ORDER:
        spec = VISION[key]
        ans = ANSWER_DEFAULTS[key]
        services.append(
            {
                "key": key,
                "label": spec["label"],
                "engine": spec["engine"],
                "roles": ["reading", "answering"],
                "recommended": key == "modelscope",
                "free": bool(spec["free_models"]),
                "signup": spec["signup"],
                "note": spec["note"],
                "input_label": "新的访问令牌（留空就不改）" if key == "modelscope" else "新的 API Key（留空就不改）",
                "placeholder": "粘贴魔搭访问令牌（多账号用 ; 隔开）"
                if key == "modelscope"
                else "粘贴英伟达 NIM API Key（nvapi- 开头，多账号用 ; 隔开）"
                if key == "nvidia"
                else "粘贴 Google AI Studio API Key（AIza 开头，多账号用 ; 隔开）"
                if key == "gemini"
                else f"粘贴 {spec['label']} 的 API Key（多账号用 ; 隔开）",
                "reading_default_model": spec["default_model"],
                "reading_suggested_models": list(spec["suggested"]),
                "answer_suggested_models": list(ANSWER_SUGGESTED_MODELS.get(key, spec["suggested"])),
                "model_metadata": {k: dict(v) for k, v in MODEL_METADATA.get(key, {}).items()},
                "answer_defaults": dict(ans),
                "supports_test": True,
            }
        )
    for key in ("deepseek", "openrouter", "doubao", "custom"):
        ans_spec = ANSWER_ONLY_SERVICES[key]
        services.append(
            {
                "key": key,
                "label": ans_spec["label"],
                "roles": ["answering"],
                "recommended": False,
                "free": key == "openrouter",
                "signup": ans_spec["signup"],
                "note": ans_spec["note"],
                "input_label": "新的 API Key（留空就不改）",
                "placeholder": f"粘贴 {ans_spec['label']} 的 API Key（多账号用 ; 隔开）",
                "answer_suggested_models": list(ANSWER_SUGGESTED_MODELS.get(key, [])),
                "model_metadata": {k: dict(v) for k, v in MODEL_METADATA.get(key, {}).items()},
                "answer_defaults": dict(ANSWER_DEFAULTS[key]),
                "supports_test": True,
            }
        )
    return {
        "services": services,
        "order": list(ALL_SERVICES),
        "vision_order": list(VISION_ORDER),
        "answer_order": list(ANSWER_ORDER),
    }


# ---------------------------------------------------------------------------
# 可刷新的远端模型目录（overlay）
#
# 内置常量是安装包自带的基线快照；官网 /api/model-catalog 下发的新模型/下架
# 记录由 apply_catalog_overlay() 就地覆盖到上述全局字典和列表中。所有派生
# 常量（preferences / credential_store / library_ai_settings 等）共享同一份
# 对象引用，因此刷新后无需重启即可生效。
# ---------------------------------------------------------------------------


class _BundledState(TypedDict, total=False):
    vision: dict[str, _Service]
    answer_only: dict[str, _Service]
    answer_defaults: dict[str, dict[str, object]]
    answer_suggested: dict[str, list[str]]
    fast: dict[str, list[str]]
    metadata: dict[str, dict[str, dict[str, object]]]
    retired: dict[str, dict[str, str]]
    engine_names: dict[str, str]


_BUNDLED_STATE: _BundledState = {}
_CATALOG_LOCK = threading.RLock()


def _snapshot_bundled_catalog() -> None:
    if _BUNDLED_STATE:
        return
    _BUNDLED_STATE.update(
        {
            "vision": copy.deepcopy(VISION),
            "answer_only": copy.deepcopy(ANSWER_ONLY_SERVICES),
            "answer_defaults": copy.deepcopy(ANSWER_DEFAULTS),
            "answer_suggested": copy.deepcopy(ANSWER_SUGGESTED_MODELS),
            "fast": copy.deepcopy(FAST_MODEL_SUGGESTIONS),
            "metadata": copy.deepcopy(MODEL_METADATA),
            "retired": copy.deepcopy(RETIRED_MODEL_REPLACEMENTS),
            "engine_names": dict(ENGINE_NAMES),
        }
    )


def catalog_fingerprint() -> str:
    """用于判断一次刷新是否真的改了模型目录。"""
    return json.dumps(catalog_payload(), ensure_ascii=False, sort_keys=True, default=str)


def _update_legacy_constants() -> None:
    global MINIMAX_ANSWER_MODEL, NVIDIA_ANSWER_MODEL, GEMINI_DEFAULT_MODEL, OPENCODE_GO_ANSWER_MODEL
    MINIMAX_ANSWER_MODEL = str(ANSWER_DEFAULTS["minimax"]["model"])
    NVIDIA_ANSWER_MODEL = str(ANSWER_DEFAULTS["nvidia"]["model"])
    GEMINI_DEFAULT_MODEL = str(VISION["gemini"]["default_model"])
    OPENCODE_GO_ANSWER_MODEL = str(ANSWER_DEFAULTS["opencode_go"]["model"])


def _sync_engine_names() -> None:
    engine_names = {
        spec["engine"]: f"{spec['label']} {spec['default_model'].split('/')[-1]}" for spec in VISION.values()
    }
    engine_names[ASSISTANT_ENGINE] = "AI 助手（MinerU 文字做初稿）"
    ENGINE_NAMES.clear()
    ENGINE_NAMES.update(engine_names)


def _reset_to_bundled_catalog() -> None:
    base = _BUNDLED_STATE
    for key, saved in base["vision"].items():
        spec = VISION[key]
        spec["default_model"] = saved["default_model"]
        spec["note"] = saved["note"]
        spec["suggested"][:] = saved["suggested"]
        spec["free_models"][:] = saved["free_models"]
    for key, saved in base["answer_only"].items():
        spec = ANSWER_ONLY_SERVICES[key]
        spec["default_model"] = saved["default_model"]
        spec["note"] = saved["note"]
        if isinstance(saved.get("suggested"), list):
            if isinstance(spec.get("suggested"), list):
                spec["suggested"][:] = saved["suggested"]
            else:
                spec["suggested"] = list(saved["suggested"])
    for key, defaults in base["answer_defaults"].items():
        ANSWER_DEFAULTS[key]["model"] = defaults["model"]
    for key in list(ANSWER_SUGGESTED_MODELS):
        if key not in base["answer_suggested"]:
            del ANSWER_SUGGESTED_MODELS[key]
    for key, suggestions in base["answer_suggested"].items():
        ANSWER_SUGGESTED_MODELS.setdefault(key, [])[:] = suggestions
    for key in list(FAST_MODEL_SUGGESTIONS):
        if key not in base["fast"]:
            del FAST_MODEL_SUGGESTIONS[key]
    for key, suggestions in base["fast"].items():
        FAST_MODEL_SUGGESTIONS.setdefault(key, [])[:] = suggestions
    MODEL_METADATA.clear()
    MODEL_METADATA.update(copy.deepcopy(base["metadata"]))
    RETIRED_MODEL_REPLACEMENTS.clear()
    RETIRED_MODEL_REPLACEMENTS.update(copy.deepcopy(base["retired"]))
    RETIRED_VISION_MODELS.clear()
    RETIRED_VISION_MODELS.update({key: frozenset(values) for key, values in RETIRED_MODEL_REPLACEMENTS.items()})
    for key in DEFAULT_VISION_MODELS:
        DEFAULT_VISION_MODELS[key] = str(VISION[key]["default_model"])
    _sync_engine_names()
    _update_legacy_constants()


def _overlay_model_list(raw: object) -> list[str] | None:
    if not isinstance(raw, (list, tuple)):
        return None
    result: list[str] = []
    for item in raw:
        if is_valid_model_id(item) and item not in result:
            result.append(str(item))
    return result[:32]


def _repair_retired_default(provider: str, current: str, baseline: str) -> str:
    retired = RETIRED_MODEL_REPLACEMENTS.get(provider, {})
    for candidate in (current, baseline):
        if candidate and candidate not in retired:
            return candidate
        replacement = retired.get(candidate, "")
        if replacement and replacement not in retired and is_valid_model_id(replacement):
            return replacement
    return baseline


def apply_catalog_overlay(document: object) -> bool:
    """用远端目录覆盖内置基线；传 None 恢复为安装包内置目录。

    返回模型目录内容是否发生变化。该函数不联网、不读写磁盘，可在任意线程调用。
    """
    _snapshot_bundled_catalog()
    before = catalog_fingerprint()
    with _CATALOG_LOCK:
        _reset_to_bundled_catalog()
        providers = document.get("providers") if isinstance(document, dict) else None
        if isinstance(providers, dict):
            for provider, entry in providers.items():
                if not isinstance(provider, str) or not isinstance(entry, dict):
                    continue
                if provider not in VISION and provider not in ANSWER_ONLY_SERVICES and provider not in ANSWER_DEFAULTS:
                    continue
                retired_raw = entry.get("retired_models")
                if isinstance(retired_raw, dict):
                    target = RETIRED_MODEL_REPLACEMENTS.setdefault(provider, {})
                    for old, new in retired_raw.items():
                        if not is_valid_model_id(old):
                            continue
                        replacement = str(new).strip() if isinstance(new, str) else ""
                        if replacement and (not is_valid_model_id(replacement) or replacement == old):
                            continue
                        target[str(old)] = replacement
                if provider in VISION:
                    spec = VISION[provider]
                    default = entry.get("reading_default_model")
                    if isinstance(default, str) and default and is_valid_model_id(default):
                        spec["default_model"] = default
                    suggested = _overlay_model_list(entry.get("reading_suggested_models"))
                    if suggested is not None:
                        spec["suggested"][:] = suggested
                    free = _overlay_model_list(entry.get("reading_free_models"))
                    if free is not None:
                        spec["free_models"][:] = free
                if provider in ANSWER_DEFAULTS:
                    default = entry.get("answer_default_model")
                    if isinstance(default, str) and default and is_valid_model_id(default):
                        ANSWER_DEFAULTS[provider]["model"] = default
                        if provider in ANSWER_ONLY_SERVICES:
                            ANSWER_ONLY_SERVICES[provider]["default_model"] = default
                    suggested = _overlay_model_list(entry.get("answer_suggested_models"))
                    if suggested is not None:
                        ANSWER_SUGGESTED_MODELS.setdefault(provider, [])[:] = suggested
                        if provider in ANSWER_ONLY_SERVICES and isinstance(
                            ANSWER_ONLY_SERVICES[provider].get("suggested"), list
                        ):
                            ANSWER_ONLY_SERVICES[provider]["suggested"][:] = suggested
                fast = _overlay_model_list(entry.get("fast_models"))
                if fast is not None:
                    FAST_MODEL_SUGGESTIONS.setdefault(provider, [])[:] = fast
                metadata_raw = entry.get("model_metadata")
                if isinstance(metadata_raw, dict):
                    merged = dict(MODEL_METADATA.get(provider, {}))
                    for model_id, meta in metadata_raw.items():
                        if not is_valid_model_id(model_id) or not isinstance(meta, dict):
                            continue
                        clean = {
                            field: meta[field] for field in ("label", "context", "thinking", "note") if field in meta
                        }
                        if clean:
                            merged[str(model_id)] = clean
                    MODEL_METADATA[provider] = merged
        # 下架模型不再出现在任何推荐列表里，默认模型也不能指向下架模型。
        for provider, replacements in RETIRED_MODEL_REPLACEMENTS.items():
            retired = set(replacements)
            if not retired:
                continue
            if provider in VISION:
                spec = VISION[provider]
                spec["suggested"][:] = [model for model in spec["suggested"] if model not in retired]
                spec["free_models"][:] = [model for model in spec["free_models"] if model not in retired]
            if provider in ANSWER_SUGGESTED_MODELS:
                ANSWER_SUGGESTED_MODELS[provider][:] = [
                    model for model in ANSWER_SUGGESTED_MODELS[provider] if model not in retired
                ]
            if provider in FAST_MODEL_SUGGESTIONS:
                FAST_MODEL_SUGGESTIONS[provider][:] = [
                    model for model in FAST_MODEL_SUGGESTIONS[provider] if model not in retired
                ]
            if provider in ANSWER_ONLY_SERVICES and isinstance(ANSWER_ONLY_SERVICES[provider].get("suggested"), list):
                ANSWER_ONLY_SERVICES[provider]["suggested"][:] = [
                    model for model in ANSWER_ONLY_SERVICES[provider]["suggested"] if model not in retired
                ]
        for key, saved in _BUNDLED_STATE["vision"].items():
            VISION[key]["default_model"] = _repair_retired_default(
                key, str(VISION[key]["default_model"]), str(saved["default_model"])
            )
        for key, defaults in _BUNDLED_STATE["answer_defaults"].items():
            ANSWER_DEFAULTS[key]["model"] = _repair_retired_default(
                key, str(ANSWER_DEFAULTS[key]["model"]), str(defaults["model"])
            )
            if key in ANSWER_ONLY_SERVICES and str(defaults["model"]):
                ANSWER_ONLY_SERVICES[key]["default_model"] = str(ANSWER_DEFAULTS[key]["model"])
        RETIRED_VISION_MODELS.clear()
        RETIRED_VISION_MODELS.update({key: frozenset(values) for key, values in RETIRED_MODEL_REPLACEMENTS.items()})
        for key in DEFAULT_VISION_MODELS:
            DEFAULT_VISION_MODELS[key] = str(VISION[key]["default_model"])
        _sync_engine_names()
        _update_legacy_constants()
        return catalog_fingerprint() != before


def reset_catalog_to_bundled() -> None:
    apply_catalog_overlay(None)


def bundled_retired_models() -> dict[str, set[str]]:
    """安装包内置基线登记的下架模型（校验远端目录时合并使用）。"""
    _snapshot_bundled_catalog()
    return {provider: set(mapping) for provider, mapping in _BUNDLED_STATE["retired"].items()}


def bundled_default_model(provider: str, *, purpose: str = "reading") -> str:
    """安装包内置基线里的默认模型（校验远端目录时使用，不受已应用 overlay 影响）。"""
    _snapshot_bundled_catalog()
    if purpose == "answer":
        return str(_BUNDLED_STATE["answer_defaults"].get(provider, {}).get("model") or "")
    return str(_BUNDLED_STATE["vision"].get(provider, {}).get("default_model") or "")


def default_model(provider: str, *, purpose: str = "reading") -> str:
    if purpose == "answer":
        return str(ANSWER_DEFAULTS.get(provider, {}).get("model") or "")
    return str(VISION.get(provider, {}).get("default_model") or "")


def suggested_models(provider: str, *, purpose: str = "reading") -> list[str]:
    if purpose == "answer":
        values = ANSWER_SUGGESTED_MODELS.get(provider) or FAST_MODEL_SUGGESTIONS.get(provider) or []
    else:
        values = VISION.get(provider, {}).get("suggested") or []
    return [str(item) for item in values]


def migration_target(provider: str, model: object, *, purpose: str = "reading") -> str | None:
    """返回下架模型的迁移目标；模型未登记为下架时返回 None。"""
    if not isinstance(model, str) or not model:
        return None
    replacements = RETIRED_MODEL_REPLACEMENTS.get(provider) or {}
    if model not in replacements:
        return None
    replacement = replacements.get(model) or ""
    if replacement and is_valid_model_id(replacement) and replacement != model:
        return replacement
    default = default_model(provider, purpose=purpose)
    if default and default != model and default not in replacements:
        return default
    for candidate in suggested_models(provider, purpose=purpose):
        if candidate and candidate != model and candidate not in replacements:
            return candidate
    return ""


def replacement_model(provider: str, model: object, *, purpose: str = "reading") -> str:
    """模型调用报“不存在/已下线”时的同服务替代模型（同服务内重试一次用）。"""
    if not isinstance(model, str) or not model:
        return ""
    target = migration_target(provider, model, purpose=purpose)
    if target:
        return target
    retired = RETIRED_MODEL_REPLACEMENTS.get(provider) or {}
    default = default_model(provider, purpose=purpose)
    candidates = [default, *suggested_models(provider, purpose=purpose)]
    for candidate in candidates:
        if candidate and candidate != model and candidate not in retired and is_valid_model_id(candidate):
            return candidate
    return ""


# 内置基线快照（在模块定义末尾调用）。
_snapshot_bundled_catalog()
