"""向官网 tiyouju.com 检查并安装新版本。

只访问 tiyouju.com。安装包要和官网给出的 SHA-256 对得上才运行。
题库文件只做一份拷贝备份，不打开、不读取里面的题目。
"""

from __future__ import annotations

import hashlib
import http.client
import json
import logging
import os
import re
import sqlite3
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import TypedDict

from django.conf import settings
from django.http import HttpRequest, HttpResponseNotAllowed, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from .version import APP_VERSION

logger = logging.getLogger(__name__)

_DEFAULT_URLOPEN = urllib.request.urlopen
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

OFFICIAL_HOSTS = frozenset({"tiyouju.com", "www.tiyouju.com"})
# 仅允许安装包二进制流经官网 302 跳转到受信任的官方加速直链域名；
# 版本清单（LATEST_URL）与校验码（CHECKSUM_URL）仍严格锁定在 OFFICIAL_HOSTS，
# 且安装包落盘后必须通过官网 SHA-256 校验才允许安装。
INSTALLER_CDN_HOSTS = frozenset({"1831911687.cdn.123clouddisk.cn"})
INSTALLER_ALLOWED_HOSTS = OFFICIAL_HOSTS | INSTALLER_CDN_HOSTS
OFFICIAL_RELEASE_HOSTS = frozenset({"tiyouju.com", "www.tiyouju.com", "github.com"})
LATEST_URL = "https://tiyouju.com/api/latest-release"
# 应用内更新优先走官网国内高速直链（302 到 123 云盘直链 CDN，支持多线程分片）；
# 若直链不可用、超时或校验异常，自动无感回落到官网同源 R2 备用线路。
INSTALLER_URL = "https://tiyouju.com/download/installer?source=cn"
INSTALLER_FALLBACK_URL = "https://tiyouju.com/download/installer?source=r2"
CHECKSUM_URL = "https://tiyouju.com/download/SHA256SUMS.txt"
MAX_INSTALLER_BYTES = 800 * 1024 * 1024
_DOWNLOAD_WORKERS = 6
_DOWNLOAD_CHUNK_BYTES = 2 * 1024 * 1024
_READ_BLOCK_BYTES = 128 * 1024
# 官网 51MB 安装包分成 26 个 2MB 分片并发下载。以前单片只重试 3 次、退避不到 1 秒，
# 家庭网络或代理偶发抖动就会让 80% 多的进度整包报废（用户实测 87.8% 失败）。
# 兜底源给每个分片更充足的指数退避重试；存在备用线路的高速源用较短重试次数以便快速回退。
_CHUNK_MAX_RETRIES = 9
_FAST_CHUNK_MAX_RETRIES = 3
_CHUNK_RETRY_BASE_SECONDS = 0.6
_CHUNK_RETRY_MAX_SECONDS = 8.0
_INSTALL_LOCK = threading.Lock()
_CANCEL_DOWNLOAD = threading.Event()
# 只由持有 _INSTALL_LOCK 的任务改写；安装确认不接收浏览器传入的文件路径。
_READY_INSTALLER: tuple[Path, str, str] | None = None
_INSTALLING = False
_PROGRESS_LOCK = threading.Lock()
_VERSION_PART = re.compile(r"^\d+$")
_CONTENT_RANGE_RE = re.compile(r"^bytes\s+(\d+)-(\d+)/(\d+)$", re.IGNORECASE)
_ACTIVE_STATUSES = frozenset({"preparing", "downloading", "verifying", "cancelling", "backing_up", "launching"})


class _ProgressState(TypedDict):
    status: str
    stage_label: str
    version: str
    bytes_downloaded: int
    bytes_total: int
    speed_bps: float
    eta_seconds: int | None
    error: str
    download_id: str


_PROGRESS_STATE: _ProgressState = {
    "status": "idle",
    "stage_label": "",
    "version": "",
    "bytes_downloaded": 0,
    "bytes_total": 0,
    "speed_bps": 0.0,
    "eta_seconds": None,
    "error": "",
    "download_id": "",
}
_SPEED_SAMPLES: deque[tuple[float, int]] = deque(maxlen=64)


class UpdateError(Exception):
    """更新没做成。消息可以给用户看，不含下载内容。"""


class DownloadCancelled(UpdateError):
    """用户取消，不作为下载失败显示。"""


class _UntrustedRedirectError(UpdateError):
    """重定向落到白名单之外的非官方域名，立即中止且禁止回退重试。"""


def _check_download_cancelled() -> None:
    if _CANCEL_DOWNLOAD.is_set():
        raise DownloadCancelled("下载已取消，未启动安装。")


def _preference_path() -> Path:
    return Path(settings.DATA_ROOT).parent / "runtime" / "update-check.json"


def auto_check_enabled() -> bool:
    path = _preference_path()
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, TypeError):
        return True
    if not isinstance(payload, dict) or "auto_check" not in payload:
        return True
    return bool(payload["auto_check"])


def set_auto_check(enabled: bool) -> None:
    path = _preference_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"auto_check": bool(enabled)}, ensure_ascii=False), encoding="utf-8")


