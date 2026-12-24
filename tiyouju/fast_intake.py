"""整页直出快速结构化：上传/指定试卷 → fast 录题助手 → 等结果并返回题卡。"""

from __future__ import annotations

import sys
import time
from pathlib import Path
from types import SimpleNamespace

from .core import EXIT_NEEDS_USER, Client, CliError, find_paper, short
from .ingest import cmd_cards, cmd_upload

FAST_DEFAULT_TIMEOUT = 900
FAST_PAGES_WAIT_SECONDS = 30.0
FAST_PAGES_POLL_INTERVAL = 0.25
FAST_PARSE_MODES = ("auto", "native", "mineru")
FAST_STRATEGIES = ("auto", "block_guided", "vision_then_snap")
DEFAULT_AUTO_FAST_STRATEGY = "block_guided"
FAST_MAX_BUDGET = 200


def _agent_url(paper_id: str) -> str:
    return f"/api/papers/{paper_id}/intake-agent"


def _job_budget(job: dict | None, pages: int, requested: int | None) -> int:
    calls = int((job or {}).get("calls") or 0)
    if requested is not None:
        if type(requested) is not int or requested <= calls or requested > FAST_MAX_BUDGET:
            raise CliError(f"整页直出调用上限必须大于已用次数（{calls}）且不超过 {FAST_MAX_BUDGET}。")
        return requested
    if job and job.get("state") in ("paused", "failed") and job.get("mode") == "fast":
        return min(FAST_MAX_BUDGET, max(int(job.get("budget") or 0), calls + 8, 12))
    return min(FAST_MAX_BUDGET, max(12, pages + 8))


def _resolve_parse_mode(client: Client, requested: str | None) -> tuple[str, str]:
    raw = (requested or "auto").strip().lower()
    if raw not in FAST_PARSE_MODES:
        raise CliError("整页直出的处理方式只能是 auto、native 或 mineru。")
    if raw != "auto":
        return raw, raw
    status = client.get("/api/status")
    # 配置了 MinerU 就让后台顺带跑版面扫描；没有配置时走 native。
    return raw, ("mineru" if status.get("mineru") is True else "native")


def _resolve_fast_strategy(requested_strategy: str | None, requested_parse_mode: str) -> str:
    raw = (requested_strategy or "auto").strip().lower()
    if raw not in FAST_STRATEGIES:
        raise CliError("整页直出策略只能是 auto、block_guided 或 vision_then_snap。")
    if raw != "auto":
        return raw
    if requested_parse_mode in ("mineru", "native"):
        return "block_guided"
    return DEFAULT_AUTO_FAST_STRATEGY


def _fast_config(client: Client) -> tuple[dict, dict]:
    try:
        data = client.get("/api/intake-agent")
    except CliError as error:
        raise CliError(
            "当前题有据版本不支持整页直出（fast-intake），请先升级到包含该功能的版本。"
        ) from error
    if not isinstance(data, dict):
        raise CliError("题有据返回的整页直出配置格式不正确。")
    config = data.get("config") or {}
    if not config.get("ready"):
        raise CliError("整页直出模型还没配置或未测试连接，请先在软件「API 配置」检查。", EXIT_NEEDS_USER)
    if not config.get("vision"):
        raise CliError("整页直出需要支持看图的推理模型，请在「API 配置」切换图文模型。", EXIT_NEEDS_USER)
    if not isinstance(config.get("token"), str) or not config["token"]:
        raise CliError("整页直出模型缺少本次授权令牌，请先在软件里重新测试模型。", EXIT_NEEDS_USER)
    return config, data


def _wait_for_pages(
    client: Client,
    paper_id: str,
    timeout: float = FAST_PAGES_WAIT_SECONDS,
    quiet: bool = False,
    interval: float = FAST_PAGES_POLL_INTERVAL,
) -> dict:
    """Wait briefly until upload preprocessing populates pages > 0 (never waits for MinerU blocks)."""
    deadline = time.monotonic() + max(0.0, float(timeout))
    last = None
    while True:
        data = client.get(_agent_url(paper_id))
        pages = int(data.get("pages") or 0)
        status = str(data.get("status") or "")
        if pages >= 1 or data.get("archived") or status in ("failed", "ready", "needs_grouping"):
            return data
        if time.monotonic() >= deadline:
            return data
        if not quiet:
            line = f"正在预处理原卷页面（{data.get('status_label') or status or '排队中'}）"
            if line != last:
                print(f"  … {line}", file=sys.stderr, flush=True)
                last = line
        time.sleep(interval)


