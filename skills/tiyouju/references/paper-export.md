# 豆包端到端成卷：拍照 → 清稿 → 入库 → 组卷 → 导出 PDF / Word

这条流程的目标：老师把一张（或几张）试卷照片发给豆包，豆包调用题有据完成 **上传、切题、去手写/清配图、核对入库、组卷、导出**，最后把一份排版好的 PDF / Word 文件发回给老师。**不需要老师打开桌面端软件点任何按钮，也不需要额外付费工具。** 豆包每天赠送的额度足够处理一套试卷。

题有据只做本地真实数据：改题和换图默认保留历史版本与原卷证据；新录题的线稿配图在具备修图通道时**默认自动清稿**、自检通过后直接挂入题卡并随结果附左右对照图（存疑项留原图提醒；旧题库批量换图仍先确认）。**不要擅自永久删除题库题目、草稿或历史版本**（确需撤回或永久删除时，核对目标后使用 `withdraw` / `purge --confirm`）。

## 0. 先确认本机版本与连接

```powershell
tiyouju capabilities --json
```

MCP 客户端可先调 `capabilities`；`core` 档位已包含本流程需要的 `fast_intake_paper` / `upload_paper` / `wait_paper` / `list_cards` / `show_card` / `batch_fix_cards` / `set_figures` / `approve_cards` / `publish_paper` / `search_library` / `list_folders` / `manage_folder` / `save_draft` / `export_paper`。不要索取密钥或配对码；缺看图密钥请让用户在软件「设置 → API 配置」里填。云端识读（MinerU / 看图模型）必须先得到用户本次上传授权。

## 1. 录卷成卡：默认助手亲自看图（省软件额度），大卷改走 `fast-intake`

- **常规 ≤8 页试卷（默认首选，0 软件看图 API 费，用豆包每日赠送额度即可）**：
  1. 先把照片/PDF 传进题有据：`tiyouju upload <照片1> <照片2> ... --parse-mode manual --json`（纯本机零云上传；若 `status` 显示已配免费 MinerU 且获用户云授权，推荐加 `--parse-mode mineru --scan-only --allow-cloud --wait` 只扫高精度版面块）。
  2. 调 `tiyouju pages <paper> --pages 0-7 --grid --json`（MCP `get_paper_pages(grid=true)`）亲自看高清原页图（有块时可配合 `get_paper_blocks`）。
  3. 看完直接一次 `tiyouju cut <paper> --file cut.json --snap-blocks --json`（MCP `cut_questions(snap_blocks=true)`）把题干、选项、题型和大概范围批量落库为待核对黄卡；有 MinerU/本地块时 `snap_blocks=true` 会纯本机把粗框与配图吸附到高精度块上。
- **大卷（>8 页，防撑爆对话上下文）或用户明确要求软件后台跑**：改用软件内置看图模型整页直出：

```powershell
tiyouju fast-intake <照片1> <照片2> ... --allow-cloud --json
tiyouju fast-intake <试卷.pdf> --allow-cloud --json
```

- **先得到用户明确同意**把原卷交给软件配置的看图模型，才允许加 `--allow-cloud`（MCP `fast_intake_paper(paths=[...], allow_cloud=true)`）。它一次完成上传（`scan_only=1`）、`mode=fast` 整页直出、规则后处理、黄卡局部放大重读，并返回待核对题卡、`fast.flagged`、`fast.strategy`、`fast.reread`、`elapsed_seconds` 与调用统计（核对修正后由助手直接审核入库）。
- 模型必须支持看图并在软件里测试通过。`--parse-mode auto` 默认按 MinerU 可用状态选择 `mineru`/`native`；MinerU 不可用或想纯视觉时显式 `--parse-mode native`。PDF 也可以加 `--book` 走教材模式。
- 手机拍的试卷常见拍歪、透视、阴影、手写批注；先以待核对题卡为准，后续配图清稿会摆正。

## 2. 核对与改字（先读完，再一次改字）

按 [快速录卷](fast-intake.md) 核对，核心是少往返：

1. 先看 `fast-intake` 返回的 `fast.flagged` / `todo_numbers`，再用 `tiyouju cards <试卷> --filter todo --json`、`tiyouju pages <试卷> --grid` 或 `tiyouju show <试卷> 3 5 12 --out show`（MCP `list_cards` + `get_paper_pages` / `show_card`）对照原卷核对题面；只有 `flagged` 的题优先，其余也要抽查，不能只凭命令成功就通过。
2. `tiyouju batch-fix <试卷> --file 修改.json`（MCP `batch_fix_cards(paper, items=[...])`）一次改完所有确有问题的题面错字。
3. 原图题 / 空白题用 `tiyouju read-cuts <试卷> ... --wait`（MCP `read_cut_questions(paper, cards=[...])`）批量识读，不要一道一道等。
4. 含线稿配图且当前助手具备修图通道（用户未声明不清稿）时，按 [配图清稿](figure-restoration.md) **默认自动执行配图清稿**（无需前置追问，只清线稿配图，文字公式不做 AI 清稿）：`tiyouju show <试卷> 3 5 12 --out <目录>` 一次导出多题裁片与配图 → 批量 `image_edit` 清稿（模板已含**摆正纠偏**与去高亮框底色：照片斜着拍，数学图会拉正为正视图；斜二测立体图保持原有斜视画法）→ 逐张自检并 `figure_compare.py batch` 出对照 → 自检通过的直接用 `tiyouju figures ... --replace-figure`（MCP `set_figures`）挂入本次新录题卡并附对照图交付，两次不合格或存疑的保留原图点名提醒。
5. 全部核对修正完成后，直接 `tiyouju approve <试卷> <题号...> --green`（MCP `approve_cards(paper, green=true)`）一次通过并自动入库（如实记录 AI 来源；`tiyouju publish <试卷>` 同样可用）。入库后 `tiyouju folders` / `update_paper_folder` 改名归档。

