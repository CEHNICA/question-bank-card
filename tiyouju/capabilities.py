"""Derive assistant discovery from the live argparse and MCP registries."""

from __future__ import annotations

import argparse
from urllib.parse import urlsplit

from .core import VERSION, CliError


def runtime_facts(client):
    if client is None:
        return {"state": "offline"}
    url = urlsplit(client.url)
    if url.hostname not in {"127.0.0.1", "::1", "localhost"} or url.scheme not in {"http", "https"}:
        raise CliError("仅允许诊断本机题有据")
    if not client.running():
        return {"state": "not_running", "next": "tiyouju start"}
    try:
        info = client.get("/api/assistant/capabilities", timeout=4)
    except (CliError, ValueError):
        # Older hosts have no discovery endpoint. Never infer support from CLI version.
        return {
            "state": "unverified",
            "app_version": client.get("/api/status").get("app_version"),
            "next": "当前主程序未提供能力报告，请核对安装版本及本机服务。",
        }
    if not isinstance(info, dict) or info.get("schema_version") != 1:
        return {"state": "unverified"}
    lan = info.get("lan") or {}
    plugin = info.get("companion") or {}
    return {
        "state": "connected",
        "app_version": info.get("app_version"),
        "version_match": info.get("app_version") == VERSION,
        "features": info.get("features", []),
        "companion": {"enabled": plugin.get("enabled"), "installed_version": plugin.get("installed_version")},
        "lan": {key: lan.get(key) for key in ("enabled", "listening", "whiteboard_write")},
    }


def cmd_lan_status(client, args):
    info = runtime_facts(client)
    if info["state"] != "connected":
        return info
    lan = info["lan"]
    return {
        "app_version": info["app_version"],
        **lan,
        "settings": client.url.rstrip("/") + "/settings#lan",
        "next": "电脑端偏好设置 → 局域网访问。需要写字时另开手写协作。"
        if not lan["enabled"] or lan["listening"]
        else "已开但未监听，请检查电脑网络与设置页提示。",
    }


def discover(client, profile=None, query=""):
    # Deferred to avoid a cycle when commands imports the MCP profiles.
    from .commands import build_parser
    from .mcp import COMPACT_TOOL_MAPPING, mcp_tools_for_profile, resolve_mcp_profile
    from .startup import SKILL_TOPICS

    if not isinstance(query, str) or len(query) > 100:
        raise CliError("请输入不超过 100 字的命令、工具名或关键词")
    term = query.strip().casefold()
    resolved = resolve_mcp_profile(profile)
    parser = build_parser()
    actions = next(a for a in parser._actions if isinstance(a, argparse._SubParsersAction))
    commands = sorted(actions.choices)
    tools = mcp_tools_for_profile(resolved)
    result = {
        "schema_version": 1,
        "cli_version": VERSION,
        "skill_topics": list(SKILL_TOPICS),
        "runtime": runtime_facts(client),
        "profile": resolved,
        "command_count": len(commands),
        "tool_count": len(tools),
        "commands": commands,
        "tools": [item[0] for item in tools],
    }
    if term:
        help_by_name = {a.dest: a.help or "" for a in actions._choices_actions}
        result["commands"] = [
            {"name": name, "summary": help_by_name.get(name, ""), "usage": actions.choices[name].format_usage().strip()}
            for name in commands
            if term in (name + " " + help_by_name.get(name, "")).casefold()
        ]
        result["tools"] = [
            {"name": name, "description": desc, "inputSchema": schema}
            for name, desc, schema in tools
            if term in (name + " " + desc).casefold()
            or (
                resolved == "compact"
                and any(term in legacy.casefold() for legacy in COMPACT_TOOL_MAPPING.get(name, ()))
            )
        ]
    return result


def cmd_capabilities(client, args):
    return discover(client, args.profile, args.query)
