"""Server-side formula layout for agent-driven exports (CLI / MCP).

The browser export typesets ``rendered_fields`` from the preview the teacher
already opened. An agent calling the CLI has no preview, so this module runs
the very same ``ExamExport.serializeField`` code in the same headless browser
used by PDF export and hands the result to the existing PDF / Word exporters.
Nothing is rewritten: every field is still verified against its stored
publication by ``library_export._capture``.
"""

from __future__ import annotations

import base64
import html
import json
import secrets
import subprocess
import threading
import time
from pathlib import Path
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import ProxyHandler, build_opener

from django.conf import settings
from django.core.exceptions import RequestDataTooBig
from django.http import HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from . import features, library_export as word, library_pdf
from .library_browse import BrowseError, normalize_ids
from .library_drafts import DraftError, _print_options, _title
from .models import PublishedQuestion

ALLOWED_KEYS = {"ids", "title", "print_options", "format", "solutions", "preview_page_count"}
FORMATS = {"pdf", "docx", "split"}
_field_lock = threading.Lock()


def _browser_path() -> Path:
    try:
        return library_pdf._browser_path()
    except word.ExportError:
        raise word.ExportError("自动排版公式需要本机 Microsoft Edge 或 Google Chrome。", 503) from None


def _assets(frontend: Path) -> list[str]:
    """Only the three scripts the serializer actually needs, never network assets."""
    frontend = frontend.resolve()

    def read(name: str) -> str:
        path = (frontend / name).resolve()
        if not path.is_relative_to(frontend) or not path.is_file():
            raise word.ExportError("自动排版文件缺失，请修复或重新安装题有据。", 503)
        return path.read_text(encoding="utf-8")

    return [read(name) for name in ("vendor/katex/katex.min.js", "qb-render.js", "exam-export.js")]


_DRIVER = r"""
window.__qbFieldsStatus = {ready:false};
(async () => {
  try {
    const input = JSON.parse(document.getElementById('fieldData').textContent);
    const items = input.items, options = input.options, format = input.format;
    const QB = window.QBRender, EX = window.ExamExport;
    if (!EX || typeof EX.serializeField !== 'function' || !QB || !QB.OPTION_KEYS) {
      throw new Error('题目排版模块尚未准备好');
    }
    const fields = {};
    for (let index = 0; index < items.length; index++) {
      const item = items[index], content = item.content || {}, out = {};
      const where = `本卷第 ${index + 1} 题` + (item.source_filename || item.origin
        ? `（${item.source_filename || item.origin}，原卷第 ${item.number ?? "?"} 题）` : '');
      const add = (name, value, literal = false) => {
        try {
          const source = String(value ?? "");
          out[name] = literal && source ? { source, blocks: [{ type: "text", start: 0, end: source.length,
            segments: [{ type: "text", start: 0, end: source.length }] }] } : EX.serializeField(source);
        } catch (error) {
          const label = name === "stem" ? "题干" : name === "analysis" ? "解析" : name === "answer" ? "答案"
            : name.startsWith("options.") ? `选项 ${name.slice(-1)}` : "题源";
          throw new Error(`${where}的${label}未能导出${format === 'pdf' ? ' PDF' : ' Word'}：${error.message}`);
        }
      };
      if (options.document !== 'answers' || format === 'split') {
        add('stem', content.stem);
        for (const key of QB.OPTION_KEYS) add(`options.${key}`, content.options?.[key]);
        if (options.origin) add('origin', item.origin || content.origin);
      }
      if (options.document !== 'questions' || format === 'split') {
        const answer = String(item.selected_answer ?? "");
        add('answer', answer, /^\s*[A-H]{1,8}\s*$/.test(answer));
        add('analysis', item.selected_analysis ?? "");
      }
      fields[item.id] = out;
    }
    window.__qbFieldsStatus = {ready:true, fields};
  } catch (error) {
    window.__qbFieldsStatus = {ready:false, error: error && error.message ? error.message : String(error)};
  }
})();
"""


def _field_document(items: list[dict], options: dict, output_format: str) -> str:
    scripts = _assets(Path(settings.FRONTEND_ROOT))
    nonce = secrets.token_urlsafe(24)
    data = json.dumps({"items": items, "options": options, "format": output_format}, ensure_ascii=False)
    data = (
        data.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )
    policy = (
        f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; "
        "img-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"
    )
    script_tags = "".join(
        f'<script nonce="{nonce}" src="data:application/javascript;base64,{base64.b64encode(script.encode()).decode()}"></script>'
        for script in scripts
    )
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta http-equiv="Content-Security-Policy" content="'
        + html.escape(policy, quote=True)
        + '"><title>题有据自动排版</title></head><body>'
        + f'<script nonce="{nonce}" id="fieldData" type="application/json">{data}</script>'
        + script_tags
        + f'<script nonce="{nonce}">{_DRIVER}</script></body></html>'
    )


