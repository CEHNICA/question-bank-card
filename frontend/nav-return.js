/*
 * 全站统一导航返回契约（NavReturn）
 *
 * 解决 #99：跨页跳转（题库 → 白板 / 阅读器 / 知识图谱 / 设置 / 练习）后点返回或浏览器后退，
 * 能精确回到原页、原筛选、原页码与原滚动位置，同时按 CWE-601 规范防御开放重定向。
 *
 * 契约：
 *   NavReturn.buildUrl('/whiteboard?qid=1')  -> '/whiteboard?qid=1&from=%2Feagle%3F...'
 *   NavReturn.capture()                       -> 进入页面时解析 ?from / ?return_to / ?return 并落 sessionStorage
 *   NavReturn.href({ fallback: '/eagle' })    -> 按优先级返回经校验的同源站内路径
 *   NavReturn.label(target)                   -> 动态返回按钮文案
 *   NavReturn.go({ fallback: '/eagle' })      -> 执行安全返回
 *   NavReturn.saveViewState(key, state)       -> 离开前保存当前页筛选与滚动位置
 *   NavReturn.consumeViewState(key)           -> 返回后恢复视图状态并设置 scrollRestoration='manual'
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NavReturn = factory();
})(typeof self !== "undefined" ? self : globalThis, function () {
  "use strict";

  const RETURN_STORAGE_PREFIX = "tiyouju_nav_return_v1:";
  const VIEW_STORAGE_PREFIX = "tiyouju_nav_view_v1:";
  const MAX_PATH_LENGTH = 2048;
  const VIEW_STATE_TTL_MS = 2 * 60 * 60 * 1000;

  const SAFE_PATH_PREFIXES = [
    "/",
    "/eagle",
    "/library",
    "/whiteboard",
    "/reader",
    "/knowledge-graph",
    "/settings",
    "/practice",
  ];

  let lastInvalidRejected = false;

  function normalizePathname(pathname) {
    const raw = String(pathname || "/").trim() || "/";
    if (raw.length > 1 && raw.endsWith("/")) return raw.slice(0, -1);
    return raw;
  }

  function isAllowlistedPath(pathname) {
    const norm = normalizePathname(pathname);
    return SAFE_PATH_PREFIXES.some((prefix) => {
      if (prefix === "/") return norm === "/";
      return norm === prefix || norm.startsWith(prefix + "/");
    });
  }

  /**
   * 严格校验站内返回路径（防御 CWE-601 / 协议相对 URL //evil.com / 反斜杠混淆 / 超长串）。
   * 仅接受以单个 `/` 开头、不含 `//` 开头、不含反斜杠或控制字符、长度 <= 2048 且同源的路径。
   */
  function sanitizeReturnPath(raw, origin = "") {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_PATH_LENGTH) return "";
    if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return "";
    if (trimmed.includes("\\")) return "";
    for (let i = 0; i < trimmed.length; i += 1) {
      const code = trimmed.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) return "";
    }
    const baseOrigin =
      origin ||
      (typeof window !== "undefined" && window.location && window.location.origin && window.location.origin !== "null"
        ? window.location.origin
        : "http://127.0.0.1");
    try {
      const parsed = new URL(trimmed, baseOrigin);
      if (parsed.origin !== baseOrigin) return "";
      if (!parsed.pathname.startsWith("/") || parsed.pathname.startsWith("//")) return "";
      if (!isAllowlistedPath(parsed.pathname)) return "";
      const out = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      return out.length <= MAX_PATH_LENGTH ? out : "";
    } catch (_) {
      return "";
    }
  }

  function storageKey(pathname) {
    return `${RETURN_STORAGE_PREFIX}${normalizePathname(pathname)}`;
  }

  function viewStorageKey(pageKey) {
    return `${VIEW_STORAGE_PREFIX}${String(pageKey || "default")}`;
  }

  function getEnv(opts = {}) {
    const loc = opts.location || (typeof window !== "undefined" ? window.location : null) || {
      origin: "http://127.0.0.1",
      pathname: "/",
      search: "",
      hash: "",
      href: "http://127.0.0.1/",
    };
    const stor = opts.storage !== undefined
      ? opts.storage
      : typeof sessionStorage !== "undefined"
        ? sessionStorage
        : null;
    const ref = opts.referrer !== undefined
      ? opts.referrer
      : typeof document !== "undefined"
        ? document.referrer || ""
        : "";
    return { loc, stor, ref };
  }

  function safeReadStorage(stor, key) {
    if (!stor || typeof stor.getItem !== "function") return "";
    try {
      return String(stor.getItem(key) || "");
    } catch (_) {
      return "";
    }
  }

  function safeWriteStorage(stor, key, val) {
    if (!stor || typeof stor.setItem !== "function") return;
    try {
      stor.setItem(key, String(val));
    } catch (_) {}
  }

  function safeRemoveStorage(stor, key) {
    if (!stor || typeof stor.removeItem !== "function") return;
    try {
      stor.removeItem(key);
    } catch (_) {}
  }

  function parseReferrerPath(referrer, origin) {
    if (!referrer || typeof referrer !== "string") return "";
    try {
      const parsed = new URL(referrer);
      if (origin && parsed.origin !== origin) return "";
      return sanitizeReturnPath(`${parsed.pathname}${parsed.search}${parsed.hash}`, parsed.origin);
    } catch (_) {
      return "";
    }
  }

  function isSamePage(candidatePath, currentPathname) {
    if (!candidatePath) return true;
    try {
      const parsed = new URL(candidatePath, "http://127.0.0.1");
      return normalizePathname(parsed.pathname) === normalizePathname(currentPathname);
    } catch (_) {
      return false;
    }
  }

  /**
   * 进入页面时调用：优先读取 ?from= / ?return_to= / ?return=，校验后落盘 sessionStorage（刷新后不丢）。
   */
  function capture(opts = {}) {
    const { loc, stor, ref } = getEnv(opts);
    const key = storageKey(loc.pathname);
    lastInvalidRejected = false;

    const params = new URLSearchParams(loc.search || "");
    const rawParam = params.get("from") ?? params.get("return_to") ?? params.get("return");
    if (rawParam !== null && String(rawParam).trim() !== "") {
      const clean = sanitizeReturnPath(String(rawParam), loc.origin);
      if (clean && !isSamePage(clean, loc.pathname)) {
        safeWriteStorage(stor, key, clean);
        return clean;
      }
      lastInvalidRejected = true;
      return "";
    }

    const stored = sanitizeReturnPath(safeReadStorage(stor, key), loc.origin);
    if (stored && !isSamePage(stored, loc.pathname)) {
      return stored;
    }

    const refPath = parseReferrerPath(ref, loc.origin);
    if (refPath && !isSamePage(refPath, loc.pathname)) {
      safeWriteStorage(stor, key, refPath);
      return refPath;
    }

    return "";
  }

  /**
   * 按优先级解析返回目标：
   * 1. ?from / ?return_to / ?return（经安全校验）
   * 2. sessionStorage 上次记录（兼容 F5 刷新）
   * 3. 同源且在白名单内的 document.referrer
   * 4. 白名单默认页（fallback，默认 /eagle）
   */
  function href(opts = {}) {
    const { loc, stor, ref } = getEnv(opts);
    const fallback = sanitizeReturnPath(opts.fallback || "/eagle", loc.origin) || "/eagle";
    const key = storageKey(loc.pathname);

    const params = new URLSearchParams(loc.search || "");
    const rawParam = params.get("from") ?? params.get("return_to") ?? params.get("return");
    if (rawParam !== null && String(rawParam).trim() !== "") {
      const clean = sanitizeReturnPath(String(rawParam), loc.origin);
      if (clean && !isSamePage(clean, loc.pathname)) return clean;
    }

    const stored = sanitizeReturnPath(safeReadStorage(stor, key), loc.origin);
    if (stored && !isSamePage(stored, loc.pathname)) return stored;

    const refPath = parseReferrerPath(ref, loc.origin);
    if (refPath && !isSamePage(refPath, loc.pathname)) return refPath;

    return fallback;
  }

  /**
   * 根据目标返回地址生成清晰的中文返回文案。
   */
  function label(targetHref, opts = {}) {
    const resolved = targetHref || href(opts);
    try {
      const parsed = new URL(resolved, "http://127.0.0.1");
      const p = normalizePathname(parsed.pathname);
      if (p === "/whiteboard" || p.startsWith("/whiteboard/")) return "返回白板";
      if (p === "/reader" || p.startsWith("/reader/")) return "返回资料阅读器";
      if (p === "/knowledge-graph" || p.startsWith("/knowledge-graph/")) return "返回知识图谱";
      if (p === "/settings") return "返回设置";
      if (p === "/practice" || p.startsWith("/practice/")) return "返回练习";
      if (p === "/") return "返回录入题目";
      if (p === "/library") return "返回题库";
      if (p === "/eagle") {
        const page = parsed.searchParams.get("page");
        return page ? `返回题库第 ${page} 页` : "返回题库";
      }
    } catch (_) {}
    return opts.defaultLabel || "返回题库";
  }

  /**
   * 给站内跳转链接统一拼上 ?from=<当前完整路径>，避免嵌套重复 from 参数。
   */
  function buildUrl(targetUrl, opts = {}) {
    const { loc } = getEnv(opts);
    const rawTarget = String(targetUrl || "").trim();
    if (!rawTarget) return "";
    const baseOrigin = loc.origin && loc.origin !== "null" ? loc.origin : "http://127.0.0.1";
    let fromPath = opts.from;
    if (!fromPath) {
      const curParams = new URLSearchParams(loc.search || "");
      curParams.delete("from");
      curParams.delete("return");
      curParams.delete("return_to");
      const qs = curParams.toString();
      fromPath = `${loc.pathname || "/"}${qs ? `?${qs}` : ""}${loc.hash || ""}`;
    }
    const cleanFrom = sanitizeReturnPath(fromPath, baseOrigin);
    try {
      const parsed = new URL(rawTarget, baseOrigin);
      if (parsed.origin !== baseOrigin) return rawTarget;
      if (cleanFrom && !isSamePage(cleanFrom, parsed.pathname)) {
        parsed.searchParams.set("from", cleanFrom);
      }
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch (_) {
      return rawTarget;
    }
  }

  function go(opts = {}) {
    const { loc } = getEnv(opts);
    const target = href(opts);
    if (typeof opts.navigate === "function") {
      opts.navigate(target);
      return target;
    }
    // Only traverse when the exact previous entry is the intended workbench.
    // Direct links, board switches and older WebViews use normal navigation.
    if (typeof window !== "undefined" && loc === window.location && loc.pathname === "/whiteboard") {
      try {
        const nav = window.navigation;
        const previous = nav?.entries?.()[nav.currentEntry.index - 1];
        const url = new URL(target, loc.origin);
        if (previous && url.origin === loc.origin && url.pathname === "/eagle" && previous.url === url.href) {
          window.history.back();
          return target;
        }
      } catch (_) { /* navigation API unavailable */ }
    }
    if (loc && "href" in loc) {
      loc.href = target;
    }
    return target;
  }

  function saveViewState(pageKey, stateObj, opts = {}) {
    const { stor } = getEnv(opts);
    if (!stateObj || typeof stateObj !== "object") return false;
    const payload = { ...stateObj, savedAt: Number(stateObj.savedAt) || Date.now() };
    try {
      safeWriteStorage(stor, viewStorageKey(pageKey), JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  function peekViewState(pageKey, opts = {}) {
    const { stor } = getEnv(opts);
    const raw = safeReadStorage(stor, viewStorageKey(pageKey));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const age = Date.now() - (Number(parsed.savedAt) || 0);
      if (age > VIEW_STATE_TTL_MS || age < -60000) {
        safeRemoveStorage(stor, viewStorageKey(pageKey));
        return null;
      }
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function consumeViewState(pageKey, opts = {}) {
    const { stor } = getEnv(opts);
    const parsed = peekViewState(pageKey, opts);
    if (parsed) {
      safeRemoveStorage(stor, viewStorageKey(pageKey));
      try {
        const hist = opts.history || (typeof window !== "undefined" ? window.history : null);
        if (hist && "scrollRestoration" in hist) {
          hist.scrollRestoration = "manual";
        }
      } catch (_) {}
    }
    return parsed;
  }

  function wasInvalidParamRejected() {
    return lastInvalidRejected;
  }

  function bindBackLinks(rootEl = null, opts = {}) {
    const scope = rootEl || (typeof document !== "undefined" ? document : null);
    if (!scope || typeof scope.querySelectorAll !== "function") return 0;
    const nodes = scope.querySelectorAll("[data-nav-back]");
    let count = 0;
    nodes.forEach((el) => {
      const fallback = el.getAttribute("data-nav-fallback") || opts.fallback || "/eagle";
      const target = href({ ...opts, fallback });
      const text = label(target, { ...opts, fallback });
      if (String(el.tagName || "").toUpperCase() === "A") {
        el.setAttribute("href", target);
      }
      if (el.hasAttribute("data-tip")) el.setAttribute("data-tip", text);
      if (el.hasAttribute("title") || !el.hasAttribute("data-tip")) el.setAttribute("title", text);
      el.setAttribute("aria-label", text);
      if (el.getAttribute("data-nav-keep-text") !== "1" && !el.querySelector?.("svg")) {
        el.textContent = text;
      }
      if (!el.dataset?.navBackBound) {
        if (el.dataset) el.dataset.navBackBound = "1";
        el.addEventListener("click", (event) => {
          if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)) {
            return;
          }
          event?.preventDefault?.();
          go({ ...opts, fallback });
        });
      }
      count += 1;
    });
    return count;
  }

  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const boot = () => {
      capture();
      bindBackLinks(document);
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
    } else {
      boot();
    }
  }

  return {
    MAX_PATH_LENGTH,
    SAFE_PATH_PREFIXES,
    sanitizeReturnPath,
    capture,
    href,
    label,
    buildUrl,
    go,
    saveViewState,
    peekViewState,
    consumeViewState,
    wasInvalidParamRejected,
    bindBackLinks,
  };
});
