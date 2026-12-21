"""功能开关：设置页“功能开关”里的几项，存在数据目录的 features.json。

网页和后台工作者共用同一个数据目录，所以两边读到的是同一份开关。
文件里没有密钥。缺文件、文件坏了都按默认值处理，不影响读题。
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
from pathlib import Path

from django.conf import settings

FEATURES = {
    # 默认开：只挪格式、不改字。
    "origin_split": {
        "default": True,
        "label": "拆出题源",
        "help": "题干开头的“[2026××中学月考]”“（2025·北京·期中）”放到“题源”里，组卷打印时不印。",
    },
    "chinese_quotes": {
        "default": True,
        "label": "中文引号",
        "help": '中文句子里的英文双引号 "…" 换成 “…”。公式里的不动。',
    },
    "full_width_punctuation": {
        "default": True,
        "label": "中文标点",
        "help": "中文句子里的半角 . , ; : ? ! 换成全角。，；：？！。公式、坐标、比例、选项字母和数字里的半角标点不动。",
    },
    # 默认开：只把压到字的切线挪到空白，不改题面；失败保持原样。
    "native_ink_snap": {
        "default": True,
        "label": "切点按墨迹校正",
        "help": "默认开启：本地文字层切题后，若切线压到字，自动挪到附近空白；只改范围，不改题面。识别不清时保持原样。",
    },
    # 默认开：只复核存疑卡，结果仍需人工通过。
    "doubt_zoom_recheck": {
        "default": True,
        "label": "存疑卡自动放大复核",
        "help": "识别不完整、读取报错或 MinerU 旁证有差异的卡，自动从原卷放大重读一次。优先换一家模型；只有一家时用同模型独立复核，并以 MinerU 旁证决定是否更新题面。仍不自动通过或入库，每段范围只自动复核一次。",
    },
    # 默认关：要用的时候再打开。
    "subquestions": {
        "default": False,
        "label": "显示小问数",
        "help": "题库里标出“含 2 小问”，以后按小问布置作业时用。",
    },
    "knowledge_tags": {
        "default": False,
        "label": "知识点标签",
        "help": "默认关闭。开启后可调用已配置模型或 AI 助手从目录中筛选建议标签；AI 标签需人工点击采纳后才成为正式标签。",
    },
    "auto_tag_background": {
        "default": False,
        "label": "无标签题目后台自动补标签",
        "help": "开启后且已配置可用模型 API 时，后台会以低优先级逐批为尚未贴标签的题目生成候选标签；手动单题点击会插队到最前面，结果仍需人工采纳。",
    },
    "ai_answer": {
        "default": False,
        "label": "AI 参考答案",
        "help": "默认关闭。开启后由当前豆包或 AI 助手为没有原卷答案的题生成参考并写回，无需额外豆包 API。可选独立模型；结果标着“AI 参考 · 未核对”，与原卷答案分开。",
    },
    "ai_auto_route": {
        "default": False,
        "label": "跨服务自动路由（多免费 API 池）",
        "help": "开启后，已填写密钥的服务商自动组成统一路由池：某家触发限流、拥堵或额度不足时自动切换下一家可用服务继续生成或读题；无配图纯文题优先使用免费高配额服务。",
    },
}
# Keep removed switches readable as false so an old features.json cannot
# silently re-enable retired behavior after updating the app.
DEFAULTS = {**{key: spec["default"] for key, spec in FEATURES.items()}, "double_read": False, "auto_backup": False}
PUBLIC_KEYS = frozenset(FEATURES)

_lock = threading.Lock()
_cache: dict = {"path": None, "sig": None, "values": None}


class FeatureError(ValueError):
    pass


def path() -> Path:
    explicit = os.environ.get("QB_FEATURES_FILE", "").strip()
    if explicit:
        return Path(explicit).resolve()
    return (Path(settings.DATA_ROOT) / "features.json").resolve()


def _read(target: Path) -> dict:
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def load() -> dict[str, bool]:
    """Current switches; unknown keys and non-boolean values fall back to the defaults."""
    target = path()
    try:
        st = target.stat()
        # Windows mtime granularity (~15ms) lets two consecutive writes share the same
        # st_mtime_ns; include size and inode so rapid updates/corruption bust the cache.
        sig: tuple[int, int, int] | None = (st.st_mtime_ns, st.st_size, st.st_ino)
    except OSError:
        sig = None
    with _lock:
        if _cache["path"] == target and _cache["sig"] == sig and _cache["values"] is not None:
            return dict(_cache["values"])
    stored = _read(target) if sig is not None else {}
    values: dict[str, bool] = {
        key: bool(stored[key]) if isinstance(stored.get(key), bool) else bool(default)
        for key, default in DEFAULTS.items()
    }
    values["double_read"] = False
    values["auto_backup"] = False
    with _lock:
        _cache.update(path=target, sig=sig, values=dict(values))
    return values


def enabled(name: str) -> bool:
    return bool(load().get(name, DEFAULTS.get(name, False)))


def save(changes) -> dict[str, bool]:
    """Change some switches (others keep their value) and return all of them."""
    if not isinstance(changes, dict) or not changes:
        raise FeatureError("请提供要修改的开关")
    unknown = set(changes) - PUBLIC_KEYS
    if unknown:
        raise FeatureError("没有这个开关：" + "、".join(sorted(unknown)))
    if not all(isinstance(value, bool) for value in changes.values()):
        raise FeatureError("开关只能是 true 或 false")
    values = {**load(), **changes, "double_read": False, "auto_backup": False}
    target = path()
    target.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(prefix=".features-", suffix=".json", dir=str(target.parent))
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as stream:
            json.dump(values, stream, ensure_ascii=False, indent=2)
        os.replace(temporary, target)
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise
    with _lock:
        _cache.update(path=None, sig=None, values=None)
    return load()


def describe() -> list[dict]:
    """The switches with their labels, for the settings page and tiyouju."""
    values = load()
    return [
        {"key": key, "label": spec["label"], "help": spec["help"], "default": spec["default"], "enabled": values[key]}
        for key, spec in FEATURES.items()
    ]
