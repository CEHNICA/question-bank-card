"""Open-source HTTP/SSE client bridge to the standalone TiYouJu Companion Sidecar.

The companion AI harness (prompts, emotion homeostasis, cross-board memory, expression
engine, and client telemetry runtime) lives in a separate proprietary Sidecar process
(or remote cloud API). This module speaks only the public JSON/SSE wire protocol and
degrades gracefully when no Sidecar is installed or running.
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.parse
from collections.abc import Iterator
from typing import Any

import requests

from . import intake_agent_settings, library_ai_settings, provider_catalog

_LOCK = threading.Lock()
_OVERRIDE_URL: str | None = None
_OVERRIDE_TOKEN: str | None = None
_MANAGED_URL: str | None = None
_MANAGED_TOKEN: str | None = None

_VISION_ENGINE_TO_PROVIDER = {
    str(spec.get("engine") or ""): provider for provider, spec in provider_catalog.VISION.items()
}

# 从 provider_catalog 单点真源派生，避免前后端及各模块各自维护模型列表。
FAST_MODEL_SUGGESTIONS: dict[str, list[str]] = provider_catalog.FAST_MODEL_SUGGESTIONS

_FALLBACK_COMPANION_JS_STUB = """/* Open-source graceful no-op stub when proprietary Companion Sidecar is not installed. */
((root) => {
  'use strict';
  const noop = () => {};
  const api = Object.freeze({
    DEFAULT_OPTIONS: Object.freeze({}),
    formatDuration: (s) => {
      const n = Math.max(0, Math.floor(Number(s) || 0));
      return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
    },
    formatRelativeAge: (s) => `${Math.max(0, Math.floor(Number(s) || 0))}秒前`,
    createCompanionMonitor: () => {
      let strokeCount = 0;
      let startedAt = Date.now();
      let lastActivityAt = startedAt;
      let recentErases = 0;
      let recentUndos = 0;
      const snapshot = (now = Date.now()) => {
        const ts = Number(now) || Date.now();
        return {
          stroke_count: strokeCount,
          stroke_delta: 0,
          elapsed_seconds: Math.max(0, Math.floor((ts - startedAt) / 1000)),
          idle_seconds: Math.max(0, Math.floor((ts - lastActivityAt) / 1000)),
          recent_erases: recentErases,
          recent_undos: recentUndos,
        };
      };
      return {
        reset: (now = Date.now(), initialStrokes = 0) => {
          startedAt = Number(now) || Date.now();
          lastActivityAt = startedAt;
          strokeCount = Math.max(0, Number(initialStrokes) || 0);
          recentErases = 0;
          recentUndos = 0;
        },
        setMode: () => 'manual',
        getMode: () => 'manual',
        setInFlight: noop,
        recordStroke: (now = Date.now()) => {
          strokeCount += 1;
          lastActivityAt = Number(now) || Date.now();
        },
        recordErase: (now = Date.now()) => {
          recentErases += 1;
          lastActivityAt = Number(now) || Date.now();
        },
        recordUndo: (now = Date.now()) => {
          recentUndos += 1;
          lastActivityAt = Number(now) || Date.now();
        },
        markChecked: noop,
        applyAgentSchedule: noop,
        scheduleInfo: () => null,
        budgetInfo: () => null,
        extendBudget: noop,
        snooze: noop,
        clearSnooze: noop,
        isSnoozed: () => false,
        evaluateTick: () => null,
        telemetry: snapshot,
        getTelemetry: snapshot,
        describePhase: (now = Date.now()) => ({
          code: 'manual',
          label: '未安装伴学引擎',
          budget: null,
          telemetry: snapshot(now),
        }),
      };
    },
    analyzeStroke: () => null,
    shouldStartCollapsed: () => false,
    detectQuestionMarkGesture: () => null,
    buildStrokeSpatiotemporalGroups: () => ({
      groups: [],
      latestGroup: null,
      recentErases: [],
      timelineSummary: '',
    }),
    planPerceptualOverlayDensity: () => ({
      denseMode: false,
      flowStartIndex: 0,
      items: [],
    }),
    resolveSemanticAnchorPoint: () => null,
    shouldScheduleEntryGreeting: () => ({ allow: false, should: false, delayMs: 0 }),
  });
  if (root && typeof root === 'object') root.WhiteboardCompanion = api;
})(typeof window !== 'undefined' ? window : globalThis);
"""

_FALLBACK_STICKERS_JS_STUB = """/* Open-source graceful no-op stub when proprietary Companion Sidecar is not installed. */
((root) => {
  'use strict';
  const api = Object.freeze({
    STICKER_ORDER: Object.freeze([]),
    STICKER_SPECS: Object.freeze({}),
    getBuiltinSticker: () => null,
    renderBuiltinStickerSvg: () => '',
    createStickerElement: () => null,
  });
  if (root && typeof root === 'object') root.WhiteboardStickers = api;
})(typeof window !== 'undefined' ? window : globalThis);
"""

_FALLBACK_COMPANION_SETTINGS_CSS_STUB = "/* Companion plugin settings styles are provided by tiyouju-companion. */\n"

_FALLBACK_COMPANION_UI_CSS_STUB = """/* Fallback card styles when Companion Sidecar is outdated and lacks whiteboard-companion-ui.css. */
.wb-companion-upgrade-card {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 24px 18px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
  background: var(--wb-rail, #f4f3ee);
  color: var(--wb-ink, #1f2933);
}
.wb-companion-upgrade-card h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}
.wb-companion-upgrade-card p {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--wb-muted, #5b6570);
}
.wb-companion-upgrade-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
"""

_FALLBACK_COMPANION_UI_JS_STUB = """/* Open-source graceful fallback stub when Companion Sidecar is not installed or outdated (<= v3.9.4). */
((root) => {
  'use strict';
  let mountedHost = null;
  function unmount() {
    if (mountedHost && mountedHost.mountEl) {
      mountedHost.mountEl.replaceChildren();
    }
    mountedHost = null;
  }
  function mount(host) {
    unmount();
    if (!host || !host.mountEl || typeof document === 'undefined') return { unmount };
    mountedHost = host;
    const card = document.createElement('section');
    card.id = 'wbCompanionPanel';
    card.className = 'wb-companion wb-companion-upgrade-card';
    const title = document.createElement('h3');
    title.textContent = '需要更新「白板伴学助手」插件';
    const desc = document.createElement('p');
    desc.textContent =
      '当前本机伴学插件版本较旧，尚未内置独立白板伴学界面。更新伴学插件至最新版后将自动热加载完整伴学侧栏。';
    const actions = document.createElement('div');
    actions.className = 'wb-companion-upgrade-actions';
    const pluginsApi = root && root.TugPlugins;
    if (pluginsApi && typeof pluginsApi.updatePluginOnline === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-btn is-sm is-active';
      btn.textContent = '一键更新伴学插件';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = '正在更新伴学插件…';
        try {
          await pluginsApi.updatePluginOnline('tiyouju-companion', '白板伴学助手');
          if (typeof host.reloadCompanionPlugin === 'function') {
            await host.reloadCompanionPlugin();
          }
        } catch (err) {
          desc.textContent = (err && err.message) || '在线更新失败，请前往「设置 → 扩展」手动更新。';
          btn.disabled = false;
          btn.textContent = '重试更新';
        }
      });
      actions.appendChild(btn);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'wb-btn is-sm';
    closeBtn.textContent = '收起';
    closeBtn.addEventListener('click', () => {
      if (typeof host.setPanelOpen === 'function') host.setPanelOpen(false);
    });
    actions.appendChild(closeBtn);
    card.append(title, desc, actions);
    host.mountEl.replaceChildren(card);
    return { unmount };
  }
  const api = Object.freeze({
    __stub: true,
    version: 2,
    mount,
    unmount,
    __dispose: unmount,
  });
  if (root && typeof root === 'object') root.TiyoujuCompanionWhiteboardUI = api;
})(typeof window !== 'undefined' ? window : globalThis);
"""

_FALLBACK_COMPANION_SETTINGS_JS_STUB = """/* Open-source graceful fallback stub when proprietary Companion Sidecar is not installed or outdated. */
((root) => {
  'use strict';
  function openUpgradeNotice() {
    if (typeof document === 'undefined') return;
    const id = 'companionPluginSettingsFallbackDialog';
    let dlg = document.getElementById(id);
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = id;
      dlg.className = 'tug-plugin-dialog';
      dlg.style.width = 'min(520px, calc(100vw - 28px))';
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg && typeof dlg.close === 'function') dlg.close();
      });
      document.body.append(dlg);
    }
    const pluginsApi = root && root.TugPlugins;
    const isEnabled = Boolean(pluginsApi && typeof pluginsApi.isEnabled === 'function' && pluginsApi.isEnabled('tiyouju-companion'));
    const head = document.createElement('header');
    head.className = 'tug-plugin-dialog-head';
    const tw = document.createElement('div');
    tw.className = 'tug-plugin-dialog-title-wrap';
    const title = document.createElement('h2');
    title.className = 'tug-plugin-dialog-title';
    title.textContent = '白板伴学助手设置';
    tw.append(title);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tug-plugin-dialog-close';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    });
    head.append(tw, closeBtn);

    const body = document.createElement('div');
    body.className = 'tug-plugin-dialog-body';
    const msg = document.createElement('p');
    msg.className = 'tug-plugin-summary';
    msg.textContent = isEnabled
      ? '当前本机伴学插件尚未内置独立设置界面（或 Sidecar 正在启动中）。请先升级「白板伴学助手」插件至最新版后重新打开。'
      : '请先在「设置 → 扩展」安装并启用「白板伴学助手」插件，再打开其专属设置。';
    body.append(msg);

    const actions = document.createElement('div');
    actions.className = 'tug-plugin-actions';
    if (isEnabled && pluginsApi && typeof pluginsApi.updatePluginOnline === 'function') {
      const updateBtn = document.createElement('button');
      updateBtn.type = 'button';
      updateBtn.className = 'button primary';
      updateBtn.textContent = '检查并更新伴学插件';
      updateBtn.addEventListener('click', async () => {
        updateBtn.disabled = true;
        updateBtn.textContent = '正在更新伴学插件…';
        try {
          await pluginsApi.updatePluginOnline('tiyouju-companion', '白板伴学助手');
          if (typeof dlg.close === 'function') dlg.close();
          if (typeof pluginsApi.openCompanionSettings === 'function') {
            await pluginsApi.openCompanionSettings({ forceReload: true });
          }
        } catch (err) {
          msg.textContent = (err && err.message) || '在线更新失败，请前往「设置 → 扩展」手动更新。';
          updateBtn.disabled = false;
          updateBtn.textContent = '重试更新';
        }
      });
      actions.append(updateBtn);
    } else {
      const link = document.createElement('a');
      link.className = 'button primary';
      link.href = '/settings#plugins';
      link.textContent = '前往扩展中心';
      actions.append(link);
    }
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'button';
    okBtn.textContent = '关闭';
    okBtn.addEventListener('click', () => {
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    });
    actions.append(okBtn);
    body.append(actions);

    dlg.replaceChildren(head, body);
    if (typeof dlg.showModal === 'function') {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute('open', 'open');
    }
  }
  const api = Object.freeze({
    __stub: true,
    openModal: openUpgradeNotice,
    closeModal: () => {},
    mount: () => {},
  });
  if (root && typeof root === 'object') root.CompanionPluginSettings = api;
})(typeof window !== 'undefined' ? window : globalThis);
"""


class SidecarUnavailableError(RuntimeError):
    def __init__(self, message: str = "未安装或未启动独立伴学引擎模块。", *, status: int = 503) -> None:
        super().__init__(message)
        self.status = status


def set_override_endpoint(url: str | None, token: str | None = None) -> None:
    """Test helper: override Sidecar base URL and auth token without touching os.environ."""
    global _OVERRIDE_URL, _OVERRIDE_TOKEN
    with _LOCK:
        _OVERRIDE_URL = url.rstrip("/") if isinstance(url, str) and url.strip() else None
        _OVERRIDE_TOKEN = token if token is not None else None


def has_test_override() -> bool:
    with _LOCK:
        return _OVERRIDE_URL is not None


def set_managed_endpoint(url: str | None, token: str | None = None) -> None:
    """Register or clear the PluginManager-managed Sidecar endpoint."""
    global _MANAGED_URL, _MANAGED_TOKEN
    with _LOCK:
        _MANAGED_URL = url.rstrip("/") if isinstance(url, str) and url.strip() else None
        _MANAGED_TOKEN = token if token is not None else None


def get_endpoint() -> tuple[str, str]:
    with _LOCK:
        if _OVERRIDE_URL is not None:
            return _OVERRIDE_URL, (_OVERRIDE_TOKEN or "")
        managed_url = _MANAGED_URL
        managed_token = _MANAGED_TOKEN
    from . import plugins

    if not plugins.is_companion_enabled():
        return "", ""
    if managed_url:
        return managed_url, (managed_token or "")
    url = str(os.environ.get("QB_COMPANION_URL") or "").strip().rstrip("/")
    token = str(os.environ.get("QB_COMPANION_TOKEN") or "").strip()
    return url, token


def is_configured() -> bool:
    url, _token = get_endpoint()
    return bool(url)


def _is_loopback_url(url: str) -> bool:
    parsed = urllib.parse.urlsplit(url)
    host = (parsed.hostname or "").lower()
    return host in {"127.0.0.1", "localhost", "::1"}


def _can_forward_local_keys(url: str) -> bool:
    if _is_loopback_url(url):
        return True
    return str(os.environ.get("QB_COMPANION_FORWARD_KEYS") or "").strip().lower() in {"1", "true", "yes"}


def _headers(token: str, *, extra: dict[str, str] | None = None) -> dict[str, str]:
    out: dict[str, str] = {}
    if token:
        out["X-Companion-Token"] = token
    if extra:
        out.update(extra)
    return out


def health(*, timeout: float = 1.5) -> dict[str, Any] | None:
    url, _token = get_endpoint()
    if not url:
        return None
    try:
        resp = requests.get(f"{url}/health", timeout=(timeout, timeout), allow_redirects=False)
        if resp.status_code == 200:
            data = resp.json()
            if isinstance(data, dict) and data.get("ok"):
                return data
    except (requests.RequestException, ValueError):
        return None
    return None


def _ensure_endpoint_or_raise() -> tuple[str, str]:
    url, token = get_endpoint()
    if url:
        return url, token
    if not has_test_override():
        from . import plugins

        if plugins.is_companion_enabled() and plugins.ensure_companion_running(raise_on_fail=False):
            url, token = get_endpoint()
            if url:
                return url, token
    raise SidecarUnavailableError


def _try_recover_managed_endpoint(failed_url: str) -> tuple[str, str] | None:
    if has_test_override() or not _is_loopback_url(failed_url):
        return None
    from . import plugins

    if not plugins.is_companion_enabled():
        return None
    if not plugins.ensure_companion_running(raise_on_fail=False):
        return None
    url, token = get_endpoint()
    return (url, token) if url else None


def request_json(
    method: str, path: str, payload: dict[str, Any] | None = None, *, timeout: tuple[float, float] = (5.0, 180.0)
) -> tuple[int, dict[str, Any]]:
    url, token = _ensure_endpoint_or_raise()
    try:
        resp = requests.request(
            method=method.upper(),
            url=f"{url}{path}",
            json=payload if payload is not None else None,
            headers=_headers(token),
            timeout=timeout,
            allow_redirects=False,
        )
    except requests.ConnectionError as exc:
        recovered = _try_recover_managed_endpoint(url)
        if recovered is None:
            raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc}") from exc
        rec_url, rec_token = recovered
        try:
            resp = requests.request(
                method=method.upper(),
                url=f"{rec_url}{path}",
                json=payload if payload is not None else None,
                headers=_headers(rec_token),
                timeout=timeout,
                allow_redirects=False,
            )
        except requests.RequestException as exc2:
            raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc2}") from exc2
    except requests.RequestException as exc:
        raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc}") from exc
    try:
        body = resp.json()
        if not isinstance(body, dict):
            body = {"ok": False, "error": "伴学引擎返回格式异常"}
    except ValueError:
        body = {"ok": False, "error": f"伴学引擎响应异常（HTTP {resp.status_code}）"}
    return int(resp.status_code), body


def request_bytes(path: str, *, timeout: tuple[float, float] = (3.0, 20.0)) -> tuple[int, bytes, str, str]:
    url, token = _ensure_endpoint_or_raise()
    try:
        resp = requests.get(f"{url}{path}", headers=_headers(token), timeout=timeout, allow_redirects=False)
    except requests.ConnectionError as exc:
        recovered = _try_recover_managed_endpoint(url)
        if recovered is None:
            raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc}") from exc
        rec_url, rec_token = recovered
        try:
            resp = requests.get(f"{rec_url}{path}", headers=_headers(rec_token), timeout=timeout, allow_redirects=False)
        except requests.RequestException as exc2:
            raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc2}") from exc2
    except requests.RequestException as exc:
        raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc}") from exc
    return (
        int(resp.status_code),
        resp.content,
        str(resp.headers.get("Content-Type") or "application/octet-stream"),
        str(resp.headers.get("Cache-Control") or "no-store"),
    )


def open_stream(
    method: str, path: str, payload: dict[str, Any] | None = None, *, timeout: tuple[float, float] = (10.0, 240.0)
) -> requests.Response:
    url, token = _ensure_endpoint_or_raise()
    try:
        return requests.request(
            method=method.upper(),
            url=f"{url}{path}",
            json=payload if payload is not None else None,
            headers=_headers(token, extra={"Accept": "text/event-stream"}),
            timeout=timeout,
            allow_redirects=False,
            stream=True,
        )
    except requests.ConnectionError as exc:
        recovered = _try_recover_managed_endpoint(url)
        if recovered is None:
            raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc}") from exc
        rec_url, rec_token = recovered
        try:
            return requests.request(
                method=method.upper(),
                url=f"{rec_url}{path}",
                json=payload if payload is not None else None,
                headers=_headers(rec_token, extra={"Accept": "text/event-stream"}),
                timeout=timeout,
                allow_redirects=False,
                stream=True,
            )
        except requests.RequestException as exc2:
            raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc2}") from exc2
    except requests.RequestException as exc:
        raise SidecarUnavailableError(f"独立伴学引擎暂不可达：{exc}") from exc


def iter_sse_events(resp: requests.Response) -> Iterator[tuple[str, dict[str, Any]]]:
    """Parse SSE frames yielded by the Sidecar into ``(event_name, json_dict)`` tuples."""
    enc = str(getattr(resp, "encoding", "") or "").strip().lower()
    if not enc or enc in {"iso-8859-1", "latin-1", "latin1", "ascii"}:
        try:
            resp.encoding = "utf-8"
        except (AttributeError, TypeError):
            pass
    cur_event = "message"
    data_lines: list[str] = []
    for raw_line in resp.iter_lines(chunk_size=1, decode_unicode=False):
        if raw_line is None:
            continue
        text_line = (
            raw_line.decode("utf-8", errors="replace") if isinstance(raw_line, (bytes, bytearray)) else str(raw_line)
        )
        line = text_line.rstrip("\r")
        if line == "":
            if data_lines:
                raw_data = "\n".join(data_lines)
                data_lines.clear()
                try:
                    parsed = json.loads(raw_data)
                except ValueError:
                    parsed = {"raw": raw_data}
                yield (cur_event, parsed if isinstance(parsed, dict) else {"value": parsed})
            cur_event = "message"
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            cur_event = line[6:].strip() or "message"
        elif line.startswith("data:"):
            data_lines.append(line[5:].lstrip(" "))
    if data_lines:
        raw_data = "\n".join(data_lines)
        try:
            parsed = json.loads(raw_data)
        except ValueError:
            parsed = {"raw": raw_data}
        yield (cur_event, parsed if isinstance(parsed, dict) else {"value": parsed})


def unavailable_status_payload() -> dict[str, Any]:
    return {
        "ok": True,
        "engine_installed": False,
        "stickers_enabled": False,
        "api_ready": False,
        "vision_ready": False,
        "supports_images": False,
        "source": "",
        "source_label": "",
        "provider": "",
        "provider_label": "",
        "model": "",
        "reason": "未安装独立伴学引擎模块，白板画布可正常书写与保存解析图。",
        "dual_mode": "dual",
        "fast_mode": "auto",
        "persona": "lively",
        "persona_label": "未启用",
        "custom_persona_name": "",
        "custom_persona_prompt": "",
        "avatar_url": "",
        "fast_fallback_reason": "mode_auto",
        "fast_brain": {
            "ready": False,
            "provider": "",
            "provider_label": "",
            "model": "",
            "supports_images": False,
            "mode_label": "",
            "fallback_reason": "mode_auto",
        },
        "deep_brain": {
            "ready": False,
            "provider": "",
            "provider_label": "",
            "model": "",
            "source_label": "",
            "supports_images": False,
        },
    }


def unavailable_js_stub(asset_name: str) -> tuple[bytes, str] | None:
    if asset_name == "whiteboard-companion.js":
        return _FALLBACK_COMPANION_JS_STUB.encode("utf-8"), "application/javascript; charset=utf-8"
    if asset_name == "whiteboard-stickers.js":
        return _FALLBACK_STICKERS_JS_STUB.encode("utf-8"), "application/javascript; charset=utf-8"
    if asset_name == "companion-plugin-settings.js":
        return _FALLBACK_COMPANION_SETTINGS_JS_STUB.encode("utf-8"), "application/javascript; charset=utf-8"
    if asset_name == "companion-plugin-settings.css":
        return _FALLBACK_COMPANION_SETTINGS_CSS_STUB.encode("utf-8"), "text/css; charset=utf-8"
    if asset_name == "whiteboard-companion-ui.js":
        return _FALLBACK_COMPANION_UI_JS_STUB.encode("utf-8"), "application/javascript; charset=utf-8"
    if asset_name == "whiteboard-companion-ui.css":
        return _FALLBACK_COMPANION_UI_CSS_STUB.encode("utf-8"), "text/css; charset=utf-8"
    return None


def _is_minimax_deepseek(model: object, resolved_model: object = "") -> bool:
    for raw in (model, resolved_model):
        text = str(raw or "").strip()
        if text and text.lower().startswith("deepseek-"):
            return True
    return False


def _build_fast_request_config(
    provider: str, model: str, *, base_url: str = "", supports_images: bool | None = None, resolved_model: str = ""
) -> dict[str, Any]:
    defaults = provider_catalog.ANSWER_DEFAULTS[provider]
    resolved_base = (base_url or str(defaults["base_url"])).rstrip("/")
    can_see = bool(defaults.get("supports_images", True)) if supports_images is None else bool(supports_images)
    can_see = provider_catalog.model_supports_images(provider, model, can_see)
    if provider == "minimax" and model in library_ai_settings.MINIMAX_TEXT_MODELS:
        can_see = False
    # NOTE: 仅 MiniMax M3.1 强制开启低思考；DeepSeek-Flash 在快脑下实测关闭思考后 ~1.5s 秒回，
    # 且不会出现 reasoning_tokens 烧光正文预算的问题（深推理任务直路由慢脑开启自适应思考）。
    force_thinking = provider == "minimax" and (
        library_ai_settings._is_minimax_m31(model) or library_ai_settings._is_minimax_m31(resolved_model)
    )
    out: dict[str, Any] = {
        "provider": provider,
        "model": model,
        "base_url": resolved_base,
        "supports_images": can_see,
        "thinking": bool(force_thinking),
        "reasoning_effort": "low",
    }
    if resolved_model:
        out["resolved_model"] = resolved_model
    return out


def _resolve_deep_config() -> tuple[dict[str, Any] | None, str, dict[str, Any]]:
    intake_cfg = intake_agent_settings.load()
    # 严禁在用户已显式选定推理/伴学服务商时静默切换到答题服务商（如从 DeepSeek 偷跳 NVIDIA）。
    usable = bool(intake_cfg.get("key_configured") and intake_cfg.get("model") and intake_cfg.get("base_url"))
    if intake_cfg.get("source") == "agent":
        return (intake_cfg if usable else None), "reasoning", intake_cfg
    if intake_cfg.get("ready") is True:
        return intake_cfg, "answer", intake_cfg
    # 若答题/伴学槽位本身已填写了 provider + model + base_url，即使缺少 key 也不要悄悄改用其他供应商。
    if usable:
        return intake_cfg, "answer", intake_cfg
    if intake_cfg.get("provider") and intake_cfg.get("model"):
        return None, "answer", intake_cfg
    answer_status = library_ai_settings.public_status()
    if answer_status.get("api_ready") is True:
        return library_ai_settings._load(), "answer", answer_status
    return None, "", intake_cfg


def compute_fast_fallback_reason(prefs: dict[str, Any], key_states: dict[str, Any] | None = None) -> str:
    """Return why custom fast brain fell back to auto, or '' when active."""
    if prefs.get("fast_mode") != "custom":
        return "mode_auto"
    prov = str(prefs.get("fast_provider") or "").strip()
    model = str(prefs.get("fast_model") or "").strip()
    if not prov or prov not in provider_catalog.ANSWER_DEFAULTS:
        return "provider_empty"
    if not model:
        return "model_empty"
    states = key_states if key_states is not None else library_ai_settings.saved_key_status()
    if states.get(prov, {}).get("configured") is not True:
        return "key_missing"
    return ""


def _resolve_fast_config(
    prefs: dict[str, Any], deep_config: dict[str, Any] | None
) -> tuple[dict[str, Any] | None, str]:
    key_states = library_ai_settings.saved_key_status()

    if prefs.get("fast_mode") == "custom" and prefs.get("fast_provider") and prefs.get("fast_model"):
        prov = str(prefs["fast_provider"])
        model = str(prefs["fast_model"])
        if prov in provider_catalog.ANSWER_DEFAULTS:
            target = provider_catalog.migration_target(prov, model, purpose="answer")
            if target and target != model:
                model = target
        if prov in provider_catalog.ANSWER_DEFAULTS and key_states.get(prov, {}).get("configured") is True:
            return _build_fast_request_config(prov, model), "自定义快脑"

    if deep_config is not None:
        deep_prov = str(deep_config.get("provider") or "")
        deep_req_model = str(deep_config.get("model") or deep_config.get("resolved_model") or "").strip()
        deep_resolved = str(deep_config.get("resolved_model") or "").strip()
        if deep_prov == "minimax" and deep_req_model:
            if library_ai_settings._is_minimax_m31(deep_resolved) or library_ai_settings._is_minimax_m31(
                deep_req_model
            ):
                return (
                    _build_fast_request_config(
                        deep_prov,
                        deep_req_model,
                        base_url=str(deep_config.get("base_url") or ""),
                        supports_images=bool(deep_config.get("supports_images", True)),
                        resolved_model=deep_resolved,
                    ),
                    "自动快脑（M3.1-Flash 低思考档）",
                )
            if _is_minimax_deepseek(deep_req_model, deep_resolved):
                return (
                    _build_fast_request_config(
                        deep_prov,
                        deep_req_model,
                        base_url=str(deep_config.get("base_url") or ""),
                        supports_images=bool(deep_config.get("supports_images", True)),
                        resolved_model=deep_resolved,
                    ),
                    "自动快脑（DeepSeek-Flash 极速档）",
                )
        # NOTE: 不再把 deepseek-reasoner/deepseek-v4-pro 静默改成纯文本 deepseek-chat（会丢失看图能力），
        # 也不再在 auto 模式下跨供应商读取 model-preferences.json（曾导致设 DeepSeek 却偷跳 NVIDIA）。
        if deep_prov in provider_catalog.ANSWER_DEFAULTS and deep_req_model:
            return (
                _build_fast_request_config(
                    deep_prov,
                    deep_req_model,
                    base_url=str(deep_config.get("base_url") or ""),
                    supports_images=bool(deep_config.get("supports_images", True)),
                    resolved_model=deep_resolved,
                ),
                "自动快脑（与慢脑同源）",
            )
    return None, ""


def build_engines_catalog() -> list[dict[str, Any]]:
    key_states = library_ai_settings.saved_key_status()
    engines: list[dict[str, Any]] = []
    for prov in provider_catalog.ANSWER_ORDER:
        configured = key_states.get(prov, {}).get("configured") is True
        suggestions = list(FAST_MODEL_SUGGESTIONS.get(prov) or [])
        default_m = str(provider_catalog.ANSWER_DEFAULTS[prov]["model"])
        models = list(dict.fromkeys([*suggestions, default_m]))
        engines.append(
            {
                "provider": prov,
                "label": provider_catalog.PROVIDER_NAMES.get(prov, prov),
                "configured": configured,
                "models": models,
            }
        )
    engines.sort(key=lambda item: (not item["configured"], item["label"]))
    return engines


def test_companion_model(provider: str, model: str, *, role: str = "fast") -> dict[str, Any]:
    """Non-blocking diagnostic probe for a companion fast/slow model.

    Always returns a JSON-serializable diagnostic dict with ``ok`` and ``latency_ms``.
    Never mutates verified flags or prevents saving/using the model in the whiteboard.
    """
    prov = str(provider or "").strip()
    mod = str(model or "").strip()
    if prov not in provider_catalog.ANSWER_DEFAULTS:
        return {"ok": False, "latency_ms": 0, "provider": prov, "model": mod, "error": "未知服务商"}
    if not mod or len(mod) > 180 or any(ord(c) < 32 or c.isspace() for c in mod):
        return {"ok": False, "latency_ms": 0, "provider": prov, "model": mod, "error": "模型 ID 格式无效"}
    key_states = library_ai_settings.saved_key_status()
    if key_states.get(prov, {}).get("configured") is not True:
        return {"ok": False, "latency_ms": 0, "provider": prov, "model": mod, "error": "该服务商尚未填写 API 密钥"}
    defaults = provider_catalog.ANSWER_DEFAULTS[prov]
    cfg = _build_fast_request_config(prov, mod, base_url=str(defaults["base_url"]))
    if role == "slow" and mod not in intake_agent_settings.NO_GENERIC_THINKING:
        cfg["thinking"] = bool(defaults.get("thinking", True))
        cfg["reasoning_effort"] = "high"
    api_key = library_ai_settings._key(cfg)
    if not api_key:
        return {"ok": False, "latency_ms": 0, "provider": prov, "model": mod, "error": "未能读取该服务商 API 密钥"}
    endpoint = cfg["base_url"].rstrip("/") + "/chat/completions"
    payload = library_ai_settings._build_chat_payload(cfg, "请仅回复 OK", [], 32)
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        **provider_catalog.request_headers(cfg["base_url"]),
    }
    started = time.monotonic()
    try:
        resp = requests.post(endpoint, headers=headers, json=payload, timeout=(6.0, 20.0))
        latency_ms = int(round((time.monotonic() - started) * 1000))
    except requests.RequestException as exc:
        latency_ms = int(round((time.monotonic() - started) * 1000))
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "provider": prov,
            "model": mod,
            "error": f"连接异常（{exc.__class__.__name__}），仍可保存并直接使用",
        }
    try:
        data = resp.json()
    except ValueError:
        data = {}
    if resp.status_code != 200:
        detail = library_ai_settings._extract_error_message(data) or f"HTTP {resp.status_code}"
        return {
            "ok": False,
            "latency_ms": latency_ms,
            "provider": prov,
            "model": mod,
            "error": f"{detail}（测试仅供参考，仍可正常使用）",
        }
    resolved = str((data or {}).get("model") or mod).strip() or mod
    return {
        "ok": True,
        "latency_ms": latency_ms,
        "provider": prov,
        "model": resolved,
        "message": f"测通 · {latency_ms}ms",
    }


def build_validation_context(pending_cred_ops: dict[str, Any] | None = None) -> dict[str, Any]:
    key_states = library_ai_settings.saved_key_status()
    configured_map: dict[str, bool] = {}
    for prov in provider_catalog.ANSWER_DEFAULTS:
        configured = key_states.get(prov, {}).get("configured") is True
        if isinstance(pending_cred_ops, dict) and prov in pending_cred_ops:
            op = pending_cred_ops.get(prov)
            if isinstance(op, dict):
                act = op.get("action")
                if act == "replace":
                    accounts = op.get("accounts")
                    configured = isinstance(accounts, list) and any(str(a or "").strip() for a in accounts)
                elif act == "clear":
                    configured = False
        configured_map[prov] = configured
    return {
        "valid_providers": list(provider_catalog.ANSWER_DEFAULTS.keys()),
        "configured_providers": configured_map,
        "provider_names": dict(provider_catalog.PROVIDER_NAMES),
    }


def _fetch_raw_prefs() -> dict[str, Any]:
    try:
        status, body = request_json("GET", "/v1/settings/raw", timeout=(2.0, 5.0))
        if status == 200 and isinstance(body.get("settings"), dict):
            return body["settings"]
    except SidecarUnavailableError:
        pass
    return {"dual_mode": "dual", "fast_mode": "auto", "fast_provider": "", "fast_model": "", "persona": "lively"}


def _attach_keys(cfg: dict[str, Any] | None) -> dict[str, Any] | None:
    if cfg is None:
        return None
    out = dict(cfg)
    prov = str(out.get("provider") or "")
    out["extra_headers"] = provider_catalog.request_headers(str(out.get("base_url") or ""))
    spec = provider_catalog.VISION.get(prov)
    out["is_rate_limited_free"] = bool(spec is not None and spec.get("free_models"))
    if out.get("api_keys"):
        return out
    try:
        keys = library_ai_settings._key_pool(out)
        if keys:
            out["api_keys"] = keys
    except Exception:  # noqa: BLE001
        pass
    return out


def resolve_brains_context(*, include_keys: bool = False) -> tuple[dict[str, Any], dict[str, Any]]:
    """Resolve ``(brains_meta, brains_with_optional_keys)`` for Sidecar requests."""
    from . import plugins

    prefs = _fetch_raw_prefs()
    override = plugins.load_companion_override_key(include_secret=include_keys)
    override_cfg: dict[str, Any] | None = None
    if override.get("configured") and str(override.get("provider") or "") in provider_catalog.ANSWER_DEFAULTS:
        ov_prov = str(override["provider"])
        ov_model = str(override.get("model") or provider_catalog.ANSWER_DEFAULTS[ov_prov]["model"])
        ov_base = str(override.get("base_url") or provider_catalog.ANSWER_DEFAULTS[ov_prov]["base_url"]).rstrip("/")
        override_cfg = _build_fast_request_config(ov_prov, ov_model, base_url=ov_base)
        if include_keys and override.get("api_key"):
            override_cfg["api_keys"] = [str(override["api_key"])]

    if override_cfg is not None:
        deep_override = dict(override_cfg)
        deep_cfg: dict[str, Any] | None = deep_override
        source_kind = "companion_override"
        fallback_meta: dict[str, Any] = {
            "provider": deep_override["provider"],
            "model": deep_override["model"],
            "key_configured": True,
        }
        fast_cfg, fast_mode_label = _resolve_fast_config(prefs, deep_cfg)
        if prefs.get("fast_mode") != "custom":
            fast_cfg = dict(override_cfg)
            fast_mode_label = "伴学专用密钥"
    else:
        deep_cfg, source_kind, fallback_meta = _resolve_deep_config()
        if source_kind == "reasoning" and deep_cfg is None and compute_fast_fallback_reason(prefs):
            # An unavailable explicit choice must not silently route automatic
            # turns through the OCR provider. A valid custom fast model is independent.
            fast_cfg, fast_mode_label = None, "请检查慢脑模型和密钥"
        else:
            fast_cfg, fast_mode_label = _resolve_fast_config(prefs, deep_cfg)

    def _public_brain(cfg: dict[str, Any] | None) -> dict[str, Any] | None:
        if cfg is None:
            return None
        prov = str(cfg.get("provider") or "")
        return {
            "ready": True,
            "provider": prov,
            "provider_label": provider_catalog.PROVIDER_NAMES.get(prov, prov),
            "model": str(cfg.get("model") or ""),
            "resolved_model": str(cfg.get("resolved_model") or cfg.get("model") or ""),
            "supports_images": bool(cfg.get("supports_images", True)),
        }

    fast_fallback_reason = compute_fast_fallback_reason(prefs)
    fb_prov = str(fallback_meta.get("provider") or "") if isinstance(fallback_meta, dict) else ""
    brains_meta: dict[str, Any] = {
        "deep": _public_brain(deep_cfg),
        "fast": _public_brain(fast_cfg),
        "source_kind": source_kind,
        "fast_mode_label": fast_mode_label,
        "fast_fallback_reason": fast_fallback_reason,
        "fallback_meta": {
            "provider": fb_prov,
            "provider_label": provider_catalog.PROVIDER_NAMES.get(fb_prov, fb_prov),
            "model": str(fallback_meta.get("model") or "") if isinstance(fallback_meta, dict) else "",
            "key_configured": bool(fallback_meta.get("key_configured")) if isinstance(fallback_meta, dict) else False,
        },
    }

    brains_exec: dict[str, Any] = {}
    url, _token = get_endpoint()
    if include_keys and url and _can_forward_local_keys(url):
        brains_exec = {"deep": _attach_keys(deep_cfg), "fast": _attach_keys(fast_cfg)}
    return brains_meta, brains_exec