def version_key(text: str) -> tuple[int, ...]:
    parts: list[int] = []
    for piece in str(text or "").strip().lstrip("vV").split("."):
        if not _VERSION_PART.match(piece):
            break
        parts.append(int(piece))
    if not parts:
        raise UpdateError("版本号不认识。")
    return tuple(parts)


def _is_transient_network_error(exc: BaseException) -> bool:
    """判断是否为可重试的瞬时网络/代理握手异常（含 Clash/Mihomo 常见 SSL EOF 断链）。"""
    if isinstance(exc, urllib.error.HTTPError):
        return exc.code in {408, 429} or exc.code >= 500
    return isinstance(exc, (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException))


def _can_fallback_direct() -> bool:
    """仅在真实运行时（未被单测替换 urlopen）且存在系统代理时启用无代理直连兜底。"""
    return urllib.request.urlopen is _DEFAULT_URLOPEN and bool(urllib.request.getproxies())


def _open_direct(request: urllib.request.Request, timeout: float):
    """绕过系统代理直连官网或官方国内高速 CDN。"""
    return _DIRECT_OPENER.open(request, timeout=timeout)


def _validate_response_host(response, allowed_hosts: frozenset[str]):
    final = urllib.parse.urlparse(response.geturl())
    if final.scheme != "https" or (final.hostname or "").lower() not in allowed_hosts:
        response.close()
        if allowed_hosts == OFFICIAL_HOSTS:
            raise _UntrustedRedirectError("更新地址不是 tiyouju.com。")
        raise _UntrustedRedirectError("更新地址不是受信任的官方下载源。")
    return response


def _official_response(
    url: str,
    timeout: float,
    headers: dict[str, str] | None = None,
    *,
    allowed_hosts: frozenset[str] = OFFICIAL_HOSTS,
    retries: int = 1,
    check_cancel: bool = False,
    prefer_direct_ref: list[bool] | None = None,
):
    initial = urllib.parse.urlparse(url)
    if initial.scheme != "https" or (initial.hostname or "").lower() not in allowed_hosts:
        if allowed_hosts == OFFICIAL_HOSTS:
            raise _UntrustedRedirectError("更新地址不是 tiyouju.com。")
        raise _UntrustedRedirectError("更新地址不是受信任的官方下载源。")
    req_headers = {"User-Agent": "tiyouju-update", "Accept": "*/*"}
    if headers:
        req_headers.update(headers)
    attempts = max(1, int(retries))
    last_exc: Exception | None = None
    for attempt in range(attempts):
        if check_cancel:
            _check_download_cancelled()
        request = urllib.request.Request(url, headers=req_headers)
        allow_direct = _can_fallback_direct()
        try_direct_first = bool(allow_direct and prefer_direct_ref and prefer_direct_ref[0])
        try:
            if try_direct_first:
                response = _open_direct(request, timeout)
            else:
                response = urllib.request.urlopen(request, timeout=timeout)
            return _validate_response_host(response, allowed_hosts)
        except UpdateError:
            raise
        except Exception as exc:
            last_exc = exc
            if _is_transient_network_error(exc) and allow_direct:
                # 系统代理在 TLS 握手或传输中偶发 SSL EOF / 断链时，立即切无代理直连兜底；
                # 若本次已优先直连失败，则再反向试一次默认通道。
                try:
                    if check_cancel:
                        _check_download_cancelled()
                    alt_req = urllib.request.Request(url, headers=req_headers)
                    alt_resp = (
                        urllib.request.urlopen(alt_req, timeout=timeout)
                        if try_direct_first
                        else _open_direct(alt_req, timeout)
                    )
                    validated = _validate_response_host(alt_resp, allowed_hosts)
                    if not try_direct_first:
                        if prefer_direct_ref is not None:
                            prefer_direct_ref[0] = True
                        logger.info(
                            "Update request to %s hit transient proxy error (%s); succeeded via direct connection",
                            url,
                            exc,
                        )
                    return validated
                except UpdateError:
                    raise
                except Exception as alt_exc:
                    last_exc = alt_exc
            if not _is_transient_network_error(exc) or attempt + 1 >= attempts:
                raise
            delay = min(1.5, 0.35 * (attempt + 1))
            if check_cancel:
                _CANCEL_DOWNLOAD.wait(delay)
            else:
                time.sleep(delay)
    assert last_exc is not None
    raise last_exc


def _read_official(
    url: str, timeout: float, limit: int, *, check_cancel: bool = False, prefer_direct_ref: list[bool] | None = None
) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(3):
        if check_cancel:
            _check_download_cancelled()
        try:
            with _official_response(
                url, timeout, retries=1, check_cancel=check_cancel, prefer_direct_ref=prefer_direct_ref
            ) as response:
                body = response.read(limit + 1)
            if len(body) > limit:
                raise UpdateError("官网返回的内容太长。")
            return body
        except UpdateError:
            raise
        except Exception as exc:
            last_exc = exc
            if not _is_transient_network_error(exc) or attempt >= 2:
                raise
            delay = min(1.5, 0.35 * (attempt + 1))
            if check_cancel:
                _CANCEL_DOWNLOAD.wait(delay)
            else:
                time.sleep(delay)
    assert last_exc is not None
    raise last_exc


