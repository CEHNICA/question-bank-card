"""公共底座：连本机的题有据、找试卷找题、题卡状态摘要。"""

from __future__ import annotations

import json
import math
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

if not getattr(sys, "frozen", False):
    _REPO_ROOT = Path(__file__).resolve().parent.parent
    if str(_REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(_REPO_ROOT))

try:
    from core.version import APP_VERSION as VERSION
except ImportError:  # source checkout: backend/ is not on sys.path
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
    try:
        from core.version import APP_VERSION as VERSION
    except ImportError:
        VERSION = "dev"

DEFAULT_PORT = 8768
DEFAULT_AGENT = "AI 助手"
APP_EXE = "QuestionBankCard.exe"
OPTION_KEYS = ("A", "B", "C", "D", "E")
SLOTS = ("stem", *OPTION_KEYS)
TYPES = {
    "single_choice": "单选题",
    "multiple_choice": "多选题",
    "fill_blank": "填空题",
    "true_false": "判断题",
    "free_response": "解答题",
    "unknown": "题型未定",
}
# 题型没读出来的题不能通过、不能入库（1.10）：先 fix --type 选一个。
TYPE_BLOCKED = (
    "题型还没定：用 fix --type 选题型（single_choice/multiple_choice/fill_blank/true_false/free_response）后才能通过"
)
DECIDED_TYPES = [key for key in TYPES if key != "unknown"]
STATES = {"waiting": "等待识读", "reading": "识读中", "green": "识读完成", "yellow": "需核对", "red": "识读失败"}
FIGURE_BLOCKS = {"blocked_missing": "可能漏图", "conflict": "配图冲突"}
ACTIVE = {"queued", "parsing", "segmenting", "reading"}
FILTERS = ("all", "todo", "green", "approved", "ai", "human")

# 接管指南的正文来源：技能包里的原文件，手册只有一份。
# 专项长尾指南（如 book-structure / latex-math / video-question-mining / doubao-multiquestion）
# 通过 SKILL_TOPICS 按需读取，不塞进无参全量输出，避免拖大默认上下文。
GUIDE_FILES = (
    "SKILL.md",
    "references/assistant-operations.md",
    "references/intake-review.md",
    "references/fast-intake.md",
    "references/paper-export.md",
    "references/library-operations.md",
    "references/commands.md",
    "references/question-workflow.md",
    "references/figure-restoration.md",
    "references/install-finish.md",
)

# Exit codes an agent can branch on.
EXIT_ERROR = 1
EXIT_NOT_RUNNING = 2
EXIT_NEEDS_USER = 3

# 偶发的 500/502/503/504 多是后台正占着 SQLite（别的会话在写库）或请求没走完，
# 等一两秒重试通常就过了 —— 以前要助手自己写循环 sleep 重试，现在 Client 默认重试。
# 想关掉：设环境变量 TIYOUJU_RETRIES=0。
TRANSIENT_HTTP = {500, 502, 503, 504}
RETRY_DELAYS = (1.0, 2.0)


