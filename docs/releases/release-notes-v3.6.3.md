# 题有据 3.6.3

本次版本在原卷选配图菜单新增「解析」选项（快捷键 `P`），并合入 AI 助手 CLI / MCP 协同三批能力升级（P0 / P1 / P2），覆盖工具分层、原子化换图排版、批量修改草稿题、仅收档模式、清稿图暂存审阅与资料级交接单。

## 选配图新增「解析」选项（#116）

- **选配图菜单新增「解析」按钮（快捷键 `P`）**：将无锚点的配图直接标记为 `slot: "stem", anchor_host: "analysis"`，画布短标显示「解」、完整标签显示「解析」，仅跟随解析展示而不出现在题干中。
- **全链路保留与清除**：后端保存与 `_content_figure` 落盘保留无锚点的 `anchor_host: "analysis"`；前端重开选图弹窗与题卡上传合并 `prevDraft` 同步保留该标记，切回题干或选项时正确清除。
- **修复**：修正原补丁 `isAnalysis` 声明顺序导致的 TDZ `ReferenceError`，同步更新 `frontend/test_interaction_round4.js` 中 `SLOT_KEYS` 断言。

## AI 助手 CLI / MCP 工具分层与诊断（#115，P0）

- `tiyouju mcp` 新增 `--profile core|full` 工具清单分层，`tools/call` 保持向后兼容。
- 换图支持原子化同时更新版式字段（宽度、排法、图题、对齐等）。
- `wait_for` 增加停滞与剩余题数诊断字段，方便助手与用户判断等待状态。

## 批量改草稿题、仅收档与软分卷边界（#117，P1）

- **批量改草稿题**：CLI 新增 `batch-fix`、MCP 新增 `batch_fix_cards`（单次最多 500 条），逐条独立执行并汇总成功 / 失败明细；严格拒绝修改已入库题。
- **仅收档模式**：`upload` 新增 `--archive-only` / `archive_only`，跳过切题与识读队列，原卷立即就绪供浏览和按需抽题。
- **软分卷边界**：`backend/core/intake.py` 在检测到多套题边界时保留 `suggested_scopes`，供界面与外部助手复用。
- 精简更新 `skills/tiyouju/references/commands.md` 与 `intake-review.md`。

## 草稿图题对称、清稿图暂存审阅与资料级交接单（#118，P2）

- **草稿图题对称支持**：草稿配图版式补丁补齐 `caption` 字段，与入库题版式接口保持对称。
- **清稿图暂存审阅**：新增 `stage-figure`（CLI）/ `stage_figure_restoration`（MCP）及工作台暂存审阅接口，老师并排对照并采纳前绝不改动草稿或入库题面。
- **资料级交接单**：新增 `handoff`（CLI）/ `material_handoff`（MCP）与 `api/library/assistant/handoff`，汇总待审草稿、存疑项、暂存清稿图与提案状态。

## 测试与工程质量

- 新增后端测试：`test_mcp_p0_ergonomics.py`、`test_mcp_p1_batch_and_archive.py`、`test_mcp_p2_handoff_and_staging.py`。
- 四个合并 PR（#115 / #116 / #117 / #118）均已通过 GitHub Actions 全量 CI 门禁（`ruff` / `ruff format` / `eslint` / `mypy` / `tsc` / 桌面外壳单测 / 后端全量测试 / 前端全量测试 / `community-checks`）。
