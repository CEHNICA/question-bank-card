"""助手协同：领活、提交候选、提案、批量导入解析、工作台。"""

from __future__ import annotations

import json
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from .core import OPTION_KEYS, Client, CliError
from .ingest import read_text_arg
from .library import resolve_publication_id

ENRICH_FEATURES = ("knowledge_tags", "ai_answer", "auto_tag_background")
ENRICH_KINDS = ("tags", "answer")
ENRICH_RESULT_BYTES = 256 * 1024


def cmd_features(client: Client, args) -> dict:
    """Read by default; changes only come from explicit flags or MCP choices."""
    enabled, disabled = getattr(args, "enable", None) or [], getattr(args, "disable", None) or []
    if not isinstance(enabled, (list, tuple)) or not isinstance(disabled, (list, tuple)):
        raise CliError("启用/关闭项目需为功能名称列表")
    if any(key not in ENRICH_FEATURES for key in [*enabled, *disabled]):
        raise CliError("这里只能设置 knowledge_tags 或 ai_answer")
    if set(enabled) & set(disabled):
        raise CliError("同一个功能不能同时启用和关闭")
    changes = {**dict.fromkeys(enabled, True), **dict.fromkeys(disabled, False)}
    return (
        client.post("/api/settings/features", {"features": changes})
        if changes
        else client.get("/api/settings/features")
    )


def _enrichment_ids(values) -> list[str]:
    if not isinstance(values, (list, tuple)) or len(values) > 500:
        raise CliError("最多指定 500 个入库题目编号")
    result = []
    for value in values:
        try:
            normalized = str(uuid.UUID(str(value)))
        except (ValueError, TypeError, AttributeError):
            raise CliError("请使用完整的入库题目 UUID（library 会列出）") from None
        if normalized not in result:
            result.append(normalized)
    return result


def _enrichment_agent(client: Client, args) -> str:
    value = " ".join(str(getattr(args, "agent", None) or client.agent).split())
    if not value or len(value) > 40:
        raise CliError("助手名字需为 1–40 个字符")
    return value


def cmd_enrich_tasks(client: Client, args) -> dict:
    limit = getattr(args, "limit", 50)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
        raise CliError("任务数量 limit 需为 1–50")
    ids = _enrichment_ids(getattr(args, "ids", None) or [])
    query = {"limit": str(limit)}
    if ids:
        query["ids"] = ",".join(ids)
    return client.get("/api/library/assistant/tasks?" + urllib.parse.urlencode(query))


def cmd_enrich_auto(client: Client, args) -> dict:
    changes = {}
    for kind in ENRICH_KINDS:
        value = getattr(args, kind, None)
        if value is None:
            continue
        if isinstance(value, bool):
            changes[kind] = value
        elif value in ("on", "off"):
            changes[kind] = value == "on"
        else:
            raise CliError("入库时自动排队只能设置 on/off（MCP 用 true/false）")
    return (
        client.post("/api/settings/library-ai", {"on_intake": changes})
        if changes
        else client.get("/api/settings/library-ai")
    )


def _enrichment_resource(client: Client, publication_id: str, url) -> tuple[str, str]:
    """The app supplies local images, never arbitrary remote URLs or files."""
    if not isinstance(url, str) or not url:
        raise CliError("任务图片地址缺失")
    absolute = urllib.parse.urljoin(client.url + "/", url)
    parsed, local = urllib.parse.urlsplit(absolute), urllib.parse.urlsplit(client.url)
    prefix = f"/api/library/{publication_id}/"
    suffix = parsed.path[len(prefix) :] if parsed.path.startswith(prefix) else ""
    parts = suffix.split("/")
    allowed = suffix == "crop" or (
        len(parts) == 2
        and (
            (parts[0] == "pages" and parts[1].isdigit())
            or (parts[0] == "figures" and re.fullmatch(r"figure-\d{1,3}\.png", parts[1]))
        )
    )
    allowed = allowed or (
        len(parts) == 2 and parts[0] == "question-images" and bool(re.fullmatch(r"question-\d{1,3}\.png", parts[1]))
    )
    if (parsed.scheme, parsed.netloc) != (local.scheme, local.netloc) or parsed.fragment or not allowed:
        raise CliError("任务图片必须来自本机同一道入库题的原卷或配图接口")
    path = urllib.parse.urlunsplit(("", "", parsed.path, parsed.query, ""))
    return path, absolute


