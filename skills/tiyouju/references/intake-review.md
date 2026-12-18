## 处理题目

保存或返回审核**不自动识读**；识读必须通过用户明确选择的独立入口（`read-cuts` / `reread`）。`upload` 默认 `auto`，先在本机处理文字 PDF，无法可靠切题则保留原页供框题。只有显式 `--allow-cloud` / MCP `allow_cloud:true` 才允许自动分流到已配置 MinerU，不能把已有密钥当成本次许可；云失败保留原页和已成功题。工具仍可指定 `manual`、`native`、`mineru`，明确 `mineru` 才要求云解析。软件返回的原图题通过 `show` 或 MCP 提供按序正文裁片，题干空白不代表空题；实际查看全部片段后才核对入库。CLI 本机导入不会因已有密钥隐式上传原卷。先检查安装版 `upload --help`，旧版按其实际能力操作。

教材/讲义和检测到多编号范围的合订卷默认保留原页与真实文字，托底手工框题；明确云授权才走原云结构流程。已转文字的手工题可显式重读，缺服务时保留正文，旧入库快照不变。桌面配图用两点确定矩形，双击下一张图中间复制附近框尺寸，再指定归属。

**题卡人工或明确授权的 AI 审核「通过」后自动保存当前版本到题库，不需另点入库**；示例卷不进正式题库。`publish` 旧命令仍兼容，重复执行不新增版本。题库的「修改题目」可直接改题干、选项、题型和已有配图归属/删除，保存保留历史版与原卷，旧组卷不会被静默换版。

## 录卷前一次性确认清单（含配图清稿）

用户发来试卷/文件后、`upload` 切题之前，先把下面问题**一次问完**，不要切到一半再逐条回头打断；用户没回答的项按默认处理（不清稿、不回写题库）。

