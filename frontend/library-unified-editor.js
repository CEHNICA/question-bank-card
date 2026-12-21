/*
 * 正式题库统一全屏三区「编辑」工作台（供 Eagle 题库与支持题面修改的题库入口复用）。
 *
 * 与录题界面共用 QBEditorHelpers + question-editor.css，实现：
 *   - 精简三分栏顶栏（← 返回 + 状态徽标 / ‹ 上一题 第N/M题 下一题 › / 题型 + 保存）
 *   - 左上：原卷截图（点击放大核验）
 *   - 左下：题干（含填空横线与表格工具）、动态 A–H 选项、题图槽位管理、
 *           默认展开的「答案与解析」（含 AI 推荐答案、传图/裁图/贴图、搁置旧解析、历史版本）
 *   - 右侧：整题实时排版预览与光标/公式联动
 *   - 原子分流保存：按实际改动仅发 /question、仅发 /solution，或先发 /question 迁移 ID 再发 /solution
 */
((root) => {
  "use strict";

  const TYPES = {
    single_choice: "单选题",
    multiple_choice: "多选题",
    fill_blank: "填空题",
    true_false: "判断题",
    free_response: "解答题",
    unknown: "题型未定"
  };

  /**
   * 创建统一题目与答案编辑工作台实例
   * @param {object} deps 宿主依赖（node, QB, S, W, api, post, formatStamp, notify, confirm, onSaved）
   */
  function create(deps) {
    const { node, QB, S, W, api, post, formatStamp, notify, confirm, onSaved } = deps;
    const H = root.QBEditorHelpers || (typeof require === "function" ? require("./qb-editor-helpers.js") : null);
    const OPTION_KEYS = H?.OPTION_KEYS || QB?.OPTION_KEYS || ["A", "B", "C", "D", "E", "F", "G", "H"];

    let dialog = null;
    let controls = null;
    let cursorSync = null;
    let figWysiwyg = null;
    let aiWidget = null;
    let stemToolbar = null;
    let optionEditor = null;

    let items = [];
    let currentIndex = 0;
    let record = null;
    let openOptions = {};
    let returnFocus = null;

    let token = 0;
    let epoch = 0;
    let loading = false;
    let saving = false;
    let uploading = false;
    let closing = false;
    let previewTimer = 0;
    const pendingSaves = new Set();

    let cropStart = null;
    let cropRange = null;
    let cropZoom = 1;
    let cropMode = "image";
    let cropSession = null;
    let ocrRequest = null;
    let lastQuestionInput = null;
    let fragmentTarget = null;
    let wholeRegions = [];
    let wholeCandidate = null;

    const itemLabel = (item) => `第 ${item?.exam_number ?? item?.number ?? "?"} 题`;

    function ensureHelpers() {
      if (!H) throw new Error("编辑器辅助模块 QBEditorHelpers 未加载");
    }

    function afterPaint(callback) {
      if (root.requestAnimationFrame) {
        root.requestAnimationFrame(() => root.requestAnimationFrame(() => root.setTimeout(callback, 0)));
      } else {
        root.setTimeout(callback, 0);
      }
    }

    function serializeQuestionFigure(item) {
      const out = item.uploaded_asset
        ? {
          uploaded_asset: item.uploaded_asset,
          slot: item.slot,
          layout: item.layout || "auto",
          caption: String(item.caption || "").trim()
        }
        : {
          file: item.file,
          slot: item.slot,
          layout: item.layout || "auto",
          caption: String(item.caption || "").trim()
        };
      if (item.width_mm !== undefined && item.width_mm !== null && item.width_mm !== "") {
        const w = Number(item.width_mm);
        if (Number.isFinite(w) && w >= 5 && w <= 178) out.width_mm = Math.round(w * 10) / 10;
      }
      if (item.slot === "stem") {
        out.anchor = String(item.anchor || "").trim();
        out.anchor_host = item.anchor_host === "analysis" ? "analysis" : "stem";
        out.row_group = String(item.row_group || "").trim();
        if (item.layout !== "left" && item.layout !== "right" && ["left", "center", "right"].includes(item.align)) {
          out.align = item.align;
        }
      }
      return out;
    }

    function collectQuestionDraft() {
      if (!controls || !record) return null;
      const bodyMode = controls.modeSelect ? controls.modeSelect.value : record.bodyMode;
      const isSourceImage = bodyMode === "source_image";
      const qType = controls.typeSelect.value;
      const options = isSourceImage ? {} : (optionEditor?.collectValues() || {});
      const figures = isSourceImage
        ? []
        : (record.questionFigures || [])
          .filter((item) => !item.removed)
          .map(serializeQuestionFigure);
      return {
        body_mode: bodyMode,
        question_type: qType,
        stem: isSourceImage ? String(record.originalStem || "") : String(controls.stemInput.value || ""),
        options,
        figures,
        ...(record.pendingRegions ? { regions: record.pendingRegions } : {})
      };
    }

    function questionChanged() {
      if (!record || !record.questionEditable) return false;
      const draft = collectQuestionDraft();
      return Boolean(draft) && JSON.stringify(draft) !== record.questionBaseline;
    }

    function solutionChanged() {
      if (!record) return false;
      return S.signature(record.solutionValue) !== record.solutionBaseline;
    }

    function isAiUntouched() {
      if (!record || !(record.aiFields || []).length) return false;
      return String(record.initialAi?.answer || "") === String(record.solutionValue?.answer || "")
        && String(record.initialAi?.analysis || "") === String(record.solutionValue?.analysis || "");
    }

    function isDirty() {
      if (!record) return false;
      return questionChanged() || solutionChanged();
    }

    function syncTopBarState() {
      if (!controls || !record) return;
      const dirty = isDirty();
      const aiUntouched = isAiUntouched();
      const locked = !record.questionEditable;

      if (dirty) {
        controls.barObj.setBadge("● 未保存改动", "dirty");
      } else if (aiUntouched) {
        controls.barObj.setBadge("AI 初稿 · 待核对", "ai");
      } else if (locked) {
        controls.barObj.setBadge("仅可改答案", "locked");
      } else {
        controls.barObj.setBadge("", "neutral");
      }

      controls.barObj.countEl.textContent = items.length > 1
        ? `第 ${currentIndex + 1} / ${items.length} 题`
        : itemLabel(record.item);
      controls.barObj.prevButton.disabled = loading || saving || uploading || currentIndex <= 0;
      controls.barObj.nextButton.disabled = loading || saving || uploading || currentIndex >= items.length - 1;

      const adoptAi = aiUntouched && (!record.hasSavedSolution || dirty);
      const retrySolution = Boolean(record.solutionSavePending && !questionChanged());
      controls.barObj.saveButton.textContent = retrySolution ? "重试保存解析" : openOptions.closeAfterSave
        ? (adoptAi ? "采纳保存并返回" : "保存并返回")
        : (adoptAi ? "采纳并保存" : "保存");
      controls.barObj.saveButton.title = adoptAi
        ? "当前答案与解析为 AI 参考初稿；点击后保存并正式入库（Ctrl+Enter / Ctrl+S）"
        : (openOptions.closeAfterSave
          ? "保存成功后返回题库并刷新题卡；保存失败保留当前编辑内容（Ctrl+Enter / Ctrl+S）"
          : "保存当前修改到题库，保留历史版本（Ctrl+Enter / Ctrl+S · Esc 返回）");
    }

    function syncAiFieldBadges() {
      if (!controls || !record) return;
      const fields = record.aiFields || [];
      const initialAi = record.initialAi || {};
      const stillAi = (field) => Boolean(fields.includes(field))
        && String(initialAi[field] || "").trim() !== ""
        && String(initialAi[field] || "") === String(record.solutionValue?.[field] || "");
      controls.answerWrap.classList?.toggle("is-ai-suggested", stillAi("answer"));
      controls.analysisWrap.classList?.toggle("is-ai-suggested", stillAi("analysis"));
    }

    function fitTextBoxes() {
      if (!controls || !H) return;
      const winH = typeof root.innerHeight === "number" && root.innerHeight > 0 ? root.innerHeight : 900;
      H.fitAutoHeight(controls.stemInput, { minRows: 3, maxHeightPx: Math.round(winH * 0.34) });
      H.fitAutoHeight(controls.answerInput, { minRows: 2, maxHeightPx: 180 });
      H.fitAutoHeight(controls.analysisInput, { minRows: 4, maxHeightPx: 320 });
    }

    function syncQuestionEditability() {
      if (!controls || !record) return;
      const busy = loading || saving || uploading;
      const isSourceImage = controls.modeSelect.value === "source_image";
      const canEditText = record.questionEditable && !isSourceImage;

      controls.typeSelect.disabled = busy || !record.questionEditable;
      controls.modeSelect.disabled = busy || !record.questionEditable;
      controls.stemInput.disabled = busy || !canEditText;
      stemToolbar?.setDisabled(busy || !canEditText);
      optionEditor?.setDisabled(busy || !canEditText);

      const unknownOpt = controls.unknownTypeOption;
      if (unknownOpt) {
        unknownOpt.hidden = !isSourceImage && controls.typeSelect.value !== "unknown";
      }
      controls.barObj?.syncType?.();

      if (controls.figureManager) {
        controls.figureManager.hidden = isSourceImage || (!record.questionEditable && !(record.questionFigures || []).length);
        for (const el of controls.figureManager.querySelectorAll?.("select, button, input") || []) {
          el.disabled = busy || !record.questionEditable;
        }
      }

      const activeFigs = (record.questionFigures || []).filter((fig) => !fig.removed);
      optionEditor?.syncVisibility(controls.typeSelect.value, activeFigs);

      controls.answerInput.disabled = busy;
      controls.analysisInput.disabled = busy;
      if (controls.answerUploadInput) controls.answerUploadInput.disabled = busy;
      controls.uploadInput.disabled = busy;
      controls.cropToggle.disabled = busy || !record.item?.document_id;
      controls.sourceOcrBtn.hidden = !record.questionEditable || !record.item?.document_id;
      controls.sourceOcrBtn.disabled = busy;
      syncCropActions();
      controls.restoreBtn.disabled = busy || !record.setAside;
      if (aiWidget?.button) aiWidget.button.disabled = busy;
      for (const row of controls.solutionFiguresList.children || []) {
        for (const el of row.querySelectorAll?.("input, select, button") || []) {
          el.disabled = busy || el.dataset?.unavailable === "1";
        }
      }
      controls.barObj.saveButton.disabled = busy || pendingSaves.has(record.id);
    }

    function updateStatusLine(customText = "", isError = false) {
      if (!controls || !record) return;
      controls.statusLine.classList?.toggle("is-error", Boolean(isError));
      controls.statusLine.setAttribute("role", isError ? "alert" : "status");
      if (customText) {
        controls.statusLine.textContent = customText;
        if (isError) controls.statusLine.scrollIntoView?.({ block: "nearest" });
        return;
      }
      const parts = [];
      parts.push(isDirty() ? "有未保存修改" : record.hasSavedSolution ? "已保存正式解析" : "尚未保存为正式解析");
      if (record.solutionError) {
        parts.push(`解析读取异常：${record.solutionError}`);
      } else if (S.hasContent(record.solutionValue)) {
        if (!record.solutionValue.analysis.trim() && !record.solutionValue.figures.length) {
          parts.push("仅答案，建议补充解析");
        }
      } else {
        parts.push("尚未补充答案解析");
      }
      if ((record.aiFields || []).length) {
        parts.push("含 AI 初稿，请核对后保存");
      } else if (record.aiStale) {
        parts.push("旧 AI 初稿与当前题面不符，未填入");
      }
      if (pendingSaves.has(record.id)) {
        parts.push("上一笔保存仍在核对");
      }
      controls.statusLine.textContent = parts.join(" · ");
      controls.statusLine.title = record.aiStale
        ? (record.aiError || "现有 AI 参考答案对应的题面已变化，未自动填入。")
        : "保存题干/选项将生成新版并保留历史；保存解析不影响原卷与旧组卷。";
    }

    function renderPreview() {
      if (!controls || !record || !dialog?.open) return;
      const bodyMode = controls.modeSelect.value || record.bodyMode || "text";
      const activeFigs = (record.questionFigures || [])
        .filter((fig) => !fig.removed)
        .map((fig) => {
          const cap = String(fig.caption || "").trim();
          const anchor = fig.slot === "stem" ? String(fig.anchor || "").trim() : "";
          const rowGroup = fig.slot === "stem" ? String(fig.row_group || "").trim() : "";
          const next = { ...fig.raw, slot: fig.slot, layout: fig.layout || "auto" };
          if (fig.width_mm !== undefined && fig.width_mm !== null && fig.width_mm !== "") {
            const w = Number(fig.width_mm);
            if (Number.isFinite(w) && w >= 5 && w <= 178) next.width_mm = Math.round(w * 10) / 10;
            else delete next.width_mm;
          } else {
            delete next.width_mm;
          }
          if (fig.slot === "stem" && fig.layout !== "left" && fig.layout !== "right" && ["left", "center", "right"].includes(fig.align)) {
            next.align = fig.align;
          } else {
            delete next.align;
          }
          if (cap) next.caption = cap;
          else delete next.caption;
          if (anchor) {
            next.anchor = anchor;
            next.anchor_host = fig.anchor_host === "analysis" ? "analysis" : "stem";
          } else {
            delete next.anchor;
            delete next.anchor_host;
          }
          if (rowGroup) next.row_group = rowGroup;
          else delete next.row_group;
          return next;
        });
      const previewContent = {
        body_mode: bodyMode,
        question_images: record.questionImages || [],
        stem: bodyMode === "source_image" ? record.originalStem : controls.stemInput.value,
        options: bodyMode === "source_image" ? {} : (optionEditor?.collectValues() || {}),
        answer: record.solutionValue.answer,
        analysis: record.solutionValue.analysis,
        figures: activeFigs,
        sources: record.pendingRegions || record.sources || []
      };
      const scroll = { top: controls.preview.scrollTop, left: controls.preview.scrollLeft };
      QB.renderQuestion(controls.preview, previewContent, {
        showNumber: false,
        showAnswer: "open",
        showEmptyAnswer: true,
        trackSource: true,
        solutionFigures: record.solutionValue.figures || []
      });
      QB.fitOptions?.(controls.preview);
      controls.preview.scrollTop = scroll.top;
      controls.preview.scrollLeft = scroll.left;
      figWysiwyg?.refresh();
      cursorSync?.showPosition();
    }

    function schedulePreview() {
      root.clearTimeout(previewTimer);
      previewTimer = root.setTimeout(() => {
        if (dialog?.open && record) renderPreview();
      }, 60);
    }

    function refreshAllSync() {
      if (!record) return;
      syncAiFieldBadges();
      syncTopBarState();
      syncQuestionEditability();
      updateStatusLine();
      renderPreview();
    }

    function buildInputsMap() {
      const map = new Map();
      if (!controls) return map;
      map.set(controls.stemInput, "stem");
      map.set(controls.answerInput, "answer");
      map.set(controls.analysisInput, "analysis");
      if (optionEditor?.inputs) {
        OPTION_KEYS.forEach((key) => {
          if (optionEditor.inputs[key]) map.set(optionEditor.inputs[key], key);
        });
      }
      return map;
    }

    function renderQuestionFigures() {
      if (!controls || !record) return;
      const box = controls.figureManager;
      box.replaceChildren();
      const list = record.questionFigures || [];
      const isSourceImage = controls.modeSelect.value === "source_image";
      if (isSourceImage || (!record.questionEditable && !list.length)) {
        box.hidden = true;
        return;
      }
      box.hidden = false;
      const head = node("div", "editor-figure-head");
      head.append(node("strong", "", list.length ? "题目配图位置" : "题目配图"));
      if (record.questionEditable) {
        const qUploadLabel = node("label", "button quiet small", "上传题图");
        qUploadLabel.title = "上传图片作为题干配图；在题干或选项框内按 Ctrl+V 也可直接粘贴图片";
        const qUploadInput = node("input");
        qUploadInput.type = "file";
        qUploadInput.accept = "image/png,image/jpeg,image/webp";
        qUploadInput.multiple = true;
        qUploadInput.hidden = true;
        qUploadInput.disabled = loading || saving || uploading;
        qUploadInput.addEventListener("change", async () => {
          await uploadQuestionFigureFiles(Array.from(qUploadInput.files || []), "stem");
          qUploadInput.value = "";
        });
        qUploadLabel.append(qUploadInput);
        head.append(qUploadLabel, node("span", "hint", "在题干或选项框内按 Ctrl+V 可直接粘贴图片"));
      }
      box.append(head);
      if (!list.length) return;
      const stemText = controls.stemInput ? controls.stemInput.value : (record.originalStem || "");
      const anchorChoices = typeof QB?.stemParagraphAnchors === "function" ? QB.stemParagraphAnchors(stemText) : [];
      const activeStemFigs = list.filter((item) => !item.removed && item.slot === "stem");
      list.forEach((fig, index) => {
        const row = node("div", `editor-figure-row${fig.removed ? " is-removed" : ""}`);
        const img = node("img");
        img.src = fig.url || "";
        img.alt = `题目配图 ${index + 1}`;

        const select = node("select");
        select.setAttribute("aria-label", `题目配图 ${index + 1} 位置`);
        ["stem", ...OPTION_KEYS].forEach((slot) => {
          const opt = node("option", "", slot === "stem" ? "题干" : `选项 ${slot}`);
          opt.value = slot;
          select.append(opt);
        });
        // 「解析图」不是题干也不是选项：选中后这张图搬到解析处，只在答案解析里出现。
        const analysisOpt = node("option", "", "解析图");
        analysisOpt.value = "analysis";
        select.append(analysisOpt);
        const hostAnalysis = fig.slot === "stem" && fig.anchor_host === "analysis";
        select.value = hostAnalysis ? "analysis" : (fig.slot || "stem");
        select.title = "题干 / 选项 A–H / 解析图；选「解析图」这张图会从题面移到解析处";
        select.addEventListener("change", async () => {
          if (select.value === "analysis") {
            const moved = await moveFigureToSolution(fig);
            if (!moved) select.value = hostAnalysis ? "analysis" : (fig.slot || "stem");
            return;
          }
          fig.slot = select.value;
          if (fig.slot !== "stem") {
            fig.anchor = "";
            fig.row_group = "";
            fig.align = "";
          }
          if (fig.anchor_host === "analysis") fig.anchor_host = "stem";
          if (OPTION_KEYS.includes(fig.slot)) optionEditor?.ensureKeyVisible(fig.slot);
          optionEditor?.updateFigures((record.questionFigures || []).filter((item) => !item.removed));
          renderQuestionFigures();
          refreshAllSync();
        });

        const layout = node("select");
        layout.setAttribute("aria-label", `题目配图 ${index + 1} 排法`);
        [["auto", "自动"], ["block", "整行"], ["left", "左上"], ["right", "右上"]].forEach(([value, textLabel]) => {
          const opt = node("option", "", textLabel);
          opt.value = value;
          layout.append(opt);
        });
        layout.value = fig.layout || "auto";
        layout.title = "题干配图排法：右上/左上让文字绕图（屏幕及 Word/PDF 均支持）；点击右侧预览里的图片也可直接拖拽缩放与换位。";
        layout.addEventListener("change", () => {
          fig.layout = layout.value;
          if (fig.layout === "left" || fig.layout === "right") {
            fig.row_group = "";
            fig.align = "";
          }
          renderQuestionFigures();
          refreshAllSync();
        });

        const widthWrap = node("label", "editor-figure-width");
        widthWrap.title = "纸面宽度（5–178 毫米），留空按自然尺寸；也可在右侧预览里直接点图拖角缩放";
        const widthInput = node("input", "editor-figure-width-input");
        widthInput.type = "number";
        widthInput.min = "5";
        widthInput.max = "178";
        widthInput.step = "0.5";
        widthInput.placeholder = "自动";
        widthInput.value = fig.width_mm != null && fig.width_mm !== "" ? String(fig.width_mm) : "";
        widthInput.setAttribute("aria-label", `题目配图 ${index + 1} 宽度（毫米）`);
        widthInput.addEventListener("change", () => {
          const raw = widthInput.value.trim();
          if (!raw) {
            fig.width_mm = null;
          } else {
            const parsed = Number(raw);
            if (Number.isFinite(parsed)) {
              fig.width_mm = Math.round(Math.max(5, Math.min(178, parsed)) * 10) / 10;
              widthInput.value = String(fig.width_mm);
            }
          }
          refreshAllSync();
        });
        widthWrap.append(widthInput, node("span", "", "mm"));

        const toggleBtn = node("button", "button small", fig.removed ? "恢复" : "移除");
        toggleBtn.type = "button";
        toggleBtn.addEventListener("click", () => {
          fig.removed = !fig.removed;
          toggleBtn.textContent = fig.removed ? "恢复" : "移除";
          row.classList?.toggle("is-removed", fig.removed);
          optionEditor?.updateFigures((record.questionFigures || []).filter((item) => !item.removed));
          renderQuestionFigures();
          refreshAllSync();
        });

        const captionInput = node("input", "editor-figure-caption");
        captionInput.type = "text";
        captionInput.maxLength = 80;
        captionInput.value = fig.caption || "";
        captionInput.placeholder = "图下小字（可选，留空不显示）";
        captionInput.setAttribute("aria-label", `题目配图 ${index + 1} 图下小字`);
        captionInput.addEventListener("input", () => {
          fig.caption = captionInput.value;
          refreshAllSync();
        });

        row.append(img, select, layout, widthWrap, toggleBtn, captionInput);

        if (fig.slot === "stem") {
          const placement = node("div", "editor-figure-placement");
          const alignSelect = node("select", "editor-figure-align");
          alignSelect.setAttribute("aria-label", `题目配图 ${index + 1} 整行对齐`);
          [["", "对齐：自动"], ["left", "靠左"], ["center", "居中"], ["right", "靠右"]].forEach(([val, lbl]) => {
            const opt = node("option", "", lbl);
            opt.value = val;
            alignSelect.append(opt);
          });
          alignSelect.value = fig.align || "";
          alignSelect.disabled = fig.layout === "left" || fig.layout === "right";
          alignSelect.title = alignSelect.disabled ? "左右环绕时无需设整行对齐" : "整行排布时的水平对齐方式";
          alignSelect.addEventListener("change", () => {
            fig.align = alignSelect.value;
            if (fig.align && fig.layout === "auto") fig.layout = "block";
            renderQuestionFigures();
            refreshAllSync();
          });
          const anchorSelect = node("select", "editor-figure-anchor");
          anchorSelect.setAttribute("aria-label", `题目配图 ${index + 1} 题干段位`);
          const tailOpt = node("option", "", "题干末尾");
          tailOpt.value = "";
          anchorSelect.append(tailOpt);
          const curAnchor = String(fig.anchor || "").trim();
          let matchedExisting = !curAnchor;
          anchorChoices.forEach((choice) => {
            const opt = node("option", "", `第 ${choice.index + 1} 段后：${choice.preview}`);
            opt.value = choice.anchor;
            if (choice.anchor === curAnchor) matchedExisting = true;
            anchorSelect.append(opt);
          });
          if (curAnchor && !matchedExisting) {
            const custom = node("option", "", `当前位置：${curAnchor.length > 18 ? `…${curAnchor.slice(-18)}` : curAnchor}`);
            custom.value = curAnchor;
            anchorSelect.append(custom);
          }
          anchorSelect.value = curAnchor;
          anchorSelect.addEventListener("change", () => {
            const nextAnchor = anchorSelect.value;
            fig.anchor = nextAnchor;
            fig.anchor_host = "stem";
            const peersAtDest = (record.questionFigures || []).filter(
              (other) => other !== fig && !other.removed && other.slot === "stem" && String(other.anchor || "").trim() === nextAnchor
            );
            const destGroup = peersAtDest.find((other) => String(other.row_group || "").trim())?.row_group || "";
            if (destGroup) fig.row_group = destGroup;
            else if (fig.row_group) fig.row_group = "";
            renderQuestionFigures();
            refreshAllSync();
          });

          const peers = activeStemFigs.filter((other) => String(other.anchor || "").trim() === curAnchor);
          const rowLabel = node("label", "editor-figure-row-toggle");
          const rowCheck = node("input");
          rowCheck.type = "checkbox";
          const curGroup = String(fig.row_group || "").trim();
          const hasGroupedPeer = Boolean(curGroup) && peers.some((other) => other !== fig && String(other.row_group || "").trim() === curGroup);
          rowCheck.checked = hasGroupedPeer;
          rowCheck.disabled = peers.length < 2 || fig.layout === "left" || fig.layout === "right";
          rowCheck.title = peers.length < 2 ? "同一位置至少有 2 张题干图才可设同行横排" : "将同一位置的题干图横向排成一行并底对齐";
          rowCheck.addEventListener("change", () => {
            if (rowCheck.checked) {
              const existingTag = peers.find((other) => String(other.row_group || "").trim())?.row_group || `r${index + 1}`;
              peers.forEach((other) => {
                if (other.layout !== "left" && other.layout !== "right") other.row_group = existingTag;
              });
            } else {
              const oldTag = String(fig.row_group || "").trim();
              fig.row_group = "";
              if (oldTag) {
                const remain = peers.filter((other) => other !== fig && String(other.row_group || "").trim() === oldTag);
                if (remain.length < 2) remain.forEach((other) => { other.row_group = ""; });
              }
            }
            renderQuestionFigures();
            refreshAllSync();
          });
          rowLabel.append(rowCheck, node("span", "", "同行横排"));
          placement.append(alignSelect, anchorSelect, rowLabel);
          row.append(placement);
        }

        box.append(row);
      });
    }

    function renderSolutionFigures() {
      if (!controls || !record) return;
      controls.solutionFiguresList.replaceChildren();
      record.figureInputs = [];
      (record.solutionValue.figures || []).forEach((figure, index) => {
        const row = node("div", "answer-image-row");
        const image = node("img");
        image.src = figure.url;
        image.alt = `解析配图 ${index + 1}`;
        const fields = node("div", "answer-image-fields");

        const widthLabel = node("label", "", "宽度（毫米）");
        const width = node("input");
        width.type = "number";
        width.min = "5";
        width.max = "178";
        width.step = ".01";
        width.value = figure.display_width;
        widthLabel.append(width);
        const slider = node("input", "answer-image-slider");
        slider.type = "range";
        slider.min = "5";
        slider.max = "178";
        slider.step = "1";
        slider.value = String(Math.round(figure.display_width));
        slider.setAttribute("aria-label", `解析图 ${index + 1} 宽度滑杆`);
        const heightHint = node("span", "answer-image-height");
        const capHint = node("span", "answer-image-cap");
        capHint.hidden = true;
        const besideNow = () => figure.position !== "answer" && (figure.layout === "left" || figure.layout === "right");
        const updateHeight = () => {
          const pxWidth = Number(figure.width), pxHeight = Number(figure.height);
          heightHint.textContent = pxWidth > 0 && pxHeight > 0
            ? `约 ${Math.round(figure.display_width * pxHeight / pxWidth)}mm 高`
            : "";
        };
        const setWidth = (raw, { preview = true } = {}) => {
          const max = besideNow() ? 75 : 178;
          const value = Math.round(Math.max(5, Math.min(max, Number(raw) || 20)) * 100) / 100;
          figure.display_width = value;
          width.value = value;
          slider.value = String(Math.round(value));
          updateHeight();
          if (preview) schedulePreview();
        };
        const syncLayoutHints = () => {
          const inAnswer = figure.position === "answer";
          const beside = besideNow();
          width.max = beside ? "75" : "178";
          slider.max = beside ? "75" : "178";
          capHint.hidden = !beside;
          capHint.textContent = beside ? "环绕最多 75mm；要更大请选「整行」" : "";
          layoutLabel.hidden = inAnswer;
          layout.hidden = inAnswer;
          fit.hidden = inAnswer;
        };
        width.addEventListener("input", () => {
          const val = Number(width.value);
          if (!String(width.value).trim() || !Number.isFinite(val)) return;
          const max = besideNow() ? 75 : 178;
          if (val < 5 || val > max) return;
          figure.display_width = Math.round(val * 100) / 100;
          slider.value = String(Math.round(val));
          updateHeight();
          schedulePreview();
          syncTopBarState();
        });
        width.addEventListener("change", () => { setWidth(width.value); refreshAllSync(); });
        slider.addEventListener("input", () => { setWidth(slider.value); syncTopBarState(); });
        slider.addEventListener("change", () => { setWidth(slider.value); refreshAllSync(); });
        const presets = node("div", "answer-image-presets");
        [["小", 45], ["中", 60], ["大", 75]].forEach(([label, value]) => {
          const button = node("button", "button quiet small", label);
          button.type = "button";
          button.title = `把图宽设为 ${value} 毫米`;
          button.addEventListener("click", () => { setWidth(value); refreshAllSync(); });
          presets.append(button);
        });
        const full = node("button", "button quiet small", "整行");
        full.type = "button";
        full.title = "取消环绕，图占一整行；这时可以继续放大宽度";
        full.addEventListener("click", () => {
          figure.layout = "block";
          layout.value = "block";
          setWidth(160);
          syncLayoutHints();
          syncPositionLabels();
          refreshAllSync();
        });
        presets.append(full);
        updateHeight();

        const layoutLabel = node("label", "", "排法");
        const layout = node("select");
        layout.setAttribute("aria-label", `解析图 ${index + 1} 排法`);
        [["auto", "自动"], ["block", "整行"], ["left", "左上"], ["right", "右上"]].forEach(([value, textLabel]) => {
          const opt = node("option", "", textLabel);
          opt.value = value;
          layout.append(opt);
        });
        layout.value = figure.layout || "auto";
        layout.title = "自动：竖图放右上让文字绕排，横图照旧整行。左上/右上：图和正文并排。";
        const syncPositionLabels = () => {
          const beside = layout.value === "left" || layout.value === "right";
          position.children[0].textContent = "答案内";
          position.children[1].textContent = beside ? "解析开头" : "解析前";
          position.children[2].textContent = beside ? "解析末尾" : "解析后";
          position.children[3].textContent = beside ? "指定段落旁" : "指定段落后";
        };
        layout.addEventListener("change", () => {
          figure.layout = layout.value;
          syncLayoutHints();
          setWidth(figure.display_width, { preview: false });
          syncPositionLabels();
          refreshAllSync();
        });
        const fit = node("button", "button quiet small", "适合环绕");
        fit.type = "button";
        fit.title = "把图收到正文的一半左右并放到右上角，适合竖图、示意图；横图仍建议整行。";
        fit.addEventListener("click", () => {
          figure.layout = "right";
          layout.value = "right";
          setWidth(75, { preview: false });
          syncLayoutHints();
          syncPositionLabels();
          refreshAllSync();
        });

        const position = node("select");
        position.setAttribute("aria-label", `解析图 ${index + 1} 插入位置`);
        [["answer", "答案内"], ["before", "解析前"], ["after", "解析后"], ["paragraph", "指定段落后"]].forEach(([value, label]) => {
          const opt = node("option", "", label);
          opt.value = value;
          position.append(opt);
        });
        position.value = figure.position;
        syncPositionLabels();
        syncLayoutHints();

        const paragraph = node("input");
        paragraph.type = "number";
        paragraph.min = "1";
        paragraph.max = "1001";
        paragraph.value = (figure.paragraph || 0) + 1;
        paragraph.setAttribute("aria-label", "插入到第几段后");
        paragraph.hidden = figure.position !== "paragraph";

        position.addEventListener("change", () => {
          figure.position = position.value;
          if (figure.position === "answer") {
            figure.layout = "block";
            layout.value = "block";
          }
          paragraph.hidden = figure.position !== "paragraph";
          syncLayoutHints();
          syncPositionLabels();
          refreshAllSync();
        });
        paragraph.addEventListener("input", () => {
          const val = Number(paragraph.value);
          if (String(paragraph.value).trim() && Number.isInteger(val) && val >= 1 && val <= 1001) {
            figure.paragraph = val - 1;
            schedulePreview();
          }
          syncTopBarState();
        });
        paragraph.addEventListener("change", () => {
          figure.paragraph = Math.max(0, Math.min(1000, Math.floor(Number(paragraph.value) || 1) - 1));
          paragraph.value = figure.paragraph + 1;
          refreshAllSync();
        });

        const actions = node("div", "answer-image-tools");
        const move = (direction) => {
          const list = record.solutionValue.figures;
          const to = index + direction;
          if (to < 0 || to >= list.length) return;
          [list[index], list[to]] = [list[to], list[index]];
          renderSolutionFigures();
          refreshAllSync();
        };
        for (const [label, direction] of [["上移", -1], ["下移", 1]]) {
          const btn = node("button", "button quiet small", label);
          btn.type = "button";
          btn.disabled = index + direction < 0 || index + direction >= record.solutionValue.figures.length;
          btn.dataset.unavailable = btn.disabled ? "1" : "0";
          btn.addEventListener("click", () => move(direction));
          actions.append(btn);
        }
        const remove = node("button", "button quiet small", "移除");
        remove.type = "button";
        remove.addEventListener("click", () => {
          record.solutionValue.figures.splice(index, 1);
          renderSolutionFigures();
          refreshAllSync();
        });
        actions.append(remove);

        fields.append(widthLabel, slider, heightHint, layoutLabel, layout, fit, position, paragraph, actions, presets, capHint);
        row.append(image, fields);
        controls.solutionFiguresList.append(row);
        record.figureInputs.push({ figure, width, paragraph });
      });
    }

    function renderVersions() {
      if (!controls || !record) return;
      const history = Array.isArray(record.history) ? record.history.filter((row) => row && row.id) : [];
      controls.versions.hidden = history.length < 2;
      controls.versionsSummary.textContent = history.length > 1 ? `这份解析有 ${history.length} 个版本` : "这份解析的版本";
      controls.versionsBody.replaceChildren();
      history.forEach((row) => {
        const isCurrent = Boolean(record.base) && row.id === record.base;
        const entry = node("div", `answer-version${isCurrent ? " current" : ""}`);
        const head = node("div", "answer-version-head");
        head.append(node("strong", "", isCurrent ? "当前在用" : "以前那一版"));
        head.append(node("span", "hint", formatStamp(row.created_at)));
        if (row.needs_check) head.append(node("span", "editor-bar-badge is-locked", "和现在的题面对不上"));
        entry.append(head);

        const body = node("div", "paper answer-version-body");
        body.hidden = true;
        S.render(body, row, { node, QB, empty: "这一版没有文字。" });
        entry.append(body);

        const actions = node("div", "answer-image-tools");
        const showBtn = node("button", "button small", "看内容");
        showBtn.type = "button";
        showBtn.addEventListener("click", () => {
          body.hidden = !body.hidden;
          showBtn.textContent = body.hidden ? "看内容" : "收起内容";
        });
        actions.append(showBtn);

        if (!isCurrent) {
          const backBtn = node("button", "button small", "填回编辑区");
          backBtn.type = "button";
          backBtn.addEventListener("click", async () => {
            if (loading || saving) return;
            const session = epoch;
            if (S.hasContent(record.solutionValue) && solutionChanged()
              && !(await confirm({
                title: "用这一版盖掉现在编辑区里的内容？",
                text: "你在本题已经改过答案或解析。填回后这里会换成这一版，刚才改的不会留着。",
                ok: "填回"
              }))) {
              return;
            }
            if (session !== epoch || !dialog?.open || !record) return;
            record.solutionValue = S.editable(row);
            record.aiFields = [];
            record.initialAi = {};
            controls.answerInput.value = record.solutionValue.answer;
            controls.analysisInput.value = record.solutionValue.analysis;
            fitTextBoxes();
            renderSolutionFigures();
            refreshAllSync();
            notify("这一版已填进编辑区。核对后点保存才会入库。");
          });
          actions.append(backBtn);
        }
        entry.append(actions);
        controls.versionsBody.append(entry);
      });
    }

    function clearCrop() {
      cropStart = null;
      cropRange = null;
      if (controls) {
        controls.cropBox.hidden = true;
        clearCropOcr();
        syncCropActions();
      }
    }

    function selectedCropRegion(minimum = 3) {
      if (!cropRange || cropStart) return null;
      const bbox = cropRange.map(Math.round);
      if (bbox[2] - bbox[0] < minimum || bbox[3] - bbox[1] < minimum) return null;
      return { page_idx: Number(controls.pages.value), bbox };
    }

    function fragmentTargetAt(input) {
      const field = OPTION_KEYS.find((key) => optionEditor.inputs[key] === input);
      const isOption = field && !optionEditor.container.hidden && !optionEditor.rows[field].hidden && !input.disabled;
      const target = isOption ? input : controls.stemInput;
      return {
        input: target,
        field: isOption ? field : "stem",
        label: isOption ? `选项 ${field}` : "题干",
        value: target.value,
        start: target.selectionStart ?? target.value.length,
        end: target.selectionEnd ?? target.value.length
      };
    }

    function fragmentTargetIsCurrent() {
      if (!fragmentTarget || fragmentTarget.input.disabled || fragmentTarget.input.value !== fragmentTarget.value) return false;
      const visible = fragmentTargetAt(fragmentTarget.input);
      return visible.input === fragmentTarget.input;
    }

    function syncCropActions() {
      const busy = loading || saving || uploading;
      const isWhole = cropMode === "whole";
      const isFragment = cropMode === "fragment";
      const region = selectedCropRegion(cropMode === "image" ? 2 : 3);
      const ready = !busy && !ocrRequest && !cropStart;
      const targetIsCurrent = isFragment && fragmentTargetIsCurrent();
      const canRead = ready && record?.questionEditable && (isWhole || targetIsCurrent);
      const showingReview = !controls.cropReview.hidden;
      controls.cropSave.disabled = showingReview || (cropMode === "image"
        ? !ready || !region
        : !canRead || (isWhole ? !wholeRegions.length && !region : !region));
      controls.addCropPart.disabled = !canRead || !isWhole || !region || wholeRegions.length >= 11;
      controls.cropInsert.disabled = !isFragment || !canRead || !controls.cropText.value.trim();
      controls.applyWhole.disabled = !isWhole || !canRead;
      controls.cropTarget.hidden = !isFragment;
      if (isFragment && fragmentTarget) {
        const { label, start, end } = fragmentTarget;
        controls.cropTarget.textContent = start === end ? "插入位置 · " + label : "替换所选文字 · " + label;
        controls.cropInsert.textContent = start === end
          ? `插入到${label}光标处`
          : fragmentTarget.field === "stem" ? "替换题干中选中的文字" : `替换${label} 中选中的文字`;
        if (!targetIsCurrent && !busy) {
          controls.cropStatus.textContent = `${label}已变动。请在编辑区重新选中文字，再点「对照原卷」。`;
        }
      }
    }

    function clearCropOcr() {
      ocrRequest = null;
      wholeCandidate = null;
      controls.cropReview.hidden = true;
      controls.cropCandidate.hidden = true;
      controls.wholeCandidate.hidden = true;
      controls.cropRedo.hidden = true;
      controls.cropSurface.hidden = false;
      controls.cropEvidence.removeAttribute("src");
      controls.cropEvidence.hidden = true;
      controls.cropText.value = "";
      controls.cropTextPreview.replaceChildren();
      controls.wholeChanges.replaceChildren();
      controls.cropStatus.textContent = "";
    }

    function closeCrop() {
      cropSession = null;
      controls.crop.hidden = true;
      controls.sourceOcrBtn.setAttribute("aria-expanded", "false");
      controls.cropImage.removeAttribute("src");
      controls.cropImage.dataset.ready = "false";
      dialog.classList.remove("stem-crop-open");
      if (cropMode !== "image") {
        controls.crop.remove();
        controls.cropHome.append(controls.crop);
      }
      cropMode = "image";
      fragmentTarget = null;
      wholeRegions = [];
      clearCrop();
    }

    function setQuestionCropMode(mode) {
      if (mode === "fragment") fragmentTarget = fragmentTargetAt(lastQuestionInput);
      cropMode = mode;
      controls.cropModeSelect.value = mode;
      const isWhole = mode === "whole";
      controls.cropSave.textContent = isWhole ? "识读整题" : "识读这块";
      controls.cropParts.hidden = !isWhole;
      wholeRegions = [];
      renderCropParts();
      clearCrop();
    }

    function renderCropParts() {
      controls.cropPartList.replaceChildren();
      wholeRegions.forEach((region, index) => {
        const remove = node("button", "button quiet small", `${index + 1}. 第 ${region.page_idx + 1} 页 ×`);
        remove.type = "button";
        remove.setAttribute("aria-label", `移除第 ${index + 1} 段选框`);
        remove.addEventListener("click", () => {
          wholeRegions.splice(index, 1);
          renderCropParts();
          clearCropOcr();
          syncCropActions();
        });
        controls.cropPartList.append(remove);
      });
    }

    function addCropPart() {
      const region = selectedCropRegion();
      if (!region || controls.addCropPart.disabled) return;
      if (wholeRegions.some((part) => part.page_idx === region.page_idx && part.bbox.every((v, i) => v === region.bbox[i]))) {
        controls.cropStatus.textContent = "这段范围已经加过了。";
        return;
      }
      wholeRegions.push(region);
      renderCropParts();
      clearCrop();
    }

    function showCropReview(imageUrl) {
      controls.cropReview.hidden = false;
      controls.cropSurface.hidden = true;
      controls.cropRedo.hidden = false;
      if (typeof imageUrl === "string" && imageUrl.startsWith("data:image/jpeg;base64,")) {
        controls.cropEvidence.src = imageUrl;
        controls.cropEvidence.hidden = false;
      }
    }

    function updateFragmentPreview() {
      QB.renderTypeset(controls.cropTextPreview, controls.cropText.value, { empty: "" });
      syncCropActions();
    }

    async function readCropText() {
      if (controls.cropSave.disabled || !record) return;
      const request = {};
      const readingWhole = cropMode === "whole";
      const region = selectedCropRegion();
      const regions = readingWhole ? [...wholeRegions, ...(region ? [region] : [])] : [region];
      if (new Set(regions.map((part) => JSON.stringify(part))).size !== regions.length) {
        controls.cropStatus.textContent = "最后选的范围已经在本题里，请重新选框。";
        return;
      }
      clearCropOcr();
      ocrRequest = request;
      controls.cropStatus.textContent = "正在识读选框中的文字…";
      syncCropActions();
      try {
        const body = await post(`/api/library/${encodeURIComponent(record.id)}/recrop`, {
          action: readingWhole ? "ocr_preview" : "ocr_fragment",
          regions,
          ...(readingWhole ? {} : { target: fragmentTarget.field })
        });
        if (ocrRequest !== request) return;
        if (readingWhole) {
          showWholeCandidate(body.preview, regions);
        } else {
          const result = String(body.text || "").trim();
          if (!result) throw new Error("这块范围内没有读出文字，请调整选框后重试。");
          controls.cropText.value = result;
          controls.cropCandidate.hidden = false;
          showCropReview(body.image_data_url);
          updateFragmentPreview();
          controls.cropStatus.textContent = "请对照原卷裁片核对文字和公式。";
        }
      } catch (error) {
        if (ocrRequest === request) controls.cropStatus.textContent = error.message || "识读失败，请重试。";
      } finally {
        if (ocrRequest === request) {
          ocrRequest = null;
          syncCropActions();
        }
      }
    }

    function insertCropText() {
      if (controls.cropInsert.disabled || controls.cropCandidate.hidden || !fragmentTargetIsCurrent()) return;
      const { input, value, start, end, label } = fragmentTarget;
      let text = input === controls.stemInput ? controls.cropText.value : controls.cropText.value.replace(/[\r\n]+/g, " ");
      const delimiterWidth = (raw) => raw.startsWith("$$") || raw.startsWith("\\[") || raw.startsWith("\\(") ? 2 : 1;
      const insideMath = QB.typesetSegments?.(value).some((part) => {
        if (part.type !== "math" || part.auto) return false;
        const width = delimiterWidth(value.slice(part.start, part.end));
        return start >= part.start + width && end <= part.end - width;
      });
      if (insideMath) {
        const fragment = text.trim();
        const explicit = QB.typesetSegments(fragment).find((part) =>
          part.type === "math" && !part.auto && part.start === 0 && part.end === fragment.length);
        if (explicit) {
          const width = delimiterWidth(fragment);
          text = fragment.slice(width, -width);
        }
      }
      if (value.length - (end - start) + text.length > input.maxLength) {
        controls.cropStatus.textContent = `${label}超过长度限制，请缩短识读文字。`;
        return;
      }
      input.value = value.slice(0, start) + text + value.slice(end);
      closeCrop();
      input.focus();
      input.setSelectionRange(start + text.length, start + text.length);
      cursorSync?.setActiveInput(input);
      fitTextBoxes();
      refreshAllSync();
    }

    function draftField(draft, field) {
      if (field === "stem") return draft.body_mode === "source_image" ? "" : draft.stem;
      if (field === "question_type") return draft.question_type;
      return draft.options[field] || "";
    }

    function showWholeCandidate(preview, regions) {
      if (!preview || typeof preview.stem !== "string" || !preview.stem.trim()) {
        throw new Error("没能读出完整题干，请检查选框。");
      }
      const draft = collectQuestionDraft();
      const baseline = JSON.parse(record.questionBaseline);
      const fields = ["question_type", "stem", ...OPTION_KEYS];
      const changes = [];
      const rows = [];
      const typeName = (type) => Array.from(controls.typeSelect.children).find((option) => option.value === type)?.textContent || type;
      for (const field of fields) {
        const before = draftField(draft, field);
        const after = field === "stem" ? preview.stem
          : field === "question_type" ? preview.question_type : (preview.options?.[field] || "");
        if (before === after || typeof after !== "string") continue;
        const label = field === "stem" ? "题干" : field === "question_type" ? "题型" : `选项 ${field}`;
        const row = node("div", "whole-crop-change");
        const toggle = node("input");
        toggle.type = "checkbox";
        // Missing OCR text and fields with manual edits require an explicit choice.
        toggle.checked = Boolean(after) && before === draftField(baseline, field);
        const heading = node("label");
        heading.append(toggle, node("strong", "", label));
        const comparison = node("div", "whole-crop-comparison");
        for (const [caption, value] of [["当前草稿", before], ["识读结果", after]]) {
          const column = node("div");
          const display = node("div", "paper");
          if (field === "question_type") display.textContent = typeName(value);
          else QB.renderTypeset(display, value, { empty: "（空）" });
          column.append(node("small", "hint", caption), display);
          comparison.append(column);
        }
        row.append(heading, comparison);
        rows.push(row);
        changes.push({ field, before, after, toggle });
      }
      wholeCandidate = { changes, regions: preview.regions || regions, bodyMode: draft.body_mode };
      controls.wholeChanges.replaceChildren(...rows);
      controls.wholeCandidate.hidden = false;
      showCropReview(preview.image_data_url);
      controls.cropStatus.textContent = draft.body_mode === "source_image"
        ? "采用后会改为文字题。请勾选要采用的题干与选项。"
        : changes.length ? "勾选要填入草稿的差异，新范围会一并填入。" : "识读文字与草稿一致，可以只采用新范围。";
    }

    function applyWholeCandidate() {
      if (controls.applyWhole.disabled || !wholeCandidate) return;
      const { changes, regions, bodyMode } = wholeCandidate;
      const draft = collectQuestionDraft();
      const chosen = changes.filter((change) => change.toggle.checked);
      if (draft.body_mode !== bodyMode || chosen.some(({ field, before }) => draftField(draft, field) !== before)) {
        controls.cropStatus.textContent = "相应内容已在编辑区改动。请取消勾选这些项，或重新识读后再核对。";
        return;
      }
      const values = { ...draft.options };
      const stem = chosen.find((change) => change.field === "stem")?.after ?? draftField(draft, "stem");
      const type = chosen.find((change) => change.field === "question_type")?.after ?? draft.question_type;
      if (!stem.trim() || type === "unknown") {
        controls.cropStatus.textContent = "请先采用或填写有效的文字题干和题型。";
        return;
      }
      for (const { field, after } of chosen) {
        if (OPTION_KEYS.includes(field)) values[field] = after;
      }
      controls.modeSelect.value = "text";
      controls.typeSelect.value = type;
      controls.barObj?.syncType?.();
      controls.stemInput.value = stem;
      optionEditor.setValues(values, record.questionFigures.filter((figure) => !figure.removed));
      const savedRegions = record.sources.map(({ page_idx, bbox }) => ({ page_idx, bbox }));
      record.pendingRegions = JSON.stringify(savedRegions) === JSON.stringify(regions) ? null : regions;
      closeCrop();
      applyFocusField("stem");
      stemToolbar.syncTypeState();
      fitTextBoxes();
      refreshAllSync();
      notify("选中的内容和新范围已填入草稿。");
    }

    function updateCrop(point) {
      const clamped = point.map((val) => Math.max(0, Math.min(1000, val)));
      cropRange = [
        Math.min(cropStart[0], clamped[0]),
        Math.min(cropStart[1], clamped[1]),
        Math.max(cropStart[0], clamped[0]),
        Math.max(cropStart[1], clamped[1])
      ];
      const [x0, y0, x1, y1] = cropRange;
      Object.assign(controls.cropBox.style, {
        left: `${x0 / 10}%`,
        top: `${y0 / 10}%`,
        width: `${(x1 - x0) / 10}%`,
        height: `${(y1 - y0) / 10}%`
      });
      controls.cropBox.hidden = false;
    }

    function showCropPage() {
      if (!controls || !record?.item?.document_id) return;
      clearCrop();
      cropZoom = 1;
      controls.cropSurface.style.width = "100%";
      controls.cropScroll.scrollTop = 0;
      controls.cropScroll.scrollLeft = 0;
      controls.cropImage.dataset.ready = "false";
      controls.cropImage.src = `/api/documents/${encodeURIComponent(record.item.document_id)}/pages/${Number(controls.pages.value)}/preview`;
    }

    async function openCrop(mode = "image") {
      if (!record?.item?.document_id || loading || saving || uploading) return;
      const reading = mode !== "image";
      if (reading && !record.questionEditable) return;
      if (!controls.crop.hidden && (cropMode !== "image") === reading) {
        if (cropMode === "fragment") {
          const next = fragmentTargetAt(lastQuestionInput);
          const keys = ["input", "value", "start", "end"];
          if (keys.some((key) => next[key] !== fragmentTarget[key])) {
            fragmentTarget = next;
            clearCropOcr();
            syncCropActions();
          }
        }
        controls.crop.scrollIntoView({ block: "nearest" });
        return;
      }
      closeCrop();
      const session = {};
      cropSession = session;
      cropMode = mode;
      const targetRecord = record;
      controls.cropModeSelect.hidden = !reading;
      controls.cropModeSelect.children[0].disabled = controls.stemInput.disabled;
      controls.pages.setAttribute("aria-label", reading ? "选择原卷页码" : "解析图来源页");
      if (reading) {
        setQuestionCropMode(mode);
      } else {
        controls.cropSave.textContent = "加入解析图";
        controls.cropParts.hidden = true;
      }
      controls.cropImage.alt = reading ? "待补识的原卷页" : "原卷解析图来源页";
      controls.cropStatus.hidden = !reading;
      if (reading) {
        controls.crop.remove();
        controls.sourceSticky.append(controls.crop);
        dialog.classList.add("stem-crop-open");
      }
      controls.crop.hidden = false;
      if (reading) {
        controls.sourceOcrBtn.setAttribute("aria-expanded", "true");
        controls.crop.scrollIntoView({ block: "nearest" });
      }
      controls.pages.replaceChildren();
      let show = true;
      try {
        show = root.localStorage?.getItem("qb-crop-guidance") !== "0";
      } catch {
        // 无法读取本地偏好时保持默认显示引导提示
      }
      controls.cropHint.hidden = !show;
      controls.hintToggle.checked = show;
      try {
        const body = await api(`/api/papers/${encodeURIComponent(targetRecord.item.document_id)}`);
        if (cropSession !== session || !dialog?.open || record !== targetRecord) return;
        for (const page of body.paper?.pages || body.pages || []) {
          const opt = node("option", "", `第 ${page.page_idx + 1} 页`);
          opt.value = page.page_idx;
          controls.pages.append(opt);
        }
        if (!controls.pages.children.length) throw new Error("原卷页暂时无法打开，请检查原卷是否仍在本机。");
        controls.pages.value = controls.pages.children[0].value;
        const first = (targetRecord.pendingRegions || targetRecord.sources || []).find((src) => Number.isInteger(src.page_idx));
        if (first && Array.from(controls.pages.children).some((opt) => Number(opt.value) === first.page_idx)) {
          controls.pages.value = first.page_idx;
        }
        showCropPage();
      } catch (error) {
        if (cropSession !== session || !dialog?.open) return;
        closeCrop();
        notify(error.message, "error");
      }
    }

    async function saveCrop() {
      if (!record || !cropRange || cropStart || saving || uploading || loading) return;
      const targetRecord = record;
      const requestToken = token;
      const requestEpoch = epoch;
      const bbox = cropRange.map(Math.round);
      uploading = true;
      syncQuestionEditability();
      controls.cropSave.disabled = true;
      try {
        const body = await post(`/api/library/${encodeURIComponent(targetRecord.id)}/solution-images`, {
          page_idx: Number(controls.pages.value),
          bbox
        });
        if (requestToken !== token || !dialog?.open || record !== targetRecord) return;
        targetRecord.solutionValue.figures.push(...S.figuresOf({ figures: [body.figure] }));
        closeCrop();
        renderSolutionFigures();
        refreshAllSync();
      } catch (error) {
        if (requestToken === token && dialog?.open) {
          notify(error.message, "error");
          controls.cropSave.disabled = false;
        }
      } finally {
        if (requestEpoch === epoch) {
          uploading = false;
          syncQuestionEditability();
        }
      }
    }

    /**
     * 把一张已经挂在题干/选项上的配图改判为「解析图」。
     *
     * AGENTS 里写明解析图归属于答案解析记录，所以这里不是改字段，而是把图片
     * 搬到解析处：取到图片字节后走既有的 /solution-images 上传，再从题目配图
     * 列表里摘掉它。保存后 Word/PDF 会把这张图排在解析段落，题面不再出现。
     */
    async function moveFigureToSolution(fig) {
      if (!record || !record.questionEditable || controls?.modeSelect?.value === "source_image"
        || saving || uploading || loading) return false;
      const targetRecord = record;
      const requestToken = token;
      const requestEpoch = epoch;
      const src = String(fig.url || "");
      if (!src) {
        notify("这张图还没有可用的图片地址，先保存一次或在原卷重新裁图，再改成解析图。", "error");
        return false;
      }
      uploading = true;
      syncQuestionEditability();
      try {
        const response = await fetch(src, { credentials: "same-origin" });
        if (!response.ok) throw new Error("读取这张配图失败，请刷新后重试");
        const blob = await response.blob();
        if (!/image\/(png|jpeg|webp)/.test(blob.type)) throw new Error("这张图不是 PNG/JPEG/WebP，暂时不能改成解析图");
        const type = blob.type === "image/jpeg" ? "image/jpeg" : (blob.type === "image/webp" ? "image/webp" : "image/png");
        const name = type === "image/jpeg" ? "解析图.jpg" : (type === "image/webp" ? "解析图.webp" : "解析图.png");
        const form = new FormData();
        form.append("image", new File([blob], name, { type }), name);
        const body = await api(`/api/library/${encodeURIComponent(targetRecord.id)}/solution-images`, {
          method: "POST",
          headers: { "X-QB-Request": "1" },
          body: form
        });
        if (requestToken !== token || !dialog?.open || record !== targetRecord) return false;
        const added = S.figuresOf({ figures: [body.figure] }).map((fig2) => ({ ...fig2, position: "after" }));
        targetRecord.solutionValue.figures.push(...added);
        const at = (targetRecord.questionFigures || []).indexOf(fig);
        if (at >= 0) targetRecord.questionFigures.splice(at, 1);
        optionEditor?.updateFigures((targetRecord.questionFigures || []).filter((item) => !item.removed));
        renderQuestionFigures();
        renderSolutionFigures();
        refreshAllSync();
        notify("已改成解析配图：这张图只在解析处出现，点保存后生效。", "success");
        return true;
      } catch (error) {
        if (requestEpoch === epoch && dialog?.open) notify(error.message || "改成解析配图失败", "error");
        return false;
      } finally {
        if (requestEpoch === epoch) {
          uploading = false;
          syncQuestionEditability();
        }
      }
    }

    async function uploadQuestionFigureFiles(files, slot = "stem") {
      if (!record || !record.questionEditable || controls?.modeSelect?.value === "source_image"
        || saving || uploading || loading || !files.length) return;
      const targetRecord = record;
      const requestToken = token;
      const requestEpoch = epoch;
      const targetSlot = slot === "stem" || OPTION_KEYS.includes(slot) ? slot : "stem";
      uploading = true;
      syncQuestionEditability();
      try {
        for (const file of files) {
          if (!/image\/(png|jpeg|webp)/.test(file.type)) throw new Error("请选择 PNG、JPEG 或 WebP 图片");
          if (file.size > 12 * 1024 * 1024) throw new Error("题目配图较大，请压缩到 12 MB 以内再上传");
          const form = new FormData();
          form.append("image", file, file.name || "题目配图.png");
          form.append("slot", targetSlot);
          const body = await api(`/api/library/${encodeURIComponent(targetRecord.id)}/question-figures`, {
            method: "POST",
            headers: { "X-QB-Request": "1" },
            body: form
          });
          if (requestToken !== token || !dialog?.open || record !== targetRecord) return;
          const fig = body.figure || {};
          targetRecord.questionFigures.push({
            file: fig.file || "",
            uploaded_asset: fig.uploaded_asset || "",
            url: fig.url || "",
            slot: fig.slot || targetSlot,
            layout: fig.layout || "auto",
            caption: "",
            anchor: "",
            anchor_host: "stem",
            row_group: "",
            removed: false,
            raw: fig
          });
          if (OPTION_KEYS.includes(fig.slot || targetSlot)) optionEditor?.ensureKeyVisible(fig.slot || targetSlot);
          optionEditor?.updateFigures((targetRecord.questionFigures || []).filter((item) => !item.removed));
          renderQuestionFigures();
          refreshAllSync();
          notify((fig.slot || targetSlot) === "stem" ? "已添加为题干配图，点保存后生效。" : `已添加为选项 ${fig.slot || targetSlot} 配图，点保存后生效。`, "success");
        }
      } catch (error) {
        if (requestEpoch === epoch && dialog?.open) notify(error.message, "error");
      } finally {
        if (requestEpoch === epoch) {
          uploading = false;
          syncQuestionEditability();
        }
      }
    }

    async function uploadFiles(files, { targetPosition = "after" } = {}) {
      if (!record || saving || uploading || loading || !files.length) return;
      const targetRecord = record;
      const requestToken = token;
      const requestEpoch = epoch;
      const nextPos = ["answer", "before", "after", "paragraph"].includes(targetPosition) ? targetPosition : "after";
      uploading = true;
      syncQuestionEditability();
      try {
        for (const file of files) {
          if (!/image\/(png|jpeg|webp)/.test(file.type)) throw new Error("请选择 PNG、JPEG 或 WebP 图片");
          if (file.size > 12 * 1024 * 1024) throw new Error("图片较大，请压缩到 12 MB 以内再上传");
          const form = new FormData();
          form.append("image", file, file.name || (nextPos === "answer" ? "答案图.png" : "解析图.png"));
          const body = await api(`/api/library/${encodeURIComponent(targetRecord.id)}/solution-images`, {
            method: "POST",
            headers: { "X-QB-Request": "1" },
            body: form
          });
          if (requestToken !== token || !dialog?.open || record !== targetRecord) return;
          const added = S.figuresOf({ figures: [body.figure] }).map((fig) => ({
            ...fig,
            position: nextPos,
            ...(nextPos === "answer" ? { layout: "block" } : {})
          }));
          targetRecord.solutionValue.figures.push(...added);
          renderSolutionFigures();
          refreshAllSync();
          notify(nextPos === "answer" ? "已添加为答案配图，点保存后生效。" : "已添加为解析配图，点保存后生效。", "success");
        }
      } catch (error) {
        if (requestEpoch === epoch && dialog?.open) notify(error.message, "error");
      } finally {
        if (requestEpoch === epoch) {
          uploading = false;
          syncQuestionEditability();
        }
      }
    }

    function closeSourceLightbox() {
      if (!controls?.sourceLightbox || controls.sourceLightbox.hidden) return false;
      controls.sourceLightbox.hidden = true;
      controls.sourceLightboxImg?.removeAttribute?.("src");
      return true;
    }

    async function loadSourceLightboxPages(docId, preferredPageIdx) {
      if (!controls?.sourceLightbox || !docId) return;
      const requestToken = token;
      try {
        const body = await api(`/api/papers/${encodeURIComponent(docId)}`);
        if (requestToken !== token || !dialog?.open || controls.sourceLightbox.hidden) return;
        const pageList = body.paper?.pages || body.pages || [];
        if (!pageList.length) return;
        controls.sourceLightboxPages.replaceChildren();
        pageList.forEach((page) => {
          const opt = node("option", "", `第 ${page.page_idx + 1} 页`);
          opt.value = page.page_idx;
          controls.sourceLightboxPages.append(opt);
        });
        const target = pageList.some((p) => p.page_idx === preferredPageIdx)
          ? preferredPageIdx
          : pageList[0].page_idx;
        controls.sourceLightboxPages.value = target;
        controls.sourceLightboxPages.hidden = false;
      } catch {
        // 即使整卷列表没取到，当前裁片高清放大图依然可以正常看
      }
    }

    function openSourceViewer() {
      if (!record?.item) return;
      if (typeof openOptions.onOpenSource === "function") {
        openOptions.onOpenSource(record.item);
        return;
      }
      if (!controls?.sourceLightbox) return;
      const box = controls.sourceLightbox;
      const img = controls.sourceLightboxImg;
      const docId = record.item.document_id || "";
      const firstPage = (record.sources || []).find((src) => Number.isInteger(src.page_idx))?.page_idx ?? 0;

      box.dataset.zoom = "100";
      controls.sourceLightboxTitle.textContent = `${itemLabel(record.item)} · 原卷对照`;
      controls.sourceLightboxZoomLabel.textContent = "100%";
      controls.sourceLightboxModeBtn.hidden = !docId;
      controls.sourceLightboxModeBtn.textContent = "看整页原卷";
      controls.sourceLightboxPages.hidden = true;
      controls.sourceLightboxPages.replaceChildren();
      box.dataset.viewMode = "crop";
      img.style.width = "min(960px, 92vw)";
      img.src = controls.sourceImg?.src || `/api/library/${encodeURIComponent(record.id)}/crop`;
      box.hidden = false;

      if (docId) void loadSourceLightboxPages(docId, firstPage);
    }

    function init() {
      if (dialog) return;
      ensureHelpers();

      dialog = node("dialog", "qb-editor-shell no-source");
      dialog.id = "unifiedEditorDialog";
      dialog.setAttribute("aria-label", "题目与答案统一编辑工作台");

      const typeSelect = node("select");
      typeSelect.setAttribute("aria-label", "题型");
      let unknownTypeOption = null;
      Object.entries(TYPES).forEach(([key, label]) => {
        const option = node("option", "", label);
        option.value = key;
        if (key === "unknown") unknownTypeOption = option;
        typeSelect.append(option);
      });

      const barObj = H.buildEditorBar({
        createEl: node,
        backLabel: "← 返回",
        backTitle: "返回题库列表；有未保存修改会先确认（Esc）",
        onBack: () => { void close(); },
        countText: "",
        onPrev: () => { void stepQuestion(-1); },
        onNext: () => { void stepQuestion(1); },
        prevDisabled: true,
        nextDisabled: true,
        typeSelect,
        saveLabel: "保存",
        saveTitle: "Ctrl+Enter / Ctrl+S 保存 · Esc 返回",
        onSave: () => { void saveCurrent(); }
      });

      const sourcePane = node("div", "card-source");
      const sourceSticky = node("div", "source-sticky");
      const sourceHead = node("div", "source-head");
      sourceHead.style.display = "flex";
      sourceHead.style.alignItems = "center";
      sourceHead.style.justifyContent = "space-between";
      sourceHead.style.gap = "8px";
      const sourceLabel = node("p", "source-label", "🔍 原卷截图 · 点击放大对照");
      sourceHead.append(sourceLabel);
      const sourceCropFrame = node("div", "source-crop-frame");
      const sourceImg = node("img");
      sourceImg.alt = "题目原卷截图";
      sourceImg.title = "点击查看原卷高清扫描件";
      sourceImg.addEventListener("load", () => {
        if (dialog?.open && sourceImg.naturalWidth > 0) {
          dialog.classList?.remove("no-source");
        }
      });
      sourceImg.addEventListener("error", () => {
        dialog?.classList?.add("no-source");
      });
      sourceImg.addEventListener("click", openSourceViewer);
      sourceCropFrame.append(sourceImg);
      sourceSticky.append(sourceHead, sourceCropFrame);
      sourcePane.append(sourceSticky);

      const cardBody = node("div", "card-body");
      const form = node("form", "editor");
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        void saveCurrent();
      });

      const statusLine = node("p", "editor-status-line");
      statusLine.setAttribute("role", "status");
      statusLine.setAttribute("aria-live", "polite");

      const lockBanner = node("div", "editor-lock-banner");
      lockBanner.hidden = true;

      const modeSelect = node("select");
      modeSelect.setAttribute("aria-label", "正文形式");
      [["text", "文字题面"], ["source_image", "保留原图题面"]].forEach(([val, text]) => {
        const opt = node("option", "", text);
        opt.value = val;
        modeSelect.append(opt);
      });
      const modeField = node("label", "field inline");
      modeField.append(node("span", "", "正文"), modeSelect);
      modeField.hidden = true;

      const stemInput = node("textarea", "stem-input");
      stemInput.rows = 3;
      stemInput.maxLength = 20000;
      stemInput.spellcheck = false;
      stemInput.setAttribute("aria-label", "题干");
      const stemField = node("label", "field");
      stemField.append(node("span", "", "题干（公式用 $…$ 包住的 LaTeX）"), stemInput);

      stemToolbar = H.buildStemToolbar({
        stemInput,
        typeSelect,
        onToast: notify,
        createEl: node,
        afterChange: () => {
          fitTextBoxes();
          refreshAllSync();
        }
      });

      optionEditor = H.buildDynamicOptionEditor({
        optionKeys: OPTION_KEYS,
        maxLength: 4000,
        createEl: node,
        shortcutRoot: form,
        onToast: notify,
        onInput: () => refreshAllSync(),
        onAdd: (_key, input) => {
          cursorSync?.attachInput(input);
          refreshAllSync();
        },
        onRemove: () => refreshAllSync(),
        onChange: () => refreshAllSync()
      });

      const figureManager = node("div", "editor-figure-manager");
      figureManager.hidden = true;

      const answerSection = node("details", "extra editor-answer-section");
      answerSection.open = true;
      answerSection.append(node("summary", "", "答案与解析"));

      const answerHead = node("div", "editor-answer-head");
      answerHead.append(node("span", "editor-answer-subtitle", "支持 $…$ 公式；填空题多空按顺序写在同一答案框内"));

      const answerInput = node("textarea", "editor-answer-input");
      answerInput.rows = 2;
      answerInput.maxLength = 8000;
      answerInput.spellcheck = false;
      answerInput.placeholder = "如 B，或 x = 3（可按 Ctrl+V 直接粘贴答案图）";
      answerInput.setAttribute("aria-label", "答案");
      const answerWrap = node("div", "editor-answer-field-wrap");
      answerWrap.append(answerInput);
      const answerField = node("label", "field");
      answerField.append(node("span", "", "答案"), answerWrap);

      const analysisInput = node("textarea", "editor-analysis-input");
      analysisInput.rows = 4;
      analysisInput.maxLength = 100000;
      analysisInput.spellcheck = false;
      analysisInput.placeholder = "写出解题步骤。公式可写 $\\frac{1}{2}$；空一行分段。（可按 Ctrl+V 粘贴解析图）";
      analysisInput.setAttribute("aria-label", "解析");
      const analysisWrap = node("div", "editor-answer-field-wrap");
      analysisWrap.append(analysisInput);
      const analysisField = node("label", "field");
      analysisField.append(node("span", "", "解析"), analysisWrap);

      aiWidget = H.createAiRecommendWidget({
        QB,
        createEl: node,
        onToast: notify,
        checkApiReady: async () => {
          try {
            const data = await api("/api/settings/library-ai");
            return {
              ready: data?.api_ready === true,
              configured: data?.configured === true,
              message: data?.api_ready === true ? "" : data?.unverified_reason || data?.message || ""
            };
          } catch {
            return null;
          }
        },
        testApi: () => post("/api/settings/library-ai/test", { confirm: true }),
        getEndpoint: () => (record ? `/api/library/${encodeURIComponent(record.id)}/recommend-answer` : ""),
        getPayload: () => {
          const draft = collectQuestionDraft();
          return {
            stem: draft?.stem || "",
            options: draft?.options || {},
            question_type: draft?.question_type || "free_response",
            body_mode: draft?.body_mode || "text",
            figures: (draft?.figures || []).filter((f) => f.file).map((f) => ({ file: f.file, slot: f.slot }))
          };
        },
        hasExistingContent: () => Boolean(answerInput.value.trim() || analysisInput.value.trim()),
        applyResult: (result) => {
          if (!record) return;
          const nextAnswer = String(result.answer ?? "");
          const nextAnalysis = String(result.analysis ?? "");
          record.solutionValue.answer = nextAnswer;
          record.solutionValue.analysis = nextAnalysis;
          answerInput.value = nextAnswer;
          analysisInput.value = nextAnalysis;
          record.initialAi = { answer: nextAnswer, analysis: nextAnalysis };
          record.aiFields = [
            ...(nextAnswer.trim() ? ["answer"] : []),
            ...(nextAnalysis.trim() ? ["analysis"] : [])
          ];
          fitTextBoxes();
          refreshAllSync();
        },
        markAiDraft: () => {
          refreshAllSync();
        },
        onOpenSettings: async (url) => {
          if (await confirmLeaveIfDirty()) {
            forceClose();
            if (typeof openOptions.onOpenSettings === "function") openOptions.onOpenSettings(url);
            else root.location?.assign?.(url);
          }
        }
      });
      answerHead.append(aiWidget.button);

      const imageTools = node("div", "answer-image-tools");
      const answerUploadLabel = node("label", "button quiet small", "上传答案图");
      answerUploadLabel.title = "上传图片显示在答案处；光标在答案框时按 Ctrl+V 也可直接粘贴";
      const answerUploadInput = node("input");
      answerUploadInput.type = "file";
      answerUploadInput.accept = "image/png,image/jpeg,image/webp";
      answerUploadInput.multiple = true;
      answerUploadInput.hidden = true;
      answerUploadInput.addEventListener("change", async () => {
        await uploadFiles(Array.from(answerUploadInput.files || []), { targetPosition: "answer" });
        answerUploadInput.value = "";
      });
      answerUploadLabel.append(answerUploadInput);

      const uploadLabel = node("label", "button quiet small", "上传解析图");
      uploadLabel.title = "上传图片显示在解析处；光标在解析框时按 Ctrl+V 也可直接粘贴";
      const uploadInput = node("input");
      uploadInput.type = "file";
      uploadInput.accept = "image/png,image/jpeg,image/webp";
      uploadInput.multiple = true;
      uploadInput.hidden = true;
      uploadInput.addEventListener("change", async () => {
        await uploadFiles(Array.from(uploadInput.files || []), { targetPosition: "after" });
        uploadInput.value = "";
      });
      uploadLabel.append(uploadInput);

      const sourceOcrBtn = node("button", "button small editor-source-compare", "对照原卷");
      sourceOcrBtn.setAttribute("aria-expanded", "false");
      sourceOcrBtn.setAttribute("aria-controls", "unifiedEditorSourceTools");
      sourceOcrBtn.type = "button";
      sourceOcrBtn.hidden = true;
      sourceOcrBtn.title = "在原卷上局部补字，或重框识读整题";
      sourceOcrBtn.addEventListener("click", () => {
        void openCrop(controls.stemInput.disabled ? "whole" : "fragment");
      });
      barObj.left.append(sourceOcrBtn);

      const cropToggle = node("button", "button quiet small", "原卷裁图");
      cropToggle.type = "button";
      cropToggle.title = "从原卷框选解析配图；也可直接粘贴图片";
      cropToggle.addEventListener("click", () => { void openCrop(); });
      imageTools.append(answerUploadLabel, uploadLabel, cropToggle);

      const solutionFiguresList = node("div", "answer-image-list");

      const cropHome = node("div", "answer-crop-home");
      const crop = node("section", "answer-crop");
      crop.id = "unifiedEditorSourceTools";
      cropHome.append(crop);
      crop.hidden = true;
      const cropBar = node("div", "answer-image-tools");
      const pages = node("select");
      pages.setAttribute("aria-label", "解析图来源页");
      pages.addEventListener("change", showCropPage);
      const cropSave = node("button", "button primary small", "加入解析图");
      cropSave.type = "button";
      cropSave.disabled = true;
      cropSave.addEventListener("click", () => {
        if (cropMode !== "image") void readCropText();
        else void saveCrop();
      });
      const cropClose = node("button", "button quiet small", W?.CROP?.label || "收起裁图");
      cropClose.type = "button";
      cropClose.title = W?.CROP?.hint || "收起原卷裁图面板";
      cropClose.addEventListener("click", () => {
        const reading = cropMode !== "image";
        closeCrop();
        if (reading) sourceOcrBtn.focus();
      });
      const hintLabel = node("label", "answer-crop-hint-switch");
      const hintToggle = node("input");
      hintToggle.type = "checkbox";
      hintLabel.append(hintToggle, root.document.createTextNode("显示画框提示"));
      const cropModeSelect = node("select");
      cropModeSelect.setAttribute("aria-label", "原卷操作方式");
      for (const [value, label] of [["fragment", "局部补字"], ["whole", "重框整题"]]) {
        const option = node("option", "", label);
        option.value = value;
        cropModeSelect.append(option);
      }
      cropModeSelect.addEventListener("change", () => setQuestionCropMode(cropModeSelect.value));
      const cropRedo = node("button", "button quiet small", "调整选框");
      cropRedo.type = "button";
      cropRedo.hidden = true;
      cropRedo.addEventListener("click", () => {
        clearCropOcr();
        syncCropActions();
      });
      cropBar.append(cropModeSelect, pages, cropSave, cropRedo, cropClose, hintLabel);
      const cropTarget = node("small", "crop-target hint");
      cropTarget.hidden = true;
      const cropParts = node("div", "answer-image-tools whole-crop-parts");
      cropParts.hidden = true;
      const addCropPartBtn = node("button", "button quiet small", "加入一段");
      addCropPartBtn.type = "button";
      addCropPartBtn.title = "题目分栏或跨页时，按阅读顺序加入各段范围";
      addCropPartBtn.addEventListener("click", addCropPart);
      const cropPartList = node("div", "answer-image-tools");
      cropParts.append(addCropPartBtn, cropPartList);

      const cropHint = node("div", "answer-crop-guidance");
      cropHint.append(node("span", "", "点第一角 → 移动鼠标 → 点第二角固定。Esc 取消，Ctrl＋滚轮缩放。"));
      const hideHint = node("button", "button quiet small", "以后不再提示");
      hideHint.type = "button";
      const setHint = (show) => {
        cropHint.hidden = !show;
        hintToggle.checked = show;
        try {
          root.localStorage?.setItem("qb-crop-guidance", show ? "1" : "0");
        } catch {
          // 忽略受限环境下的本地存储错误
        }
      };
      hideHint.addEventListener("click", (event) => {
        event.stopPropagation();
        setHint(false);
      });
      hintToggle.addEventListener("change", () => setHint(hintToggle.checked));
      cropHint.append(hideHint);

      const cropScroll = node("div", "answer-crop-scroll");
      const cropSurface = node("div", "answer-crop-surface");
      const cropImage = node("img");
      cropImage.alt = "原卷解析图来源页";
      cropImage.draggable = false;
      cropImage.addEventListener("load", () => {
        if (dialog?.open && !crop.hidden) cropImage.dataset.ready = "true";
      });
      cropImage.addEventListener("error", () => {
        if (!dialog?.open || crop.hidden) return;
        cropImage.dataset.ready = "false";
        clearCrop();
        if (cropMode !== "image") cropStatus.textContent = "这页原卷暂时无法显示，请换页重试。";
        else notify("这页原卷暂时无法显示，请换页重试，或上传、粘贴解析图。", "error");
      });
      const cropBox = node("div", "answer-crop-box");
      cropBox.hidden = true;
      cropSurface.append(cropImage, cropBox);
      cropScroll.append(cropSurface, cropHint);
      const cropStatus = node("p", "stem-crop-status");
      cropStatus.setAttribute("role", "status");
      cropStatus.hidden = true;
      const cropCandidate = node("div", "stem-crop-candidate");
      cropCandidate.hidden = true;
      const cropField = node("label", "field");
      const cropText = node("textarea");
      cropText.rows = 2;
      cropText.addEventListener("input", updateFragmentPreview);
      cropField.append(node("span", "", "识读结果"), cropText);
      const cropInsert = node("button", "button primary small", "插入到题干光标处");
      cropInsert.type = "button";
      cropInsert.disabled = true;
      cropInsert.addEventListener("click", insertCropText);
      const cropTextPreview = node("div", "stem-crop-typeset paper");
      cropTextPreview.setAttribute("aria-label", "公式排版预览");
      cropCandidate.append(cropField, cropTextPreview, cropInsert);
      const wholeCandidate = node("div", "whole-crop-candidate");
      wholeCandidate.hidden = true;
      const wholeChanges = node("div", "whole-crop-changes");
      const applyWhole = node("button", "button primary small", "把勾选内容和新范围填入草稿");
      applyWhole.type = "button";
      applyWhole.addEventListener("click", applyWholeCandidate);
      wholeCandidate.append(wholeChanges, applyWhole);
      const cropReview = node("div", "question-crop-review");
      cropReview.hidden = true;
      const cropEvidence = node("img", "question-crop-evidence");
      cropEvidence.alt = "本次识读的原卷裁片";
      cropEvidence.hidden = true;
      cropReview.append(cropEvidence, cropCandidate, wholeCandidate);
      crop.append(cropBar, cropTarget, cropParts, cropScroll, cropStatus, cropReview);

      cropSurface.addEventListener("click", (event) => {
        if (cropImage.dataset.ready !== "true" || !cropImage.naturalWidth || uploading || saving || event.button !== 0) return;
        const rect = cropImage.getBoundingClientRect();
        const point = [
          Math.max(0, Math.min(1000, ((event.clientX - rect.left) * 1000) / rect.width)),
          Math.max(0, Math.min(1000, ((event.clientY - rect.top) * 1000) / rect.height))
        ];
        if (!cropStart) {
          clearCrop();
          cropStart = point;
          updateCrop(point);
        } else {
          updateCrop(point);
          cropStart = null;
          syncCropActions();
        }
      });
      cropSurface.addEventListener("pointermove", (event) => {
        if (!cropStart) return;
        const rect = cropImage.getBoundingClientRect();
        updateCrop([
          ((event.clientX - rect.left) * 1000) / rect.width,
          ((event.clientY - rect.top) * 1000) / rect.height
        ]);
      });
      cropScroll.addEventListener("wheel", (event) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        cropZoom = Math.max(0.5, Math.min(4, cropZoom * Math.exp(-event.deltaY * 0.002)));
        cropSurface.style.width = `${cropZoom * 100}%`;
      }, { passive: false });

      const setAside = node("section", "answer-set-aside");
      setAside.hidden = true;
      const setAsideTitle = node("strong", "", "题面改过，原来保存的解析还留着");
      const setAsideBody = node("div", "paper");
      const restoreBtn = node("button", "button small", "填回编辑区");
      restoreBtn.type = "button";
      restoreBtn.addEventListener("click", async () => {
        if (!record?.setAside || loading || saving) return;
        const session = epoch;
        if (S.hasContent(record.solutionValue) && solutionChanged()
          && !(await confirm({
            title: "用原来那份盖掉现在编辑区里的内容？",
            text: "你在本题已经改过答案或解析。填回后这里会换成原来那份，刚才改的不会留着。",
            ok: "填回"
          }))) {
          return;
        }
        if (session !== epoch || !dialog?.open || !record?.setAside) return;
        record.solutionValue = S.editable(record.setAside);
        record.aiFields = [];
        record.initialAi = {};
        answerInput.value = record.solutionValue.answer;
        analysisInput.value = record.solutionValue.analysis;
        fitTextBoxes();
        renderSolutionFigures();
        refreshAllSync();
        notify("原来那份解析已填进编辑区。核对后点保存才会入库。");
      });
      const asideTools = node("div", "answer-image-tools");
      asideTools.append(restoreBtn);
      setAside.append(
        setAsideTitle,
        node("p", "hint", "下面这份和当前题面对不上了。请核对后决定：填回、另写，或者保留当前内容。"),
        setAsideBody,
        asideTools
      );

      const versions = node("details", "answer-versions");
      const versionsSummary = node("summary", "", "这份解析的版本");
      const versionsBody = node("div", "answer-version-list");
      versions.append(versionsSummary, versionsBody);

      const originPanel = node("details", "answer-origin");
      originPanel.append(node("summary", "", "原卷解析"));
      const originBody = node("div", "paper");
      originPanel.addEventListener("toggle", () => {
        if (originPanel.open && record) {
          S.render(originBody, record.origin, { node, QB, empty: "原卷未提供答案解析。" });
        }
      });
      originPanel.append(originBody);

      answerSection.append(
        answerHead,
        aiWidget.status,
        aiWidget.previewBox,
        answerField,
        analysisField,
        imageTools,
        solutionFiguresList,
        cropHome,
        setAside,
        versions,
        originPanel
      );

      form.append(statusLine, lockBanner, modeField, stemField, stemToolbar.element, optionEditor.container, figureManager, answerSection);
      cardBody.append(form);

      const previewBox = node("div", "editor-preview-box");
      const positionHint = node("p", "editor-position-hint", "点击输入框，预览会标出正在修改的位置。");
      const preview = node("div", "editor-preview");
      previewBox.append(node("p", "preview-label", "预览 · 随输入实时更新"), positionHint, preview);

      const sourceLightbox = node("div", "editor-source-lightbox");
      sourceLightbox.hidden = true;
      const lbBar = node("div", "editor-source-lightbox-bar");
      const sourceLightboxTitle = node("strong", "", "原卷对照");
      const lbTools = node("div", "editor-source-lightbox-tools");
      const sourceLightboxPages = node("select");
      sourceLightboxPages.setAttribute("aria-label", "选择原卷页码");
      sourceLightboxPages.hidden = true;
      const sourceLightboxModeBtn = node("button", "button small", "看整页原卷");
      sourceLightboxModeBtn.type = "button";
      const zoomOutBtn = node("button", "button small", "－");
      zoomOutBtn.type = "button";
      zoomOutBtn.setAttribute("aria-label", "缩小原卷图");
      const sourceLightboxZoomLabel = node("span", "hint", "100%");
      const zoomInBtn = node("button", "button small", "＋");
      zoomInBtn.type = "button";
      zoomInBtn.setAttribute("aria-label", "放大原卷图");
      const lbCloseBtn = node("button", "button small primary", "关闭大图");
      lbCloseBtn.type = "button";
      lbTools.append(sourceLightboxPages, sourceLightboxModeBtn, zoomOutBtn, sourceLightboxZoomLabel, zoomInBtn, lbCloseBtn);
      lbBar.append(sourceLightboxTitle, lbTools);
      const lbStage = node("div", "editor-source-lightbox-stage");
      const sourceLightboxImg = node("img");
      sourceLightboxImg.alt = "原卷高清大图";
      lbStage.append(sourceLightboxImg);
      sourceLightbox.append(lbBar, lbStage);

      const applyLbZoom = (nextPct) => {
        const pct = Math.max(50, Math.min(300, Math.round(nextPct)));
        sourceLightbox.dataset.zoom = String(pct);
        sourceLightboxZoomLabel.textContent = `${pct}%`;
        sourceLightboxImg.style.width = `${Math.round((960 * pct) / 100)}px`;
      };
      zoomOutBtn.addEventListener("click", () => applyLbZoom((Number(sourceLightbox.dataset.zoom) || 100) - 25));
      zoomInBtn.addEventListener("click", () => applyLbZoom((Number(sourceLightbox.dataset.zoom) || 100) + 25));
      sourceLightboxPages.addEventListener("change", () => {
        if (!record?.item?.document_id) return;
        sourceLightbox.dataset.viewMode = "page";
        sourceLightboxModeBtn.textContent = "看本题裁片";
        sourceLightboxImg.src = `/api/documents/${encodeURIComponent(record.item.document_id)}/pages/${Number(sourceLightboxPages.value)}/preview`;
      });
      sourceLightboxModeBtn.addEventListener("click", () => {
        if (!record?.item?.document_id) return;
        if (sourceLightbox.dataset.viewMode === "page") {
          sourceLightbox.dataset.viewMode = "crop";
          sourceLightboxModeBtn.textContent = "看整页原卷";
          sourceLightboxImg.src = controls.sourceImg?.src || `/api/library/${encodeURIComponent(record.id)}/crop`;
        } else {
          sourceLightbox.dataset.viewMode = "page";
          sourceLightboxModeBtn.textContent = "看本题裁片";
          const pg = Number(sourceLightboxPages.value || 0);
          sourceLightboxImg.src = `/api/documents/${encodeURIComponent(record.item.document_id)}/pages/${pg}/preview`;
        }
      });
      lbCloseBtn.addEventListener("click", closeSourceLightbox);
      lbStage.addEventListener("click", (event) => {
        if (event.target === lbStage) closeSourceLightbox();
      });

      dialog.append(barObj.bar, sourcePane, cardBody, previewBox, sourceLightbox);
      root.document.body.append(dialog);

      controls = {
        barObj,
        backBtn: barObj.backButton || barObj.bar?.querySelector?.(".editor-bar-back") || null,
        sourceOcrBtn,
        sourceSticky,
        typeSelect,
        unknownTypeOption,
        sourcePane,
        sourceImg,
        sourceLightbox,
        sourceLightboxTitle,
        sourceLightboxPages,
        sourceLightboxModeBtn,
        sourceLightboxZoomLabel,
        sourceLightboxImg,
        cardBody,
        form,
        statusLine,
        lockBanner,
        modeField,
        modeSelect,
        stemInput,
        figureManager,
        answerSection,
        answerWrap,
        answerInput,
        analysisWrap,
        analysisInput,
        answerUploadInput,
        uploadInput,
        cropToggle,
        solutionFiguresList,
        crop,
        cropHome,
        cropReview,
        cropModeSelect,
        cropRedo,
        cropParts,
        cropTarget,
        addCropPart: addCropPartBtn,
        cropPartList,
        cropEvidence,
        cropTextPreview,
        wholeCandidate,
        wholeChanges,
        applyWhole,
        cropStatus,
        cropCandidate,
        cropText,
        cropInsert,
        pages,
        cropSave,
        cropImage,
        cropBox,
        cropSurface,
        cropScroll,
        cropHint,
        hintToggle,
        setAside,
        setAsideTitle,
        setAsideBody,
        restoreBtn,
        versions,
        versionsSummary,
        versionsBody,
        originPanel,
        originBody,
        preview,
        positionHint
      };

      cursorSync = H.bindPreviewCursorSync({
        R: QB,
        preview,
        positionHint,
        fieldLabel: (field) => ({ stem: "题干", answer: "答案", analysis: "解析" }[field] || `${field} 选项`),
        getInputsMap: buildInputsMap,
        initialInput: stemInput
      });
      figWysiwyg = root.QBFigureWysiwyg?.attach
        ? root.QBFigureWysiwyg.attach(preview, {
          getFigures: () => (record?.questionFigures || []).filter((item) => !item.removed),
          getStem: () => (controls?.stemInput ? controls.stemInput.value : (record?.originalStem || "")),
          disabled: () => !record || !record.questionEditable || loading || saving || controls?.modeSelect?.value === "source_image",
          onChange: (nextActive) => {
            if (!record) return;
            const activeRefs = (record.questionFigures || []).filter((item) => !item.removed);
            activeRefs.forEach((item, idx) => {
              const updated = nextActive[idx];
              if (!updated) return;
              item.layout = updated.layout || "auto";
              item.width_mm = updated.width_mm !== undefined && updated.width_mm !== null ? updated.width_mm : null;
              item.align = item.slot === "stem" && item.layout !== "left" && item.layout !== "right" ? (updated.align || "") : "";
              item.anchor = item.slot === "stem" ? String(updated.anchor || "") : "";
              item.anchor_host = updated.anchor_host === "analysis" ? "analysis" : "stem";
              item.row_group = item.slot === "stem" ? String(updated.row_group || "") : "";
            });
            renderQuestionFigures();
            refreshAllSync();
          }
        })
        : null;

      const onQuestionInput = () => {
        fitTextBoxes();
        refreshAllSync();
      };
      stemInput.addEventListener("input", onQuestionInput);
      for (const input of [stemInput, ...Object.values(optionEditor.inputs)]) {
        input.addEventListener("focus", () => { lastQuestionInput = input; });
      }
      typeSelect.addEventListener("change", () => {
        stemToolbar.syncTypeState();
        refreshAllSync();
      });
      modeSelect.addEventListener("change", () => {
        if (cropMode !== "image") closeCrop();
        refreshAllSync();
      });
      answerInput.addEventListener("input", () => {
        if (!record) return;
        record.solutionValue.answer = answerInput.value;
        fitTextBoxes();
        refreshAllSync();
      });
      analysisInput.addEventListener("input", () => {
        if (!record) return;
        record.solutionValue.analysis = analysisInput.value;
        fitTextBoxes();
        refreshAllSync();
      });

      root.addEventListener?.("resize", () => {
        if (dialog?.open) fitTextBoxes();
      });

      dialog.addEventListener("paste", (event) => {
        let files = Array.from(event.clipboardData?.items || [])
          .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter(Boolean);
        if (!files.length) {
          files = Array.from(event.clipboardData?.files || [])
            .filter((file) => String(file?.type || "").startsWith("image/"));
        }
        if (!files.length) return;
        event.preventDefault();
        const active = root.document?.activeElement;
        const canPasteQuestion = Boolean(record?.questionEditable && controls?.modeSelect?.value !== "source_image");
        if (canPasteQuestion && active === controls.stemInput) {
          void uploadQuestionFigureFiles(files, "stem");
          return;
        }
        if (canPasteQuestion && optionEditor?.inputs) {
          const optKey = OPTION_KEYS.find((k) => optionEditor.inputs[k] === active);
          if (optKey) {
            void uploadQuestionFigureFiles(files, optKey);
            return;
          }
        }
        if (active === controls.answerInput) {
          void uploadFiles(files, { targetPosition: "answer" });
          return;
        }
        void uploadFiles(files, { targetPosition: "after" });
      });

      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (closeSourceLightbox()) return;
        if (cropStart) {
          clearCrop();
          return;
        }
        if (cropMode !== "image") {
          closeCrop();
          sourceOcrBtn.focus();
          return;
        }
        void close();
      });

      dialog.addEventListener("keydown", (event) => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey) return;
        const lower = String(event.key || "").toLowerCase();
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (lower === "s" || event.key === "Enter")) {
          event.preventDefault();
          if (!event.repeat) void saveCurrent();
        }
      });
    }

    function applyFocusField(focusField = "stem") {
      if (!controls || !record) return;
      const wantAnswer = focusField === "answer" || !record.questionEditable || controls.modeSelect.value === "source_image";
      if (wantAnswer) {
        controls.answerSection.open = true;
        const target = controls.answerInput;
        if (typeof controls.answerSection.scrollIntoView === "function") {
          controls.answerSection.scrollIntoView({ block: "nearest" });
        }
        target.focus?.({ preventScroll: true });
        cursorSync?.setActiveInput(target);
        cursorSync?.showPosition();
      } else {
        controls.stemInput.focus?.({ preventScroll: true });
        lastQuestionInput = controls.stemInput;
        cursorSync?.setActiveInput(controls.stemInput);
        cursorSync?.showPosition();
      }
    }

    function applyRecordToControls(focusField = "stem", { focus = true } = {}) {
      if (!controls || !record) return;
      controls.typeSelect.value = record.questionType;
      controls.barObj?.syncType?.();
      controls.modeSelect.value = record.bodyMode;
      controls.modeField.hidden = !record.questionImages?.length;
      controls.stemInput.value = record.originalStem;

      const activeFigs = (record.questionFigures || []).filter((fig) => !fig.removed);
      optionEditor.setValues(record.originalOptions, activeFigs);
      buildInputsMap().forEach((_field, input) => cursorSync?.attachInput(input));

      controls.answerInput.value = record.solutionValue.answer;
      controls.analysisInput.value = record.solutionValue.analysis;

      controls.lockBanner.replaceChildren();
      if (!record.questionEditable) {
        controls.lockBanner.hidden = false;
        controls.lockBanner.append(
          node("strong", "", "当前仅可修改答案与解析："),
          node("span", "", record.questionLockReason || "题面暂不可直接修改")
        );
      } else if (record.bodyMode === "source_image") {
        controls.lockBanner.hidden = false;
        controls.lockBanner.append(
          node("strong", "", "当前为原图题面："),
          node("span", "", "可切换为文字题面，或在「对照原卷」中重框识读整题。")
        );
      } else {
        controls.lockBanner.hidden = true;
      }

      controls.setAsideBody.replaceChildren();
      controls.setAside.hidden = !record.setAside;
      if (record.setAside) {
        const from = record.setAside.from_version;
        controls.setAsideTitle.textContent = from
          ? `第 ${from} 版题面时填的解析，还在`
          : "题面改过，原来保存的解析还留着";
        S.render(controls.setAsideBody, record.setAside, { node, QB, empty: "原来那份解析没有文字。" });
      }

      controls.originBody.replaceChildren();
      if (controls.originPanel.open) {
        S.render(controls.originBody, record.origin, { node, QB, empty: "原卷未提供答案解析。" });
      }

      aiWidget?.clearFeedback();
      renderQuestionFigures();
      renderSolutionFigures();
      renderVersions();
      stemToolbar.syncTypeState();
      fitTextBoxes();
      refreshAllSync();

      dialog.classList?.add("no-source");
      controls.sourceImg.src = `/api/library/${encodeURIComponent(record.id)}/crop`;

      afterPaint(() => {
        if (!dialog?.open || !record) return;
        fitTextBoxes();
        if (focus) applyFocusField(focusField);
      });
    }

    async function loadQuestionAt(index, focusField = "stem") {
      if (saving || uploading) {
        notify("请等待当前保存或上传完成");
        return;
      }
      const item = items[index];
      if (!item) return;

      const requestToken = ++token;
      currentIndex = index;
      loading = true;
      record = null;
      lastQuestionInput = null;
      closeCrop();
      controls.sourceOcrBtn.disabled = true;
      aiWidget?.abort();
      aiWidget?.clearFeedback();

      controls.barObj.countEl.textContent = items.length > 1
        ? `第 ${index + 1} / ${items.length} 题`
        : itemLabel(item);
      controls.barObj.prevButton.disabled = true;
      controls.barObj.nextButton.disabled = true;
      controls.barObj.saveButton.disabled = true;
      controls.barObj.setBadge("载入中", "neutral");
      controls.statusLine.classList?.remove("is-error");
      controls.statusLine.textContent = `正在载入${itemLabel(item)}…`;
      controls.preview.replaceChildren();

      const id = String(item.id);
      let qBody = null;
      let qErr = "";
      let solBody = null;
      let solErr = "";

      const [qOutcome, solOutcome] = await Promise.allSettled([
        api(`/api/library/${encodeURIComponent(id)}/question`),
        api(`/api/library/${encodeURIComponent(id)}/solution`)
      ]);

      if (qOutcome.status === "fulfilled") qBody = qOutcome.value;
      else qErr = qOutcome.reason?.message || "题目题面读取失败";

      if (solOutcome.status === "fulfilled") solBody = solOutcome.value;
      else solErr = solOutcome.reason?.message || "答案解析读取失败";

      if (requestToken !== token || !dialog?.open) return;

      if (!qBody && !solBody) {
        loading = false;
        controls.statusLine.classList?.add("is-error");
        controls.statusLine.replaceChildren(node("span", "", qErr || solErr || "读取题目失败"));
        const retryBtn = node("button", "button small", "重试读取");
        retryBtn.type = "button";
        retryBtn.addEventListener("click", () => { void loadQuestionAt(index, focusField); });
        controls.statusLine.append(retryBtn);
        controls.barObj.prevButton.disabled = index <= 0;
        controls.barObj.nextButton.disabled = index >= items.length - 1;
        return;
      }

      const pub = qBody?.publication || {};
      const content = pub.content || item.content || {};
      const questionImages = Array.isArray(content.question_images) ? content.question_images : [];
      const rawFigures = Array.isArray(qBody?.figures) ? qBody.figures : (Array.isArray(content.figures) ? content.figures : []);
      const bodyMode = qBody?.body_mode || content.body_mode || "text";
      const qType = qBody?.question_type || pub.question_type || item.question_type || "free_response";
      const stem = String(qBody?.stem ?? content.stem ?? "");
      const options = (qBody?.options && typeof qBody.options === "object") ? qBody.options : (content.options || {});

      const questionFigures = rawFigures.map((fig) => ({
        file: fig.file,
        uploaded_asset: fig.uploaded_asset || "",
        url: fig.url || "",
        slot: fig.slot || "stem",
        layout: fig.layout || "auto",
        width_mm: fig.width_mm != null && Number.isFinite(Number(fig.width_mm)) ? Number(fig.width_mm) : null,
        align: typeof fig.align === "string" ? fig.align : "",
        caption: typeof fig.caption === "string" ? fig.caption : "",
        anchor: typeof fig.anchor === "string" ? fig.anchor : "",
        anchor_host: fig.anchor_host === "analysis" ? "analysis" : "stem",
        row_group: typeof fig.row_group === "string" ? fig.row_group : "",
        removed: false,
        raw: fig
      }));

      const questionEditable = qBody ? Boolean(qBody.editable) : false;
      const questionLockReason = qBody
        ? (qBody.editable ? "" : (qBody.reason || "当前题面暂不可直接修改"))
        : (qErr || "未能读取题面版本信息");

      const initialDraft = {
        body_mode: bodyMode,
        question_type: qType,
        stem: bodyMode === "source_image" ? stem : stem,
        options: bodyMode === "source_image" ? {} : Object.fromEntries(
          OPTION_KEYS.map((k) => [k, String(options[k] ?? "")]).filter(([, v]) => v.trim())
        ),
        figures: bodyMode === "source_image"
          ? []
          : questionFigures.map(serializeQuestionFigure)
      };

      const solResponse = solBody || {};
      const solInit = solBody
        ? S.editorInitial(item, solResponse)
        : { value: S.editable(item.solution || item.content || {}), saved: S.signature(item.solution || item.content || {}), ai_fields: [], ai_stale: false };

      const hasSavedSolution = Boolean(
        solResponse.solution || (item.solution_revision !== "origin" && item.solution)
      );

      record = {
        id,
        item: { ...item, document_id: pub.document_id || item.document_id || "" },
        publication: pub,
        revision: qBody?.revision ?? null,
        contentHash: qBody?.content_hash || pub.content_hash || "",
        questionEditable,
        questionLockReason,
        bodyMode,
        questionType: qType,
        originalStem: stem,
        originalOptions: { ...options },
        questionImages,
        questionFigures,
        sources: Array.isArray(content.sources) ? content.sources : (Array.isArray(item.regions) ? item.regions : []),
        questionBaseline: JSON.stringify(initialDraft),
        solutionValue: solInit.value,
        solutionBaseline: solInit.saved,
        hasSavedSolution,
        base: solResponse.base_revision ?? null,
        origin: solResponse.origin || { answer: String(content.answer || ""), analysis: String(content.analysis || "") },
        history: Array.isArray(solResponse.history) ? solResponse.history : [],
        setAside: S.hasContent(solResponse.previous) ? solResponse.previous : null,
        aiFields: solInit.ai_fields || [],
        aiStale: Boolean(solInit.ai_stale),
        aiError: solInit.ai_error || "",
        initialAi: (solResponse.ai_answer_stale || !solResponse.ai_answer)
          ? {}
          : {
              answer: String(solResponse.ai_answer.answer || ""),
              analysis: String(solResponse.ai_answer.analysis || "")
            },
        solutionError: solErr,
        figureInputs: []
      };

      loading = false;
      applyRecordToControls(focusField);
    }

    async function confirmLeaveIfDirty() {
      if (!record) return true;
      const dirty = isDirty();
      if (!dirty && !saving) return true;
      return Boolean(await confirm({
        title: saving ? "返回并继续核对保存结果？" : "有未保存的修改",
        text: saving
          ? "保存请求已发出，返回不会撤销已接收的保存。收到结果后会提示是否成功。"
          : "当前对题面或答案解析的修改尚未保存，离开后不会写入题库。",
        ok: "放弃修改并离开",
        cancel: "继续编辑"
      }));
    }

    async function stepQuestion(delta) {
      if (!dialog?.open || loading || saving || uploading) return;
      const targetIndex = currentIndex + delta;
      if (targetIndex < 0 || targetIndex >= items.length) return;
      const session = epoch;
      if (!(await confirmLeaveIfDirty())) return;
      if (session !== epoch || !dialog?.open) return;
      await loadQuestionAt(targetIndex, openOptions.focusField || "stem");
    }

    async function saveCurrent() {
      if (!record || loading || saving || uploading || pendingSaves.has(record.id)) return;
      if (ocrRequest || !controls.cropReview.hidden) {
        notify("请先采用识读结果，或收起对照原卷面板后保存。");
        return;
      }
      root.clearTimeout(previewTimer);

      const qChanged = questionChanged();
      const sChanged = solutionChanged();
      // 将参考内容转为正式解析本身就是一次保存，不要求用户先改一个字。
      const adoptAiInitial = isAiUntouched() && !record.hasSavedSolution && S.hasContent(record.solutionValue);
      const adoptReference = !qChanged && !record.hasSavedSolution && S.hasContent(record.solutionValue);
      const needSaveSolution = sChanged || adoptAiInitial || adoptReference || Boolean(record.solutionSavePending);

      if (!qChanged && !needSaveSolution) {
        if (openOptions.closeAfterSave && record.hasSavedSolution) {
          forceClose();
          notify("正式解析已保存，没有新的修改。", "success");
          return;
        }
        notify("没有新的修改，已保持原题库内容。");
        return;
      }

      const qDraft = qChanged ? collectQuestionDraft() : null;
      if (qDraft) {
        if (qDraft.body_mode === "text" && !qDraft.stem.trim()) {
          notify("文字题干不能为空，请补充题干后再保存。", "error");
          controls.stemInput.focus();
          return;
        }
        if (qDraft.body_mode === "text" && qDraft.question_type === "unknown") {
          notify("文字题请选择具体题型（单选、多选、填空、判断或解答题）。", "error");
          if (controls.barObj?.typeSegment?.focus) controls.barObj.typeSegment.focus();
          else controls.typeSelect.focus();
          return;
        }
      }

      if (needSaveSolution) {
        for (const { figure, width, paragraph } of record.figureInputs || []) {
          const size = Number(width.value);
          const at = Number(paragraph.value);
          if (!String(width.value).trim() || !Number.isFinite(size) || size < 5 || size > 178) {
            notify("请把解析图宽度填写为 5–178 毫米，再保存。", "error");
            width.focus();
            return;
          }
          if (figure.position === "paragraph" && (!String(paragraph.value).trim() || !Number.isInteger(at) || at < 1 || at > 1001)) {
            notify("请填写完整的解析段落序号，再保存。", "error");
            paragraph.focus();
            return;
          }
          figure.display_width = Math.round(size * 100) / 100;
          if (figure.position === "paragraph") figure.paragraph = at - 1;
        }
        if (!S.hasContent(record.solutionValue)) {
          notify("请填写答案、解析或添加解析图片后再保存。", "error");
          controls.answerInput.focus();
          return;
        }
      }

      const targetRecord = record;
      const previousId = targetRecord.id;
      const requestToken = token;
      const requestEpoch = epoch;
      let activeId = previousId;
      let latestPublication = targetRecord.publication || null;
      let nextBaseRevision = targetRecord.base;
      let savedSolution = targetRecord.item.solution || null;
      let refreshFailed = false;
      let questionCommitted = false;
      const savedFields = { ...targetRecord.savedQuestionFields };
      const beforeQuestion = JSON.parse(targetRecord.questionBaseline);
      const beforeSolution = JSON.parse(targetRecord.solutionBaseline);
      const addSavedField = (key, before, after) => {
        const original = savedFields[key]?.before ?? before;
        if (JSON.stringify(original) === JSON.stringify(after)) delete savedFields[key];
        else savedFields[key] = { before: original, after };
      };
      const notifyHost = async (meta) => {
        try {
          await onSaved?.(targetRecord.item, meta.solutionChanged ? savedSolution : null, meta);
        } catch (error) {
          refreshFailed = true;
          console.warn("保存已成功，但题卡刷新失败", error);
        }
      };

      saving = true;
      pendingSaves.add(previousId);
      syncQuestionEditability();
      updateStatusLine("正在保存到题库…");

      try {
        if (qChanged && qDraft) {
          const qRes = await post(
            `/api/library/${encodeURIComponent(previousId)}/question`,
            {
              revision: targetRecord.revision,
              content_hash: targetRecord.contentHash,
              ...qDraft
            },
            { keepAfterClose: true }
          );
          if (qRes.publication) {
            latestPublication = qRes.publication;
            activeId = String(qRes.publication.id || previousId);
          }
          targetRecord.id = activeId;
          targetRecord.item.id = activeId;
          targetRecord.publication = latestPublication || targetRecord.publication;
          targetRecord.revision = qRes.revision ?? ((targetRecord.revision || 0) + 1);
          targetRecord.contentHash = qRes.content_hash || latestPublication?.content_hash || targetRecord.contentHash;
          targetRecord.bodyMode = qDraft.body_mode;
          targetRecord.questionType = qDraft.question_type;
          targetRecord.originalStem = latestPublication?.content?.stem ?? qDraft.stem;
          targetRecord.originalOptions = latestPublication?.content?.options ?? qDraft.options;
          targetRecord.sources = latestPublication?.content?.sources ?? qDraft.regions ?? targetRecord.sources;
          targetRecord.pendingRegions = null;
          if (latestPublication?.content) targetRecord.questionImages = latestPublication.content.question_images || [];
          addSavedField("stem", beforeQuestion.stem, targetRecord.originalStem);
          for (const key of OPTION_KEYS) {
            addSavedField(key, beforeQuestion.options[key] || "", targetRecord.originalOptions[key] || "");
          }
          addSavedField("question_type", beforeQuestion.question_type, targetRecord.questionType);
          if (qDraft.regions) addSavedField("regions", null, true);
          const newPubFigs = latestPublication?.content?.figures;
          if (Array.isArray(newPubFigs)) {
            targetRecord.questionFigures = newPubFigs.map((fig) => ({
              file: fig.file,
              uploaded_asset: fig.uploaded_asset || "",
              url: fig.url || "",
              slot: fig.slot || "stem",
              layout: fig.layout || "auto",
              width_mm: fig.width_mm != null && Number.isFinite(Number(fig.width_mm)) ? Number(fig.width_mm) : null,
              align: typeof fig.align === "string" ? fig.align : "",
              caption: typeof fig.caption === "string" ? fig.caption : "",
              anchor: typeof fig.anchor === "string" ? fig.anchor : "",
              anchor_host: fig.anchor_host === "analysis" ? "analysis" : "stem",
              row_group: typeof fig.row_group === "string" ? fig.row_group : "",
              removed: false,
              raw: fig
            }));
          } else {
            targetRecord.questionFigures = (targetRecord.questionFigures || []).filter((fig) => !fig.removed);
          }
          targetRecord.questionBaseline = JSON.stringify({
            body_mode: targetRecord.bodyMode,
            question_type: targetRecord.questionType,
            stem: targetRecord.originalStem,
            options: targetRecord.bodyMode === "source_image"
              ? {}
              : Object.fromEntries(OPTION_KEYS.map((k) => [k, String(targetRecord.originalOptions[k] ?? "")]).filter(([, v]) => v.trim())),
            figures: targetRecord.bodyMode === "source_image"
              ? []
              : targetRecord.questionFigures.map(serializeQuestionFigure)
          });

          addSavedField("figures", beforeQuestion.figures, JSON.parse(targetRecord.questionBaseline).figures);
          addSavedField("body_mode", beforeQuestion.body_mode, targetRecord.bodyMode);
          targetRecord.savedQuestionFields = { ...savedFields };
          questionCommitted = true;

          if (activeId !== previousId) {
            // 新版发布后旧版的 solution 不属于新版；清空 base_revision 让后端安全迁移新图
            nextBaseRevision = null;
            targetRecord.base = null;
            targetRecord.history = [];
            targetRecord.item.solution_needs_review = Boolean(latestPublication?.solution_needs_review);
          }

          const listItem = items.find((it) => String(it.id) === previousId);
          if (listItem) {
            listItem.id = activeId;
            listItem.question_type = targetRecord.questionType;
            listItem.content = latestPublication?.content || {
              ...(listItem.content || {}),
              stem: targetRecord.originalStem,
              options: targetRecord.originalOptions,
              body_mode: targetRecord.bodyMode,
              figures: targetRecord.questionFigures.map((f) => f.raw),
              sources: targetRecord.sources
            };
            listItem.solution_needs_review = Boolean(latestPublication?.solution_needs_review);
          }
          targetRecord.item.question_type = targetRecord.questionType;
          targetRecord.item.content = latestPublication?.content || targetRecord.item.content;

          // 如果接下来不存解析，现在即刻同步给宿主列表（避免后续步骤若不触发则未通知宿主）
          if (!needSaveSolution) {
            await notifyHost({
              sync: true,
              scope: openOptions.scope || "library",
              scopeContext: openOptions.scopeContext ?? null,
              publication: latestPublication,
              previousId,
              questionChanged: true,
              solutionChanged: false
            });
          }
        }

        if (needSaveSolution) {
          const solPayload = {
            ...S.payload(targetRecord.solutionValue),
            base_revision: nextBaseRevision ?? null,
            sync_library: true
          };
          const solRes = await post(
            `/api/library/${encodeURIComponent(activeId)}/solution`,
            solPayload,
            { keepAfterClose: true }
          );
          if (!solRes.solution || typeof solRes.solution.id !== "string" || !solRes.solution.id) {
            throw new Error("服务器未确认解析已保存，请保留编辑内容后重试。");
          }
          savedSolution = solRes.solution;
          targetRecord.item.solution = savedSolution;
          targetRecord.item.solution_revision = savedSolution.id;
          targetRecord.item.solution_needs_review = false;
          targetRecord.solutionValue = S.editable(savedSolution);
          targetRecord.solutionBaseline = S.signature(targetRecord.solutionValue);
          const afterSolution = JSON.parse(targetRecord.solutionBaseline);
          addSavedField("answer", beforeSolution.answer, afterSolution.answer);
          addSavedField("analysis", beforeSolution.analysis, afterSolution.analysis);
          addSavedField("solution_figures", beforeSolution.figures, afterSolution.figures);
          targetRecord.solutionSavePending = false;
          targetRecord.hasSavedSolution = true;
          targetRecord.aiFields = [];
          targetRecord.aiStale = false;
          targetRecord.initialAi = {};
          targetRecord.setAside = null;
          targetRecord.base = solRes.base_revision ?? savedSolution.id;
          targetRecord.history.unshift(savedSolution);

          await notifyHost({
            sync: true,
            scope: openOptions.scope || "library",
            scopeContext: openOptions.scopeContext ?? null,
            publication: latestPublication,
            previousId,
            questionChanged: qChanged,
            solutionChanged: true
          });
        }

        if (requestToken !== token || !dialog?.open || record !== targetRecord) {
          notify(`已确认${itemLabel(targetRecord.item)}保存成功。`, "success");
          return;
        }
        const msg = qChanged && needSaveSolution
          ? "题目与答案解析均已保存到题库，旧版已保留"
          : qChanged
            ? "题目修改已保存到题库，旧版已保留"
            : "答案解析已保存到题库";
        targetRecord.savedQuestionFields = null;
        if (openOptions.closeAfterSave) {
          const reveal = openOptions.revealSaved;
          const canReveal = !refreshFailed && typeof reveal === "function";
          forceClose({ restoreFocus: !canReveal });
          if (canReveal) {
            try {
              if (reveal(activeId, savedFields)) return;
            } catch (error) {
              console.warn("保存成功后定位题目失败", error);
            }
            if (returnFocus?.isConnected) returnFocus.focus?.({ preventScroll: true });
          }
        } else {
          applyRecordToControls(openOptions.focusField || "stem", { focus: false });
          updateStatusLine(msg);
        }
        notify(refreshFailed ? `${msg}。题卡刷新失败，请重新打开查看。` : msg, refreshFailed ? "info" : "success");
      } catch (error) {
        if (questionCommitted && needSaveSolution) {
          targetRecord.solutionSavePending = true;
          // 题面已经确认保存，先同步列表，并让解析保留在编辑器中重试。
          await notifyHost({
            sync: true,
            scope: openOptions.scope || "library",
            scopeContext: openOptions.scopeContext ?? null,
            publication: latestPublication,
            previousId,
            questionChanged: true,
            solutionChanged: false,
            solutionPending: true
          });
        }
        const cause = error?.message || "保存失败，请重试";
        const message = targetRecord.solutionSavePending
          ? "题面已保存，解析仍在草稿中。" + cause
          : cause;
        if (requestToken === token && dialog?.open && record === targetRecord) {
          updateStatusLine(message, true);
        }
        notify(
          requestEpoch === epoch
            ? message
            : `${itemLabel(targetRecord.item)}保存未确认：${message}`,
          "error"
        );
      } finally {
        pendingSaves.delete(previousId);
        pendingSaves.delete(activeId);
        if (requestEpoch === epoch) saving = false;
        if (dialog?.open) {
          syncQuestionEditability();
          syncTopBarState();
        }
      }
    }

    async function open(supplied = [], options = {}) {
      init();
      ++token;
      ++epoch;
      root.clearTimeout(previewTimer);
      loading = false;
      saving = false;
      uploading = false;
      closing = false;
      openOptions = options || {};
      items = Array.isArray(supplied) ? supplied.map((it) => ({ ...it })) : [];
      if (!items.length) {
        notify("先选择一道题，再打开编辑工作台", "error");
        return;
      }
      const focusId = options.focus != null ? String(options.focus) : "";
      let startIdx = items.findIndex((it) => String(it.id) === focusId);
      if (startIdx < 0) startIdx = 0;

      returnFocus = root.document?.activeElement || null;
      const hasReturnTo = typeof openOptions.returnTo === "string" && /^\/(?!\/)/.test(openOptions.returnTo);
      const customBackLabel = typeof openOptions.backLabel === "string" ? openOptions.backLabel.trim() : "";
      if (controls?.backBtn) {
        controls.backBtn.textContent = customBackLabel || (hasReturnTo ? "← 返回录题" : "← 返回");
        controls.backBtn.title = (customBackLabel || hasReturnTo)
          ? "返回录题界面；有未保存修改会先确认（Esc）"
          : "返回题库列表；有未保存修改会先确认（Esc）";
      }
      if (!dialog.open) dialog.showModal?.();
      await loadQuestionAt(startIdx, options.focusField || "stem");
    }

    function forceClose({ restoreFocus = true } = {}) {
      if (!dialog?.open) return;
      closeSourceLightbox();
      ++token;
      const closedEpoch = ++epoch;
      root.clearTimeout(previewTimer);
      aiWidget?.abort();
      figWysiwyg?.deselect();
      closeCrop();
      dialog.close?.();
      loading = false;
      saving = false;
      uploading = false;
      closing = false;
      const focus = returnFocus;
      afterPaint(() => {
        if (dialog?.open || closedEpoch !== epoch) return;
        if (controls) {
          controls.sourceImg.removeAttribute?.("src");
          [controls.preview, controls.solutionFiguresList, controls.figureManager, controls.originBody, controls.versionsBody]
            .forEach((box) => box?.replaceChildren());
        }
        record = null;
        if (restoreFocus && focus?.isConnected) focus.focus?.({ preventScroll: true });
      });
    }

    async function close(options = {}) {
      if (closing || !dialog?.open) return false;
      closing = true;
      const session = epoch;
      const confirmed = await confirmLeaveIfDirty();
      if (session !== epoch) return false;
      if (!confirmed) {
        closing = false;
        return false;
      }
      const returnTo = (!options?.stayInPlace && typeof openOptions.returnTo === "string" && /^\/(?!\/)/.test(openOptions.returnTo))
        ? openOptions.returnTo
        : "";
      forceClose();
      if (returnTo && root.location) {
        root.location.href = returnTo;
      }
      return true;
    }

    return Object.freeze({
      open,
      close,
      forceClose,
      isOpen: () => Boolean(dialog?.open),
      isDirty
    });
  }

  root.LibraryUnifiedEditor = Object.freeze({ create });
})(typeof window === "undefined" ? globalThis : window);