def cmd_enrich_prepare(client: Client, args) -> dict:
    publication_id = _enrichment_ids([args.publication_id])[0]
    kinds = getattr(args, "kinds", None) or list(ENRICH_KINDS)
    if not isinstance(kinds, (list, tuple)) or not kinds or any(kind not in ENRICH_KINDS for kind in kinds):
        raise CliError("kinds 只能包含 tags 和 answer")
    payload = {
        "publication_id": publication_id,
        "kinds": list(dict.fromkeys(kinds)),
        "agent": _enrichment_agent(client, args),
    }
    if getattr(args, "job_id", None):
        payload["job_id"] = _enrichment_ids([args.job_id])[0]
    result = client.post("/api/library/assistant/prepare", payload)
    result = json.loads(json.dumps(result))
    images = result.get("images") or {}
    resources = []
    if images.get("crop"):
        path, images["crop"] = _enrichment_resource(client, publication_id, images["crop"])
        resources.append(("crop.png", path))
    for index, figure in enumerate(images.get("figures") or [], 1):
        path, figure["url"] = _enrichment_resource(client, publication_id, figure.get("url"))
        resources.append((f"figure-{index}.png", path))
    for index, fragment in enumerate(images.get("question_images") or [], 1):
        path, fragment["url"] = _enrichment_resource(client, publication_id, fragment.get("url"))
        resources.append((f"question-{index}.png", path))
    for original in images.get("originals") or []:
        _, original["url"] = _enrichment_resource(client, publication_id, original.get("url"))
    result["images"] = images
    local_images = {"crop": None, "figures": []}
    if images.get("question_images"):
        local_images["question_images"] = []
    if not getattr(args, "no_images", False) and resources:
        try:
            folder = (
                Path(args.out).expanduser()
                if getattr(args, "out", None)
                else Path(tempfile.mkdtemp(prefix="tiyouju-enrich-"))
            )
            folder.mkdir(parents=True, exist_ok=True)
            for filename, path in resources:
                target = folder / filename
                target.write_bytes(client.get_bytes(path))
                if filename == "crop.png":
                    local_images["crop"] = str(target.resolve())
                elif filename.startswith("question-"):
                    local_images["question_images"].append(str(target.resolve()))
                else:
                    local_images["figures"].append(str(target.resolve()))
        except OSError as error:
            raise CliError(
                "任务已准备，但图片未能存到本机；请检查输出目录或使用 --no-images 查看本机图片地址"
            ) from error
    result["local_images"] = local_images
    return result


def _enrichment_text_file(filename: str) -> str:
    try:
        with Path(filename).expanduser().open("rb") as stream:
            data = stream.read(ENRICH_RESULT_BYTES + 1)
        if len(data) > ENRICH_RESULT_BYTES:
            raise CliError("单次参考结果文件不能超过 256 KiB")
        return data.decode("utf-8-sig")
    except (OSError, UnicodeError) as error:
        raise CliError("无法读取 UTF-8 参考结果文件") from error


