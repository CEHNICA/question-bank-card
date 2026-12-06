# 题有据 3.2.1

本版聚焦**录题全流程稳定性与体验修复**，重点解决手机截图原图区域未收窄、暗色播放器/相册黑边误进配图、`FigureJob` 后台队列竞态以及 Eagle 教材小节侧栏计数异常等问题。

## 手机截图与配图过滤修复

- **真实像素判小截图**：`intake.is_small_screenshot()` 改为读取真实图片像素尺寸（不再按 72dpi PDF point 误算），避免高分辨率竖屏手机截图被误判为小截图。
- **暗色 UI / 黑边双层过滤**：新增 `imaging.is_dark_ui_box()` 识别手机相册黑边与暗色工具栏，并在墨迹分类提示词与解析器中新增 `非配图`（`non_figure`）判定，同时支持在「已自动过滤候选」折叠面板中按需一键恢复。
- **左侧原图收窄与补图不丢改字**：`MINERU_FOLLOWUP` / `_attach_parallel_blocks()` 在挂载有效配图时自动将 `single_image` 的左侧 `regions` 收窄到题干与配图区域；教师先改好的题干/选项不会阻止后台补图，也绝不会被覆盖。
- **复用在途 MinerU**：`attach_parallel_figures()` 在异步队列模式下直接登记并复用已在跑的 `_MineruAhead` 结果，不再取消后重新上传。

## 后台队列与后端流水线加固

- **`FigureJob` 队列与接口**：新增 SQLite 锁冲突重试与 `reusing_active_ids` 缓存、`CLASSIFY_BIND` 优先消费、租约超时/额度耗尽全量清理待处理标记，并修复 `cancel-figure-job` 后被 `question.save()` 覆盖的问题；`paper_detail` ETag 签名改为 O(1) 聚合查询。
- **管线与网络健壮性**：`parse_mode="mineru"` 正确透传看图授权并持久化 `figure_layout` / `figures_handwritten`；`compute_deferred_figure_binding()` 按题卡页码过滤版面块；`_set_split_range()` 改用行锁原子更新；`readers._post()` 支持对 `ChunkedEncodingError` / `ContentDecodingError` 自动重试；`run_worker` 为后台配图通道添加低优先级租约与配置锁隔离。

## 前端录题与 Eagle 工作台修复

- **录题交互**：编辑文字期间完成的后台配图会在保存/退出编辑后自动刷新显示；对折叠卡按 `E` 或从原卷对照编辑改为同步展开，不再受分批渲染时序影响；原卷分屏画布同页切卡复用 `<img>` 避免闪烁；修复 404 停轮询、快速切卷防串台与全局粘贴弹窗冲突。
- **Eagle 题库**：修复教材章节/小节在侧栏初次仅加载 1 道题的问题，点击或展开时按需补全整本教材并正确更新目录计数。

## 验证

- 前端 `npm run lint`（ESLint）与 `node --test frontend/test_*.js` **760 项**全部通过（含新增的 `frontend/test_intake_audit_fixes.js` 与 `frontend/test_eagle_book_section_load.js`）。
- 后端 `core.test_figure_jobs`、`core.test_figure_ink_classification`、`core.test_photos`、`core.test_local_intake`、`core.test_mineru_outage` 等全部回归通过，`ruff check` 与 `ruff format --check` 均通过。
