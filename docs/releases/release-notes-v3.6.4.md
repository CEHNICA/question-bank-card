# 题有据 3.6.4

本次版本集中修复 `v3.6.3` 反馈的 4 项问题（#119–#122），并加固 P2 真模型工作台与无锚点「解析」配图同步链路（#123）。

## 题库与白板修复

- **3 选项题不再多出空 `D.`（#119）**：`renderAdaptiveOptionsHtml` 统一过滤既无非空文字又无有效配图（`url` / `file`）的残留空键，并钳位 `cols` 不超过实际渲染选项数，消除尾部及中间空选项导致的列数失配。
- **欢迎页与题库列表严格互斥（#120）**：`applyFilters()` 在首页可见态不再解除 `#questionListContainer` 隐藏；`tug-home.js` 移除对 3 秒 `bootGuardUntil` 的依赖；`tug-theme.css` 增加 `body.tug-home-active` 互斥隐藏兜底，彻底消除欢迎面板与题库卡片同屏上下叠加与底部快捷入口裁切。
- **白板返回题库不再闪回总界面（#121）**：`init()` 在调用 `loadRealData` 前先 `NavReturn.peekViewState('eagle')`；存在返回快照或浏览器前进后退恢复态时延迟默认首屏绘制并暂时隐藏列表，待目标目录 / 筛选 / 题目就绪后一次性渲染并定位。
- **伴学提示左手盲按快捷键（#122）**：为伴学提示按钮增加左手相邻、免修饰键、无冲突快捷键：**`Q`**（听听看 / 给点方向）、**`W`**（我再想想）；严格限定在无输入框聚焦、非输入法组词、无弹窗/浮层遮挡且存在可见可用按钮时触发，作用最新一条卡片；补充 `aria-keyshortcuts`、悬停提示、轻量 `<kbd>` 角标与 `#wbShortcutsModal` 速查条目。

## P2 真模型工作台与配图同步加固（#123）

- **`material_handoff` 真实模型对齐**：读取真实 `Paper.display_name`（回退 `filename`）与索引查询 `PublishedQuestion`，排除回收站题目（`deleted_at` 非空）。
- **暂存清稿图安全与红线保护**：`stage_figure_restoration` 拒绝符号链接、非 `.png/.jpg/.jpeg/.webp` 扩展名/魔数及超 16 MiB 文件；修复 `replace` 槽位继承死代码；仅传 `question_id` 暂存或暂存后才入库的题目都会自动走 `library_new_version_required`，绝不静默改写已入库题。
- **无锚点「解析」配图同步防丢失**：`sync_figure_anchors`、`sync_figure_display_metadata` 与 `figure_layout_api.serialize_figure_layout` 保留并正确返回无锚点的 `anchor_host: "analysis"`，切回题干时正常清除。

## 测试与工程质量

- 修复 `test_mcp_p0_ergonomics.py` 独立运行缺少 `sys.path` 的问题。
- 新增 `backend/core/test_mcp_p2_workbench_db.py`（3 条真库回归）、`frontend/test_v364_issue_fixes.js`（4 条覆盖 #119–#122）以及 `test_figure_anchor.py` / `test_eagle_figure_anchor.js` 断言。
- PR #123 已通过 GitHub Actions 全量 CI（run #670）；本地通过前端全量 `968/968`、`eslint`、`tsc`、`ruff`、`mypy`（121 文件）、独立 `core.test_mcp_p0_ergonomics`（5/5）及 8 个相关后端测试集（79/79）。
