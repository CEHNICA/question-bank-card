"use strict";
// 题有据界面桥（只读第一版）。
//
// 页面自己最清楚“现在屏幕上有什么”。这个脚本把当前 DOM 读成一棵语义树，
// 通过本机 Django 中转给 CLI/MCP；AI 看到的是按钮、输入框、禁用原因、弹窗、
// 最近操作和报错，而不是一张截图。
//
// 约定：
//   · 只读：这一版不执行点击/填写；后续动作会复用同一套 ref。
//   · 不碰业务数据，不上传，不写数据库。
//   · 任何异常都在桥内部吞掉，绝不能影响软件本身。
(function (root) {
  const VERSION = 1;
  const SCHEMA = "qb-ui/1";
  const MAX_NODES = 900;
  const MAX_TEXT = 240;
  const MAX_VALUE = 240;
  const MAX_RECENT = 40;
  const MAX_ERRORS = 20;
  const MAX_NOTICES = 20;
  const POLL_WAIT_SECONDS = 20;

  const ACTION_ROLES = new Set([
    "button", "link", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio",
    "switch", "slider", "spinbutton", "menuitem", "tab", "treeitem", "option",
  ]);
  const STRUCTURAL_ROLES = new Set([
    "banner", "header", "navigation", "main", "complementary", "contentinfo", "region", "group",
    "toolbar", "form", "search", "dialog", "alertdialog", "menu", "menubar", "tablist", "tabpanel",
    "tree", "list", "table", "row", "article", "heading", "img", "image", "iframe", "canvas",
  ]);
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT", "TEMPLATE", "BR", "HR"]);
  const HUMAN_ONLY_RE = /^(通过|批量通过|不通过|采纳|拒绝采纳|删除|恢复|清空|撤回|发布|覆盖|重置|退出|卸载|移除|撤销|入库|撤回入库)/;
  const SECRET_RE = /(api[_-]?key|secret|token|password|passwd|credential|密钥)/i;
  const INPUT_SELECTOR = [
    "button", "a[href]", "input:not([type=hidden])", "select", "textarea", "summary",
    "[contenteditable='true']", "[role]", "[tabindex]",
  ].join(",");

  let booted = false;
  let registered = false;
  let registering = false;
  // 服务端明确说这页不能用界面桥（403，如手机 / 平板经局域网打开题库页）就停下来，
  // 不再每两秒重试注册。
  let bridgeUnavailable = false;
  let tabId = "";
  let revision = 0;
  let lastSnapshot = null;
  let lastPushedAt = 0;
  let watcherUntil = 0;
  let pollAbort = null;
  let pollTimer = 0;
  let pollDelay = 50;
  let refreshTimer = 0;
  let pushing = false;
  let pushAgain = false;
  let observer = null;
  let observerTimer = 0;
  let pageInfo = { kind: "", describe: null, actionables: [] };
  let extraContext = {};
  let notices = [];
  let errors = [];
  let recent = [];
  let refElements = new Map();
  let lastInputKey = "";
  let lastInputAt = 0;
  let agentUi = null;
  let agentUiTimer = 0;
  let lastPresenceId = "";

  // ---------------------------------------------------------------- 小工具

  function clip(value, limit = 160) {
    const text = normalizeText(value);
    return text.length <= limit ? text : text.slice(0, Math.max(0, limit - 1)) + "…";
  }

  function normalizeText(value) {
    return String(value == null ? "" : value)
      .replace(/[\u200b-\u200d\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function makeId() {
    try {
      if (root.crypto && typeof root.crypto.randomUUID === "function") return root.crypto.randomUUID();
    } catch (_) { /* fall through */ }
    return "tab-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function nowText() {
    const date = new Date();
    return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
  }

  function safe(fn, fallback) {
    try {
      return fn();
    } catch (_) {
      return fallback;
    }
  }

  function postJSON(path, body, options = {}) {
    return fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
      body: JSON.stringify(body || {}),
      keepalive: Boolean(options.keepalive),
    });
  }

  function isWatching() {
    return Date.now() < watcherUntil;
  }

  // ---------------------------------------------------------------- Agent 在场提示

  function ensureAgentUi() {
    if (agentUi && agentUi.root.isConnected) return agentUi;
    if (!document.body) return null;
    const root = document.createElement("div");
    root.className = "qb-agent-layer";
    root.setAttribute("data-qb-agent-ui", "1");
    root.setAttribute("popover", "manual");
    root.innerHTML = `
      <div class="qb-agent-pill" role="status" aria-live="polite">
        <span class="qb-agent-dot" aria-hidden="true"></span>
        <span class="qb-agent-text"></span>
      </div>
      <div class="qb-agent-highlight" hidden>
        <span class="qb-agent-label"></span>
        <span class="qb-agent-ripple" aria-hidden="true"></span>
      </div>`;
    if (typeof root.showPopover !== "function") {
      root.removeAttribute("popover");
      root.classList.add("qb-agent-fallback");
    }
    const style = document.createElement("style");
    style.setAttribute("data-qb-agent-ui", "1");
    style.textContent = `
      .qb-agent-layer {
        position: fixed; inset: 0; width: 100vw; height: 100vh;
        margin: 0; padding: 0; border: 0; background: transparent;
        overflow: hidden; pointer-events: none; z-index: 2147483000;
        visibility: hidden;
      }
      .qb-agent-layer.is-on { visibility: visible; }
      .qb-agent-fallback { display: block; }
      .qb-agent-pill {
        position: fixed; left: 18px; bottom: 18px; max-width: min(420px, calc(100vw - 36px));
        display: flex; align-items: center; gap: 8px;
        padding: 7px 12px; border-radius: 999px;
        background: rgba(15, 23, 42, .90); color: #f8fafc;
        font: 600 12px/1.25 system-ui, -apple-system, "Segoe UI", sans-serif;
        letter-spacing: .01em; box-shadow: 0 8px 24px rgba(15, 23, 42, .22);
        opacity: 0; transform: translateY(6px); transition: opacity .16s ease, transform .16s ease;
      }
      .qb-agent-layer.is-on .qb-agent-pill { opacity: 1; transform: none; }
      .qb-agent-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .qb-agent-dot {
        width: 7px; height: 7px; flex: none; border-radius: 50%;
        background: #38bdf8; animation: qb-agent-pulse 1.2s ease-out infinite;
      }
      .qb-agent-pill.is-act .qb-agent-dot { background: #fbbf24; }
      .qb-agent-highlight {
        position: fixed; border: 2px solid #0ea5e9; border-radius: 6px;
        box-shadow: 0 0 0 3px rgba(14, 165, 233, .18), 0 0 24px rgba(14, 165, 233, .30);
        pointer-events: none;
      }
      .qb-agent-label {
        position: absolute; left: -2px; top: -24px; max-width: 280px;
        padding: 2px 7px; border-radius: 5px; background: #0f172a; color: #f8fafc;
        font: 600 11px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .qb-agent-label:empty { display: none; }
      .qb-agent-ripple {
        position: absolute; left: 50%; top: 50%; width: 10px; height: 10px; margin: -5px;
        border-radius: 50%; background: rgba(14, 165, 233, .45);
        animation: qb-agent-ripple .55s ease-out;
      }
      @keyframes qb-agent-pulse {
        0% { box-shadow: 0 0 0 0 rgba(56, 189, 248, .55); }
        70% { box-shadow: 0 0 0 7px rgba(56, 189, 248, 0); }
        100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); }
      }
      @keyframes qb-agent-ripple {
        from { transform: scale(1); opacity: .75; }
        to { transform: scale(4.5); opacity: 0; }
      }
      @media (prefers-reduced-motion: reduce) {
        .qb-agent-dot, .qb-agent-ripple { animation: none !important; }
        .qb-agent-pill { transition: none !important; }
        .qb-agent-ripple { opacity: 0 !important; }
      }`;
    document.head.appendChild(style);
    document.body.appendChild(root);
    agentUi = {
      root,
      pill: root.querySelector(".qb-agent-pill"),
      text: root.querySelector(".qb-agent-text"),
      highlight: root.querySelector(".qb-agent-highlight"),
      label: root.querySelector(".qb-agent-label"),
      highlightTimer: 0,
    };
    return agentUi;
  }

  function highlightAgentElement(ui, el, label) {
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch (_) {
      return;
    }
    if (rect.width <= 0 || rect.height <= 0) return;
    if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) return;
    const box = ui.highlight;
    box.hidden = false;
    box.style.left = Math.max(0, rect.left - 3) + "px";
    box.style.top = Math.max(0, rect.top - 3) + "px";
    box.style.width = Math.max(0, rect.width + 6) + "px";
    box.style.height = Math.max(0, rect.height + 6) + "px";
    ui.label.textContent = label || "";
    ui.label.style.top = rect.top < 36 ? "calc(100% + 4px)" : "-24px";
    const ripple = box.querySelector(".qb-agent-ripple");
    if (ripple) {
      ripple.style.animation = "none";
      void ripple.offsetWidth;
      ripple.style.animation = "";
    }
    clearTimeout(ui.highlightTimer);
    ui.highlightTimer = setTimeout(() => { box.hidden = true; }, 1200);
  }

  function showAgentPresence(kind, focus = "") {
    const ui = ensureAgentUi();
    if (!ui) return;
    let text = "AI 正在看界面";
    let target = null;
    let label = "";
    if (kind === "watch") {
      text = "AI 正在观察界面";
    } else if (focus) {
      target = refElements.get(focus) || null;
      if (target) {
        const name = accessibleName(target, roleFor(target));
        label = name ? "「" + name + "」" : "[" + focus + "]";
        text = "AI 看向" + label;
      }
    }
    ui.text.textContent = text;
    ui.pill.classList.toggle("is-act", kind === "act");
    ui.root.classList.add("is-on");
    try {
      if (typeof ui.root.showPopover === "function" && !ui.root.matches(":popover-open")) ui.root.showPopover();
    } catch (_) { /* 旧内核没有 popover，固定层照样能显示 */ }
    if (target) highlightAgentElement(ui, target, label);
    clearTimeout(agentUiTimer);
    agentUiTimer = setTimeout(() => {
      ui.root.classList.remove("is-on");
      setTimeout(() => {
        if (ui.root.classList.contains("is-on")) return;
        try { ui.root.hidePopover?.(); } catch (_) { /* 已经关闭 */ }
      }, 220);
    }, kind === "watch" ? 1300 : 1800);
  }

  function handlePresence(presence) {
    if (!presence || !presence.id || presence.id === lastPresenceId) return;
    lastPresenceId = presence.id;
    let focus = presence.focus || "";
    // 页面已经换了一帧时，旧的 ref 不能拿去高亮，避免亮错元素。
    if (focus && presence.revision != null && Number(presence.revision) !== revision) focus = "";
    showAgentPresence(presence.kind || "look", focus);
  }

  function pageKind() {
    if (pageInfo.kind) return pageInfo.kind;
    const path = String(location.pathname || "");
    if (path === "/settings" || path.startsWith("/settings#")) return "settings";
    if (path.startsWith("/eagle")) return "eagle";
    if (path.startsWith("/library")) return "library";
    if (path.startsWith("/practice")) return "practice";
    return "entry";
  }

  // ---------------------------------------------------------------- 可见性与名称

  function isSkipped(el) {
    if (!el || !el.tagName) return true;
    if (el.closest && el.closest("[data-qb-agent-ui]")) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.tagName === "svg" && !el.getAttribute("role") && !el.getAttribute("aria-label") && !el.querySelector("title")) return true;
    if (el.matches && el.matches("[data-qb-ui-flash], .toast, .katex-mathml")) return true;
    if (el.closest && el.closest("[aria-hidden='true']") && el !== document.body) return true;
    if (el.closest && el.closest("[inert]") && el !== document.body) return true;
    return false;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    try {
      if (typeof el.checkVisibility === "function") {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } else {
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
        if (Number(style.opacity || 1) === 0) return false;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
      // display:contents 的容器自己没有盒子，但子元素照样在屏幕上（Eagle 窄屏工具栏用过）。
      return getComputedStyle(el).display === "contents";
    } catch (_) {
      return false;
    }
  }

  function hiddenReason(el) {
    if (!el || !el.isConnected) return "不在页面里";
    if (el.hidden) return "hidden 属性";
    if (el.getAttribute("aria-hidden") === "true") return "aria-hidden";
    if (el.closest("[inert]") && el !== document.body) return "inert";
    if (el.closest("dialog:not([open])")) return "对话框未打开";
    if (el.closest("details:not([open])")) return "折叠在 details 里";
    if (el.matches && el.matches("[popover]") && !el.matches(":popover-open")) return "弹出层未打开";
    try {
      const style = getComputedStyle(el);
      if (style.display === "none") return "display:none";
      if (style.visibility === "hidden" || style.visibility === "collapse") return "visibility:hidden";
      if (Number(style.opacity || 1) === 0) return "opacity:0";
      if (style.contentVisibility === "hidden") return "content-visibility:hidden";
    } catch (_) { /* ignore */ }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return "尺寸为 0";
    return "不可见";
  }

  function roleFor(el) {
    const explicit = normalizeText(el.getAttribute && el.getAttribute("role")).toLowerCase();
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "A") return el.hasAttribute("href") ? "link" : "";
    if (tag === "SELECT") return el.multiple ? "listbox" : "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const type = String(el.type || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "range") return "slider";
      if (type === "number") return "spinbutton";
      if (type === "search") return "searchbox";
      if (type === "button" || type === "submit" || type === "reset") return "button";
      return "textbox";
    }
    if (tag === "DIALOG") return "dialog";
    if (tag === "P") return "paragraph";
    if (/^H[1-6]$/.test(tag)) return "heading";
    if (tag === "UL" || tag === "OL") return "list";
    if (tag === "LI") return "listitem";
    if (tag === "TABLE") return "table";
    if (tag === "TR") return "row";
    if (tag === "TD") return "cell";
    if (tag === "TH") return "columnheader";
    if (tag === "NAV") return "navigation";
    if (tag === "MAIN") return "main";
    if (tag === "HEADER") return "header";
    if (tag === "ASIDE") return "complementary";
    if (tag === "FOOTER") return "contentinfo";
    if (tag === "FORM") return "form";
    if (tag === "FIELDSET") return "group";
    if (tag === "DETAILS") return "group";
    if (tag === "IMG") return "img";
    if (tag === "IFRAME") return "iframe";
    if (tag === "CANVAS") return "canvas";
    if (tag === "SECTION" && (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby"))) return "region";
    if (el.isContentEditable) return "textbox";
    return "";
  }

  function labelText(label) {
    if (!label) return "";
    try {
      const clone = label.cloneNode(true);
      clone.querySelectorAll("input, select, textarea, button, svg, img").forEach((node) => node.remove());
      return normalizeText(clone.textContent);
    } catch (_) {
      return normalizeText(label.textContent);
    }
  }

  function textFor(el) {
    if (!el) return "";
    const katex = el.querySelector && el.querySelector(".katex");
    if (katex) {
      const annotation = katex.querySelector('annotation[encoding="application/x-tex"]');
      if (annotation && normalizeText(annotation.textContent)) return normalizeText(annotation.textContent);
    }
    if (el.tagName === "IMG") return normalizeText(el.getAttribute("alt"));
    // 带子元素的按钮/链接用 innerText，块级子元素之间会留下空格；
    // 纯文本叶子继续用 textContent，避免对整页反复触发布局。
    const useInner = Boolean(el.matches && el.children && el.children.length && el.matches(
      "button, a, summary, h1, h2, h3, h4, h5, h6, [role='button'], [role='link'], [role='tab'], [role='menuitem'], [role='treeitem'], [role='heading']",
    ));
    if (useInner && typeof el.innerText === "string") {
      const inner = normalizeText(el.innerText);
      if (inner) return inner;
    }
    return normalizeText(el.textContent);
  }

  function accessibleName(el, role) {
    if (!el) return "";
    const labelledby = normalizeText(el.getAttribute && el.getAttribute("aria-labelledby"));
    if (labelledby) {
      const text = labelledby.split(/\s+/).map((id) => {
        const target = document.getElementById(id);
        return target ? textFor(target) : "";
      }).join(" ");
      if (normalizeText(text)) return clip(text, 100);
    }
    const aria = normalizeText(el.getAttribute && el.getAttribute("aria-label"));
    if (aria) return clip(aria, 100);
    if (el.labels && el.labels.length) {
      const text = Array.from(el.labels).map(labelText).filter(Boolean).join(" ");
      if (normalizeText(text)) return clip(text, 100);
    }
    const placeholder = normalizeText(el.getAttribute && el.getAttribute("placeholder"));
    if (placeholder) return clip(placeholder, 100);
    const title = normalizeText(el.getAttribute && el.getAttribute("title"));
    if (title) return clip(title, 100);
    if (role === "img" || role === "image") return clip(el.getAttribute && el.getAttribute("alt"), 100);
    if (role === "button" || role === "link" || role === "heading" || role === "tab" || role === "option"
      || role === "menuitem" || role === "treeitem" || role === "summary") {
      return clip(textFor(el), 100);
    }
    if (el.tagName === "INPUT" && el.value && role === "button") return clip(el.value, 100);
    return "";
  }

  function hintFor(el, name) {
    const hint = normalizeText(
      (el.getAttribute && (el.getAttribute("aria-description") || el.getAttribute("data-hint"))) || "",
    );
    if (hint && hint !== name) return clip(hint, 100);
    const title = normalizeText(el.getAttribute && el.getAttribute("title"));
    if (title && title !== name) return clip(title, 100);
    return "";
  }

  function isSecretElement(el, role) {
    if (!el) return false;
    if (el.closest && el.closest("[data-qb-secret]")) return true;
    if (el.matches && el.matches(".credential-secret-text, .api-secret-input, [data-credential-input]")) return true;
    if (role !== "textbox" && role !== "searchbox") return false;
    if (String(el.type || "").toLowerCase() === "password") return true;
    const marker = [el.id, el.name, el.getAttribute && el.getAttribute("aria-label")].filter(Boolean).join(" ");
    return SECRET_RE.test(marker);
  }

  function isProtected(el) {
    return Boolean(el.closest && el.closest("[data-qb-protected]"));
  }

  function isHumanOnly(el, name) {
    if (el.closest && el.closest("[data-qb-human-only], #confirmDialog, #trashDialog, #approveResultDialog")) return true;
    return HUMAN_ONLY_RE.test(normalizeText(name));
  }

  function valueFor(el, role, secret) {
    if (secret) return el.value ? "••••" : "";
    if (role === "checkbox" || role === "radio" || role === "switch" || role === "slider") return "";
    if (el.tagName === "SELECT") {
      const option = el.options && el.options[el.selectedIndex];
      return option ? normalizeText(option.textContent) : "";
    }
    if (el.isContentEditable) return clip(el.innerText, MAX_VALUE);
    if (typeof el.value === "string") return clip(el.value, MAX_VALUE);
    return "";
  }

  function optionsFor(el, role) {
    if (role !== "combobox" && role !== "listbox") return [];
    return Array.from(el.options || []).slice(0, 20).map((option) => ({
      value: clip(option.value, 60),
      label: clip(option.textContent, 60),
    }));
  }

  function stateFor(el, role) {
    const state = {};
    const aria = (name) => el.getAttribute && el.getAttribute(name);
    const pointerNone = (() => {
      let node = el;
      for (let depth = 0; node && depth < 3; depth += 1, node = node.parentElement) {
        try {
          if (getComputedStyle(node).pointerEvents === "none") return true;
        } catch (_) { break; }
      }
      return false;
    })();
    if (el.disabled === true || aria("aria-disabled") === "true" || (el.closest && el.closest("fieldset[disabled]")) || pointerNone) {
      state.disabled = true;
    }
    if (typeof el.checked === "boolean" && (role === "checkbox" || role === "radio" || role === "switch")) {
      state.checked = el.checked;
    } else if (aria("aria-checked") != null) {
      state.checked = aria("aria-checked") === "true";
    }
    if (aria("aria-selected") != null) state.selected = aria("aria-selected") === "true";
    if (el.tagName === "OPTION" && el.selected) state.selected = true;
    if (aria("aria-expanded") != null) state.expanded = aria("aria-expanded") === "true";
    else if (el.tagName === "DETAILS") state.expanded = el.open;
    if (aria("aria-pressed") != null) {
      const value = aria("aria-pressed");
      state.pressed = value === "mixed" ? "mixed" : value === "true";
    }
    if (aria("aria-current") && aria("aria-current") !== "false") state.current = aria("aria-current") === "true" ? true : aria("aria-current");
    if (el.required || aria("aria-required") === "true") state.required = true;
    if (el.readOnly || aria("aria-readonly") === "true") state.readonly = true;
    if (aria("aria-invalid") === "true") state.invalid = true;
    if (aria("aria-busy") === "true") state.busy = true;
    return state;
  }

  function disabledReason(el) {
    const text = [
      el.getAttribute && el.getAttribute("data-disabled-reason"),
      el.getAttribute && el.getAttribute("aria-description"),
      el.getAttribute && el.getAttribute("title"),
    ].map(normalizeText).find(Boolean);
    if (text) return clip(text, 100);
    const described = normalizeText(el.getAttribute && el.getAttribute("aria-describedby"));
    if (described) {
      const target = document.getElementById(described.split(/\s+/)[0]);
      if (target) return clip(textFor(target), 100);
    }
    return "";
  }

  function isFileInput(el, role) {
    return el.tagName === "INPUT" && String(el.type || "").toLowerCase() === "file";
  }

  function isActionable(el, role) {
    if (el.matches && el.matches("[data-qb-actionable]")) return true;
    if (role && ACTION_ROLES.has(role)) return true;
    if (pageInfo.actionables.some((selector) => {
      try { return el.matches(selector); } catch (_) { return false; }
    })) return true;
    return Boolean(el.matches && el.matches("[tabindex]:not([tabindex='-1'])") && !STRUCTURAL_ROLES.has(role));
  }

  // ---------------------------------------------------------------- 语义树

  function directText(el) {
    let text = "";
    for (const child of Array.from(el.childNodes || [])) {
      if (child.nodeType === 3) text += child.nodeValue || "";
    }
    return normalizeText(text);
  }

  function isLeafControl(el) {
    return Boolean(el.matches && el.matches(
      "button, a[href], summary, input, select, textarea, [role='button'], [role='link'], [role='menuitem'], [role='tab'], [role='option']",
    ));
  }

  function buildTree(roots) {
    const stats = { nodes: 0, actions: 0, truncated: false, omitted: 0 };
    const tree = [];
    const seen = new Set();
    refElements = new Map();

    function walk(el, depth) {
      if (!el || seen.has(el) || stats.nodes >= MAX_NODES) {
        if (stats.nodes >= MAX_NODES) stats.truncated = true;
        return [];
      }
      seen.add(el);
      if (isSkipped(el) || !isVisible(el)) return [];
      const role = roleFor(el);
      const actionable = isActionable(el, role);
      const secretElement = isSecretElement(el, role);
      let name = accessibleName(el, role);
      const allText = secretElement ? "" : clip(textFor(el), MAX_TEXT);
      const ownText = secretElement ? "" : clip(directText(el) || allText, MAX_TEXT);
      if (!name && actionable) name = clip(allText, 100);
      if (secretElement && !name) name = "已隐藏的密钥";

      const children = [];
      if (depth < 30 && !isLeafControl(el)) {
        for (const child of Array.from(el.children || [])) children.push(...walk(child, depth + 1));
      }

      const isTextRole = role === "paragraph" || role === "text" || role === "heading"
        || role === "cell" || role === "listitem" || role === "status" || role === "alert" || role === "option";
      const structural = Boolean(role && STRUCTURAL_ROLES.has(role)
        && (name || role === "dialog" || role === "img" || role === "image" || role === "canvas" || role === "iframe"));
      const bareText = !role && !actionable && !secretElement && !children.length && allText.length >= 2;
      const keep = actionable || structural || secretElement || (isTextRole && (ownText || children.length)) || bareText;
      if (!keep) return children;

      const node = { role: role || "text" };
      if (actionable) node.actionable = true;
      if (name) node.name = name;
      if (secretElement) node.text = "••••";
      else if (!name && (role === "paragraph" || role === "text" || bareText) && allText) node.text = allText;
      else if (ownText && ownText !== name) node.text = ownText;
      if (secretElement) node.secret = true;
      const value = valueFor(el, role, secretElement);
      if (value) node.value = value;
      if (el.tagName === "INPUT" && el.type) node.input_type = clip(el.type, 30);
      if (isFileInput(el, role)) {
        node.actionable = false;
        node.hint = "会打开系统文件选择框，AI 不能代替选择";
      }
      const hint = hintFor(el, name);
      if (hint) node.hint = hint;
      const state = stateFor(el, role);
      if (Object.keys(state).length) node.state = state;
      if (isProtected(el)) node.protected = true;
      if (isHumanOnly(el, name)) node.human_only = true;
      const options = optionsFor(el, role);
      if (options.length) node.options = options;
      if (actionable) {
        try {
          const rect = el.getBoundingClientRect();
          node.bounds = [
            Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height),
          ];
          if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) node.offscreen = true;
        } catch (_) { /* ignore */ }
        stats.actions += 1;
      }
      if (state.disabled) {
        const reason = disabledReason(el);
        if (reason) node.disabled_reason = reason;
      }
      // 纯文本叶子不重复挂子节点；容器保留子节点。
      if (children.length && !(isTextRole && !actionable && !name && !children.some((child) => child.actionable))) {
        node.children = children;
      }
      node.ref = "e" + (stats.nodes + 1);
      stats.nodes += 1;
      refElements.set(node.ref, el);
      return [node];
    }

    for (const element of roots) tree.push(...walk(element, 0));
    return { tree, stats };
  }

  function collectHidden() {
    const hidden = [];
    const seen = new Set();
    const nodes = document.querySelectorAll(INPUT_SELECTOR);
    for (const el of nodes) {
      if (hidden.length >= 12 || seen.has(el)) continue;
      seen.add(el);
      if (isSkipped(el) || isVisible(el)) continue;
      if (el.closest("#settingsHome") && location.pathname !== "/settings") continue;
      if (el.closest("dialog:not([open]), [popover]:not(:popover-open)")) continue;
      const role = roleFor(el);
      const actionable = isActionable(el, role);
      if (!actionable && !role) continue;
      if (el.tagName === "INPUT" && String(el.type || "").toLowerCase() === "hidden") continue;
      const name = accessibleName(el, role);
      if (!name && !el.id) continue;
      hidden.push({
        ref: "h" + (hidden.length + 1),
        role: role || "node",
        name: name || el.id,
        reason: hiddenReason(el),
      });
    }
    return hidden;
  }

  function collectRoots() {
    const dialogs = Array.from(document.querySelectorAll("dialog[open]"));
    const popovers = Array.from(document.querySelectorAll("[popover]:popover-open"))
      .filter((el) => !el.matches(".toast") && !el.closest("[data-qb-agent-ui]"));
    if (dialogs.length) {
      const roots = [...dialogs];
      for (const popover of popovers) {
        if (!roots.some((rootItem) => rootItem.contains(popover))) roots.push(popover);
      }
      return roots;
    }
    return [document.body];
  }

  function refForElement(el) {
    for (const [ref, element] of refElements.entries()) {
      if (element === el) return ref;
    }
    return "";
  }

  function dialogInfo(el, index) {
    const role = roleFor(el);
    const title = accessibleName(el, role) || normalizeText(el.getAttribute("aria-label")) || "未命名弹窗";
    const dirty = Boolean(
      el.matches("[data-qb-dirty='true'], .dirty") || el.querySelector("[data-qb-dirty='true'], .dirty"),
    );
    return {
      ref: refForElement(el) || "d" + (index + 1),
      title: clip(title, 80),
      modal: el.tagName === "DIALOG" && typeof el.matches === "function" && el.matches(":modal"),
      dirty,
    };
  }

  function collectDialogs() {
    const items = [];
    for (const el of document.querySelectorAll("dialog[open]")) items.push(dialogInfo(el, items.length));
    for (const el of document.querySelectorAll("[popover]:popover-open")) {
      if (el.matches(".toast") || el.closest("[data-qb-agent-ui]")) continue;
      if (el.closest("dialog[open]")) continue;
      items.push(dialogInfo(el, items.length));
    }
    return items.slice(0, 4);
  }

  function focusInfo() {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) return null;
    let ref = "";
    for (const [key, element] of refElements.entries()) {
      if (element === active) { ref = key; break; }
    }
    return {
      ref,
      role: roleFor(active) || "node",
      name: accessibleName(active, roleFor(active)),
    };
  }

  // ---------------------------------------------------------------- 提示、错误、最近操作

  function pushNotice(text, kind = "info") {
    const value = clip(text, 180);
    if (!value) return;
    notices.push({ kind, text: value, at: nowText() });
    if (notices.length > MAX_NOTICES) notices = notices.slice(-MAX_NOTICES);
    scheduleRefresh(200);
  }

  function pushError(kind, text, extra = "") {
    const value = clip(text, 300);
    if (!value) return;
    const last = errors[errors.length - 1];
    if (last && last.text === value && last.kind === kind) return;
    errors.push({ kind, text: value, at: nowText(), extra: clip(extra, 120) });
    if (errors.length > MAX_ERRORS) errors = errors.slice(-MAX_ERRORS);
    scheduleRefresh(300);
  }

  function recordEvent(event) {
    if (!event || !event.action) return;
    recent.push({ ...event, at: event.at || nowText() });
    if (recent.length > MAX_RECENT) recent = recent.slice(-MAX_RECENT);
    scheduleRefresh(300);
  }

  function elementLabel(el) {
    if (!el || !el.tagName) return "";
    const role = roleFor(el) || "node";
    const name = accessibleName(el, role);
    return clip(name || el.id || role, 80);
  }

  function collectNotices() {
    const found = [];
    const seen = new Set();
    const add = (item) => {
      if (!item || !item.text) return;
      const key = item.kind + "|" + item.text;
      if (seen.has(key)) return;
      seen.add(key);
      found.push(item);
    };
    for (const item of notices.slice(-6)) add(item);
    const selector = "[role='alert'], [role='status'], .toast, .notice, .error";
    for (const el of document.querySelectorAll(selector)) {
      if (el.closest("[data-qb-agent-ui]") || !isVisible(el)) continue;
      const text = clip(textFor(el), 180);
      if (!text) continue;
      const kind = el.matches(".error, [role='alert']") ? "error" : el.matches(".success") ? "success" : "info";
      add({ kind, text, at: nowText() });
    }
    return found.slice(-8);
  }

  // ---------------------------------------------------------------- 页面上下文

  function contextFromPage() {
    let described = {};
    if (pageInfo.describe) {
      try {
        described = pageInfo.describe() || {};
      } catch (error) {
        pushError("context", "页面上下文读取失败：" + (error && error.message ? error.message : error));
      }
    }
    const merged = { ...described, ...extraContext };
    return cleanContext(merged);
  }

  function cleanContext(value, depth = 0) {
    if (depth > 3) return "…";
    if (value == null) return "";
    if (typeof value === "string") return clip(value, 180);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (Array.isArray(value)) return value.slice(0, 12).map((item) => cleanContext(item, depth + 1));
    if (typeof value === "object") {
      const result = {};
      let count = 0;
      for (const [key, child] of Object.entries(value)) {
        if (count >= 24) break;
        if (SECRET_RE.test(key)) { result[key] = "••••"; count += 1; continue; }
        result[key] = cleanContext(child, depth + 1);
        count += 1;
      }
      return result;
    }
    return clip(value, 80);
  }

  // ---------------------------------------------------------------- 快照

  function buildSnapshot() {
    const started = typeof performance !== "undefined" ? performance.now() : 0;
    revision += 1;
    const { tree, stats } = buildTree(collectRoots());
    const viewport = {
      w: root.innerWidth || 0,
      h: root.innerHeight || 0,
      outer_w: root.outerWidth || 0,
      outer_h: root.outerHeight || 0,
      dpr: root.devicePixelRatio || 1,
      zoom: safe(() => Number(document.documentElement.style.zoom) || 1, 1),
      scale: safe(() => (root.visualViewport && root.visualViewport.scale) || 1, 1),
    };
    const snapshot = {
      schema: SCHEMA,
      bridge_version: VERSION,
      revision,
      generated_at: new Date().toISOString(),
      page: {
        tab_id: tabId,
        url: location.pathname + location.search + location.hash,
        title: document.title,
        kind: pageKind(),
        ready: document.readyState === "complete",
        viewport,
        visibility: document.visibilityState,
        focused: safe(() => document.hasFocus(), false),
      },
      context: contextFromPage(),
      dialogs: collectDialogs(),
      focus: focusInfo(),
      notices: collectNotices(),
      errors: errors.slice(-MAX_ERRORS),
      recent: recent.slice(-MAX_RECENT),
      hidden: collectHidden(),
      tree,
      stats: {
        ...stats,
        build_ms: Math.round((typeof performance !== "undefined" ? performance.now() : 0) - started),
      },
    };
    lastSnapshot = snapshot;
    return snapshot;
  }

  async function pushSnapshot(reason = "") {
    if (!registered) return;
    if (pushing) { pushAgain = true; return; }
    pushing = true;
    try {
      const snapshot = buildSnapshot();
      const response = await postJSON("/api/ui/page/state", {
        tab_id: tabId,
        revision: snapshot.revision,
        snapshot,
      });
      if (response.status === 413) {
        // 页面太大时退化成摘要：只保留可操作项和结构，正文截短。
        const lite = buildSnapshot();
        lite.tree = trimTree(lite.tree, 320);
        lite.stats = { ...lite.stats, truncated: true, nodes: countTree(lite.tree) };
        await postJSON("/api/ui/page/state", { tab_id: tabId, revision: lite.revision, snapshot: lite });
      } else if (response.status === 409) {
        registered = false;
        scheduleRegister(300);
      }
      lastPushedAt = Date.now();
    } catch (_) {
      // 服务重启/页面切换时失败很正常；下一次轮询会重新注册。
    } finally {
      pushing = false;
      if (pushAgain) { pushAgain = false; scheduleRefresh(100); }
    }
  }

  function trimTree(nodes, limit) {
    let remaining = limit;
    function walk(list) {
      const result = [];
      for (const node of list || []) {
        if (remaining <= 0) break;
        remaining -= 1;
        const copy = { ...node };
        if (copy.text) copy.text = clip(copy.text, 80);
        if (copy.children) copy.children = walk(copy.children);
        result.push(copy);
      }
      return result;
    }
    return walk(nodes);
  }

  function countTree(nodes) {
    let count = 0;
    const walk = (list) => {
      for (const node of list || []) {
        count += 1;
        if (node.children) walk(node.children);
      }
    };
    walk(nodes);
    return count;
  }

  function trimSnapshot(snapshot) {
    const lite = { ...snapshot };
    lite.tree = trimTree(snapshot.tree, 320);
    lite.hidden = (snapshot.hidden || []).slice(0, 6);
    lite.recent = (snapshot.recent || []).slice(-6);
    lite.stats = {
      ...(snapshot.stats || {}),
      nodes: countTree(lite.tree),
      truncated: true,
      omitted: Math.max(0, Number(snapshot.stats && snapshot.stats.nodes) - countTree(lite.tree)),
    };
    return lite;
  }

  function scheduleRefresh(delay = 350) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      if (!registered) return;
      if (!lastSnapshot || isWatching() || Date.now() - lastPushedAt > 1000) {
        void pushSnapshot("timer");
      }
    }, Math.max(0, delay));
  }

  // ---------------------------------------------------------------- 监听

  function startObserver() {
    if (observer || typeof MutationObserver !== "function" || !document.body) return;
    observer = new MutationObserver(() => scheduleRefresh(450));
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "open", "hidden", "disabled", "aria-expanded", "aria-selected", "aria-busy", "value"],
    });
    if (observerTimer) clearInterval(observerTimer);
    observerTimer = setInterval(() => {
      if (!isWatching()) stopObserver();
    }, 5000);
  }

  function stopObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (observerTimer) {
      clearInterval(observerTimer);
      observerTimer = 0;
    }
  }

  function updateWatch(secondsRemaining) {
    const until = Date.now() + Math.max(0, Number(secondsRemaining) || 0) * 1000;
    if (until > watcherUntil) watcherUntil = until;
    if (isWatching()) startObserver();
  }

  function bindInstrumentation() {
    document.addEventListener("click", (event) => {
      try {
        if (event.target?.closest?.("[data-qb-agent-ui]")) return;
        const target = event.target && event.target.closest
          ? event.target.closest("button, a, [role], [data-qb-actionable], summary, label")
          : null;
        if (!target) return;
        recordEvent({ action: "click", target: elementLabel(target) });
      } catch (_) { /* ignore */ }
    }, true);

    document.addEventListener("input", (event) => {
      try {
        if (event.target?.closest?.("[data-qb-agent-ui]")) return;
        const el = event.target;
        if (!el || !el.tagName) return;
        const target = elementLabel(el);
        const key = target + "|" + String(el.id || el.name || "");
        const now = Date.now();
        const length = String(el.value || "").length;
        if (lastInputKey === key && now - lastInputAt < 800 && recent.length) {
          const last = recent[recent.length - 1];
          if (last && last.action === "input" && last.target === target) {
            last.length = length;
            last.at = nowText();
            lastInputAt = now;
            return;
          }
        }
        lastInputKey = key;
        lastInputAt = now;
        recordEvent({ action: "input", target, length });
      } catch (_) { /* ignore */ }
    }, true);

    document.addEventListener("change", (event) => {
      try {
        if (event.target?.closest?.("[data-qb-agent-ui]")) return;
        const el = event.target;
        if (!el || !el.tagName || el.tagName === "INPUT") return;
        recordEvent({ action: "change", target: elementLabel(el) });
      } catch (_) { /* ignore */ }
    }, true);

    document.addEventListener("keydown", (event) => {
      try {
        if (event.target?.closest?.("[data-qb-agent-ui]")) return;
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) return;
        recordEvent({
          action: "key",
          target: [event.ctrlKey ? "Ctrl" : "", event.metaKey ? "Meta" : "", event.altKey ? "Alt" : "", event.key]
            .filter(Boolean).join("+"),
        });
      } catch (_) { /* ignore */ }
    }, true);

    document.addEventListener("toggle", (event) => {
      try {
        const el = event.target;
        if (!el || !el.matches || el.closest?.("[data-qb-agent-ui]")) return;
        if (el.matches("dialog")) {
          recordEvent({ action: event.newState === "open" ? "dialog-open" : "dialog-close", target: elementLabel(el) });
        } else if (el.matches(".toast")) {
          if (event.newState === "open") {
            const kind = el.classList.contains("error") ? "error" : el.classList.contains("success") ? "success" : "info";
            pushNotice(textFor(el), kind);
          }
          recordEvent({ action: event.newState === "open" ? "toast" : "toast-close", target: clip(textFor(el), 80) });
        } else if (el.matches("[popover]")) {
          recordEvent({ action: event.newState === "open" ? "menu-open" : "menu-close", target: elementLabel(el) });
        }
      } catch (_) { /* ignore */ }
    }, true);

    document.addEventListener("visibilitychange", () => scheduleRefresh(200));
    root.addEventListener("hashchange", () => recordEvent({ action: "navigate", target: location.hash }));
    root.addEventListener("popstate", () => recordEvent({ action: "navigate", target: location.pathname }));
    root.addEventListener("pagehide", () => {
      try {
        void postJSON("/api/ui/page/leave", { tab_id: tabId }, { keepalive: true });
      } catch (_) { /* ignore */ }
    });

    const originalConsoleError = root.console && root.console.error;
    if (root.console && typeof originalConsoleError === "function") {
      root.console.error = function (...args) {
        try {
          pushError("console", args.map((item) => String(item)).join(" "));
        } catch (_) { /* ignore */ }
        return originalConsoleError.apply(this, args);
      };
    }
    root.addEventListener("error", (event) => {
      const where = event && event.filename ? `${event.filename}:${event.lineno || 0}` : "";
      pushError("error", (event && event.message) || "页面脚本错误", where);
    });
    root.addEventListener("unhandledrejection", (event) => {
      const reason = event && event.reason;
      pushError("promise", reason && reason.message ? reason.message : String(reason || "未处理的 Promise 错误"));
    });

    const originalFetch = root.fetch;
    if (typeof originalFetch === "function") {
      root.fetch = function (input, init) {
        const started = Date.now();
        const url = typeof input === "string" ? input : String((input && input.url) || "");
        const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
        const isBridge = url.includes("/api/ui/");
        return originalFetch.apply(this, arguments).then((response) => {
          if (!isBridge) {
            const ms = Date.now() - started;
            const shouldLog = !response.ok || method !== "GET" || ms > 1500;
            if (shouldLog) {
              recordEvent({
                action: "fetch", method, path: url.split("?")[0].slice(0, 120),
                status: response.status, ms,
              });
            }
          }
          return response;
        }).catch((error) => {
          if (!isBridge) {
            recordEvent({ action: "fetch", method, path: url.split("?")[0].slice(0, 120), status: 0, ms: Date.now() - started });
          }
          throw error;
        });
      };
    }
  }

  // ---------------------------------------------------------------- 与 Django 通信

  function scheduleRegister(delay = 1000) {
    if (bridgeUnavailable) return;
    setTimeout(() => { void register(); }, Math.max(100, delay));
  }

  async function register() {
    if (registering || bridgeUnavailable) return;
    registering = true;
    try {
      const response = await postJSON("/api/ui/page/register", {
        tab_id: tabId,
        bridge_version: VERSION,
        url: location.pathname + location.search + location.hash,
        title: document.title,
        kind: pageKind(),
        ready: document.readyState === "complete",
        viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 },
      });
      if (response.status === 403) {
        // 403 = 这页不准用界面桥（局域网设备打开 /library 时服务端答 local_only）。
        // 重试也不会变，停掉注册。
        bridgeUnavailable = true;
        return;
      }
      if (!response.ok) throw new Error("register " + response.status);
      registered = true;
      pollDelay = 50;
      scheduleRefresh(50);
      void poll();
    } catch (_) {
      registered = false;
      scheduleRegister(Math.min(10000, 800 + Math.random() * 1200));
    } finally {
      registering = false;
    }
  }

  async function poll() {
    if (pollTimer) clearTimeout(pollTimer);
    if (!registered) return;
    pollAbort = new AbortController();
    try {
      const url = "/api/ui/page/poll?tab_id=" + encodeURIComponent(tabId) + "&wait=" + POLL_WAIT_SECONDS;
      const response = await fetch(url, {
        headers: { "X-QB-Request": "1" },
        signal: pollAbort.signal,
        cache: "no-store",
      });
      if (response.status === 409) {
        registered = false;
        scheduleRegister(300);
        return;
      }
      if (!response.ok) throw new Error("poll " + response.status);
      const data = await response.json();
      updateWatch(data.watch_until || 0);
      handlePresence(data.presence);
      for (const command of data.commands || []) await runCommand(command);
      pollDelay = 50;
      pollTimer = setTimeout(() => { void poll(); }, 50);
    } catch (error) {
      if (error && error.name === "AbortError") {
        if (registered) pollTimer = setTimeout(() => { void poll(); }, 1000);
        return;
      }
      pollDelay = Math.min(10000, Math.max(1000, pollDelay * 2));
      pollTimer = setTimeout(() => { void poll(); }, pollDelay);
    }
  }

  async function runCommand(command) {
    const result = { tab_id: tabId, command_id: command.command_id, ok: true };
    try {
      if (command.action === "watch") {
        updateWatch((command.payload && command.payload.seconds) || 120);
      } else if (command.action === "snapshot" || command.action === "state") {
        const snapshot = buildSnapshot();
        result.snapshot = snapshot;
        result.revision = snapshot.revision;
        lastPushedAt = Date.now();
        updateWatch(120);
      } else {
        result.ok = false;
        result.error = "不支持的界面命令：" + command.action;
      }
    } catch (error) {
      result.ok = false;
      result.error = error && error.message ? error.message : String(error);
    }
    try {
      let response = await postJSON("/api/ui/page/result", result);
      if (response.status === 413 && result.snapshot) {
        result.snapshot = trimSnapshot(result.snapshot);
        result.revision = result.snapshot.revision;
        response = await postJSON("/api/ui/page/result", result);
      }
    } catch (_) { /* 下一轮会重试 */ }
  }

  // ---------------------------------------------------------------- 启动

  function boot() {
    if (booted || typeof document === "undefined") return;
    booted = true;
    tabId = makeId();
    bindInstrumentation();
    const start = () => { void register(); };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
    setInterval(() => {
      if (!isWatching()) stopObserver();
    }, 15000);
  }

  const api = {
    version: VERSION,
    schema: SCHEMA,
    registerPage(info) {
      if (info && typeof info === "object") {
        pageInfo = {
          kind: info.kind || pageInfo.kind,
          describe: typeof info.describe === "function" ? info.describe : pageInfo.describe,
          actionables: Array.isArray(info.actionables) ? info.actionables : pageInfo.actionables,
        };
        scheduleRefresh(80);
      }
    },
    setContext(next) {
      if (next && typeof next === "object") {
        extraContext = { ...extraContext, ...next };
        scheduleRefresh(250);
      }
    },
    refresh(delay = 350) { scheduleRefresh(delay); },
    notice(text, kind = "info") { pushNotice(text, kind); },
    // 只给调试/测试用：不发送，只生成当前快照。
    snapshot() { return buildSnapshot(); },
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      normalizeText,
      clip,
      roleFor,
      isVisible,
      isSecretElement,
      isHumanOnlyName: (name) => HUMAN_ONLY_RE.test(normalizeText(name)),
      ACCESSIBLE_ROLES: ACTION_ROLES,
    };
  }
  if (root) root.QBUi = api;
  if (typeof document !== "undefined") boot();
})(typeof window !== "undefined" ? window : globalThis);