def _wait_fast(client: Client, paper_id: str, timeout: float, quiet: bool = False, interval: float = 2.0) -> dict:
    deadline = time.monotonic() + max(1.0, float(timeout or FAST_DEFAULT_TIMEOUT))
    last = None
    while True:
        data = client.get(_agent_url(paper_id))
        job = data.get("job") or {}
        state = job.get("state")
        line = (
            f"{job.get('message') or state or '等待任务'} "
            f"{job.get('progress') or 0}/{data.get('pages') or '?'} 页"
            f" · 已调用 {job.get('calls') or 0}/{job.get('budget') or '?'}"
        )
        if line != last and not quiet:
            print(f"  … {line}", file=sys.stderr, flush=True)
            last = line
        if state not in ("queued", "running"):
            return data
        if time.monotonic() >= deadline:
            return data
        time.sleep(interval)


def _public_job(job: dict | None) -> dict | None:
    if not job:
        return None
    return {key: value for key, value in job.items() if key not in {"token", "provider_token"}}


def _brief_paper(paper_id: str, data: dict) -> dict:
    return {
        "id": paper_id,
        "name": data.get("name") or "",
        "status": data.get("status") or "",
        "status_label": data.get("status_label") or "",
        "archived": bool(data.get("archived")),
        "total": int(data.get("count") or 0),
    }


def _done_result(client: Client, paper_id: str, data: dict, upload_info: dict, elapsed: float) -> dict:
    cards_result = cmd_cards(
        client, SimpleNamespace(paper=paper_id, filter="all", summary=False, json=True)
    )
    paper = cards_result.get("paper") or _brief_paper(paper_id, data)
    job = data.get("job") or {}
    report = job.get("report") or {}
    fast = report.get("fast") or {}
    cards = cards_result.get("cards") or []
    summary = cards_result.get("summary") or {}
    todo_numbers = [card.get("number") for card in cards if card.get("needs_check")]
    if not todo_numbers and fast.get("flagged"):
        todo_numbers = [item.get("number") for item in fast["flagged"] if item.get("number") is not None]
    return {
        "paper": paper,
        "done": True,
        "stage": "done",
        "elapsed_seconds": round(elapsed, 1),
        "upload": upload_info,
        "job": _public_job(job),
        "fast": fast,
        "summary": summary,
        "cards": cards,
        "todo_numbers": todo_numbers,
        "next": {
            "cards": f"tiyouju cards {short(paper_id)} --filter todo --json",
            "show": f"tiyouju show {short(paper_id)} <题号> --out <目录>",
        },
    }


