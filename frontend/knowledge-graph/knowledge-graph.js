(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const WB_QUEUE_KEY = "tiyouju_wb_pending_queue_v1";

  const STRENGTH_META = {
    hard: { label: "硬前置", chipClass: "is-hard", marker: "url(#kgArrowHard)" },
    soft: { label: "软前置", chipClass: "is-soft", marker: "url(#kgArrowSoft)" },
    cooccurrence: { label: "综合题共现", chipClass: "is-co", marker: "" },
    contrast: { label: "易混辨析", chipClass: "is-contrast", marker: "url(#kgArrowContrast)" },
    related_method: { label: "解题方法", chipClass: "is-method", marker: "url(#kgArrowMethod)" },
  };

  const TYPE_LABELS = {
    conceptual: "概念理解",
    procedural: "运算推导",
    reasoning: "逻辑证明",
    application: "综合应用",
    modeling: "数学建模",
    knowledge: "知识点",
    method: "解题方法",
  };

  const state = {
    whiteboardEnabled: true,
    packs: [],
    packId: "",
    packMeta: null,
    subject: "",
    mode: "focus",
    focusId: "",
    selectedId: "",
    gradeFilter: "",
    domainFilter: "",
    onlyWithQuestions: false,
    searchQuery: "",
    upDepth: 2,
    downDepth: 1,
    includeSoft: true,
    includeCooccurrence: true,
    traceMode: false,
    indexNodes: [],
    graphData: null,
    layout: null,
    selectedEdge: null,
    transform: { scale: 1, tx: 0, ty: 0 },
    isPanning: false,
    panStart: { x: 0, y: 0, tx: 0, ty: 0 },
    toastTimer: 0,
    detailRequestSeq: 0,
    graphRequestSeq: 0,
    uploadPrimaryFile: null,
  };

  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) node.setAttribute(k, String(v));
    }
    return node;
  }

  function showToast(message, tone = "info") {
    const box = $("kgToast");
    if (!box) return;
    box.textContent = message;
    box.className = `kg-toast${tone === "error" ? " is-error" : tone === "success" ? " is-success" : ""}`;
    box.hidden = false;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
      box.hidden = true;
    }, 3200);
  }

  function renderMathSafe(container) {
    if (!container || typeof window.renderMathInElement !== "function") return;
    try {
      window.renderMathInElement(container, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
          { left: "\\(", right: "\\)", display: false },
          { left: "\\[", right: "\\]", display: true },
        ],
        throwOnError: false,
      });
    } catch (_) {
      /* keep raw text */
    }
  }

  async function apiJson(url, { method = "GET", body } = {}) {
    const headers = { Accept: "application/json", "X-QB-Request": "1" };
    const init = { method, headers, cache: "no-store" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const resp = await fetch(url, init);
    const text = await resp.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = { error: text };
      }
    }
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${resp.status}）`);
      err.pluginDisabled = Boolean(data.plugin_disabled);
      throw err;
    }
    return data;
  }

  function openWhiteboardForQuestionIds(questionIds) {
    const ids = Array.from(new Set((questionIds || []).map(String).filter(Boolean)));
    if (!ids.length) {
      showToast("当前没有可送入白板的已入库真题", "error");
      return;
    }
    try {
      sessionStorage.setItem(WB_QUEUE_KEY, JSON.stringify(ids));
      window.location.href = `/whiteboard?qid=${encodeURIComponent(ids[0])}&qqueue=session`;
    } catch (_) {
      const subset = ids.slice(0, 50);
      window.location.href = `/whiteboard?qids=${subset.map((id) => encodeURIComponent(id)).join(",")}`;
    }
  }

  function truncate(text, maxLen) {
    const str = String(text || "");
    return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
  }

  function applyTransform() {
    const vp = $("kgViewport");
    if (!vp) return;
    const { scale, tx, ty } = state.transform;
    vp.setAttribute("transform", `translate(${tx}, ${ty}) scale(${scale})`);
  }

  function fitCanvasToGraph() {
    const svg = $("kgSvg");
    if (!svg || !state.layout || !window.TugKnowledgeGraphLayout) return;
    const rect = svg.getBoundingClientRect();
    state.transform = window.TugKnowledgeGraphLayout.computeFitTransform(
      state.layout.bounds,
      rect.width || 900,
      rect.height || 620,
      26
    );
    applyTransform();
  }

  function zoomByFactor(factor, anchorClientX, anchorClientY) {
    const svg = $("kgSvg");
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const cx = anchorClientX != null ? anchorClientX - rect.left : rect.width / 2;
    const cy = anchorClientY != null ? anchorClientY - rect.top : rect.height / 2;
    const prevScale = state.transform.scale;
    const nextScale = Math.max(0.22, Math.min(2.4, prevScale * factor));
    const ratio = nextScale / prevScale;
    state.transform.tx = cx - (cx - state.transform.tx) * ratio;
    state.transform.ty = cy - (cy - state.transform.ty) * ratio;
    state.transform.scale = nextScale;
    applyTransform();
  }

  function openDialogById(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.showModal === "function") {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute("open", "open");
    }
  }

  function closeDialogById(id) {
    const dlg = $(id);
    if (!dlg) return;
    if (typeof dlg.close === "function" && dlg.open) dlg.close();
    else dlg.removeAttribute("open");
  }

  function updateUrlParams() {
    if (!window.history?.replaceState) return;
    const u = new URL(window.location.href);
    if (state.packId) u.searchParams.set("pack", state.packId);
    if (state.subject) u.searchParams.set("subject", state.subject);
    if (state.focusId) u.searchParams.set("topic", state.focusId);
    else u.searchParams.delete("topic");
    window.history.replaceState(null, "", u.toString());
  }

  /* ---------- Left Sidebar Rendering ---------- */
  function renderSidebarList() {
    const listEl = $("kgNodeList");
    if (!listEl) return;
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.indexNodes.filter((n) => {
      if (state.onlyWithQuestions && !(n.q_count > 0)) return false;
      if (state.gradeFilter !== "" && String(n.grade ?? "") !== String(state.gradeFilter)) return false;
      if (state.domainFilter && n.domain !== state.domainFilter) return false;
      if (q) {
        const hay = `${n.name} ${n.chapter || ""} ${n.domain || ""} ${n.grade_label || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const frag = document.createDocumentFragment();
    if (!filtered.length) {
      const empty = el("p", "kg-insp-desc", "当前筛选条件下没有匹配的知识点。");
      empty.style.padding = "12px";
      frag.append(empty);
      listEl.replaceChildren(frag);
      return;
    }

    let lastGroup = "";
    const capped = filtered.slice(0, 400);
    for (const item of capped) {
      const groupName = item.grade_label !== "未分学段" ? item.grade_label : item.domain || "知识点";
      if (groupName !== lastGroup) {
        lastGroup = groupName;
        frag.append(el("div", "kg-list-group-label", groupName));
      }
      const btn = el("button", `kg-list-item${item.id === state.focusId ? " is-active" : ""}`);
      btn.type = "button";
      btn.dataset.topicId = item.id;
      const main = el("div", "kg-list-item-main");
      main.append(el("div", "kg-list-item-name", item.name));
      const subText = item.chapter || item.domain || "";
      if (subText) main.append(el("div", "kg-list-item-sub", subText));

      const badge = el(
        "span",
        `kg-q-badge${item.q_count > 0 ? "" : " is-zero"}`,
        item.q_count > 0 ? `${item.q_count} 题` : "0"
      );
      btn.append(main, badge);
      btn.addEventListener("click", () => {
        void focusNode(item.id);
      });
      frag.append(btn);
    }

    if (filtered.length > capped.length) {
      const more = el(
        "div",
        "kg-list-group-label",
        `仅显示前 ${capped.length} / ${filtered.length} 个知识点，请用上方搜索或学段筛选缩小范围`
      );
      frag.append(more);
    }
    listEl.replaceChildren(frag);
  }

  /* ---------- SVG Graph Rendering ---------- */
  function hideEdgeCard() {
    state.selectedEdge = null;
    const card = $("kgEdgeCard");
    if (card) card.hidden = true;
    document.querySelectorAll(".kg-edge-group.is-selected").forEach((g) => g.classList.remove("is-selected"));
  }

  function showEdgeCard(edge, nodeNameById) {
    state.selectedEdge = edge;
    const card = $("kgEdgeCard");
    if (!card) return;
    const meta = STRENGTH_META[edge.strength] || STRENGTH_META.hard;
    const badge = $("kgEdgeBadge");
    badge.className = `kg-tag-chip ${meta.chipClass}`;
    badge.textContent = meta.label;

    const srcName = nodeNameById.get(String(edge.source)) || edge.source;
    const dstName = nodeNameById.get(String(edge.target)) || edge.target;
    $("kgEdgeRoute").textContent =
      edge.strength === "cooccurrence" ? `${srcName}  ↔  ${dstName}` : `${srcName}  →  ${dstName}`;
    $("kgEdgeReason").textContent =
      edge.reason ||
      (edge.strength === "hard"
        ? "先修前置依赖：建议先掌握源知识点，再攻克目标知识点。"
        : "知识关联边。");

    const actions = $("kgEdgeCardActions");
    actions.replaceChildren();
    if (edge.strength === "cooccurrence" && Array.isArray(edge.question_ids) && edge.question_ids.length) {
      if (state.whiteboardEnabled) {
        const wbBtn = el("button", "kg-btn is-primary is-sm", `去白板刷这 ${edge.question_ids.length} 道综合题`);
        wbBtn.type = "button";
        wbBtn.addEventListener("click", () => openWhiteboardForQuestionIds(edge.question_ids));
        actions.append(wbBtn);
      }
      const firstQBtn = el("a", "kg-btn is-sm", "在题库查看首题");
      firstQBtn.href = `/eagle?q=${encodeURIComponent(edge.question_ids[0])}`;
      actions.append(firstQBtn);
    }
    if (edge.editable && edge.custom_edge_id) {
      const delBtn = el("button", "kg-btn is-danger is-sm", "删除这条自定义边");
      delBtn.type = "button";
      delBtn.addEventListener("click", () => {
        void handleDeleteEdge(edge.custom_edge_id);
      });
      actions.append(delBtn);
    }
    card.hidden = false;
  }

  function renderGraphCanvas() {
    const svg = $("kgSvg");
    const colLayer = $("kgColumnsLayer");
    const edgeLayer = $("kgEdgesLayer");
    const nodeLayer = $("kgNodesLayer");
    const emptyStage = $("kgEmptyStage");
    if (!svg || !colLayer || !edgeLayer || !nodeLayer) return;

    hideEdgeCard();
    svg.classList.toggle("is-trace-mode", Boolean(state.traceMode));

    const gdata = state.graphData;
    if (!gdata || !Array.isArray(gdata.nodes) || !gdata.nodes.length) {
      colLayer.replaceChildren();
      edgeLayer.replaceChildren();
      nodeLayer.replaceChildren();
      if (emptyStage) {
        emptyStage.hidden = false;
        const isEditable = Boolean(state.packMeta?.editable);
        $("kgEmptyTitle").textContent = isEditable ? "自建图谱还是空的" : "当前筛选下暂无节点";
        $("kgEmptyBody").textContent = isEditable
          ? "点击下方按钮新增第一个知识点，再用右侧抽屉连接先修关系边。"
          : "你可以切换「仅看已有真题」筛选，或导入 cn-math-taxonomy 课标知识图谱包体验完整先修网络。";
        $("kgEmptyCreateNodeBtn").hidden = !isEditable;
      }
      return;
    }

    if (emptyStage) emptyStage.hidden = true;
    const layout = window.TugKnowledgeGraphLayout.computeLayout(gdata);
    state.layout = layout;

    const nodeNameById = new Map(layout.nodes.map((n) => [String(n.id), n.name]));

    // 1) Column architectural guides
    const colFrag = document.createDocumentFragment();
    const bandTop = 26;
    const bandHeight = Math.max(240, layout.bounds.height - 46);
    for (const col of layout.columns) {
      const rect = svgEl("rect", {
        x: col.x - 14,
        y: bandTop,
        width: col.width + 28,
        height: bandHeight,
        rx: 14,
        class: `kg-col-band${col.isFocusCol ? " is-focus" : ""}`,
      });
      const label = svgEl("text", {
        x: col.x + col.width / 2,
        y: bandTop + 22,
        "text-anchor": "middle",
        class: `kg-col-title${col.isFocusCol ? " is-focus" : ""}`,
      });
      label.textContent = `${col.label} (${col.count})`;
      colFrag.append(rect, label);
    }
    colLayer.replaceChildren(colFrag);

    // 2) Directed & co-occurrence edges
    const edgeFrag = document.createDocumentFragment();
    for (const edge of layout.edges) {
      const strength = String(edge.strength || "hard");
      const meta = STRENGTH_META[strength] || STRENGTH_META.hard;
      const isSpine = Boolean(edge.on_hard_spine);
      const g = svgEl("g", {
        class: `kg-edge-group${isSpine ? " is-spine" : ""}`,
        "data-edge-key": edge.edgeKey,
      });

      const hit = svgEl("path", { d: edge.pathD, class: "kg-edge-hit" });
      const markerEnd =
        strength === "cooccurrence" ? "" : state.traceMode && isSpine ? "url(#kgArrowSpine)" : meta.marker;
      const strokePath = svgEl("path", {
        d: edge.pathD,
        class: `kg-edge-path is-${strength}`,
        ...(markerEnd ? { "marker-end": markerEnd } : {}),
      });
      if (strength === "cooccurrence" && edge.weight > 1) {
        strokePath.style.strokeWidth = `${Math.min(5.2, 1.8 + Math.log2(edge.weight + 1) * 1.1)}px`;
      }

      g.append(hit, strokePath);

      if (strength === "cooccurrence" && edge.weight > 0) {
        const pillText = `共考 ${edge.weight} 题`;
        const pw = pillText.length * 8 + 14;
        const pillRect = svgEl("rect", {
          x: edge.mx - pw / 2,
          y: edge.my - 10,
          width: pw,
          height: 20,
          rx: 10,
          class: "kg-edge-pill-bg",
        });
        const pillLbl = svgEl("text", {
          x: edge.mx,
          y: edge.my + 3.5,
          "text-anchor": "middle",
          class: "kg-edge-pill-text",
        });
        pillLbl.textContent = pillText;
        g.append(pillRect, pillLbl);
      }

      g.addEventListener("click", (evt) => {
        evt.stopPropagation();
        document.querySelectorAll(".kg-edge-group.is-selected").forEach((n) => n.classList.remove("is-selected"));
        g.classList.add("is-selected");
        showEdgeCard(edge, nodeNameById);
      });
      edgeFrag.append(g);
    }
    edgeLayer.replaceChildren(edgeFrag);

    // 3) Topic cards
    const nodeFrag = document.createDocumentFragment();
    for (const node of layout.nodes) {
      const isFocus = String(node.id) === String(state.focusId);
      const isSelected = String(node.id) === String(state.selectedId);
      const hasQ = Number(node.question_count || 0) > 0;
      const classes = [
        "kg-node-group",
        isFocus ? "is-focus" : "",
        isSelected ? "is-selected" : "",
        hasQ ? "has-questions" : "",
        node.on_hard_spine ? "is-spine" : "",
      ]
        .filter(Boolean)
        .join(" ");

      const g = svgEl("g", {
        class: classes,
        transform: `translate(${node.x}, ${node.y})`,
        "data-node-id": node.id,
      });

      const card = svgEl("rect", {
        x: 0,
        y: 0,
        width: node.width,
        height: node.height,
        rx: 11,
        class: "kg-node-card",
      });

      const accent = svgEl("rect", {
        x: 0,
        y: 8,
        width: 4,
        height: node.height - 16,
        rx: 2,
        class: "kg-node-accent",
      });

      const title = svgEl("text", {
        x: 14,
        y: 27,
        class: "kg-node-title",
      });
      title.textContent = truncate(node.name, 14);

      const metaLine = svgEl("text", {
        x: 14,
        y: 47,
        class: "kg-node-meta",
      });
      const subParts = [];
      if (node.grade_label && node.grade_label !== "未分学段") subParts.push(node.grade_label);
      if (node.domain) subParts.push(node.domain);
      metaLine.textContent = truncate(subParts.join(" · ") || node.chapter || "知识点", 20);

      const footLine = svgEl("text", {
        x: 14,
        y: 63,
        class: "kg-node-meta",
      });
      footLine.textContent = `前置 ${node.prereq_count || 0} · 后续 ${node.dependent_count || 0}`;

      g.append(card, accent, title, metaLine, footLine);

      if (hasQ) {
        const qLabel = `${node.question_count} 题`;
        const qw = qLabel.length * 7.5 + 14;
        const qPill = svgEl("rect", {
          x: node.width - qw - 10,
          y: node.height - 24,
          width: qw,
          height: 18,
          rx: 9,
          class: "kg-node-qpill",
        });
        const qTxt = svgEl("text", {
          x: node.width - qw / 2 - 10,
          y: node.height - 11.5,
          "text-anchor": "middle",
          class: "kg-node-qpill-text",
        });
        qTxt.textContent = qLabel;
        g.append(qPill, qTxt);
      }

      g.addEventListener("click", (evt) => {
        evt.stopPropagation();
        selectNodeOnCanvas(node.id);
      });
      g.addEventListener("dblclick", (evt) => {
        evt.stopPropagation();
        void focusNode(node.id);
      });
      nodeFrag.append(g);
    }
    nodeLayer.replaceChildren(nodeFrag);
    fitCanvasToGraph();
  }

  function selectNodeOnCanvas(topicId) {
    state.selectedId = String(topicId);
    document.querySelectorAll(".kg-node-group").forEach((g) => {
      g.classList.toggle("is-selected", g.getAttribute("data-node-id") === state.selectedId);
    });
    void loadNodeDetail(state.selectedId);
  }

  /* ---------- Right Inspector Rendering ---------- */
  function renderInspector(detail) {
    const body = $("kgInspectorBody");
    if (!body) return;
    if (!detail || !detail.topic) {
      body.replaceChildren(el("p", "kg-insp-desc", "未选中任何知识点。"));
      return;
    }

    const topic = detail.topic;
    const frag = document.createDocumentFragment();

    // Header
    const header = el("div", "kg-insp-header");
    const badges = el("div", "kg-insp-badges");
    if (topic.grade_label && topic.grade_label !== "未分学段") {
      badges.append(el("span", "kg-tag-chip is-emerald", topic.grade_label));
    }
    if (topic.domain) badges.append(el("span", "kg-tag-chip", topic.domain));
    if (topic.type) badges.append(el("span", "kg-tag-chip", TYPE_LABELS[topic.type] || topic.type));
    header.append(badges);
    header.append(el("h2", "kg-insp-title", topic.name));
    if (topic.chapter) header.append(el("div", "kg-insp-chapter", topic.chapter));
    if (topic.description) header.append(el("p", "kg-insp-desc", topic.description));

    const actRow = el("div", "kg-insp-actions");
    if (String(topic.id) !== String(state.focusId) || state.mode !== "focus") {
      const focusBtn = el("button", "kg-btn is-primary is-sm", "以此点为焦点追根");
      focusBtn.type = "button";
      focusBtn.addEventListener("click", () => {
        state.mode = "focus";
        syncModeButtons();
        void focusNode(topic.id);
      });
      actRow.append(focusBtn);
    }
    const edgeBtn = el("button", "kg-btn is-sm", "+ 添加关系边");
    edgeBtn.type = "button";
    edgeBtn.addEventListener("click", () => openAddEdgeModal(topic.id));
    actRow.append(edgeBtn);
    header.append(actRow);
    frag.append(header);

    // Linked Question Bank & Whiteboard launch
    const qSec = el("section", "kg-section");
    const qHead = el("div", "kg-section-head");
    qHead.append(el("h3", "kg-section-title", `关联题库真题（${detail.question_count || 0}）`));
    qSec.append(qHead);

    // Tag alignment pills
    if (!detail.is_virtual) {
      const bindBar = el("div", "kg-bind-bar");
      for (const bt of detail.bound_tags || []) {
        const pill = el("span", "kg-bound-pill");
        pill.append(document.createTextNode(`${bt.name}${bt.source === "auto" ? " · 自动" : ""}`));
        const rm = el("button", "", "×");
        rm.type = "button";
        rm.title = "解除与此题库标签的绑定";
        rm.addEventListener("click", () => void updateTagBinding(topic.id, bt.id, "unbind"));
        pill.append(rm);
        bindBar.append(pill);
      }
      if (!(detail.bound_tags || []).length) {
        bindBar.append(el("span", "kg-rel-reason", "暂未自动匹配到同名题库标签，可手动绑定："));
      }
      qSec.append(bindBar);

      if (Array.isArray(detail.available_tags) && detail.available_tags.length) {
        const boundIds = new Set((detail.bound_tags || []).map((b) => String(b.id)));
        const unmapped = detail.available_tags.filter((t) => !boundIds.has(String(t.id)));
        if (unmapped.length) {
          const picker = el("div", "kg-bind-picker");
          const sel = el("select", "kg-select");
          sel.append(el("option", "", "选择本地题库标签进行关联…"));
          for (const tag of unmapped.slice(0, 300)) {
            const opt = el("option", "", `${tag.name}（${tag.question_count} 题）`);
            opt.value = tag.id;
            sel.append(opt);
          }
          const addBindBtn = el("button", "kg-btn is-sm", "绑定");
          addBindBtn.type = "button";
          addBindBtn.addEventListener("click", () => {
            if (sel.value) void updateTagBinding(topic.id, sel.value, "bind");
          });
          picker.append(sel, addBindBtn);
          qSec.append(picker);
        }
      }
    }

    // Whiteboard CTAs
    const wbRow = el("div", "kg-insp-actions");
    if (state.whiteboardEnabled && (detail.question_ids || []).length) {
      const wbNodeBtn = el("button", "kg-btn is-primary is-sm", `去白板刷本节点 ${detail.question_ids.length} 题`);
      wbNodeBtn.type = "button";
      wbNodeBtn.addEventListener("click", () => openWhiteboardForQuestionIds(detail.question_ids));
      wbRow.append(wbNodeBtn);
    }
    if (
      state.whiteboardEnabled &&
      (detail.chain_question_ids || []).length > (detail.question_ids || []).length
    ) {
      const wbChainBtn = el(
        "button",
        "kg-btn is-soft is-sm",
        `刷整条先修链 ${detail.chain_question_ids.length} 题`
      );
      wbChainBtn.type = "button";
      wbChainBtn.addEventListener("click", () => openWhiteboardForQuestionIds(detail.chain_question_ids));
      wbRow.append(wbChainBtn);
    }
    if (wbRow.childNodes.length) qSec.append(wbRow);

    // Question preview cards
    if ((detail.questions || []).length) {
      const qList = el("div", "kg-question-list");
      for (const q of detail.questions) {
        const card = el("div", "kg-q-card");
        const meta = el("div", "kg-q-card-meta");
        meta.append(
          el("span", "", `${q.source_filename} · 第 ${q.number} 题`),
          el("span", "", q.question_type || "")
        );
        const stem = el("div", "kg-q-card-stem", q.stem_preview);
        const qActs = el("div", "kg-q-card-actions");
        const locLink = el("a", "kg-btn is-sm", "在题库定位");
        locLink.href = `/eagle?q=${encodeURIComponent(q.id)}`;
        qActs.append(locLink);
        if (state.whiteboardEnabled) {
          const singleWb = el("button", "kg-btn is-soft is-sm", "白板单刷");
          singleWb.type = "button";
          singleWb.addEventListener("click", () => openWhiteboardForQuestionIds([q.id]));
          qActs.append(singleWb);
        }
        card.append(meta, stem, qActs);
        qList.append(card);
      }
      qSec.append(qList);
    }
    frag.append(qSec);

    // Prerequisites
    if ((detail.prerequisites || []).length) {
      frag.append(renderRelationSection(`前置依赖（${detail.prerequisites.length}）`, detail.prerequisites));
    }

    // Dependents
    if ((detail.dependents || []).length) {
      frag.append(renderRelationSection(`后续延伸（${detail.dependents.length}）`, detail.dependents));
    }

    // Co-occurrence
    if ((detail.cooccurrences || []).length) {
      const coSec = el("section", "kg-section");
      coSec.append(el("h3", "kg-section-title", `综合题高频联结（${detail.cooccurrences.length}）`));
      const list = el("div", "kg-rel-list");
      for (const co of detail.cooccurrences) {
        const card = el("div", "kg-rel-card");
        const top = el("div", "kg-rel-top");
        const btn = el("button", "kg-rel-name", co.name);
        btn.type = "button";
        btn.addEventListener("click", () => void focusNode(co.id));
        top.append(btn, el("span", "kg-tag-chip is-co", `共考 ${co.weight} 题`));
        card.append(top);
        if (state.whiteboardEnabled && (co.question_ids || []).length) {
          const act = el("div", "kg-q-card-actions");
          const wbCo = el("button", "kg-btn is-soft is-sm", `去白板刷这 ${co.question_ids.length} 道综合题`);
          wbCo.type = "button";
          wbCo.addEventListener("click", () => openWhiteboardForQuestionIds(co.question_ids));
          act.append(wbCo);
          card.append(act);
        }
        list.append(card);
      }
      coSec.append(list);
      frag.append(coSec);
    }

    // Mastery Criteria
    if (Array.isArray(topic.mastery_criteria) && topic.mastery_criteria.length) {
      const mcSec = el("section", "kg-section");
      mcSec.append(el("h3", "kg-section-title", "掌握标准"));
      const ul = el("ul", "kg-criteria-list");
      for (const c of topic.mastery_criteria) ul.append(el("li", "", c));
      mcSec.append(ul);
      frag.append(mcSec);
    }

    // Diagnostic Self-Check
    if (topic.diagnostic_question && topic.diagnostic_question.question) {
      const details = el("details", "kg-diag-box");
      details.append(el("summary", "", "诊断自测一题（点击展开）"));
      details.append(el("div", "kg-diag-q", topic.diagnostic_question.question));
      if (topic.diagnostic_question.answer) {
        const ansBox = el("div", "kg-diag-a", `参考答案：${topic.diagnostic_question.answer}`);
        ansBox.hidden = true;
        const toggleAns = el("button", "kg-btn is-sm", "显示参考答案");
        toggleAns.type = "button";
        toggleAns.addEventListener("click", () => {
          ansBox.hidden = !ansBox.hidden;
          toggleAns.textContent = ansBox.hidden ? "显示参考答案" : "隐藏参考答案";
        });
        details.append(toggleAns, ansBox);
      }
      frag.append(details);
    }

    // Curriculum Standards
    if (Array.isArray(topic.standards_resolved) && topic.standards_resolved.length) {
      const stdSec = el("section", "kg-section");
      stdSec.append(el("h3", "kg-section-title", "国家课程标准引用"));
      const list = el("div", "kg-rel-list");
      for (const s of topic.standards_resolved) {
        const card = el("div", "kg-rel-card");
        card.append(el("div", "kg-rel-reason", s.id));
        if (s.text) card.append(el("div", "kg-q-card-stem", s.text));
        list.append(card);
      }
      stdSec.append(list);
      frag.append(stdSec);
    }

    body.replaceChildren(frag);
    renderMathSafe(body);
  }

  function renderRelationSection(title, items) {
    const sec = el("section", "kg-section");
    sec.append(el("h3", "kg-section-title", title));
    const list = el("div", "kg-rel-list");
    for (const item of items) {
      const meta = STRENGTH_META[item.strength] || STRENGTH_META.hard;
      const card = el("div", "kg-rel-card");
      const top = el("div", "kg-rel-top");
      const nameBtn = el("button", "kg-rel-name", item.name);
      nameBtn.type = "button";
      nameBtn.addEventListener("click", () => void focusNode(item.id));
      const right = el("div", "kg-insp-badges");
      right.append(el("span", `kg-tag-chip ${meta.chipClass}`, meta.label));
      if (item.question_count > 0) {
        right.append(el("span", "kg-tag-chip is-emerald", `${item.question_count} 题`));
      }
      if (item.editable && item.custom_edge_id) {
        const del = el("button", "kg-btn is-danger is-sm", "删");
        del.type = "button";
        del.addEventListener("click", () => void handleDeleteEdge(item.custom_edge_id));
        right.append(del);
      }
      top.append(nameBtn, right);
      card.append(top);
      if (item.reason) card.append(el("div", "kg-rel-reason", item.reason));
      list.append(card);
    }
    sec.append(list);
    return sec;
  }

  /* ---------- Data Fetching ---------- */
  async function loadPacks({ preferPackId = "", preferTopicId = "" } = {}) {
    const res = await apiJson("/api/knowledge-graph/packs");
    state.packs = Array.isArray(res.packs) ? res.packs : [];
    const sel = $("kgPackSelect");
    sel.replaceChildren();
    for (const p of state.packs) {
      const opt = el("option", "", `${p.name}（${p.topic_count} 点）`);
      opt.value = p.id;
      sel.append(opt);
    }
    const chosen =
      (preferPackId && state.packs.some((p) => p.id === preferPackId) && preferPackId) ||
      (state.packId && state.packs.some((p) => p.id === state.packId) && state.packId) ||
      res.default_pack_id ||
      state.packs[0]?.id ||
      "";
    state.packId = chosen;
    sel.value = chosen;
    if (chosen) {
      await loadPackIndex(chosen, { preferTopicId });
    }
  }

  async function loadPackIndex(packId, { subject = "", preferTopicId = "" } = {}) {
    const qs = subject ? `?subject=${encodeURIComponent(subject)}` : "";
    const res = await apiJson(`/api/knowledge-graph/packs/${encodeURIComponent(packId)}/index${qs}`);
    state.packMeta = res.pack;
    state.subject = res.subject || "";
    state.indexNodes = Array.isArray(res.nodes) ? res.nodes : [];

    // Subjects selector
    const subjSel = $("kgSubjectSelect");
    subjSel.replaceChildren();
    const subjects = Array.isArray(res.subjects) ? res.subjects : [];
    if (subjects.length > 1) {
      for (const s of subjects) {
        const opt = el("option", "", `${s.label} (${s.count})`);
        opt.value = s.code;
        subjSel.append(opt);
      }
      subjSel.value = state.subject;
      subjSel.hidden = false;
    } else {
      subjSel.hidden = true;
    }

    // Grades & domains filters
    const gradeSel = $("kgGradeFilter");
    gradeSel.replaceChildren(el("option", "", "全部学段"));
    gradeSel.firstChild.value = "";
    for (const g of res.grades || []) {
      const opt = el("option", "", `${g.label} (${g.count})`);
      opt.value = String(g.grade);
      gradeSel.append(opt);
    }
    state.gradeFilter = "";

    const domSel = $("kgDomainFilter");
    domSel.replaceChildren(el("option", "", "全部领域"));
    domSel.firstChild.value = "";
    for (const d of res.domains || []) {
      const opt = el("option", "", `${d.name} (${d.count})`);
      opt.value = d.name;
      domSel.append(opt);
    }
    state.domainFilter = "";

    // Topbar pack-specific buttons
    $("kgAddNodeTopBtn").hidden = !res.pack?.editable;
    $("kgDeletePackBtn").hidden = Boolean(res.pack?.is_virtual);

    // Attribution / license notice
    const attrBar = $("kgAttributionBar");
    if (res.pack?.attribution || res.pack?.source_repo) {
      attrBar.replaceChildren();
      attrBar.append(document.createTextNode(res.pack.attribution || `协议：${res.pack.license || ""}`));
      if (res.pack.source_repo) {
        attrBar.append(document.createTextNode(" · "));
        const link = el("a", "", "原仓库");
        link.href = res.pack.source_repo;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        attrBar.append(link);
      }
      attrBar.hidden = false;
    } else {
      attrBar.hidden = true;
    }

    // Stats line
    const st = res.stats || {};
    $("kgStatsRow").textContent = `共 ${st.total_nodes || 0} 知识点 · 已关联 ${st.matched_nodes || 0} 点 / ${st.linked_questions || 0} 题`;

    const validIds = new Set(state.indexNodes.map((n) => n.id));
    if (preferTopicId && validIds.has(preferTopicId)) {
      state.focusId = preferTopicId;
    } else if (!validIds.has(state.focusId)) {
      state.focusId = "";
    }

    renderSidebarList();
    await loadGraph();
  }

  async function loadGraph() {
    if (!state.packId) return;
    const reqId = ++state.graphRequestSeq;
    const p = new URLSearchParams();
    if (state.subject) p.set("subject", state.subject);
    p.set("mode", state.mode);
    if (state.focusId) p.set("focus_id", state.focusId);
    p.set("up_depth", String(state.upDepth));
    p.set("down_depth", String(state.downDepth));
    p.set("include_soft", state.includeSoft ? "1" : "0");
    p.set("include_cooccurrence", state.includeCooccurrence ? "1" : "0");
    p.set("only_with_questions", state.onlyWithQuestions ? "1" : "0");
    if (state.gradeFilter !== "") p.set("grade", state.gradeFilter);
    if (state.domainFilter) p.set("domain", state.domainFilter);

    const res = await apiJson(`/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/graph?${p.toString()}`);
    if (reqId !== state.graphRequestSeq) return;
    state.graphData = res;
    if (res.focus_id) {
      state.focusId = res.focus_id;
      state.selectedId = res.focus_id;
    }
    updateUrlParams();
    renderSidebarList();
    renderGraphCanvas();
    if (state.selectedId) {
      await loadNodeDetail(state.selectedId);
    } else {
      renderInspector(null);
    }
  }

  async function focusNode(topicId) {
    state.focusId = String(topicId);
    state.selectedId = String(topicId);
    await loadGraph();
  }

  async function loadNodeDetail(topicId) {
    if (!state.packId || !topicId) return;
    const seq = ++state.detailRequestSeq;
    try {
      const detail = await apiJson(
        `/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/nodes/${encodeURIComponent(topicId)}`
      );
      if (seq !== state.detailRequestSeq) return;
      renderInspector(detail);
    } catch (err) {
      showToast(err.message || "读取知识点详情失败", "error");
    }
  }

  async function updateTagBinding(topicId, tagId, action) {
    try {
      const detail = await apiJson(
        `/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/nodes/${encodeURIComponent(topicId)}/mapping`,
        { method: "POST", body: { tag_id: tagId, action } }
      );
      renderInspector(detail);
      showToast(action === "bind" ? "已绑定题库标签" : "已解除绑定", "success");
      await loadPackIndex(state.packId, { subject: state.subject, preferTopicId: topicId });
    } catch (err) {
      showToast(err.message || "更新标签关联失败", "error");
    }
  }

  async function handleDeleteEdge(edgeId) {
    if (!window.confirm("确定删除这条自定义关系边？")) return;
    try {
      await apiJson(
        `/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/edges/${encodeURIComponent(edgeId)}`,
        { method: "DELETE" }
      );
      showToast("已删除关系边", "success");
      hideEdgeCard();
      await loadGraph();
    } catch (err) {
      showToast(err.message || "删除关系边失败", "error");
    }
  }

  /* ---------- Modals ---------- */
  function openAddEdgeModal(defaultTargetId) {
    const srcSel = $("kgEdgePrereqSelect");
    const dstSel = $("kgEdgeTargetSelect");
    srcSel.replaceChildren();
    dstSel.replaceChildren();
    for (const n of state.indexNodes) {
      const label = n.grade_label && n.grade_label !== "未分学段" ? `${n.name}（${n.grade_label}）` : n.name;
      const o1 = el("option", "", label);
      o1.value = n.id;
      const o2 = el("option", "", label);
      o2.value = n.id;
      srcSel.append(o1);
      dstSel.append(o2);
    }
    if (defaultTargetId) dstSel.value = defaultTargetId;
    const alt = state.indexNodes.find((n) => n.id !== defaultTargetId);
    if (alt) srcSel.value = alt.id;
    $("kgEdgeReasonInput").value = "";
    openDialogById("kgAddEdgeDialog");
  }

  function syncModeButtons() {
    document.querySelectorAll("[data-kg-mode]").forEach((btn) => {
      const active = btn.getAttribute("data-kg-mode") === state.mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    const isFocus = state.mode === "focus";
    $("kgUpDepthWrap").hidden = !isFocus;
    $("kgDownDepthWrap").hidden = !isFocus;
  }

  function setImportStatus(text, tone = "") {
    const elStatus = $("kgImportStatus");
    if (!elStatus) return;
    if (!text) {
      elStatus.hidden = true;
      return;
    }
    elStatus.textContent = text;
    elStatus.className = `kg-status-banner${tone ? ` is-${tone}` : ""}`;
    elStatus.hidden = false;
  }

  /* ---------- Event Binding ---------- */
  function bindEvents() {
    // Enable button on disabled gate
    $("kgEnableNowBtn")?.addEventListener("click", async () => {
      const btn = $("kgEnableNowBtn");
      btn.disabled = true;
      btn.textContent = "正在开启…";
      try {
        await apiJson("/api/plugins/tiyouju-knowledge-graph/toggle", {
          method: "POST",
          body: { enabled: true },
        });
        await bootstrapStudio();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "免费开启知识图谱";
        showToast(err.message || "开启插件失败", "error");
      }
    });

    // Topbar selects & modes
    $("kgPackSelect")?.addEventListener("change", (e) => {
      state.packId = e.target.value;
      state.focusId = "";
      void loadPackIndex(state.packId);
    });
    $("kgSubjectSelect")?.addEventListener("change", (e) => {
      state.subject = e.target.value;
      state.focusId = "";
      void loadPackIndex(state.packId, { subject: state.subject });
    });

    document.querySelectorAll("[data-kg-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.getAttribute("data-kg-mode") || "focus";
        syncModeButtons();
        void loadGraph();
      });
    });

    $("kgSearchInput")?.addEventListener("input", (e) => {
      state.searchQuery = e.target.value || "";
      renderSidebarList();
    });

    $("kgGradeFilter")?.addEventListener("change", (e) => {
      state.gradeFilter = e.target.value;
      renderSidebarList();
      if (state.mode === "overview") void loadGraph();
    });

    $("kgDomainFilter")?.addEventListener("change", (e) => {
      state.domainFilter = e.target.value;
      renderSidebarList();
      if (state.mode === "overview") void loadGraph();
    });

    $("kgOnlyWithQuestionsChk")?.addEventListener("change", (e) => {
      state.onlyWithQuestions = Boolean(e.target.checked);
      renderSidebarList();
      void loadGraph();
    });

    // Float bar controls
    $("kgTraceSpineBtn")?.addEventListener("click", () => {
      state.traceMode = !state.traceMode;
      $("kgTraceSpineBtn").classList.toggle("is-active", state.traceMode);
      renderGraphCanvas();
    });
    $("kgUpDepthSelect")?.addEventListener("change", (e) => {
      state.upDepth = Number(e.target.value) || 2;
      void loadGraph();
    });
    $("kgDownDepthSelect")?.addEventListener("change", (e) => {
      state.downDepth = Number(e.target.value) || 0;
      void loadGraph();
    });
    $("kgToggleSoftBtn")?.addEventListener("click", () => {
      state.includeSoft = !state.includeSoft;
      $("kgToggleSoftBtn").classList.toggle("is-active", state.includeSoft);
      void loadGraph();
    });
    $("kgToggleCoBtn")?.addEventListener("click", () => {
      state.includeCooccurrence = !state.includeCooccurrence;
      $("kgToggleCoBtn").classList.toggle("is-active", state.includeCooccurrence);
      void loadGraph();
    });
    $("kgZoomInBtn")?.addEventListener("click", () => zoomByFactor(1.2));
    $("kgZoomOutBtn")?.addEventListener("click", () => zoomByFactor(0.83));
    $("kgZoomFitBtn")?.addEventListener("click", () => fitCanvasToGraph());
    $("kgEdgeCardClose")?.addEventListener("click", () => hideEdgeCard());

    // SVG Pan & Zoom
    const svg = $("kgSvg");
    if (svg) {
      svg.addEventListener("wheel", (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        zoomByFactor(factor, e.clientX, e.clientY);
      }, { passive: false });

      svg.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target.closest?.(".kg-node-group, .kg-edge-group")) return;
        state.isPanning = true;
        state.panStart = { x: e.clientX, y: e.clientY, tx: state.transform.tx, ty: state.transform.ty };
        svg.classList.add("is-panning");
        svg.setPointerCapture?.(e.pointerId);
        hideEdgeCard();
      });

      svg.addEventListener("pointermove", (e) => {
        if (!state.isPanning) return;
        state.transform.tx = state.panStart.tx + (e.clientX - state.panStart.x);
        state.transform.ty = state.panStart.ty + (e.clientY - state.panStart.y);
        applyTransform();
      });

      const endPan = () => {
        if (!state.isPanning) return;
        state.isPanning = false;
        svg.classList.remove("is-panning");
      };
      svg.addEventListener("pointerup", endPan);
      svg.addEventListener("pointercancel", endPan);
    }

    // Dialog open/close
    document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
      btn.addEventListener("click", () => closeDialogById(btn.getAttribute("data-close-dialog")));
    });
    $("kgOpenImportBtn")?.addEventListener("click", () => {
      setImportStatus("");
      openDialogById("kgImportDialog");
    });
    $("kgEmptyImportBtn")?.addEventListener("click", () => {
      setImportStatus("");
      openDialogById("kgImportDialog");
    });
    $("kgOpenCreatePackBtn")?.addEventListener("click", () => openDialogById("kgCreatePackDialog"));
    $("kgAddNodeTopBtn")?.addEventListener("click", () => openDialogById("kgAddNodeDialog"));
    $("kgEmptyCreateNodeBtn")?.addEventListener("click", () => openDialogById("kgAddNodeDialog"));

    $("kgExportPackBtn")?.addEventListener("click", () => {
      if (!state.packId) return;
      window.location.href = `/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/export`;
    });

    $("kgDeletePackBtn")?.addEventListener("click", async () => {
      if (!state.packId || state.packMeta?.is_virtual) return;
      if (!window.confirm(`确定删除知识图谱包「${state.packMeta?.name || state.packId}」？你的题库与正式标签不会受任何影响。`)) {
        return;
      }
      try {
        await apiJson(`/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}`, { method: "DELETE" });
        showToast("已删除图谱包", "success");
        state.packId = "";
        state.focusId = "";
        await loadPacks();
      } catch (err) {
        showToast(err.message || "删除失败", "error");
      }
    });

    // One-click GitHub import
    $("kgAckNonCommercialChk")?.addEventListener("change", (e) => {
      $("kgFetchCnMathBtn").disabled = !e.target.checked;
    });
    $("kgFetchCnMathBtn")?.addEventListener("click", async () => {
      const btn = $("kgFetchCnMathBtn");
      btn.disabled = true;
      setImportStatus("正在从 GitHub 下载最新 cn-math-taxonomy 数据包并解析先修网络，请稍候…");
      try {
        const res = await apiJson("/api/knowledge-graph/packs/fetch-cn-math-taxonomy", {
          method: "POST",
          body: { acknowledge_non_commercial: true },
        });
        setImportStatus(
          `导入成功：${res.pack.name}（${res.pack.topic_count} 个知识点，${res.pack.dependency_count} 条先修边）`,
          "ok"
        );
        showToast(`已导入 ${res.pack.topic_count} 个知识点与 ${res.pack.dependency_count} 条先修边`, "success");
        closeDialogById("kgImportDialog");
        await loadPacks({ preferPackId: res.pack.id });
      } catch (err) {
        setImportStatus(err.message || "在线导入失败，可尝试手动下载 zip 后拖入下方区域。", "error");
      } finally {
        btn.disabled = !$("kgAckNonCommercialChk").checked;
      }
    });

    // Local file dropzone & upload
    const dz = $("kgDropzone");
    const primaryInput = $("kgPrimaryFileInput");
    const selectPrimary = (file) => {
      state.uploadPrimaryFile = file || null;
      const line = $("kgSelectedFileLine");
      if (file) {
        line.textContent = `已选文件：${file.name}（${(file.size / 1024).toFixed(1)} KB）`;
        line.hidden = false;
        $("kgSubmitUploadBtn").disabled = false;
      } else {
        line.hidden = true;
        $("kgSubmitUploadBtn").disabled = true;
      }
    };
    dz?.addEventListener("click", () => primaryInput?.click());
    dz?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        primaryInput?.click();
      }
    });
    dz?.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("is-dragover");
    });
    dz?.addEventListener("dragleave", () => dz.classList.remove("is-dragover"));
    dz?.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) selectPrimary(file);
    });
    primaryInput?.addEventListener("change", () => {
      selectPrimary(primaryInput.files?.[0] || null);
    });

    $("kgSubmitUploadBtn")?.addEventListener("click", async () => {
      if (!state.uploadPrimaryFile) return;
      const btn = $("kgSubmitUploadBtn");
      btn.disabled = true;
      setImportStatus("正在解析并导入本地图谱包…");
      try {
        const form = new FormData();
        form.append("file", state.uploadPrimaryFile);
        const depsFile = $("kgDepsFileInput")?.files?.[0];
        if (depsFile) form.append("dependencies", depsFile);
        const customName = $("kgImportNameInput")?.value?.trim();
        if (customName) form.append("name", customName);
        const resp = await fetch("/api/knowledge-graph/packs/import", {
          method: "POST",
          headers: { Accept: "application/json", "X-QB-Request": "1" },
          body: form,
          cache: "no-store",
        });
        const data = await resp.json();
        if (!resp.ok || data.ok === false) {
          throw new Error(data.error || `导入失败（HTTP ${resp.status}）`);
        }
        showToast(`已导入「${data.pack.name}」（${data.pack.topic_count} 点）`, "success");
        selectPrimary(null);
        $("kgDepsFileInput").value = "";
        $("kgImportNameInput").value = "";
        closeDialogById("kgImportDialog");
        await loadPacks({ preferPackId: data.pack.id });
      } catch (err) {
        setImportStatus(err.message || "本地导入失败", "error");
        btn.disabled = false;
      }
    });

    // Create custom pack form
    $("kgCreatePackForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("kgNewPackName").value.trim();
      const subject = $("kgNewPackSubject").value;
      const description = $("kgNewPackDesc").value.trim();
      if (!name) return;
      try {
        const res = await apiJson("/api/knowledge-graph/packs", {
          method: "POST",
          body: { name, subject, description },
        });
        $("kgNewPackName").value = "";
        $("kgNewPackDesc").value = "";
        closeDialogById("kgCreatePackDialog");
        showToast(`已创建自建图谱「${res.pack.name}」`, "success");
        await loadPacks({ preferPackId: res.pack.id });
      } catch (err) {
        showToast(err.message || "创建图谱失败", "error");
      }
    });

    // Add custom node form
    $("kgAddNodeForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("kgNodeNameInput").value.trim();
      if (!name || !state.packId) return;
      const criteria = $("kgNodeCriteriaInput")
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        const res = await apiJson(`/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/nodes`, {
          method: "POST",
          body: {
            name,
            subject: state.subject || "custom",
            domain: $("kgNodeDomainInput").value.trim(),
            chapter: $("kgNodeChapterInput").value.trim(),
            description: $("kgNodeDescInput").value.trim(),
            mastery_criteria: criteria,
          },
        });
        $("kgNodeNameInput").value = "";
        $("kgNodeDomainInput").value = "";
        $("kgNodeChapterInput").value = "";
        $("kgNodeDescInput").value = "";
        $("kgNodeCriteriaInput").value = "";
        closeDialogById("kgAddNodeDialog");
        showToast(`已新增知识点「${res.node.name}」`, "success");
        await loadPackIndex(state.packId, { subject: state.subject, preferTopicId: res.node.id });
      } catch (err) {
        showToast(err.message || "新增节点失败", "error");
      }
    });

    // Add edge form
    $("kgAddEdgeForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const prerequisiteId = $("kgEdgePrereqSelect").value;
      const topicId = $("kgEdgeTargetSelect").value;
      const strength = $("kgEdgeStrengthSelect").value;
      const reason = $("kgEdgeReasonInput").value.trim();
      try {
        await apiJson(`/api/knowledge-graph/packs/${encodeURIComponent(state.packId)}/edges`, {
          method: "POST",
          body: { prerequisite_id: prerequisiteId, topic_id: topicId, strength, reason },
        });
        closeDialogById("kgAddEdgeDialog");
        showToast("已保存关系边", "success");
        await loadGraph();
      } catch (err) {
        showToast(err.message || "保存关系边失败", "error");
      }
    });

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        $("kgSearchInput")?.focus();
      } else if (e.key === "Escape") {
        hideEdgeCard();
      }
    });
  }

  async function bootstrapStudio() {
    const active = await apiJson("/api/plugins/active");
    const kgOn = Boolean(active?.plugins?.["tiyouju-knowledge-graph"]?.enabled);
    state.whiteboardEnabled = Boolean(active?.plugins?.["tiyouju-whiteboard"]?.enabled);

    $("kgDisabledGate").hidden = kgOn;
    $("kgShell").hidden = !kgOn;
    if (!kgOn) return;

    const params = new URLSearchParams(window.location.search);
    const preferPackId = params.get("pack") || "";
    const preferTopicId = params.get("topic") || "";
    syncModeButtons();
    await loadPacks({ preferPackId, preferTopicId });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    void bootstrapStudio().catch((err) => {
      showToast(err.message || "初始化知识图谱失败", "error");
    });
  });
})();