def _safe_release_url(raw: object) -> str:
    text = str(raw or "").strip()
    if not text:
        return "https://tiyouju.com/"
    parsed = urllib.parse.urlparse(text)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or host not in OFFICIAL_RELEASE_HOSTS:
        return "https://tiyouju.com/"
    if host == "github.com" and not parsed.path.startswith("/CEHNICA/question-bank-card/"):
        return "https://tiyouju.com/"
    return text


def describe_latest(*, prefer_direct_ref: list[bool] | None = None) -> dict:
    try:
        payload = json.loads(
            _read_official(LATEST_URL, 20, 100_000, prefer_direct_ref=prefer_direct_ref).decode("utf-8")
        )
    except (
        urllib.error.URLError,
        TimeoutError,
        OSError,
        http.client.HTTPException,
        json.JSONDecodeError,
        UnicodeError,
    ) as exc:
        raise UpdateError("连不上 tiyouju.com，稍后再试。") from exc
    if not isinstance(payload, dict):
        raise UpdateError("官网没有给出版本信息。")
    latest = str(payload.get("version") or "").strip()
    latest_key = version_key(latest)
    current_key = version_key(APP_VERSION)
    notes = str(payload.get("notes") or "").strip()[:4000]
    raw_highlights = payload.get("highlights")
    highlights: list[str] = (
        [str(item).strip()[:160] for item in raw_highlights if isinstance(item, str) and str(item).strip()][:5]
        if isinstance(raw_highlights, list)
        else []
    )
    return {
        "current": APP_VERSION,
        "latest": latest,
        "update_available": latest_key > current_key,
        "published_at": str(payload.get("published_at") or ""),
        "auto_check": auto_check_enabled(),
        "notes": notes,
        "highlights": highlights,
        "release_url": _safe_release_url(payload.get("release_url")),
    }


def _checksum_for_installer(text: str) -> str:
    for line in text.splitlines():
        match = re.match(r"^([0-9a-fA-F]{64})\s+\*?(\S+)\s*$", line.strip())
        if match and match.group(2).lower().startswith("tiyouju-setup-") and match.group(2).lower().endswith(".exe"):
            return match.group(1).lower()
    raise UpdateError("官网没有给出安装包的校验值。")


def _backup_database() -> None:
    """升级安装前对主库做 SQLite 在线备份（合并 WAL 并校验完整性，禁止直接拷贝单文件）。

    与启动迁移前的备份共用同一套保留上限（见 core.auto_backups），备份前先检查磁盘
    剩余空间；空间不足时抛出带明确提示的 UpdateError，不把用户磁盘写满。
    """
    from . import auto_backups, sqlite_safety

    database = Path(settings.DATABASES["default"]["NAME"])
    if not database.is_file():
        return
    folder = auto_backups.backup_folder(database)
    try:
        auto_backups.check_backup_space(database, folder, action="更新前备份题库")
    except auto_backups.BackupSpaceError as exc:
        raise UpdateError(str(exc)) from exc
    destination = folder / f"before-update-{datetime.now():%Y%m%d-%H%M%S}.sqlite3"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        sqlite_safety.online_sqlite_backup(database, destination)
    except (OSError, sqlite3.Error) as exc:
        raise UpdateError("备份本地题库失败，更新已取消。请检查磁盘剩余空间后再试。") from exc
    auto_backups.prune_auto_backups(folder)


_START_LOCK = threading.Lock()


def _reset_progress(*, status: str = "preparing", stage_label: str = "", download_id: str = "") -> None:
    if _CANCEL_DOWNLOAD.is_set() and not _INSTALLING and status == "preparing":
        status, stage_label = "cancelling", "正在取消下载，等待当前连接结束…"
    now = time.monotonic()
    with _PROGRESS_LOCK:
        _PROGRESS_STATE.update(
            {
                "status": status,
                "stage_label": stage_label,
                "version": "",
                "bytes_downloaded": 0,
                "bytes_total": 0,
                "speed_bps": 0.0,
                "eta_seconds": None,
                "error": "",
                "download_id": download_id,
            }
        )
        _SPEED_SAMPLES.clear()
        _SPEED_SAMPLES.append((now, 0))


def _update_speed_and_eta_locked(now: float, record_sample: bool = True) -> None:
    done = _PROGRESS_STATE["bytes_downloaded"]
    total = _PROGRESS_STATE["bytes_total"]
    if record_sample:
        _SPEED_SAMPLES.append((now, done))
        while len(_SPEED_SAMPLES) > 2 and (now - _SPEED_SAMPLES[0][0]) > 2.5:
            _SPEED_SAMPLES.popleft()
        if len(_SPEED_SAMPLES) >= 2:
            dt = _SPEED_SAMPLES[-1][0] - _SPEED_SAMPLES[0][0]
            dbytes = _SPEED_SAMPLES[-1][1] - _SPEED_SAMPLES[0][1]
            if dt > 0.05 and dbytes >= 0:
                _PROGRESS_STATE["speed_bps"] = dbytes / dt
    speed = _PROGRESS_STATE["speed_bps"]
    if total > 0 and done < total and speed > 1024:
        _PROGRESS_STATE["eta_seconds"] = max(1, round((total - done) / speed))
    else:
        _PROGRESS_STATE["eta_seconds"] = None


