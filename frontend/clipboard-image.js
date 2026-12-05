/*
 * 读取剪贴板里的截图。
 *
 * 浏览器剪贴板 API 能读就直接读；WebView2 没有授权时，改问桌面窗口自己的
 * 只读接口（app_window._OwnWindowApi.read_clipboard_image）。两条路都只
 * 在用户点「粘贴截图」时走，不在页面加载或后台轮询时碰剪贴板。
 */
const QBClipboardImage = (function () {
  "use strict";

  const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];

  function pad2(value) {
    return String(value).padStart(2, "0");
  }

  function stamp(now) {
    return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`
      + `-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  }

  function extensionFor(type) {
    const text = String(type || "").toLowerCase();
    if (text.includes("jpeg") || text.includes("jpg")) return "jpg";
    if (text.includes("webp")) return "webp";
    return "png";
  }

  function screenshotName(now, sequence, type) {
    const base = `剪贴板截图-${stamp(now || new Date())}`;
    return `${base}${sequence > 1 ? `-${sequence}` : ""}.${extensionFor(type)}`;
  }

  function makeFile(blob, name, type) {
    const FileCtor = globalThis.File;
    if (typeof FileCtor !== "function") return null;
    const finalType = type || blob?.type || "image/png";
    return new FileCtor([blob], name, { type: finalType, lastModified: Date.now() });
  }

  async function readBrowserClipboard() {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard || typeof clipboard.read !== "function") {
      return { files: [], reason: "unsupported" };
    }
    let items;
    try {
      items = await clipboard.read();
    } catch {
      return { files: [], reason: "denied" };
    }
    const now = new Date();
    const files = [];
    for (const item of items || []) {
      const type = (item?.types || []).find((candidate) => IMAGE_TYPES.includes(String(candidate).toLowerCase()));
      if (!type) continue;
      try {
        const blob = await item.getType(type);
        const file = makeFile(blob, screenshotName(now, files.length + 1, type), type);
        if (file) files.push(file);
      } catch {
        /* 这一项读不出来，继续看下一项 */
      }
    }
    return { files, reason: files.length ? "ok" : "empty" };
  }

  async function readDesktopClipboard() {
    const api = globalThis.pywebview?.api;
    if (!api || typeof api.read_clipboard_image !== "function") {
      return { files: [], reason: "unsupported" };
    }
    let result;
    try {
      result = await api.read_clipboard_image();
    } catch {
      return { files: [], reason: "error" };
    }
    if (!result?.ok || !result.data_url) {
      return { files: [], reason: result?.empty ? "empty" : "error" };
    }
    try {
      const response = await fetch(result.data_url);
      const blob = await response.blob();
      const type = blob.type || "image/png";
      const file = makeFile(blob, result.name || screenshotName(new Date(), 1, type), type);
      return file ? { files: [file], reason: "ok" } : { files: [], reason: "error" };
    } catch {
      return { files: [], reason: "error" };
    }
  }

  async function read() {
    // 桌面窗口自己有只读接口时先走它：不触发浏览器的剪贴板权限弹窗。
    const hasDesktop = Boolean(globalThis.pywebview?.api?.read_clipboard_image);
    if (hasDesktop) {
      const desktop = await readDesktopClipboard();
      if (desktop.files.length || desktop.reason === "empty") return desktop;
    }
    const browser = await readBrowserClipboard();
    if (browser.files.length || browser.reason !== "unsupported") return browser;
    if (hasDesktop) return readDesktopClipboard();
    return browser;
  }

  return { read, screenshotName, extensionFor };
})();

// 经典脚本各文件共享全局词法环境；同时挂到 globalThis，方便 app.js 按名字检查。
globalThis.QBClipboardImage = QBClipboardImage;
if (typeof module !== "undefined" && module.exports) module.exports = QBClipboardImage;
