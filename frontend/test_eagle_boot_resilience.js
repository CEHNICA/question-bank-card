const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = __dirname;
const EAGLE_HTML = fs.readFileSync(path.join(ROOT, "eagle", "index.html"), "utf8");

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    scripts.push(m[1]);
  }
  return scripts;
}

function createFakeDom({ readyState = "loading", throwStorage = false, documentMode = undefined, userAgent = "" } = {}) {
  const noop = () => {};
  const listeners = new Map();
  const timers = [];
  const elements = new Map();

  function makeEl(id, innerText = "") {
    return {
      id,
      innerText,
      innerHTML: "",
      textContent: innerText,
      value: "",
      dataset: {},
      style: { setProperty: noop },
      classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
      setAttribute: noop,
      getAttribute: () => null,
      appendChild: noop,
      addEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }

  elements.set("chunkSentinel", makeEl("chunkSentinel", "正在载入试题数据..."));
  elements.set("folderTreeContainer", makeEl("folderTreeContainer", "正在载入题库文件夹树..."));

  const storage = throwStorage
    ? {
        getItem() {
          throw new Error("SecurityError: localStorage blocked");
        },
        setItem() {
          throw new Error("SecurityError: localStorage blocked");
        },
        removeItem() {
          throw new Error("SecurityError: localStorage blocked");
        },
      }
    : {
        getItem: () => null,
        setItem: noop,
        removeItem: noop,
      };

  const alerts = [];
  const ctx = vm.createContext({
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    removeEventListener: noop,
    dispatchEvent: noop,
    alert(msg) {
      alerts.push(String(msg));
    },
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    requestAnimationFrame: noop,
    cancelAnimationFrame: noop,
    devicePixelRatio: 1,
    innerWidth: 1400,
    innerHeight: 900,
    document: {
      readyState,
      documentMode,
      addEventListener: noop,
      removeEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: (id) => elements.get(id) || null,
      createElement: () => makeEl(""),
      documentElement: { style: { setProperty: noop }, dataset: {} },
      body: { classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, appendChild: noop },
    },
    localStorage: storage,
    sessionStorage: storage,
    navigator: { userAgent },
    location: {
      href: "http://127.0.0.1:8768/eagle",
      pathname: "/eagle",
      search: "",
      hash: "",
      origin: "http://127.0.0.1:8768",
      reload: noop,
    },
    performance: { getEntriesByType: () => [] },
    history: { state: null, replaceState: noop },
    console: { log: noop, warn: noop, error: noop },
    setTimeout(fn, ms) {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: noop,
    setInterval: () => 1,
    clearInterval: noop,
    fetch: () => new Promise(() => {}),
    URLSearchParams,
    URL,
    CustomEvent: function () {},
    Event: function () {},
    MutationObserver: function () {
      return { observe: noop };
    },
    ResizeObserver: function () {
      return { observe: noop };
    },
    IntersectionObserver: function () {
      return { observe: noop };
    },
  });
  ctx.window = ctx;
  ctx.self = ctx;
  return { ctx, elements, timers, alerts, listeners };
}

// 1. Even if localStorage throws SecurityError (e.g. own-window permission/storage failure),
//    all eagle scripts must still load cleanly and register openEaglePreferencesModal + boot.
{
  const { ctx } = createFakeDom({ readyState: "loading", throwStorage: true });
  const scripts = [
    "qb-render.js",
    "qb-update.js",
    "question-locator.js",
    "exam-export.js",
    "eagle-virtual-list.js",
    "eagle/workbench-render.js",
    "eagle/workbench-folder.js",
    "eagle/workbench-utils.js",
    "eagle/workbench-onenote.js",
    "eagle/workbench-quicklook.js",
    "eagle/workbench-export.js",
    "eagle/workbench-recycle.js",
    "eagle/workbench-community.js",
    "eagle/workbench-ai.js",
    "eagle/workbench-dedup.js",
    "eagle/workbench-context-menu.js",
    "eagle/workbench-filters.js",
    "eagle/workbench-batch.js",
    "eagle/workbench-tagging.js",
    "eagle/workbench-folder-tree.js",
    "eagle/workbench-filter-ui.js",
    "eagle/workbench.js",
    "tug-home.js",
  ];
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), ctx, { filename: rel });
  }
  assert.strictEqual(ctx.__eagleWorkbenchLoaded, true, "workbench.js must finish loading when localStorage throws");
  assert.strictEqual(typeof ctx.openEaglePreferencesModal, "function", "openEaglePreferencesModal must remain defined");
}

