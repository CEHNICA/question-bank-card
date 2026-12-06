# 题有据 3.2.2

本版是面向用户的**完整发布版**（合并未发布标签 `v3.2.1` 的全部修复与 `3.2.2` 追加加固），重点解决手机截图原图区域未收窄、暗色播放器/相册黑边误进配图、`FigureJob` 后台队列竞态与额外查询、Eagle 教材小节侧栏计数异常，以及全仓发布门禁问题。

## 手机截图与配图过滤修复

- **真实像素判小截图**：`intake.is_small_screenshot()` 改为读取真实图片像素尺寸（不再按 72dpi PDF point 误算），避免高分辨率竖屏手机截图被误判为小截图。
- **暗色 UI / 黑边三层拦截**：新增 `imaging.is_dark_ui_box()` 识别手机相册黑边与暗色工具栏，并在墨迹分类提示词与解析器中新增 `非配图`（`non_figure`）判定，同时在 `mode="mineru"` 单图兜底路径（`_single_image_fallback_item`）同步过滤暗色 UI 框与顶部状态栏噪声文字；已过滤候选仍可在「已自动过滤候选」折叠面板中一键恢复。
- **左侧原图收窄与补图不丢改字**：`MINERU_FOLLOWUP` / `_attach_parallel_blocks()` 在挂载有效配图时自动将 `single_image` 的左侧 `regions` 收窄到题干与配图区域；教师先改好的题干/选项不会阻止后台补图，也绝不会被覆盖。
- **复用在途 MinerU**：`attach_parallel_figures()` 在异步队列模式下直接登记并复用已在跑的 `_MineruAhead` 结果，不再取消后重新上传。

## 后台队列与后端流水线加固

- **`FigureJob` 查询与队列优化**：`has_active_job()` 与 `figure_job_blocks_approval()` 优先命中单次请求的活动任务集合缓存，消除题卷详情页 N+1 查询；保留 SQLite 锁冲突重试、`CLASSIFY_BIND` 优先消费、租约超时/额度耗尽全量清理与 `paper_detail` ETag O(1) 聚合。
- **管线与网络健壮性**：`parse_mode="mineru"` 正确透传看图授权并持久化 `figure_layout` / `figures_handwritten`；长卷分块超时心跳不再被节流吞掉；修复 `backend/core/pipeline.py` 与 `backend/core/library_onenote.py` 的全部类型标注问题，`mypy` 96 个文件零错误。
- **其余管线改进**：`compute_deferred_figure_binding()` 按题卡页码过滤版面块；`_set_split_range()` 改用行锁原子更新；`readers._post()` 支持对 `ChunkedEncodingError` / `ContentDecodingError` 自动重试；`run_worker` 为后台配图通道添加低优先级租约与配置锁隔离。

## 前端录题与 Eagle 工作台修复

- **录题交互**：编辑文字期间完成的后台配图会在保存/退出编辑后自动刷新显示；对折叠卡按 `E` 或从原卷对照编辑改为同步展开；原卷分屏画布同页切卡复用 `<img>` 避免闪烁；修复 404 停轮询、快速切卷防串台与全局粘贴弹窗冲突。
- **Eagle 题库**：修复教材章节/小节在侧栏初次仅加载 1 道题的问题，点击或展开时按需补全整本教材并正确更新目录计数。

## 验证

- **代码格式与静态检查**：`ruff check backend tools`、`ruff format --check backend tools`、`npm run lint` 与 `mypy --config-file pyproject.toml backend/core` 全部 0 错误。
- **后端测试**：`backend/manage.py test core`（含 `QB_EXPORT_BROWSER_TEST=1`）**3,402 项**全部通过；桌面端与打包签名 `unittest` **202 项**全部通过。
- **前端与周边**：`node --test frontend/test_*.js` **760 项**、`node --test website/test_*.mjs` **7 项**、`community` 类型检查/测试 **54 项**与构建全部通过。
