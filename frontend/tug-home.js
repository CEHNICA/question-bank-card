/* ==========================================================================
 * 题有据 TiYouJu · 工作台快捷首页与交互顺畅层（tug-home.js）
 * --------------------------------------------------------------------------
 * 轻量独立交互层：与 /eagle 主脚本解耦，不改动题库数据或自动触发任何 AI/OCR。
 * 删掉 eagle/index.html 的 <script src="/tug-home.js" defer> 与 #tugHomePanel 即整块回退。
 * ========================================================================== */
"use strict";

(function initTugHome() {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const KEY_SEEN = "tug_home_seen_v1";
  const KEY_ON_START = "tug_home_on_start_v1";
  const DEFAULT_SEARCH_HINT = "搜索题干、公式、标签…";

  let isHomeOpen = false;
  let bootGuardUntil = 0;
  let syncTimer = 0;

  function byId(id) {
    return document.getElementById(id);
  }

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (_) {
      // ignore storage quota/privacy mode errors
    }
  }

  function parseCount(el) {
    if (!el) return null;
    const raw = String(el.textContent || "").replace(/,/g, "").trim();
    const match = raw.match(/\d+/);
    return match ? Number(match[0]) : null;
  }

  function formatNumber(n) {
    if (typeof n !== "number" || !Number.isFinite(n)) return "--";
    return n.toLocaleString("zh-CN");
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function pulseEnter(el) {
    if (!el || prefersReducedMotion()) return;
    el.classList.remove("tug-view-enter");
    void el.offsetWidth;
    el.classList.add("tug-view-enter");
  }

  function getGreeting() {
    const hour = new Date().getHours();
    if (hour < 6) return "夜深了";
    if (hour < 9) return "早上好";
    if (hour < 12) return "上午好";
    if (hour < 14) return "中午好";
    if (hour < 18) return "下午好";
    return "晚上好";
  }

  function syncToolbarHints() {
    const btn = byId("btnOpenBasket");
    const countEl = byId("headerBasketCount");
    if (btn && countEl) {
      const count = parseCount(countEl) || 0;
      btn.classList.toggle("is-has-items", count > 0);
    }

    const search = byId("globalSearchInput");
    if (search && !search.getAttribute("placeholder")) {
      search.setAttribute("placeholder", DEFAULT_SEARCH_HINT);
    }
    if (typeof window.__syncEagleSearchClearUI === "function") {
      window.__syncEagleSearchClearUI();
    }
  }

  let lastBasketCount = null;
  function pulseBasketChange() {
    const btn = byId("btnOpenBasket");
    const countEl = byId("headerBasketCount");
    if (!btn || !countEl) return;
    const count = parseCount(countEl) || 0;
    const prev = lastBasketCount;
    lastBasketCount = count;
    if (prev === null || prev === count || prefersReducedMotion()) return;
    btn.classList.remove("tug-basket-pop");
    void btn.offsetWidth;
    btn.classList.add("tug-basket-pop");
  }

  function initBackToTopButton() {
    const list = byId("questionListContainer");
    const main = list && list.parentElement;
    if (!list || !main || byId("tugBackToTop")) return;
    const btn = document.createElement("button");
    btn.id = "tugBackToTop";
    btn.type = "button";
    btn.className = "tug-back-to-top";
    btn.setAttribute("aria-label", "回到列表顶部");
    btn.title = "回到顶部";
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m6 11 6-6 6 6"/></svg>';
    btn.addEventListener("click", () => {
      list.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    });
    main.appendChild(btn);

    let rafId = 0;
    const syncVisibility = () => {
      rafId = 0;
      const listVisible = !list.classList.contains("hidden") && !isHomeOpen;
      const show = listVisible && list.scrollTop > 560;
      const batchBar = byId("batchActionBar");
      const batchOpen = Boolean(batchBar && !batchBar.classList.contains("hidden"));
      btn.classList.toggle("is-visible", show);
      btn.classList.toggle("is-lifted", batchOpen);
    };
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(syncVisibility);
    };
    list.addEventListener("scroll", schedule, { passive: true });
    if (typeof MutationObserver === "function") {
      const obs = new MutationObserver(schedule);
      obs.observe(list, { attributes: true, attributeFilter: ["class"] });
      const batchBar = byId("batchActionBar");
      if (batchBar) obs.observe(batchBar, { attributes: true, attributeFilter: ["class"] });
    }
    syncVisibility();
  }

  function findTotalLibraryCount() {
    const allRow = document.querySelector('#folderTreeContainer [id="ftree-all"]');
    if (allRow) {
      const nums = allRow.querySelectorAll("span");
      for (let i = nums.length - 1; i >= 0; i -= 1) {
        const text = String(nums[i].textContent || "").replace(/,/g, "").trim();
        if (/^\d+$/.test(text)) return Number(text);
      }
    }
    const sfAll = parseCount(byId("sf_all_count"));
    if (sfAll !== null) return sfAll;
    return parseCount(byId("matchedQuestionCount"));
  }

  function syncHomeStats() {
    syncToolbarHints();

    const greetEl = byId("tugHomeGreeting");
    if (greetEl) greetEl.textContent = `${getGreeting()}，今天想从哪套卷开始？`;

    const verBadge = byId("eagleVersionBadge");
    const menuVer = byId("eagleMenuVersionPill");
    const homeVer = byId("tugHomeVersionBadge");
    if (homeVer) {
      const verText = String(
        (verBadge && verBadge.textContent) || (menuVer && menuVer.textContent) || ""
      ).trim();
      if (verText) {
        homeVer.textContent = verText.startsWith("v")
          ? `本地题库 · ${verText}`
          : `本地题库 · v${verText.replace(/^[^\d]*/, "")}`;
      }
    }

    const total = findTotalLibraryCount();
    const basket = parseCount(byId("headerBasketCount")) || 0;
    const tags = parseCount(byId("menuBadgeTagCount"));
    const recent = parseCount(byId("menuBadgeRecent"));
    const needTags = parseCount(byId("menuBadgeNeedTags"));
    const onenote = parseCount(byId("menuBadgeOneNote"));

    const statEl = byId("tugHomeTotalStat");
    if (statEl) {
      statEl.textContent = total === null ? "本地私家题库 · 零云端上传" : `已收录 ${formatNumber(total)} 题 · 100% 本机`;
    }

    const libMeta = byId("tugHomeCardLibMeta");
    if (libMeta) {
      libMeta.textContent = "打开题库 →";
    }

    const cardBasket = byId("tugHomeCardBasket");
    if (cardBasket) {
      if (basket > 0) {
        cardBasket.setAttribute("data-accent", "gold");
      } else {
        cardBasket.removeAttribute("data-accent");
      }
    }

    const basketMeta = byId("tugHomeCardBasketMeta");
    if (basketMeta) {
      basketMeta.textContent = basket > 0 ? `已选 ${formatNumber(basket)} 题 · 去组卷 →` : "去选题 →";
    }

    const tagMeta = byId("tugHomeCardTagMeta");
    if (tagMeta) {
      tagMeta.textContent = tags !== null ? `${formatNumber(tags)} 个标签 · 去管理 →` : "去管理 →";
    }

    const setChipCount = (id, val) => {
      const el = byId(id);
      if (!el) return;
      el.textContent = val === null || val === 0 ? "0" : formatNumber(val);
    };
    setChipCount("tugHomeChipRecentCount", recent);
    setChipCount("tugHomeChipNeedTagsCount", needTags);
    setChipCount("tugHomeChipOneNoteCount", onenote);
  }

  function scheduleSync() {
    if (syncTimer) window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
      syncTimer = 0;
      if (isHomeOpen) {
        syncHomeStats();
      } else {
        syncToolbarHints();
      }
    }, 80);
  }

  function updateToggleButtonState() {
    const btn = byId("btnToggleTugHome");
    if (btn) {
      btn.setAttribute("aria-pressed", isHomeOpen ? "true" : "false");
      btn.title = isHomeOpen ? "返回题目列表 (Esc)" : "切换到工作台首页";
    }
  }

  function openTugHomeView(options) {
    const opts = options || {};
    const panel = byId("tugHomePanel");
    if (!panel) return;
    isHomeOpen = true;
    if (opts.isBoot) {
      bootGuardUntil = Date.now() + 3000;
    }
    document.body.classList.add("tug-home-active");
    panel.classList.remove("hidden");
    const list = byId("questionListContainer");
    const recycle = byId("recycleBinPanel");
    const timeline = byId("onenoteTimelinePanel");
    if (list) list.classList.add("hidden");
    if (recycle) recycle.classList.add("hidden");
    if (timeline) timeline.classList.add("hidden");
    updateToggleButtonState();
    syncHomeStats();
    if (!opts.isBoot) pulseEnter(panel);
  }

  function closeTugHomeView(options) {
    const opts = options || {};
    const panel = byId("tugHomePanel");
    if (!panel) return;
    const wasOpen = isHomeOpen || !panel.classList.contains("hidden");
    isHomeOpen = false;
    bootGuardUntil = 0;
    document.body.classList.remove("tug-home-active");
    panel.classList.add("hidden");
    if (!opts.skipMarkSeen) {
      safeStorageSet(KEY_SEEN, "1");
    }
    if (!opts.keepOtherPanels) {
      const recycle = byId("recycleBinPanel");
      const timeline = byId("onenoteTimelinePanel");
      const list = byId("questionListContainer");
      const recycleVisible = recycle && !recycle.classList.contains("hidden");
      const timelineVisible = timeline && !timeline.classList.contains("hidden");
      if (list && !recycleVisible && !timelineVisible) {
        list.classList.remove("hidden");
        if (wasOpen) pulseEnter(list);
      }
    }
    if (wasOpen) updateToggleButtonState();
  }

  function toggleTugHomeView() {
    if (isHomeOpen) {
      closeTugHomeView();
    } else {
      openTugHomeView();
    }
  }

  function hasBlockingOverlay() {
    if (document.querySelector("dialog[open]")) return true;
    const overlayIds = [
      "quickLookModal",
      "basketExportModal",
      "eaglePreferencesModal",
      "tagManagerModal",
      "dedupCenterModal",
      "eagleHelpModal",
      "shortcutsModal",
      "originalPaperModal",
      "eagleContextMenu",
    ];
    for (let i = 0; i < overlayIds.length; i += 1) {
      const el = byId(overlayIds[i]);
      if (el && !el.classList.contains("hidden")) return true;
    }
    if (document.querySelector(".dropdown-menu:not(.hidden)")) return true;
    return false;
  }

  function isEditableTarget(el) {
    if (!el) return false;
    const tag = String(el.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  function bindCardSheen() {
    if (prefersReducedMotion()) return;
    const cards = document.querySelectorAll("#tugHomePanel .tug-home-card");
    cards.forEach((card) => {
      let cachedRect = null;
      let rafId = 0;
      let lastX = 0;
      let lastY = 0;
      card.addEventListener("pointerenter", () => {
        cachedRect = card.getBoundingClientRect();
      });
      card.addEventListener("pointerleave", () => {
        cachedRect = null;
      });
      card.addEventListener("pointermove", (ev) => {
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (rafId) return;
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          const rect = cachedRect || card.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const x = ((lastX - rect.left) / rect.width) * 100;
          const y = ((lastY - rect.top) / rect.height) * 100;
          card.style.setProperty("--mx", `${x.toFixed(1)}%`);
          card.style.setProperty("--my", `${y.toFixed(1)}%`);
        });
      });
    });
  }

  function runQuickSearch() {
    const homeInput = byId("tugHomeSearchInput");
    const globalInput = byId("globalSearchInput");
    const query = homeInput ? String(homeInput.value || "").trim() : "";
    closeTugHomeView();
    if (globalInput) {
      if (query) {
        globalInput.value = query;
        globalInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
      globalInput.focus();
    }
  }

  function bindNavigationHooks() {
    // 包装 applyFolderNode：任何显式切换文件夹/专题视图的操作都会顺滑退出首页
    if (typeof window.applyFolderNode === "function" && !window.applyFolderNode.__tugWrapped) {
      const origApply = window.applyFolderNode;
      const wrapped = function applyFolderNodeWithHome(...args) {
        if (isHomeOpen && Date.now() >= bootGuardUntil) {
          closeTugHomeView({ keepOtherPanels: true });
        }
        return origApply.apply(this, args);
      };
      wrapped.__tugWrapped = true;
      window.applyFolderNode = wrapped;
    }

    // 即使在启动保护期内，只要用户主动点击了主菜单的专题视图/回收站/编辑项，也立刻退出首页
    const mainMenu = byId("eagleAppMainMenu");
    if (mainMenu) {
      mainMenu.addEventListener(
        "click",
        (ev) => {
          if (!isHomeOpen) return;
          const btn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
          if (!btn || btn.classList.contains("tug-menu-home-btn")) return;
          if (btn.hasAttribute("data-menu-node")) {
            closeTugHomeView({ keepOtherPanels: true });
            return;
          }
          const handler = String(btn.getAttribute("onclick") || "");
          if (/openRecycleBinView|openSolutionEditorFromMenu|applyFolderNode/.test(handler)) {
            closeTugHomeView({ keepOtherPanels: true });
          }
        },
        true
      );
    }

    // 左侧目录树点击任意节点（含已选中的「全部题库」）立即切出首页
    const tree = byId("folderTreeContainer");
    if (tree) {
      tree.addEventListener(
        "click",
        (ev) => {
          if (!isHomeOpen) return;
          const target = ev.target && ev.target.closest ? ev.target.closest('[id^="ftree-"]') : null;
          if (target && !String(target.id || "").startsWith("ftree-section:")) {
            closeTugHomeView();
          }
        },
        true
      );
    }
  }

  function bindEvents() {
    const btnBack = byId("btnTugHomeBack");
    if (btnBack) {
      btnBack.addEventListener("click", () => closeTugHomeView());
    }

    const cardBrowse = byId("tugHomeCardBrowse");
    if (cardBrowse) {
      cardBrowse.addEventListener("click", () => {
        closeTugHomeView();
        if (typeof window.applyFolderNode === "function") {
          window.applyFolderNode("all");
        }
      });
    }

    const cardBasket = byId("tugHomeCardBasket");
    if (cardBasket) {
      cardBasket.addEventListener("click", () => {
        closeTugHomeView();
        if (typeof window.openBasketExportModal === "function") {
          window.openBasketExportModal();
        }
      });
    }

    const cardTags = byId("tugHomeCardTags");
    if (cardTags) {
      cardTags.addEventListener("click", () => {
        if (typeof window.openTagManagerModal === "function") {
          window.openTagManagerModal();
        }
      });
    }

    const chipButtons = document.querySelectorAll("#tugHomePanel [data-tug-node]");
    chipButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const node = btn.getAttribute("data-tug-node");
        closeTugHomeView({ keepOtherPanels: true });
        if (node && typeof window.applyFolderNode === "function") {
          window.applyFolderNode(node);
        }
      });
    });

    const chipDedup = byId("tugHomeChipDedup");
    if (chipDedup) {
      chipDedup.addEventListener("click", () => {
        if (typeof window.openDedupCenterModal === "function") {
          window.openDedupCenterModal();
        }
      });
    }

    const chipPrefs = byId("tugHomeChipPrefs");
    if (chipPrefs) {
      chipPrefs.addEventListener("click", () => {
        if (typeof window.openEaglePreferencesModal === "function") {
          window.openEaglePreferencesModal("general");
        }
      });
    }

    const more = byId("tugHomeMore");
    const moreList = more ? more.querySelector(".tug-home-more-list") : null;
    if (more && moreList) {
      moreList.addEventListener("click", () => {
        more.open = false;
      });
      document.addEventListener("click", (ev) => {
        if (more.open && !more.contains(ev.target)) more.open = false;
      });
    }

    const homeInput = byId("tugHomeSearchInput");
    if (homeInput) {
      homeInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.isComposing) {
          ev.preventDefault();
          runQuickSearch();
        }
      });
    }

    const startPref = byId("tugHomeStartPref");
    if (startPref) {
      startPref.checked = safeStorageGet(KEY_ON_START) === "1";
      startPref.addEventListener("change", () => {
        safeStorageSet(KEY_ON_START, startPref.checked ? "1" : "0");
      });
    }

    // 顶栏搜索输入或展开筛选、点击全选时自动平滑退出首页
    const globalInput = byId("globalSearchInput");
    if (globalInput) {
      globalInput.addEventListener("input", () => {
        if (isHomeOpen && String(globalInput.value || "").trim()) {
          closeTugHomeView();
        }
      });
    }

    const filterBtn = byId("btnToggleFilterPanel");
    if (filterBtn) {
      filterBtn.addEventListener("click", () => {
        if (isHomeOpen) closeTugHomeView();
      });
    }

    const selectAll = byId("selectAllCheckbox");
    if (selectAll) {
      selectAll.addEventListener("change", () => {
        if (isHomeOpen) closeTugHomeView();
      });
    }

    // 键盘交互分层：/ 在首页直达主搜索胶囊；Esc 先收起主菜单/浮层，再退回题目列表
    document.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && isHomeOpen) {
          if (isEditableTarget(ev.target) || hasBlockingOverlay()) return;
          const menu = byId("eagleAppMainMenu");
          if (menu && !menu.classList.contains("hidden")) return;
          const input = byId("tugHomeSearchInput");
          if (input) {
            ev.preventDefault();
            ev.stopPropagation();
            input.focus();
          }
          return;
        }

        if (ev.key !== "Escape" || !isHomeOpen) return;
        const menu = byId("eagleAppMainMenu");
        if (menu && !menu.classList.contains("hidden")) {
          if (typeof window.hideEagleAppMainMenu === "function") {
            ev.preventDefault();
            ev.stopPropagation();
            window.hideEagleAppMainMenu();
          }
          return;
        }
        if (hasBlockingOverlay()) return;
        const more = byId("tugHomeMore");
        if (more && more.open) {
          ev.preventDefault();
          ev.stopPropagation();
          more.open = false;
          return;
        }
        const active = document.activeElement;
        if (active && active.id === "tugHomeSearchInput" && active.value) {
          active.value = "";
          return;
        }
        closeTugHomeView();
      },
      true
    );

    bindNavigationHooks();

    // 观察主工作台实时数字与面板切换
    const watchIds = [
      "headerBasketCount",
      "matchedQuestionCount",
      "menuBadgeTagCount",
      "menuBadgeRecent",
      "menuBadgeNeedTags",
      "menuBadgeOneNote",
      "menuBadgeTrash",
      "eagleVersionBadge",
      "eagleMenuVersionPill",
      "folderTreeContainer",
    ];
    if (typeof MutationObserver === "function") {
      const basketCount = byId("headerBasketCount");
      if (basketCount) {
        lastBasketCount = parseCount(basketCount) || 0;
        const basketObserver = new MutationObserver(() => {
          syncToolbarHints();
          pulseBasketChange();
          if (isHomeOpen) scheduleSync();
        });
        basketObserver.observe(basketCount, { childList: true, characterData: true, subtree: true });
      }

      const statsObserver = new MutationObserver(() => {
        if (isHomeOpen) scheduleSync();
      });
      watchIds.forEach((id) => {
        if (id === "headerBasketCount") return;
        const el = byId(id);
        if (el) {
          statsObserver.observe(el, { childList: true, characterData: true, subtree: id === "folderTreeContainer" });
        }
      });

      const search = byId("globalSearchInput");
      if (search) {
        const phObserver = new MutationObserver(() => {
          if (!search.getAttribute("placeholder")) {
            search.setAttribute("placeholder", DEFAULT_SEARCH_HINT);
          }
        });
        phObserver.observe(search, { attributes: true, attributeFilter: ["placeholder"] });
      }

      // 切到回收站或 OneNote 时间轴时自动隐藏首页
      const panelObserver = new MutationObserver(() => {
        if (!isHomeOpen) return;
        const recycle = byId("recycleBinPanel");
        const timeline = byId("onenoteTimelinePanel");
        if (
          (recycle && !recycle.classList.contains("hidden")) ||
          (timeline && !timeline.classList.contains("hidden"))
        ) {
          closeTugHomeView({ keepOtherPanels: true });
        }
      });
      ["recycleBinPanel", "onenoteTimelinePanel"].forEach((id) => {
        const el = byId(id);
        if (el) panelObserver.observe(el, { attributes: true, attributeFilter: ["class"] });
      });

      // 首页处于开启态时持续保持题目列表隐藏，避免超过启动保护期后同屏叠加（#120）。
      const list = byId("questionListContainer");
      if (list) {
        const listObserver = new MutationObserver(() => {
          if (isHomeOpen && !list.classList.contains("hidden")) {
            list.classList.add("hidden");
          }
        });
        listObserver.observe(list, { attributes: true, attributeFilter: ["class"] });
      }
    }
  }

  function start() {
    window.openTugHomeView = openTugHomeView;
    window.closeTugHomeView = closeTugHomeView;
    window.toggleTugHomeView = toggleTugHomeView;

    bindEvents();
    bindCardSheen();
    initBackToTopButton();
    syncHomeStats();

    const params = new URLSearchParams(window.location.search || "");
    const forceHome = params.get("home") === "1";
    const wantOnStart = safeStorageGet(KEY_ON_START) === "1";
    const firstVisit = safeStorageGet(KEY_SEEN) === null;

    if (forceHome || wantOnStart || firstVisit) {
      openTugHomeView({ isBoot: true });
    } else {
      updateToggleButtonState();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
