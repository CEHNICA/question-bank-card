"""A dedicated engine/model choice for the intake agent.

The teacher can point the agent at a different model from the answer API,
without changing labels or answer generation. Keys stay in the existing
provider key store; this file only records the choice and its last probe.
"""

from __future__ import annotations

import base64
import io
import json
import os
from pathlib import Path

from django.utils import timezone
from PIL import Image, ImageDraw

from . import library_ai_settings as ai, provider_catalog
from .question_layout import digest

VERSION = 1
SNAPSHOT_FIELDS = ("provider", "model", "base_url", "supports_images", "thinking", "reasoning_effort")
# These OpenCode Go models reject the generic {"type":"enabled"} flag but work
# without it. They are useful when speed matters more than visible reasoning.
NO_GENERIC_THINKING = {"gemini-4-argon", "deepseek-chat"}


def path() -> Path:
    return ai.path().with_name("intake-agent-settings.json")


def _snapshot(config: dict) -> dict:
    return {key: config.get(key) for key in SNAPSHOT_FIELDS}


def _write(config: dict) -> None:
    target = path()
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, target)


def _read() -> dict:
    try:
        value = json.loads(path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) and value.get("version") == VERSION else {}


def _answer_fallback() -> dict:
    status = ai.public_status()
    return {
        "version": VERSION,
        "provider": status["provider"],
        "model": status["model"],
        "base_url": status["base_url"],
        "supports_images": bool(status["supports_images"]),
        "thinking": bool(status["thinking"]),
        "reasoning_effort": "high",
        "verified": status.get("api_ready") is True,
        "verified_at": str(status.get("verified_at") or ""),
        "resolved_model": str(status.get("resolved_model") or ""),
        "unverified_reason": str(status.get("unverified_reason") or ""),
        "source": "answer",
    }


def load() -> dict:
    raw = _read()
    config = raw or _answer_fallback()
    provider = str(config.get("provider") or "")
    if provider not in provider_catalog.ANSWER_DEFAULTS:
        return _answer_fallback() | {"key_configured": False, "ready": False, "token": "", "synced_from": ""}
    defaults = provider_catalog.ANSWER_DEFAULTS[provider]
    model = str(config.get("model") or defaults["model"]).strip()
    base_url = str(config.get("base_url") or defaults["base_url"]).rstrip("/")
    supports_images = provider_catalog.model_supports_images(
        provider, model, bool(config.get("supports_images", defaults.get("supports_images", True)))
    )
    thinking = bool(config.get("thinking", defaults.get("thinking", True)))
    migrated = False
    target = provider_catalog.migration_target(provider, model, purpose="answer")
    if target and target != model:
        model = target
        migrated = True
        if model in provider_catalog.MINIMAX_TEXT_MODELS:
            supports_images = False
        if model in NO_GENERIC_THINKING:
            thinking = False
    if model in NO_GENERIC_THINKING:
        thinking = False
    supports_images = provider_catalog.model_supports_images(provider, model, supports_images)
    key_status = ai.saved_key_status().get(provider, {})
    key_configured = key_status.get("configured") is True
    result = {
        "version": VERSION,
        "provider": provider,
        "model": model,
        "base_url": base_url,
        "supports_images": supports_images,
        "thinking": thinking,
        "reasoning_effort": "high",
        "verified": config.get("verified") is True and not migrated,
        "verified_at": ("" if migrated else str(config.get("verified_at") or "")),
        "resolved_model": ("" if migrated else str(config.get("resolved_model") or "")),
        "unverified_reason": (
            "原模型已下架，已自动切换到新默认模型，请重新测试连接。"
            if migrated
            else str(config.get("unverified_reason") or "")
        ),
        "source": "agent" if raw else "answer",
        "synced_from": str(raw.get("synced_from") or "") if raw else "",
        "key_configured": key_configured,
    }
    result["ready"] = bool(
        result["verified"] and key_configured and model and base_url and (thinking or model in NO_GENERIC_THINKING)
    )
    result["token"] = digest(_snapshot(result))
    return result