1. **先探环境，再提问**：运行 `tiyouju status --json` 看 `keys` / `services` 里读题、复核、解析服务配了哪些（注意：这些是读题/OCR 服务，不是清稿 API，本机没有内置清稿接口）；同时判断当前助手是否自带生图/修图能力（如豆包电脑版可直接改图）。把「本机配了哪些服务、当前助手能不能直接清稿」一并说清，再问用户这批图走哪条通道；未配置的不索要、不代填密钥。
2. **本卷配图要不要清稿**：白底高清化、去手写涂鸦/红笔批注/铅笔涂抹。建议：扫描卷、拍照卷、带学生批注的卷默认建议清；干净的电子文字卷可不清。
3. **走哪条通道**：① 当前助手自带的生图/修图能力（按 [配图清稿](figure-restoration.md) 流程，目前唯一可用的清稿通道）；② 暂不清稿、只保留原图。
4. **处理范围**：全部配图，还是只清发灰、有手写涂鸦或红笔污染的图；纯文字题跳过。
5. **清稿图去向**（默认不改题库）：只出「原图 / 清稿图」对照图供人工核对；或用户确认后换进题卡。换图用 `tiyouju figures <试卷> <题号> --replace-figure 1=清稿.png`（原本没图时用 `--add-figure stem=清稿.png`，可同次附带 `--width`/`--mode`/`--align`/`--caption` 等版式参数一次生效）：未入库题直接替换题卡配图，已入库题单次生成新版本，未传版式参数时保留原图注/版式，见 [配图清稿 · 写回题库](figure-restoration.md#写回题库用户确认后再做)。

授权后按 [配图清稿](figure-restoration.md) 执行；清稿结果仍逐题对照原卷核对，不自动打勾、不自动入库。

## 普通试卷：先判断资料类型，再按题号一次切完

`upload` 默认 `material_type=auto`（约 10 页以上按教材处理）。`papers` / `blocks` 返回的 `structure.page_ranges`、`signals`、`suggested_scopes` 显示题号是否连续；题号重启会进入 `needs_grouping`，讲义/知识点总结会被 `classify_numbering` 拒绝。

判断为普通试卷且用户已授权本次云解析时，直接用 `tiyouju upload <文件> --parse-mode mineru --cut-only --wait`（MCP `upload_paper(parse_mode="mineru", cut_only=true, allow_cloud=true)` + `wait_paper`），让软件按题号和版面一次切出全部原图题卡（`source_image` 黄卡，不识读、不打勾、不入库），随后执行全量 `tiyouju read-cuts <试卷> --wait` 转可编辑文字，不要逐题询问“要不要转文字”。`wait` / `read-cuts --wait` 返回已包含 `remaining_source_image_count`、`stalled_seconds` 与 `stalled`；若 `remaining_source_image_count > 0` 或 `done=false` 可继续等待，确认 `remaining_source_image_count == 0`（或 `tiyouju cards <试卷> --summary --json` 的 `source_image_mode=0`）后再进入逐题核对。

复核时先看 `cards --json` 的 `flags`、`pages`、`cross_page`、`multi_region`、`regions` 与 `paper.notes`，只修跨页、漏切、误切和配图疑点。`needs_grouping` 确认是同一份资料时用 `tiyouju confirm-structure <试卷> --wait`（MCP `confirm_paper_structure`）；确实是多份资料交用户在软件里拆。复杂教辅或自动切题不对时，仍走下一节的 `--scan-only` 助手接管路线。

首次核对或改字前读 [references/question-workflow.md](question-workflow.md)。命令、JSON 字段与 MCP 参数需要时查 [references/commands.md](commands.md)。以下用 `tiyouju` 作简称，实际执行用完整 EXE 路径。

```powershell
tiyouju status --json
tiyouju upload "D:\试卷\期中.pdf" --wait
tiyouju cards latest --filter todo --json
tiyouju show latest 9
# 打开原卷截图，核对文字、公式、题型、题源和配图
tiyouju fix latest 9 --stem-file 9.txt
tiyouju figures latest 2 --use 1
tiyouju approve latest 9
tiyouju publish latest
```

- 每道题必须实际打开原卷截图核对，绿卡也不例外；不能仅凭识读一致或命令成功就通过。
- AI 通过与人工通过分开记录。人工通过的题不自行改动或撤销；用户明确授权修改才使用 `--force`。只撤销自己 AI 打的勾。
- 删除题卡、撤回入库由用户在软件中决定。截图范围、配图候选或字迹有问题时说明题号和原因，不猜答案、不硬选配图。
- 不索要、不代填密钥。缺读题密钥时请用户自己在“设置 → 服务与密钥 → 读题与切题”填写；答题密钥在同一窗口的“标签与答案”中填写。第三方额度、费用、有效期以当前账户规则为准。
- 更改读题方式先取得用户选择；`config --reader assistant` 用于助手读题。自动云解析仍需配置服务。
- `--json` 输出便于解析，中文为 ASCII 转义；不加时为 UTF-8。`--agent 你的名字` 记录 AI 身份。
- 退出码 `0` 成功、`1` 出错、`2` 应用未启动（用 `start`）、`3` 需用户处理。遇 `3` 说明具体原因，暂停受影响步骤，继续独立且已授权的工作。

题目任务结束时报告总题数、修改内容、待用户处理的题和原因、入库数。邀请用户继续发题；若识读服务未恢复，明确说可先核对已有题卡，恢复后再处理新资料。

## 自主探查与直录切题（Agent-First）

先运行 `tiyouju status --json` 判断当前环境适合哪种协作方式：
- **扫描卷 / 拍照卷 / 多配图试卷且已配置 MinerU（并获用户明确云授权）**：优先使用 MinerU 自动整卷切题并抠出高清配图（`--parse-mode mineru` 或 `--scan-only`），再由当前助手校对公式、绑定配图与补充解析。
- **未配置 MinerU（0 密钥模式）或电子文字卷**：文字 PDF/Word 由本机直接切题；需要助手直接切框录题时按下方网格看图直录，若遇多几何图扫描卷可提示用户在「API 配置」补填 MinerU 以提升抠图精度。

当遇到复杂教辅（如多栏、跨页、含思路/拓展讲解的书籍）、内置序号切题规则不适用的新题型，或当前环境未配置看图读题 API 时，外部助手可直接接管**切题与录题**全流程：

1. **扫描入库（可选 `--scan-only`）**：
   - `tiyouju upload <文件> --parse-mode manual`（纯本地直接看原页图，零云调用）；或征得云解析授权后 `tiyouju upload <文件> --parse-mode mineru --scan-only --wait`（仅跑 MinerU 扫描，保留 `Block`s 与 `suggested_scopes` 后停在 `READY`，**不跑内置切题和识读队列**）。
2. **探查页面与版面块**：
   - `tiyouju pages <paper> --pages 0-3 --grid`：导出高清原页 JPG（`--grid` 在副本上叠加 `0–1000` 归一化坐标网格，不污染原页缓存）。
   - `tiyouju blocks <paper> --pages 0-3 --json`：直接获取 MinerU 或本地文字 PDF 的块序号、`type`、`bbox`、文字及 `table_markdown`，结合视觉观察归纳本题集的切题边界（跳过思路/答案/引言区）。
3. **双轨批量落库（`tiyouju cut` / `cut_questions`）**：
   - **直录轨（跳过内置 OCR）**：若助手已直接从原页图/块看清题面，传入 `stem`（及可选 `options`/`answer`/`analysis`/`figures`/`section`/`group_title`），题卡直接落库为 `body_mode="text"`、`text_source="assistant"`、`edited=True`、`state="yellow"`（绝不自动打勾或入库），绕过内置读题队列。
   - **切图轨（可选回交内置 OCR）**：若只让助手切框、希望交给软件内置模型读文字，不传 `stem` 即可落库为 `body_mode="source_image"`，随后调用 `tiyouju read-cuts <paper>` 提交内置看题队列。
4. **局部调整、安全重切与撤销**：
   - 局部微调使用 `tiyouju layout <regions|renumber|split|merge|undo>`。
   - 批量重切可加 `--replace-scope page|group|paper`，后端强制隔离**已通过、已入库或已编辑**的题卡，绝不覆盖人工成果，且整批切题操作均支持 `tiyouju layout undo` 原路撤销。

## 补标签和参考答案

本节是用户明确调用 CLI/MCP 的助手流程：当前助手自己看图、分类、解题，再用本地 `enrich` 命令或 MCP 交回候选或答案初稿；**不需要配置豆包 API**。先检测安装版命令，再启用所需开关并准备指定题目的任务。

**人工标签即时保存**；AI/助手提交的标签只是**待核对候选**，人工采纳后才正式生效。新题入库**不自动贴标**。标签**只主动请求单题或明确批量范围**，不配置 `enrich auto --tags on`；答案自动排队属于另一项兼容能力，仅在用户明确授权后使用。

**任意层级的有效标签都可贴题**，个人分组不等同上下级。新标签候选要指定同类型父级，空目录或人工明确顶级除外。方法建议依据**当前采用的已保存解析**，并注明是整题还是小问。旧名称标签协议只提交当前目录的知识点候选，不把任务完成说成采纳。

“设置 → API 配置 → 标签与答案”设置功能与独立答题 API。外层只有“API 配置、显示与导出、数据备份与迁移、帮助、关于”五区；旧 `/settings#ai`、`#api` 仍直接打开同一个配置窗口的答案分区。网页使用独立 API，CLI/MCP 助手任务仍由当前助手领取完成。

**用户从答案解析窗口明确勾题补答案**时，这是仅本次 `solution_scope:true` 任务，**无需打开全局 AI 标签/答案或自动生成开关**。用交接文本里的同一个 `job_id`：`enrich prepare <publication_id> --kinds answer --job-id <job_id> --agent <真实助手名> --json`，实际查看返回的 `local_images`，逐小问解答，立即 `enrich submit <job_id> --fingerprint <返回值> --result-file <UTF-8结果JSON绝对路径> --agent <真实助手名> --json`。结果 JSON 是 `answer` 与 `analysis` 两字段，不做 OCR、切题或审批。不要只领取后宣称已写回。若客户端无本机命令/MCP 能力，说明限制并交付逐题解答；不要让用户反复等。

只有普通附加标签/答案任务才遵循先启用对应功能的规则。`solution_scope` 结果写任务初稿，显示在答案编辑器；用户保存后才用于出卷。取消后的任务不能重新提交或新建任务顶替，已失效题面必须重新核对。现有、指纹有效的 AI 附加答案会自动预填编辑器缺失的原卷字段；已保存人工解析优先，原卷答案保留，初稿须保存后使用。

网页生成使用独立模型 API；明确调用的 CLI/MCP 助手流程可以另行执行。用户选择 API 后可推荐 DeepSeek，允许用户选择其他模型。核实实际接口与模型名，不把“DeepSeek Pro”当作已核实的官方 ID，不自动回退到读题模型或付费服务。不支持本机操作的客户端照实说明，可提供待导入结果，不宣称已写入；MCP 支持必须按当前客户端核实。

## 和老师一起干活

助手可以领活、交提案。用户会在题库页里看到一块「助手工作台」，上面列着助手交上来的待核对改动、谁在干活、采纳和不采纳各多少次；用户在那块里点「采纳」或「不采纳」。

- 还没入库的题照旧走 `fix` 流程，那本来就是导入流程，用户会逐题核对原卷。
- 已经入库的题**题面勘误**用 `propose` 交提案，不要直接 `fix`；若只提议修改 `answer`/`analysis`，用户在工作台点采纳会直接写入版本化解析层，不会把源题卡打回待核对。
- **严禁用 `propose` 批量灌整本答案书**。将已有标准答案书/官方解析批量写入正式题库，一律先在本地整理映射 JSON，用 `tiyouju solutions import --file <json> --dry-run` 干跑预览并由用户抽查 5–10 题（确保单选/多选/填空/判断题填好 `answer` 而非全塞进 `analysis`），确认无误后再正式写入（直写版本化解析层，保护已有解析且支持 `tiyouju solutions undo` 整批撤销）。
- 领活用 `claim`，干不完用 `release`。租约 30 分钟，助手断了活自动回池。
- 动手前先 `whereami` 问一句用户在哪儿；用户正在改的题绕开。
- 不做无人值守自动通过，不自动入库，不删题，不撤回入库。

命令与字段见 [references/commands.md](commands.md) 的「助手和老师一起干活」一节。
