# 题有据 3.3.6

本版聚焦**单图与多题照片直读补图稳定性、暗底/彩色截图保护、并发上传锁竞争修复、KaTeX 平行符号公式隐身修复**以及**审核页放大镜残留消除**，覆盖单题截图、多题试卷照片、A3 双栏拍摄与高并发批量入卷等高频场景。

## 单图直读、多题拆分与 A3 双栏配图修复

- **多题单图按卡独立挂图**：`pipeline.py` 新增 `_attach_split_figures()` 与共享判定 `_question_expects_parallel_figure()`，为单图直读拆出的多道题卡按 `(center_in, overlap_ratio, in_cands)` 唯一分配第 0 页 MinerU 抠图，并整卷复用一次暗色 UI 过滤与两阶段手写墨迹识别；同步清理过期的缺图/自动拆分标记并写入 `FLAG_PARALLEL_FIGURE` 与 `audit_figure_claims()`。
- **四图选择题槽位自动映射**：新增 `_sort_boxes_reading_order()` 与 `_assign_split_card_slots()`，在单题与多题两条路径中将 4 张无标/弱标选项配图按阅读顺序自动映射到 `A` / `B` / `C` / `D` 槽位，避免误报缺图阻塞通过。
- **消除多题补图轮询空窗与竞态**：`_assign_split_regions()` 在清除 `FLAG_SPLIT_RANGE_PENDING` 前先挂上 `FLAG_PARALLEL_FIGURE_PENDING`，待异步挂图落库后在 `finally` 中清除；`attach_mineru_split_regions()` 在 2 题视觉拆分时仅当无题卡需要配图才取消后台 MinerU，并在 `ahead` 线程恰好于视觉拆分期间结束时立即读取结果完成补图。
- **A3 双栏照片拆分与防抢图**：新增 `_split_single_two_column_item()` 将横跨左右栏的单个 MinerU 题块拆回双栏独立题块，避免被水平横切；新增 `_is_unsplit_column_panel()` 防止未匹配到题块的整栏面板题卡误抢同栏兄弟题的配图。
- **无候选框提示词对齐**：`readers.py` 新增 `UNBOXED_FIGURE_RULES` 并支持 `has_candidate_boxes` 开关，修正 `FIGURE_RULES` / `MULTI_OUTPUT_NOTE` 的矛盾表述与 `_unboxed_missing_figure()` 判定；扩展 `_PARALLEL_FIGURE_VISUAL_CUE`（覆盖「阴影部分」「求蓝色面积」等视觉线索）并改进单图手机截图状态栏裁剪。

## 暗底/低对比度截图与黑板网课图保护

- **避免误裁暗底页面**：`photos.py` 的 `find_page_quad()` 增加区域亮度（`region_mean >= 140.0`）与内外对比度（`region_mean - outside_mean >= 45.0`）守卫，防止深色暗角、低对比度或彩色 UI 截图被误判为纸张边界并做透视裁剪。
- **保留暗底有效配图**：`imaging.py` 优化 `is_dark_ui_box()`，继续剔除纯黑留边与细长横条状态栏（`aspect >= 3.2` 且 `mean_luma < 55`），同时保留含清晰内部边缘、亮色线条或彩色内容的黑板/深色模式数学配图；`readers.py` 在墨迹分类提示词中明确暗底/黑板/视频截图中的数学图形属于 `印刷`。

## 高并发上传 SQLite 锁竞争修复

- **统一写重试封装**：新增 `backend/core/db_retry.py`（`is_sqlite_lock_error()` 与带抖动指数退避的 `run_sqlite_write()`），保持 Django SQLite `OPTIONS` 原有配置不变。
- **覆盖入卷与补图写路径**：`intake.py`（`prepare` / `prepare_auto` / `select_manual` / `fallback_manual`）、`views.py`（单卷/照片上传与失败态落库）、`pipeline.py` 及 `figure_jobs.py` 统一接入重试；`prepare_auto()` 不再吞掉 `OperationalError` 误降级为手工模式，消除多图并发上传时的 `OperationalError` 锁升级死锁失败。

## KaTeX 平行符号公式隐身修复

- **修复 `\parallel` / `\nparallel` 整段公式消失**：在 `frontend/qb-render.js`、`frontend/eagle/workbench.js`、`frontend/eagle-filter-bar.js` 与 `backend/core/library_export.py` 四处统一将 `\mathrel{/\mkern-6mu/}` 及 `\nparallel` 宏替换为 `\mkern5mu/\mkern-6mu/\mkern5mu` 与 `\mkern5mu/\mkern-6mu/\mkern-11mu\backslash\mkern5mu`。此前 KaTeX 将多节点 `\mathrel` 渲染为 `<mo>...<mspace/>...</mo>`，在 HTML5 `innerHTML` 解析下 `<mo>` 作为 MathML 文本集成点导致 `<mspace/>` 未自闭合，吞掉 `.katex-html` 使公式宽度变为 0。

## 审核页放大镜残留修复

- **全场景及时收起 `#lens`**：`frontend/app.js` 跟踪 `lensTarget`，在切换试卷/筛选、全屏切换、打开菜单/设置/编辑器/弹窗、同步展开精简卡及 `renderCards()` 替换或卸载宿主节点时主动 `hideLens()`；为 `pointermove` 启用 `{ capture: true, passive: true }` 并校验按键、弹窗状态与矩形边界；补充 `mouseleave`、`pointerout`、`pointercancel`、`pointerdown`、`contextmenu`、`dragstart`、`dragenter`、`focusin`、文档/窗口 `scroll`、`wheel`、`blur`、`resize`、`visibilitychange` 与 `Escape` 收起监听。
- **样式可见性隔离**：`frontend/styles.css` 为 `.lens` / `.lens.on` 增加 `visibility: hidden` / `visible` 过渡，杜绝透明残留遮挡。
