"""1.26.13：给「看图读题」这一段补一个测试连接。

之前只有「标签与答案」那一段有测试按钮：老师填了看图读题的密钥，只能等真的读一份
资料才知道能不能用。这一段现在也有测试：发一张软件自己画的合成图（两个黑点），
问模型图里有几个点。

规矩和答题那边一致：
- 只发软件自己生成的合成图，不发老师的试卷、不带任何题库内容；
- 一次只测一家（老师勾了哪家就测哪家）；
- 密钥只从本机加密存储里取，测试完不落盘、不进日志；
- MinerU 没有公开的 Token 验证接口，测试不了 —— 那一段仍以保存成功为准。
"""

from __future__ import annotations

import base64
import io
import re

import requests
from PIL import Image, ImageDraw

from . import credential_settings, library_ai_settings, preferences, provider_catalog, readers
from .provider_catalog import VISION

# 每家看图服务的官方接口地址（读题 worker 用的就是这几个）。
SERVICE_URLS = {
    "minimax": readers.MINIMAX_DEFAULT_URL,
    "modelscope": readers.MODELSCOPE_URL,
    "siliconflow": readers.SILICONFLOW_URL,
    "nvidia": readers.NVIDIA_URL,
    "gemini": readers.GEMINI_URL,
    "zhipu": readers.ZHIPU_URL,
    "opencode_go": readers.OPENCODE_GO_URL,
}

PROMPT = "这是合成连接测试，不是用户试卷。图中一共有几个黑色圆点？请只输出一个阿拉伯数字，不要解释，不要其他文字。"


class ReadingTestError(Exception):
    """这次测试没法跑（不是服务商拒绝的那种失败）。"""


def _synthetic_image() -> str:
    """一张软件自己画的图：白底两个黑点。"""

    image = Image.new("RGB", (120, 70), "white")
    drawing = ImageDraw.Draw(image)
    for box in ((15, 20, 35, 40), (70, 20, 90, 40)):
        drawing.ellipse(box, fill="black")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _saved_model(service: str) -> str:
    try:
        configuration = preferences.load_configuration()
    except preferences.PreferenceError:
        configuration = None
    return readers.provider_model(service, configuration)


def _extract_response_text(body: object) -> tuple[str, bool]:
    """从视觉接口返回中提取可见正文，并标记是否因思考/截断导致正文为空。"""

    if not isinstance(body, dict):
        raise ValueError("invalid response body")
    choice = body["choices"][0]
    message = choice["message"]
    raw_content = message.get("content")
    if isinstance(raw_content, list):
        raw_text = "".join(part.get("text", "") for part in raw_content if isinstance(part, dict))
    elif raw_content is None:
        raw_text = ""
    else:
        raw_text = str(raw_content)
    cleaned = re.sub(r"<think>.*?</think>", "", raw_text, flags=re.S)
    cleaned = re.sub(r"<think>.*\Z", "", cleaned, flags=re.S).strip()
    has_reasoning = bool(str(message.get("reasoning_content") or "").strip()) or "<think>" in raw_text
    truncated = choice.get("finish_reason") == "length"
    return cleaned, (has_reasoning or truncated)


def _matches_expected_dot_count(text: str) -> bool:
    """判断连接测试正文是否明确回答了合成图里的 2 个黑点。"""

    candidate = (text or "").strip()
    while len(candidate) >= 2 and (
        (candidate.startswith("**") and candidate.endswith("**") and len(candidate) > 4)
        or (candidate.startswith("__") and candidate.endswith("__") and len(candidate) > 4)
        or (candidate[0] == candidate[-1] and candidate[0] in ("`", "$", "*"))
    ):
        step = 2 if candidate.startswith(("**", "__")) else 1
        candidate = candidate[step:-step].strip()
    return bool(
        re.fullmatch(
            r"(?:(?:【答案】|答案)\s*[：:]?\s*)?(?:【\s*[2２]\s*】|\[\s*[2２]\s*\]|[2２])(?:\s*个)?\s*[。.]?", candidate
        )
    )


def _safe_reply_preview(text: str, secret: str) -> str:
    preview = re.sub(r"\s+", " ", (text or "")).strip()
    if not preview:
        return ""
    if secret:
        preview = preview.replace(secret, "***")
    preview = library_ai_settings._SECRET_REDACT.sub("[已省略]", preview)
    return preview[:40] + "…" if len(preview) > 40 else preview


