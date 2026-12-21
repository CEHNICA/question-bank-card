(() => {
  "use strict";
  // 设置 → 局域网访问：开关、地址与二维码、配对码倒计时、已配对设备。
  // 接口都只认本机回环 + X-QB-Request + JSON；手机 / 平板使用独立的学习界面。
  const API = "/api/lan";
  const POLL_MS = 20000;
  const TICK_MS = 1000;

  let host = null;
  let current = null;
  let busy = false;
  let readFailed = false;
  let message = "";
  let messageKind = "info";
  let expiresAt = 0;
  let rotateRetryAt = 0;
  let timersStarted = false;

  const $ = (id) => document.getElementById(id);

  const TEMPLATE = `<section class="settings-section lan-access" aria-labelledby="lanAccessTitle">
    <div class="lan-access-head">
      <div class="lan-access-copy">
        <h3 id="lanAccessTitle">局域网访问</h3>
        <p class="settings-description">手机和平板可按文件夹查题、拍照录题。平板还可手写和使用伴学助手。请按需开启下方权限。</p>
      </div>
      <label class="lan-switch" for="lanAccessToggle">
        <input id="lanAccessToggle" type="checkbox" role="switch" disabled>
        <span class="lan-switch-track" aria-hidden="true"></span>
        <span id="lanAccessToggleText" class="lan-switch-text">未开启</span>
      </label>
    </div>
    <p id="lanAccessState" class="lan-access-state" role="status" aria-live="polite">正在读取…</p>
    <p id="lanAccessMessage" class="lan-access-message" role="status" aria-live="polite" hidden></p>
    <div id="lanAccessRetryRow" class="settings-form-actions" hidden>
      <button id="lanAccessRetry" type="button" class="button">重试读取</button>
    </div>
    <div id="lanWhiteboardWriteRow" class="lan-sub-setting" hidden>
      <div class="lan-sub-setting-copy">
        <strong>允许平板保存手写白板</strong>
        <p id="lanWhiteboardWriteHint" class="settings-footnote">当前为只读查看模式；开启后，已配对的平板可手动将草稿另存为电脑新页（电脑端已有白板受保护不可覆盖，删除仅限电脑端）。</p>
      </div>
      <label class="lan-switch" for="lanWhiteboardWriteToggle">
        <input id="lanWhiteboardWriteToggle" type="checkbox" role="switch" disabled>
        <span class="lan-switch-track" aria-hidden="true"></span>
        <span id="lanWhiteboardWriteText" class="lan-switch-text">只读</span>
      </label>
    </div>
    <div id="lanPhotoRow" class="lan-sub-setting" hidden>
      <div class="lan-sub-setting-copy"><strong>拍照录题</strong>
        <p class="settings-footnote">允许已配对的手机和平板上传单张照片到电脑录入列表。只创建手工框题任务，不自动识别或发布。关闭局域网后需重新允许。</p>
      </div>
      <label class="lan-switch" for="lanPhotoToggle">
        <input id="lanPhotoToggle" type="checkbox" role="switch">
        <span class="lan-switch-track" aria-hidden="true"></span><span id="lanPhotoText" class="lan-switch-text">关闭</span>
      </label>
    </div>
    <div id="lanTutorRow" class="lan-sub-setting" hidden>
      <div class="lan-sub-setting-copy"><strong>伴学助手</strong>
        <p class="settings-footnote">允许已配对的平板使用伴学模型提问，消耗电脑端模型额度。发送题干、选项、同题近期对话、提问和主动附上的笔迹。关闭局域网后需重新授权。</p>
      </div>
      <label class="lan-switch" for="lanTutorToggle">
        <input id="lanTutorToggle" type="checkbox" role="switch">
        <span class="lan-switch-track" aria-hidden="true"></span><span id="lanTutorText" class="lan-switch-text">关闭</span>
      </label>
    </div>
    <div id="lanAccessPairing" class="lan-access-pairing" hidden>
      <h4>用手机扫码配对</h4>
      <p class="settings-footnote">手机相机扫码会直接打开配对页并填好配对码；也可以让手机连同一个 Wi-Fi，在浏览器里输入下面的地址。</p>
      <div id="lanAccessAddresses" class="lan-access-addresses"></div>
      <div class="lan-access-code-row">
        <div class="lan-access-code-box">
          <span class="lan-access-code-label">配对码</span>
          <strong id="lanAccessCode" class="lan-access-code">——————</strong>
          <span id="lanAccessCountdown" class="lan-access-countdown"></span>
        </div>
        <div class="lan-access-code-actions">
          <button id="lanAccessRefreshCode" type="button" class="button">换一个配对码</button>
          <button id="lanAccessReload" type="button" class="button quiet">刷新地址</button>
        </div>
      </div>
      <p id="lanAccessAttempts" class="settings-footnote"></p>
    </div>
    <div id="lanAccessDevicesBlock" class="lan-access-devices-block" hidden>
      <div class="lan-access-devices-head">
        <h4>已配对的设备</h4>
        <span id="lanAccessDeviceCount" class="settings-footnote"></span>
      </div>
      <p id="lanAccessDevicesPaused" class="settings-footnote" hidden>局域网访问现在是关闭的：下面这些设备暂时进不来，重新开启后不用重新配对。</p>
      <p id="lanAccessDevicesEmpty" class="settings-footnote" hidden>还没有设备配对。手机扫码并输入配对码后，这里会出现它的名字。</p>
      <ul id="lanAccessDevices" class="lan-access-devices"></ul>
    </div>
    <details class="lan-access-help">
      <summary>能做什么、不能做什么</summary>
      <ul class="lan-access-rules">
        <li><strong>移动端：</strong>手机和平板可以按文件夹查题、拍照录题，平板还可以手写、查看电脑白板。开启手写协作后，平板可手动将草稿保存为电脑新页。启用白板伴学插件并单独授权后，平板还可向老师提问。</li>
        <li><strong>受保护：</strong>电脑端及其他设备已有的白板不能被覆盖修改；删除已有白板一律仅限在电脑端操作。</li>
        <li><strong>不能碰：</strong>设置、API 密钥、备份迁移、更新、剪贴板、电脑端伴学记录、思考档案、工作记忆、预思考答案与「存为解析配图」这些本机数据与功能，局域网设备一律进不来，也不会随白板响应传出。</li>
        <li><strong>共享范围与风险：</strong>请仅在可信的家庭或教室 Wi-Fi（或个人 Tailscale 网络）下开启；设备凭据存在手机浏览器里，电脑上只留 SHA-256 摘要。不用时及时在下方「移除」设备或关闭开关，监听端口会立即关闭且对方立即失去访问权限。</li>
        <li><strong>手机打不开时：</strong>先确认手机和电脑连的是同一个 Wi-Fi；Windows 第一次开启局域网访问时防火墙可能会弹窗，请点「允许」（或放行 Python 在「专用网络」上的访问）。</li>
      </ul>
    </details>
  </section>`;

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  }

  function formatCode(code) {
    const digits = String(code || "").replace(/\D/g, "").slice(0, 6);
    return digits.length === 6 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits || "——————";
  }

  function formatClock(seconds) {
    const total = Math.max(0, Math.ceil(Number(seconds) || 0));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  function formatStamp(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function accept(body) {
    if (!body || typeof body !== "object" || typeof body.enabled !== "boolean" ||
        !Array.isArray(body.devices) || !Array.isArray(body.addresses)) {
      throw new Error("局域网设置读取不完整，请重试。");
    }
    return body;
  }

  async function request(url, payload) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        method: payload === undefined ? "GET" : "POST",
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
        headers: { "X-QB-Request": "1", ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      let body = null;
      try { body = await response.json(); } catch { body = null; }
      if (!response.ok) {
        const error = new Error((body && body.error) || "操作没有完成，请重试。");
        error.serverRejected = true;
        throw error;
      }
      return body;
    } catch (error) {
      if (error.name === "AbortError") throw new Error("操作超时，请重试。");
      throw error;
    } finally { clearTimeout(timeout); }
  }

  function apply(body) {
    current = body;
    if (body.pairing && typeof body.pairing.remainingSeconds === "number") {
      expiresAt = Date.now() + Math.max(0, body.pairing.remainingSeconds) * 1000;
    } else {
      expiresAt = 0;
    }
  }

  function leftSeconds() {
    if (!current || !current.enabled || !current.pairing || !expiresAt) return 0;
    return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  }

  function addressHtml(entry) {
    const qr = typeof entry.qr === "string" && entry.qr.trim().startsWith("<svg") && entry.qr.includes("</svg>") ? entry.qr : "";
    const kind = entry.kind === "tailscale" ? "Tailscale 远程" : "同一 Wi-Fi";
    return `<div class="lan-address">
      ${qr ? `<div class="lan-qr" aria-hidden="true">${qr}</div>` : ""}
      <div class="lan-address-info">
        <span class="lan-address-kind">${esc(kind)}</span>
        <code class="lan-address-url">${esc(entry.url || "")}</code>
        <span class="lan-address-name">${esc(entry.name || "")}</span>
      </div>
    </div>`;
  }

  function deviceHtml(device) {
    const paired = formatStamp(device.pairedAt);
    const seen = formatStamp(device.lastSeenAt);
    const meta = [paired ? `配对 ${paired}` : "", seen ? `最近在线 ${seen}` : ""].filter(Boolean).join(" · ");
    return `<li class="lan-device">
      <div class="lan-device-main">
        <strong class="lan-device-name">${esc(device.name || "未命名设备")}</strong>
        <span class="lan-device-meta">${esc(meta)}</span>
      </div>
      <button type="button" class="button danger lan-device-remove" data-device-id="${esc(device.id || "")}"${busy ? " disabled" : ""}>移除</button>
    </li>`;
  }

  function render() {
    if (!host) return;
    const enabled = Boolean(current && current.enabled === true);
    const devices = current && Array.isArray(current.devices) ? current.devices : [];
    const candidates = enabled && Array.isArray(current.addresses) ? current.addresses : [];
    // Older servers did not report listener status. On current servers only
    // advertise the exact IP and port that successfully bound.
    const listening = current?.listening;
    const addresses = !listening ? candidates : candidates.filter((entry) =>
      listening.active && listening.addresses?.some(({ ip, port }) =>
        ip === entry.ip && entry.url === `http://${ip}${port === 80 ? "" : ":" + port}/pair`));
    const unavailable = enabled && Boolean(listening) && !addresses.length;
    const pairing = enabled && !unavailable && !readFailed ? current.pairing : null;

    const toggle = $("lanAccessToggle");
    if (toggle) {
      toggle.checked = enabled;
      toggle.disabled = busy || readFailed || !current;
    }
    const toggleText = $("lanAccessToggleText");
    if (toggleText) toggleText.textContent = enabled ? "已开启" : "未开启";

    const photo = $("lanPhotoToggle");
    if (photo) {
      $("lanPhotoRow").hidden = !enabled;
      photo.checked = !!current?.photoEnabled;
      photo.disabled = busy || readFailed || !enabled;
      $("lanPhotoText").textContent = photo.checked ? "允许" : "关闭";
    }
    const tutor = $("lanTutorToggle");
    if (tutor) {
      $("lanTutorRow").hidden = !enabled || (!current?.tutorAvailable && !current?.tutorEnabled);
      tutor.checked = !!current?.tutorEnabled;
      tutor.disabled = busy || readFailed || !enabled;
      $("lanTutorText").textContent = tutor.checked ? "允许" : "关闭";
    }
    const wbWriteEnabled = Boolean(current && current.whiteboardWriteEnabled === true);
    const wbWriteRow = $("lanWhiteboardWriteRow");
    if (wbWriteRow) wbWriteRow.hidden = !enabled;
    const wbWriteToggle = $("lanWhiteboardWriteToggle");
    if (wbWriteToggle) {
      wbWriteToggle.checked = wbWriteEnabled;
      wbWriteToggle.disabled = busy || readFailed || !enabled;
    }
    const wbWriteText = $("lanWhiteboardWriteText");
    if (wbWriteText) wbWriteText.textContent = wbWriteEnabled ? "可手写" : "只读";
    const wbWriteHint = $("lanWhiteboardWriteHint");
    if (wbWriteHint) {
      wbWriteHint.textContent = wbWriteEnabled
        ? "已允许手写协作：已配对的平板可把草稿另存为电脑新页；电脑端及其他设备已有白板仍受保护不可覆盖，删除仅限电脑端。"
        : "当前为只读查看模式；开启后，已配对的平板可手动将草稿另存为电脑新页（电脑端已有白板受保护不可覆盖，删除仅限电脑端）。";
    }

    const state = $("lanAccessState");
    if (state) {
      state.textContent = !current
        ? (readFailed ? "没能读到局域网设置。" : "正在读取局域网设置…")
        : enabled
          ? (devices.length ? `已开启 · 已配对 ${devices.length} 台设备` : "已开启 · 还没有设备配对")
          : "未开启 · 题库只在这台电脑上能看";
      if (unavailable) state.textContent = "开关已打开 · 暂时无法连接";
      state.dataset.tone = readFailed || unavailable ? "error" : enabled ? "on" : "off";
    }

    const messageNode = $("lanAccessMessage");
    if (messageNode) {
      const warning = unavailable && !readFailed && messageKind !== "error"
        ? (candidates.length
          ? "电脑还没有在局域网地址上监听。请点「重试读取」，仍无法连接时请重启题有据。"
          : "没有找到局域网地址。请连接 Wi-Fi 或网线，再点「重试读取」。")
        : "";
      messageNode.hidden = !warning && !message;
      messageNode.textContent = warning || message;
      messageNode.dataset.tone = warning ? "error" : messageKind || "info";
    }
    const retryRow = $("lanAccessRetryRow");
    if (retryRow) retryRow.hidden = !readFailed && !unavailable;

    const pairingBox = $("lanAccessPairing");
    if (pairingBox) pairingBox.hidden = !pairing;
    const addressBox = $("lanAccessAddresses");
    const codeNode = $("lanAccessCode");
    if (!pairing) {
      if (addressBox) addressBox.innerHTML = "";
      if (codeNode) codeNode.textContent = "";
    } else {
      if (addressBox) {
        addressBox.innerHTML = addresses.length
          ? addresses.map(addressHtml).join("")
          : `<p class="settings-footnote">没有找到可用的局域网地址。请确认这台电脑已经连上 Wi-Fi 或网线，再点「刷新地址」。</p>`;
      }
      if (codeNode) codeNode.textContent = formatCode(pairing.code);
      const countdown = $("lanAccessCountdown");
      if (countdown) {
        const left = leftSeconds();
        countdown.textContent = left > 0 ? `还剩 ${formatClock(left)} 后换新码` : "正在换新码…";
      }
      const attempts = $("lanAccessAttempts");
      if (attempts) {
        const left = Math.max(0, Number(pairing.remainingAttempts) || 0);
        attempts.textContent = `配对码 10 分钟内有效，配对成功一台就换新码；连续输错 5 次也会自动换码（这个码现在还能输错 ${left} 次）。`;
      }
    }
    const refreshCodeButton = $("lanAccessRefreshCode");
    if (refreshCodeButton) refreshCodeButton.disabled = busy;
    const reloadButton = $("lanAccessReload");
    if (reloadButton) reloadButton.disabled = busy;

    const devicesBlock = $("lanAccessDevicesBlock");
    if (devicesBlock) devicesBlock.hidden = !(current && (enabled || devices.length));
    const count = $("lanAccessDeviceCount");
    if (count) count.textContent = devices.length ? `${devices.length} 台` : "";
    const paused = $("lanAccessDevicesPaused");
    if (paused) {
      paused.hidden = enabled || !devices.length;
      paused.textContent = "局域网访问现在是关闭的：下面这些设备暂时进不来，重新开启后不用重新配对。";
    }
    const empty = $("lanAccessDevicesEmpty");
    if (empty) {
      empty.hidden = !enabled || unavailable || devices.length > 0;
      empty.textContent = "还没有设备配对。手机扫码并输入配对码后，这里会出现它的名字。";
    }
    const list = $("lanAccessDevices");
    if (list) list.innerHTML = devices.map(deviceHtml).join("");
  }

  async function refresh({ quiet = false } = {}) {
    if (!host || busy) return false;
    busy = true;
    if (!quiet) render();
    let ok = false;
    try {
      const body = accept(await request(`${API}/settings`));
      apply(body);
      readFailed = false;
      ok = true;
      if (!quiet) { message = ""; messageKind = "info"; }
    } catch (error) {
      if (!quiet) {
        readFailed = true;
        message = error.message;
        messageKind = "error";
      }
    } finally {
      busy = false;
      render();
    }
    return ok;
  }

  async function toggle() {
    const node = $("lanAccessToggle");
    if (!node || busy || readFailed || !current) { render(); return; }
    const want = node.checked;
    busy = true;
    message = "";
    messageKind = "info";
    render();
    try {
      const body = accept(await request(`${API}/${want ? "enable" : "disable"}`, {}));
      apply(body);
      message = want ? "局域网访问已开启。让手机连同一个 Wi-Fi 后扫码配对。" : "已关闭局域网访问：所有手机、平板现在都进不来。";
      readFailed = false;
    } catch (error) {
      message = error.message;
      messageKind = "error";
      if (!error.serverRejected) {
        // 回复丢了但服务端可能已经改过：静默读一次真实状态
        try { apply(accept(await request(`${API}/settings`))); } catch { /* 保留上次读到的内容 */ }
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function toggleDevicePermission(kind = "whiteboard-write") {
    const isTutor = kind === "tutor-access";
    const isPhoto = kind === "photo-access";
    const node = $(isPhoto ? "lanPhotoToggle" : isTutor ? "lanTutorToggle" : "lanWhiteboardWriteToggle");
    if (!node || busy || readFailed || !current || !current.enabled) { render(); return; }
    const want = node.checked;
    busy = true;
    message = "";
    messageKind = "info";
    render();
    try {
      const body = accept(await request(`${API}/${kind}`, { enabled: want }));
      apply(body);
      message = isPhoto ? (want ? "已允许拍照录题。" : "已关闭拍照录题。") : isTutor ? (want ? "已允许平板向老师提问。" : "已关闭移动端伴学。") : want
        ? "已开启手写协作：已配对的平板可把草稿另存为电脑新页（已有白板受保护，删除仅限电脑端）。"
        : "已切回白板只读模式：平板仍能写设备草稿，不能保存到电脑。";
      readFailed = false;
    } catch (error) {
      message = error.message;
      messageKind = "error";
    } finally {
      busy = false;
      render();
    }
  }

  async function refreshCode() {
    if (!host || busy || readFailed || !current || !current.enabled) return;
    busy = true;
    render();
    try {
      apply(accept(await request(`${API}/pairing-code`, {})));
      message = "已换新配对码：旧码和旧二维码都失效了，请看上面新的码。";
      messageKind = "info";
    } catch (error) {
      message = error.message;
      messageKind = "error";
    } finally {
      busy = false;
      render();
    }
  }

  async function removeDevice(id) {
    if (!host || busy || readFailed || !id) return;
    busy = true;
    render();
    try {
      apply(accept(await request(`${API}/devices/${encodeURIComponent(id)}/remove`, {})));
      message = "已移除这台设备：它要重新配对才能再进来。";
      messageKind = "info";
    } catch (error) {
      message = error.message;
      messageKind = "error";
    } finally {
      busy = false;
      render();
    }
  }

  function deviceIdFromEvent(event) {
    const target = event && event.target;
    if (!target) return "";
    const node = typeof target.closest === "function" ? target.closest("[data-device-id]") : null;
    const holder = node || target;
    return (holder.dataset && holder.dataset.deviceId) || (typeof holder.getAttribute === "function" && holder.getAttribute("data-device-id")) || "";
  }

  function panelHidden() {
    return host && typeof host.getClientRects === "function" && !host.getClientRects().length;
  }

  function tick() {
    if (panelHidden()) return;
    if (!host || !current || !current.enabled || !current.pairing || busy) return;
    const countdown = $("lanAccessCountdown");
    const left = leftSeconds();
    if (left > 0) {
      if (countdown) countdown.textContent = `还剩 ${formatClock(left)} 后换新码`;
      return;
    }
    if (countdown) countdown.textContent = "正在换新码…";
    if (Date.now() < rotateRetryAt) return;
    rotateRetryAt = Date.now() + 5000;
    void refresh({ quiet: true }).then((ok) => {
      if (ok) { rotateRetryAt = 0; return; }
      const node = $("lanAccessCountdown");
      if (node) node.textContent = "换码没成功，稍后自动重试";
    });
  }

  function poll() {
    if (panelHidden()) return;
    if (!host || busy || !current || !current.enabled) return;
    if (typeof document !== "undefined" && document.hidden) return;
    void refresh({ quiet: true });
  }

  function startTimers() {
    if (timersStarted) return;
    timersStarted = true;
    setInterval(tick, TICK_MS);
    setInterval(poll, POLL_MS);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
    }
  }

  function bind() {
    const toggleNode = $("lanAccessToggle");
    if (toggleNode) toggleNode.addEventListener("change", () => { void toggle(); });
    $("lanPhotoToggle")?.addEventListener("change", () => { void toggleDevicePermission("photo-access"); });
    $("lanTutorToggle")?.addEventListener("change", () => { void toggleDevicePermission("tutor-access"); });
    const wbWriteNode = $("lanWhiteboardWriteToggle");
    if (wbWriteNode) wbWriteNode.addEventListener("change", () => { void toggleDevicePermission(); });
    const refreshButton = $("lanAccessRefreshCode");
    if (refreshButton) refreshButton.addEventListener("click", () => { void refreshCode(); });
    const reloadButton = $("lanAccessReload");
    if (reloadButton) reloadButton.addEventListener("click", () => { void refresh(); });
    const retryButton = $("lanAccessRetry");
    if (retryButton) retryButton.addEventListener("click", () => { void refresh(); });
    const list = $("lanAccessDevices");
    if (list) list.addEventListener("click", (event) => {
      const id = deviceIdFromEvent(event);
      if (id) void removeDevice(id);
    });
  }

  async function mount(element) {
    if (!element) return;
    if (host !== element) {
      host = element;
      host.innerHTML = TEMPLATE;
      bind();
      startTimers();
    }
    await refresh();
  }

  window.LanAccessSettings = Object.freeze({ mount, refresh, formatCode, formatClock });
})();