// 2. If DOMContentLoaded already fired before workbench.js executes, init() still runs immediately.
{
  const { ctx } = createFakeDom({ readyState: "complete", throwStorage: true });
  const scripts = [
    "qb-render.js",
    "qb-update.js",
    "question-locator.js",
    "exam-export.js",
    "eagle-virtual-list.js",
    "eagle/workbench-render.js",
    "eagle/workbench-folder.js",
    "eagle/workbench-utils.js",
    "eagle/workbench-onenote.js",
    "eagle/workbench-quicklook.js",
    "eagle/workbench-export.js",
    "eagle/workbench-recycle.js",
    "eagle/workbench-community.js",
    "eagle/workbench-ai.js",
    "eagle/workbench-dedup.js",
    "eagle/workbench-context-menu.js",
    "eagle/workbench-filters.js",
    "eagle/workbench-batch.js",
    "eagle/workbench-tagging.js",
    "eagle/workbench-folder-tree.js",
    "eagle/workbench-filter-ui.js",
    "eagle/workbench.js",
  ];
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, rel), "utf8"), ctx, { filename: rel });
  }
  assert.strictEqual(ctx.__eagleWorkbenchBooted, true, "init() must run when readyState is already complete");
}

// 3. Inline boot scripts in eagle/index.html must stay ES5-safe (no const/let/=>/optional chaining/nullish/template)
//    so even IE11 / outdated Chromium runs the watchdog and gives a clear diagnostic instead of hanging forever.
{
  const inlineScripts = extractInlineScripts(EAGLE_HTML);
  assert.ok(inlineScripts.length >= 2, "eagle/index.html should contain early collector and boot watchdog");
  for (const [idx, code] of inlineScripts.entries()) {
    assert.doesNotMatch(code, /\bconst\s+|\blet\s+/, `inline script #${idx} must not use const/let`);
    assert.doesNotMatch(code, /=>/, `inline script #${idx} must not use arrow functions`);
    assert.doesNotMatch(code, /`/, `inline script #${idx} must not use template literals`);
  }

  // Simulate IE11/MSHTML where workbench.js never loaded: watchdog and settings click show clear guidance.
  const { ctx, elements, timers, alerts } = createFakeDom({
    documentMode: 11,
    userAgent: "Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko",
  });
  for (const code of inlineScripts) {
    vm.runInContext(code, ctx);
  }
  assert.strictEqual(typeof ctx.openEaglePreferencesModal, "function", "fallback settings handler must exist");
  ctx.openEaglePreferencesModal("general");
  assert.strictEqual(alerts.length, 1, "clicking settings when workbench failed must explain why");
  assert.match(alerts[0], /WebView2/);

  // Watchdog timer updates both chunkSentinel and folderTreeContainer away from infinite loading text.
  assert.ok(timers.length >= 1, "boot watchdog timer must be scheduled");
  timers[timers.length - 1].fn();
  assert.match(elements.get("chunkSentinel").innerHTML, /WebView2/);
  assert.match(elements.get("folderTreeContainer").innerHTML, /WebView2/);
}

// 4. Verify the ES5 prefetch script actually populates window.eagleFirstReads in a modern DOM
//    and dispatches all three initial reads immediately on cold start without waiting for revision.
{
  const inlineScripts = extractInlineScripts(EAGLE_HTML);
  const requested = [];
  let resolveRevision;
  const revisionPending = new Promise((resolve) => {
    resolveRevision = resolve;
  });
  const { ctx } = createFakeDom({ readyState: "loading" });
  ctx.Map = Map;
  ctx.Promise = Promise;
  ctx.Response = typeof Response === "function" ? Response : undefined;
  ctx.fetch = (url) => {
    const target = String(url);
    requested.push(target);
    if (target === "/api/sync/revision") {
      return revisionPending;
    }
    return Promise.resolve({
      ok: true,
      clone() {
        return { text: () => Promise.resolve("{}") };
      },
      json: () => Promise.resolve({}),
    });
  };
  vm.runInContext(inlineScripts[0], ctx);
  assert.ok(ctx.eagleFirstReads instanceof Map, "ES5 prefetch script must populate window.eagleFirstReads");
  assert.equal(ctx.eagleFirstReads.size, 3, "ES5 prefetch script must queue all three initial reads");
  assert.ok(requested.includes("/api/sync/revision"), "ES5 prefetch script must check /api/sync/revision");
  for (const url of [
    "/api/library?bulk=1&limit=150&offset=0&slim=1&sort=display",
    "/api/library/tags",
    "/api/papers?archived=1&slim=1",
  ]) {
    assert.ok(requested.includes(url), `cold start must request ${url} immediately without waiting for revision`);
  }
  resolveRevision({
    ok: true,
    json: () => Promise.resolve({ combined: "rev-1" }),
  });
}

console.log("PASS test_eagle_boot_resilience.js");
