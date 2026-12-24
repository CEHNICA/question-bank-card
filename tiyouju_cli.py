"""tiyouju：让 AI 助手（豆包、Claude、Codex、Trae……）完整操作题有据的命令行。

题有据打开后在本机 127.0.0.1 上有一个服务，网页界面就是通过它干活的。
这个命令行调用同一套服务：上传卷子、等它读完、看每道题的原卷截图和读出的
文字、改字、处理配图、打勾、入库、查题库。``tiyouju mcp`` 把同样的能力
做成 MCP 服务器，给支持 MCP 的 AI 用。

只用 Python 标准库，打包成 ``tiyouju.exe`` 和题有据放在同一个文件夹。

实现拆在同目录的 ``tiyouju/`` 包里（core 底座 / startup 启动配置 / ingest 录题 /
library 读库 / assistant 助手协同 / folders 文件夹 / scanning 切题 / mcp MCP 服务器 /
commands 命令表）。本文件只做门面：``python tiyouju_cli.py``、``import tiyouju_cli``
和打包入口都照旧能用。

几条规矩（写在这里，也写在 skills/tiyouju/SKILL.md 里）：
- AI 打的勾记成“AI 通过”，和人工通过分开显示；AI 不能撤销人工通过。
- 不碰密钥：缺密钥时请使用者在软件“设置 → 常用”里填。
- 删除题卡、撤回入库这类改不回来的操作不在命令行里。
"""

from __future__ import annotations

import argparse
import base64
import json
import math
import mimetypes
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import assistant_setup as setup  # noqa: E402
from tiyouju import (  # noqa: E402  # noqa: E402
    ACTIVE,
    APP_EXE,
    ASSISTANT_NOTE,
    CARD,
    CHECKERS,
    COMMANDS,
    DECIDED_TYPES,
    DEFAULT_AGENT,
    DEFAULT_PORT,
    ENRICH_FEATURES,
    ENRICH_KINDS,
    ENRICH_RESULT_BYTES,
    EXIT_ERROR,
    EXIT_NEEDS_USER,
    EXIT_NOT_RUNNING,
    FIGURE_BLOCKS,
    FILTERS,
    GUIDE_FILES,
    MCP_CORE_TOOL_NAMES,
    MCP_INSTRUCTIONS,
    MCP_PROFILES,
    MCP_TOOLS,
    OPTION_KEYS,
    PAPER,
    PLANS,
    READERS,
    SHOWERS,
    SLOTS,
    SORT_MODES,
    STATES,
    TYPE_BLOCKED,
    TYPES,
    VERSION,
    WORKFLOW,
    Client,
    CliError,
    app_executable,
    approval,
    approval_label,
    assistant,
    base_url,
    build_parser,
    candidate_key,
    candidates,
    card_detail,
    card_summary,
    cmd_approve,
    cmd_assistant_setup,
    cmd_backup,
    cmd_blocks,
    cmd_cards,
    cmd_claim,
    cmd_config,
    cmd_cut,
    cmd_dedup,
    cmd_detail,
    cmd_drafts,
    cmd_enrich,
    cmd_enrich_auto,
    cmd_enrich_prepare,
    cmd_enrich_submit,
    cmd_enrich_tasks,
    cmd_export,
    cmd_fast_intake,
    cmd_features,
    cmd_figure_layout,
    cmd_figures,
    cmd_fix,
    cmd_folders,
    cmd_layout,
    cmd_layout_check,
    cmd_library,
    cmd_locate,
    cmd_mcp_config,
    cmd_onenote,
    cmd_pages,
    cmd_papers,
    cmd_propose,
    cmd_publish,
    cmd_read_cuts,
    cmd_release,
    cmd_reread,
    cmd_setup_agents,
    cmd_show,
    cmd_skill,
    cmd_skill_pack,
    cmd_solutions,
    cmd_start,
    cmd_stats,
    cmd_status,
    cmd_tags,
    cmd_ui,
    cmd_unapprove,
    cmd_upload,
    cmd_usage,
    cmd_variants,
    cmd_wait,
    cmd_whereami,
    cmd_workbench,
    commands,  # noqa: E402
    core,
    find_card,
    find_paper,
    first_line,
    folders,
    group_title,
    guard_human,
    images_dir,
    ingest,
    issues,
    library,
    matches_filter,
    mcp,
    mcp_call,
    mcp_handle,
    mcp_reply,
    mcp_tools_for_profile,
    needs_check,
    paper_detail,
    paper_summary,
    papers,
    parse_add_figures,
    parse_replace_figures,
    parse_uses,
    read_text_arg,
    reading_lines,
    reading_summary,
    resolve_mcp_profile,
    resolve_publication_id,
    run_mcp,
    scanning,
    short,
    show_approve,
    show_backup,
    show_blocks,
    show_card,
    show_cards,
    show_config,
    show_cut,
    show_dedup,
    show_detail,
    show_drafts,
    show_export,
    show_fast_intake,
    show_figure_layout,
    show_figures,
    show_fix,
    show_folders,
    show_layout,
    show_layout_check,
    show_library,
    show_locate,
    show_mcp_config,
    show_onenote,
    show_pages,
    show_papers,
    show_publish,
    show_read_cuts,
    show_reread,
    show_setup_agents,
    show_skill,
    show_skill_pack,
    show_solutions,
    show_stats,
    show_status,
    show_tags,
    show_ui,
    show_unapprove,
    show_upload,
    show_usage,
    show_variants,
    show_wait,
    show_workbench,
    startup,
    summarize_cards,
    type_blocked,
    user_root,
    wait_for,
)


