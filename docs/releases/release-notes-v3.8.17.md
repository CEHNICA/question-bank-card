# 题有据 3.8.17

> 本次完成 **公式乱码修复与体检（#153）**、**反馈箱层级与批注修复（#136）**、**白板与伴学体验升级（#154–#157、#124）**、**更新与迁移自动备份瘦身（PR #142）**、**`#143–#152` 修复合集（PR #166）**、**CLI / MCP 模块化与 `compact` 档位（PR #163、#164）**，以及 **Skill 公式规范与课程视频找题脚本并入（PR #165）**。

## 公式乱码修复与体检（#153，PR #167）

- **根治数学环境内 Unicode 符号嵌套 `$` 报错**：修复 `frontend/eagle/workbench.js` 的 `normalizeMathUnicodeIn` 在 `$...$` / `$$...$$` / `\(...\)` / `\[...\]` 内二次包 `$` 导致公式回退成红色源码的问题；改为数学环境外包 `$`、环境内直接替换为 LaTeX 命令（字母前自动补空格）。`frontend/qb-render.js` 的 `renderLatex` 同步在进 KaTeX 前归一化公式内裸 Unicode 符号。
- **新增公式与乱码体检模块**：新增纯 Python 模块 `backend/core/formula_lint.py`（检测显示公式内嵌 `$`、`\text{}` 未转义特殊字符、未配对 `$` / `\begin-\end`、公式内裸 Unicode 符号、带竖线 `\begin{array}` 表格、U+FFFD / 控制 / 零宽 / 常见乱码串、空题干 / 空答案，并提供简单边框 `array` 转 Markdown 管道表工具）。`library_question_editor` 保存后非阻断返回 `formula_warnings`（无警告时不改变原有响应结构）。

## 反馈箱层级与批注体验（#136，PR #167）

- **修复标注画布与提示浮层被 Eagle 弹窗遮挡**：抬高 `.tug-fb-toast`（`20010`）、`.tug-fb-reminder`（`20020`）、`.tug-fb-modal-backdrop`（`20050`）、`.tug-fb-flash`（`20090`）层级。
- **防穿透与顺畅批注**：标注弹窗 `Esc` 改为 capture 阶段拦截并阻止冒泡，优先关闭批注输入框再关闭弹窗；画框松手（≥12px）后在框旁弹出可选文字说明浮层（可留空、`Enter` 确认绘编号角标并汇总至 `caption`、`Esc` 仅关输入框）；图片加载完成前禁交互、`window blur` 兜底收尾拖拽、`caption` 350ms 防抖保存并在发送/导出前 flush。保留「仅设置 → 反馈」入口与默认 `Alt+Shift+F`。

## 白板与伴学体验升级（#154–#157、#124，PR #167）

- **`pen` / `mouse` 输入模式区分（#154）**：维护 `state.inputMode` 与 `data-input-mode`，手写笔悬停独立图片不再弹出 `.is-subtle` 虚线框，切到 `pen` 立即收起纯悬停框。
- **端点吸附合并共享顶点（#155）**：直线/箭头端点靠近时自动合并为共享节点并闪轻提示圆环，拖动共享顶点联动更新所有关联线段（单步可撤销）；显式点选出现双环高亮与 `[分解]` 胶囊，分解时各退让 5px 并附 5 秒防回粘冷却。
- **暖灰纸感主题与动态笔尖光标（#156）**：切至 `#F7F6F2` 暖灰纸感底与中性石墨灰壳层；接入钢笔、毛笔、铅笔、荧光笔、橡皮 5 枚 24×24 动态墨色 SVG 笔尖光标，落笔时隐去；默认收起右上角常驻 `#wbCurrentPenPill`。
- **统一工具栏 SVG 规范（#157）**：工具栏图标统一为 `viewBox="0 0 24 24"`、`stroke-width="1.75"` 圆角线框，消除 `pen-1` 与 `pen-3` 重复图标，5 支画笔互不重复且保留 `1/2/3/4/5` 与 `X / Shift+X` 快捷键兼容。
- **伴学聊天引用追问（#124）**：消息卡片增加「引用」按钮，输入框上方新增 `#wbAskQuote` 预览条（支持 `×` 与 `Esc` 清除），用户气泡渲染可点击定位并高亮原回复的引用块，`backend/core/library_whiteboard.py` 透传截断后的 `quoted_tip_id` / `quoted_text`（闭源伴学引擎提示词需另行对接读取）。

