## 整理题库文件夹（要点）

题面文字和答案可直接用 `tiyouju edit-library`（MCP `edit_library_question`）修改并生成新版本，也可选用 `propose` 提案后 `workbench --accept` 处理；**文件夹归档、排序、资料名/类型、教材章节目录与标签个人分组**属于组织结构，可通过 `tiyouju folders`（或对应 MCP 工具）**直接生效并支持撤销**，且会自动与题库工作台网页双向同步：

- **我的文件夹与大一统自由树**：`tiyouju folders list` 查看全树；`create` / `rename` / `move` / `delete` / `add` / `remove` / `sort` / `reorder` 建夹建子夹（最多 **8 层**）、移动文件夹或把 `paper:<id>` / `book:<id>` 资料夹自由归类到任意主题夹或根目录、手动排同级先后顺序（`manual`）。
- **文件夹并集 / 交集**：`tiyouju folders merge <来源> --into <目标>` 把来源并入目标（保留目标名称与位置，题目去重，可撤销）；`tiyouju folders intersect <来源> <目标> [--name 名称]` 新建包含两夹共同题目的同级文件夹，不改动原文件夹。对应前端拖拽文件夹行内三态：左「放入」/ 中「∩ 交集」/ 右「∪ 并集」。
- **删除资料文件夹不连带删题**：`tiyouju folders delete-doc <paper>` 默认只归档资料文件夹、保留其中全部题目；只有显式加 `--delete-questions` 才会把该资料下已发布题目一并移入回收站。
- **书本纯数据驱动目录与整树原子提交**：`tiyouju folders apply-tree --file tree.json [--root book:<id>] [--dry-run]` 一次性原子提交整本书或多级专题目录树（支持空目录、树内挂载资料、稳定 ID 复用、可选 `--sync-sections` 同步 `section` 且不改题面版本），并默认开启该书的纯数据驱动自定义目录接管（可用 `tiyouju folders custom-tree <paper> on|off` 单独切换）；整批提交支持单步 `tiyouju folders undo` 撤销。
- **教材章节/小节目录**：未入库题卡可用 `tiyouju fix <paper> <n> --section "..."`；已入库教材可用 `tiyouju folders set-section` 批量按章节规整，不改动题干或审核状态。
- **试卷/教材夹**：`tiyouju folders paper <paper> [--name 新名称] [--type exam|book]` 重命名或切换「试卷 ↔ 教材」。
- **标签个人分组**：`tiyouju folders tag-group <list|create|rename|delete|add-tags|remove-tags|set-tags|undo>` 整理个人分组及组内标签，不改变知识点上下级。
- **撤销**：`tiyouju folders undo` 撤销最近一次文件夹或章节整理；`tiyouju folders tag-group undo` 撤销个人分组改动。

