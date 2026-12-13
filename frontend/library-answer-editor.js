/* One answer editor for the library and the current paper. Nothing exports until saved. */
((root) => {
  "use strict";
  function create({ node, QB, notify, confirm, onSaved }) {
    const S = root.LibrarySolutions;
    // 1.26.39：控件话术集中在一处。
    const W = root.QBControlWording || (typeof require === "function" ? require("./control-wording.js") : null);
    let dialog, controls, current = null, items = [], scope = "paper", scopeContext = null, selection = new Set(), drafts = new Map(), singleMode = false;
    let token = 0, epoch = 0, loading = false, saving = false, uploading = false, queueing = false, cancelling = false, polling = false, closing = false;
    let pollTimer = null, previewTimer = null, pollAgain = false, jobs = new Map(), returnFocus, requestedIds = new Set(), watchedSince = 0, queueNote = "";
let lastField = "analysis", positionFrame = 0, positionArmed = false;
    let apiSettings = null, checkingApi = false, apiSettingsError = "";
    let closeAfterSave = false;
    const requests = new Map(), pendingSaves = new Set(), MAX_WATCH = 10 * 60 * 1000;
    const jobsPending = new Set(["queued", "pending", "running", "waiting"]);
  // 时间戳显示：坏的就说“时间未知”，不把 "Invalid Date" 甩给老师。
  function formatStamp(value) {
    if (!value) return "时间未知";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "时间未知";
    return date.toLocaleString("zh-CN", { hour12: false });
  }
    const jobsSucceeded = new Set(["done", "completed", "succeeded", "success"]);
    // 1.25.38：答案框默认两行，三四行的答案会被截成一条滚动条。按内容长高，
    // 最高 220px，超过再在框里滚动。1.25.40：解析框同理，最少留 8 行、最高 520px，
    // 这样输入框和右边的预览不会一个矮一个高。
    function fitBox(box, { min = 46, max = 220 } = {}) {
      if (!box || !Number.isFinite(box.scrollHeight)) return;
      box.style.height = "auto";
      const wanted = box.scrollHeight + 2;
      box.style.height = `${Math.max(min, Math.min(wanted, max))}px`;
      box.style.overflowY = wanted > max ? "auto" : "hidden";
    }
    function fitFields() {
      if (!controls) return;
      fitBox(controls.answer, { min: 46, max: 220 });
      fitBox(controls.analysis, { min: 160, max: 520 });
    }
    function jobDraftState(job, record, item) {
      if (!job?.result || !jobsSucceeded.has(job.status)) return null;
      const savedSolution = record ? record.hasSavedSolution : item?.solution_revision !== "origin" && Boolean(item?.solution);
      if (!savedSolution) return "draft";
      // Compare the persisted text, not the current inputs: later edits can be
      // unsaved while this particular AI draft is already in the saved version.
      const saved = record ? JSON.parse(record.saved) : item.solution;
      return ["answer", "analysis"].every(field => String(saved?.[field] ?? "").trim() === String(job.result[field] ?? "").trim()) ? "saved" : "retained";
    }
    const api = async (url, supplied = {}) => {
      const { keepAfterClose = false, ...options } = supplied;
      const controller = new AbortController(), timer = root.setTimeout(() => controller.abort(), 30000);
      requests.set(controller, { keepAfterClose });
      try {
        const response = await root.fetch(url, { cache: "no-store", ...options, signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "这次操作未完成，请重试");
        return body;
      } catch (error) { if (error.name === "AbortError") throw new Error("等待时间较长，请重试。当前编辑内容保留。"); throw error; }
      finally { root.clearTimeout(timer); requests.delete(controller); }
    };
    const post = (url, value, options = {}) => api(url, { method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" }, body: JSON.stringify(value), ...options });
    function stopWaiting() {
      root.clearTimeout(pollTimer); root.clearTimeout(previewTimer);
      if (positionFrame) { root.cancelAnimationFrame?.(positionFrame); positionFrame = 0; }
      for (const [controller, request] of requests) if (!request.keepAfterClose) controller.abort();
    }
    function schedulePreview() { root.clearTimeout(previewTimer); previewTimer = root.setTimeout(() => { if (dialog?.open && current) renderPreview(); }, 120); }
    function afterPaint(callback) {
      if (root.requestAnimationFrame) root.requestAnimationFrame(() => root.requestAnimationFrame(() => root.setTimeout(callback, 0)));
      else root.setTimeout(callback, 0);
    }
    const itemLabel = item => `第 ${item.exam_number ?? item.number ?? "?"} 题`;
    const endpoint = item => `/api/library/${encodeURIComponent(item.id)}/solution`;
    function init() {
      if (dialog) return;
      dialog = node("dialog", "answer-editor-dialog"); dialog.id = "answerEditorDialog";
      dialog.setAttribute("aria-labelledby", "answerEditorTitle");
      // 1.12.7：答案解析也改成全屏。原来左边一条 230px 的题号侧栏、下面一条钉在
      // 底部的「同时保存到题库 + 保存答案解析」，改字那边同样的毛病这里全有。
      // 现在顶栏一条横排操作栏收着返回、题号进度、存题库和保存；题号列表改成顶栏
      // 第二条的横排题号带；正文是三块 —— 左上原卷本题、左下编辑区、右边整列预览。
      // 1.12.7：顶部从 232px 压到一条操作栏 + 一条题号带。常驻的说明句子全部降级成
      // 按钮的 title —— 屏幕上只留「现在是什么状态」和「能点什么」。
      const bar = node("header", "answer-editor-bar");
      const heading = node("div", "answer-editor-heading");
      const title = node("h3", "", "答案解析"); title.id = "answerEditorTitle";
      const place = node("p", "answer-editor-place");
      heading.append(title, place);
      const back = node("button", "button button-quiet answer-editor-back", "关闭"); back.type = "button"; back.addEventListener("click", closeEditor);
      const status = node("p", "answer-editor-status"); status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
      const syncLabel = node("label", "answer-sync"); const sync = node("input"); sync.type = "checkbox"; sync.id = "answerEditorSync";
      syncLabel.append(sync, document.createTextNode("同时保存到题库"));
      // 1.25.38：题库里的题本来就存到题库，那个勾是灰的还勾着，看着像坏了。
      // 说明改挂到保存按钮 title，不再单独占一行。
      const syncNote = node("p", "answer-sync-note", "保存后，出卷和题库都用这一版"); syncNote.hidden = true;
      const save = node("button", "button button-primary", "保存"); save.type = "button"; save.id = "answerEditorSave"; save.addEventListener("click", saveCurrent);
      // 单题时 AI 收进顶栏，不再占第二条空条。
      const barAi = node("div", "answer-bar-ai"); barAi.hidden = true;
      bar.append(back, heading, status, barAi, syncLabel, syncNote, save);

      const strip = node("div", "answer-editor-strip");
      const pickMissing = node("button", "button button-small", "勾选缺解析的题"); pickMissing.type = "button";
      pickMissing.addEventListener("click", () => { selection = new Set(items.filter(item => S.completeness(item) !== "ready").map(item => item.id)); renderList(); });
      const ai = node("button", "button button-primary button-small", "AI 补充所选题"); ai.type = "button"; ai.id = "answerEditorAi"; ai.addEventListener("click", queueSelected);
      const list = node("div", "answer-editor-list"); list.setAttribute("aria-label", "本次题目与 AI 选择");
      list.title = "点题号切题；要 AI 补解析时，只勾选本次要处理的题。";
      const aiStatus = node("p", "helper answer-ai-status"); aiStatus.setAttribute("role", "status"); aiStatus.setAttribute("aria-live", "polite");
      const aiTools = node("div", "answer-ai-tools");
      const checkAi = node("button", "button button-quiet button-small", "刷新结果"); checkAi.type = "button"; checkAi.id = "answerEditorCheckAi"; checkAi.addEventListener("click", refreshAiResults);
      checkAi.title = "查询本次生成的进度和结果，不会重新生成、核对答案或覆盖正在编辑的文字。初稿保存后才用于出卷。";
      const cancelAi = node("button", "button button-quiet button-small", "取消所选任务"); cancelAi.type = "button"; cancelAi.id = "answerEditorCancelAi"; cancelAi.addEventListener("click", cancelSelected);
      aiTools.append(checkAi, cancelAi);
      const apiNote = node("p", "helper answer-api-note"); apiNote.id = "answerEditorApiNote";
      const aiRow = node("div", "answer-ai-row");
      aiRow.append(pickMissing, ai, aiTools, aiStatus, apiNote);
      strip.append(list, aiRow);
      const question = node("details", "answer-question"); question.open = true;
      question.append(node("summary", "", "本题"));
      const questionBody = node("div", "paper"); question.append(questionBody);
      question.addEventListener("toggle", () => { if (question.open && current) QB.renderQuestion(questionBody, current.item.content, { showNumber: false, showAnswer: "none" }); });
      const sourceArea = node("section", "answer-editor-source");
      sourceArea.setAttribute("aria-label", "本题");
      sourceArea.append(question);
      // 1.13.5：题面一改，原来存的那份解析就被挪到一边「待核对」。挪走的东西
      // 必须给条回来的路 —— 改前改后界面上能点的东西一模一样，等于老师白填了一遍。
      // 刻意不做成一个会切换编辑区的下拉：那和「原卷」挤在一处会让人以为下面的
      // 字也跟着换。这里是一块只读的旧内容 + 一个「填回编辑区」，填回来还得自己保存。
      const setAside = node("section", "answer-set-aside"); setAside.hidden = true;
      const setAsideTitle = node("strong", "", "题面改过，原来保存的解析还留着");
      const setAsideBody = node("div", "paper");
      const restore = node("button", "button button-small", "填回编辑区"); restore.type = "button";
      restore.addEventListener("click", async () => {
        if (!current?.setAside || loading || saving) return;
        // 填回是「用旧的盖掉现在编辑区里的字」。老师很可能已经对着新题面写了半段，
        // 这一下按下去就没了 —— 那种丢字最贵。已经有内容就问一句。
        const session = epoch;
        if (S.hasContent(current.value) && current.dirty
          && !await confirm({ title: "用原来那份盖掉现在编辑区里的内容？", text: "你在本题已经改过答案或解析。填回后这里会换成原来那份，刚才改的不会留着。", ok: "填回" })) return;
        if (session !== epoch || !dialog.open || !current?.setAside) return;
        current.value = S.editable(current.setAside);
        current.dirty = true;
        controls.answer.value = current.value.answer;
        controls.analysis.value = current.value.analysis;
        renderFigures(); renderPreview(); updateEditStatus();
        notify("原来那份解析已填进编辑区。核对题面后点保存，才会对这次出卷生效。");
      });
      setAside.append(setAsideTitle,
        node("p", "helper", "下面这份和当前题面对不上了。请核对后决定：照抄、另写，或者放着不管。"),
        setAsideBody);
      const asideActions = node("div", "answer-image-tools"); asideActions.append(restore);
      setAside.append(asideActions);
      // 1.25.98：这份解析攒了几版，界面上却看不见 —— 接口早就把全部版本带回来了
      // （body.history），前端存进 record.history 之后就一直没用。1.11.5 那个
      //「版本下拉」被删掉是对的：它切的是整个编辑区，又藏在「原卷」折叠面板底下，
      // 老师会以为下面的字也跟着换。所以这里不做下拉、不做切换器：是一块只读的
      // 清单，点「看内容」才展开，点「填回编辑区」才把那一版放进编辑区（还要
      // 自己保存，保存后成为新的一版）。
      const versions = node("details", "answer-versions");
      const versionsSummary = node("summary", "");
      const versionsBody = node("div", "answer-version-list");
      versions.append(versionsSummary, versionsBody);
      const answerLabel = node("label", "", "答案");
      const answer = node("textarea"); answer.id = "answerEditorResult"; answer.rows = 2; answer.placeholder = "如 B，或 x＝3（可按 Ctrl+V 直接粘贴答案图）"; answerLabel.append(answer);
      const analysisLabel = node("label", "", "解析");
      const analysis = node("textarea"); analysis.id = "answerEditorAnalysis"; analysis.rows = 10; analysis.placeholder = "写出解题步骤。公式可写 $\\frac{1}{2}$；空一行分段。（可按 Ctrl+V 粘贴解析图）"; analysisLabel.append(analysis);
      // 1.25.40：照「录题 → 改字」那一页 —— 左边源码、右边它印出来的样子，一行一对。
      // 答案对答案、解析对解析，同一行顶部对齐；宽屏不再是一个大预览配两个滚动条。
      // 原先那句「右边是印出来的样子」常驻占一整行，改成预览区 title。
      const answerPreviewBody = node("div", "paper answer-editor-preview");
      const analysisPreviewBody = node("div", "paper answer-editor-preview");
      const answerPreviewCell = node("div", "answer-editor-preview-cell"); answerPreviewCell.title = "打印预览；绿线是当前输入位置"; answerPreviewCell.append(answerPreviewBody);
      const analysisPreviewCell = node("div", "answer-editor-preview-cell"); analysisPreviewCell.title = "打印预览；选中文字时会标出对应范围"; analysisPreviewCell.append(analysisPreviewBody);
      const imageTools = node("div", "answer-image-tools");
      const answerUploadLabel = node("label", "button button-quiet button-small", "上传答案图");
      const answerUpload = node("input"); answerUpload.type = "file"; answerUpload.accept = "image/png,image/jpeg,image/webp"; answerUpload.multiple = true; answerUpload.hidden = true;
      answerUpload.addEventListener("change", async () => { await uploadFiles(Array.from(answerUpload.files || []), { targetPosition: "answer" }); answerUpload.value = ""; }); answerUploadLabel.append(answerUpload);
      answerUploadLabel.title = "上传图片显示在答案处；光标在答案框时按 Ctrl+V 也可直接粘贴";
      const uploadLabel = node("label", "button button-quiet button-small", "上传解析图");
      const upload = node("input"); upload.type = "file"; upload.accept = "image/png,image/jpeg,image/webp"; upload.multiple = true; upload.hidden = true;
      upload.addEventListener("change", async () => { await uploadFiles(Array.from(upload.files || []), { targetPosition: "after" }); upload.value = ""; }); uploadLabel.append(upload);
      uploadLabel.title = "上传图片显示在解析处；光标在解析框时按 Ctrl+V 也可直接粘贴";
      const cropToggle = node("button", "button button-quiet button-small", "原卷裁图"); cropToggle.type = "button"; cropToggle.addEventListener("click", openCrop);
      cropToggle.title = "从原卷框选解析图；也可直接粘贴图片";
      imageTools.append(answerUploadLabel, uploadLabel, cropToggle);
      const figures = node("div", "answer-image-list");
      const crop = node("section", "answer-crop", null); crop.hidden = true;
      const cropBar = node("div", "answer-image-tools");
      const pages = node("select"); pages.setAttribute("aria-label", "解析图来源页"); pages.addEventListener("change", showCropPage);
      const cropSave = node("button", "button button-primary button-small", "加入解析图"); cropSave.type = "button"; cropSave.disabled = true; cropSave.addEventListener("click", saveCrop);
      const cropClose = node("button", "button button-quiet button-small", W.CROP.label); cropClose.type = "button";
      cropClose.title = W.CROP.hint;
      cropClose.addEventListener("click", () => { crop.hidden = true; clearCrop(); });
      cropBar.append(pages, cropSave, cropClose);
      const cropHint = node("div", "answer-crop-guidance");
      cropHint.append(node("span", "", "点第一角 → 移动鼠标 → 点第二角固定。Esc 取消，Ctrl＋滚轮缩放。"));
      const hideHint = node("button", "button button-quiet button-small", "以后不再提示"); hideHint.type = "button";
      const hintLabel = node("label", "answer-crop-hint-switch"); const hintToggle = node("input"); hintToggle.type = "checkbox"; hintLabel.append(hintToggle, document.createTextNode("显示画框提示")); cropBar.append(hintLabel);
      const setHint = show => { cropHint.hidden = !show; hintToggle.checked = show; try { root.localStorage.setItem("qb-crop-guidance", show ? "1" : "0"); } catch { /* Preference can remain local to this editor. */ } };
      hideHint.addEventListener("click", event => { event.stopPropagation(); setHint(false); }); hintToggle.addEventListener("change", () => setHint(hintToggle.checked)); cropHint.append(hideHint);
      const cropScroll = node("div", "answer-crop-scroll"); const cropSurface = node("div", "answer-crop-surface");
      const cropImage = node("img"); cropImage.alt = "原卷解析图来源页"; cropImage.draggable = false;
      cropImage.addEventListener("load", () => { if (dialog.open && !crop.hidden) cropImage.dataset.ready = "true"; });
      cropImage.addEventListener("error", () => { if (!dialog.open || crop.hidden) return; cropImage.dataset.ready = "false"; clearCrop(); notify("这页原卷暂时无法显示，请换页重试，或上传、粘贴解析图。", "error"); });
      const cropBox = node("div", "answer-crop-box"); cropBox.hidden = true;
      cropSurface.append(cropImage, cropBox); cropScroll.append(cropSurface, cropHint); crop.append(cropBar, cropScroll);
      const aiDraft = node("details", "answer-ai-draft"); aiDraft.hidden = true; aiDraft.append(node("summary", "", "AI 初稿（当前编辑内容已保留）")); const aiPreview = node("div", "paper"); aiDraft.append(aiPreview);
      const origin = node("details", "answer-origin"); origin.append(node("summary", "", "原卷解析")); const originBody = node("div", "paper");
      origin.addEventListener("toggle", () => { if (origin.open && current) S.render(originBody, current.origin, { node, QB, empty: "原卷未提供答案解析。" }); });
      // 「查看已保存的解析版本」这个下拉删掉了：它挂在「原卷」那块折叠面板底部，
      // 展开才看得见，可它切的是整个编辑区，和「原卷」不是一回事，两件事挤在一处
      // 只会让人以为下面的文字也会跟着换。history 记录本身保留，保存后版本号照旧递增。
      // 1.25.40：三区改成「题目整行 + 两对（输入 | 预览）」。
      const workspace = node("div", "answer-editor-workspace");
      const toolsCell = node("div", "answer-editor-tools-cell");
      toolsCell.append(imageTools, figures, crop, setAside, versions, origin, aiDraft);
      workspace.append(sourceArea, answerLabel, answerPreviewCell,
        analysisLabel, analysisPreviewCell, toolsCell);
      dialog.append(bar, strip, workspace); document.body.append(dialog);
      controls = { syncLabel, syncNote, place, list, strip, barAi, aiRow, pickMissing, ai, aiTools, aiStatus, checkAi, cancelAi, apiNote, status, question, questionBody, answer, analysis, figures, previewAnswer: answerPreviewBody, previewAnalysis: analysisPreviewBody, origin, originBody, sync, save, answerUpload, upload, cropToggle, crop, pages, cropSave, cropImage, cropBox, cropSurface, cropScroll, cropHint, hintToggle, aiDraft, aiPreview, setAside, setAsideTitle, setAsideBody, restore, versions, versionsSummary, versionsBody };
      for (const input of [answer, analysis]) input.addEventListener("input", () => { if (!current) return; current.value.answer = answer.value; current.value.analysis = analysis.value; current.dirty = true; fitFields(); paintAiFieldHint(); schedulePreview(); });
      root.addEventListener?.("resize", () => { if (dialog.open) fitFields(); });
      // Display caret and selection, the same idea as the review 改字 editor.
      // Moving the caret or selecting text is not an edit: it must not set
      // dirty, must not create a history entry and must never reach a payload.
      const FIELDS = [[answer, "answer"], [analysis, "analysis"]];
      for (const [input, field] of FIELDS) {
        for (const type of ["focus", "click", "select", "keyup", "pointerup"]) {
          input.addEventListener(type, () => {
            lastField = field; positionArmed = true; updatePosition();
          });
        }
        input.addEventListener("compositionend", () => { updatePosition(); });
      }
      // The user browsing the preview by hand must not be fought: following
      // resumes the moment the caret moves again.
      // 输入和预览在同一行，不再需要跟踪预览栏的滚动。
      dialog.addEventListener("paste", event => {
        let files = Array.from(event.clipboardData?.items || []).filter(item => item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter(Boolean);
        if (!files.length) files = Array.from(event.clipboardData?.files || []).filter(file => String(file?.type || "").startsWith("image/"));
        if (files.length) {
          event.preventDefault();
          const inAnswer = document.activeElement === controls.answer;
          void uploadFiles(files, { targetPosition: inAnswer ? "answer" : "after" });
        }
      });
      dialog.addEventListener("cancel", event => { event.preventDefault(); if (cropStart) { clearCrop(); return; } void closeEditor(); });
      dialog.addEventListener("keydown", event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (!event.repeat) void saveCurrent();
        }
      });
      cropSurface.addEventListener("click", event => {
        if (cropImage.dataset.ready !== "true" || !cropImage.naturalWidth || uploading || event.button !== 0) return;
        const rect = cropImage.getBoundingClientRect();
        const point = [Math.max(0, Math.min(1000, (event.clientX - rect.left) * 1000 / rect.width)), Math.max(0, Math.min(1000, (event.clientY - rect.top) * 1000 / rect.height))];
        if (!cropStart) { cropStart = point; cropRange = null; controls.cropSave.disabled = true; updateCrop(point); }
        else { updateCrop(point); cropStart = null; controls.cropSave.disabled = !cropRange || cropRange[2] - cropRange[0] < 2 || cropRange[3] - cropRange[1] < 2; }
      });
      cropSurface.addEventListener("pointermove", event => {
        if (!cropStart) return;
        const rect = cropImage.getBoundingClientRect(); updateCrop([(event.clientX - rect.left) * 1000 / rect.width, (event.clientY - rect.top) * 1000 / rect.height]);
      });
      cropScroll.addEventListener("wheel", event => {
        if (!event.ctrlKey) return; event.preventDefault(); cropZoom = Math.max(.5, Math.min(4, cropZoom * Math.exp(-event.deltaY * .002))); cropSurface.style.width = `${cropZoom * 100}%`;
      }, { passive: false });
    }
    function placeAiChrome() {
      // 单题：整条题号带没用，AI 收进顶栏；多题：AI 仍跟题号带走。
      if (singleMode) {
        controls.strip.hidden = true;
        controls.barAi.hidden = false;
        if (controls.ai.parentNode !== controls.barAi) {
          controls.barAi.replaceChildren(controls.ai, controls.aiTools, controls.aiStatus, controls.apiNote);
        }
      } else {
        controls.strip.hidden = false;
        controls.barAi.hidden = true;
        if (controls.ai.parentNode !== controls.aiRow) {
          controls.aiRow.replaceChildren(controls.pickMissing, controls.ai, controls.aiTools, controls.aiStatus, controls.apiNote);
        }
      }
    }
    function setBusy() {
      const busy = loading || saving || uploading;
      controls.save.disabled = busy || !current || pendingSaves.has(current?.item.id); controls.answer.disabled = busy; controls.analysis.disabled = busy;
      controls.sync.disabled = busy || scope === "library"; if (controls.answerUpload) controls.answerUpload.disabled = busy; controls.upload.disabled = busy; controls.cropToggle.disabled = busy || !current?.item.document_id;
      controls.restore.disabled = busy || !current?.setAside;
      const ready = apiSettings?.api_ready === true;
      const hasJobs = jobs.size > 0 || polling || queueing || selectedActiveJobs().length > 0;
      controls.ai.hidden = !ready;
      controls.pickMissing.hidden = !ready || singleMode;
      controls.list.hidden = singleMode;
      // 单题时 AI 是次要动作，名字也直说作用于哪一道。
      controls.ai.textContent = singleMode ? "AI 补解析" : "AI 补充所选题";
      controls.ai.className = singleMode ? "button button-quiet button-small" : "button button-primary button-small";
      controls.ai.disabled = busy || queueing || checkingApi || !selection.size;
      controls.checkAi.disabled = polling || checkingApi; controls.cancelAi.disabled = cancelling || !selectedActiveJobs().length;
      controls.cancelAi.hidden = !selectedActiveJobs().length;
      // 「刷新结果」只在真有任务可查时出现，避免空按钮占地方。
      controls.checkAi.hidden = !hasJobs;
      // API 配好了的时候，这句话是一句解释，挂在 AI 按钮上；没配好的时候它是唯一
      // 告诉你「要去设置里做点什么」的地方，必须留在明面上。单题未配置时不占顶栏。
      if (ready) { controls.ai.title = "仅通过已配置的 API 生成所选题，不改变标签与自动生成开关。"; controls.apiNote.textContent = ""; controls.apiNote.hidden = true; }
      else if (singleMode) { controls.ai.title = ""; controls.apiNote.textContent = ""; controls.apiNote.hidden = true; }
      else { controls.ai.title = ""; controls.apiNote.hidden = false; controls.apiNote.textContent = checkingApi ? "正在读取答题 API 设置…" : apiSettingsError || "尚未配置并测试答题 API。请到“设置 → API 配置”配置并测试；可先手工编辑，返回后点“刷新结果”。"; }
      placeAiChrome();
      if (singleMode) controls.barAi.hidden = controls.ai.hidden && controls.checkAi.hidden && controls.apiNote.hidden;
      for (const row of controls.list.children) { const checkbox = row.querySelectorAll?.("input")[0]; if (checkbox) checkbox.hidden = !ready; }
      for (const row of controls.figures.children) for (const input of row.querySelectorAll?.("input, select, button") || []) input.disabled = busy || input.dataset?.unavailable === "1";
    }
    function selectedActiveJobs() { return [...jobs.values()].filter(job => selection.has(job.publication_id || job.publication) && jobsPending.has(job.status)); }
    function isDirty() { return Boolean(current?.dirty); }
    function remember() { if (current) drafts.set(current.item.id, current); }
    let unified = null;
    const getUnified = () => {
      if (unified) return unified;
      const factory = root.LibraryUnifiedEditor?.create;
      if (typeof factory !== "function") throw new Error("统一题目编辑模块未就绪");
      unified = factory({ node, QB, S, W, api, post, formatStamp, notify, confirm, onSaved });
      return unified;
    };
    async function open(supplied, options = {}) {
      if (options.allowQuestionEdit) {
        if (dialog?.open) {
          ++token; ++epoch; stopWaiting(); dialog.close();
          loading = saving = uploading = queueing = cancelling = polling = closing = checkingApi = false;
        }
        return getUnified().open(supplied, options);
      }
      if (unified?.isOpen()) unified.forceClose();
      init(); ++token; ++epoch; stopWaiting(); current = null; drafts = new Map(); jobs = new Map(); requestedIds = new Set(); watchedSince = Date.now(); queueNote = "";
      apiSettings = null; checkingApi = false; apiSettingsError = "";
      loading = saving = uploading = queueing = cancelling = polling = closing = pollAgain = false;
      items = supplied.map(item => ({ ...item })); scope = options.scope || "paper"; scopeContext = options.scopeContext ?? null;
      closeAfterSave = Boolean(options.closeAfterSave);
      // 1.25.38：只打开一道题时，不再摆一排「选哪几题」的控件 —— 题号带、
      // 「勾选缺解析的题」和「AI 补充所选题」都是批量用的，单题时只会让人误会。
      singleMode = items.length <= 1;
      dialog.classList.toggle("is-single", singleMode);
      controls.list.hidden = singleMode;
      controls.syncLabel.hidden = scope === "library";
      controls.syncNote.hidden = true;
      controls.save.title = scope === "library" ? "保存后，出卷和题库都用这一版" : "保存后用于当前组卷；需要同步题库时勾选左边选项";
      controls.save.textContent = "保存";
      placeAiChrome();
      // 这一轮会先打开哪一道题，先定下来，后面两处都要用同一个答案。
      const item = items.find(item => item.id === options.focus) || items.find(item => S.completeness(item) !== "ready") || items[0];
      // 勾选框是给 AI 补解析挑题的。以前进来还得再点一下眼前这道题才勾上，
      // 而人已经在这一题里改字了 —— 忘了勾就等于这次白点。调用方显式给了
      // selected（哪怕是空数组，比如「只保留在本机」那一路）就照它说的办。
      const picked = "selected" in options ? options.selected : [item?.id];
      // 单题时 AI 就作用于眼前这一题，不需要先勾选。
      selection = new Set(singleMode ? (item ? [item.id] : []) : (picked || []).filter(id => items.some(item => item.id === id)));
      // 「保存到题库还是只用于这份卷子」这句话以前常驻在标题下面，占一行。
      // 它说明的是「勾了会发生什么」，挂在这个勾选框的提示上更合适。
      controls.syncLabel.title = scope === "library" ? "保存到题库供以后使用，原卷答案保留。" : "保存后用于当前组卷；勾选后也可同步到题库。";
      returnFocus = document.activeElement; if (!dialog.open) dialog.showModal(); renderList();
      await Promise.all([readApiSettings(), item ? choose(item) : Promise.resolve()]);
    }
    async function choose(item) {
      if (saving || uploading) { notify("请等待当前保存或上传完成"); return; }
      remember(); root.clearTimeout(previewTimer); const requestToken = ++token; loading = true; current = null; controls.status.textContent = `正在读取${itemLabel(item)}的答案解析…`; controls.crop.hidden = true; clearCrop(); setBusy();
      try {
        let record = drafts.get(item.id);
        if (!record) {
          const revision = item.solution_revision === "origin" ? "origin" : item.solution?.id;
          const query = revision ? `?revision=${encodeURIComponent(revision)}` : "";
          const body = await api(endpoint(item) + query);
          const initial = S.editorInitial(item, body);
          const loaded = S.signature(initial.value);
          // 题面被改过之后，原来那份解析挂在**旧版**上，而旧版不在题库里，
          // 所以 body.history 看不见它。后端专门跨版本取了一份 previous 过来。
          record = { item, ...initial, loaded, dirty: loaded !== initial.saved, hasSavedSolution: Boolean(body.solution || (item.solution_revision !== "origin" && item.solution)), base: body.base_revision, origin: body.origin || {}, history: body.history || [], setAside: S.hasContent(body.previous) ? body.previous : null, aiJob: null,
            // 1.25.80：把 API 返回的 AI 参考答案原样存一份；paintAiFieldHint 用它判断
            // 老师是否改过，没改就当 AI 初稿显示，改过就消。
            initialAi: (body.ai_answer_stale || !body.ai_answer) ? {} : { answer: String(body.ai_answer.answer || ""), analysis: String(body.ai_answer.analysis || "") } };
        }
        if (requestToken !== token || !dialog.open) return;
        current = record; renderFields(); renderList();
        void pollJobs();
      } catch (error) {
        if (requestToken !== token || !dialog.open) return;
        controls.status.replaceChildren(node("span", "", error.message)); const retry = node("button", "button button-small", "重试读取"); retry.type = "button"; retry.addEventListener("click", () => choose(item)); controls.status.append(retry);
      } finally { if (requestToken === token) { loading = false; setBusy(); } }
    }
    function renderList() {
      controls.list.replaceChildren();
      // 单题不写「共 1 题」：题号已经在旁边，这句话没有信息。
      controls.place.textContent = current ? (singleMode ? itemLabel(current.item) : `${itemLabel(current.item)} / 共 ${items.length} 题`) : `共 ${items.length} 题`;
      items.forEach(item => {
        const row = node("div", `answer-list-row${current?.item.id === item.id ? " active" : ""}`);
        const box = node("input"); box.type = "checkbox"; box.checked = selection.has(item.id); box.setAttribute("aria-label", `AI 补充${itemLabel(item)}`);
        box.addEventListener("change", () => { if (box.checked) selection.add(item.id); else selection.delete(item.id); setBusy(); });
        const button = node("button", "answer-list-question"); button.type = "button";
        const record = current?.item.id === item.id ? current : drafts.get(item.id);
        const quality = record ? S.completeness({ solution: record.value }) : S.completeness(item); const labels = { missing: "缺答案解析", result_only: "只有结果，待补过程", ready: "已有解析" };
        button.append(node("strong", "", itemLabel(item)), node("span", `answer-quality ${quality}`, record?.ai_fields?.length ? "含现有 AI 初稿，保存后出卷" : labels[quality]));
        if (item.solution_needs_review) button.append(node("span", "answer-quality result_only", "题面有改动，原解析还在，编辑器里可填回"));
        const job = jobs.get(item.id);
        if (job) {
          const state = jobDraftState(job, record, item);
          button.append(node("span", `answer-job-state ${job.status}`, state === "saved" ? "该初稿已保存" : state === "retained" ? "另有 AI 初稿可对照，已保存解析保留" : S.jobLabel(job)));
          if (job.error) button.append(node("span", "answer-job-error", job.error));
          if (job.executor === "api" && jobsPending.has(job.status) && job.timeout_at && Number.isFinite(Date.parse(job.timeout_at))) button.append(node("span", "answer-job-deadline", `超过 ${new Date(job.timeout_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} 未完成将超时`));
        }
        // 题号带只有一格宽，完整状态改放 title：颜色点先说个大概，鼠标停上去说全的。
        row.dataset.state = job && (job.status === "failed" || ["cancelled", "timed_out"].includes(job.status)) ? "failed"
          : job && jobsPending.has(job.status) ? "working"
          : item.solution_needs_review ? "review" : quality;
        button.title = [...button.children].map(child => child.textContent).join(" · ");
        button.addEventListener("click", () => choose(item)); row.append(box, button); controls.list.append(row);
      });
      setBusy();
    }
    function renderVersions() {
      if (!current) return;
      const history = Array.isArray(current.history) ? current.history.filter((row) => row && row.id) : [];
      // 只有一版时没有可比的东西，占地方反而让人以为漏了什么。
      controls.versions.hidden = history.length < 2;
      controls.versionsSummary.textContent = history.length > 1 ? `这份解析有 ${history.length} 个版本` : "这份解析的版本";
      controls.versionsBody.replaceChildren();
      history.forEach((row) => {
        const isCurrent = Boolean(current.base) && row.id === current.base;
        const entry = node("div", `answer-version${isCurrent ? " current" : ""}`);
        const head = node("div", "answer-version-head");
        head.append(node("strong", "", isCurrent ? "当前在用" : "以前那一版"));
        head.append(node("span", "helper", formatStamp(row.created_at)));
        if (row.needs_check) head.append(node("span", "answer-quality result_only", "和现在的题面对不上"));
        entry.append(head);
        const body = node("div", "paper answer-version-body"); body.hidden = true;
        S.render(body, row, { node, QB, empty: "这一版没有文字。" });
        entry.append(body);
        const actions = node("div", "answer-image-tools");
        const show = node("button", "button button-small", "看内容"); show.type = "button";
        show.addEventListener("click", () => { body.hidden = !body.hidden; show.textContent = body.hidden ? "看内容" : "收起内容"; });
        actions.append(show);
        if (!isCurrent) {
          const back = node("button", "button button-small", "填回编辑区"); back.type = "button";
          back.addEventListener("click", async () => {
            if (loading || saving) return;
            // 填回是「用这一版盖掉现在编辑区里的字」。老师很可能已经对着新题面写了
            // 半段，这一下按下去就没了 —— 那种丢字最贵。已经有内容就问一句。
            const session = epoch;
            if (S.hasContent(current.value) && current.dirty
              && !await confirm({ title: "用这一版盖掉现在编辑区里的内容？", text: "你在本题已经改过答案或解析。填回后这里会换成这一版，刚才改的不会留着。", ok: "填回" })) return;
            if (session !== epoch || !dialog.open || !current) return;
            current.value = S.editable(row);
            current.dirty = true;
            controls.answer.value = current.value.answer;
            controls.analysis.value = current.value.analysis;
            renderFigures(); renderPreview(); updateEditStatus();
            notify("这一版已填进编辑区。核对后点保存，才会对这次出卷生效。");
          });
          actions.append(back);
        }
        entry.append(actions);
        controls.versionsBody.append(entry);
      });
    }
    function renderFields() {
      if (!current) return;
      controls.answer.value = current.value.answer; controls.analysis.value = current.value.analysis;
      // 1.25.80：进编辑器时若有 AI 参考答案被自动填进答案 / 解析两个框，老师看不出
      // 这是 AI 写的还是自己写的；给被 AI 填的两个框加一道浅底色 + 「AI 初稿」小角标，
      // 一眼就知道哪些字需要核对。改过一个字符就自动消，恢复普通样式。
      paintAiFieldHint();
      controls.sync.checked = scope === "library"; controls.sync.disabled = scope === "library";
      controls.questionBody.replaceChildren();
      if (controls.question.open) QB.renderQuestion(controls.questionBody, current.item.content, { showNumber: false, showAnswer: "none" });
      controls.status.textContent = isDirty() ? "未保存" : "原卷内容保留，修改后点保存";
      controls.setAsideBody.replaceChildren();
      controls.setAside.hidden = !current.setAside;
      if (current.setAside) {
        const from = current.setAside.from_version;
        controls.setAsideTitle.textContent = from ? `第 ${from} 版题面时填的解析，还在` : "题面改过，原来保存的解析还留着";
        S.render(controls.setAsideBody, current.setAside, { node, QB, empty: "原来那份解析没有文字。" });
      }
      controls.originBody.replaceChildren();
      if (controls.origin.open) S.render(controls.originBody, current.origin, { node, QB, empty: "原卷未提供答案解析。" });
      renderVersions();
      positionArmed = false; lastField = "analysis";
      controls.aiDraft.hidden = !current.suggestion;
      if (current.suggestion) S.render(controls.aiPreview, current.suggestion, { node, QB });
      renderFigures(); renderPreview();
      fitFields();
    }
    // The display caret and selection block live only in this preview. The
    // markers are aria-hidden and pointer-transparent, and nothing here writes
    // back into the textarea, so the real input position is always the box.
    function showPosition() {
      if (!current || !dialog?.open || !positionArmed) return;
      const field = controls[lastField];
      if (!field) return;
      // 1.25.40：答案和解析各有一块自己的预览，光标只标自己那一块。
      const target = lastField === "answer" ? controls.previewAnswer : controls.previewAnalysis;
      const other = lastField === "answer" ? controls.previewAnalysis : controls.previewAnswer;
      if (!target) return;
      QB.previewSelection?.(target, {
        field: lastField, start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0
      });
      target.dataset.activeField = lastField;
      // 另一块清掉标记，免得两处同时亮。
      if (other) QB.previewSelection?.(other, { field: lastField === "answer" ? "analysis" : "answer", start: null, end: null });
    }
    function updatePosition() {
      if (positionFrame) root.cancelAnimationFrame?.(positionFrame);
      if (root.requestAnimationFrame) positionFrame = root.requestAnimationFrame(() => { positionFrame = 0; showPosition(); });
      else showPosition();
    }
    function renderPreview() {
      if (!current) return;
      // 1.25.40：答案和解析各渲染各的，分别放在自己输入框的右边。
      const answerFigures = (current.value.figures || []).filter(fig => fig.position === "answer");
      const analysisFigures = (current.value.figures || []).filter(fig => fig.position !== "answer");
      S.render(controls.previewAnswer, { answer: current.value.answer, analysis: "", figures: answerFigures },
        { node, QB, subQuestions: true, trackSource: true });
      S.render(controls.previewAnalysis, { answer: "", analysis: current.value.analysis, figures: analysisFigures },
        { node, QB, trackSource: true });
      updateEditStatus();
      if (positionArmed) showPosition();
      // Until the reader touches a field again there is no position to show,
      // and a marker left over from the previous question must not survive the
      // switch. previewSelection cleans its own markers when given no offset.
      else {
        QB.previewSelection?.(controls.previewAnswer, { field: "answer", start: null, end: null });
        QB.previewSelection?.(controls.previewAnalysis, { field: "analysis", start: null, end: null });
      }
    }
    function paintAiFieldHint() {
      if (!current) return;
      // 用 ai_fields 标记 AI 自动填进了哪些框；当前文字若还和初始自动填的版本相同，
      // 就当作 AI 初稿显示角标；老师改过一个字符就不一样，自动消。
      const fields = current.ai_fields || [];
      const initialAi = current.initialAi || {};
      const stillAi = (field) => Boolean(fields.includes(field)) && String(initialAi[field] || "").trim() !== ""
        && String(initialAi[field] || "") === String(current.value[field] || "");
      controls.answer.classList.toggle("is-ai-suggested", stillAi("answer"));
      controls.analysis.classList.toggle("is-ai-suggested", stillAi("analysis"));
    }
    function updateEditStatus() {
      if (!current) return;
      controls.status.setAttribute("role", "status");
      paintAiFieldHint();
      const quality = S.hasContent(current.value) ? (current.value.analysis.trim() || current.value.figures.length ? "" : " · 只有结果，建议补详细解析") : " · 尚未补齐答案解析";
      const pending = pendingSaves.has(current.item.id) ? " · 上一笔保存仍在核对，可继续编辑" : "";
      // 1.25.38：题号只出现一次（在标题旁），这里只说状态；长句子放悬停。
      const ai = current.ai_fields?.length ? " · AI 初稿，尚未核对" : current.ai_stale ? " · AI 初稿与题面不符，未填入" : "";
      controls.status.textContent = `${isDirty() ? "未保存" : "已载入"}${quality}${ai}${pending}`;
      controls.status.title = current.ai_fields?.length
        ? "已填入现有 AI 参考初稿，尚未核对；检查并保存后才用于出卷。"
        : current.ai_stale ? (current.ai_error || "现有 AI 参考答案对应的题面已变化，未自动填入；请重新生成。") : "";
      // 1.25.81：保存按钮跟着 AI 状态换名字 —— 题目里已经填好了 AI 参考初稿、老师还没改过，
      // 按钮变成「采纳并保存」，让老师一眼看出点了之后 AI 字就成正式解析；
      // 改了字或没 AI 时回到短「保存」。
      const aiUntouched = (current.ai_fields || []).length > 0
        && String(current.initialAi?.answer || "") === String(current.value.answer || "")
        && String(current.initialAi?.analysis || "") === String(current.value.analysis || "");
      controls.save.textContent = closeAfterSave
        ? (aiUntouched ? "采纳保存并返回" : "保存并返回")
        : (aiUntouched ? "采纳并保存" : "保存");
      controls.save.title = aiUntouched
        ? "当前答案与解析就是初版的 AI 参考答案；点这一下后正式入库。"
        : (scope === "library" ? "保存后，出卷和题库都用这一版" : "把编辑区里的当前文字保存为本题的解析。");
    }
    function renderFigures() {
      controls.figures.replaceChildren();
      current.figureInputs = [];
      current.value.figures.forEach((figure, index) => {
        const row = node("div", "answer-image-row"); const image = node("img"); image.src = figure.url; image.alt = `解析配图 ${index + 1}`;
        const fields = node("div", "answer-image-fields");
        const widthLabel = node("label", "", "宽度（毫米）"); const width = node("input"); width.type = "number"; width.min = "5"; width.max = "178"; width.step = ".01"; width.value = figure.display_width; widthLabel.append(width);
        const slider = node("input", "answer-image-slider"); slider.type = "range"; slider.min = "5"; slider.max = "178"; slider.step = "1"; slider.value = String(Math.round(figure.display_width));
        slider.setAttribute("aria-label", `解析图 ${index + 1} 宽度滑杆`);
        const heightHint = node("span", "answer-image-height");
        const capHint = node("span", "answer-image-cap"); capHint.hidden = true;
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
          current.dirty = true;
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
          const value = Number(width.value);
          if (!String(width.value).trim() || !Number.isFinite(value)) return;
          const max = besideNow() ? 75 : 178;
          if (value < 5 || value > max) return;
          figure.display_width = Math.round(value * 100) / 100;
          slider.value = String(Math.round(value));
          updateHeight();
          current.dirty = true;
          schedulePreview();
        });
        width.addEventListener("change", () => setWidth(width.value));
        slider.addEventListener("input", () => setWidth(slider.value));
        slider.addEventListener("change", () => { setWidth(slider.value); renderPreview(); });
        const presets = node("div", "answer-image-presets");
        [["小", 45], ["中", 60], ["大", 75]].forEach(([label, value]) => {
          const button = node("button", "button button-quiet button-small", label); button.type = "button";
          button.title = `把图宽设为 ${value} 毫米`;
          button.addEventListener("click", () => { setWidth(value); renderPreview(); });
          presets.append(button);
        });
        const full = node("button", "button button-quiet button-small", "整行"); full.type = "button";
        full.title = "取消环绕，图占一整行；这时可以继续放大宽度";
        full.addEventListener("click", () => {
          figure.layout = "block"; layout.value = "block"; setWidth(160); syncLayoutHints(); syncPositionLabels(); renderPreview();
        });
        presets.append(full);
        updateHeight();
        const layoutLabel = node("label", "", "排法");
        const layout = node("select"); layout.setAttribute("aria-label", `解析图 ${index + 1} 排法`);
        [["auto", "自动"], ["block", "整行"], ["left", "左上"], ["right", "右上"]].forEach(([value, textLabel]) => {
          const option = node("option", "", textLabel); option.value = value; layout.append(option);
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
          current.dirty = true;
          renderPreview();
        });
        const fit = node("button", "button button-quiet button-small", "适合环绕");
        fit.type = "button";
        fit.title = "把图收到正文的一半左右并放到右上角，适合竖图、示意图；横图仍建议整行。";
        fit.addEventListener("click", () => {
          figure.layout = "right";
          layout.value = "right";
          setWidth(75, { preview: false });
          syncLayoutHints();
          syncPositionLabels();
          current.dirty = true;
          renderPreview();
        });
        const position = node("select"); position.setAttribute("aria-label", `解析图 ${index + 1} 插入位置`);
        [["answer", "答案内"], ["before", "解析前"], ["after", "解析后"], ["paragraph", "指定段落后"]].forEach(([value, label]) => { const option = node("option", "", label); option.value = value; position.append(option); }); position.value = figure.position; syncPositionLabels(); syncLayoutHints();
        const paragraph = node("input"); paragraph.type = "number"; paragraph.min = "1"; paragraph.max = "1001"; paragraph.value = (figure.paragraph || 0) + 1; paragraph.setAttribute("aria-label", "插入到第几段后"); paragraph.hidden = figure.position !== "paragraph";
        position.addEventListener("change", () => {
          figure.position = position.value;
          if (figure.position === "answer") { figure.layout = "block"; layout.value = "block"; }
          paragraph.hidden = figure.position !== "paragraph";
          syncLayoutHints();
          syncPositionLabels();
          current.dirty = true;
          renderPreview();
        });
        paragraph.addEventListener("input", () => {
          const value = Number(paragraph.value);
          current.dirty = true;
          if (String(paragraph.value).trim() && Number.isInteger(value) && value >= 1 && value <= 1001) { figure.paragraph = value - 1; schedulePreview(); }
        });
        paragraph.addEventListener("change", () => { figure.paragraph = Math.max(0, Math.min(1000, Math.floor(Number(paragraph.value) || 1) - 1)); paragraph.value = figure.paragraph + 1; current.dirty = true; renderPreview(); });
        const actions = node("div", "answer-image-tools");
        const move = direction => { const list = current.value.figures, to = index + direction; if (to < 0 || to >= list.length) return; [list[index], list[to]] = [list[to], list[index]]; current.dirty = true; renderFigures(); renderPreview(); };
        for (const [label, direction] of [["上移", -1], ["下移", 1]]) { const button = node("button", "button button-quiet button-small", label); button.type = "button"; button.disabled = index + direction < 0 || index + direction >= current.value.figures.length; button.dataset.unavailable = button.disabled ? "1" : "0"; button.addEventListener("click", () => move(direction)); actions.append(button); }
        const remove = node("button", "button button-quiet button-small", "移除"); remove.type = "button"; remove.addEventListener("click", () => { current.value.figures.splice(index, 1); current.dirty = true; renderFigures(); renderPreview(); }); actions.append(remove);
        fields.append(widthLabel, slider, heightHint, layoutLabel, layout, fit, position, paragraph, actions, presets, capHint); row.append(image, fields); controls.figures.append(row);
        current.figureInputs.push({ figure, width, paragraph });
      });
    }
    async function saveCurrent() {
      if (!current || loading || saving || uploading || pendingSaves.has(current.item.id)) return;
      root.clearTimeout(previewTimer);
      for (const { figure, width, paragraph } of current.figureInputs || []) {
        const size = Number(width.value), at = Number(paragraph.value);
        if (!String(width.value).trim() || !Number.isFinite(size) || size < 5 || size > 178) { notify("请把解析图宽度填写为 5–178 毫米，再保存。", "error"); width.focus(); return; }
        if (figure.position === "paragraph" && (!String(paragraph.value).trim() || !Number.isInteger(at) || at < 1 || at > 1001)) { notify("请填写完整的解析段落序号，再保存。", "error"); paragraph.focus(); return; }
        figure.display_width = Math.round(size * 100) / 100;
        if (figure.position === "paragraph") figure.paragraph = at - 1;
      }
      const record = current, requestToken = token, requestEpoch = epoch, savedScope = scope, savedContext = scopeContext, value = S.payload(record.value), sync = scope === "library" || controls.sync.checked;
      saving = true; pendingSaves.add(record.item.id); setBusy(); controls.status.textContent = "正在保存答案解析…";
      try {
        const body = await post(endpoint(record.item), { ...value, base_revision: record.base ?? null, sync_library: sync }, { keepAfterClose: true });
        if (!body.solution || typeof body.solution.id !== "string" || !body.solution.id) throw new Error("服务器未确认解析已保存，请保留编辑内容后重试。");
        record.item.solution = body.solution; record.item.solution_revision = body.solution.id; record.value = S.editable(body.solution); record.saved = record.loaded = S.signature(record.value); record.dirty = false; record.hasSavedSolution = true; record.ai_fields = []; record.ai_stale = false; record.initialAi = {};
        if (jobDraftState({ status: "done", result: record.suggestion }, record) === "saved") record.suggestion = null;
        record.base = body.base_revision ?? (sync ? body.solution.id : record.base);
        record.history.unshift(body.solution);
        // 刚存的这版就是当前生效的解析，之前「待核对」的那份不再另搁一边了。
        record.setAside = null;
        record.item.solution_needs_review = false;
        let refreshFailed = false;
        try {
          await onSaved(record.item, body.solution, { sync, scope: savedScope, scopeContext: savedContext });
        } catch (error) {
          refreshFailed = true;
          console.warn("解析已保存，但题卡刷新失败", error);
        }
        if (requestToken !== token || !dialog.open || current !== record) { notify(`返回后已确认${itemLabel(record.item)}的答案解析保存成功。`); return; }
        const item = items.find(item => item.id === record.item.id);
        if (item) { item.solution = body.solution; item.solution_revision = body.solution.id; item.solution_needs_review = false; }
        renderFields(); renderList(); showJobSummary(); controls.status.textContent = sync ? "已保存到题库，原卷答案解析保留。" : "已保存，用于当前组卷。保存组卷草稿后，下次可继续。";
        if (closeAfterSave) {
          saving = false; pendingSaves.delete(record.item.id);
          await closeEditor();
        }
        const message = sync ? "正式解析已保存到题库。" : "答案解析已保存到当前组卷。";
        notify(refreshFailed ? `${message}题卡刷新失败，请重新打开查看。` : message, refreshFailed ? "info" : "success");
      } catch (error) {
        if (requestToken === token && dialog.open) {
          controls.status.textContent = error.message;
          controls.status.setAttribute("role", "alert");
          controls.status.scrollIntoView?.({ block: "nearest" });
        }
        notify(requestEpoch === epoch ? error.message : `${itemLabel(record.item)}的保存尚未确认：${error.message} 下次打开后请核对已保存版本。`, "error");
      }
      finally { pendingSaves.delete(record.item.id); if (requestEpoch === epoch) saving = false; if (dialog.open) { setBusy(); if (requestEpoch !== epoch && current?.item.id === record.item.id) updateEditStatus(); } }
    }
    async function uploadFiles(files, { targetPosition = "after" } = {}) {
      if (!current || saving || uploading || loading || !files.length) return;
      const record = current, requestToken = token, requestEpoch = epoch;
      const nextPos = ["answer", "before", "after", "paragraph"].includes(targetPosition) ? targetPosition : "after";
      uploading = true; setBusy();
      try {
        for (const file of files) {
          if (!/image\/(png|jpeg|webp)/.test(file.type)) throw new Error("请选择 PNG、JPEG 或 WebP 图片");
          if (file.size > 12 * 1024 * 1024) throw new Error("图片较大，请压缩到 12 MB 以内再上传");
          const form = new FormData(); form.append("image", file, file.name || (nextPos === "answer" ? "答案图.png" : "解析图.png"));
          const body = await api(`/api/library/${encodeURIComponent(record.item.id)}/solution-images`, { method: "POST", headers: { "X-QB-Request": "1" }, body: form });
          if (requestToken !== token || !dialog.open || current !== record) return;
          const added = S.figuresOf({ figures: [body.figure] }).map(fig => ({
            ...fig,
            position: nextPos,
            ...(nextPos === "answer" ? { layout: "block" } : {})
          }));
          record.value.figures.push(...added); record.dirty = true; renderFigures(); renderPreview();
          notify(nextPos === "answer" ? "已添加为答案配图，点保存后生效。" : "已添加为解析配图，点保存后生效。", "success");
        }
      } catch (error) { if (requestEpoch === epoch && dialog.open) notify(error.message, "error"); }
      finally { if (requestEpoch === epoch) { uploading = false; setBusy(); } }
    }
    let cropStart = null, cropRange = null, cropZoom = 1;
    function clearCrop() { cropStart = cropRange = null; if (controls) { controls.cropBox.hidden = true; controls.cropSave.disabled = true; } }
    function updateCrop(point) {
      point = point.map(value => Math.max(0, Math.min(1000, value)));
      cropRange = [Math.min(cropStart[0], point[0]), Math.min(cropStart[1], point[1]), Math.max(cropStart[0], point[0]), Math.max(cropStart[1], point[1])];
      const [x0, y0, x1, y1] = cropRange; Object.assign(controls.cropBox.style, { left: `${x0 / 10}%`, top: `${y0 / 10}%`, width: `${(x1 - x0) / 10}%`, height: `${(y1 - y0) / 10}%` }); controls.cropBox.hidden = false;
    }
    async function openCrop() {
      if (!current?.item.document_id || loading || saving || uploading) return;
      const requestToken = token, record = current; controls.crop.hidden = false; controls.pages.replaceChildren(); controls.cropImage.dataset.ready = "false"; clearCrop();
      let show = true; try { show = root.localStorage.getItem("qb-crop-guidance") !== "0"; } catch { /* Default guidance remains visible. */ }
      controls.cropHint.hidden = !show; controls.hintToggle.checked = show;
      try {
        const body = await api(`/api/papers/${encodeURIComponent(record.item.document_id)}`);
        if (requestToken !== token || !dialog.open || current !== record) return;
        for (const page of body.paper?.pages || body.pages || []) { const option = node("option", "", `第 ${page.page_idx + 1} 页`); option.value = page.page_idx; controls.pages.append(option); }
        if (!controls.pages.children.length) throw new Error("原卷页暂时无法打开，请使用上传或粘贴图片");
        const first = record.item.content?.sources?.find(source => Number.isInteger(source.page_idx)); if (first) controls.pages.value = first.page_idx;
        showCropPage();
      } catch (error) { if (requestToken === token && dialog.open) notify(error.message, "error"); }
    }
    function showCropPage() { clearCrop(); cropZoom = 1; controls.cropSurface.style.width = "100%"; controls.cropImage.dataset.ready = "false"; controls.cropImage.src = `/api/documents/${encodeURIComponent(current.item.document_id)}/pages/${Number(controls.pages.value)}/preview`; }
    async function saveCrop() {
      if (!current || !cropRange || cropStart || saving || uploading || loading) return;
      const record = current, requestToken = token, requestEpoch = epoch, bbox = cropRange.map(Math.round); uploading = true; setBusy(); controls.cropSave.disabled = true;
      try {
        const body = await post(`/api/library/${encodeURIComponent(record.item.id)}/solution-images`, { page_idx: Number(controls.pages.value), bbox });
        if (requestToken !== token || !dialog.open || current !== record) return;
        record.value.figures.push(...S.figuresOf({ figures: [body.figure] })); record.dirty = true; renderFigures(); renderPreview(); clearCrop(); controls.crop.hidden = true;
      } catch (error) { if (requestToken === token && dialog.open) { notify(error.message, "error"); controls.cropSave.disabled = false; } }
      finally { if (requestEpoch === epoch) { uploading = false; setBusy(); } }
    }
    async function readApiSettings() {
      const session = epoch; checkingApi = true; setBusy();
      try {
        const value = await api("/api/settings/library-ai");
        if (session !== epoch || !dialog.open) return false;
        apiSettings = value; apiSettingsError = ""; return value.api_ready === true;
      } catch (error) {
        if (session === epoch && dialog.open) { apiSettings = null; apiSettingsError = "未能读取答题 API 设置，请到“设置 → API 配置”检查配置，再刷新生成结果。"; }
        return false;
      } finally { if (session === epoch) { checkingApi = false; setBusy(); } }
    }
    async function refreshAiResults() {
      if (!dialog?.open || polling || checkingApi) return;
      const session = epoch; watchedSince = Date.now();
      await readApiSettings();
      if (session === epoch && dialog.open) await pollJobs();
    }
    async function queueSelected() {
      if (!selection.size || saving || loading || uploading || queueing || checkingApi) return;
      const ids = items.filter(item => selection.has(item.id)).map(item => item.id), requestEpoch = epoch;
      queueing = true;
      controls.ai.disabled = true;
      try {
        // Revalidate API availability immediately before this explicit batch.
        // The scoped executor never changes the shared tag/answer settings.
        if (!await readApiSettings()) {
          if (requestEpoch === epoch && dialog.open) controls.aiStatus.textContent = "请到“设置 → API 配置”配置并测试答题 API，再生成所选题。当前编辑与已保存解析保留。";
          return;
        }
        if (requestEpoch !== epoch || !dialog.open) return;
        const body = await post("/api/library/jobs", { kind: "answer", ids, solution_scope: true, executor: "api" });
        if (requestEpoch !== epoch || !dialog.open) return;
        ids.forEach(id => requestedIds.add(id));
        for (const job of body.jobs || []) jobs.set(job.publication_id || job.publication, job);
        watchedSince = Date.now();
        queueNote = body.skipped ? `${body.skipped} 题未加入任务，请检查该题是否仍在正式题库。` : "";
        if (body.executor && body.executor !== "api") throw new Error("本次没有进入答题 API 生成，请刷新设置后重试；未改变已有编辑。");
        controls.aiStatus.textContent = `已提交所选 ${ids.length} 题给答题 API，初稿完成后显示在编辑区。保存后才用于出卷。`;
        renderList();
        void pollJobs();
      } catch (error) { if (requestEpoch === epoch && dialog.open) { const message = `${error.message} 请到“设置 → API 配置”检查服务商、密钥和模型，再重试。`; notify(message, "error"); controls.aiStatus.textContent = message; } }
      finally { if (requestEpoch === epoch) { queueing = false; setBusy(); } }
    }
    async function cancelSelected() {
      const active = selectedActiveJobs(); if (!active.length || cancelling) return;
      const session = epoch;
      if (!await confirm({ title: `取消所选 ${active.length} 个 AI 任务？`, text: "当前手工编辑、已有初稿和已保存的解析都会保留。取消后可重新提交。", ok: "取消任务" }) || session !== epoch || !dialog.open) return;
      cancelling = true; setBusy();
      try {
        const body = await post("/api/library/jobs/cancel", { ids: active.map(job => job.id), solution_scope: true });
        if (session !== epoch || !dialog.open) return;
        for (const job of body.jobs || []) jobs.set(job.publication_id || job.publication, job);
        controls.aiStatus.textContent = `已取消 ${body.cancelled || 0} 个任务。编辑内容保留，需要时重新勾选并提交。`;
        renderList(); void pollJobs();
      } catch (error) { if (session === epoch && dialog.open) controls.aiStatus.textContent = error.message; }
      finally { if (session === epoch) { cancelling = false; setBusy(); } }
    }
    function showJobSummary() {
      const values = [...jobs.values()]; if (!values.length) { controls.aiStatus.textContent = requestedIds.size ? "暂未查到这批任务的状态。点“刷新生成结果”重新查询，当前编辑内容保留。" : ""; return; }
      const running = values.filter(job => job.executor === "api" && jobsPending.has(job.status)).length;
      const finished = values.filter(job => job.result && jobsSucceeded.has(job.status));
      const states = finished.map(job => { const id = job.publication_id || job.publication; return jobDraftState(job, current?.item.id === id ? current : drafts.get(id), items.find(item => item.id === id)); });
      const unsaved = states.filter(state => state === "draft").length, saved = states.filter(state => state === "saved").length, retained = states.filter(state => state === "retained").length;
      const failed = values.filter(job => job.status === "failed" || ["cancelled", "timed_out"].includes(job.status));
      const messages = [];
      const legacyActive = values.filter(job => job.executor === "assistant" && jobsPending.has(job.status)).length;
      if (legacyActive) messages.push(`${legacyActive} 题保留旧生成任务，未自动重新提交`);
      if (running) messages.push(`${running} 题正在排队或处理，可取消所选任务`);
      if (unsaved) messages.push(`${unsaved} 题初稿已到，检查并保存后才出卷`);
      if (saved) messages.push(`${saved} 题初稿已保存，可用于出卷`);
      if (retained) messages.push(`${retained} 题另有 AI 初稿可对照，已保存解析保留`);
      if (failed.length) messages.push(`${failed.length} 题未完成，勾选可重试${failed[0].error ? `：${failed[0].error}` : ""}`);
      if (failed.some(job => job.status === "failed" && !job.cancelled && !job.timed_out && !["cancelled", "timed_out"].includes(job.terminal_reason))) messages.push("请到“设置 → API 配置”检查服务商、密钥和模型，再重试");
      // 顶部那条状态行现在只在真有话要说时才占地方，空着就空着。
      controls.aiStatus.textContent = [messages.join("；") + "。", queueNote].filter(Boolean).join(" ");
    }
    async function pollJobs() {
      root.clearTimeout(pollTimer); const session = epoch;
      if (!dialog?.open || !items.length) return;
      if (polling) { pollAgain = true; return; }
      polling = true; setBusy();
      try {
        const body = await api(`/api/library/jobs?ids=${encodeURIComponent(items.map(item => item.id).join(","))}&solution_scope=true`);
        if (!dialog.open || session !== epoch) return;
        const seen = new Set(), fresh = new Map();
        for (const received of body.jobs || []) {
          let job = received;
          const id = job.publication_id || job.publication; if (!items.some(item => item.id === id)) continue;
          if (seen.has(id)) continue; seen.add(id);
          const known = jobs.get(id);
          if (known?.id === job.id && (known.cancelled || known.timed_out || ["cancelled", "timed_out"].includes(known.terminal_reason) || (!jobsPending.has(known.status) && jobsPending.has(job.status)))) job = known;
          fresh.set(id, job);
          const record = current?.item.id === id ? current : drafts.get(id);
          if (job.result && record && record.aiJob !== job.id && jobsSucceeded.has(job.status)) {
            record.aiJob = job.id;
            if (jobDraftState(job, record) === "saved") { record.suggestion = null; if (current === record) controls.aiDraft.hidden = true; }
            else if (requestedIds.has(id) && !record.hasSavedSolution && !record.dirty) {
              record.value.answer = String(job.result.answer ?? ""); record.value.analysis = String(job.result.analysis ?? ""); record.dirty = true;
              record.ai_fields = ["answer", "analysis"]; record.ai_stale = false;
              if (current === record) { renderFields(); controls.status.textContent = "AI 初稿已显示，请检查后保存。"; }
            } else { record.suggestion = job.result; if (current === record) { controls.aiDraft.hidden = false; S.render(controls.aiPreview, job.result, { node, QB }); } }
          }
        }
        jobs = fresh; renderList(); showJobSummary();
        const active = [...jobs.values()].filter(job => job.executor === "api" && jobsPending.has(job.status));
        if (active.length && Date.now() - watchedSince < MAX_WATCH) pollTimer = root.setTimeout(pollJobs, 4000);
        else if (active.length) controls.aiStatus.textContent = [controls.aiStatus.textContent, "自动刷新已暂停，点“刷新生成结果”可继续查询。"].filter(Boolean).join(" ");
      } catch (error) { if (dialog.open && session === epoch) { controls.aiStatus.textContent = `${error.message}。本地编辑内容保留，稍后重新勾选可重试。`; } }
      finally { if (session === epoch) { polling = false; setBusy(); if (pollAgain && dialog.open) { pollAgain = false; void pollJobs(); } } }
    }
    async function closeEditor() {
      if (closing || !dialog.open) return;
      closing = true; const session = epoch, hasPendingSave = saving;
      remember();
      const dirty = [...drafts.values()].some(record => record.dirty);
      if ((dirty || hasPendingSave) && !await confirm({ title: hasPendingSave ? "返回并继续核对保存结果？" : "返回并保留已保存的解析？", text: hasPendingSave ? "保存请求已发出，返回不会撤销保存。收到结果后会提示是否保存成功；其他未保存的编辑不会用于出卷。" : "未保存的编辑内容不会用于出卷。要继续修改，请取消返回。", ok: "返回" })) { if (session === epoch) closing = false; return; }
      if (session !== epoch || !dialog.open) return;
      ++token; const closedEpoch = ++epoch; stopWaiting(); dialog.close();
      cropStart = cropRange = null; controls.cropImage.dataset.ready = "false";
      loading = saving = uploading = queueing = cancelling = polling = closing = checkingApi = false;
      if (hasPendingSave && pendingSaves.size) notify("已返回，仍在核对刚才的保存结果。请留意保存成功或未完成的提示。");
      const focus = returnFocus;
      // Release large crops and rendered math only after the returned screen
      // can paint. A fast reopen owns the same controls and cancels old cleanup.
      afterPaint(() => {
        if (dialog.open || closedEpoch !== epoch) return;
        clearCrop(); controls.crop.hidden = true; controls.cropImage.removeAttribute?.("src");
        for (const container of [controls.previewAnswer, controls.previewAnalysis, controls.figures, controls.questionBody, controls.aiPreview, controls.originBody]) container.replaceChildren();
        current = null; drafts.clear();
        if (focus?.isConnected) focus.focus({ preventScroll: true });
      });
    }
    root.addEventListener?.("beforeunload", event => {
      if (!pendingSaves.size && !unified?.isDirty?.() && (!dialog?.open || (!saving && !uploading && !isDirty() && ![...drafts.values()].some(record => record.dirty)))) return;
      event.preventDefault(); event.returnValue = "";
    });
    return Object.freeze({
      open,
      close: () => (unified?.isOpen() ? unified.close() : closeEditor()),
      isOpen: () => Boolean(dialog?.open || unified?.isOpen())
    });
  }
  root.LibraryAnswerEditor = Object.freeze({ create });
})(typeof window === "undefined" ? globalThis : window);