def cmd_enrich_submit(client: Client, args) -> dict:
    job_id = _enrichment_ids([args.job_id])[0]
    fingerprint = getattr(args, "fingerprint", None)
    if not isinstance(fingerprint, str) or not fingerprint.strip():
        raise CliError("请原样提交 prepare 返回的任务 fingerprint")
    if getattr(args, "result_file", None):
        if any(
            getattr(args, field, None) is not None
            for field in ("tags", "answer", "answer_file", "analysis", "analysis_file")
        ):
            raise CliError("使用 --result-file 时不要再单独传标签、答案或解析")
        try:
            result = json.loads(_enrichment_text_file(args.result_file))
        except ValueError:
            raise CliError("参考结果文件不是有效的 JSON") from None
    else:
        result = {}
        if getattr(args, "tags", None) is not None:
            result["tags"] = args.tags
        if getattr(args, "answer", None) is not None:
            result["answer"] = args.answer
        elif getattr(args, "answer_file", None):
            result["answer"] = _enrichment_text_file(args.answer_file)
        if getattr(args, "analysis", None) is not None:
            result["analysis"] = args.analysis
        elif getattr(args, "analysis_file", None):
            result["analysis"] = _enrichment_text_file(args.analysis_file)
    if not isinstance(result, dict) or not result or set(result) - {"tags", "answer", "analysis"}:
        raise CliError("结果只允许 tags，或 answer 和可选 analysis；不能改题面、审核或来源")
    if "tags" in result:
        tags = result["tags"]
        if (
            set(result) != {"tags"}
            or not isinstance(tags, list)
            or not 1 <= len(tags) <= 3
            or not all(isinstance(tag, str) and tag.strip() for tag in tags)
        ):
            raise CliError("标签任务需单独提交目录里的 1–3 个标签")
    elif (
        not isinstance(result.get("answer"), str)
        or not result["answer"].strip()
        or ("analysis" in result and not isinstance(result["analysis"], str))
    ):
        raise CliError("答案任务需要非空 answer 和可选的文字 analysis")
    return client.post(
        "/api/library/assistant/complete",
        {**result, "job_id": job_id, "fingerprint": fingerprint, "agent": _enrichment_agent(client, args)},
    )


def cmd_enrich(client: Client, args) -> dict:
    return {
        "tasks": cmd_enrich_tasks,
        "auto": cmd_enrich_auto,
        "prepare": cmd_enrich_prepare,
        "submit": cmd_enrich_submit,
    }[args.enrich_command](client, args)


# ---------------------------------------------------------------- 助手工作台（1.26.34）


def cmd_claim(client: Client, args) -> dict:
    """领一批助手活。

    每道活都带一个到期时间：助手中途没了（断网、崩了、关掉了），这道活会自己回到
    池子里，别的助手能接着领；不会一直占着，别人永远领不走。
    """
    limit = getattr(args, "limit", 10)
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 50:
        raise CliError("一次最多领 50 道")
    payload = {
        "agent": _enrichment_agent(client, args),
        "limit": limit,
        "kinds": list(getattr(args, "kinds", None) or ENRICH_KINDS),
    }
    ids = getattr(args, "ids", None)
    if ids:
        payload["ids"] = _enrichment_ids(ids)
    return client.post("/api/library/assistant/claim", payload)


def cmd_release(client: Client, args) -> dict:
    """把没干完的助手活交回池子，别的助手能接着领。"""
    job_ids = list(getattr(args, "job_id", None) or [])
    if not job_ids:
        raise CliError("请给出要交回的任务 ID（--job-id）")
    return client.post(
        "/api/library/assistant/release", {"agent": _enrichment_agent(client, args), "ids": _enrichment_ids(job_ids)}
    )


def cmd_propose(client: Client, args) -> dict:
    """交一份题面改动的提案（可选流程）。

    助手也可以直接用 edit-library 改已入库题（直接生成新版本并生效）。
    提案先不改动原题，之后可用 workbench --accept/--reject 或 MCP 工具
    decide_workbench_proposal / decide_workbench_batch 处理并直接发布生效。
    """
    publication_id = resolve_publication_id(client, args.publication_id)
    fields = {}
    stem = read_text_arg(args.stem, getattr(args, "stem_file", None))
    if stem is not None:
        fields["stem"] = stem
    options = {}
    for item in args.option or []:
        key, sep, value = item.partition("=")
        key = key.strip().upper()
        if not sep or key not in OPTION_KEYS:
            raise CliError(f"--option 写成 A=内容（A 到 E），收到的是“{item}”")
        if str(value).strip():
            options[key] = value
    if options:
        fields["options"] = options
    if args.type:
        fields["question_type"] = args.type
    if args.answer is not None:
        fields["answer"] = args.answer
    if args.analysis is not None:
        fields["analysis"] = args.analysis
    if getattr(args, "origin", None) is not None:
        fields["origin"] = args.origin
    if not fields:
        raise CliError("请至少写一项要改的内容")
    return client.post(
        "/api/library/assistant/propose",
        {"publication_id": publication_id, "agent": _enrichment_agent(client, args), "fields": fields},
    )


