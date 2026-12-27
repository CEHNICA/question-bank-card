"""系统启动、发现、环境诊断、界面调试与备份命令注册。"""

from __future__ import annotations

from ..assistant import cmd_backup, show_backup
from ..capabilities import cmd_capabilities, cmd_lan_status
from ..mcp import MCP_PROFILES
from ..startup import (
    CHECKERS,
    PLANS,
    READERS,
    SKILL_TOPICS,
    cmd_assistant_setup,
    cmd_config,
    cmd_mcp_config,
    cmd_provider_check,
    cmd_setup_agents,
    cmd_skill,
    cmd_skill_pack,
    cmd_start,
    cmd_status,
    show_config,
    show_mcp_config,
    show_provider_check,
    show_setup_agents,
    show_skill,
    show_skill_pack,
    show_status,
)
from ..ui import cmd_ui, show_ui
from .registry import CommandRegistry


def register_startup(reg: CommandRegistry) -> None:
    discovery = reg.add("capabilities", cmd_capabilities, help="查版本、实际可用命令和 MCP 工具")
    discovery.add_argument("--query", default="", help="按关键词查询说明和参数")
    discovery.add_argument("--profile", choices=MCP_PROFILES, help="按 MCP 档位筛选工具")
    discovery.add_argument("--offline", action="store_true", help="只查本地工具清单，不连接主程序")

    reg.add("lan-status", cmd_lan_status, help="只读检查局域网监听和白板协作，不显示配对码")
    reg.add("status", cmd_status, show_status, help="看软件是否在运行、密钥是否填好")

    config = reg.add("config", cmd_config, show_config, help="看或改读题方式（不碰密钥；改之前先问使用者）")
    config.add_argument(
        "--reader", choices=READERS, help="谁来读题：assistant＝AI 助手读题（只要 MinerU）；或一家看图读题服务"
    )
    config.add_argument("--checker", choices=CHECKERS, help="谁来复核：auto＝自动选另一家")
    config.add_argument("--minimax-plan", choices=PLANS, help="MiniMax 会员档位")

    check = reg.add(
        "provider-check",
        cmd_provider_check,
        show_provider_check,
        help="用真 Key 测一家看图服务现在能不能用（发一张合成小图，消耗少量额度）",
    )
    check.add_argument("service", nargs="?", help="要测的服务，例如 opencode_go、modelscope、minimax")
    check.add_argument("--all", action="store_true", help="把已经填了密钥的几家都测一遍")

    start = reg.add("start", cmd_start, help="打开题有据")
    start.add_argument("--timeout", type=int, default=90)

    finish = reg.add(
        "assistant-setup",
        cmd_assistant_setup,
        help="核实安装并给出收尾问题；技能和桌面图标只按明确选项修改",
    )
    finish.add_argument("--skill-dir", help="已确认的绝对技能父目录；确认安装后才填写，不猜测助手目录")
    finish.add_argument("--replace-skill", action="store_true", help="明确同意替换不同内容的技能，先保留恢复备份")
    finish.add_argument("--desktop", choices=["show", "hide"], help="使用者选择后显示或隐藏题有据自己的桌面图标")

    skill = reg.add("skill", cmd_skill, show_skill, help="输出与当前安装版一致的 AI Agent 接管指南")
    skill.add_argument(
        "--topic",
        choices=list(SKILL_TOPICS),
        help="只读指定主题。start 导航，fast 快速录卷，export 豆包端到端成卷，connect 版本与连接，intake 录题，multiquestion 豆包多题截图，figures 配图清稿，onenote-review 批改",
    )

    agents = reg.add(
        "setup-agents",
        cmd_setup_agents,
        show_setup_agents,
        help="自动同步技能、MCP 到本机国际与国内 AI Agent 并配置 PATH",
    )
    agents.add_argument("--home", help="指定用户主目录（默认当前用户目录）")
    agents.add_argument("--appdata", help="指定 Roaming AppData 目录（默认当前用户 APPDATA）")
    agents.add_argument("--no-path", action="store_true", help="只同步技能与 MCP，不修改用户 PATH")
    agents.add_argument("--no-mcp", action="store_true", help="只同步技能与 PATH，不写入客户端 MCP 配置")
    agents.add_argument(
        "--replace", action="store_true", help="替换已存在的自定义 tiyouju 技能或同名 MCP 项（保留备份）"
    )
    agents.add_argument("--quiet", action="store_true", help="静默执行，安装器调用时隐藏文本输出")

    mcp_cfg = reg.add(
        "mcp-config",
        cmd_mcp_config,
        show_mcp_config,
        help="输出标准 MCP JSON 配置并检测本机客户端接入状态",
    )
    mcp_cfg.add_argument("--command-name", action="store_true", help="使用简洁命令名 tiyouju 而不是完整 EXE 路径")
    mcp_cfg.add_argument("--home", help="指定用户主目录（默认当前用户目录）")
    mcp_cfg.add_argument("--appdata", help="指定 Roaming AppData 目录（默认当前用户 APPDATA）")

    pack = reg.add(
        "skill-pack",
        cmd_skill_pack,
        show_skill_pack,
        help="生成可直接拖入豆包电脑版 / WorkBuddy / MiniMax Agent 导入的 tiyouju-skill.zip",
    )
    pack.add_argument("--out", help="输出文件路径或目标目录（默认软件数据目录下的 skills/tiyouju-skill.zip）")


def register_ops(reg: CommandRegistry) -> None:
    ui = reg.add("ui", cmd_ui, show_ui, help="看软件当前界面（只读）：snapshot / history / wait / status")
    ui.add_argument(
        "ui_command",
        nargs="?",
        choices=["snapshot", "history", "wait", "status"],
        default="snapshot",
        help="snapshot 看当前界面（默认）；history 看最近操作/报错；wait 等界面变化；status 看有哪些页面",
    )
    ui.add_argument("--full", action="store_true", help="snapshot：连正文一起看（默认只看结构、按钮和状态）")
    ui.add_argument("--focus", metavar="REF", help="snapshot：只看某个 ref 所在的这一块")
    ui.add_argument("--wait", type=float, default=0, dest="wait_seconds", help="snapshot：等页面刷新最多几秒（0–3）")
    ui.add_argument("--since", type=int, default=0, help="wait：从哪个快照编号之后开始等")
    ui.add_argument("--timeout", type=float, default=20, help="wait：最多等多少秒（默认 20，上限 25）")
    ui.add_argument("--limit", type=int, default=30, help="history：返回多少条（默认 30）")
    ui.add_argument("--tab", help="指定标签页；默认最近活跃的窗口页面")

    backup = reg.add("backup", cmd_backup, show_backup, help="备份题库（支持在线打包并指定导出目录）")
    backup.add_argument("--dest", metavar="DIR", help="备份包保存到的文件夹（如外部移动硬盘或网盘路径）")
    backup.add_argument(
        "--paper", dest="papers", action="append", metavar="PAPER_ID", help="只打包指定的试卷或书籍 UUID（可多次指定）"
    )
    backup.add_argument(
        "--folder",
        dest="folders",
        action="append",
        metavar="FOLDER",
        help="只打包指定的目录文件夹 UUID 或名称（可多次指定）",
    )
