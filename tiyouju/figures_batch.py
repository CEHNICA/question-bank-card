"""题库配图批量导出与回填：让外部 Agent 按文件夹或单题处理配图后替换回题库。

流程：
1. figures-export 导出原配图到 原图/，写 manifest.json（并建好 清稿/）。
2. Agent / 人处理图片，按相同文件名保存到 清稿/。
3. figures-apply 先预览（默认不写题库）；加 --apply 才上传并生成题目新版本。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.parse
from datetime import datetime
from pathlib import Path

from .core import CliError
from .ingest import _save_published_uploaded_figures
from .library import resolve_folder_ref, resolve_publication_id

BATCH_KIND = "tiyouju-figure-batch"
MANIFEST_NAME = "manifest.json"
ORIGINALS_DIR = "原图"
CLEAN_DIR = "清稿"
MAX_IMAGE_BYTES = 16 * 1024 * 1024
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif")


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _stamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def _safe_name(text: str, limit: int = 40) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", str(text or "").strip()).strip(" ._")
    return (cleaned or "配图批处理")[:limit]


def _short_id(publication: dict) -> str:
    return (
        str(publication.get("short_id") or "") or f"Q-{str(publication.get('id') or '').replace('-', '')[:8].lower()}"
    )


def _write_json(path: Path, payload: dict) -> None:
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temp, path)


def _figure_extension(figure: dict, url: str) -> str:
    candidates = [figure.get("file"), urllib.parse.urlparse(url).path]
    for candidate in candidates:
        suffix = Path(str(candidate or "")).suffix.lower()
        if suffix in IMAGE_EXTS:
            return suffix
    return ".png"


def _figure_url(publication_id: str, figure: dict, index: int) -> str:
    raw = str(figure.get("url") or "").strip()
    if raw:
        parsed = urllib.parse.urlparse(raw)
        path = parsed.path if parsed.scheme else raw
    else:
        path = ""
    if not path:
        name = str(figure.get("file") or f"figure-{index}.png")
        path = f"/api/library/{publication_id}/figures/{urllib.parse.quote(name)}"
    if not path.startswith("/"):
        path = "/" + path
    return path


def _list_folder_publications(client, folder_id: str) -> list[dict]:
    items: list[dict] = []
    seen: set[str] = set()
    offset = 0
    while True:
        query = urllib.parse.urlencode({"mobile_folder": folder_id, "limit": 100, "offset": offset, "sort": "source"})
        data = client.get("/api/library?" + query)
        batch = data.get("items") or []
        for item in batch:
            if not isinstance(item, dict):
                continue
            pub_id = str(item.get("id") or "")
            if pub_id and pub_id not in seen:
                seen.add(pub_id)
                items.append(item)
        if not data.get("has_more") or not batch:
            break
        next_offset = data.get("next_offset")
        offset = int(next_offset) if next_offset is not None else offset + len(batch)
        if offset > 100000:
            break
    return items


def _single_publication(client, ref: str) -> dict:
    publication_id = resolve_publication_id(client, ref)
    detail = client.get(f"/api/library/{publication_id}")
    publication = detail.get("publication") or {}
    if not isinstance(publication, dict) or not publication:
        raise CliError(f"没有找到入库题目：{ref}")
    publication = dict(publication)
    publication.setdefault("id", publication_id)
    return publication


def _export_publication(client, publication: dict, originals_dir: Path, skipped: list[dict]) -> list[dict]:
    publication_id = str(publication.get("id") or "")
    short = _short_id(publication)
    content = publication.get("content") or {}
    figures = content.get("figures") or []
    exported: list[dict] = []
    for index, figure in enumerate(figures, 1):
        if not isinstance(figure, dict):
            skipped.append(
                {
                    "publication_id": publication_id,
                    "short_id": short,
                    "figure_number": index,
                    "reason": "配图数据不完整",
                }
            )
            continue
        if figure.get("missing") is True:
            skipped.append(
                {
                    "publication_id": publication_id,
                    "short_id": short,
                    "figure_number": index,
                    "reason": "题库标记原图文件缺失",
                }
            )
            continue
        url = _figure_url(publication_id, figure, index)
        try:
            data = client.get_bytes(url)
        except CliError as error:
            skipped.append(
                {
                    "publication_id": publication_id,
                    "short_id": short,
                    "figure_number": index,
                    "reason": f"下载失败：{error}",
                }
            )
            continue
        if not data:
            skipped.append(
                {
                    "publication_id": publication_id,
                    "short_id": short,
                    "figure_number": index,
                    "reason": "下载到的图片是空文件",
                }
            )
            continue
        ext = _figure_extension(figure, url)
        filename = f"{short}-{index}{ext}"
        target = originals_dir / filename
        target.write_bytes(data)
        sha256 = hashlib.sha256(data).hexdigest()
        exported.append(
            {
                "id": f"{short}-{index}",
                "short_id": short,
                "publication_id": publication_id,
                "source_filename": publication.get("source_filename") or "",
                "number": publication.get("number"),
                "question_type": publication.get("question_type") or "",
                "version": publication.get("version"),
                "figure_index": index - 1,
                "figure_number": index,
                "slot": figure.get("slot") or "stem",
                "caption": figure.get("caption") or "",
                "file": figure.get("file") or "",
                "url": url,
                "source": f"{ORIGINALS_DIR}/{filename}",
                "target": f"{CLEAN_DIR}/{filename}",
                "sha256": sha256,
                "bytes": len(data),
            }
        )
    return exported


def _write_readme(out_dir: Path, manifest_path: Path) -> None:
    text = (
        "这是题有据的配图批量处理目录。\n"
        "\n"
        f"1. {ORIGINALS_DIR}/ 里是导出的原配图，不要改文件名。\n"
        f"2. 用图片工具处理 {ORIGINALS_DIR}/ 里的图片，结果按相同文件名保存到 {CLEAN_DIR}/（PNG/JPG 均可，文件名保持一致）。\n"
        "3. 先预览（不会改题库）：\n"
        f'   tiyouju figures-apply --manifest "{manifest_path}"\n'
        "4. 核对无误后写入题库：\n"
        f'   tiyouju figures-apply --manifest "{manifest_path}" --apply\n'
        "\n"
        "说明：原图不会被覆盖；写入时会生成题目新版本并保留旧版本，原图注、版式和配图位置保持不变。\n"
    )
    (out_dir / "使用说明.txt").write_text(text, encoding="utf-8")


def cmd_figures_export(client, args) -> dict:
    """导出一个题库文件夹（或一道入库题）的全部配图，并生成 manifest.json。"""
    question_ref = str(getattr(args, "question", None) or "").strip()
    folder_ref = str(getattr(args, "folder", None) or "").strip()
    if question_ref and folder_ref:
        raise CliError("--folder 和 --question 只能二选一。")
    if not question_ref and not folder_ref:
        raise CliError("请指定 --folder <文件夹名称或ID> 或 --question <题目编号>。")
    if question_ref:
        publication = _single_publication(client, question_ref)
        publications = [publication]
        description = (
            f"{publication.get('source_filename') or ''} 第 {publication.get('number')} 题".strip()
            or _short_id(publication)
        )
        scope = {"type": "question", "ref": question_ref, "id": str(publication.get("id") or ""), "name": description}
    else:
        folder = resolve_folder_ref(client, folder_ref)
        publications = _list_folder_publications(client, folder["id"])
        scope = {"type": "folder", "ref": folder_ref, "id": folder["id"], "name": folder["name"]}

    raw_out = str(getattr(args, "out", None) or "").strip()
    if raw_out:
        out_dir = Path(raw_out).expanduser()
    else:
        out_dir = Path.cwd() / "题有据配图批处理" / f"{_safe_name(scope['name'])}-{_stamp()}"
    out_dir = out_dir.resolve()
    originals_dir = out_dir / ORIGINALS_DIR
    clean_dir = out_dir / CLEAN_DIR
    originals_dir.mkdir(parents=True, exist_ok=True)
    clean_dir.mkdir(parents=True, exist_ok=True)

    items: list[dict] = []
    skipped: list[dict] = []
    publications_with_figures = 0
    for publication in publications:
        exported = _export_publication(client, publication, originals_dir, skipped)
        if exported:
            publications_with_figures += 1
            items.extend(exported)

    manifest_path = out_dir / MANIFEST_NAME
    manifest = {
        "version": 1,
        "kind": BATCH_KIND,
        "created_at": _now_iso(),
        "scope": scope,
        "out_dir": str(out_dir),
        "originals_dir": ORIGINALS_DIR,
        "clean_dir": CLEAN_DIR,
        "question_count": len(publications),
        "figure_count": len(items),
        "items": items,
    }
    _write_json(manifest_path, manifest)
    _write_readme(out_dir, manifest_path)
    return {
        "manifest": str(manifest_path),
        "out_dir": str(out_dir),
        "originals_dir": str(originals_dir),
        "clean_dir": str(clean_dir),
        "scope": scope,
        "question_count": len(publications),
        "questions_with_figures": publications_with_figures,
        "figure_count": len(items),
        "skipped": skipped,
        "items": [
            {
                "id": item["id"],
                "publication_id": item["publication_id"],
                "short_id": item["short_id"],
                "number": item["number"],
                "figure_number": item["figure_number"],
                "slot": item["slot"],
                "caption": item["caption"],
                "source": item["source"],
                "target": item["target"],
            }
            for item in items
        ],
    }


def show_figures_export(result: dict) -> str:
    lines = [
        f"已导出 {result.get('figure_count', 0)} 张配图，来自 {result.get('question_count', 0)} 道题"
        f"（其中 {result.get('questions_with_figures', 0)} 道有配图）。",
        f"清单：{result.get('manifest')}",
        f"原图：{result.get('originals_dir')}",
        f"清稿目录：{result.get('clean_dir')}",
    ]
    skipped = result.get("skipped") or []
    if skipped:
        lines.append(f"跳过 {len(skipped)} 张：")
        for entry in skipped[:5]:
            lines.append(
                f"  - {entry.get('short_id') or entry.get('publication_id')} 第 {entry.get('figure_number')} 张：{entry.get('reason')}"
            )
        if len(skipped) > 5:
            lines.append(f"  ……另有 {len(skipped) - 5} 张")
    if not result.get("figure_count"):
        lines.append("这个范围内没有可导出的配图。")
        return "\n".join(lines)
    manifest = result.get("manifest")
    lines.append("处理后的图片按相同文件名放进清稿目录，然后先预览：")
    lines.append(f'tiyouju figures-apply --manifest "{manifest}"')
    lines.append("确认无误后再写入题库（会生成新版本、保留旧版本）：")
    lines.append(f'tiyouju figures-apply --manifest "{manifest}" --apply')
    return "\n".join(lines)


def _is_image_bytes(data: bytes) -> bool:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return True
    if data.startswith(b"\xff\xd8\xff"):
        return True
    if data.startswith((b"GIF87a", b"GIF89a")):
        return True
    if data.startswith(b"BM"):
        return True
    return bool(len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP")


def _resolve_processed_path(item: dict, manifest_dir: Path, from_dir: Path) -> tuple[Path, bool]:
    explicit = str(item.get("processed") or "").strip()
    if explicit:
        path = Path(explicit).expanduser()
        if not path.is_absolute():
            path = manifest_dir / path
        return path, path.is_file()
    target_rel = str(item.get("target") or "").strip()
    name = Path(target_rel).name if target_rel else Path(str(item.get("source") or "")).name
    if not name:
        return from_dir, False
    direct = from_dir / name
    if direct.is_file():
        return direct, True
    stem = Path(name).stem
    for ext in IMAGE_EXTS:
        candidate = from_dir / (stem + ext)
        if candidate.is_file():
            return candidate, True
    return direct, False


def _prepare_items(payload: dict, manifest_dir: Path, from_dir: Path, only: list[str]) -> list[dict]:
    raw_items = payload.get("items")
    if not isinstance(raw_items, list):
        raise CliError("配图清单里没有 items 列表。")
    tokens = {str(token).strip().casefold() for token in only if str(token).strip()}
    matched_tokens: set[str] = set()
    seen_positions: set[tuple[str, int]] = set()
    prepared: list[dict] = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            continue
        item = dict(raw)
        key = (
            str(item.get("publication_id") or ""),
            int(item.get("figure_index", -1)) if isinstance(item.get("figure_index"), int) else -1,
        )
        item_id = str(item.get("id") or "").casefold()
        short_id = str(item.get("short_id") or "").casefold()
        pub_id = str(item.get("publication_id") or "").casefold()
        if tokens:
            hits = {token for token in tokens if token in {item_id, short_id, pub_id}}
            if not hits:
                continue
            matched_tokens.update(hits)
        if key in seen_positions:
            item.update({"status": "invalid", "reason": "清单中同一张配图重复出现"})
            prepared.append(item)
            continue
        seen_positions.add(key)
        path, exists = _resolve_processed_path(item, manifest_dir, from_dir)
        if not exists:
            item.update({"status": "missing", "reason": f"没有找到处理后的图片：{path}"})
            prepared.append(item)
            continue
        try:
            data = path.read_bytes()
        except OSError as error:
            item.update({"status": "invalid", "reason": f"读不了处理后的图片：{error}"})
            prepared.append(item)
            continue
        if not data:
            item.update({"status": "invalid", "reason": "处理后的图片是空文件"})
            prepared.append(item)
            continue
        if len(data) > MAX_IMAGE_BYTES:
            item.update(
                {
                    "status": "invalid",
                    "reason": f"处理后的图片超过 {MAX_IMAGE_BYTES // (1024 * 1024)}MB 上限（{len(data)} 字节）",
                }
            )
            prepared.append(item)
            continue
        if not _is_image_bytes(data):
            item.update(
                {"status": "invalid", "reason": "处理后的文件不是可识别的图片格式（支持 PNG/JPG/WEBP/GIF/BMP）"}
            )
            prepared.append(item)
            continue
        sha256 = hashlib.sha256(data).hexdigest()
        original_sha = str(item.get("sha256") or "").strip().lower()
        if original_sha and sha256 == original_sha:
            item.update({"status": "unchanged", "reason": "和原图完全相同（未改动，跳过）"})
            prepared.append(item)
            continue
        item.update(
            {
                "status": "ready",
                "reason": "",
                "processed": str(path),
                "processed_sha256": sha256,
                "processed_bytes": len(data),
                "_path": str(path),
            }
        )
        prepared.append(item)
    if tokens and tokens != matched_tokens:
        missing_tokens = sorted(
            str(token).strip() for token in only if str(token).strip().casefold() not in matched_tokens
        )
        raise CliError("配图清单里没有这些编号：" + "、".join(missing_tokens))
    return prepared


def _public_item(item: dict) -> dict:
    return {key: value for key, value in item.items() if not key.startswith("_")}


def _status_counts(items: list[dict]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in items:
        status = str(item.get("status") or "")
        counts[status] = counts.get(status, 0) + 1
    return counts


def cmd_figures_apply(client, args) -> dict:
    """把处理后的配图批量回填；默认只预览，--apply 才真正写题库。"""
    manifest_path = Path(str(getattr(args, "manifest", "") or "")).expanduser()
    if not manifest_path.is_absolute():
        manifest_path = (Path.cwd() / manifest_path).resolve()
    if not manifest_path.is_file():
        raise CliError(f"找不到配图清单：{manifest_path}")
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    except OSError as error:
        raise CliError(f"读不了配图清单：{error}") from None
    except ValueError:
        raise CliError("配图清单不是有效的 JSON 文件。") from None
    if not isinstance(payload, dict) or payload.get("kind") != BATCH_KIND:
        raise CliError("这个文件不是 tiyouju figures-export 生成的配图清单。")
    manifest_dir = manifest_path.parent
    raw_dir = str(getattr(args, "from_dir", None) or "").strip()
    if raw_dir:
        from_dir = Path(raw_dir).expanduser()
        if not from_dir.is_absolute():
            from_dir = (Path.cwd() / from_dir).resolve()
    else:
        from_dir = (manifest_dir / str(payload.get("clean_dir") or CLEAN_DIR)).resolve()
    only = list(getattr(args, "only", None) or [])
    items = _prepare_items(payload, manifest_dir, from_dir, only)
    apply_flag = bool(getattr(args, "apply", False))
    if apply_flag and bool(getattr(args, "dry_run", False)):
        raise CliError("--apply 和 --dry-run 不能同时使用")
    result: dict = {
        "mode": "apply" if apply_flag else "preview",
        "applied": False,
        "manifest": str(manifest_path),
        "from_dir": str(from_dir),
        "total_items": len(payload.get("items") or []),
        "selected_items": len(items),
        "counts": _status_counts(items),
        "items": [_public_item(item) for item in items],
    }
    if not items:
        result["message"] = "清单里没有可处理的配图。"
        return result

    ready_groups: dict[str, list[dict]] = {}
    for item in items:
        if item.get("status") == "ready":
            ready_groups.setdefault(str(item.get("publication_id") or ""), []).append(item)

    if not apply_flag:
        return result

    publications_result: list[dict] = []
    for publication_id, group in ready_groups.items():
        first = group[0]
        try:
            info = client.get(f"/api/library/{publication_id}/question")
        except CliError as error:
            for item in group:
                item.update({"status": "failed", "reason": f"读取题目失败：{error}"})
            publications_result.append(
                {
                    "publication_id": publication_id,
                    "ok": False,
                    "reason": str(error),
                    "items": [item["id"] for item in group],
                }
            )
            continue
        if not info.get("editable"):
            reason = str(info.get("reason") or "这道题现在不能编辑，请刷新后重新导出")
            for item in group:
                item.update({"status": "failed", "reason": reason})
            publications_result.append(
                {
                    "publication_id": publication_id,
                    "ok": False,
                    "reason": reason,
                    "items": [item["id"] for item in group],
                }
            )
            continue
        current_figures = info.get("figures") or []
        conflict_reason = ""
        for item in group:
            index = item.get("figure_index")
            if not isinstance(index, int) or index < 0 or index >= len(current_figures):
                conflict_reason = "题库里的配图数量/顺序在导出后变了，请重新 figures-export"
                break
            current = current_figures[index] if isinstance(current_figures[index], dict) else {}
            expected_file = str(item.get("file") or "")
            current_file = str(current.get("file") or "")
            if expected_file and current_file and expected_file != current_file:
                conflict_reason = "题库里的配图在导出后变了，请重新 figures-export"
                break
            expected_slot = str(item.get("slot") or "")
            current_slot = str(current.get("slot") or "")
            if expected_slot and current_slot and expected_slot != current_slot:
                conflict_reason = "题库里的配图位置在导出后变了，请重新 figures-export"
                break
        if conflict_reason:
            for item in group:
                item.update({"status": "conflict", "reason": conflict_reason})
            publications_result.append(
                {
                    "publication_id": publication_id,
                    "ok": False,
                    "reason": conflict_reason,
                    "items": [item["id"] for item in group],
                }
            )
            continue
        replace_files = {int(item["figure_index"]) + 1: Path(item["_path"]) for item in group}
        try:
            saved = _save_published_uploaded_figures(
                client, {"number": first.get("number"), "id": publication_id}, publication_id, replace_files, []
            )
        except CliError as error:
            for item in group:
                item.update({"status": "failed", "reason": str(error)})
            publications_result.append(
                {
                    "publication_id": publication_id,
                    "ok": False,
                    "reason": str(error),
                    "items": [item["id"] for item in group],
                }
            )
            continue
        new_publication_id = str(saved.get("publication_id") or publication_id)
        new_short_id = f"Q-{new_publication_id.replace('-', '')[:8].lower()}"
        version = saved.get("version")
        for item in group:
            item.update(
                {
                    "status": "replaced",
                    "reason": "",
                    "new_publication_id": new_publication_id,
                    "new_short_id": new_short_id,
                    "version": version,
                }
            )
        publications_result.append(
            {
                "publication_id": publication_id,
                "ok": True,
                "new_publication_id": new_publication_id,
                "new_short_id": new_short_id,
                "version": version,
                "items": [item["id"] for item in group],
            }
        )

    result["applied"] = any(item.get("status") == "replaced" for item in items)
    result["applied_at"] = _now_iso()
    result["counts"] = _status_counts(items)
    result["items"] = [_public_item(item) for item in items]
    result["publications"] = publications_result
    result_file = manifest_dir / "apply-result.json"
    try:
        _write_json(result_file, result)
        result["result_file"] = str(result_file)
    except OSError:
        result["result_file"] = ""
    return result


def show_figures_apply(result: dict) -> str:
    counts = result.get("counts") or {}
    mode = result.get("mode")
    if mode == "preview":
        headline = f"预览（未写入题库）：可替换 {counts.get('ready', 0)} 张"
    elif counts.get("replaced"):
        headline = f"已写入题库：替换 {counts.get('replaced', 0)} 张"
    else:
        headline = "已尝试写入题库，但本次没有替换任何配图"
    extras = []
    if counts.get("unchanged"):
        extras.append(f"未变化 {counts['unchanged']} 张")
    if counts.get("missing"):
        extras.append(f"缺图 {counts['missing']} 张")
    if counts.get("invalid"):
        extras.append(f"格式无效 {counts['invalid']} 张")
    if counts.get("conflict"):
        extras.append(f"已过期 {counts['conflict']} 张")
    if counts.get("failed"):
        extras.append(f"失败 {counts['failed']} 张")
    lines = [headline + ("；" + "，".join(extras) if extras else "") + "。"]
    lines.append(f"清单：{result.get('manifest')}")
    if counts.get("missing"):
        lines.append(f"清稿目录：{result.get('from_dir')}（把改好的图片按清单里的文件名放进去）")

    def _line_for(item: dict) -> str:
        status = item.get("status")
        ident = item.get("id") or item.get("short_id") or item.get("publication_id")
        detail = item.get("reason") or ""
        if status == "replaced":
            tail = f"v{item.get('version')}" if item.get("version") is not None else ""
            new_short = item.get("new_short_id")
            return f"  ✓ {ident} 已替换 {tail}" + (
                f"（新编号 {new_short}）" if new_short and new_short != item.get("short_id") else ""
            )
        if status == "ready":
            return f"  → {ident} 待替换（第 {item.get('number')} 题 图 {item.get('figure_number')}）"
        if status in {"failed", "conflict", "invalid"}:
            return f"  ✗ {ident}：{detail}"
        if status == "missing" and len(lines) < 25:
            return f"  · {ident} 缺图：{detail}"
        return ""

    listed = 0
    for item in result.get("items") or []:
        line = _line_for(item)
        if not line:
            continue
        if listed >= 30:
            lines.append("  ……其余条目见清单或 apply-result.json")
            break
        lines.append(line)
        listed += 1
    if mode == "preview" and counts.get("ready"):
        lines.append("确认无误后执行（生成新版本、保留旧版本）：")
        lines.append(f'tiyouju figures-apply --manifest "{result.get("manifest")}" --apply')
    if mode == "apply" and result.get("result_file"):
        lines.append(f"结果文件：{result['result_file']}")
    return "\n".join(lines)