def _evaluate_fields(document: str, deadline: float) -> dict:
    process = client = None
    try:
        executable = _browser_path()
        with library_pdf._temporary_directory() as directory:
            root = Path(directory).resolve()
            import tempfile

            if root.parent != Path(tempfile.gettempdir()).resolve() or not root.name.startswith("tiyouju-pdf-"):
                raise word.ExportError("自动排版临时目录未能建立，请重试。", 503)
            profile = root / "profile"
            process = library_pdf._launch_browser(executable, profile)
            port = library_pdf._wait_debug_port(profile, process, deadline)
            opener = build_opener(ProxyHandler({}))
            target = library_pdf._wait_page_target(opener, port, process, deadline)
            url = target["webSocketDebuggerUrl"]
            import re

            match = re.fullmatch(rf"ws://(?:127\.0\.0\.1|localhost):{port}(/devtools/page/[A-Za-z0-9_-]+)", url)
            if not match:
                raise ValueError("debug target")
            client = library_pdf._CDP(port, match[1], deadline)
            client.call("Page.enable")
            client.call("Runtime.enable")
            client.call("Network.enable")
            client.call(
                "Network.setBlockedURLs",
                {"urls": ["http://*", "https://*", "ws://*", "wss://*", "ftp://*", "file://*"]},
            )
            frame = client.call("Page.getFrameTree")["frameTree"]["frame"]["id"]
            client.call("Page.setDocumentContent", {"frameId": frame, "html": document})
            while True:
                value = client.call(
                    "Runtime.evaluate",
                    {"expression": "window.__qbFieldsStatus || {ready:false}", "returnByValue": True},
                )
                status = value.get("result", {}).get("value", {})
                if not isinstance(status, dict):
                    status = {}
                if status.get("error"):
                    raise word.ExportError("自动排版公式失败：" + str(status["error"])[:400], 422)
                if status.get("ready"):
                    break
                library_pdf._remaining(deadline)
                time.sleep(0.05)
            if any(event.get("method") == "Runtime.exceptionThrown" for event in client.events):
                raise word.ExportError("自动排版发生错误，未导出不完整的试卷。", 422)
            fields = status.get("fields")
            if not isinstance(fields, dict):
                raise word.ExportError("自动排版结果不完整，请重试。", 422)
            return fields
    except word.ExportError:
        raise
    except (
        OSError,
        ValueError,
        ConnectionError,
        TimeoutError,
        KeyError,
        StopIteration,
        IndexError,
        subprocess.SubprocessError,
        URLError,
    ):
        raise word.ExportError("本机自动排版连接失败，请重试。", 503) from None
    finally:
        library_pdf._cleanup_browser(client, process)


def _serialize_fields(ids: list[str], options: dict, output_format: str, solutions: dict) -> dict:
    from .library_export import _fail, _solution_selection

    found = {str(item.id): item for item in PublishedQuestion.objects.filter(pk__in=ids)}
    use_ai = options["ai_answers"] and features.enabled("ai_answer")
    items = []
    for position, key in enumerate(ids, 1):
        publication = found.get(key)
        if publication is None or publication.status != PublishedQuestion.Status.PUBLISHED:
            _fail(f"第 {position} 题", "这条入库版已撤回、被替代或不存在；请返回组卷处理后再导出", 409)
        # ``_fail`` always raises; spell the narrowing out for mypy.
        assert publication is not None
        where = f"第 {position} 题（{publication.source_filename or '原卷'}，原卷第 {publication.number} 题）"
        content = publication.content
        if not isinstance(content, dict) or not isinstance(content.get("stem"), str):
            _fail(where, "题目快照不完整", 409)
        selected, _is_ai, _solution = _solution_selection(publication, use_ai, solutions.get(key))
        if any(
            selected.get(name) is not None and not isinstance(selected[name], str) for name in ("answer", "analysis")
        ):
            _fail(where, "所选参考答案格式不完整", 409)
        items.append(
            {
                "id": key,
                "type": publication.question_type,
                "source_filename": publication.source_filename or "",
                "number": publication.number,
                "origin": str(content.get("origin") or ""),
                "content": content,
                "selected_answer": str(selected.get("answer") or ""),
                "selected_analysis": str(selected.get("analysis") or ""),
            }
        )
    if not _field_lock.acquire(blocking=False):
        raise word.ExportError("另一份导出正在排版，请稍后重试。", 409)
    try:
        deadline = time.monotonic() + library_pdf.DEADLINE_SECONDS
        fields = _evaluate_fields(_field_document(items, options, output_format), deadline)
    finally:
        _field_lock.release()
    if set(fields) != set(ids) or any(not isinstance(value, dict) for value in fields.values()):
        raise word.ExportError("自动排版结果与选题不一致，请重试。", 422)
    return fields