## 3. 组卷：保存一份草稿（不删任何已有草稿）

```powershell
tiyouju library 二次函数 --limit 20 --json
tiyouju drafts create --title "二次函数周测" --questions Q-c65f1f5f Q-d75f1f5f --paper-spec a4 --document combined
tiyouju drafts list --json
```

- MCP：`search_library(...)` → `save_draft(title="...", question_ids=["Q-...", "..."], print_options={...})`；更新已有草稿传 `draft_id`，不要删除草稿。
- `--document`：`questions` 题目卷 / `answers` 答案解析卷 / `combined` 合卷（答案附后，默认 `answer_layout=appendix`）。
- 组卷需要更多排版参数时，用完整 `print_options` JSON（`paper_spec`、`answer_space`、`option_layout`、`option_overrides`、`figure_align`、`font_size`、`scoring_enabled` 等），或直接用 `--questions` 在导出命令里带参数。

## 4. 直接导出 PDF / Word（服务端自动排版公式）

**不需要打开预览，不需要自己生成 `rendered_fields`。** CLI / MCP 调的是 `/api/library/export-auto`：服务端用无头 Edge/Chrome 跑与界面同一套 `QBRender + ExamExport` 代码，把题干、选项、答案解析里的 LaTeX 排成 KaTeX MathML，再走原来的严格校验与 PDF / Word 导出器。

```powershell
# 草稿一条命令出 PDF + Word（文件按卷名落在指定目录）
tiyouju export --draft <草稿ID> --formats pdf docx --out "D:\试卷\二次函数周测"

# 或者不建草稿，直接按题号组卷导出（--formats all 等价于 pdf + docx）
tiyouju export --questions Q-c65f1f5f Q-d75f1f5f --title "二次函数周测" --document combined --formats all --out "D:\试卷\二次函数周测.pdf"

# 题目卷 + 答案卷（两份 DOCX 打成 ZIP）
tiyouju export --draft <草稿ID> --formats split --out "D:\试卷\二次函数周测"

# 只要 PDF，直接给文件路径
tiyouju export --draft <草稿ID> --formats pdf --out "D:\试卷\二次函数周测.pdf" --answer-space 0
```

MCP 对应：

```json
{
  "name": "export_paper",
  "arguments": {
    "draft_id": "<草稿ID>",
    "formats": ["pdf", "docx"],
    "out": "D:\\试卷\\二次函数周测"
  }
}
```

常用覆盖参数（CLI 与 MCP `print_options` 同义）：`paper_spec=a4|a3_2col`、`document=questions|answers|combined`、`answer_layout=inline|appendix`、`option_layout=auto|single_row|four|two|vertical|tab`、`group_mode=by_type|basket_order|handout_tree`、`font_size=12|14|16`、`answer_space=auto|<0–200 毫米>`（可设 `0`）、`origin`、`student_info`、`scoring_enabled`。

导出行为与核对：

- **Word 选项不出现表格框**：选择题选项一律用制表位，EE 导入不会再出现黑框；Word 按题型归组、整题同页策略由服务端排版器判断。
- **PDF 由本机 Edge/Chrome 生成**，不弹打印窗口、不联网；缺少浏览器时如实说明，不自行安装或改系统配置。
- CLI 会校验返回的文件类型（PDF 文件头 `%PDF-` 或 DOCX/ZIP 文件头 `PK\x03\x04`）、题数与 `X-Question-Count`，核对无误后才落盘；然后显示绝对路径、题数、页数（PDF）与排版提示。**只有拿到真实路径且文件存在时才向用户报告导出成功。**
- 导出不会开启 AI 功能、不会生成缺失答案或调用云端解释；明确选用的 AI 参考答案保留「未核对」标记。缺题、已撤回版本、缺配图或不支持的公式会明确报错，不能漏题后报成功。
- 如果用户只要文件：把返回的绝对路径通过附件发给用户，并简短说明卷名、题数、页数以及排版提示（若有）。

## 5. 交付话术（给豆包）

导出成功后先确认文件存在，再回复类似：

> 试卷已经整理好了：《二次函数周测》（19 题，5 页），已去除手写并清稿配图。
> PDF：`D:\试卷\二次函数周测\二次函数周测.pdf`
> Word：`D:\试卷\二次函数周测\二次函数周测.docx`

如果用户要「教案」：目前题有据没有独立的教案生成命令，请用豆包根据题库里已核对题干、答案与解析撰写教案正文（Markdown/Word 均可），不要假称题有据内置了教案引擎。