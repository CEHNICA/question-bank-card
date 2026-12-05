"use strict";

const assert = require("node:assert/strict");
const ClipboardImage = require("./clipboard-image.js");

class FakeFile {
  constructor(parts, name, options = {}) {
    this.parts = parts;
    this.name = name;
    this.type = options.type || "";
    this.lastModified = options.lastModified || 0;
    this.size = parts.reduce((total, part) => total + (part.size || 0), 0);
  }
}

(async () => {
  const RealFile = globalThis.File;
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const realPywebview = globalThis.pywebview;
  globalThis.File = FakeFile;

  try {
    // 浏览器 Clipboard API 可用：一张截图变成带时间名称的普通 File。
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          read: async () => [{
            types: ["text/plain", "image/png"],
            getType: async (type) => ({ type, size: 128, kind: "image" })
          }]
        }
      }
    });
    delete globalThis.pywebview;
    const browser = await ClipboardImage.read();
    assert.equal(browser.reason, "ok");
    assert.equal(browser.files.length, 1);
    assert.match(browser.files[0].name, /^剪贴板截图-\d{8}-\d{6}\.png$/);
    assert.equal(browser.files[0].type, "image/png");

    // 浏览器拒绝或没有 API 时，桌面窗口的只读接口兜底。
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { read: async () => { throw new Error("denied"); } } }
    });
    globalThis.pywebview = {
      api: {
        read_clipboard_image: async () => ({
          ok: true,
          data_url: "data:image/png;base64,iVBORw0KGgo=",
          name: "剪贴板截图-桌面.png"
        })
      }
    };
    const desktop = await ClipboardImage.read();
    assert.equal(desktop.reason, "ok");
    assert.equal(desktop.files.length, 1);
    assert.equal(desktop.files[0].name, "剪贴板截图-桌面.png");

    // 两边都没有图：明确告诉调用方是“空”，不是“出错”。
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { read: async () => [] } }
    });
    delete globalThis.pywebview;
    assert.deepEqual(await ClipboardImage.read(), { files: [], reason: "empty" });

    // 没有浏览器剪贴板权限、桌面接口也没有图时，仍按“空”处理。
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { read: async () => { throw new Error("denied"); } } }
    });
    globalThis.pywebview = { api: { read_clipboard_image: async () => ({ ok: false, empty: true }) } };
    assert.deepEqual(await ClipboardImage.read(), { files: [], reason: "empty" });

    assert.equal(
      ClipboardImage.screenshotName(new Date(2026, 11, 5, 9, 8, 7), 2, "image/jpeg"),
      "剪贴板截图-20261205-090807-2.jpg"
    );

    console.log("clipboard image reader: OK");
  } finally {
    globalThis.File = RealFile;
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
    else delete globalThis.navigator;
    if (realPywebview === undefined) delete globalThis.pywebview;
    else globalThis.pywebview = realPywebview;
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