def public() -> dict:
    config = load()
    status = ai.saved_key_status()
    models: dict[str, list[str]] = {}
    engines = []
    for provider, defaults in provider_catalog.ANSWER_DEFAULTS.items():
        configured = status.get(provider, {}).get("configured") is True
        # List every answering-capable provider (settings page shows all with
        # a missing-key label); the intake dialog filters to usable ones.
        raw_suggested = (
            provider_catalog.VISION.get(provider, {}).get("suggested")
            or provider_catalog.ANSWER_ONLY_SERVICES.get(provider, {}).get("suggested")
            or ()
        )
        suggested = [str(item) for item in raw_suggested] if isinstance(raw_suggested, (list, tuple)) else []
        choices: list[str] = [str(item) for item in dict.fromkeys([defaults["model"], *suggested]) if str(item).strip()]
        models[provider] = choices
        engines.append(
            {
                "provider": provider,
                "label": provider_catalog.PROVIDER_NAMES.get(provider, provider),
                "available": configured,
                "default_model": defaults["model"],
                "base_url": defaults["base_url"],
                "allows_custom_base_url": provider == "custom",
                "supports_images": bool(defaults.get("supports_images", True)),
                "models": choices,
            }
        )
    engines.sort(key=lambda item: (item["provider"] != config["provider"], not item["available"], item["label"]))
    return {"config": config, "engines": engines, "models": models}


def _resolve_base_url(provider: str, payload: dict, defaults: dict, previous: dict) -> str:
    """只允许「其他兼容服务（中转站）」自带接口地址；官方服务固定官方地址。"""
    if provider != "custom":
        return defaults["base_url"]
    raw = payload.get("base_url")
    if isinstance(raw, str) and raw.strip():
        candidate = raw
    elif previous.get("provider") == "custom" and isinstance(previous.get("base_url"), str):
        candidate = previous["base_url"]
    else:
        candidate = ""
    if not str(candidate).strip():
        raise ai.SettingsError("请填写中转站（其他兼容服务）的接口地址（Base URL），例如 https://你的中转站域名/v1。")
    return ai._base_url(candidate, provider)


def save(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ai.SettingsError("推理引擎配置格式不正确。")
    provider = str(payload.get("provider") or "").strip()
    model = str(payload.get("model") or "").strip()
    if provider not in provider_catalog.ANSWER_DEFAULTS:
        raise ai.SettingsError("请选择有效的推理引擎。")
    if not model or len(model) > 180 or any(ord(char) < 32 for char in model):
        raise ai.SettingsError("请填写有效的模型 ID。")
    defaults = provider_catalog.ANSWER_DEFAULTS[provider]
    previous = _read()
    base_url = _resolve_base_url(provider, payload, defaults, previous)
    same = (
        previous.get("provider") == provider
        and previous.get("model") == model
        and str(previous.get("base_url") or "").rstrip("/") == base_url
    )
    supports_images = provider_catalog.model_supports_images(
        provider, model, bool(defaults.get("supports_images", True))
    )
    if provider == "minimax" and model in ai.MINIMAX_TEXT_MODELS:
        supports_images = False
    thinking = bool(defaults.get("thinking", True))
    if model in NO_GENERIC_THINKING:
        thinking = False
    config = {
        "version": VERSION,
        "provider": provider,
        "model": model,
        "base_url": base_url,
        "supports_images": supports_images,
        "thinking": thinking,
        "reasoning_effort": "high",
        "verified": previous.get("verified") is True if same else False,
        "verified_at": str(previous.get("verified_at") or "") if same else "",
        "resolved_model": str(previous.get("resolved_model") or "") if same else "",
        "unverified_reason": "",
    }
    _write(config)
    return load()


def _probe(config: dict) -> tuple[str, dict, bool]:
    prompt = "这是合成连接测试，不是用户试卷。计算 1+1，只输出【答案】2。"
    urls: list[str] = []
    with_image = config["supports_images"]
    if with_image:
        image = Image.new("RGB", (120, 70), "white")
        drawing = ImageDraw.Draw(image)
        for box in ((15, 20, 35, 40), (70, 20, 90, 40)):
            drawing.ellipse(box, fill="black")
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        urls = ["data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")]
        prompt = (
            "这是合成连接测试，不是用户试卷。计算 1+1，并数清图中黑色圆点个数。"
            "严格按“【答案】数值【图示】圆点个数”格式输出，不要解释。"
        )
    text, evidence = ai._request(config, prompt, urls, 12000, explicit_api=True, standalone=True)
    return text, evidence, with_image


