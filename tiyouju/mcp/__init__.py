"""MCP 服务器：表驱动注册表与 JSON-RPC 协议处理入口。"""

from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

from ..core import VERSION, Client, CliError
from . import assistant, figures, intake, library, system
from .compact import COMPACT_INSTRUCTIONS, build_compact_registry
from .registry import CARD, CORE_INSTRUCTIONS, MCP_CORE_TOOL_NAMES, MCP_INSTRUCTIONS, MCP_PROFILES, PAPER, McpRegistry


def _build_registry() -> McpRegistry:
    reg = McpRegistry()
    system.register(reg)
    intake.register_intake(reg)
    figures.register(reg)
    intake.register_review(reg)
    library.register(reg)
    assistant.register(reg)
    library.register_folders(reg)
    intake.register_scanning(reg)
    return reg


_REGISTRY = _build_registry()
MCP_TOOLS: list[tuple[str, str, dict]] = list(_REGISTRY.tools)
MCP_HANDLERS = dict(_REGISTRY.handlers)
_COMPACT_REGISTRY, COMPACT_TOOL_MAPPING, LEGACY_TO_COMPACT = build_compact_registry(_REGISTRY)
MCP_COMPACT_TOOLS: list[tuple[str, str, dict]] = list(_COMPACT_REGISTRY.tools)
MCP_COMPACT_TOOL_NAMES = frozenset(name for name, _, _ in MCP_COMPACT_TOOLS)
MCP_ALL_HANDLERS = {**MCP_HANDLERS, **_COMPACT_REGISTRY.handlers}


def resolve_mcp_profile(profile: str | None = None) -> str:
    raw = profile if profile is not None else os.environ.get("TIYOUJU_MCP_PROFILE")
    normalized = (raw or "core").strip().lower()
    if normalized not in MCP_PROFILES:
        raise CliError(f"不支持的 MCP profile：{raw}（可选 compact、core 或 full）")
    return normalized


def mcp_tools_for_profile(profile: str | None = None) -> list[tuple[str, str, dict]]:
    resolved = resolve_mcp_profile(profile)
    if resolved == "compact":
        return list(MCP_COMPACT_TOOLS)
    if resolved == "full":
        return list(MCP_TOOLS)
    return [tool for tool in MCP_TOOLS if tool[0] in MCP_CORE_TOOL_NAMES]


def mcp_call(
    client: Client, name: str, arguments: dict, *, profile: str | None = None
) -> tuple[dict | list, list[str]]:
    """Run one tool; return (result, image paths to attach)."""
    handler = MCP_ALL_HANDLERS.get(name)
    if handler is None:
        raise CliError(f"没有这个工具：{name}")
    return handler(client, arguments or {}, profile)


def mcp_reply(message_id, result=None, error=None) -> dict:
    reply = {"jsonrpc": "2.0", "id": message_id}
    if error is not None:
        reply["error"] = error
    else:
        reply["result"] = result
    return reply


def mcp_handle(client: Client, message: dict, *, profile: str | None = None) -> dict | None:
    method = message.get("method")
    message_id = message.get("id")
    if message_id is None:  # notifications need no answer
        return None
    params = message.get("params") or {}
    if method == "initialize":
        client_name = (params.get("clientInfo") or {}).get("name")
        if client_name and not os.environ.get("TIYOUJU_AGENT"):
            client.agent = str(client_name)[:40]
        resolved_profile = resolve_mcp_profile(profile)
        instructions = (
            COMPACT_INSTRUCTIONS
            if resolved_profile == "compact"
            else CORE_INSTRUCTIONS
            if resolved_profile == "core"
            else MCP_INSTRUCTIONS
        )
        return mcp_reply(
            message_id,
            {
                "protocolVersion": params.get("protocolVersion") or "2025-06-18",
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": "tiyouju", "title": "题有据", "version": VERSION},
                "instructions": instructions,
            },
        )
    if method == "ping":
        return mcp_reply(message_id, {})
    if method == "tools/list":
        return mcp_reply(
            message_id,
            {
                "tools": [
                    {"name": name, "description": description, "inputSchema": schema}
                    for name, description, schema in mcp_tools_for_profile(profile)
                ]
            },
        )
    if method == "tools/call":
        name = params.get("name", "")
        try:
            result, image_paths = mcp_call(client, name, params.get("arguments") or {}, profile=profile)
        except CliError as error:
            if error.error_code or error.details:
                err_obj = {"error": str(error)}
                if error.error_code:
                    err_obj["code"] = error.error_code
                if error.details:
                    err_obj.update(error.details)
                text = json.dumps(err_obj, ensure_ascii=False)
            else:
                text = str(error)
            return mcp_reply(message_id, {"content": [{"type": "text", "text": text}], "isError": True})
        if isinstance(result, dict) and "__mcp_text__" in result:
            content = [{"type": "text", "text": str(result.get("__mcp_text__") or "")}]
            meta = result.get("meta")
            if meta:
                content.append({"type": "text", "text": json.dumps(meta, ensure_ascii=False, indent=1)})
        else:
            content = [{"type": "text", "text": json.dumps(result, ensure_ascii=False, indent=1)}]
        for path in image_paths:
            content.append(
                {
                    "type": "image",
                    "mimeType": "image/png",
                    "data": base64.b64encode(Path(path).read_bytes()).decode("ascii"),
                }
            )
        return mcp_reply(message_id, {"content": content, "isError": False})
    return mcp_reply(message_id, error={"code": -32601, "message": f"Method not found: {method}"})


def run_mcp(client: Client, stdin=None, stdout=None, *, profile: str | None = None) -> int:
    resolved_profile = resolve_mcp_profile(profile)
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            reply = mcp_reply(None, error={"code": -32700, "message": "Parse error"})
        else:
            if not isinstance(message, dict):
                reply = mcp_reply(None, error={"code": -32600, "message": "Invalid request"})
            else:
                try:
                    reply = mcp_handle(client, message, profile=resolved_profile)
                except Exception as error:  # keep the server alive for the next call
                    reply = mcp_reply(message.get("id"), error={"code": -32603, "message": str(error)})
        if reply is not None:
            stdout.write(json.dumps(reply, ensure_ascii=False) + "\n")
            stdout.flush()
    return 0


__all__ = [
    "CARD",
    "COMPACT_INSTRUCTIONS",
    "COMPACT_TOOL_MAPPING",
    "CORE_INSTRUCTIONS",
    "LEGACY_TO_COMPACT",
    "MCP_ALL_HANDLERS",
    "MCP_COMPACT_TOOL_NAMES",
    "MCP_COMPACT_TOOLS",
    "MCP_CORE_TOOL_NAMES",
    "MCP_HANDLERS",
    "MCP_INSTRUCTIONS",
    "MCP_PROFILES",
    "MCP_TOOLS",
    "McpRegistry",
    "PAPER",
    "mcp_call",
    "mcp_handle",
    "mcp_reply",
    "mcp_tools_for_profile",
    "resolve_mcp_profile",
    "run_mcp",
]