def cmd_workbench(client: Client, args) -> dict:
    """读待处理提案，或采纳/拒绝单条与批量提案（含题面、选项、题型、题源改动）。"""
    by = _enrichment_agent(client, args)
    publish = not bool(getattr(args, "no_publish", False))
    accept_ids = list(getattr(args, "accept_ids", None) or [])
    reject_ids = list(getattr(args, "reject_ids", None) or [])
    if accept_ids or reject_ids:
        if getattr(args, "dry_run", False):
            return {
                "ok": True,
                "dry_run": True,
                "message": f"将采纳 {len(accept_ids)} 条、拒绝 {len(reject_ids)} 条提案（未写入）。",
                "accept_ids": accept_ids,
                "reject_ids": reject_ids,
            }
        results = []
        for proposal_id in accept_ids:
            payload: dict = {"action": "accept", "by": by, "publish": publish}
            results.append(client.post(f"/api/library/assistant/proposals/{proposal_id}/decide", payload))
        for proposal_id in reject_ids:
            payload = {"action": "reject", "by": by}
            if getattr(args, "reason", None):
                payload["reason"] = args.reason
            results.append(client.post(f"/api/library/assistant/proposals/{proposal_id}/decide", payload))
        return {"ok": True, "dry_run": False, "results": results, "processed": len(results)}

    accept_all = bool(getattr(args, "accept_all", False))
    reject_all = bool(getattr(args, "reject_all", False)) or bool(getattr(args, "clear", False))
    if accept_all and reject_all:
        raise CliError("--accept-all 和 --clear/--reject-all 不能同时使用")
    if accept_all or reject_all:
        action = "accept" if accept_all else "reject"
        payload = {"action": action, "scope": getattr(args, "scope", None) or "all", "by": by}
        if action == "accept":
            payload["publish"] = publish
        if getattr(args, "from_agent", None):
            payload["agent"] = args.from_agent
        if action == "reject" and getattr(args, "reason", None):
            payload["reason"] = args.reason
        if getattr(args, "dry_run", False):
            query: dict[str, str] = {
                "limit": str(int(getattr(args, "limit", None) or 200)),
                "scope": payload["scope"],
                "images": "1" if getattr(args, "images", False) else "0",
            }
            if getattr(args, "from_agent", None):
                query["agent"] = args.from_agent
            snapshot = client.get("/api/library/assistant/workbench?" + urllib.parse.urlencode(query))
            matched = snapshot.get("proposals") or []
            return {
                "ok": True,
                "dry_run": True,
                "action": action,
                "would_process": len(matched),
                "proposals": matched,
                "message": f"将批量{'采纳' if action == 'accept' else '拒绝'} {len(matched)} 条匹配提案（未写入）。",
            }
        return client.post("/api/library/assistant/proposals/batch-decide", payload)

    query = {"limit": str(int(getattr(args, "limit", None) or 50))}
    if getattr(args, "from_agent", None):
        query["agent"] = args.from_agent
    if getattr(args, "scope", None):
        query["scope"] = args.scope
    if getattr(args, "images", False):
        query["images"] = "1"
    if getattr(args, "question_id", None) is not None:
        query["question_id"] = str(args.question_id)
    if getattr(args, "publication_id", None):
        query["publication_id"] = str(args.publication_id).strip()
    return client.get("/api/library/assistant/workbench?" + urllib.parse.urlencode(query))


