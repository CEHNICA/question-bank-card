"""JEV 任务路由：先判断这份资料该走哪条处理路线。

JEV 是一个只做“类型化判断”的模型：给它一张预览图和几个选项，它返回
每个选项的概率，不生成整段文字。它适合在导入开始时回答“这是单题、
多题、整页扫描，还是应该手工框题”，比直接让读题模型先读一遍再发现
拆不开要便宜、也快得多。

这里只做路由，不做识读。路由失败、没有 OpenCode Go 读数密钥、JEV
不可用或置信度不够时，一律返回 None，让原来的自动流程继续跑；不能让
一个辅助判断把导入卡住。
"""

from __future__ import annotations

import base64
import io
import logging
import os
import sys
import time
import uuid
from typing import Any

import requests
from PIL import Image, ImageOps

from . import credential_settings, provider_catalog

logger = logging.getLogger(__name__)

MODEL = "jev-1.14"
# OpenCode Go 的 System One 决策端点与 chat 端点不同；决策请求不需要
# x-opencode-session，只需要 Go 的 Bearer key。
SYSTEMONE_URL = "https://opencode.ai/inference/go/systemone/v1/systemone"
IMAGE_MAX_SIDE = 1568
IMAGE_MIN_SIDE = 280
# A quick paste of a small single-question screenshot does not need an extra
# network round trip; the existing reader handles it.  Only route images large
# enough to plausibly hold a whole page or several questions.
ROUTING_MIN_PIXELS = 700_000
ROUTING_MIN_SIDE = 1200
REQUEST_TIMEOUT = (3, 8)

ROUTE_CRITERIA = {
    "vision_single": "单题或少量题目的截图，直接整图看图识读即可。",
    "vision_multi": "一张图里有几道或整页多道题，需要先拆成多张题卡。",
    "mineru": "多页扫描件或整卷，需要云端版面解析和切题。",
    "manual": "拍歪、模糊、手写为主、非题目或无法可靠自动识别，应保留原页手工框题。",
}
OPTION_COUNT_CRITERIA = {
    "three": "原卷只印了 A、B、C（没有 D）",
    "four": "原卷印了 A、B、C、D（或更多）",
    "unknown": "看不清或无法判断",
}


