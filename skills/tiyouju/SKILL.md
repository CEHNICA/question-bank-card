---
name: tiyouju
description: 安装和操作题有据 Windows 本机软件，把数学试卷、题目整理成可追溯题库。用于安装升级、处理试卷、核对题卡、整理题库，以及在关联 OneNote 写入和排版解答、批改手写步骤；显式要求审代码或介绍项目时先按该要求工作。Use this skill when 用户提到 题有据、题库、题卡、录题、题面公式、LaTeX 渲染、公式没排出来、方程组写成 LaTeX、视频找题、从课程视频找题、这题在第几秒、题目定位、OneNote 批改。
---

## 收到题号时

- 问题意、提示、解法或选项时，用 `tiyouju locate <题号> --json`（MCP `locate_question`）读取题库题干和选项。题面依赖配图时查看返回的原图。
- 问“看看我做得怎么样”时，优先使用项目约定的只读笔记命令。其他项目用 `tiyouju onenote read <题号> --json`（MCP `read_onenote_note`）取得题面和关联笔记。旧版返回的题干缺失或截断时，再用 `locate` 补全。只发题号时沿用当前项目和对话的约定。
- 直接查看笔记原图，指出具体哪一步成立或有误。符号难辨时先放大该行，仍有疑问才按项目配置调用 OCR，并对照原图。只在用户要求写回时追加评语或解答。
- 已经看到题面和手写步骤就开始批改。读取笔记失败、指定练习页或需要写回时，再查 [OneNote 专项指南](references/onenote-review/SKILL.md)。

## 其他任务按需查阅

- 安装升级、助手接入、权限和命令选择见 [助手操作](references/assistant-operations.md)。安装收尾见 [安装设置](references/install-finish.md)。
- 导入试卷、切题、补图、标签和答案见 [录题与审核](references/intake-review.md) 和 [逐题工作流](references/question-workflow.md)。已入库题的修改先交提案，由用户采纳。云识读按该次资料的上传授权执行。
- 题面里的公式要按板书还原成 LaTeX（方程组用 `cases`、矩阵用矩阵环境、分式根式上下标照抄结构）时，见 [题面公式](references/latex-math.md)；落库前跑 `scripts\check_latex_stem.py` 校验。用户说「公式没排出来」「题面公式」也按该页处理。
- 要从课程视频里挑题、定位题目出现的秒数、录某一集时，见 [课程视频找题](references/video-question-mining.md)（五步法 + `scripts\` 下的找题脚本）。
- 外部助手接管与教辅结构提取见 [教辅结构](references/book-structure.md)。
- 目录整理、统计查重、组卷和备份见 [题库操作](references/library-operations.md)。参数与 MCP 工具见 [命令手册](references/commands.md)。