def show_workbench(result: dict) -> str:
    if result.get("dry_run") and result.get("would_process") is not None:
        return str(result.get("message") or "预览：未写入。")
    if result.get("dry_run") and result.get("accept_ids") is not None:
        return str(result.get("message") or "预览：未写入。")
    if result.get("results"):
        lines = [f"已处理 {len(result['results'])} 条提案："]
        for item in result["results"]:
            proposal = item.get("proposal") or {}
            state = "已采纳" if proposal.get("status") == "accepted" else "已拒绝/已处理"
            lines.append(f"  · {state}：{proposal.get('id') or ''} —— {item.get('message') or ''}")
        return "\n".join(lines)
    if "processed" in result and result.get("action") in {"accept", "reject"}:
        return f"{result.get('message', '已处理待核对提案。')}（剩余待核对：{result.get('remaining', 0)} 条）"
    pending = result.get("pending") or {}
    lines = [
        f"待处理提案：共 {pending.get('text', 0)} 条"
        f"（仅改答案解析 {pending.get('solution_only', 0)} 条，涉及题面 {pending.get('face', 0)} 条；"
        f"当前返回 {pending.get('shown', len(result.get('proposals') or []))} 条）"
    ]
    by_agent = result.get("by_agent") or []
    if by_agent:
        lines.append("按助手汇总：")
        for item in by_agent:
            lines.append(
                f"  - {item.get('agent')}：{item.get('total', 0)} 条"
                f"（纯答案解析 {item.get('solution_only', 0)}，题面 {item.get('face', 0)}）"
            )
    proposals = result.get("proposals") or []
    for p in proposals[:20]:
        flags = ["纯答案解析"] if p.get("solution_only") else ["改了题面"]
        changed = "、".join(p.get("changed") or [])
        lines.append(
            f"  · 第 {p.get('number')} 题（{p.get('source_filename')}）| {p.get('agent')} | {changed} | {'/'.join(flags)} | id={p.get('id')}"
        )
        local_images = p.get("local_images") or []
        for image in local_images:
            lines.append(f"      图片：{image}")
    if len(proposals) > 20:
        lines.append(f"  ……其余 {len(proposals) - 20} 条可用 --json 查看")
    teacher = result.get("teacher") or {}
    if teacher.get("here"):
        lines.append(f"老师当前位置：第 {teacher.get('number')} 题（{teacher.get('state_text')}）")
    return "\n".join(lines)


def _load_solutions_file(path: str) -> list[dict]:
    try:
        raw_text = Path(path).expanduser().read_text(encoding="utf-8-sig")
    except OSError as exc:
        raise CliError(f"无法读取答案解析 JSON 文件：{exc}") from None
    try:
        parsed = json.loads(raw_text)
    except ValueError as exc:
        raise CliError(f"答案解析文件不是合法 JSON：{exc}") from None

    raw_items: list
    if isinstance(parsed, dict) and "items" in parsed:
        raw_items = parsed["items"]
    elif isinstance(parsed, list):
        raw_items = parsed
    elif isinstance(parsed, dict):
        raw_items = []
        for pub_id, val in parsed.items():
            if not isinstance(val, dict):
                raise CliError("映射格式中每道题的值必须是包含 answer / analysis 的 JSON 对象")
            raw_items.append({"publication_id": str(pub_id), **val})
    else:
        raise CliError('答案解析文件格式应为 {"items": [...]}、[...] 或 {题目ID: {"answer": ..., "analysis": ...}}')

    if not isinstance(raw_items, list) or not raw_items:
        raise CliError("答案解析列表不能为空")
    if len(raw_items) > 500:
        raise CliError(f"单批最多导入 500 条解析，请分批后重试（当前 {len(raw_items)} 条）")

    items: list[dict] = []
    for idx, entry in enumerate(raw_items):
        if not isinstance(entry, dict):
            raise CliError(f"第 {idx + 1} 条必须是 JSON 对象")
        pub_id = entry.get("publication_id")
        if pub_id is None:
            pub_id = entry.get("id")
        item: dict = {"publication_id": str(pub_id or "").strip()}
        if "answer" in entry and entry["answer"] is not None:
            item["answer"] = entry["answer"]
        if "analysis" in entry and entry["analysis"] is not None:
            item["analysis"] = entry["analysis"]
        items.append(item)
    return items