def _preview(image: Image.Image) -> tuple[str, str]:
    """Return (format, base64) for a JEV-sized JPEG preview.

    JEV rejects images smaller than 280 px on either side and does not resize
    them.  A phone photo is normally large enough; a tiny screenshot is scaled
    up just enough to pass the minimum.
    """

    prepared = ImageOps.exif_transpose(image).convert("RGB")
    prepared.thumbnail((IMAGE_MAX_SIDE, IMAGE_MAX_SIDE), Image.Resampling.LANCZOS)
    if min(prepared.size) < IMAGE_MIN_SIDE:
        factor = IMAGE_MIN_SIDE / max(1, min(prepared.size))
        if max(prepared.size) * factor <= IMAGE_MAX_SIDE:
            prepared = prepared.resize(
                (max(1, round(prepared.width * factor)), max(1, round(prepared.height * factor))),
                Image.Resampling.LANCZOS,
            )
        else:
            # A very long, thin strip cannot be scaled up without exceeding the
            # longest-side limit.  Pad the short side with white instead; JEV
            # still sees the whole strip and the request stays valid.
            if prepared.width >= prepared.height:
                target = (prepared.width, IMAGE_MIN_SIDE)
            else:
                target = (IMAGE_MIN_SIDE, prepared.height)
            canvas = Image.new("RGB", target, "white")
            canvas.paste(prepared, ((target[0] - prepared.width) // 2, (target[1] - prepared.height) // 2))
            prepared = canvas
    buffer = io.BytesIO()
    prepared.save(buffer, format="JPEG", quality=88, optimize=True)
    return "jpg", base64.b64encode(buffer.getvalue()).decode("ascii")


def is_routing_candidate(image: Image.Image) -> bool:
    """Cheap local gate before spending a JEV request (and upload seconds).

    A 700×500 paste is almost always one question; the normal reader is the
    right path.  A photographed page or a wide multi-question screenshot is
    large enough to benefit from routing.
    """

    width, height = image.size
    return max(width, height) >= ROUTING_MIN_SIDE and width * height >= ROUTING_MIN_PIXELS


def _saved_key() -> str:
    try:
        return credential_settings.reveal_saved_key("opencode_go", 0)
    except Exception:
        return ""


def decide(image: Image.Image, *, note: str = "") -> dict[str, Any] | None:
    """Ask JEV which route this single image should take.

    Returns a plain, JSON-safe dict, or None when routing is unavailable.
    Never raises: the import path must keep working without this helper.
    """

    key = _saved_key()
    if not key:
        return None
    if os.environ.get("QB_TASK_ROUTER", "").strip().lower() in {"0", "off", "false", "no"}:
        return None
    # Unit tests run with ``manage.py test``.  They must never send their
    # synthetic pages to a real external decision service (or block on the
    # network); a test that exercises the router sets QB_TASK_ROUTER=1 and
    # mocks the HTTP call.
    if sys.argv[1:2] == ["test"] and os.environ.get("QB_TASK_ROUTER") != "1":
        return None
    try:
        image_format, image_data = _preview(image)
    except Exception:
        logger.info("JEV routing skipped: preview could not be prepared")
        return None
    reference = uuid.uuid4().hex
    body: dict[str, Any] = {
        "model": MODEL,
        "state": {"image": reference, "note": note or "用户上传的一份数学资料预览图，可能是截图、照片或整页试卷。"},
        "assets": {reference: {"type": "image", "format": image_format, "data_base64": image_data}},
        "questions": {
            "route": {"type": "choice", "instructions": "这份资料最适合先走哪条处理路线？", "criteria": ROUTE_CRITERIA},
            "multiple_questions": {"type": "noul", "instructions": "图中包含两道或以上互相独立的印刷题目。"},
            "two_page_spread": {"type": "noul", "instructions": "图片是左右并排的两页（中间有装订缝或中缝）。"},
            "needs_strong_reader": {
                "type": "noul",
                "instructions": "图中的文字密集、字号小或拍摄倾斜，普通快速识读模型可能读不全，需要更强的看图模型。",
            },
        },
    }
    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "TypeSafe-Danger-Zone-Images": "true",
        "User-Agent": provider_catalog.OPENCODE_GO_USER_AGENT,
    }
    started = time.monotonic()
    try:
        response = requests.post(SYSTEMONE_URL, headers=headers, json=body, timeout=REQUEST_TIMEOUT)
    except requests.RequestException:
        logger.info("JEV routing skipped: request failed")
        return None
    if response.status_code != 200:
        logger.info("JEV routing skipped: HTTP %s", response.status_code)
        return None
    try:
        payload = response.json()
        if not isinstance(payload, dict):
            return None
        answers = _as_dict(payload.get("answers"))
        if not answers:
            return None
        route = _as_dict(answers.get("route"))
        choice = route.get("choice")
        if choice not in ROUTE_CRITERIA:
            return None
        probabilities = _as_dict(route.get("probabilities"))
        multiple = _as_dict(answers.get("multiple_questions"))
        spread = _as_dict(answers.get("two_page_spread"))
        strong = _as_dict(answers.get("needs_strong_reader"))
        usage = _as_dict(payload.get("usage"))
        return {
            "model": str(payload.get("model") or MODEL),
            "route": choice,
            "confidence": _probability(route.get("confidence")),
            "probabilities": {name: _probability(probabilities.get(name)) for name in ROUTE_CRITERIA},
            "multiple_questions": _probability(multiple.get("noul")),
            "two_page_spread": _probability(spread.get("noul")),
            "needs_strong_reader": _probability(strong.get("noul")),
            "input_tokens": int(usage.get("input_tokens") or 0),
            "elapsed_ms": round((time.monotonic() - started) * 1000),
        }
    except (TypeError, ValueError):
        logger.info("JEV routing skipped: response could not be parsed")
        return None


def audit_options(image: Image.Image, items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Ask JEV how many printed option letters each choice question has.

    This is a separate, cheap System One call after the read.  It does not
    transcribe anything; it only answers “three / four / unknown” for the
    cards that already exist.  The caller uses it to flag a fourth option that
    the reader may have padded in, and to flag choice questions with no options.
    """

    key = _saved_key()
    if not key or not items:
        return {}
    if os.environ.get("QB_TASK_ROUTER", "").strip().lower() in {"0", "off", "false", "no"}:
        return {}
    if sys.argv[1:2] == ["test"] and os.environ.get("QB_TASK_ROUTER") != "1":
        return {}
    try:
        image_format, image_data = _preview(image)
    except Exception:
        return {}
    reference = uuid.uuid4().hex
    questions: dict[str, dict[str, Any]] = {}
    mapping: dict[str, str] = {}
    for index, item in enumerate(items[:40]):
        name = f"q{index}"
        snippet = " ".join(str(item.get("stem") or "").split())[:90]
        questions[name] = {
            "type": "choice",
            "instructions": (
                f"在图中找到题干以「{snippet}」开头的那道题；"
                "它原卷印刷的选项字母有几个？只按原卷印出的 A/B/C/D 字母判断。"
            ),
            "criteria": OPTION_COUNT_CRITERIA,
        }
        mapping[name] = str(item.get("key") or "")
    body: dict[str, Any] = {
        "model": MODEL,
        "state": {"image": reference, "note": "核对选择题原卷印刷了几个选项字母。"},
        "assets": {reference: {"type": "image", "format": image_format, "data_base64": image_data}},
        "questions": questions,
    }
    headers = {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "TypeSafe-Danger-Zone-Images": "true",
        "User-Agent": provider_catalog.OPENCODE_GO_USER_AGENT,
    }
    try:
        response = requests.post(SYSTEMONE_URL, headers=headers, json=body, timeout=REQUEST_TIMEOUT)
    except requests.RequestException:
        logger.info("JEV option audit skipped: request failed")
        return {}
    if response.status_code != 200:
        logger.info("JEV option audit skipped: HTTP %s", response.status_code)
        return {}
    try:
        payload = response.json()
        if not isinstance(payload, dict):
            return {}
        answers = _as_dict(payload.get("answers"))
        result: dict[str, dict[str, Any]] = {}
        for name, card_key in mapping.items():
            if not card_key:
                continue
            answer = _as_dict(answers.get(name))
            choice = answer.get("choice")
            if choice not in OPTION_COUNT_CRITERIA:
                continue
            probabilities = _as_dict(answer.get("probabilities"))
            result[card_key] = {
                "choice": choice,
                "probability": _probability(probabilities.get(choice)),
                "confidence": _probability(answer.get("confidence")),
            }
        return result
    except (TypeError, ValueError):
        logger.info("JEV option audit skipped: response could not be parsed")
        return {}


def _as_dict(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _probability(value: object) -> float:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if not isinstance(value, (int, float, str)):
        return 0.0
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    return max(0.0, min(1.0, number))


def route_plan(
    decision: dict[str, Any] | None, *, single_image: bool, allow_cloud: bool, cloud_ready: bool
) -> dict[str, Any]:
    """Turn a JEV answer into the plan fields the import already understands.

    Only one-page images are routed here: a multi-page PDF has its own native
    text/MinerU decision, and sending just the first page to JEV would hide the
    rest of the document.

    The thresholds are deliberately conservative.  A low-confidence ``choice``
    alone never overrides the existing flow; a clear “multiple questions” or
    “needs a stronger reader” answer can still steer a single image, because
    those are the cases that produced a green card containing only question 1.
    """

    if not decision or not single_image:
        return {}
    route = decision.get("route")
    confidence = _probability(decision.get("confidence"))
    multiple = _probability(decision.get("multiple_questions"))
    spread = _probability(decision.get("two_page_spread"))
    strong = _probability(decision.get("needs_strong_reader"))

    if route == "mineru" and confidence >= 0.55 and allow_cloud and cloud_ready:
        return {"mode": "mineru", "why": "JEV 判断这是整页/整卷扫描，改走 MinerU 版面解析。"}
    if route == "manual" and confidence >= 0.55:
        return {"mode": "manual", "why": "JEV 判断这张图不适合可靠自动识读，保留原页手工框题。"}
    if route == "vision_multi" or multiple >= 0.65:
        return {
            "mode": "vision_direct",
            "strong_reader": bool(strong >= 0.6 or spread >= 0.6 or multiple >= 0.8),
            "why": "JEV 判断图中有多道题；先整图识读，并优先用更强的读图模型拆题。"
            if strong >= 0.6 or spread >= 0.6 or multiple >= 0.8
            else "JEV 判断图中有多道题。",
        }
    if route == "vision_single" and multiple <= 0.35:
        return {
            "mode": "vision_direct",
            "strong_reader": bool(strong >= 0.7),
            "why": "JEV 判断这是单题/少量题目截图，直接整图识读。",
        }
    return {}