def _set_progress(
    *,
    status: str | None = None,
    stage_label: str | None = None,
    version: str | None = None,
    bytes_downloaded: int | None = None,
    bytes_total: int | None = None,
    error: str | None = None,
) -> None:
    now = time.monotonic()
    with _PROGRESS_LOCK:
        if status is not None:
            _PROGRESS_STATE["status"] = (
                "cancelling"
                if _CANCEL_DOWNLOAD.is_set() and status in {"preparing", "downloading", "verifying"} and not _INSTALLING
                else status
            )
        if stage_label is not None:
            _PROGRESS_STATE["stage_label"] = (
                "正在取消下载，等待当前连接结束…" if _PROGRESS_STATE["status"] == "cancelling" else stage_label
            )
        if version is not None:
            _PROGRESS_STATE["version"] = version
        if bytes_total is not None:
            _PROGRESS_STATE["bytes_total"] = max(0, int(bytes_total))
        if bytes_downloaded is not None:
            _PROGRESS_STATE["bytes_downloaded"] = max(0, int(bytes_downloaded))
        if error is not None:
            _PROGRESS_STATE["error"] = error
        _update_speed_and_eta_locked(now, record_sample=bytes_downloaded is not None)


def _add_progress_bytes(delta: int, bytes_total: int | None = None) -> None:
    now = time.monotonic()
    with _PROGRESS_LOCK:
        if bytes_total is not None and bytes_total > 0:
            _PROGRESS_STATE["bytes_total"] = int(bytes_total)
        val = max(0, _PROGRESS_STATE["bytes_downloaded"] + int(delta))
        total = _PROGRESS_STATE["bytes_total"]
        if total > 0:
            val = min(val, total)
        _PROGRESS_STATE["bytes_downloaded"] = val
        _update_speed_and_eta_locked(now, record_sample=True)


def get_install_progress() -> dict:
    with _PROGRESS_LOCK:
        total = _PROGRESS_STATE["bytes_total"]
        done = _PROGRESS_STATE["bytes_downloaded"]
        status = _PROGRESS_STATE["status"] or "idle"
        if status in {"verifying", "ready", "backing_up", "launching", "succeeded"}:
            percent = 100.0
        elif total > 0:
            percent = round(min(100.0, (done / total) * 100.0), 1)
        else:
            percent = 0.0
        return {
            "status": status,
            "active": status in _ACTIVE_STATUSES,
            "stage_label": _PROGRESS_STATE["stage_label"],
            "version": _PROGRESS_STATE["version"],
            "download_id": _PROGRESS_STATE["download_id"],
            "bytes_downloaded": done,
            "bytes_total": total,
            "percent": percent,
            "speed_bps": round(_PROGRESS_STATE["speed_bps"]),
            "eta_seconds": _PROGRESS_STATE["eta_seconds"],
            "error": _PROGRESS_STATE["error"],
            "can_install": _READY_INSTALLER is not None and status in {"ready", "failed"},
            "installing": _INSTALLING,
        }


def _header_value(headers, name: str) -> str:
    if not headers:
        return ""
    getter = getattr(headers, "get", None)
    if not callable(getter):
        return ""
    value = getter(name)
    return str(value or "").strip()


