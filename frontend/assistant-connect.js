(function (global) {
  "use strict";

  const CLIENT_NAMES = {
    universal_agents: "通用 Agent 目录 (~/.agents)",
    trae_cn: "Trae 国内版",
    trae: "Trae 国际版",
    workbuddy: "腾讯 WorkBuddy",
    codebuddy: "CodeBuddy",
    codebuddy_dot: "CodeBuddy (.mcp.json)",
    minimax: "MiniMax",
    minimax_agent: "MiniMax Agent 桌面版",
    minimax_data_dir: "MiniMax 数据目录",
    cursor: "Cursor",
    claude_code: "Claude Code",
    claude_desktop: "Claude Desktop",
    codex: "Codex",
    antigravity: "Antigravity",
    windsurf: "Windsurf",
    qwen_code: "Qwen Code",
    qoder: "Qoder",
    lingma: "通义灵码",
    kimi: "Kimi CLI",
    iflow: "iFlow",
    openclaw: "OpenClaw",
    cline: "Cline",
    roo_code: "Roo Code",
    kilocode: "Kilo Code",
  };

  const TABS = [
    { id: "opencode", label: "OpenCode（OneNote 订正）" },
    { id: "doubao", label: "豆包电脑版" },
    { id: "workbuddy_minimax", label: "WorkBuddy / MiniMax" },
    { id: "mcp", label: "Cursor / Trae / Cherry / Codex" },
  ];

  let mountedHost = null;
  let activeTab = "opencode";
  let currentData = null;
  let openCodeExpanded = false;

  async function requestJson(url, options = {}) {
    const headers = Object.assign({ "X-QB-Request": "1" }, options.headers || {});
    if (options.body && typeof options.body !== "string") {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.body);
    }
    const resp = await fetch(url, Object.assign({ cache: "no-store" }, options, { headers }));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `请求失败 (${resp.status})`);
    }
    return data;
  }

  async function copyText(text, button, defaultLabel) {
    const value = String(text || "");
    if (!value) return;
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(value);
        copied = true;
      } catch {}
    }
    if (!copied) {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      try {
        copied = document.execCommand("copy");
      } catch {}
      document.body.removeChild(area);
    }
    if (button && copied) {
      const prev = defaultLabel || button.textContent;
      button.textContent = "✓ 已复制";
      button.classList.add("is-copied");
      window.setTimeout(() => {
        button.textContent = prev;
        button.classList.remove("is-copied");
      }, 1700);
    }
  }

  function makeButton(label, className, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function clientLabel(id) {
    return CLIENT_NAMES[id] || String(id || "");
  }

  function renderBadges(data, statusRow) {
    statusRow.textContent = "";
    const addBadge = (text, ok) => {
      const badge = document.createElement("span");
      badge.className = `ai-connect-badge ${ok ? "is-ok" : "is-muted"}`;
      badge.textContent = text;
      statusRow.appendChild(badge);
    };
    const oc = data.opencode || {};
    addBadge(oc.bound ? "OpenCode：已绑定专属项目 ✓" : "OpenCode：待完成首次绑定", Boolean(oc.bound));
    addBadge(data.cli_ready ? "命令行 tiyouju.exe 已就绪" : "源码开发模式 (使用 PATH / CLI)", Boolean(data.cli_ready));
    addBadge(data.skill_zip_ready ? "技能包 tiyouju-skill.zip 已备好" : "点击下方按钮即可生成技能包", Boolean(data.skill_zip_ready));

    const configured = (data.clients || [])
      .filter((item) => item.status === "configured")
      .map((item) => clientLabel(item.client));
    const agents = (data.detected_agents || [])
      .filter((id) => id !== "universal_agents")
      .map((id) => clientLabel(id));
    const merged = Array.from(new Set(configured.concat(agents)));
    if (merged.length) {
      addBadge(`已探测：${merged.slice(0, 4).join("、")}${merged.length > 4 ? " 等" : ""}`, true);
    } else {
      addBadge("通用模式：拖入技能包或复制配置即用", false);
    }
  }

  function buildStepsList(steps) {
    const list = document.createElement("ol");
    list.className = "ai-connect-steps";
    steps.forEach((step) => {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = step.title;
      const span = document.createElement("span");
      span.textContent = step.desc;
      li.appendChild(strong);
      li.appendChild(span);
      list.appendChild(li);
    });
    return list;
  }

  async function openSkillZipFolder(statusLine) {
    try {
      const res = await requestJson("/api/assistant/connect/open-skill-zip", { method: "POST" });
      if (mountedHost && currentData) {
        currentData.skill_zip_ready = true;
        if (res.path) currentData.skill_zip_path = res.path;
      }
      if (statusLine) {
        statusLine.textContent = res.opened
          ? `已打开文件夹并高亮技能包：${res.path}`
          : `技能包已生成：${res.path}`;
      }
    } catch (error) {
      if (statusLine) statusLine.textContent = error.message || "打开文件夹失败，请点右侧下载技能包。";
    }
  }

  function updateOpenCodeSetup(setup, panel, data, statusLine) {
    if (!currentData) currentData = data || {};
    currentData.opencode = setup;
    if (mountedHost && statusLine) {
      renderCard(mountedHost, currentData, statusLine.textContent);
    } else {
      renderOpenCodePanel(panel, currentData, statusLine);
    }
  }

  function renderOpenCodePanel(panel, data, statusLine) {
    const oc = (data && data.opencode) || {};
    const wrap = document.createElement("div");
    wrap.className = "ai-opencode-wizard";

    const intro = document.createElement("p");
    intro.className = "ai-opencode-intro";
    intro.textContent =
      "在题有据专属 OpenCode 项目内直接批改 OneNote 手写解答：一题固定绑定一个历史会话，再次点击精确回到原对话。";
    wrap.appendChild(intro);

    if (oc.bound && !openCodeExpanded) {
      const card = document.createElement("div");
      card.className = "ai-opencode-bound-card";
      const rows = [
        ["专属项目", `${oc.project_path || "题有据-数学学习"}（固定使用，不改全局 OpenCode 配置）`],
        ["当前模型", `${oc.model || oc.default_model || "opencode/nemotron-3.5-super-vl-free"}`],
        [
          "技能与协议",
          oc.skill_verified
            ? `已验证 · ${(oc.verified_skills || ["tiyouju", "tiyouju-onenote-review"]).join(" / ")} · tiyouju:// ${oc.protocol_ready ? "已就绪" : "待注册"}`
            : "专属 Skill 已部署 · 点「调整配置」可执行实时联网检查",
        ],
      ];
      rows.forEach(([k, v]) => {
        const line = document.createElement("div");
        line.className = "ai-opencode-bound-row";
        const label = document.createElement("span");
        label.className = "ai-opencode-bound-key";
        label.textContent = k;
        const val = document.createElement("code");
        val.className = "ai-opencode-bound-val";
        val.textContent = v;
        line.appendChild(label);
        line.appendChild(val);
        card.appendChild(line);
      });
      wrap.appendChild(card);

      const actions = document.createElement("div");
      actions.className = "ai-connect-actions";
      actions.appendChild(
        makeButton("调整模型或重新检测", "button", () => {
          openCodeExpanded = true;
          renderTabPanel(panel, data, statusLine);
        })
      );
      wrap.appendChild(actions);
      panel.appendChild(wrap);
      return;
    }

    const list = document.createElement("ol");
    list.className = "ai-opencode-steps";

    const makeStep = (num, title, done, descText, extraNode) => {
      const li = document.createElement("li");
      li.className = `ai-opencode-step ${done ? "is-done" : "is-pending"}`;
      const top = document.createElement("div");
      top.className = "ai-opencode-step-head";
      const pill = document.createElement("span");
      pill.className = `ai-opencode-step-tag ${done ? "is-done" : ""}`;
      pill.textContent = done ? `${num}. 已就绪` : `${num}. 待完成`;
      const strong = document.createElement("strong");
      strong.textContent = title;
      top.appendChild(strong);
      top.appendChild(pill);
      li.appendChild(top);
      const desc = document.createElement("p");
      desc.className = "ai-opencode-step-desc";
      desc.textContent = descText;
      li.appendChild(desc);
      if (extraNode) li.appendChild(extraNode);
      list.appendChild(li);
    };

    const runAction = async (btn, busyText, fn) => {
      const prev = btn ? btn.textContent : "";
      if (btn) {
        btn.disabled = true;
        btn.textContent = busyText;
      }
      try {
        await fn();
      } catch (err) {
        if (statusLine) statusLine.textContent = err.message || "操作失败，请检查 OpenCode 环境。";
      } finally {
        if (btn && btn.isConnected) {
          btn.disabled = false;
          btn.textContent = prev;
        }
      }
    };

    // Step 1: 检测 OpenCode 是否安装
    const s1Actions = document.createElement("div");
    s1Actions.className = "ai-connect-actions";
    const refreshBtn = makeButton("检测安装与模型目录", "button", (e) => {
      const btn = e.currentTarget;
      void runAction(btn, "正在检测…", async () => {
        const res = await requestJson("/api/opencode/setup?refresh=1");
        if (statusLine) {
          statusLine.textContent = res.installed
            ? `已检测到 OpenCode${res.version ? ` v${res.version}` : ""}，项目模型列表已刷新。`
            : "尚未检测到 OpenCode，请先从 https://opencode.ai 安装。";
        }
        updateOpenCodeSetup(res, panel, data, statusLine);
      });
    });
    s1Actions.appendChild(refreshBtn);
    const s1Desc = oc.installed
      ? `已找到 OpenCode${oc.version ? ` v${oc.version}` : ""}：${oc.exe_path || "opencode"}`
      : "未检测到本机 opencode 命令，请先前往 https://opencode.ai 安装 OpenCode（支持 Windows）。";
    makeStep(1, "检测 OpenCode 是否已经安装", Boolean(oc.installed), s1Desc, s1Actions);

    // Step 2: 初始化专属项目
    const s2Actions = document.createElement("div");
    s2Actions.className = "ai-connect-actions";
    s2Actions.appendChild(
      makeButton(oc.project_ready ? "更新项目规则与 Skill" : "一键初始化专属项目", "button", (e) => {
        const btn = e.currentTarget;
        void runAction(btn, "正在初始化…", async () => {
          const res = await requestJson("/api/opencode/setup/init", { method: "POST" });
          if (statusLine) statusLine.textContent = `专属项目已就绪：${res.setup.project_path}`;
          updateOpenCodeSetup(res.setup, panel, data, statusLine);
        });
      })
    );
    const s2Desc = oc.project_ready
      ? `已在专属目录生成 AGENTS.md、opencode.json 与 .opencode/skills/tiyouju/（${oc.project_path || ""}）`
      : `将在题有据数据目录下创建独立项目「题有据-数学学习」（不修改你的全局 OpenCode 配置）。`;
    makeStep(2, "初始化题有据专属项目", Boolean(oc.project_ready), s2Desc, s2Actions);

    // Step 3: 配置模型与 API 服务
    const modelWrap = document.createElement("div");
    modelWrap.className = "ai-opencode-model-row";
    const selectId = "opencodeWizardModelSelect";
    const inputId = "opencodeWizardModelCustom";
    const selectLabel = document.createElement("label");
    selectLabel.setAttribute("for", selectId);
    selectLabel.className = "ai-opencode-label";
    selectLabel.textContent = "项目模型";

    const select = document.createElement("select");
    select.id = selectId;
    select.className = "ai-opencode-input";
    const presetList = Array.isArray(oc.vision_models) && oc.vision_models.length
      ? oc.vision_models
      : [{ id: oc.default_model || "opencode/nemotron-3.5-super-vl-free", name: "Nemotron 3.5 Super VL Free", free: true }];
    presetList.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = `${m.id}${m.free ? " · 免费视觉" : ""}${m.recommended ? "（推荐）" : ""}`;
      if (m.id === (oc.model || oc.default_model)) opt.selected = true;
      select.appendChild(opt);
    });

    const customInput = document.createElement("input");
    customInput.id = inputId;
    customInput.type = "text";
    customInput.className = "ai-opencode-input";
    customInput.setAttribute("aria-label", "自定义 OpenCode 模型标识");
    customInput.placeholder = "或手动填写 provider/model";
    customInput.value = oc.model || oc.default_model || "";
    select.addEventListener("change", () => {
      customInput.value = select.value;
    });

    const modelBtns = document.createElement("div");
    modelBtns.className = "ai-connect-actions";
    modelBtns.appendChild(
      makeButton("保存项目模型", "button", (e) => {
        const btn = e.currentTarget;
        void runAction(btn, "保存中…", async () => {
          const chosen = (customInput.value || select.value || "").trim();
          const res = await requestJson("/api/opencode/setup/model", {
            method: "POST",
            body: { model: chosen },
          });
          if (statusLine) statusLine.textContent = `已保存专属项目模型：${res.setup.model}（不改动全局配置）`;
          updateOpenCodeSetup(res.setup, panel, data, statusLine);
        });
      })
    );
    modelBtns.appendChild(
      makeButton("去终端配置 API 密钥", "button", (e) => {
        const btn = e.currentTarget;
        void runAction(btn, "打开中…", async () => {
          await requestJson("/api/opencode/setup/providers-terminal", { method: "POST" });
          if (statusLine) statusLine.textContent = "已打开终端运行 opencode providers login；完成登录后点上方刷新即可选择该服务商模型。";
        });
      })
    );

    modelWrap.appendChild(selectLabel);
    modelWrap.appendChild(select);
    modelWrap.appendChild(customInput);
    modelWrap.appendChild(modelBtns);

    const providersText = Array.isArray(oc.connected_providers) && oc.connected_providers.length
      ? oc.connected_providers.join("、")
      : "opencode（内置免费视觉通道）";
    const s3Desc = `默认使用带图片识别的免费模型（${oc.default_model || "opencode/nemotron-3.5-super-vl-free"}），不会未经授权产生付费调用；已可用服务商：${providersText}。在 OpenCode 会话窗口左下角切完模型后会自动同步保存，下次打开其他题目也会继续沿用（新接入模型需先在左下角模型名 → Manage models 打开开关）。`;
    makeStep(3, "配置模型及 API 服务", Boolean(oc.model), s3Desc, modelWrap);

    // Step 4: 检测 Skill 是否正常工作
    const s4Actions = document.createElement("div");
    s4Actions.className = "ai-connect-actions";
    s4Actions.appendChild(
      makeButton("检测 Skill 与协议连接", "button", (e) => {
        const btn = e.currentTarget;
        void runAction(btn, "正在检测…", async () => {
          const res = await requestJson("/api/opencode/setup/verify-skill", { method: "POST" });
          const skills = (res.setup.verified_skills || []).join("、") || "tiyouju";
          if (statusLine) statusLine.textContent = `Skill 自检通过：OpenCode 已成功加载 ${skills}，tiyouju:// 协议就绪。`;
          updateOpenCodeSetup(res.setup, panel, data, statusLine);
        });
      })
    );
    const s4Desc = oc.skill_verified
      ? `已验证：tiyouju 与 OneNote 批改指南就绪${oc.cli_ready ? " · CLI 命令行可用" : ""}${oc.protocol_ready ? " · tiyouju:// 已注册" : ""}`
      : "确认 OpenCode 服务可识别 .opencode/skills/tiyouju/ 与 OneNote 批改指南，且本机 CLI / tiyouju:// 链接已打通。";
    makeStep(4, "检测现有题有据 Skill 是否正常工作", Boolean(oc.skill_verified), s4Desc, s4Actions);

    // Step 5: 完成绑定
    const s5Actions = document.createElement("div");
    s5Actions.className = "ai-connect-actions";
    s5Actions.appendChild(
      makeButton(oc.bound ? "重新确认绑定" : "完成绑定", "button primary", (e) => {
        const btn = e.currentTarget;
        void runAction(btn, "绑定中…", async () => {
          const res = await requestJson("/api/opencode/setup/bind", { method: "POST" });
          openCodeExpanded = false;
          if (statusLine) statusLine.textContent = "OpenCode 已完成首次绑定！后续在 OneNote 点击「AI 订正答案」将固定使用此项目。";
          updateOpenCodeSetup(res.setup, panel, data, statusLine);
        });
      })
    );
    if (oc.bound) {
      s5Actions.appendChild(
        makeButton("收起向导", "button", () => {
          openCodeExpanded = false;
          renderTabPanel(panel, data, statusLine);
        })
      );
    }
    const s5Desc = oc.bound
      ? "已完成绑定：后续在 OneNote 点击「AI 订正答案」，自动使用同一项目，一道题始终进入同一个历史会话。"
      : "完成绑定后固定使用此专属项目，不必每次重新挑模型、项目或目录。";
    makeStep(5, "完成绑定", Boolean(oc.bound), s5Desc, s5Actions);

    wrap.appendChild(list);
    panel.appendChild(wrap);
  }

  function renderTabPanel(panel, data, statusLine) {
    panel.textContent = "";
    if (activeTab === "opencode") {
      renderOpenCodePanel(panel, data, statusLine);
      return;
    }
    if (activeTab === "doubao") {
      panel.appendChild(
        buildStepsList([
          {
            title: "第一步：获取技能包 tiyouju-skill.zip",
            desc: "点下方「打开技能包所在目录」直接定位现成压缩包（或直接点击下载）。",
          },
          {
            title: "第二步：拖进豆包电脑版",
            desc: "打开豆包「技能·连接器·伙伴 → 我的技能 → 新建 → 上传技能」，把压缩包拖进去即可。",
          },
          {
            title: "第三步：发一句话开始用",
            desc: "点「复制开场指令」发给豆包，它会自动读图查库、核对题目并整理 OneNote 笔记。",
          },
        ])
      );
      const actions = document.createElement("div");
      actions.className = "ai-connect-actions";
      actions.appendChild(
        makeButton("打开技能包所在目录", "button primary", () => {
          void openSkillZipFolder(statusLine);
        })
      );
      const dl = document.createElement("a");
      dl.className = "button";
      dl.href = "/api/assistant/connect/skill-zip";
      dl.textContent = "下载 tiyouju-skill.zip";
      actions.appendChild(dl);
      actions.appendChild(
        makeButton("复制 AI 开场指令", "button", (e) => {
          void copyText(data.prompt_intro, e.currentTarget, "复制 AI 开场指令");
        })
      );
      panel.appendChild(actions);
      return;
    }

    if (activeTab === "workbuddy_minimax") {
      panel.appendChild(
        buildStepsList([
          {
            title: "腾讯 WorkBuddy（自动写入，需点一次启用）",
            desc: "已优先为你写入 ~/.workbuddy/mcp.json 与技能目录；打开 WorkBuddy「连接器管理」对 tiyouju 点一下「信任并启用」即可。",
          },
          {
            title: "MiniMax Agent 桌面版（支持拖入技能包或 MCP）",
            desc: "在 Expert Agents / 导入 Skill 直接拖入 tiyouju-skill.zip，或在 MCP 设置面板粘贴下方配置 JSON。",
          },
        ])
      );
      const actions = document.createElement("div");
      actions.className = "ai-connect-actions";
      actions.appendChild(
        makeButton("一键复制 MCP 配置 (JSON)", "button primary", (e) => {
          void copyText(data.mcp_json, e.currentTarget, "一键复制 MCP 配置 (JSON)");
        })
      );
      actions.appendChild(
        makeButton("打开技能包所在目录", "button", () => {
          void openSkillZipFolder(statusLine);
        })
      );
      actions.appendChild(
        makeButton("复制 AI 开场指令", "button", (e) => {
          void copyText(data.prompt_intro, e.currentTarget, "复制 AI 开场指令");
        })
      );
      panel.appendChild(actions);
      return;
    }

    panel.appendChild(
      buildStepsList([
        {
          title: "标准 MCP 客户端通用配置（已带当前电脑真实路径）",
          desc: "Cursor、Trae 国际/国内版、Claude、Qwen、Cherry Studio、Chatbox 等，点一次复制粘贴到 MCP 配置即接入 30+ 题库工具。",
        },
      ])
    );
    const pre = document.createElement("pre");
    pre.className = "ai-connect-code";
    const code = document.createElement("code");
    code.textContent = data.mcp_json || "{}";
    pre.appendChild(code);
    panel.appendChild(pre);

    const actions = document.createElement("div");
    actions.className = "ai-connect-actions";
    actions.appendChild(
      makeButton("一键复制 MCP 配置 (JSON)", "button primary", (e) => {
        void copyText(data.mcp_json, e.currentTarget, "一键复制 MCP 配置 (JSON)");
      })
    );
    actions.appendChild(
      makeButton("复制 Codex 一行命令", "button", (e) => {
        void copyText(data.codex_command, e.currentTarget, "复制 Codex 一行命令");
      })
    );
    actions.appendChild(
      makeButton("复制 AI 开场指令", "button", (e) => {
        void copyText(data.prompt_intro, e.currentTarget, "复制 AI 开场指令");
      })
    );
    panel.appendChild(actions);
  }

  function renderCard(host, data, initialStatus = "") {
    currentData = data;
    host.textContent = "";

    const section = document.createElement("section");
    section.className = "settings-section ai-connect-card";

    const head = document.createElement("div");
    head.className = "ai-connect-head";
    const titleWrap = document.createElement("div");
    const h3 = document.createElement("h3");
    h3.textContent = "连接我的 AI 助手";
    const sub = document.createElement("p");
    sub.className = "ai-connect-lead";
    sub.textContent = "零代码接入题库与 OneNote：支持 OpenCode 一键订正、豆包电脑版、腾讯 WorkBuddy、MiniMax、Trae、Cursor 与 MCP 客户端。";
    titleWrap.appendChild(h3);
    titleWrap.appendChild(sub);

    const rescanBtn = makeButton("重新扫描本机助手", "button", async () => {
      rescanBtn.disabled = true;
      statusLine.textContent = "正在扫描本机已安装的 AI 客户端并补齐技能/MCP…";
      try {
        const res = await requestJson("/api/assistant/connect/setup", { method: "POST" });
        if (res && res.connect) {
          renderCard(host, res.connect, "扫描完成。");
          return;
        }
        statusLine.textContent = "扫描完成。";
      } catch (error) {
        statusLine.textContent = error.message || "扫描接入失败。";
      } finally {
        rescanBtn.disabled = false;
      }
    });
    head.appendChild(titleWrap);
    head.appendChild(rescanBtn);
    section.appendChild(head);

    const statusRow = document.createElement("div");
    statusRow.className = "ai-connect-badges";
    renderBadges(data, statusRow);
    section.appendChild(statusRow);

    const tabBar = document.createElement("div");
    tabBar.className = "ai-connect-tabs";
    tabBar.setAttribute("role", "tablist");

    const panel = document.createElement("div");
    panel.className = "ai-connect-panel";

    const statusLine = document.createElement("p");
    statusLine.className = "ai-connect-status";
    if (initialStatus) statusLine.textContent = initialStatus;

    TABS.forEach((tab) => {
      const tabBtn = makeButton(tab.label, "ai-connect-tab", () => {
        activeTab = tab.id;
        tabBar.querySelectorAll(".ai-connect-tab").forEach((el) => {
          const selected = el === tabBtn;
          el.setAttribute("aria-selected", selected ? "true" : "false");
        });
        renderTabPanel(panel, data, statusLine);
      });
      tabBtn.setAttribute("role", "tab");
      tabBtn.setAttribute("aria-selected", tab.id === activeTab ? "true" : "false");
      tabBar.appendChild(tabBtn);
    });
    section.appendChild(tabBar);
    section.appendChild(panel);
    renderTabPanel(panel, data, statusLine);
    section.appendChild(statusLine);

    const promptWrap = document.createElement("div");
    promptWrap.className = "ai-connect-examples";
    const promptTitle = document.createElement("span");
    promptTitle.className = "ai-connect-examples-title";
    promptTitle.textContent = "接好后试试这样问 AI（点击即复制）：";
    promptWrap.appendChild(promptTitle);

    const pills = document.createElement("div");
    pills.className = "ai-connect-example-pills";
    (data.example_prompts || []).forEach((item) => {
      const chip = makeButton(item.label, "ai-connect-chip", (e) => {
        void copyText(item.prompt, e.currentTarget, item.label);
      });
      chip.title = item.prompt;
      pills.appendChild(chip);
    });
    promptWrap.appendChild(pills);
    section.appendChild(promptWrap);

    const modeTip = document.createElement("p");
    modeTip.className = "settings-footnote";
    modeTip.textContent = "两种配合方式：0 密钥即可直接整理题库、补解析和处理文字版 PDF/Word；如果常录扫描卷、拍照卷或带几何图的试卷，建议在「API 配置」补填一个 MinerU，由 MinerU 先切题抠配图，再交由 AI 助手校对和写解析，效果更好。";
    section.appendChild(modeTip);

    const safety = document.createElement("p");
    safety.className = "settings-footnote";
    safety.textContent = "安全承诺：AI 助手仅在本机运行，绝不读取 API 密钥，也不会擅自删题或篡改已入库题面（修改均需你点头采纳）。";
    section.appendChild(safety);

    host.appendChild(section);
  }

  async function mount(container) {
    if (!container) return;
    mountedHost = container;
    if (!currentData) {
      container.textContent = "";
      const loading = document.createElement("p");
      loading.className = "settings-footnote";
      loading.textContent = "正在检查本机 AI 助手接入状态…";
      container.appendChild(loading);
    }
    try {
      const data = await requestJson("/api/assistant/connect");
      if (mountedHost === container) renderCard(container, data);
    } catch (error) {
      container.textContent = "";
      const err = document.createElement("p");
      err.className = "settings-footnote";
      err.textContent = error.message || "暂未连上题有据本地服务。";
      container.appendChild(err);
    }
  }

  async function refresh() {
    if (mountedHost) await mount(mountedHost);
  }

  global.AssistantConnect = { mount, refresh };
})(window);