def cmd_solutions(client: Client, args) -> dict:
    """批量将标准答案解析直接写入版本化解析层（LibrarySolution），支持干跑与整批撤销。"""
    sub = getattr(args, "solutions_command", None) or "batches"
    if sub == "import":
        items = _load_solutions_file(args.file)
        payload: dict = {
            "items": items,
            "overwrite": bool(getattr(args, "overwrite", False)),
            "dry_run": bool(getattr(args, "dry_run", False)),
            "agent": _enrichment_agent(client, args),
        }
        if getattr(args, "note", None) is not None:
            payload["note"] = args.note
        return client.post("/api/library/solutions/batch", payload, timeout=120)
    if sub == "batches":
        limit = int(getattr(args, "limit", None) or 20)
        return client.get(f"/api/library/solutions/batches?limit={limit}")
    if sub == "undo":
        payload = {}
        if getattr(args, "batch_id", None):
            payload["batch_id"] = args.batch_id
        return client.post("/api/library/solutions/undo", payload)
    raise CliError(f"不支持的 solutions 子命令：{sub}")


def show_solutions(result: dict) -> str:
    if "batches" in result:
        batches = result.get("batches") or []
        if not batches:
            return "暂无批量解析导入记录。"
        lines = [f"批量解析导入记录（共 {result.get('total', len(batches))} 批，展示最近 {len(batches)} 批）："]
        for item in batches:
            state = f"已撤销于 {item['undone_at']}" if item.get("undone_at") else "有效"
            note = f" | 说明：{item['note']}" if item.get("note") else ""
            lines.append(
                f"  - {item['batch_id']} | {item.get('count', 0)} 题 | {item.get('agent') or '老师'} | {state}{note}"
            )
        return "\n".join(lines)
    if "restored" in result:
        return f"{result.get('message', '已撤销批量解析写入。')}（batch_id={result.get('batch_id')}）"
    if result.get("dry_run"):
        lines = [
            f"干跑预览完成（共 {result.get('total', 0)} 题，未写入题库）："
            f"拟新增 {result.get('would_create', 0)}，拟覆盖 {result.get('would_overwrite', 0)}，"
            f"拟跳过已有 {result.get('would_skip_existing', 0)}，校验错误 {result.get('invalid', 0)}，"
            f"仅解析无答案 {result.get('analysis_only_count', 0)}。"
        ]
        for warn in (result.get("warnings") or [])[:10]:
            lines.append(f"  [提醒] {warn}")
        for err in (result.get("errors") or [])[:10]:
            lines.append(f"  [错误] 第 {err.get('index', 0) + 1} 条：{err.get('error')}")
        return "\n".join(lines)
    lines = [
        f"批量解析写入完成（共 {result.get('total', 0)} 题）："
        f"新增 {result.get('created', 0)}，覆盖 {result.get('overwritten', 0)}，"
        f"跳过已有 {result.get('skipped_existing', 0)}，仅解析无答案 {result.get('analysis_only_count', 0)}。"
    ]
    if result.get("batch_id"):
        lines.append(
            f"批次 ID：{result['batch_id']}（可用 `tiyouju solutions undo --batch-id {result['batch_id']}` 整批撤销）"
        )
    for warn in (result.get("warnings") or [])[:10]:
        lines.append(f"  [提醒] {warn}")
    return "\n".join(lines)


def cmd_whereami(client: Client, args) -> dict:
    """问一句：老师此刻在哪、我刚提的有没有被否决。"""
    return client.get("/api/library/assistant/whereami")


def cmd_backup(client: Client, args) -> dict:
    """手动备份题库（支持打包整库、指定卷子/书籍或目录文件夹到指定目录）。"""
    dest = getattr(args, "dest", None)
    raw_papers = getattr(args, "papers", None)
    raw_folders = getattr(args, "folders", None)
    papers = [str(item) for item in raw_papers] if isinstance(raw_papers, (list, tuple)) and raw_papers else None
    folders = [str(item) for item in raw_folders] if isinstance(raw_folders, (list, tuple)) and raw_folders else None
    if papers and folders:
        raise CliError("一次只能指定 --paper 或 --folder 其中一种。")
    if not dest:
        raise CliError("请用 --dest 指定备份包保存文件夹。")
    dest_path = Path(dest).resolve()
    if not dest_path.is_dir():
        raise CliError(f"指定的目录不存在：{dest}")
    payload: dict = {"directory": str(dest_path)}
    if papers:
        payload["paper_ids"] = papers
    if folders:
        payload["tag_ids"] = folders
    return client.post("/api/backup/export", payload)


