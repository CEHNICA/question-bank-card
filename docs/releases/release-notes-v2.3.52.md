# 题有据 2.3.52

**普通试卷先判断资料类型，再直接按题号切题、全量转可编辑文字；复杂教辅仍交给助手探查与切分。OneNote 答题页新增「复制题目 ID」，不用切回题库就能把短码发给 AI。**

## 普通试卷：切完直接转文字，不再逐步问

- 软件先判断资料类型：`material_type=auto` 按页数区分试卷与教材；`structure.page_ranges`、`signals`、`suggested_scopes` 显示题号是否连续。题号重启进入 `needs_grouping`，讲义/知识点总结会被编号分类拒绝。
- 普通试卷默认使用 `tiyouju upload <文件> --parse-mode mineru --cut-only --wait`（MCP `upload_paper(parse_mode="mineru", cut_only=true, allow_cloud=true)`）。仍需使用者明确授权本次云解析；MinerU 切题模式不需要看图读题密钥。
- MinerU 扫完整卷后，软件按题号和版面一次切出全部原图题卡（`source_image` 黄卡，不自动打勾、不入库），随后普通试卷直接执行全量 `read-cuts --wait` 转成可编辑文字，不再逐题询问“要不要转文字”。
- `read-cuts --wait` 在部分题仍后台识读时可能提前返回 `ready`；转完后用 `tiyouju cards <试卷> --summary --json` 看 `source_image_mode=0` 确认全部完成。
- 助手只在异常信号时介入：题号重启、漏切、题数异常、跨页/配图疑点或使用者点名。复杂教辅、自动切题不对时仍走 `--scan-only` + `pages`/`blocks` + `cut` 的助手接管路线。

## 新增：确认资料结构后继续切题

- 新增 `tiyouju confirm-structure <试卷>` 与 MCP `confirm_paper_structure`，包装已有 `POST /api/papers/<id>/confirm-structure`。
- 任务因题号重启/疑似合订卷停在 `needs_grouping` 时，确认属于同一份资料即可按建议分组继续切题；重复题号仍分属不同题组。确实是多份资料时仍由使用者在软件里拆分。
- `wait` 的退出提示同步指向新命令。

## 复核数据更清楚

- `cards --json`（MCP `list_cards`）每道题增加 `flags`、`pages`（0 基原页码）、`cross_page`、`multi_region`、`regions`，便于只查跨页、跨栏、漏切与配图疑点。
- `papers` / `wait` / `cards` 的 `paper.notes` 带出试卷级切题提示：漏题号、题数少于页数、缺号被吞、云端未读出的页等。
- 修正 `figure_issues` 误报：只按 `figure_status` 统计，不再把“MinerU 切题原图卡”“已确认无图”等普通标记算成配图问题。

## OneNote：在答题页直接复制题目 ID

- 新建或追加的 OneNote 答题页，在「在题有据中打开此题」旁显示本题短码 `Q-xxxxxxxx` 与「复制题目 ID」链接。
- 点击后由 `tiyouju://copy/<题目 UUID>` 协议把短码直接写进 Windows 剪贴板；题有据会在前台提示已复制，回到 OneNote 直接粘贴给 AI Agent 即可。
- 已有页面不会自动改写；重新建页或追加练习区后即可获得该链接。题库右侧「基本信息 → 题目 ID」的复制入口保持不变。
- 选择题的公式选项按实际宽度估算列数：`\ln(...)` 这类四个选项会排成两列，不再把 `>0` 挤到第二行、和 C/D 对不齐。

## Skill 与说明同步

- `skills/tiyouju/references/intake-review.md`：普通试卷与复杂教辅分流、全量转文字、异常复核、看图审核边界。
- `skills/tiyouju/references/commands.md`：新命令、新字段、`read-cuts` 完成判定。
- `skills/tiyouju/references/book-structure.md`：继续负责复杂教材/教辅的助手接管路线。
- MCP 说明与工具注册同步更新。

## 验证

- `core` 后端全量测试通过；`core.test_agent_cutting`、`core.test_grouping_lifecycle`、`core.test_cut_image_library_flow`、`core.test_cut_reconciliation` 覆盖确认结构、`cut_only`、切图入库与重切保护。
- ruff 检查通过。
- 真实扫描卷验证：4 页合订版式按题号切出 25 道题并全量转文字；原卷裁片可逐题查看。

仅 Windows 安装包，未签名；提供安装包与 SHA-256 校验清单。
