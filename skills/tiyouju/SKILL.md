---
name: tiyouju
description: 安装和操作题有据 Windows 本机软件，把数学试卷、题目整理成可追溯题库。用于安装升级、处理试卷、核对题卡、整理题库，以及在关联 OneNote 写入和排版解答、批改手写步骤；显式要求审代码或介绍项目时先按该要求工作。Use this skill when 用户提到 题有据、题库、题卡、录题、题面公式、LaTeX 渲染、公式没排出来、方程组写成 LaTeX、视频找题、从课程视频找题、这题在第几秒、题目定位、OneNote 批改。
---

## 按任务读取

用 `tiyouju skill --topic start` 或 MCP `skill_guide` 获取本页。输入 `tiyouju skill --help` 查看本机主题。一次只读需要的指南，例如接入与故障用 `connect`，整卷快录用 `fast`，豆包手机版「多题」截图用 `multiquestion`，录题用 `intake`，整理题库用 `library`，单题处理用 `question`，批改用 `onenote-review`。不传 CLI 主题仍可获取完整手册。

## 先匹配本机版本

- 联机操作优先使用已连接的 MCP 或本机 CLI。遇到版本差异、工具缺失或接手新环境，先跑 `tiyouju capabilities --json`，或调用 MCP `capabilities`。不要用发布号推断插件版本。主程序未启动可用 `--offline` 仅查看命令。
- 按任务搜索，例如 `tiyouju capabilities --query 局域网 --json`。MCP 用 `capabilities` 的 `query` 按关键词查当前档位命令与参数。
- 诊断平板连接用 `tiyouju lan-status --json` 或 `lan_status`。配对码、二维码、设备令牌留在电脑设置页。用户明确要求共享后才能开启。白板手写单独授权。
- 白板以先独立思考、沿原思路核对为默认。明确要求时再给完整解法。旧记录备份、私念导入和 Codex 讲解见[助手操作](references/assistant-operations.md)，不得擅自读取、导出或上传私人档案。

## 收到题号时

- 问题意、提示、解法或选项时，用 `tiyouju locate <题号> --json`（MCP `locate_question`）读取题库题干和选项。题面依赖配图时查看返回的原图。
- 问“看看我做得怎么样”时，优先使用项目约定的只读笔记命令。其他项目用 `tiyouju onenote read <题号> --json`（MCP `read_onenote_note`）取得题面和关联笔记。只发题号时沿用当前项目和对话的约定。
- 直接查看笔记原图，指出具体哪一步成立或有误。符号难辨时先放大该行，仍有疑问才按项目配置调用 OCR，并对照原图。只在用户要求写回时追加评语或解答。
- 已经看到题面和手写步骤就开始批改。读取笔记失败、指定练习页或需要写回时，再查 [OneNote 专项指南](references/onenote-review/SKILL.md)。

## 其他任务按需查阅

