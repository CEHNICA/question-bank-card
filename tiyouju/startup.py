"""启动、配置与安装收尾：status / config / start / 技能与 MCP 配置。"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

import assistant_setup as setup

from .core import APP_EXE, EXIT_NEEDS_USER, EXIT_NOT_RUNNING, GUIDE_FILES, VERSION, Client, CliError, papers

# ---------------------------------------------------------------- 命令


READERS = ("assistant", "modelscope", "minimax", "siliconflow")
CHECKERS = ("auto", "modelscope", "minimax", "siliconflow")
PLANS = ("auto", "plus", "max", "ultra", "payg")
ASSISTANT_NOTE = "AI 助手读题：题卡先用 MinerU 识别的文字，由你（AI 助手）对照原卷截图逐题核对、改字"


def reading_summary(status: dict) -> dict:
    """Keys, who reads, and what the user still has to fill in -- never a key itself."""
    engines = status.get("engines") or {}
    choices = engines.get("choices") or []
    signup = engines.get("signup") or {}
    keys = {"mineru": bool(status.get("mineru"))}
    services = []
    for choice in choices:
        service = choice.get("provider_key")
        keys[service] = bool(choice.get("available"))
        services.append(
            {
                "service": service,
                "label": choice.get("provider") or service,
                "model": choice.get("model") or "",
                "has_key": keys[service],
                "free": bool(choice.get("free")),
                "note": choice.get("note") or "",
                "signup": signup.get(service, ""),
            }
        )
    assistant = bool(status.get("assistant_mode"))
    missing = []
    if not keys["mineru"]:
        missing.append(
            {"what": "mineru", "label": "MinerU Token（到期日和账户额度见管理页）", "signup": signup.get("mineru", "")}
        )
    if not assistant and not any(item["has_key"] for item in services):
        missing.append(
            {
                "what": "vision",
                "label": "一家看图读题服务的密钥",
                "options": [
                    {key: item[key] for key in ("service", "label", "note", "signup")}
                    for item in services
                    if item["free"]
                ],
                "or": "tiyouju config --reader assistant（不用看图密钥，由 AI 助手核对；先征得使用者同意）",
            }
        )
    saved = engines.get("saved") or engines.get("selected") or {}
    vendor = {item.get("key"): item.get("provider") for item in choices}

    def named(role: str) -> str | None:
        # "魔搭 Qwen3.5-35B-A3B": the model ID alone does not say whose it is.
        model = status.get(role)
        if assistant or not model:
            return None
        return " ".join(filter(None, (vendor.get(engines.get("primary" if role == "reader" else role)), model)))

    return {
        "keys": keys,
        "assistant_mode": assistant,
        "reader": named("reader"),
        "checker": named("checker"),
        "minimax_plan": ((engines.get("saved") or {}).get("plans") or engines.get("plans") or {}).get("minimax"),
        "chosen": {"reader": saved.get("primary"), "checker": saved.get("checker")},
        "pending_change": bool(engines.get("pending_change")),
        "services": services,
        "missing": missing,
    }


def cmd_status(client: Client, args) -> dict:
    if not client.running():
        raise CliError("题有据没有打开。运行 `tiyouju start` 打开它。", EXIT_NOT_RUNNING)
    status = client.get("/api/status")
    items = papers(client)
    counts: dict[str, int] = {}
    for item in items:
        label = item.get("status_label") or item.get("status")
        counts[label] = counts.get(label, 0) + 1
    return {
        "running": True,
        "url": client.url,
        "app_version": status.get("app_version"),
        "cli_version": VERSION,
        "upload_enabled": bool(status.get("upload_enabled")),
        "automatic_parse_ready": bool(status.get("automatic_parse_ready", status.get("upload_enabled"))),
        **reading_summary(status),
        "papers": len(items),
        "papers_by_status": counts,
    }


def reading_lines(result: dict) -> list[str]:
    labels = {"mineru": "MinerU", **{item["service"]: item["label"] for item in result["services"]}}
    mark = lambda ok: "已填" if ok else "未填"  # noqa: E731
    lines = [
        "密钥：" + " · ".join(f"{labels.get(service, service)} {mark(ok)}" for service, ok in result["keys"].items())
    ]
    if result["assistant_mode"]:
        lines.append(f"读题：{ASSISTANT_NOTE}")
    else:
        lines.append(
            f"读题：{result.get('reader') or '没有可用的读题模型'}"
            + (f"，复核：{result['checker']}" if result.get("checker") else "")
        )
    if result["pending_change"]:
        lines.append("（刚改过的读题设置从下一份新卷子开始生效）")
    for item in result["missing"]:
        if item["what"] == "mineru":
            lines.append(f"缺：{item['label']}，申请：{item['signup']}")
        else:
            options = "；".join(
                f"{option['label']}（{option['note']}）{option['signup']}" for option in item["options"]
            )
            lines.append(f"缺：{item['label']}，免费的有：{options}；或者 {item['or']}")
    return lines


def show_status(result: dict) -> str:
    lines = [
        f"题有据 {result['app_version']} 正在运行（{result['url']}）",
        *reading_lines(result),
        f"可以导入原卷：{'是，可手工切题或本地处理文字 PDF' if result['upload_enabled'] else '当前不可用，请查看软件中的具体错误'}",
        f"自动云识读：{'已配置，真实服务仍以任务结果为准' if result.get('automatic_parse_ready') else '需要配置读题服务；手工录入可以继续'}",
        f"试卷：{result['papers']} 份"
        + (
            "（" + "，".join(f"{label} {count}" for label, count in result["papers_by_status"].items()) + "）"
            if result["papers_by_status"]
            else ""
        ),
    ]
    return "\n".join(lines)


def cmd_config(client: Client, args) -> dict:
    """Show or change how papers are read (never keys: those stay in the app)."""
    status = client.get("/api/status")
    engines = status.get("engines") or {}
    engine_of = {item.get("provider_key"): item.get("key") for item in engines.get("choices") or []}
    current = engines.get("saved") or engines.get("selected") or {}
    changes: dict = {}
    for option, role, keep in ((args.reader, "primary", "assistant"), (args.checker, "checker", "auto")):
        if not option:
            continue
        if option != keep and option not in engine_of:
            raise CliError(f"这个版本的题有据不认识“{option}”。请先更新题有据。")
        changes[role] = option if option == keep else engine_of[option]
    if changes or args.minimax_plan:
        body = {
            "primary": current.get("primary"),
            "checker": current.get("checker"),
            "arbiter": current.get("arbiter"),
            **changes,
        }
        if args.minimax_plan:
            body["plans"] = {"minimax": args.minimax_plan}
        client.post("/api/settings/models", body)
        status = client.get("/api/status")
    return {
        "changed": bool(changes or args.minimax_plan),
        "upload_enabled": bool(status.get("upload_enabled")),
        **reading_summary(status),
    }


def _configured_vision_services(status: dict) -> list[str]:
    """App 里已经填了密钥的看图读题服务（按目录顺序）。"""
    configured = (status.get("engines") or {}).get("configured") or {}
    return [service for service, available in configured.items() if available]


def cmd_provider_check(client: Client, args) -> dict:
    """用真 Key 向一家（或全部已配置的）看图服务发一张合成小图。

    设置页的「保存并测试」走的是同一个后端接口，这里把它搬到命令行：
    换了服务商、升了版本、发版之前都能先确认「这家现在真的能用」，而不是等
    识读到一半才发现少了请求头。会消耗一点点额度，所以只在明确调用时跑。
    """
    if not client.running():
        raise CliError("题有据没有打开。运行 `tiyouju start` 打开它。", EXIT_NOT_RUNNING)
    if args.all:
        services = _configured_vision_services(client.get("/api/status"))
        if not services:
            raise CliError("还没有填任何看图读题服务的密钥。先在软件里配置一家再测。", EXIT_NEEDS_USER)
    elif args.service:
        services = [args.service]
    else:
        raise CliError("说明要测哪一家，例如 `tiyouju provider-check opencode_go`；或用 --all 把已配置的几家都测一遍。")
    results: list[dict] = []
    for service in services:
        try:
            reply = client.post(
                "/api/settings/api-config/test", {"target": "reading", "service": service, "confirm": True}, timeout=180
            )
        except CliError as error:
            results.append({"service": service, "ok": False, "message": str(error)})
            continue
        results.append(
            {
                "service": service,
                "ok": bool(reply.get("ok")),
                "model": reply.get("model") or "",
                "message": reply.get("message") or "",
            }
        )
    failed = [item for item in results if not item["ok"]]
    return {
        "ok": not failed,
        "checked": len(results),
        "results": results,
        "exit_code": 0 if not failed else EXIT_NEEDS_USER,
    }


def show_provider_check(result: dict) -> str:
    lines = []
    for item in result.get("results") or []:
        mark = "✅" if item.get("ok") else "❌"
        model = f"（{item['model']}）" if item.get("model") else ""
        lines.append(f"{mark} {item.get('service')}{model}")
        if item.get("message"):
            lines.append(f"   {item['message']}")
    if not lines:
        return ""
    head = "全部通过。" if result.get("ok") else "有服务没通过，按上面的提示改。"
    return "\n".join([*lines, "", head])


def show_config(result: dict) -> str:
    lines = ["已保存，从下一份新卷子开始生效（正在读的卷子不受影响）。"] if result["changed"] else []
    lines += reading_lines(result)
    lines.append("可选的看图读题服务（tiyouju config --reader 名字）：")
    for item in result["services"]:
        free = "免费 · " if item["free"] else ""
        key = "已填密钥" if item["has_key"] else "未填密钥"
        lines.append(f"  {item['service']:<12}{item['label']} {item['model']}（{free}{key}）")
    lines.append(f"  {'assistant':<12}{ASSISTANT_NOTE}")
    return "\n".join(lines)


def app_executable() -> Path | None:
    explicit = os.environ.get("TIYOUJU_APP", "").strip()
    places = [Path(explicit)] if explicit else []
    if getattr(sys, "frozen", False):
        places.append(Path(sys.executable).resolve().parent / APP_EXE)
    local = os.environ.get("LOCALAPPDATA", "").strip()
    if local:
        places.append(Path(local) / "Programs" / "QuestionBankCard" / APP_EXE)
    return next((place for place in places if place.is_file()), None)


def cmd_start(client: Client, args) -> dict:
    if client.running():
        return {"running": True, "started": False, "url": client.url}
    exe = app_executable()
    if exe is None:
        raise CliError("没找到题有据。先安装：见 https://github.com/CEHNICA/question-bank-card 的“让 AI 助手帮你用”。")
    flags = 0
    if os.name == "nt":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
    subprocess.Popen(
        [str(exe)],
        cwd=str(exe.parent),
        creationflags=flags,
        close_fds=True,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + args.timeout
    while time.monotonic() < deadline:
        time.sleep(1.5)
        fresh = Client(agent=client.agent)  # the port is known once the launcher wrote it
        if fresh.running():
            client.url = fresh.url
            return {"running": True, "started": True, "url": fresh.url}
    raise CliError(f"题有据 {args.timeout} 秒内没有启动好。请让使用者看一下电脑上的题有据窗口。", EXIT_NEEDS_USER)


def cmd_assistant_setup(_client, args) -> dict:
    """Installation facts and explicitly requested local finishing steps only."""
    try:
        return setup.assistant_setup(
            app_executable(),
            skill_dir=Path(args.skill_dir) if args.skill_dir else None,
            replace_skill=args.replace_skill,
            desktop=args.desktop,
        )
    except (setup.SetupError, OSError) as error:
        raise CliError(str(error), EXIT_NEEDS_USER) from error


def cmd_setup_agents(_client, args) -> dict:
    """自动将题有据技能、MCP 配置与命令行接入本机主流国际与国内 AI Agent。"""
    try:
        result = setup.setup_agents(
            app_executable(),
            home=Path(args.home) if getattr(args, "home", None) else None,
            appdata=Path(args.appdata) if getattr(args, "appdata", None) else None,
            update_path=not getattr(args, "no_path", False),
            register_mcp=not getattr(args, "no_mcp", False),
            replace=bool(getattr(args, "replace", False)),
        )
        result["quiet"] = bool(getattr(args, "quiet", False))
        return result
    except (setup.SetupError, OSError) as error:
        raise CliError(str(error), EXIT_NEEDS_USER) from error


def cmd_mcp_config(_client, args) -> dict:
    """输出标准 MCP JSON 配置，并检查本机已安装的国际与国内客户端接入状态。"""
    try:
        return setup.inspect_mcp_config(
            app_executable(),
            home=Path(args.home) if getattr(args, "home", None) else None,
            appdata=Path(args.appdata) if getattr(args, "appdata", None) else None,
            prefer_command_name=bool(getattr(args, "command_name", False)),
        )
    except (setup.SetupError, OSError) as error:
        raise CliError(str(error), EXIT_NEEDS_USER) from error


def cmd_skill_pack(_client, args) -> dict:
    """导出可直接拖入豆包电脑版、WorkBuddy 或 MiniMax Agent 的 tiyouju-skill.zip。"""
    raw_out = getattr(args, "out", None)
    if raw_out:
        out_text = str(raw_out).strip()
        target = Path(out_text).expanduser()
        if not target.is_absolute():
            target = (Path.cwd() / target).resolve()
        dest = target / "tiyouju-skill.zip" if out_text.endswith(("/", "\\")) or target.is_dir() else target
    else:
        dest = setup.canonical_skill_zip()
    try:
        return setup.build_skill_zip(setup.bundled_skill(), dest)
    except (setup.SetupError, OSError) as error:
        raise CliError(str(error), EXIT_NEEDS_USER) from error


SKILL_TOPICS = {
    "start": "SKILL.md",
    "fast": "references/fast-intake.md",
    "export": "references/paper-export.md",
    "connect": "references/assistant-operations.md",
    "intake": "references/intake-review.md",
    "multiquestion": "references/doubao-multiquestion.md",
    "library": "references/library-operations.md",
    "question": "references/question-workflow.md",
    "figures": "references/figure-restoration.md",
    "book": "references/book-structure.md",
    "commands": "references/commands.md",
    "install": "references/install-finish.md",
    "onenote-review": "references/onenote-review/SKILL.md",
}


def cmd_skill(_client, _args) -> dict:
    """输出与当前安装版本完全一致的 AI Agent 接管指南（对应 ego-browser skill）。"""
    topic = getattr(_args, "topic", None)
    if topic and (not isinstance(topic, str) or topic not in SKILL_TOPICS):
        raise CliError("未知技能主题，请用 tiyouju skill --help 查看支持的主题。")
    if topic and topic != "onenote-review":
        try:
            content = (setup.bundled_skill() / SKILL_TOPICS[topic]).read_text(encoding="utf-8")
        except OSError as error:
            raise CliError("当前安装的技能包不完整，请更新软件。", EXIT_NEEDS_USER) from error
        return {"version": VERSION, "topic": topic, "guide": content}
    if topic == "onenote-review":
        root = setup.bundled_skill() / "references" / "onenote-review"
        try:
            parts = [
                (root / name).read_text(encoding="utf-8")
                for name in ("SKILL.md", "eli5/SKILL.md", "windows-access.md", "mathml.md")
            ]
        except OSError as error:
            raise CliError("随软件附带的 OneNote 批改指南不完整，请更新软件。", EXIT_NEEDS_USER) from error
        return {"version": VERSION, "topic": "onenote-review", "guide": "\n\n---\n\n".join(parts)}
    # 接管指南直接读技能包里的原文件：手册只有一份，改了命令指南自动跟着改。
    # 这里以前手抄了一份命令清单，和 skills/tiyouju/ 下的手册各说各话，必然漂移。
    root = setup.bundled_skill()
    try:
        parts = [(root / name).read_text(encoding="utf-8") for name in GUIDE_FILES]
    except OSError as error:
        raise CliError("随软件附带的操作手册不完整，请更新软件。", EXIT_NEEDS_USER) from error
    app = app_executable()
    header = "\n".join(
        [
            f"# 题有据（tiyouju）AI Agent 接管指南 · v{VERSION}",
            "",
            "下面是与当前已安装版本逐字一致的操作手册（技能包 `skills/tiyouju/` 的原文件）。",
            "",
            f"- 当前 CLI 版本：`{VERSION}`",
            f"- 主程序路径：`{app}`" if app else "- 主程序路径：未在默认安装目录检测到 QuestionBankCard.exe",
            "- 默认本地服务地址：`http://127.0.0.1:8768`（工作台 `/eagle` · 录题 `/` · 设置 `/settings`）",
            "",
        ]
    )
    guide = header + "\n\n---\n\n".join(parts) + f"\n\n[tiyouju:skill] end of guide (version {VERSION})"
    return {"version": VERSION, "guide": guide}


def show_skill(result: dict) -> str:
    return str(result.get("guide") or "")


def show_setup_agents(result: dict) -> str:
    if result.get("quiet"):
        return ""
    return setup.format_setup_agents_report(result)


def show_mcp_config(result: dict) -> str:
    return setup.format_mcp_config_report(result)


def show_skill_pack(result: dict) -> str:
    path = str(result.get("path") or "")
    count = int(result.get("file_count") or 0)
    size = int(result.get("size") or 0)
    return "\n".join(
        [
            f"已生成技能压缩包：{path}（{count} 个文件，{size} 字节）",
            "适用导入方式：",
            "- 豆包电脑版：「技能·连接器·伙伴 → 我的技能 → 新建 → 上传技能」，直接拖入此 ZIP。",
            "- WorkBuddy / MiniMax Agent：在技能导入面板直接拖入此 ZIP。",
        ]
    )