def export(payload) -> dict:
    """Build rendered fields on the server and run the existing PDF / Word exporter."""
    if not isinstance(payload, dict) or set(payload) - ALLOWED_KEYS:
        raise word.ExportError("导出请求包含不支持的字段")
    output_format = payload.get("format", "pdf")
    if output_format not in FORMATS:
        raise word.ExportError("导出格式只能选 pdf、docx 或 split")
    try:
        ids = normalize_ids(payload.get("ids"))
        title = _title(payload.get("title", "练习"))
        options = _print_options(payload.get("print_options", {}), {"answer_layout": "appendix"}, ids=ids)
    except (BrowseError, DraftError) as error:
        raise word.ExportError(str(error)) from None
    if not ids:
        raise word.ExportError("请先把题目加入卷子")
    raw_ids = payload.get("ids")
    if not isinstance(raw_ids, list) or len(ids) != len(raw_ids):
        raise word.ExportError("选题编号重复，请重新打开组卷")
    word._utf16_map(title, "卷名")
    from . import library_solutions

    try:
        solutions = library_solutions.normalize_map(
            {} if payload.get("solutions") is None else payload["solutions"], ids
        )
    except library_solutions.SolutionError as error:
        raise word.ExportError(str(error), error.status) from None
    fields = _serialize_fields(ids, options, output_format, solutions)
    inner = {key: payload[key] for key in ALLOWED_KEYS if key in payload}
    inner["rendered_fields"] = fields
    if output_format in ("docx", "split"):
        # 没有浏览器预览可供测量：先用 PDF 的分页引擎把同一份卷子真实排一遍，
        # 读出选项栏数、每张图纸面宽度、表格偏移、留白切分、整题同页名单，
        # 再交给 Word 导出器 —— Word 才能和预览/PDF 对齐（否则四图选项会被
        # 估算成竖排大图、表格与图片位置对不上）。量版失败不拦 Word 导出。
        try:
            measured = library_pdf.measure_layout(inner, output_format)
        except Exception:  # noqa: BLE001 - measurement is an enhancement, not a hard requirement
            measured = {}
        if measured:
            inner["print_options"] = {**options, **measured}
    if output_format == "pdf":
        data, filename, count, pages = library_pdf.export(inner)
        try:
            library_pdf._record_pdf_usage({**inner, "print_options": options})
        except Exception:  # noqa: BLE001 - usage history must never break a finished export
            pass
        return {
            "data": data,
            "filename": filename,
            "mime": "application/pdf",
            "count": count,
            "pages": pages,
            "warnings": [],
        }
    warnings: list[str] = []
    data, filename, mime, count = word.export(inner, warnings=warnings)
    try:
        word._record_docx_usage({**inner, "print_options": options}, mime)
    except Exception:  # noqa: BLE001
        pass
    return {"data": data, "filename": filename, "mime": mime, "count": count, "pages": None, "warnings": warnings}


@csrf_exempt
def export_auto_view(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    from .views import _body, _guard

    rejected = _guard(request)
    if rejected:
        return rejected
    if request.META.get("REMOTE_ADDR") not in {"127.0.0.1", "::1"} and not getattr(request, "lan_device", None):
        return JsonResponse({"error": "导出需从本机题库页面发起"}, status=403)
    try:
        payload = _body(request, limit=word.MAX_BODY)
        if payload is None:
            raise word.ExportError(
                "导出请求格式不正确或超过 2 MiB，请减少选题", 413 if len(request.body) > word.MAX_BODY else 400
            )
        result = export(payload)
    except RequestDataTooBig:
        return JsonResponse({"error": "导出内容超过 2 MiB，请减少选题、分批导出"}, status=413)
    except word.ExportError as error:
        return JsonResponse({"error": str(error)}, status=error.status)
    except Exception as error:  # noqa: BLE001 - unexpected failures still need a readable reason
        label = "PDF" if (isinstance(locals().get("payload"), dict) and payload.get("format") == "pdf") else "Word"
        diagnostic = word.unexpected_export_error(label, error)
        return JsonResponse({"error": word.export_failed_message(label, diagnostic)}, status=500)
    response = HttpResponse(result["data"], content_type=result["mime"])
    extension = {"application/pdf": "pdf", "application/zip": "zip"}.get(result["mime"], "docx")
    response["Content-Disposition"] = (
        "attachment; filename=practice." + extension + "; filename*=UTF-8''" + quote(result["filename"])
    )
    response["X-Question-Count"] = str(result["count"])
    if result["pages"] is not None:
        response["X-Page-Count"] = str(result["pages"])
    if result["warnings"]:
        response["X-QB-Layout-Warning"] = quote(" ".join(result["warnings"]), safe="")
    response["Cache-Control"] = "no-store"
    from .export_preferences import deliver

    return deliver(
        request, response, result["data"], result["filename"], count=result["count"], pages=result["pages"] or 0
    )