- 安装升级、助手接入、权限和命令选择见 [助手操作](references/assistant-operations.md)。安装收尾见 [安装设置](references/install-finish.md)。
- 导入试卷、切题、补图、标签和答案见 [录题与审核](references/intake-review.md) 和 [逐题工作流](references/question-workflow.md)。**收到试卷照片/PDF 先静默查 `status`；录题前主动问一次是否清洗图片**（白底高清、去阴影/摩尔纹、去手写涂鸦等，**只清几何/函数曲线等线稿配图；文字公式裁片不做 AI 清稿**；豆包多题截图只裁聊天 UI、按亮块裁题，不 AI 擦除高亮框/圆标），用户同意才按 [配图清稿](references/figure-restoration.md) 清洗、原图保留、只清图不改题面公式，用户拒绝就直接按原图录、不再追问；**默认优先帮用户省软件里的看图 API 额度**：① **常规小卷（≤8 页）且当前助手（如豆包 / WorkBuddy）自身支持看图，或复杂教辅 / 0 软件密钥** → 默认优先由助手亲自看图直录：`upload --parse-mode manual`（若软件配了免费 MinerU 且获云授权，可传 `--parse-mode mineru --scan-only --wait` 只扫高精度块）→ `pages --grid`（+ 可选 `blocks`）亲自看图 → `cut --snap-blocks`（MCP `cut_questions(snap_blocks=true)`）一次落库题卡（跳过内置 OCR，0 软件看图 API 费，有版面块时纯本机对齐高精度题框与配图）；② **大卷（>8 页，防撑爆对话上下文）、纯文本客户端无法看图、或用户明确要求软件后台跑** → 改用 `tiyouju fast-intake <文件...> --allow-cloud --json`（MCP `fast_intake_paper(paths=[...], allow_cloud=true)`）调用软件已配好的看图模型整页直出，见 [快速录卷](references/fast-intake.md)。录卷工具先落待核对题卡，随后由助手核对并按需直接 `approve` / `publish` 入库（如实记录 AI 来源）。**已入库题的修改无需等人在旧页面点采纳**：助手可直接用 `edit-library`（MCP `edit_library_question`）改题面/选项/配图/答案解析并直接生成新版本生效，或用 `propose` 交提案后自己用 `workbench --accept/--reject` 直接发布生效；也支持撤回、回收站、恢复和永久删除（永久删除须确认）。现行 Eagle 界面没有「助手工作台」入口，提案在助手对话里用 `workbench` 处理；用户明确要求的清稿换图见配图清稿。云识读按该次资料的上传授权执行。
- **收到豆包手机版「多题」截图（半透明亮色圆角框 + 圆形数字标）**：按 [豆包多题截图](references/doubao-multiquestion.md) 逐块处理——亮块只是候选块，先过滤技巧点拨/规律总结/解析等讲解块，优先用未标注原图，数字圆标遮挡处不要猜；不要直接当普通整页跑 `fast-intake` / 自动切题。`scripts/doubao_multiquestion_cards.py` 可检测亮块并输出裁剪与 0–1000 切题坐标。
- 用户同意/要求清稿、白底高清化、去除手写涂鸦某张配图，或批量出「原图 / 清稿图」对照表，或让豆包等 Agent 批量处理一个题库文件夹或一道题的配图并替换时，见 [配图清稿](references/figure-restoration.md)：忠实复原不解题；模板自带**摆正纠偏**（照片斜拍也能把数学图拉正，斜二测立体图保持原斜视画法）；批量用 `figures-export` 导出 → Agent 处理并放进 `清稿/` → `figure_compare.py` 出对照 → 默认先 `figures-apply` 预览，用户确认后才加 `--apply` 写回题库（单题也可继续用 `figures --replace-figure`）。
- **豆包端到端成卷（拍照 → 清稿 → 入库 → 组卷 → 直接导出 PDF/Word，无需打开软件界面）：** 见 [豆包成卷流程](references/paper-export.md) 或直接 `tiyouju skill --topic export`。组卷后用 `tiyouju export --draft <草稿ID> --formats pdf docx --out <目录>`（MCP `export_paper`）直接导出；公式由服务端自动排版，`--formats split` 出题目卷+答案卷 ZIP，`--out` 可给目录或单个文件路径。不需要打开预览，也不要在回复里让用户「自己去软件点导出」。
- 快速结构化试卷（整页直出：块引导单遍 + 规则后处理 + 黄卡局部放大重读，4 页 19 题约 2–4 分钟，返回带疑点的待核对题卡）：见 [快速录卷](references/fast-intake.md)，或直接 `tiyouju skill --topic fast`（MCP `skill_guide(topic="fast")`）。
- 题面里的公式要按板书还原成 LaTeX（方程组用 `cases`、矩阵用矩阵环境、分式根式上下标照抄结构）时，见 [题面公式](references/latex-math.md)；落库前跑 `scripts\check_latex_stem.py` 校验。用户说「公式没排出来」「题面公式」也按该页处理。
- 要从课程视频里挑题、定位题目出现的秒数、录某一集时，见 [课程视频找题](references/video-question-mining.md)（六步法 + `scripts\` 下的找题脚本）。
- 外部助手接管与教辅结构提取见 [教辅结构](references/book-structure.md)。
- 目录整理、统计查重、组卷和备份见 [题库操作](references/library-operations.md)。参数与 MCP 工具见 [命令手册](references/commands.md)。