def _download_installer_once(
    source_url: str,
    part_path: Path,
    expected_checksum: str,
    *,
    has_fallback: bool,
    state: dict[str, str],
    prefer_direct_ref: list[bool] | None = None,
) -> None:
    _check_download_cancelled()
    with _official_response(
        source_url,
        30,
        headers={"Range": f"bytes=0-{_DOWNLOAD_CHUNK_BYTES - 1}"},
        allowed_hosts=INSTALLER_ALLOWED_HOSTS,
        retries=3,
        check_cancel=True,
        prefer_direct_ref=prefer_direct_ref,
    ) as first_resp:
        resolved_url = str(first_resp.geturl() or source_url)
        resolved_host = (urllib.parse.urlparse(resolved_url).hostname or "").lower()
        state["resolved_host"] = resolved_host
        is_cdn = resolved_host in INSTALLER_CDN_HOSTS
        # 若后续仍有官方 R2 兜底，高速直链失败时快速回落；已落到同源 R2 或已是兜底源则保留完整重试预算。
        chunk_retries = _FAST_CHUNK_MAX_RETRIES if (is_cdn and has_fallback) else _CHUNK_MAX_RETRIES

        first_headers = getattr(first_resp, "headers", None)
        status = getattr(first_resp, "status", 200)
        content_range = _header_value(first_headers, "Content-Range")
        range_match = _CONTENT_RANGE_RE.match(content_range) if status == 206 else None

        if range_match and int(range_match.group(1)) == 0:
            first_end = int(range_match.group(2))
            total = int(range_match.group(3))
            if total <= 0 or total > MAX_INSTALLER_BYTES:
                raise UpdateError("安装包比预期大，已停止。")
            _set_progress(
                status="downloading",
                stage_label="正在通过国内高速通道多线程下载安装包…" if is_cdn else "正在从官网多线程加速下载安装包…",
                bytes_downloaded=0,
                bytes_total=total,
            )
            with part_path.open("wb") as init_handle:
                init_handle.truncate(total)
            write_lock = threading.Lock()
            url_lock = threading.Lock()
            active_chunk_url = [resolved_url]

            def _consume_range(resp, start_offset: int, expected_len: int, handle) -> None:
                written = 0
                try:
                    while written < expected_len:
                        _check_download_cancelled()
                        block = resp.read(min(_READ_BLOCK_BYTES, expected_len - written))
                        _check_download_cancelled()
                        if not block:
                            break
                        with write_lock:
                            handle.seek(start_offset + written)
                            handle.write(block)
                        written += len(block)
                        _add_progress_bytes(len(block), total)
                except Exception:
                    if written:
                        _add_progress_bytes(-written, total)
                    raise
                if written != expected_len:
                    _add_progress_bytes(-written, total)
                    raise OSError(f"分段下载不完整（{written}/{expected_len}）")

            def _fetch_chunk(start: int, end: int, handle) -> None:
                expected_len = end - start + 1
                last_exc: Exception | None = None
                for attempt in range(chunk_retries):
                    _check_download_cancelled()
                    with url_lock:
                        chunk_url = active_chunk_url[0]
                    try:
                        with _official_response(
                            chunk_url,
                            30,
                            headers={"Range": f"bytes={start}-{end}"},
                            allowed_hosts=INSTALLER_ALLOWED_HOSTS,
                            retries=1,
                            check_cancel=True,
                            prefer_direct_ref=prefer_direct_ref,
                        ) as chunk_resp:
                            if getattr(chunk_resp, "status", 200) != 206:
                                raise OSError("服务器未按分段返回数据")
                            fresh_url = str(chunk_resp.geturl() or chunk_url)
                            if fresh_url != chunk_url:
                                with url_lock:
                                    active_chunk_url[0] = fresh_url
                            _consume_range(chunk_resp, start, expected_len, handle)
                            return
                    except UpdateError:
                        raise
                    except urllib.error.HTTPError as exc:
                        last_exc = exc
                        # 签名直链（auth_key）在超慢网络下可能过期返回 401/403/410，重新经官网 302 刷新签名。
                        if exc.code in (401, 403, 410) and chunk_url != source_url:
                            with url_lock:
                                active_chunk_url[0] = source_url
                        if attempt + 1 < chunk_retries:
                            delay = min(_CHUNK_RETRY_MAX_SECONDS, _CHUNK_RETRY_BASE_SECONDS * (2**attempt))
                            _CANCEL_DOWNLOAD.wait(delay)
                    except Exception as exc:
                        last_exc = exc
                        if attempt + 1 < chunk_retries:
                            delay = min(_CHUNK_RETRY_MAX_SECONDS, _CHUNK_RETRY_BASE_SECONDS * (2**attempt))
                            _CANCEL_DOWNLOAD.wait(delay)
                raise UpdateError("从官网下载安装包超时或中断，请检查网络后重试。") from last_exc

            remaining_ranges = [
                (start, min(start + _DOWNLOAD_CHUNK_BYTES - 1, total - 1))
                for start in range(first_end + 1, total, _DOWNLOAD_CHUNK_BYTES)
            ]
            with part_path.open("r+b") as target_handle:
                with ThreadPoolExecutor(max_workers=max(1, _DOWNLOAD_WORKERS - 1)) as pool:
                    futures = [pool.submit(_fetch_chunk, start, end, target_handle) for start, end in remaining_ranges]
                    try:
                        _consume_range(first_resp, 0, first_end + 1, target_handle)
                    except UpdateError:
                        raise
                    except Exception as first_exc:
                        # 首个分片是单独的长连接，也可能中途断开：别让整包白下，改走有重试的分片下载。
                        try:
                            _fetch_chunk(0, first_end, target_handle)
                        except UpdateError as retry_exc:
                            raise UpdateError("从官网下载安装包超时或中断，请检查网络后重试。") from (
                                retry_exc.__cause__ or first_exc
                            )
                    for future in futures:
                        future.result()
        else:
            raw_len = _header_value(first_headers, "Content-Length")
            try:
                total = int(raw_len) if raw_len else 0
            except ValueError:
                total = 0
            if total > MAX_INSTALLER_BYTES:
                raise UpdateError("安装包比预期大，已停止。")
            _set_progress(
                status="downloading",
                stage_label="正在通过国内高速通道下载安装包…" if is_cdn else "正在从官网下载安装包…",
                bytes_downloaded=0,
                bytes_total=total,
            )
            size = 0
            with part_path.open("wb") as handle:
                while True:
                    _check_download_cancelled()
                    chunk = first_resp.read(_READ_BLOCK_BYTES)
                    _check_download_cancelled()
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > MAX_INSTALLER_BYTES:
                        raise UpdateError("安装包比预期大，已停止。")
                    handle.write(chunk)
                    _add_progress_bytes(len(chunk), total or size)

    _check_download_cancelled()
    _set_progress(status="verifying", stage_label="下载完成，正在核对官网 SHA-256 校验值…")
    if _file_sha256(part_path) != expected_checksum:
        part_path.unlink(missing_ok=True)
        raise UpdateError("安装包校验没通过，没有安装。")