def test(payload: dict) -> dict:
    config = save(payload)
    if not config["key_configured"]:
        raise ai.SettingsError("这个引擎还没有可用的 Key，请先在「API 配置」里填写。")
    try:
        text, evidence, with_image = _probe(config)
        if not ai._matches_probe_answer(text, with_image=with_image):
            raise ai.SettingsError("连接测试未通过：模型没有按约定格式回答。")
        if ai._needs_reasoning_evidence(config) and not evidence["thinking"]:
            raise ai.SettingsError("连接测试未返回思考内容。")
    except Exception as error:
        config["verified"] = False
        config["unverified_reason"] = str(error)[:160]
        _write(
            {
                key: config[key]
                for key in (
                    *SNAPSHOT_FIELDS,
                    "version",
                    "verified",
                    "verified_at",
                    "resolved_model",
                    "unverified_reason",
                )
            }
        )
        raise
    config["verified"] = True
    config["verified_at"] = timezone.now().isoformat()
    config["resolved_model"] = str(evidence.get("model") or config["model"])
    config["unverified_reason"] = ""
    _write(
        {
            key: config[key]
            for key in (*SNAPSHOT_FIELDS, "version", "verified", "verified_at", "resolved_model", "unverified_reason")
        }
    )
    return load()


def sync_from_verified_reading(provider: str, model: str, *, resolved_model: str = "") -> dict | None:
    """看图读题连接测试通过后，自动同步到录题推理引擎，避免同一份密钥重复测试。

    仅在满足以下条件时写入：
    - provider 同时支持视觉读题与录题推理，且本机已保存可用密钥；
    - model 合法、非纯文字模型，且符合录题引擎的思考策略（保证同步后 ready=True）；
    - 用户尚未显式验证过另一套可用的独立录题推理模型（不静默覆盖高级用户的独立配置）。
    """
    clean_provider = str(provider or "").strip()
    if clean_provider not in provider_catalog.VISION or clean_provider not in provider_catalog.ANSWER_DEFAULTS:
        return None
    defaults = provider_catalog.ANSWER_DEFAULTS[clean_provider]
    vision_spec = provider_catalog.VISION[clean_provider]
    candidate_model = str(model or "").strip() or str(vision_spec.get("default_model") or "").strip()
    if not provider_catalog.is_valid_model_id(candidate_model):
        return None
    if clean_provider == "minimax" and candidate_model in ai.MINIMAX_TEXT_MODELS:
        return None
    if ai.saved_key_status().get(clean_provider, {}).get("configured") is not True:
        return None
    thinking = bool(defaults.get("thinking", True))
    if candidate_model in NO_GENERIC_THINKING:
        thinking = False
    if not (thinking or candidate_model in NO_GENERIC_THINKING):
        return None
    base_url = str(defaults.get("base_url") or "").rstrip("/")
    if not base_url:
        return None

    existing = _read()
    if existing and existing.get("verified") is True and existing.get("synced_from") != "reading":
        current = load()
        if current.get("ready"):
            return None

    config = {
        "version": VERSION,
        "provider": clean_provider,
        "model": candidate_model,
        "base_url": base_url,
        "supports_images": True,
        "thinking": thinking,
        "reasoning_effort": "high",
        "verified": True,
        "verified_at": timezone.now().isoformat(),
        "resolved_model": str(resolved_model or candidate_model),
        "unverified_reason": "",
        "synced_from": "reading",
    }
    _write(config)
    loaded = load()
    return loaded if loaded.get("ready") else None


def sync_credential_change(changed_services: set[str]) -> None:
    """在统一凭据变更后同步录题推理引擎的校验状态；仅当所选服务密钥变动时重置已测试标记。"""
    if not changed_services:
        return
    existing = _read()
    if not existing or existing.get("provider") not in changed_services:
        return
    if not existing.get("verified"):
        return
    updated = {
        **existing,
        "verified": False,
        "verified_at": "",
        "resolved_model": "",
        "unverified_reason": "密钥已更新，请重新测试连接。",
    }
    _write(updated)