def cmd_fast_intake(client: Client, args) -> dict:
    """整页直出快速结构化一份试卷（支持新上传文件，或 --paper 续跑已有任务）。"""
    started_at = time.monotonic()
    raw_files = [str(item) for item in (getattr(args, "files", None) or []) if str(item).strip()]
    paper_ref = str(getattr(args, "paper", None) or "").strip()
    if raw_files and paper_ref:
        raise CliError("文件和 --paper 只能传一个：新资料传文件，已有资料传 --paper。")
    if not raw_files and not paper_ref:
        raise CliError("请传入试卷照片/PDF 文件，或用 --paper 指定已上传的试卷。")
    files = [Path(item).expanduser() for item in raw_files]
    missing = [str(item) for item in files if not item.is_file()]
    if missing:
        raise CliError("找不到文件：" + "、".join(missing))
    quiet = bool(getattr(args, "json", False))
    if getattr(args, "allow_cloud", False) is not True:
        raise CliError(
            "整页直出需要把原卷发送给当前配置的看图模型，必须明确加 --allow-cloud（MCP 传 allow_cloud=true）。",
            EXIT_NEEDS_USER,
        )
    config, config_data = _fast_config(client)
    token = config["token"]
    max_pages = int(config_data.get("max_pages") or 40)

    upload_info = {"uploaded": False, "duplicate": False, "parse_mode": None}
    requested_parse_mode = (getattr(args, "parse_mode", None) or "auto").strip().lower()
    requested_strategy = getattr(args, "strategy", None)
    if files:
        requested_parse_mode, parse_mode = _resolve_parse_mode(client, requested_parse_mode)
        fast_strategy = _resolve_fast_strategy(requested_strategy, requested_parse_mode)
        upload = cmd_upload(
            client,
            SimpleNamespace(
                files=[str(path) for path in files],
                book=bool(getattr(args, "book", False)),
                parse_mode=parse_mode,
                allow_cloud=True,
                cut_only=False,
                scan_only=True,
                archive_only=False,
                wait=False,
                timeout=0,
                json=quiet,
            ),
        )
        paper = upload["paper"]
        paper_id = str(paper["id"])
        # 不在 CLI 侧空等 MinerU 块（消除 CLI + 后端双等待）：
        # - vision_then_snap / native：立即发纯视觉请求，0 秒等待；
        # - block_guided（如显式 --parse-mode mineru）：仅由后端 _fast_wait_blocks 统一等一次。
        upload_info = {
            "uploaded": True,
            "duplicate": bool(upload.get("duplicate")),
            "requested_parse_mode": requested_parse_mode,
            "parse_mode": parse_mode,
            "strategy": fast_strategy,
            "scan_only": True,
        }
    else:
        if requested_parse_mode not in FAST_PARSE_MODES:
            raise CliError("整页直出的处理方式只能是 auto、native 或 mineru。")
        fast_strategy = _resolve_fast_strategy(requested_strategy, requested_parse_mode)
        paper_id = str(find_paper(client, paper_ref)["id"])

    timeout = float(getattr(args, "timeout", None) or FAST_DEFAULT_TIMEOUT)
    pages_wait = min(FAST_PAGES_WAIT_SECONDS, max(0.0, timeout))
    data = _wait_for_pages(client, paper_id, timeout=pages_wait, quiet=quiet)
    if data.get("archived"):
        raise CliError("原卷已归档，不能整页直出；请先恢复原卷。", EXIT_NEEDS_USER)
    pages = int(data.get("pages") or 0)
    if pages < 1:
        status = str(data.get("status") or "")
        if status in ("queued", "parsing", "segmenting", "reading"):
            raise CliError(
                f"原卷页面仍在预处理中（{status}），等待 {int(pages_wait)} 秒后仍未就绪；"
                f"可稍后用 `tiyouju fast-intake --paper {short(paper_id)} --allow-cloud --json` 继续。"
            )
        raise CliError("这份资料没有可处理的页面。")
    if pages > max_pages:
        raise CliError(f"整页直出每次最多处理 {max_pages} 页，这份资料有 {pages} 页，请拆分后分卷处理。", EXIT_NEEDS_USER)
    job = data.get("job")
    count = int(data.get("count") or 0)
    if count > 0:
        if job and job.get("state") == "done" and job.get("mode") == "fast":
            return _done_result(client, paper_id, data, upload_info, time.monotonic() - started_at)
        raise CliError(
            f"这份试卷已有 {count} 道题卡，不能再整页直出；请用 `tiyouju cards {short(paper_id)}` 查看。",
            EXIT_NEEDS_USER,
        )
    if job and (job.get("mode") or "fast") != "fast":
        raise CliError(
            f"这份试卷已有其它录题任务（{job.get('mode') or '未知'}）处于 {job.get('state')} 状态；"
            "请先在软件里的录题助手处理，避免覆盖已有草稿。",
            EXIT_NEEDS_USER,
        )

    action = None
    if job is None:
        action = "start"
    elif job.get("state") in ("queued", "running"):
        action = None
    elif job.get("state") in ("paused", "failed"):
        action = "resume"
    elif job.get("state") in ("stopped", "done"):
        action = "start"
    else:
        raise CliError(f"录题任务状态异常（{job.get('state') or '未知'}），请先在软件里查看。")

    if action:
        budget = _job_budget(job if action == "resume" else None, pages, getattr(args, "budget", None))
        body = {
            "action": action,
            "run": job.get("run") if job else None,
            "mode": "fast",
            "allow_cloud": True,
            "token": token,
            "budget": budget,
        }
        if action == "start":
            body["fast_strategy"] = fast_strategy
        try:
            data = client.post(_agent_url(paper_id), body)
        except CliError as error:
            raise CliError(str(error), error.code, error_code=error.error_code, details=error.details) from error
        # POST 返回同一份状态；job 已更新为排队中。
        job = data.get("job") or job

    data = _wait_fast(client, paper_id, timeout, quiet=quiet)
    job = data.get("job") or {}
    state = job.get("state")
    if state == "failed":
        message = job.get("message") or "原因不明"
        raise CliError(
            f"整页直出失败：{message}。原卷已保留；可加 --budget 重试 "
            f"`tiyouju fast-intake --paper {short(paper_id)} --allow-cloud --json` 从已完成页继续。",
            details={"paper_id": paper_id, "job": _public_job(job)},
        )
    if state == "done":
        return _done_result(client, paper_id, data, upload_info, time.monotonic() - started_at)
    # 超时或人工暂停：保留状态，稍后用同一 paper 继续等/续跑。
    return {
        "paper": _brief_paper(paper_id, data),
        "done": False,
        "stage": state or "",
        "elapsed_seconds": round(time.monotonic() - started_at, 1),
        "upload": upload_info,
        "job": _public_job(job),
        "pages": pages,
        "next": {
            "wait": f"tiyouju fast-intake --paper {short(paper_id)} --allow-cloud --json",
        },
    }