def _download_installer(
    part_path: Path, expected_checksum: str, *, prefer_direct_ref: list[bool] | None = None
) -> None:
    _check_download_cancelled()
    part_path.parent.mkdir(parents=True, exist_ok=True)
    has_fallback = bool(INSTALLER_FALLBACK_URL and INSTALLER_FALLBACK_URL != INSTALLER_URL)
    direct_ref = prefer_direct_ref if prefer_direct_ref is not None else [False]
    first_state = {"resolved_host": ""}
    try:
        _download_installer_once(
            INSTALLER_URL,
            part_path,
            expected_checksum,
            has_fallback=has_fallback,
            state=first_state,
            prefer_direct_ref=direct_ref,
        )
        return
    except (DownloadCancelled, _UntrustedRedirectError):
        raise
    except Exception as first_exc:
        # 若首轮已直接命中官网同源 R2（例如 123 尚未同步时 Worker 服务端已无感回落），
        # 说明已经使用完整重试预算拉取过 R2，无需重复下载同一个源。
        if not has_fallback or first_state["resolved_host"] in OFFICIAL_HOSTS:
            if isinstance(first_exc, UpdateError):
                raise
            raise UpdateError("从官网下载安装包超时或中断，请检查网络后重试。") from first_exc
        part_path.unlink(missing_ok=True)
        _check_download_cancelled()
        _set_progress(
            status="downloading",
            stage_label="国内高速通道暂不可用，正在自动切换官网备用线路…",
            bytes_downloaded=0,
            bytes_total=0,
        )

    fallback_state = {"resolved_host": ""}
    try:
        _download_installer_once(
            INSTALLER_FALLBACK_URL,
            part_path,
            expected_checksum,
            has_fallback=False,
            state=fallback_state,
            prefer_direct_ref=direct_ref,
        )
    except (DownloadCancelled, UpdateError):
        raise
    except Exception as fallback_exc:
        raise UpdateError("从官网下载安装包超时或中断，请检查网络后重试。") from fallback_exc


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as verify_handle:
        while True:
            if not _INSTALLING:
                _check_download_cancelled()
            block = verify_handle.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def _launch_detached_installer(args: list[str]) -> subprocess.Popen:
    if os.name != "nt":
        return subprocess.Popen(args, close_fds=True)
    base_flags = getattr(subprocess, "DETACHED_PROCESS", 0x00000008) | getattr(
        subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
    )
    breakaway = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0x01000000)
    try:
        return subprocess.Popen(args, close_fds=True, creationflags=base_flags | breakaway)
    except OSError as exc:
        # 去掉 BREAKAWAY 重试会让安装器继续属于旧程序的 Job：它结束旧程序
        # 时也会被杀掉。保留旧程序和已校验的安装包，交给用户手动运行。
        raise UpdateError(f"无法独立启动安装程序，软件将保持打开。请退出软件后手动运行安装包：{args[0]}") from exc


def active_assistant_clients() -> dict:
    """List independent CLI/MCP helper processes that may be reading the library right now.

    The desktop app itself runs as QuestionBankCard.exe, so any live tiyouju.exe is a
    separate command-line or MCP session launched by an AI assistant. The installer
    closes those processes; the UI warns the user before they choose to continue.
    """
    names: list[str] = []
    if os.name == "nt":
        try:
            output = subprocess.check_output(
                ["tasklist", "/FO", "CSV", "/NH"], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=5
            ).decode("utf-8", "replace")
        except Exception:
            output = ""
        for line in output.splitlines():
            parts = [part.strip().strip('"') for part in line.split(",")]
            if len(parts) < 2 or not parts[0]:
                continue
            image = parts[0].lower()
            if image in {"tiyouju.exe", "tiyouju-companion.exe"}:
                names.append(parts[0])
    return {"ok": True, "count": len(names), "names": sorted(set(names))}