def test_reading_connection(service: str) -> dict:
    """Send one synthetic picture to the saved reading key and report the truth.

    Returns ``{"ok": bool, "message": str, "model": str}``.  A service that
    answers but miscounts the dots is reported as a failure with a plain
    sentence, because a model that cannot see is not usable as a reader.
    """

    if service not in SERVICE_URLS:
        raise ReadingTestError("这家服务没有可用的连接测试方式。")
    try:
        key = credential_settings.reveal_saved_key(service, 0)
    except credential_settings.CredentialStoreError as exc:
        raise ReadingTestError(str(exc)) from None
    if not key:
        raise ReadingTestError("这家还没有保存密钥，先把密钥填进去保存，再来测。")

    model = _saved_model(service)
    if not provider_catalog.is_valid_model_id(model):
        return {
            "ok": False,
            "model": model,
            "message": "模型 ID 格式不正确：不能含空格、网址或特殊符号；请从推荐模型列表重选，或填写该渠道支持的模型 ID。",
        }
    messages = [
        {
            "role": "user",
            "content": [
                {"type": "text", "text": PROMPT},
                {"type": "image_url", "image_url": {"url": _synthetic_image()}},
            ],
        }
    ]
    # 复用正式读题请求构造：为魔搭关闭 enable_thinking、为 MiniMax 关闭 thinking，
    # 避免思考模型在探测时把输出配额全耗在思维链里而返回空正文。
    url, payload, optional = readers._request(readers.Engine(service, model), messages, 1024)
    variants = [payload]
    if optional:
        variants.append({k: v for k, v in payload.items() if k not in optional})

    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        **provider_catalog.request_headers(url),
    }
    response = None
    try:
        for index, body_payload in enumerate(variants):
            response = requests.post(url, json=body_payload, timeout=(10, 90), allow_redirects=False, headers=headers)
            if response.status_code == 400 and index < len(variants) - 1:
                continue
            break
    except requests.Timeout:
        return {"ok": False, "model": model, "message": "连不上这家服务商：请求超时了。稍后再试一次，或先看看网络。"}
    except requests.ConnectionError:
        return {"ok": False, "model": model, "message": "连不上这家服务商：网络不通或地址被挡住了。"}
    except requests.RequestException:
        return {"ok": False, "model": model, "message": "连接测试请求未能发出：请检查本机网络或密钥格式。"}

    assert response is not None
    detail = library_ai_settings._upstream_error_detail(response)
    if response.status_code in (401, 403):
        detail_lower = detail.lower()
        if "email verification" in detail_lower or "complete your profile" in detail_lower:
            return {
                "ok": False,
                "model": model,
                "message": f"魔搭账号尚未完成邮箱验证：请先登录魔搭官网完善个人资料并完成邮箱验证，再回来测试（{detail}）。",
            }
        if (
            "bind" in detail_lower and any(tok in detail_lower for tok in ("aliyun", "alibaba", "real"))
        ) or "实名" in detail:
            return {
                "ok": False,
                "model": model,
                "message": f"魔搭账号尚未完成阿里云实名绑定：请先在魔搭官网绑定已实名的阿里云账号，再回来测试（{detail}）。",
            }
        suffix = f"（{detail}）" if detail else ""
        return {
            "ok": False,
            "model": model,
            "message": f"密钥没通过：这家服务商不认这串密钥（可能复制少了、有多余空格，或已经过期）{suffix}。",
        }
    if response.status_code == 429:
        suffix = f"（{detail}）" if detail else ""
        return {
            "ok": False,
            "model": model,
            "message": f"这家服务商现在不接请求：额度用完了，或者请求太频繁{suffix}。稍后再试。",
        }
    if response.status_code >= 400:
        reason = f"：{detail}" if detail else ""
        lowered = detail.lower()
        model_not_found = response.status_code == 404 or any(
            tok in lowered for tok in ("not found", "no such model", "does not exist", "model not", "unknown model")
        )
        if model_not_found:
            return {
                "ok": False,
                "model": model,
                "message": f"当前模型「{model}」在{VISION[service]['label']}渠道不可用（HTTP {response.status_code}{reason}）：模型 ID 不存在或已下线，请从推荐模型列表重选。",
            }
        return {
            "ok": False,
            "model": model,
            "message": f"这家服务商拒绝了这次请求（HTTP {response.status_code}{reason}）。多半是模型名不对，或这个账号没开通这个模型。",
        }

    try:
        body = response.json()
        text, thinking_exhausted = _extract_response_text(body)
    except (ValueError, KeyError, IndexError, TypeError):
        return {"ok": False, "model": model, "message": "服务有回应，但没给出可读的答案。"}
    if not text and thinking_exhausted:
        return {
            "ok": False,
            "model": model,
            "message": "服务有回应，但模型在思考过程中未输出正文答案；请检查所选模型是否为纯思考模型或改选非思考版本。",
        }
    if _matches_expected_dot_count(text):
        return {
            "ok": True,
            "model": model,
            "message": f"连接成功：{VISION[service]['label']} 的 {model} 能用，也看得懂图片。",
        }
    preview = _safe_reply_preview(text, key)
    actual = f"（模型回复：「{preview}」）" if preview else "（模型返回了空内容）"
    return {
        "ok": False,
        "model": model,
        "message": f"服务有回应，但没数对图里的点{actual}：这个模型可能看不懂图片（纯文字模型），或者还没开通多模态。",
    }
