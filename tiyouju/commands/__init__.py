"""命令行命令表：按功能域模块化组装解析器、命令与输出格式的对应关系。"""

from __future__ import annotations

import argparse
import os
from collections.abc import Callable
from typing import Any

from ..core import DEFAULT_AGENT, VERSION
from . import assistant, community, figures, intake, library, system
from .registry import WORKFLOW, CommandRegistry


def _build_registry() -> CommandRegistry:
    parser = argparse.ArgumentParser(
        prog="tiyouju",
        description="题有据的命令行：让 AI 助手上传、核对、修改、通过、入库试卷。",
        epilog=WORKFLOW,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--version", action="version", version=f"tiyouju {VERSION}")
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--json", action="store_true", help="输出 JSON")
    common.add_argument(
        "--agent",
        default=os.environ.get("TIYOUJU_AGENT") or DEFAULT_AGENT,
        help="你是谁（显示在“××通过”上），默认“AI 助手”，例如 --agent 豆包",
    )
    sub = parser.add_subparsers(dest="command", metavar="命令")
    reg = CommandRegistry(parser, sub, common)

    system.register_startup(reg)
    intake.register_intake(reg)
    figures.register(reg)
    intake.register_review(reg)
    library.register(reg)
    system.register_ops(reg)
    assistant.register(reg)
    library.register_folders(reg)
    community.register(reg)
    return reg


def build_parser() -> argparse.ArgumentParser:
    return _build_registry().parser


_INITIAL_REGISTRY = _build_registry()
COMMANDS: dict[str, Callable[..., Any]] = dict(_INITIAL_REGISTRY.commands)
SHOWERS: dict[str, Callable[..., str]] = dict(_INITIAL_REGISTRY.showers)

__all__ = ["COMMANDS", "SHOWERS", "WORKFLOW", "CommandRegistry", "build_parser"]