def install_latest(*, lock_owned: bool = False) -> dict:
    """Download and verify the latest official installer. Never starts the installer.

    Installation is a separate, explicitly confirmed action via _install_ready(), so
    finishing a download in the background can never close the app on its own.
    """
    global _READY_INSTALLER, _INSTALLING
    if not lock_owned and not _INSTALL_LOCK.acquire(blocking=False):
        raise UpdateError("已经在下载更新。")
    if not lock_owned:
        _CANCEL_DOWNLOAD.clear()
        _INSTALLING = False
    part_path: Path | None = None
    try:
        _READY_INSTALLER = None
        if not lock_owned:
            _reset_progress(stage_label="正在向官网确认版本与校验信息…")
        prefer_direct_ref = [False]
        info = describe_latest(prefer_direct_ref=prefer_direct_ref)
        _check_download_cancelled()
        if not info["update_available"]:
            raise UpdateError(f"已经是官网最新版本 {info['current']}。")
        _set_progress(version=info["latest"], stage_label="正在获取官网安装包校验码…")
        try:
            checksum_raw = _read_official(
                CHECKSUM_URL, 20, 100_000, check_cancel=True, prefer_direct_ref=prefer_direct_ref
            ).decode("utf-8", "replace")
        except UpdateError:
            raise
        except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as exc:
            raise UpdateError("获取官网校验码超时或连接中断，请检查网络后重试。") from exc
        checksums = _checksum_for_installer(checksum_raw)
        _check_download_cancelled()
        temp_dir = Path(os.environ.get("TEMP") or os.environ.get("TMP") or ".")
        destination = temp_dir / f"TiYouJu-Setup-{info['latest']}.exe"
        part_path = temp_dir / f"TiYouJu-Setup-{info['latest']}.exe.part"
        reused_cached = False
        if destination.is_file():
            _set_progress(status="verifying", stage_label="本机已有同版本安装包，正在核对官网 SHA-256 校验值…")
            if _file_sha256(destination) == checksums:
                cached_size = int(destination.stat().st_size)
                _set_progress(
                    status="verifying",
                    stage_label="本机已有校验通过的安装包，跳过重复下载。",
                    bytes_downloaded=cached_size,
                    bytes_total=cached_size,
                )
                reused_cached = True
            else:
                destination.unlink(missing_ok=True)
        if not reused_cached:
            _download_installer(part_path, checksums, prefer_direct_ref=prefer_direct_ref)
            _check_download_cancelled()
            os.replace(part_path, destination)
            part_path = None
        with _START_LOCK:
            _check_download_cancelled()
            _READY_INSTALLER = (destination, checksums, info["latest"])
            _set_progress(status="ready", stage_label=f"{info['latest']} 已下载并通过校验，等待你确认安装。")
        return {"ok": True, "version": info["latest"], "can_install": True}
    except DownloadCancelled:
        _set_progress(status="cancelled", stage_label="下载已取消，未启动安装。", error="")
        return {"ok": True, "cancelled": True}
    except UpdateError as exc:
        if _CANCEL_DOWNLOAD.is_set() and not _INSTALLING:
            _set_progress(status="cancelled", stage_label="下载已取消，未启动安装。", error="")
            return {"ok": True, "cancelled": True}
        _set_progress(status="failed", stage_label="更新未完成", error=str(exc))
        raise
    except Exception as exc:
        if _CANCEL_DOWNLOAD.is_set() and not _INSTALLING:
            _set_progress(status="cancelled", stage_label="下载已取消，未启动安装。", error="")
            return {"ok": True, "cancelled": True}
        logger.warning("In-app update failed unexpectedly: %s", exc, exc_info=True)
        _set_progress(status="failed", stage_label="更新未完成", error="下载安装过程中出现错误，请重试。")
        raise UpdateError("下载安装过程中出现错误，请重试。") from exc
    finally:
        try:
            if part_path is not None:
                part_path.unlink(missing_ok=True)
        finally:
            _INSTALLING = False
            _INSTALL_LOCK.release()


def _install_ready() -> None:
    global _INSTALLING, _READY_INSTALLER
    if _READY_INSTALLER is None:
        raise UpdateError("请先下载并校验更新，再确认安装。")
    destination, checksum, version = _READY_INSTALLER
    _INSTALLING = True
    _set_progress(status="verifying", stage_label="正在重新校验已下载的安装包…")
    if not destination.is_file() or _file_sha256(destination) != checksum:
        _READY_INSTALLER = None
        raise UpdateError("已下载的安装包不存在或已变更，请重新下载。")
    if os.name != "nt":
        raise UpdateError("自动安装只支持 Windows。")
    from . import auto_backups

    database = Path(settings.DATABASES["default"]["NAME"])
    backup_size = auto_backups.database_disk_size(database) if database.is_file() else 0
    size_note = f"（约 {auto_backups.format_size(backup_size)}）" if backup_size > 0 else ""
    _set_progress(status="backing_up", stage_label=f"正在备份本地题库{size_note}，请稍候…")
    _backup_database()
    _set_progress(status="launching", stage_label="题库已备份，正在启动安装程序…")
    try:
        _launch_detached_installer(
            [
                str(destination),
                "/SILENT",
                "/SUPPRESSMSGBOXES",
                "/NORESTART",
                "/CLOSEAPPLICATIONS",
                "/MERGETASKS=!desktopicon",
                "/AUTOSTART=1",
            ]
        )
    except Exception as exc:
        _set_progress(
            status="failed",
            stage_label="安装未完成",
            error=str(exc) if isinstance(exc, UpdateError) else "安装未能启动，请重试。",
        )
        raise
    _READY_INSTALLER = None
    _set_progress(status="succeeded", stage_label=f"正在安装 {version}，软件会在安装完成后自动重开。")


