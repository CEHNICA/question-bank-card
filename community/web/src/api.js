// 所有接口同源；写操作带 X-TYJ 头，Worker 据此拒绝跨站请求。
const GET_CACHE = new Map();
const IN_FLIGHT = new Map();
const CACHE_MAX_ENTRIES = 64;

export function invalidateApiCache(prefix = "") {
  if (!prefix) {
    GET_CACHE.clear();
    return;
  }
  for (const key of GET_CACHE.keys()) {
    if (key.startsWith(prefix)) GET_CACHE.delete(key);
  }
}

function writeCache(path, data, ttlMs) {
  if (GET_CACHE.size >= CACHE_MAX_ENTRIES) {
    const oldest = GET_CACHE.keys().next().value;
    if (oldest !== undefined) GET_CACHE.delete(oldest);
  }
  GET_CACHE.set(path, { data, expiresAt: Date.now() + ttlMs });
}

export async function api(path, { method = "GET", body, form, rawBody, headers: extraHeaders, cache = false, ttlMs = 25_000 } = {}) {
  const upper = String(method || "GET").toUpperCase();
  if (upper === "GET" && cache) {
    const cached = GET_CACHE.get(path);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    if (IN_FLIGHT.has(path)) {
      return IN_FLIGHT.get(path);
    }
  }
  const headers = { ...extraHeaders };
  let payload;
  if (upper !== "GET") {
    headers["X-TYJ"] = "1";
    invalidateApiCache();
  }
  if (rawBody !== undefined) payload = rawBody;
  else if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }

  const run = (async () => {
    const response = await fetch(path, { method: upper, headers, body: payload, credentials: "same-origin" });
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const error = new Error(data?.error || "这次操作没完成，请稍后再试。");
      error.status = response.status;
      throw error;
    }
    const result = data || {};
    if (upper === "GET" && cache) {
      writeCache(path, result, ttlMs);
    }
    return result;
  })();

  if (upper === "GET" && cache) {
    IN_FLIGHT.set(path, run);
    try {
      return await run;
    } finally {
      IN_FLIGHT.delete(path);
    }
  }
  return run;
}

export function apiCached(path, ttlMs = 25_000) {
  return api(path, { method: "GET", cache: true, ttlMs });
}

export function prefetchApi(path, ttlMs = 25_000) {
  const cached = GET_CACHE.get(path);
  if ((cached && cached.expiresAt > Date.now()) || IN_FLIGHT.has(path)) return;
  api(path, { method: "GET", cache: true, ttlMs }).catch(() => null);
}

export const state = {
  config: { site_name: "题有据社区", turnstile_site_key: "", max_pack_mb: 50 },
  user: null,
  lastBrowseHash: "#/",
};

export async function loadSession() {
  const [config, me] = await Promise.all([api("/api/config").catch(() => null), api("/api/me").catch(() => null)]);
  if (config) state.config = config;
  state.user = me?.user || null;
}

let turnstileLoading = null;
function loadTurnstileScript() {
  if (window.turnstile) return Promise.resolve();
  if (!turnstileLoading) {
    turnstileLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      // 第三方脚本慢或者被墙时会一直挂着，不设上限的话整个登录流程永远等不到它。
      const timer = setTimeout(() => {
        script.remove();
        turnstileLoading = null;
        reject(new Error("人机验证加载超时，请检查网络后刷新。"));
      }, 15000);
      script.onload = () => {
        clearTimeout(timer);
        resolve();
      };
      script.onerror = () => {
        clearTimeout(timer);
        turnstileLoading = null;
        reject(new Error("人机验证加载失败，请检查网络后刷新。"));
      };
      document.head.append(script);
    });
  }
  return turnstileLoading;
}

/** 在容器里放一个 Turnstile 小组件；返回取当前令牌和重置的方法。 */
export async function mountTurnstile(container) {
  let token = "";
  let widgetId = null;
  if (!state.config.turnstile_site_key) {
    container.textContent = "网站还没配置人机验证。";
    return { token: () => "", reset() {} };
  }
  await loadTurnstileScript();
  if (!window.turnstile) {
    container.textContent = "人机验证加载失败，请检查网络后刷新。";
    return { token: () => "", reset() {} };
  }
  container.replaceChildren();
  widgetId = window.turnstile.render(container, {
    sitekey: state.config.turnstile_site_key,
    language: "zh-cn",
    callback: (value) => {
      token = value;
    },
    "expired-callback": () => {
      token = "";
    },
  });
  return {
    token: () => token,
    reset() {
      token = "";
      if (widgetId !== null) window.turnstile.reset(widgetId);
    },
  };
}
