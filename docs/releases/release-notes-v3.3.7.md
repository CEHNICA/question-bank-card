# 题有据 3.3.7

本版聚焦**单图截图后台补图连续计时、小学奥数/几何配图冲突分级策略、OneNote 缩放/全屏/复制题目 ID 体验修复**，以及**题库工作台界面缩放下的三点/右键菜单偏移裁切修复**。

## 截图后台补图连续计时与 MinerU 实时状态

- **文字出完不提前停表**：保留 `ready` 状态让老师先阅读和修改文字，同时在 `views.py` 新增 `background_processing` 字段（并在存在 `split_range_pending`、`parallel_figure_pending` 或活跃 `FigureJob` 时跳过 304 静态缓存），将顶部计时延续至后台切框、MinerU 抠图与手写筛选全部完成后才停止。
- **MinerU 后台实时阶段**：`pipeline.py`（`_MineruAhead._run`）与 `figure_jobs.py`（`_run_mineru_followup`）接入 `on_state` 回调写入 `mineru_state.json`（完成后自动清理），前端每秒轻量刷新总用时与 MinerU 当前阶段（上传 / 排队 / 识别 / 打包 / 取回）。
- **单图 4 步并行阶段条**：`vision_direct` 截图改用 `排队 → AI 读题 → MinerU 抠图 → 待审核` 4 步条，读题期间将 `MinerU 抠图` 标为并行进行，不再误把 `MinerU 解析` 染成已完成；非全屏隐藏重复的 `#splitRangeNotice`（全屏审核自动切换展示），全部完成后弹出带总用时的完成提示；侧栏摘要与 `QBNotify` 完成通知同步区分后台补图态。

## 配图冲突分级策略（策略版本 16）

- **扩充已挂图视觉指代（`_BOUND_VISUAL_CUE`）**：`figure_policy.py` 在**已有配图且无主提示词**时认可小学奥数与几何高频视觉词（`阴影/涂色/着色/斜线/彩色/空白` 区域与面积周长、`数一数…有几个三角形/正方形…`、`方格纸/方格中/网格中/点阵/数阵图/七巧板/钟面/三视图/展开图/数轴上`）；不进入 `_CHINESE_CUE`，绝不给无图纯文字题误报漏图，也不改变已有「如图」题目的 `cue_matches`。
- **单题截图已验证印刷图免硬拦**：新增 `is_verified_single_image_printed()`，当单题截图（`start_source == "single_image"`、无多题拆分标记）的全部 `mineru_parallel` 配图经墨迹初筛与结论直接确认为 `printed` / `mixed` 时，解除 `conflict` 硬拦（题卡仍保持黄色并带 `FLAG_PARALLEL_FIGURE` 核对提示，人工对照原图后点一次「通过」即可）。整页多题卷、拆分卡以及初筛怀疑过手写/存疑/无审计的配图继续保持 `conflict` 硬拦。
- **温和直白提示文案**：对「题干未写“如图”但已挂图」的待确认卡片改用标题 `请确认配图是否属于本题`；未分类候选图等真正冲突维持原标题。

## OneNote 联动体验修复

- **移除盲按键盘缩放**：删掉 `onenote_bridge.ps1` 中 `v3.0.0` 引入的 `Set-OneNoteZoomByKeyboard`（每次切页发送 30 次 `Ctrl+Alt+-` 与 14 次 `Ctrl+Alt++`），彻底消除进入 OneNote 时「先急速缩小、再过度放大」的问题，完全保留用户自己的缩放比例。
- **打开自动最大化 + 整页视图全屏画布**：新增 `Find-OneNoteComWindow`（兼容 `CurrentWindow` 为空）、`Enable-OneNoteFullPageView`（优先原生 COM `FullPageView = $true`，兜底校验 UIA `ToggleState == Off`，绝不盲发 `F11`）与 `Enable-OneNoteFullScreen`（已全屏时幂等零写入，不退全屏），覆盖单题/刷次 `navigate`、批量练习首题 `navigateFirst` 与 `ensure_window`。
- **恢复顶部「复制题目 ID」链接**：`library_onenote.py` 在新建题目页与重做刷次顶部链接行恢复 `复制题目 ID`（`tiyouju://copy/<id>`），保持页面标题简洁为 `第 N 题` 且不堆砌明文短码，点击仍只写剪贴板、不把题有据拉到前台抢焦点（历史已建页面不自动改写）。

## 题库工作台界面缩放下菜单定位修复

- **修复三点（`···`）/ 右键菜单飞出右边界并裁切**：在 `frontend/eagle/workbench-render.js` 新增 `getEagleViewportZoomScale(el)`（优先实测 `getBoundingClientRect().width / offsetWidth`），修复 `<html style="zoom: ...">` 下未将视觉视口坐标除以 `scale` 导致浏览器二次放大 `left / top` 的偏移问题；点击 `···` 等按钮时优先右对齐锚定在按钮正下方/正上方（同时修复键盘触发落在左上角与按钮卸载兜底）。
- **同步修复同类浮层**：同步修正 `workbench-render.js` 悬停提示、`workbench.js` 的 OneNote 练习记录弹窗（`openOneNoteHistory`）坐标换算，以及 `workbench-utils.js` 飞出子菜单 `orientEagleMenuFlyout` 的缩放宽度翻左判定。