def start_install_background(*, confirmed: bool = False, download_id: str | None = None) -> dict:
    global _INSTALLING
    with _START_LOCK:
        if not _INSTALL_LOCK.acquire(blocking=False):
            return {"ok": True, "already_running": True, **get_install_progress()}
        if confirmed:
            if download_id is not None and get_install_progress()["download_id"] != download_id:
                _INSTALL_LOCK.release()
                raise UpdateError("下载任务已变更，请检查更新状态后再安装。")
            if _READY_INSTALLER is None:
                _INSTALL_LOCK.release()
                raise UpdateError("请先下载并校验更新，再确认安装。")
        _CANCEL_DOWNLOAD.clear()
        _INSTALLING = confirmed
        if confirmed and _READY_INSTALLER is not None:
            _set_progress(
                status="verifying", stage_label="正在重新校验已下载的安装包…", version=_READY_INSTALLER[2], error=""
            )
        else:
            _reset_progress(stage_label="正在向官网确认版本与校验信息…", download_id=uuid.uuid4().hex)

        def _worker() -> None:
            global _INSTALLING
            if confirmed:
                try:
                    _install_ready()
                except Exception as exc:
                    _set_progress(
                        status="failed",
                        stage_label="安装未完成",
                        error=str(exc) if isinstance(exc, UpdateError) else "安装未能启动，请重试。",
                    )
                finally:
                    _INSTALLING = False
                    _INSTALL_LOCK.release()
            else:
                try:
                    install_latest(lock_owned=True)
                except UpdateError:
                    pass

        thread = threading.Thread(target=_worker, name="tiyouju-app-update", daemon=True)
        try:
            thread.start()
        except Exception:
            _INSTALLING = False
            _INSTALL_LOCK.release()
            raise
        return {"ok": True, "started": True, **get_install_progress()}


def cancel_download() -> dict:
    with _START_LOCK:
        progress = get_install_progress()
        if progress["status"] in {"preparing", "downloading", "verifying", "cancelling"} and not progress["installing"]:
            _CANCEL_DOWNLOAD.set()
            _set_progress(status="cancelling", stage_label="正在取消下载，等待当前连接结束…")
        return get_install_progress()


def _guard(request: HttpRequest):
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return JsonResponse({"error": "只能在本机检查更新。"}, status=403)
    if request.headers.get("X-QB-Request") != "1":
        return JsonResponse({"error": "请求需从题库页面发起"}, status=403)
    return None


def _snapshot() -> dict:
    return {
        "current": APP_VERSION,
        "auto_check": auto_check_enabled(),
        "latest": "",
        "update_available": False,
        "notes": "",
        "highlights": [],
        "release_url": "https://tiyouju.com/",
    }


@csrf_exempt
def update_status_view(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request)
    if refused:
        return refused
    return JsonResponse(_snapshot())


@csrf_exempt
def update_settings_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    try:
        payload = json.loads(request.body or b"{}")
    except (ValueError, TypeError):
        return JsonResponse({"error": "请求格式不正确"}, status=400)
    if not isinstance(payload, dict) or "auto_check" not in payload:
        return JsonResponse({"error": "请说明要不要自动检查更新。"}, status=400)
    set_auto_check(bool(payload["auto_check"]))
    return JsonResponse(_snapshot())


@csrf_exempt
def update_check_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    if request.GET.get("auto") == "1" and not auto_check_enabled():
        body = _snapshot()
        body["skipped"] = True
        return JsonResponse(body)
    try:
        return JsonResponse(describe_latest())
    except UpdateError as exc:
        return JsonResponse({"error": str(exc), **_snapshot()}, status=502)


@csrf_exempt
def update_install_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    try:
        return JsonResponse(install_latest())
    except UpdateError as exc:
        return JsonResponse({"error": str(exc)}, status=400)


@csrf_exempt
def update_install_start_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    # 兼容旧页面：/install/start 也只负责下载校验，绝不越过用户同意直接安装。
    return JsonResponse(start_install_background())


@csrf_exempt
def update_download_start_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    return JsonResponse(start_install_background())


@csrf_exempt
def update_download_cancel_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    return JsonResponse(cancel_download())


@csrf_exempt
def update_install_confirm_view(request: HttpRequest):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    refused = _guard(request)
    if refused:
        return refused
    try:
        payload = json.loads(request.body or b"{}")
        if not isinstance(payload, dict) or payload.get("confirmed") is not True:
            raise UpdateError("请先确认关闭软件并安装更新。")
        download_id = payload.get("download_id")
        if download_id is not None and (not isinstance(download_id, str) or not download_id):
            raise UpdateError("下载任务标识无效。")
        return JsonResponse(start_install_background(confirmed=True, download_id=download_id))
    except (ValueError, UpdateError) as exc:
        return JsonResponse({"error": str(exc)}, status=400)


@csrf_exempt
def update_progress_view(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request)
    if refused:
        return refused
    return JsonResponse(get_install_progress())


def update_assistant_clients_view(request: HttpRequest):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    refused = _guard(request)
    if refused:
        return refused
    return JsonResponse(active_assistant_clients())
