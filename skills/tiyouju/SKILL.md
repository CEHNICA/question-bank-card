---
name: tiyouju
description: 安装和操作题有据 Windows 本机软件，把数学试卷、题目整理成可追溯题库。用于安装升级、处理试卷、核对题卡、整理题库，以及在关联 OneNote 写入和排版解答、批改手写步骤；显式要求审代码或介绍项目时先按该要求工作。Use this skill when 用户提到 题有据、题库、题卡、录题、豆包多题截图、多题截图、配图清稿、组卷导出、题面公式、LaTeX 渲染、公式没排出来、方程组写成 LaTeX、视频找题、从课程视频找题、这题在第几秒、题目定位、OneNote 批改。
---

## 按任务读取

用 `tiyouju skill --topic start` 或 MCP `skill_guide` 获取本页，`tiyouju skill --help` 查全部主题。一次只读需要的指南：`connect`（接入与故障）、`fast`（大卷整页快录）、`multiquestion`（豆包多题截图）、`intake`（录题）、`question`（逐题核对）、`figures`（配图清稿）、`export`（端到端成卷）、`library`（题库整理）、`onenote-review`（批改）。不传 CLI 主题返回核心手册全文。

## 先匹配本机版本

- 联机操作优先用已连接的 MCP 或本机 CLI。遇到版本差异、工具缺失或接手新环境，先跑 `tiyouju capabilities --json`（MCP `capabilities`），不要用发布号推断插件版本；主程序未启动可加 `--offline`。按关键词查命令可用 `--query`。
- 诊断平板连接用 `tiyouju lan-status --json`（`lan_status`）。配对码、二维码、设备令牌留在电脑设置页；用户明确要求共享后才能开启，白板手写单独授权。
- 白板以先独立思考、沿原思路核对为默认，明确要求时再给完整解法。旧记录备份、私念导入和 Codex 讲解见 [助手操作](references/assistant-operations.md)，不得擅自读取、导出或上传私人档案。

## 收到题号时

- 问题意、提示、解法或选项时，用 `tiyouju locate <题号> --json`（MCP `locate_question`）读题干和选项；依赖配图时查看返回原图。
- 问“看看我做得怎么样”时，优先用项目约定的只读笔记命令；其他项目用 `tiyouju onenote read <题号> --json`（MCP `read_onenote_note`）。直接看原图指出具体哪一步成立或有误，符号难辨先放大，只在用户要求写回时追加评语或解答。失败或需写回时查 [OneNote 专项指南](references/onenote-review/SKILL.md)。

## 其他任务按需查阅

- **安装与接入**：升级、权限与命令选择见 [助手操作](references/assistant-operations.md)；安装收尾见 [安装设置](references/install-finish.md)。
- **录题、审核与已入库修改**：见 [录题与审核](references/intake-review.md) 与 [逐题工作流](references/question-workflow.md)。收到资料先静默查 `status`，**默认省软件看图 API 额度**：① 常规 ≤8 页且当前助手能看图，或复杂教辅 / 0 软件密钥 → 助手看图直录（`upload --parse-mode manual` 或免费 MinerU `--scan-only --wait` → `pages --grid` → `cut --snap-blocks`）；② 大卷 >8 页、不能看图或指定后台跑 → `fast-intake --allow-cloud`（见 [快速录卷](references/fast-intake.md)）。核对后可直接 `approve` / `publish` 入库（如实记录 AI 来源）。已入库题可直接 `edit-library` 生效，或 `propose` + `workbench --accept/--reject` 发布（现行 Eagle 无「助手工作台」入口）；也支持撤回、回收站、恢复和永久删除（永久删除须确认）。云识读按该次授权执行。
- **豆包手机版「多题」截图（半透明亮框 + 圆形数字标）**：按 [豆包多题截图](references/doubao-multiquestion.md)（`--topic multiquestion`）逐块直录——过滤技巧点拨等讲解块、优先用未标注原图、圆标遮挡不猜、勿整页跑 `fast-intake`，**含线稿配图且具备修图通道时默认自动清稿并挂入题卡（附左右对照图），无需用户提醒**。配套脚本 `scripts/doubao_multiquestion_cards.py` 输出裁剪与 0–1000 切题坐标。
- **配图自动清稿与脏图判定**：统一按 [配图清稿](references/figure-restoration.md)（`--topic figures`）执行。只清几何/函数等线稿配图，**文字公式裁片不做 AI 清稿**；豆包多题与常规拍照/截图新录题只要含线稿配图且当前助手具备修图通道即**默认自动清稿**（无需前置追问），自检通过后直接挂入本次新录题卡并附 `figure_compare.py` 对照图（原卷原图只读保留，存疑留原图提醒）；旧题库批量换图仍先预览（`figures-apply`）确认后再写回。
- **端到端成卷导出**：拍照 → 清稿 → 入库 → 组卷 → 直接导出 PDF/Word 见 [豆包成卷流程](references/paper-export.md)（`--topic export`），用 `tiyouju export`（MCP `export_paper`）服务端自动排公式，无需让用户打开软件点导出。
- **快速整页直出**：大卷或后台全自动流水线（块引导单遍 + 黄卡局部重读）见 [快速录卷](references/fast-intake.md)（`--topic fast`）。
- **题面公式**：板书还原成 LaTeX（方程组 `cases`、矩阵、分式根式上下标）见 [题面公式](references/latex-math.md)，落库前跑 `scripts\check_latex_stem.py`。
- **课程视频找题**：定位秒数与录题见 [课程视频找题](references/video-question-mining.md)。
- **教辅与题库**：教辅结构提取见 [教辅结构](references/book-structure.md)；目录整理、查重、组卷与备份见 [题库操作](references/library-operations.md)；全部参数与 MCP 工具见 [命令手册](references/commands.md)。