def show_backup(result: dict) -> str:
    name = result.get("name") or result.get("file") or "题库备份包"
    size = result.get("size")
    size_str = f" ({size / (1024 * 1024):.2f} MB)" if isinstance(size, (int, float)) else ""
    return f"备份完成：{name}{size_str}"


def cmd_stage_figure(client: Client, args) -> dict:
    """暂存一张清稿图供老师并排对照；采纳前不改动原图。"""
    raw_path = getattr(args, "file", None) or getattr(args, "staged_path", None)
    if not raw_path:
        raise CliError("请用 --file 指定暂存清稿图文件路径。")
    staged_path = Path(str(raw_path)).expanduser().resolve()
    if not staged_path.is_file():
        raise CliError(f"找不到清稿图文件：{raw_path}")
    payload: dict = {
        "staged_path": str(staged_path),
        "action": str(getattr(args, "action", None) or "replace").strip().lower(),
        "agent": _enrichment_agent(client, args),
    }
    if getattr(args, "publication_id", None):
        payload["publication_id"] = str(args.publication_id).strip()
    elif getattr(args, "question_id", None) is not None:
        payload["question_id"] = int(args.question_id)
    else:
        raise CliError("请提供 --question-id 或 --publication-id。")
    if payload["action"] == "replace":
        fig_index = getattr(args, "figure_index", None)
        if fig_index is None:
            raise CliError("replace 模式请提供 --figure-index（1 起）。")
        payload["figure_index"] = int(fig_index)
    else:
        payload["slot"] = str(getattr(args, "slot", None) or "stem").strip() or "stem"
    if getattr(args, "note", None):
        payload["note"] = str(args.note)
    if getattr(args, "caption", None):
        payload["caption"] = str(args.caption)
    if getattr(args, "source_asset", None):
        payload["source_asset"] = str(args.source_asset)
    return client.post("/api/library/assistant/stage-figure", payload)


def show_stage_figure(result: dict) -> str:
    item = result.get("item") or {}
    sid = item.get("stage_id") or ""
    num = item.get("number")
    action = "替换" if item.get("action") == "replace" else "新增"
    target = f"第 {item.get('figure_index')} 张" if item.get("figure_index") else f"槽位 {item.get('slot')}"
    return f"已暂存清稿图（{action} {num} 题 {target}）：stage_id={sid}。{result.get('message') or ''}"


def cmd_handoff(client: Client, args) -> dict:
    """读取某份资料的交接单（待审草稿、存疑项、暂存清稿图与待核对提案）。"""
    paper_id = str(getattr(args, "paper_id", None) or "").strip()
    if not paper_id:
        raise CliError("请提供 --paper-id。")
    return client.get("/api/library/assistant/handoff?" + urllib.parse.urlencode({"paper_id": paper_id}))


def show_handoff(result: dict) -> str:
    paper = result.get("paper") or {}
    summary = result.get("summary") or {}
    lines = [
        f"资料交接单：{paper.get('name') or paper.get('id')}",
        f"  题目总数：{paper.get('total_questions', 0)}（待审草稿 {summary.get('pending_draft_count', 0)}，"
        f"存疑 {summary.get('doubt_count', 0)}，暂存清稿图 {summary.get('staged_figure_count', 0)}，"
        f"待核对提案 {summary.get('pending_proposal_count', 0)}）",
    ]
    if summary.get("ready_for_approval"):
        lines.append("  状态：无存疑项与暂存清稿图，可直接一键核对入库。")
    else:
        lines.append("  状态：仍有存疑项或待审清稿图，请优先处理上方汇总项。")
    return "\n".join(lines)