完整命令与示例见 [references/commands.md](commands.md#整理题库文件夹--完整命令与示例)。

## 和 AI 共研题目、统计查重、组卷与复盘 OneNote 笔记

用户可以通过 CLI 或 MCP 直接让当前助手配合查题、讨论、总结规律、防撞车组卷与复盘手写笔记：

1. **全景统计与单题共研**：`tiyouju stats [--paper <p>]`（MCP `library_stats`）统计全库或单份资料的题型/审核/答案/OneNote 分布；未入库题用 `tiyouju show <paper> <card>`（MCP `show_card`）；已入库题支持直接粘贴 `Q-xxxxxxxx` 短码、UUID 或定位文本，用 `tiyouju locate <ref>`（MCP `locate_question`）秒查题干与原卷图，或用 `tiyouju detail <ref>`（MCP `get_question_detail`）一次查看版本历史、一题多源证据、已保存答案解析与原卷图。
2. **直读题库、标签树与防撞车选题**：结合 `tiyouju papers`（`list_papers`）、`tiyouju cards [--summary]`（`list_cards`）、`tiyouju tags`（`list_tags` 只读查看标签目录）、`tiyouju library --paper <p> --type <t> --sort ... --offset ... --exclude-used-days <d> --has-analysis --untagged`（MCP `search_library`）以及 `tiyouju usage`（`list_exam_usage` 查看近期用题记录），批量分析试卷命题特点并筛选不撞车的好题。
3. **重题只读扫描与变式题组**：用 `tiyouju dedup scan`（MCP `scan_duplicates`）只读发现相似/重复题簇与变式建议（**绝不自动合并或删题**），并用 `tiyouju variants bind/unbind`（`bind_variants`/`unbind_variant`）管理可互换变式题组。
4. **智慧组卷草稿、直接导出与备份**：用 `tiyouju drafts list|show|create|update`（MCP `list_drafts`/`get_draft`/`save_draft`）把选好的题目列表（支持 `Q-xxxxxxxx`）和 A4/A3 双栏排版参数直接保存成组卷草稿（**绝不删除已有草稿**）；随后直接用 `tiyouju export --draft <草稿ID> --formats pdf docx --out <目录>`（MCP `export_paper`）导出成卷——服务端自动排版公式，不需要打开预览或让用户自己去软件点导出，`--formats split` 出题目卷+答案卷 ZIP；也可用 `--questions Q-… --title …` 不建草稿直接导出。完整流程见 [豆包端到端成卷](paper-export.md)。用 `tiyouju backup`（`create_backup`）按需备份。
5. **OneNote 深度协同**：运行 `tiyouju onenote list [--paper <p>] [--q 关键词]`（`list_onenote_notes`）查看关联笔记，再用 `tiyouju onenote read <ref>`（`read_onenote_note`）只读提取文字块与手写墨迹截图。用户要求在本题笔记写评语、提示、讲解或解答时，按 [步骤批改技能](onenote-review/SKILL.md) 调用 `eli5` 拟稿，再追加独立区域，保留原手写及题目关联；不替换已有内容。需要当场书写时可用 `tiyouju onenote open <ref>`，尚未关联的题目可用 `tiyouju onenote create <ref>` 建立答题页。

## 录题阶段配图排版闭环（未入库题卡）

在提交审核/入库前，助手可通过同一套版式参数把整卷配图直接排到位（**只调版式元数据，不改题干文字，不重置原审核状态；已入库题受保护禁止直接改排**）：

1. **挂图并定版**：`tiyouju figures <paper> <card> --use 1 --width 1=62mm --mode 1=wrap --align 1=right --after 1="题干锚点句" --number 1=图1`（MCP：`set_figures`）。需要一次提交整卷时用 `--from-file layout.json`（或 MCP `items`），单条错误不影响其余条目，且支持 `tiyouju layout undo <paper>` 整批撤销。
2. **读回核实**：多轮调版前先调 `tiyouju figure-layout <paper> <card>`（别名 `figure_layout`；MCP：`get_figure_layout`）获取当前每张图的 `width_mm`、`mode`、`align`、`anchor` 与可用锚点候选，避免盲写覆盖。
3. **排版自检与回调**：调 `tiyouju layout-check <paper> [--cards 1,2,3] [--paper a4|a3] [--columns 1|2]`（别名 `layout_check`；MCP：`check_layout`）检查是否触发环绕降级（占栏宽 > 58%、剩余文字 < 40mm 或图高 > 140mm）、跨页风险或 A3 双栏跨栏冲突；若 `issues_count > 0`，按返回的 `suggestion` 缩小宽度或改为 `mode=block` 后复检至 `ok=true`，再提交审核。

完整参数与 JSON 示例见 [references/commands.md](commands.md#配图版式与排版自检闭环录题--挂图定版--自检--回调--提交)。

## 按文件夹找题与批量处理配图（已入库题）

- 用 `tiyouju library --folder "<文件夹名称或ID>"`（也支持 `paper:<id>`/`book:<id>`）按题库文件夹筛选；返回每条带 `figure_count`，没有配图的题一目了然。
- 要给一个文件夹（或一道 `Q-xxxxxxxx` 题）批量清稿并替换配图：`tiyouju figures-export --folder "<文件夹>" --out <目录>` → 外部 Agent 处理 `原图/` 并保存到 `清稿/` → `figure_compare.py batch` 出对照 → 先 `tiyouju figures-apply --manifest <目录>/manifest.json` 预览，用户确认后再加 `--apply` 写回（每题生成新版本，保留旧版本与原版式）。完整流程见 [配图清稿](figure-restoration.md#批量处理一个文件夹或一道题豆包等-agent-推荐)。MCP 用 `export_question_figures` / `apply_question_figures`。