def configure_streams() -> None:
    # UTF-8 with bare newlines (MCP is newline-delimited JSON).  --json output
    # is pure ASCII anyway, so a console on another code page cannot garble it.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace", newline="\n")
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8", errors="replace")


def main(argv: list[str] | None = None) -> int:
    configure_streams()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not args.command:
        parser.print_help()
        return 0
    # This command inspects the installed files even when the app is stopped.
    # Do not instantiate a client or look up a runtime service for it.
    offline_commands = {"assistant-setup", "setup-agents", "mcp-config", "skill-pack", "skill"}
    client = (
        None
        if args.command in offline_commands or (args.command == "capabilities" and args.offline)
        else Client(agent=" ".join(str(args.agent).split())[:40] or DEFAULT_AGENT)
    )
    if args.command == "mcp":
        return run_mcp(client, profile=getattr(args, "profile", None))
    try:
        result = COMMANDS[args.command](client, args)
    except CliError as error:
        if args.json:
            err_payload = {"error": str(error), "code": error.code}
            if error.error_code:
                err_payload["error_code"] = error.error_code
            if error.details:
                err_payload.update(error.details)
            print(json.dumps(err_payload))
        else:
            code_tag = f"[{error.error_code}] " if error.error_code else ""
            print(f"出错了：{code_tag}{error}", file=sys.stderr)
            if error.details.get("valid_range"):
                print(f"合法范围：{json.dumps(error.details['valid_range'], ensure_ascii=False)}", file=sys.stderr)
            if error.details.get("candidates"):
                print("可用锚点候选：", file=sys.stderr)
                for idx, cand in enumerate(error.details["candidates"], 1):
                    print(f"  {idx}. {cand}", file=sys.stderr)
        return error.code
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        shower = setup.format_report if args.command == "assistant-setup" else SHOWERS.get(args.command)
        output = shower(result) if shower else json.dumps(result, ensure_ascii=False, indent=2)
        if output:
            print(output)
    # 命令可以自带退出码（例如 provider-check 有一家没通过），默认仍是 0。
    return int(result.get("exit_code", 0)) if isinstance(result, dict) else 0


if __name__ == "__main__":
    sys.exit(main())