class CliError(Exception):
    def __init__(self, message: str, code: int = EXIT_ERROR, *, error_code: str = "", details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.error_code = error_code
        self.details = dict(details or {})


# ---------------------------------------------------------------- 连接本机的题有据


def user_root() -> Path:
    local = os.environ.get("LOCALAPPDATA", "").strip()
    return Path(local) / "QuestionBankCard" if local else Path.home() / ".questionbankcard"


def base_url() -> str:
    """Where the running app listens: TIYOUJU_URL, the launcher's instance file, or 8768."""
    explicit = os.environ.get("TIYOUJU_URL", "").strip().rstrip("/")
    if explicit:
        return explicit
    try:
        record = json.loads((user_root() / "runtime" / "instance.json").read_text(encoding="utf-8"))
        port = int(record.get("port"))
        if 0 < port < 65536:
            return f"http://127.0.0.1:{port}"
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    return f"http://127.0.0.1:{DEFAULT_PORT}"


class Client:
    """Talks to the local app only; never through a system proxy."""

    def __init__(self, url: str | None = None, agent: str = DEFAULT_AGENT):
        self.url = (url or base_url()).rstrip("/")
        self.agent = agent
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            self.retries = max(0, int(os.environ.get("TIYOUJU_RETRIES", "2")))
        except ValueError:
            self.retries = 2

    def _open(self, request: urllib.request.Request, timeout: float):
        for attempt in range(self.retries + 1):
            try:
                return self.opener.open(request, timeout=timeout)
            except urllib.error.HTTPError as error:
                if error.code in TRANSIENT_HTTP and attempt < self.retries:
                    delay = RETRY_DELAYS[min(attempt, len(RETRY_DELAYS) - 1)]
                    try:
                        error.close()
                    except OSError:
                        pass
                    print(
                        f"题有据暂时返回 {error.code}，{delay:g} 秒后重试（{attempt + 1}/{self.retries}）…",
                        file=sys.stderr,
                    )
                    time.sleep(delay)
                    continue
                payload: dict = {}
                try:
                    loaded = json.loads(error.read().decode("utf-8"))
                    if isinstance(loaded, dict):
                        payload = loaded
                except (ValueError, UnicodeDecodeError, AttributeError):
                    payload = {}
                # 错误体不一定叫 error：连接测试失败时后端返回的是完整的探测结果，
                # 真正的原因在 message 里。先认 error，再认 message，别丢成人话之外的东西。
                message = payload.get("error") or payload.get("message")
                error_code = payload.get("code") if isinstance(payload.get("code"), str) else ""
                details = {key: value for key, value in payload.items() if key not in {"error", "message", "code"}}
                raise CliError(
                    str(message) if message else f"题有据返回错误 {error.code}", error_code=error_code, details=details
                ) from None
            except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as error:
                is_timeout = isinstance(error, TimeoutError) or (
                    isinstance(error, urllib.error.URLError)
                    and isinstance(getattr(error, "reason", None), TimeoutError)
                )
                if is_timeout:
                    method = (request.get_method() or "GET").upper()
                    req_path = urllib.parse.urlsplit(request.full_url).path or "/"
                    if method in {"POST", "PUT", "PATCH", "DELETE"}:
                        raise CliError(
                            f"等待题有据响应超时（超过 {timeout:g} 秒，{method} {req_path}）："
                            "服务端可能仍在处理或已提交成功！请先查询确认结果，切勿盲目重试以免造成重复写入。",
                            EXIT_ERROR,
                            error_code="read_timeout",
                        ) from error
                    raise CliError(
                        f"读取题有据超时（超过 {timeout:g} 秒，{method} {req_path}），软件可能正忙于处理批量任务，请稍后重试。",
                        EXIT_ERROR,
                        error_code="read_timeout",
                    ) from error
                raise CliError(
                    f"连不上题有据（{self.url}）。软件没有打开的话，运行 `tiyouju start`。", EXIT_NOT_RUNNING
                ) from error
        raise CliError("题有据返回错误 500")  # pragma: no cover - loop always returns or raises

    def get(self, path: str, timeout: float = 30) -> dict:
        request = urllib.request.Request(self.url + path, headers={"X-QB-Request": "1"})
        with self._open(request, timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def get_bytes(self, path: str, timeout: float = 60) -> bytes:
        with self._open(urllib.request.Request(self.url + path), timeout) as response:
            return response.read()

    def post(self, path: str, body: dict | None = None, timeout: float = 180) -> dict:
        data = json.dumps(body or {}, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self.url + path, data=data, method="POST", headers={"Content-Type": "application/json", "X-QB-Request": "1"}
        )
        with self._open(request, timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def download(self, path: str, body: dict | None = None, timeout: float = 300) -> tuple[bytes, dict[str, str]]:
        """POST JSON and return raw attachment bytes plus lower-cased response headers (PDF/Word export)."""
        data = json.dumps(body or {}, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self.url + path, data=data, method="POST", headers={"Content-Type": "application/json", "X-QB-Request": "1"}
        )
        with self._open(request, timeout) as response:
            headers = {key.lower(): value for key, value in response.headers.items()}
            return response.read(), headers

    def put(self, path: str, body: dict | None = None, timeout: float = 180) -> dict:
        data = json.dumps(body or {}, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self.url + path, data=data, method="PUT", headers={"Content-Type": "application/json", "X-QB-Request": "1"}
        )
        with self._open(request, timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def patch(self, path: str, body: dict | None = None, timeout: float = 180) -> dict:
        data = json.dumps(body or {}, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self.url + path,
            data=data,
            method="PATCH",
            headers={"Content-Type": "application/json", "X-QB-Request": "1"},
        )
        with self._open(request, timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def upload(self, files: list[Path], fields: dict[str, str], timeout: float = 900) -> dict:
        boundary = f"----tiyouju{uuid.uuid4().hex}"
        parts: list[bytes] = []
        for name, value in fields.items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        for path in files:
            kind = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            quoted = urllib.parse.quote(path.name)
            head = (
                f'--{boundary}\r\nContent-Disposition: form-data; name="file"; '
                f"filename=\"{quoted}\"; filename*=UTF-8''{quoted}\r\nContent-Type: {kind}\r\n\r\n"
            )
            parts.append(head.encode() + path.read_bytes() + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        request = urllib.request.Request(
            self.url + "/api/papers",
            data=b"".join(parts),
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "X-QB-Request": "1"},
        )
        with self._open(request, timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def upload_image(
        self, path: str, file_path: Path, fields: dict[str, str] | None = None, timeout: float = 180
    ) -> dict:
        boundary = f"----tiyouju{uuid.uuid4().hex}"
        parts: list[bytes] = []
        for name, value in (fields or {}).items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        kind = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        quoted = urllib.parse.quote(file_path.name)
        head = (
            f'--{boundary}\r\nContent-Disposition: form-data; name="image"; '
            f"filename=\"{quoted}\"; filename*=UTF-8''{quoted}\r\nContent-Type: {kind}\r\n\r\n"
        )
        parts.append(head.encode() + file_path.read_bytes() + b"\r\n")
        parts.append(f"--{boundary}--\r\n".encode())
        request = urllib.request.Request(
            self.url + path,
            data=b"".join(parts),
            method="POST",
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}", "X-QB-Request": "1"},
        )
        with self._open(request, timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def running(self) -> bool:
        try:
            return self.get("/api/health", timeout=3).get("ok") is True
        except CliError:
            return False


# ---------------------------------------------------------------- 找试卷、找题


def short(paper_id: str) -> str:
    return str(paper_id)[:8]


def papers(client: Client) -> list[dict]:
    return client.get("/api/papers").get("papers", [])


def find_paper(client: Client, ref: str) -> dict:
    """By id (or its first characters), "latest", or part of the name."""
    items = papers(client)
    if not items:
        raise CliError("题有据里还没有试卷。先用 `tiyouju upload 文件` 上传一份。")
    text = str(ref or "").strip()
    if text in {"", "latest", "最新"}:
        return max(items, key=lambda item: item.get("created_at") or "")
    lowered = text.lower()
    by_id = [item for item in items if str(item["id"]).lower().startswith(lowered)]
    if len(by_id) == 1 or (by_id and len(lowered) >= 32):
        return by_id[0]
    by_name = [
        item
        for item in items
        if lowered in str(item.get("name", "")).lower() or lowered in str(item.get("filename", "")).lower()
    ]
    if len(by_name) == 1:
        return by_name[0]
    matches = by_id or by_name
    if not matches:
        raise CliError(f"找不到试卷“{text}”。运行 `tiyouju papers` 看看有哪些。")
    listing = "；".join(f"{short(item['id'])} {item.get('name')}" for item in matches[:8])
    raise CliError(f"“{text}”对得上好几份试卷：{listing}。请用编号（前 8 位就行）。")


def paper_detail(client: Client, paper: dict) -> dict:
    return client.get(f"/api/papers/{paper['id']}")


def find_card(detail: dict, ref: str) -> dict:
    """By question number, or ``#<id>`` when numbers repeat (books restart numbering)."""
    text = str(ref).strip()
    questions = detail.get("questions", [])
    if text.startswith("#"):
        for question in questions:
            if str(question["id"]) == text[1:]:
                return question
        raise CliError(f"这份试卷里没有题卡 {text}")
    try:
        number = int(text.removeprefix("第").removesuffix("题"))
    except ValueError:
        raise CliError(f"题号“{text}”不对：用数字，例如 9；题号重复时用 #编号") from None
    matches = [question for question in questions if question.get("number") == number]
    if len(matches) == 1:
        return matches[0]
    if not matches:
        raise CliError(f"这份试卷里没有第 {number} 题")
    listing = "；".join(f"#{item['id']}（{group_title(item) or '未分组'}）" for item in matches)
    raise CliError(f"第 {number} 题有好几道：{listing}。请用 #编号。")


def group_title(question: dict) -> str:
    group = question.get("group")
    return (group.get("title") or "") if isinstance(group, dict) else ""


# ---------------------------------------------------------------- 题卡的状态


def approval(question: dict) -> str:
    """human / ai / "" (the server only reports approvals of the current version)."""
    if not question.get("approved"):
        return ""
    return question.get("approved_by") or "human"


def issues(question: dict) -> list[str]:
    review = question.get("figure_review") or {}
    found = []
    if question.get("state") == "red":
        found.append(question.get("error") or "识读失败")
    if review.get("status") in FIGURE_BLOCKS:
        found.append(f"{FIGURE_BLOCKS[review['status']]}：{review.get('reason', '')}".rstrip("："))
    if question.get("approval_stale"):
        found.append("通过以后内容变了，需要重新核对")
    blocked = type_blocked(question)
    if blocked:
        found.append(TYPE_BLOCKED)
    for flag in question.get("flags") or []:
        if blocked and str(flag).startswith("题型没读出来"):
            continue
        if flag not in found and not any(flag in item for item in found):
            found.append(flag)
    return found


def type_blocked(question: dict) -> bool:
    return bool(question.get("type_blocked")) and question.get("state") in {"green", "yellow"}


def needs_check(question: dict) -> bool:
    review = question.get("figure_review") or {}
    return not approval(question) and (
        question.get("state") in {"yellow", "red"}
        or review.get("status") in FIGURE_BLOCKS
        or bool(question.get("approval_stale"))
        or type_blocked(question)
    )


def matches_filter(question: dict, name: str) -> bool:
    who = approval(question)
    if name == "todo":
        return needs_check(question)
    if name == "green":
        return not who and question.get("state") == "green" and not needs_check(question)
    if name == "approved":
        return bool(who)
    if name in {"ai", "human"}:
        return who == name
    return True


def card_summary(question: dict) -> dict:
    review = question.get("figure_review") or {}
    publication = question.get("publication") or {}
    regions = [r for r in (question.get("regions") or []) if isinstance(r, dict)]
    pages = sorted({int(r["page_idx"]) for r in regions if isinstance(r.get("page_idx"), int)})
    return {
        "id": question["id"],
        "number": question.get("number"),
        "group": group_title(question),
        "type": question.get("question_type"),
        "type_blocked": type_blocked(question),
        "origin": question.get("origin") or "",
        "state": question.get("state"),
        "approved_by": approval(question),
        "approval_agent": question.get("approval_agent") or "",
        "needs_check": needs_check(question),
        "issues": issues(question),
        "flags": list(question.get("flags") or []),
        # 复核分流：跨页/多区域题优先看跨页、双栏与漏切，pages 为 0 基原页码
        "pages": pages,
        "cross_page": len(pages) > 1,
        "multi_region": len(regions) > 1,
        "regions": len(regions),
        "figures": len(question.get("figures") or []),
        "figure_status": review.get("status", ""),
        "published": bool(publication),
        # mineru: MinerU's draft nobody has checked against the page yet (AI 助手读题).
        "text_source": question.get("text_source") or "",
        "stem": question.get("stem") or "",
        "links": question.get("links") or [],
        "display_name": question.get("display_name") or "",
        "note": question.get("note") or "",
        "body_mode": question.get("body_mode", "text"),
        "processing_mode": question.get("processing_mode", "auto"),
        "question_images": question.get("question_images") or [],
    }


def first_line(text: str, limit: int = 60) -> str:
    line = " ".join(str(text or "").split())
    return line if len(line) <= limit else line[: limit - 1] + "…"


def _parse_timestamp_part(text: str) -> int:
    text = str(text or "").strip()
    if text.isdigit():
        return int(text)
    parts = text.split(":")
    if not parts or len(parts) > 3 or not all(part.isdigit() for part in parts):
        raise CliError("时间戳请写秒数（如 270）或时分秒（如 04:30）")
    total = 0
    for part in parts:
        total = total * 60 + int(part)
    return total


def link_payload_from_values(values) -> list[dict]:
    """--link values -> API link objects.

    ``URL`` / ``URL|说明|YYYY-MM-DD`` / ``URL|说明|YYYY-MM-DD|270`` /
    ``URL|说明|YYYY-MM-DD|04:30-05:00`` (video second / range).
    """
    parsed = []
    for raw in values or []:
        if isinstance(raw, dict):
            url = str(raw.get("url") or "").strip()
            if not url:
                raise CliError("链接里没有网址")
            item = {
                "url": url,
                "label": str(raw.get("label") or "").strip(),
                "published_at": str(raw.get("published_at") or "").strip(),
            }
            for key in ("t", "t_end"):
                if raw.get(key) is not None:
                    item[key] = raw[key]
            parsed.append(item)
            continue
        parts = str(raw).split("|")
        url = parts[0].strip()
        if not url:
            raise CliError("--link 里没有网址")
        item = {
            "url": url,
            "label": parts[1].strip() if len(parts) > 1 else "",
            "published_at": parts[2].strip() if len(parts) > 2 else "",
        }
        stamp = parts[3].strip() if len(parts) > 3 else ""
        if stamp:
            # A range like 04:30-05:00 has the dash between the two stamps;
            # a plain stamp has no dash.
            if "-" in stamp and not stamp.startswith("-"):
                start_text, _, end_text = stamp.partition("-")
                item["t"] = _parse_timestamp_part(start_text)
                if end_text.strip():
                    item["t_end"] = _parse_timestamp_part(end_text)
            else:
                item["t"] = _parse_timestamp_part(stamp)
        extra_end = parts[4].strip() if len(parts) > 4 else ""
        if extra_end:
            item["t_end"] = _parse_timestamp_part(extra_end)
        parsed.append(item)
    return parsed


def format_link_timestamp(link: dict) -> str:
    def fmt(seconds) -> str:
        total = int(seconds)
        hours, rem = divmod(total, 3600)
        minutes, secs = divmod(rem, 60)
        if hours:
            return f"{hours}:{minutes:02d}:{secs:02d}"
        return f"{minutes:02d}:{secs:02d}"

    start = link.get("t")
    if start is None:
        return ""
    end = link.get("t_end")
    return f"{fmt(start)}–{fmt(end)}" if end is not None else fmt(start)


def link_suffix(link: dict) -> str:
    parts = [str(part) for part in (link.get("label"), link.get("published_at")) if part]
    stamp = format_link_timestamp(link)
    if stamp:
        parts.append(stamp)
    return " · ".join(parts)


def candidate_key(item: dict) -> str | None:
    """The page/bbox identity the app uses for a figure candidate (figure_policy.candidate_key).

    1.25.97：这里的四舍五入必须和应用、和网页完全一样 —— 一位小数、逢五进位、
    夹到 0–1000、去尾零。以前这里用的是 Python 的 round(v, 1)（银行家舍入），
    90.55 会得 90.5，而应用和网页得 90.6：同一张候选图三个身份，助手按自己那份
    去核对，结论和界面对不上。
    """
    bbox = item.get("bbox") if isinstance(item, dict) else None
    if (
        not isinstance(item.get("page_idx") if isinstance(item, dict) else None, int)
        or not isinstance(bbox, list)
        or len(bbox) != 4
    ):
        return None
    if any(
        isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in bbox
    ):
        return None
    x0, y0, x1, y1 = (max(0, min(1000, float(value))) for value in bbox)
    if x1 - x0 < 3 or y1 - y0 < 3:
        return None

    def shown(number: float) -> str:
        return f"{number:.1f}".rstrip("0").rstrip(".")

    rounded = [
        float(Decimal(repr(float(value))).quantize(Decimal("0.1"), rounding=ROUND_HALF_UP))
        for value in (x0, y0, x1, y1)
    ]
    return f"{item['page_idx']}:" + ",".join(shown(value) for value in rounded)


def candidates(question: dict) -> list[dict]:
    """Figure candidates numbered 图1、图2… as drawn on ``show``'s marked crop."""
    used = {}
    for figure in question.get("figures") or []:
        for piece in (figure, *(figure.get("parts") or [])):
            key = piece.get("candidate_key") or candidate_key(piece)
            if key:
                used[key] = figure.get("slot", "stem")
    result = []
    for index, item in enumerate(question.get("figure_candidates") or []):
        key = candidate_key(item)
        if key is None:
            continue
        result.append(
            {
                "number": index + 1,
                "key": key,
                "page": item["page_idx"] + 1,
                "bbox": item["bbox"],
                "used_as": used.get(key, ""),
            }
        )
    return result
