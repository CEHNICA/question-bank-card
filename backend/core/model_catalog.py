"""远端模型目录：让模型新增/下架不依赖客户端发版。

数据流：
    官网 ``https://tiyouju.com/api/model-catalog``（静态 JSON）
      → 校验后应用到 ``provider_catalog``（就地覆盖内置基线）
      → 原子写入本地缓存 ``model-catalog-cache.json``（last-known-good）
      → 离线/校验失败时继续用本地缓存，缓存也没有则用安装包内置基线

缓存只保存非涉密的公开模型目录，不包含 API Key、题目或用户数据。
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from . import preferences, provider_catalog
from .version import APP_VERSION

logger = logging.getLogger(__name__)

DEFAULT_CATALOG_URL = "https://tiyouju.com/api/model-catalog"
OFFICIAL_CATALOG_HOSTS = frozenset({"tiyouju.com", "www.tiyouju.com"})
SCHEMA_VERSION = 1
DEFAULT_TTL_SECONDS = 6 * 60 * 60
MAX_DOCUMENT_BYTES = 256 * 1024
MAX_CACHE_BYTES = 512 * 1024
MAX_MODEL_LIST = 32
MAX_RETIRED_MODELS = 128
MAX_METADATA_ITEMS = 64
MAX_ID_LENGTH = 160
_DISABLED_VALUES = {"off", "0", "none", "disabled", "false"}
_TEST_ARG = re.compile(r"(?:^|[\\/_.-])test(?:[\\/_.-]|$)", re.IGNORECASE)

_STATE_LOCK = threading.RLock()
_FETCH_LOCK = threading.Lock()
_STATE: dict[str, Any] = {
    "loaded": False,
    "source": "bundled",
    "document": None,
    "updated_at": "",
    "fetched_at": "",
    "fetched_epoch": 0.0,
    "etag": "",
    "last_checked_at": "",
    "last_error": "",
    "refreshing": False,
}


class ModelCatalogError(RuntimeError):
    """目录刷新失败；消息可以直接给用户看，不包含密钥或原始响应。"""


class ModelCatalogValidationError(ModelCatalogError):
    """远端返回的目录结构或模型 ID 不合法。"""


def _is_test_process() -> bool:
    """测试进程不自动联网，也不自动读本机正式缓存，避免污染用例。"""
    if os.environ.get("PYTEST_CURRENT_TEST"):
        return True
    if os.environ.get("QB_TESTING") == "1":
        return True
    return any(_TEST_ARG.search(str(arg)) for arg in sys.argv[1:])


def catalog_url() -> str:
    raw = os.environ.get("QB_MODEL_CATALOG_URL")
    if raw is None:
        return DEFAULT_CATALOG_URL
    text = raw.strip()
    if text.lower() in _DISABLED_VALUES:
        return ""
    return text or DEFAULT_CATALOG_URL


def _validate_url(url: str) -> urllib.parse.ParseResult:
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "https" and host:
        return parsed
    if parsed.scheme == "http" and host in {"127.0.0.1", "localhost", "::1"}:
        return parsed
    raise ModelCatalogError("模型目录地址无效：只允许 HTTPS（本机调试地址除外）。")


def _final_url_allowed(initial: urllib.parse.ParseResult, final: urllib.parse.ParseResult) -> bool:
    final_host = (final.hostname or "").lower()
    initial_host = (initial.hostname or "").lower()
    if initial.scheme == "https":
        if final.scheme != "https":
            return False
        if initial_host in OFFICIAL_CATALOG_HOSTS:
            return final_host in OFFICIAL_CATALOG_HOSTS
        return final_host == initial_host
    return final.scheme == "http" and final_host == initial_host


def ttl_seconds() -> int:
    raw = os.environ.get("QB_MODEL_CATALOG_TTL_SECONDS", "").strip()
    if raw:
        try:
            value = int(raw)
        except ValueError:
            value = 0
        if value >= 0:
            return value
    return DEFAULT_TTL_SECONDS


def cache_path() -> Path:
    explicit = os.environ.get("QB_MODEL_CATALOG_FILE", "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    # 与 model-preferences.json 同目录；测试覆盖 QB_MODEL_PREFERENCES_FILE 时自动隔离。
    return preferences.preference_path().with_name("model-catalog-cache.json")


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _iso_from_epoch(epoch: float) -> str:
    if not epoch:
        return ""
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def _valid_model_id(value: object) -> bool:
    return isinstance(value, str) and provider_catalog.is_valid_model_id(value)


def _clean_text(value: object, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    return value.strip()[:limit]


def _validate_model_list(raw: object, field: str, *, allow_empty: bool = True) -> list[str]:
    if not isinstance(raw, list):
        raise ModelCatalogValidationError(f"{field} 必须是模型 ID 列表")
    if len(raw) > MAX_MODEL_LIST:
        raise ModelCatalogValidationError(f"{field} 超过 {MAX_MODEL_LIST} 个模型")
    if not raw and not allow_empty:
        raise ModelCatalogValidationError(f"{field} 不能为空")
    result: list[str] = []
    for item in raw:
        if not _valid_model_id(item):
            raise ModelCatalogValidationError(f"{field} 含有无效模型 ID")
        text = str(item)
        if text not in result:
            result.append(text)
    return result


def _validate_default(raw: object, provider: str, purpose: str, field: str) -> str:
    if raw == "" and purpose == "answer" and provider in {"doubao", "custom"}:
        return ""
    if not _valid_model_id(raw):
        raise ModelCatalogValidationError(f"{field} 不是有效的模型 ID")
    return str(raw)


def _validate_metadata(raw: object, provider: str) -> dict[str, dict[str, object]]:
    if not isinstance(raw, dict) or len(raw) > MAX_METADATA_ITEMS:
        raise ModelCatalogValidationError(f"{provider} 的 model_metadata 格式不正确")
    allowed_fields = {"label", "context", "thinking", "note"}
    cleaned: dict[str, dict[str, object]] = {}
    for model_id, meta in raw.items():
        if not _valid_model_id(model_id) or not isinstance(meta, dict):
            raise ModelCatalogValidationError(f"{provider} 的 model_metadata 含有无效条目")
        if set(meta) - allowed_fields:
            raise ModelCatalogValidationError(f"{provider} 的 model_metadata 含有不支持的字段")
        item: dict[str, object] = {}
        if "label" in meta:
            if not isinstance(meta["label"], str) or not meta["label"].strip() or len(meta["label"]) > 80:
                raise ModelCatalogValidationError(f"{provider} 的模型显示名不合法")
            item["label"] = meta["label"].strip()
        if "context" in meta:
            value = meta["context"]
            if not isinstance(value, int) or isinstance(value, bool) or not (0 < value <= 1_000_000_000):
                raise ModelCatalogValidationError(f"{provider} 的模型上下文长度不合法")
            item["context"] = value
        if "thinking" in meta:
            if meta["thinking"] not in {"optional", "required"}:
                raise ModelCatalogValidationError(f"{provider} 的思考模式取值不合法")
            item["thinking"] = meta["thinking"]
        if "note" in meta:
            if not isinstance(meta["note"], str) or len(meta["note"]) > 240:
                raise ModelCatalogValidationError(f"{provider} 的模型说明不合法")
            item["note"] = meta["note"].strip()
        if item:
            cleaned[str(model_id)] = item
    return cleaned


def normalize_document(raw: object) -> dict[str, object]:
    """严格校验远端目录，只保留白名单里的公开模型字段。"""
    if not isinstance(raw, dict):
        raise ModelCatalogValidationError("模型目录格式不正确")
    allowed_top = {"schema_version", "updated_at", "providers"}
    if set(raw) - allowed_top:
        raise ModelCatalogValidationError("模型目录包含不支持的顶层字段")
    if raw.get("schema_version") != SCHEMA_VERSION:
        raise ModelCatalogValidationError("模型目录版本不受支持")
    updated_at = raw.get("updated_at", "")
    if not isinstance(updated_at, str) or len(updated_at) > 64:
        raise ModelCatalogValidationError("模型目录更新时间不合法")
    providers = raw.get("providers")
    if not isinstance(providers, dict) or not providers:
        raise ModelCatalogValidationError("模型目录没有服务商数据")

    known = (
        set(provider_catalog.VISION)
        | set(provider_catalog.ANSWER_ONLY_SERVICES)
        | set(provider_catalog.ANSWER_DEFAULTS)
    )
    vision_fields = {
        "reading_default_model",
        "reading_suggested_models",
        "reading_free_models",
        "answer_default_model",
        "answer_suggested_models",
        "fast_models",
        "retired_models",
        "model_metadata",
    }
    answer_fields = {
        "answer_default_model",
        "answer_suggested_models",
        "fast_models",
        "retired_models",
        "model_metadata",
    }
    cleaned_providers: dict[str, dict[str, object]] = {}
    for provider, entry in providers.items():
        if not isinstance(provider, str) or provider not in known:
            raise ModelCatalogValidationError("模型目录包含未知服务商")
        if not isinstance(entry, dict):
            raise ModelCatalogValidationError(f"{provider} 的目录项格式不正确")
        allowed = vision_fields if provider in provider_catalog.VISION else answer_fields
        if set(entry) - allowed:
            raise ModelCatalogValidationError(f"{provider} 的目录项包含不支持的字段")
        item: dict[str, object] = {}
        if provider in provider_catalog.VISION:
            if "reading_default_model" in entry:
                item["reading_default_model"] = _validate_default(
                    entry["reading_default_model"], provider, "reading", "reading_default_model"
                )
            if "reading_suggested_models" in entry:
                item["reading_suggested_models"] = _validate_model_list(
                    entry["reading_suggested_models"], f"{provider}.reading_suggested_models"
                )
            if "reading_free_models" in entry:
                item["reading_free_models"] = _validate_model_list(
                    entry["reading_free_models"], f"{provider}.reading_free_models"
                )
        if provider in provider_catalog.ANSWER_DEFAULTS and "answer_default_model" in entry:
            item["answer_default_model"] = _validate_default(
                entry["answer_default_model"], provider, "answer", "answer_default_model"
            )
        if "answer_suggested_models" in entry:
            item["answer_suggested_models"] = _validate_model_list(
                entry["answer_suggested_models"], f"{provider}.answer_suggested_models"
            )
        if "fast_models" in entry:
            item["fast_models"] = _validate_model_list(entry["fast_models"], f"{provider}.fast_models")
        if "retired_models" in entry:
            retired = entry["retired_models"]
            if not isinstance(retired, dict) or len(retired) > MAX_RETIRED_MODELS:
                raise ModelCatalogValidationError(f"{provider} 的 retired_models 格式不正确")
            cleaned_retired: dict[str, str] = {}
            for old, new in retired.items():
                if not _valid_model_id(old):
                    raise ModelCatalogValidationError(f"{provider} 的 retired_models 含有无效模型 ID")
                if new is None or new == "":
                    cleaned_retired[str(old)] = ""
                elif _valid_model_id(new) and new != old:
                    cleaned_retired[str(old)] = str(new)
                else:
                    raise ModelCatalogValidationError(f"{provider} 的 retired_models 替代模型不合法")
            item["retired_models"] = cleaned_retired
        if "model_metadata" in entry:
            item["model_metadata"] = _validate_metadata(entry["model_metadata"], provider)
        cleaned_providers[provider] = item

    # 默认模型不能指向已下架模型（合并内置历史下架记录）。
    bundled_retired = provider_catalog.bundled_retired_models()
    for provider, item in cleaned_providers.items():
        retired = set(bundled_retired.get(provider, set()))
        replacements = item.get("retired_models")
        if isinstance(replacements, dict):
            retired.update(replacements)
        if not retired:
            continue
        for purpose, field in (("reading", "reading_default_model"), ("answer", "answer_default_model")):
            if provider not in provider_catalog.VISION and purpose == "reading":
                continue
            if provider not in provider_catalog.ANSWER_DEFAULTS and purpose == "answer":
                continue
            if field in item:
                effective = str(item[field])
            else:
                effective = provider_catalog.bundled_default_model(provider, purpose=purpose)
            if effective and effective in retired:
                raise ModelCatalogValidationError(f"{provider} 的默认模型不能是已下架模型")
    return {"schema_version": SCHEMA_VERSION, "updated_at": updated_at.strip(), "providers": cleaned_providers}


def _read_cache(path: Path) -> dict[str, Any]:
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return {}
    except OSError as exc:
        raise ModelCatalogError("模型目录缓存无法读取") from exc
    if len(raw) > MAX_CACHE_BYTES:
        raise ModelCatalogValidationError("模型目录缓存过大")
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ModelCatalogValidationError("模型目录缓存格式损坏") from exc
    if not isinstance(payload, dict):
        raise ModelCatalogValidationError("模型目录缓存格式不正确")
    document = normalize_document(payload.get("document"))
    fetched_epoch = payload.get("fetched_epoch")
    try:
        fetched_epoch = float(fetched_epoch) if fetched_epoch is not None else 0.0
    except (TypeError, ValueError):
        fetched_epoch = 0.0
    etag = payload.get("etag")
    return {
        "document": document,
        "fetched_at": _clean_text(payload.get("fetched_at"), 64),
        "fetched_epoch": fetched_epoch,
        "etag": etag if isinstance(etag, str) else "",
    }


def _write_cache(path: Path, document: dict[str, object], *, etag: str, fetched_epoch: float) -> None:
    payload = {
        "version": 1,
        "fetched_at": _iso_from_epoch(fetched_epoch),
        "fetched_epoch": fetched_epoch,
        "etag": etag or "",
        "source_url": catalog_url(),
        "document": document,
    }
    serialized = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    temporary: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            prefix="model-catalog-",
            suffix=".tmp",
            dir=path.parent,
            delete=False,
        ) as stream:
            temporary = Path(stream.name)
            stream.write(serialized)
        temporary.replace(path)
    except OSError:
        logger.warning("模型目录缓存写入失败", exc_info=True)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _set_last_error(message: str) -> None:
    with _STATE_LOCK:
        _STATE["last_error"] = _clean_text(message, 240)
        _STATE["last_checked_at"] = _now_iso()


def bootstrap() -> dict[str, Any]:
    """从本地缓存恢复上一次成功目录；没有缓存则继续使用内置基线。"""
    with _STATE_LOCK:
        if _STATE["loaded"]:
            return status()
        _STATE["loaded"] = True
    path = cache_path()
    try:
        cached = _read_cache(path)
    except ModelCatalogError as exc:
        _set_last_error(str(exc))
        return status()
    if not cached:
        return status()
    changed = provider_catalog.apply_catalog_overlay(cached["document"])
    with _STATE_LOCK:
        _STATE.update(
            {
                "source": "cache",
                "document": cached["document"],
                "updated_at": str(cached["document"].get("updated_at") or ""),
                "fetched_at": cached["fetched_at"] or _iso_from_epoch(cached["fetched_epoch"]),
                "fetched_epoch": float(cached["fetched_epoch"]),
                "etag": cached["etag"],
                "last_error": "",
            }
        )
    if changed:
        logger.info("已从本地缓存加载模型目录")
    return status()


def ensure_loaded() -> None:
    if _is_test_process():
        with _STATE_LOCK:
            _STATE["loaded"] = True
        return
    if not _STATE["loaded"]:
        bootstrap()


def _stale_locked() -> bool:
    fetched = float(_STATE.get("fetched_epoch") or 0.0)
    if fetched <= 0:
        return True
    return time.time() - fetched >= ttl_seconds()


def status() -> dict[str, Any]:
    with _STATE_LOCK:
        return {
            "source": _STATE["source"],
            "updated_at": _STATE["updated_at"],
            "fetched_at": _STATE["fetched_at"],
            "stale": _stale_locked(),
            "refreshing": bool(_STATE["refreshing"]),
            "last_checked_at": _STATE["last_checked_at"],
            "last_error": _STATE["last_error"],
            "schema_version": SCHEMA_VERSION,
            "configured": bool(catalog_url()),
        }


def _fetch(url: str, etag: str, timeout: float | tuple[float, float] | None) -> tuple[bytes | None, str, bool]:
    initial = _validate_url(url)
    headers = {"Accept": "application/json", "User-Agent": f"TiYouJu/{APP_VERSION}", "Cache-Control": "no-cache"}
    if etag:
        headers["If-None-Match"] = etag
    request = urllib.request.Request(url, headers=headers, method="GET")
    if timeout is None:
        effective_timeout: float = 8.0
    elif isinstance(timeout, tuple):
        effective_timeout = float(max(timeout))
    else:
        effective_timeout = float(timeout)
    try:
        with urllib.request.urlopen(request, timeout=effective_timeout) as response:
            final = urllib.parse.urlparse(response.geturl())
            if not _final_url_allowed(initial, final):
                raise ModelCatalogError("模型目录被重定向到非官方地址")
            raw_length = response.headers.get("Content-Length")
            if raw_length:
                try:
                    if int(raw_length) > MAX_DOCUMENT_BYTES:
                        raise ModelCatalogError("模型目录内容过大")
                except ValueError:
                    pass
            body = response.read(MAX_DOCUMENT_BYTES + 1)
            if len(body) > MAX_DOCUMENT_BYTES:
                raise ModelCatalogError("模型目录内容过大")
            return body, str(response.headers.get("ETag") or ""), False
    except urllib.error.HTTPError as exc:
        if exc.code == 304:
            return None, etag, True
        raise ModelCatalogError(f"模型目录服务返回 HTTP {exc.code}，稍后再试") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ModelCatalogError("连不上模型目录服务，稍后再试") from exc


def refresh_catalog(*, force: bool = False, timeout: float | tuple[float, float] | None = None) -> dict[str, Any]:
    """同步刷新远端目录；失败时保留现有目录并抛出 ModelCatalogError。"""
    url = catalog_url()
    if not url:
        raise ModelCatalogError("模型目录更新地址未配置")
    with _FETCH_LOCK:
        with _STATE_LOCK:
            if not force and not _stale_locked():
                return {**status(), "ok": True, "changed": False, "message": "模型目录已是最新"}
            etag = _STATE["etag"] if _STATE["document"] else ""
            _STATE["refreshing"] = True
            _STATE["loaded"] = True
        try:
            try:
                body, new_etag, not_modified = _fetch(url, etag, timeout)
            except ModelCatalogError as exc:
                _set_last_error(str(exc))
                raise
            now = time.time()
            now_iso = _iso_from_epoch(now)
            if not_modified:
                with _STATE_LOCK:
                    document = _STATE.get("document")
                    if document is None:
                        raise ModelCatalogError("模型目录缓存不存在，无法使用 304 响应")
                    _STATE.update(
                        {"fetched_epoch": now, "fetched_at": now_iso, "last_checked_at": now_iso, "last_error": ""}
                    )
                _write_cache(cache_path(), document, etag=new_etag or etag, fetched_epoch=now)
                return {**status(), "ok": True, "changed": False, "not_modified": True, "message": "模型目录已是最新"}
            try:
                parsed = json.loads((body or b"").decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as exc:
                message = "模型目录不是有效的 JSON，已继续使用当前目录"
                _set_last_error(message)
                raise ModelCatalogValidationError(message) from exc
            try:
                document = normalize_document(parsed)
            except ModelCatalogError as exc:
                _set_last_error(str(exc))
                raise
            changed = provider_catalog.apply_catalog_overlay(document)
            with _STATE_LOCK:
                _STATE.update(
                    {
                        "source": "remote",
                        "document": document,
                        "updated_at": str(document.get("updated_at") or ""),
                        "fetched_epoch": now,
                        "fetched_at": now_iso,
                        "etag": new_etag,
                        "last_checked_at": now_iso,
                        "last_error": "",
                    }
                )
            _write_cache(cache_path(), document, etag=new_etag, fetched_epoch=now)
            return {
                **status(),
                "ok": True,
                "changed": changed,
                "message": "模型目录已更新" if changed else "模型目录已是最新",
            }
        finally:
            with _STATE_LOCK:
                _STATE["refreshing"] = False


def ensure_fresh_async(*, force: bool = False) -> bool:
    """后台刷新过期目录；不阻塞界面，失败时保留 last-known-good。"""
    if _is_test_process() or not catalog_url():
        return False
    with _STATE_LOCK:
        if _STATE["refreshing"]:
            return False
        if not force and not _stale_locked():
            return False
        _STATE["loaded"] = True
        _STATE["refreshing"] = True

    def _run() -> None:
        try:
            refresh_catalog(force=True)
        except ModelCatalogError as exc:
            logger.info("模型目录后台刷新失败：%s", exc)
        except Exception:  # pragma: no cover - 守护线程不能把异常抛给用户
            logger.warning("模型目录后台刷新异常", exc_info=True)
            _set_last_error("模型目录后台刷新异常")
        finally:
            with _STATE_LOCK:
                _STATE["refreshing"] = False

    threading.Thread(target=_run, name="qb-model-catalog", daemon=True).start()
    return True


def reset_for_tests() -> None:
    """清空进程状态并恢复内置基线（只给测试用）。"""
    with _STATE_LOCK:
        _STATE.update(
            {
                "loaded": False,
                "source": "bundled",
                "document": None,
                "updated_at": "",
                "fetched_at": "",
                "fetched_epoch": 0.0,
                "etag": "",
                "last_checked_at": "",
                "last_error": "",
                "refreshing": False,
            }
        )
    provider_catalog.reset_catalog_to_bundled()