__all__ = [
    "ACTIVE",
    "APP_EXE",
    "ASSISTANT_NOTE",
    "CARD",
    "CHECKERS",
    "COMMANDS",
    "CliError",
    "Client",
    "DECIDED_TYPES",
    "DEFAULT_AGENT",
    "DEFAULT_PORT",
    "Decimal",
    "ENRICH_FEATURES",
    "ENRICH_KINDS",
    "ENRICH_RESULT_BYTES",
    "EXIT_ERROR",
    "EXIT_NEEDS_USER",
    "EXIT_NOT_RUNNING",
    "FIGURE_BLOCKS",
    "FILTERS",
    "GUIDE_FILES",
    "MCP_CORE_TOOL_NAMES",
    "MCP_INSTRUCTIONS",
    "MCP_PROFILES",
    "MCP_TOOLS",
    "OPTION_KEYS",
    "PAPER",
    "PLANS",
    "Path",
    "READERS",
    "ROUND_HALF_UP",
    "SHOWERS",
    "SLOTS",
    "SORT_MODES",
    "STATES",
    "TYPES",
    "TYPE_BLOCKED",
    "VERSION",
    "WORKFLOW",
    "app_executable",
    "approval",
    "approval_label",
    "argparse",
    "assistant",
    "base64",
    "base_url",
    "build_parser",
    "candidate_key",
    "candidates",
    "card_detail",
    "card_summary",
    "cmd_approve",
    "cmd_assistant_setup",
    "cmd_backup",
    "cmd_blocks",
    "cmd_cards",
    "cmd_claim",
    "cmd_config",
    "cmd_cut",
    "cmd_dedup",
    "cmd_detail",
    "cmd_drafts",
    "cmd_enrich",
    "cmd_enrich_auto",
    "cmd_enrich_prepare",
    "cmd_enrich_submit",
    "cmd_enrich_tasks",
    "cmd_export",
    "cmd_fast_intake",
    "cmd_features",
    "cmd_figure_layout",
    "cmd_figures",
    "cmd_fix",
    "cmd_folders",
    "cmd_layout",
    "cmd_layout_check",
    "cmd_library",
    "cmd_locate",
    "cmd_mcp_config",
    "cmd_onenote",
    "cmd_pages",
    "cmd_papers",
    "cmd_propose",
    "cmd_publish",
    "cmd_read_cuts",
    "cmd_release",
    "cmd_reread",
    "cmd_setup_agents",
    "cmd_show",
    "cmd_skill",
    "cmd_skill_pack",
    "cmd_solutions",
    "cmd_start",
    "cmd_stats",
    "cmd_status",
    "cmd_tags",
    "cmd_ui",
    "cmd_unapprove",
    "cmd_upload",
    "cmd_usage",
    "cmd_variants",
    "cmd_wait",
    "cmd_whereami",
    "cmd_workbench",
    "commands",
    "configure_streams",
    "core",
    "find_card",
    "find_paper",
    "first_line",
    "folders",
    "group_title",
    "guard_human",
    "images_dir",
    "ingest",
    "issues",
    "json",
    "library",
    "main",
    "matches_filter",
    "math",
    "mcp",
    "mcp_call",
    "mcp_handle",
    "mcp_reply",
    "mcp_tools_for_profile",
    "mimetypes",
    "needs_check",
    "os",
    "paper_detail",
    "paper_summary",
    "papers",
    "parse_add_figures",
    "parse_replace_figures",
    "parse_uses",
    "re",
    "read_text_arg",
    "reading_lines",
    "reading_summary",
    "resolve_mcp_profile",
    "resolve_publication_id",
    "run_mcp",
    "scanning",
    "setup",
    "short",
    "show_approve",
    "show_backup",
    "show_blocks",
    "show_card",
    "show_cards",
    "show_config",
    "show_cut",
    "show_dedup",
    "show_detail",
    "show_drafts",
    "show_export",
    "show_fast_intake",
    "show_figure_layout",
    "show_figures",
    "show_fix",
    "show_folders",
    "show_layout",
    "show_layout_check",
    "show_library",
    "show_locate",
    "show_mcp_config",
    "show_onenote",
    "show_pages",
    "show_papers",
    "show_publish",
    "show_read_cuts",
    "show_reread",
    "show_setup_agents",
    "show_skill",
    "show_skill_pack",
    "show_solutions",
    "show_stats",
    "show_status",
    "show_tags",
    "show_ui",
    "show_unapprove",
    "show_upload",
    "show_usage",
    "show_variants",
    "show_wait",
    "show_ui",
    "show_workbench",
    "startup",
    "subprocess",
    "summarize_cards",
    "sys",
    "tempfile",
    "time",
    "type_blocked",
    "urllib",
    "user_root",
    "uuid",
    "wait_for",
]
