"""MCP 工具模块：system。"""

from __future__ import annotations

from typing import Any

from ..capabilities import cmd_lan_status, discover
from ..core import Client, CliError
from ..startup import CHECKERS, PLANS, READERS, SKILL_TOPICS, cmd_config, cmd_skill, cmd_start, cmd_status
from .registry import McpRegistry, _ns, _schema


def _handle_skill_guide(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    topic = a.get("topic", "start")
    if not isinstance(topic, str) or topic not in SKILL_TOPICS:
        raise CliError("请选择已注册的技能主题。")
    return cmd_skill(None, _ns(topic=topic)), []


def _handle_capabilities(client: Client, a: dict[str, Any], profile: str | None) -> tuple[dict | list, list[str]]:
    return discover(client, profile, a.get("query", "")), []


def _handle_lan_status(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_lan_status(client, _ns()), []


def _handle_status(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_status(client, _ns()), []


def _handle_start_app(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_start(client, _ns(timeout=90)), []


def _handle_configure_reading(client: Client, a: dict[str, Any], _profile: str | None) -> tuple[dict | list, list[str]]:
    return cmd_config(
        client, _ns(reader=a.get("reader"), checker=a.get("checker"), minimax_plan=a.get("minimax_plan"))
    ), []


def register(reg: McpRegistry) -> None:
    """系统状态、能力发现、技能指南与阅读配置。"""
    reg.add(
        "skill_guide",
            "按主题读安装版操作指南。start 导航，fast 快速录卷（整卷一屏流水线），export 豆包端到端成卷，connect 版本与局域网，intake 录题，multiquestion 豆包多题截图，question 逐题工作流，figures 配图清稿，library 题库，onenote-review 批改。",
            _schema({"topic": {"type": "string", "enum": list(SKILL_TOPICS)}}),
        _handle_skill_guide,
    )
    reg.add(
        "capabilities",
            "核对主程序、插件、CLI 版本。按关键词查本档位命令和工具参数。",
            _schema({"query": {"type": "string", "maxLength": 100}}),
        _handle_capabilities,
    )
    reg.add(
        "lan_status", "只读检查局域网监听、手写白板权限和本机设置入口，不返回配对码。", _schema({}),
        _handle_lan_status,
    )
    reg.add(
        "status", "看题有据是否在运行、密钥是否填好、有多少试卷。", _schema({}),
        _handle_status,
    )
    reg.add(
        "start_app", "题有据没开时把它打开。", _schema({}),
        _handle_start_app,
    )
    reg.add(
        "configure_reading",
            "看或改读题方式（先征得使用者同意）。reader=assistant：没有看图密钥时由你对照原卷核对 MinerU 的初稿；"
            "或选 modelscope（免费）、minimax、siliconflow。不传参数就只看现状。",
            _schema(
                {
                    "reader": {"type": "string", "enum": list(READERS)},
                    "checker": {"type": "string", "enum": list(CHECKERS)},
                    "minimax_plan": {"type": "string", "enum": list(PLANS)},
                }
            ),
        _handle_configure_reading,
    )