## 更新与迁移自动备份瘦身（PR #142）

- **统一共用保留上限**：应用内更新前备份（`before-update-*`）与启动迁移前备份（`pre-migrate-*`）合并共用上限，默认最多保留 **2 份**，启动时自动收敛旧版本遗留副本，不触碰手动快照。
- **不重复拍两份与磁盘空间保护**：更新安装后 30 分钟内启动迁移直接复用刚拍的更新前备份；备份前按「数据库 + WAL 的 2 倍 + 64 MB 余量」校验可用空间，迁移备份经 `PRAGMA quick_check` 校验后原子替换，失败无半成品残留。
- **设置页可见可清**：更新备份阶段文案显示数据库大小；「设置 → 数据备份与迁移 → 更新与迁移备份」展示份数、上限、总占用、当前数据库大小与每份时间，超过 1 份时可一键「清理旧备份（保留最新 1 份）」。新增 `GET /api/backup/upgrade-backups` 与 `POST /api/backup/upgrade-backups/clean`。

## 修复与增强合集 `#143–#152`（PR #166）

- 保留 MinerU 识别结果中的 HTML/LaTeX 表格；提升大卷 `cut` 上限并补超时防重，兼容 32 位无横线 hex ID。
- 助手提案接口支持按题过滤，并补齐锚点回填接口。
- 社区题包支持原地替换，保留原包 ID、下载量、收藏与评论。

## AI 助手（Skill / CLI / MCP）升级

- **CLI / MCP 模块化拆分（PR #163）**：原 `tiyouju/commands.py` 与 `tiyouju/mcp.py` 拆分为 `tiyouju/commands/` 与 `tiyouju/mcp/` 子包，命令与工具行为保持兼容。
- **MCP `compact` 精简档位（PR #164）**：新增 88→30 工具聚合档位，降低助手上下文占用；默认档位平滑过渡并兼容旧工具名与反查。
- **完整题库操作权限与防漂移（PR #159–#162）**：开放助手直接修改已入库题（`edit-library` / `edit_library_question`）、处理含题面提案并默认直接发布生效、撤回/恢复/需确认永久删除（如实记录 AI 来源；现行 Eagle 界面无旧「助手工作台」入口）；写操作支持显式 `--dry-run` 预览，补齐文档与 CLI 一致性回归。
- **Skill 并入公式规范与视频找题脚本（PR #165）**：新增 `references/latex-math.md`、`references/video-question-mining.md` 及 8 个脚本，补齐 `packaging/skill_resources.py` 打包白名单（共 29 个文件）。升级后已安装旧版 `tiyouju` 技能的用户建议刷新本地技能目录。

## 验证

- **PR #167（`43c0d911`，`#153`/`#136`/`#154`–`#157`/`#124`）完整 GitHub CI（run `51803448237`）全绿**：`checks`（`ruff check`、`ruff format`、`eslint`、`mypy`、`tsc`、`Test desktop launcher`、`Test backend`、`Test frontend`、`Test website`）与 `community-checks`（`typecheck`、`test`、`build`）全部通过。
- **PR #142（`4d291f45`）完整 GitHub CI（run `51800049157`）及合入 `main` 后 CI（run `51801649813`）均全绿**。
- **本机专项核验**：`ruff check` / `ruff format --check`（622 文件）/ `mypy`（132 文件）/ `eslint` / `tsc` 全过；`node --test frontend/test_*.js` **1075 / 1075 通过**；根目录打包与启动单测 **111 / 111 通过**；CLI / MCP / 助手 / 锚点回归 **212 / 212 通过**；`#143–#152` 与题库编辑 **31 / 31 通过**；官网 **19 / 19 通过**；社区 `typecheck` / `test` / `build` 全过；`tiyouju-skill.zip` 白名单 **29 个文件，缺失 0 项**。
- 推送 `v3.8.17` Tag 后，发版流水线将在构建安装版、便携版与 `tiyouju-skill.zip` 前再次执行完整自动化门禁。