def show_fast_intake(result: dict) -> str:
    paper = result.get("paper") or {}
    paper_id = str(paper.get("id") or "")
    job = result.get("job") or {}
    if not result.get("done"):
        state = result.get("stage") or job.get("state") or "处理中"
        progress = job.get("progress") or 0
        pages = result.get("pages") or 0
        lines = [
            f"{short(paper_id)} 整页直出尚未结束（{state}，{progress}/{pages} 页，"
            f"已调用 {job.get('calls') or 0}/{job.get('budget') or '?'} 次）。"
        ]
        if job.get("message"):
            lines.append(f"状态：{job['message']}")
        lines.append(f"稍后运行：{result.get('next', {}).get('wait', 'tiyouju fast-intake --paper ' + short(paper_id) + ' --allow-cloud --json')}")
        return "\n".join(lines)
    fast = result.get("fast") or {}
    summary = result.get("summary") or {}
    strategy = {
        "block_guided": "块引导",
        "vision_then_snap": "纯视觉+本地块校准",
        "mixed": "块引导+纯视觉",
        "vision_fallback": "纯视觉兜底",
    }.get(str(fast.get("strategy") or ""), str(fast.get("strategy") or "未知"))
    flagged = fast.get("flagged") or []
    reread = fast.get("reread") or []
    lines = [
        f"{short(paper_id)} 整页直出完成：{summary.get('total', len(result.get('cards') or []))} 道待核对题卡"
        f"（{paper.get('name') or ''}），用时约 {result.get('elapsed_seconds', 0)} 秒。",
        f"模型调用 {job.get('calls') or 0}/{job.get('budget') or '?'} 次 · 策略：{strategy}"
        + (f" · 局部重读 {sum(1 for item in reread if item.get('ok'))} 题" if reread else ""),
    ]
    if flagged:
        lines.append(
            "需重点核对："
            + "、".join(
                f"第 {item.get('number')} 题（{'；'.join(item.get('flags') or [])}）" if item.get("flags") else f"第 {item.get('number')} 题"
                for item in flagged
            )
        )
    else:
        lines.append("黄卡提示：无（仍须逐题对照原卷核对）。")
    lines.append("只生成待核对题卡，未自动通过或入库。")
    if summary.get("todo"):
        lines.append(f"待逐题核对 {summary['todo']} 道；下一步：{result.get('next', {}).get('cards', '')}")
    return "\n".join(lines)
