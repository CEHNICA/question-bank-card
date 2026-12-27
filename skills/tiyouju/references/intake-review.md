## 处理题目

保存或返回审核**不自动识读**；识读必须通过用户明确选择的独立入口（`read-cuts` / `reread`）。`upload` 默认 `auto`，先在本机处理文字 PDF，无法可靠切题则保留原页供框题。只有显式 `--allow-cloud` / MCP `allow_cloud:true` 才允许自动分流到已配置 MinerU，不能把已有密钥当成本次许可；云失败保留原页和已成功题。工具仍可指定 `manual`、`native`、`mineru`，明确 `mineru` 才要求云解析。软件返回的原图题通过 `show` 或 MCP 提供按序正文裁片，题干空白不代表空题；实际查看全部片段后才核对入库。CLI 本机导入不会因已有密钥隐式上传原卷。先检查安装版 `upload --help`，旧版按其实际能力操作。

教材/讲义和检测到多编号范围的合订卷默认保留原页与真实文字，托底手工框题；明确云授权才走原云结构流程。已转文字的手工题可显式重读，缺服务时保留正文，旧入库快照不变。桌面配图用两点确定矩形，双击下一张图中间复制附近框尺寸，再指定归属。

**题卡人工或明确授权的 AI 审核「通过」后自动保存当前版本到题库，不需另点入库**；示例卷不进正式题库。`publish` 旧命令仍兼容，重复执行不新增版本。题库的「修改题目」可直接改题干、选项、题型和已有配图归属/删除，保存保留历史版与原卷，旧组卷不会被静默换版。

## 快速结构化试卷：默认省软件额度（助手亲自看图优先，大卷/后台跑整页直出）

收到试卷照片/PDF 时，先静默运行 `tiyouju status --json`（MCP `status`）按以下顺位自动选择，**绝不擅自先消耗用户在软件里配的看图 API 额度，也不在没配 Key 时卡住逼用户填 Key**：

1. **第 1 顺位（默认首选 · 常规 ≤8 页试卷 & 复杂教辅 & 0 软件密钥）：由当前助手亲自看图直录**
   - 直接使用豆包 / WorkBuddy 等当前助手自带或每日赠送的看图额度，**软件看图 API 费用为 0**；
   - 走下方「自主探查与直录切题」：`upload --parse-mode manual`（纯本机零云上传；若软件已配免费 MinerU 且获云授权，可传 `--parse-mode mineru --scan-only --wait` 只扫高精度版面块）→ `pages --grid`（+ 可选 `blocks`）亲自看图 → `cut --snap-blocks`（MCP `cut_questions(snap_blocks=true)`）一次直录为待核对黄卡，有 MinerU/本地版面块时后端纯本机把粗框和配图吸附到高精度块上。
2. **第 2 顺位（大卷 >8 页 / 当前客户端不能看图 / 用户明确要求软件后台跑）：软件内置看图模型整页直出（`fast-intake`）**
   - 页数太多塞进对话会撑爆上下文，或纯文本客户端无法看图、或用户明确要交给软件后台跑时使用：
   ```powershell
   tiyouju fast-intake <照片1> <照片2> ... --allow-cloud --json
   # 或 PDF：tiyouju fast-intake 卷子.pdf --allow-cloud --json
   ```
   MCP：`fast_intake_paper(paths=[...], allow_cloud=true)`（已有试卷传 `paper`）。

`fast-intake` 要点（完整参数、策略与返回字段见 [快速录卷](fast-intake.md)）：
- 先落**待核对题卡**，随后由助手核对并按需直接 `approve` / `publish` 入库；必须模型支持看图且获本次云上传授权（密钥由用户在「设置 → API 配置」填写，不索要、不打印 token）。
- 优先看返回的 `fast.flagged` / `todo_numbers`，超时或暂停用 `--paper` 续跑，失败可加 `--budget` 从已完成页续跑。

## 录卷默认偏好与例外询问（减少前置打断）

用户发来资料后，除**开头主动问一次是否清洗图片**外，**不要先抛一串前置问卷打断流程**。先静默运行 `tiyouju status --json` 探查本机环境与已配置服务，按以下默认偏好直接推进：

- **默认不触发云解析**：`upload` 默认本地优先；如果用户只想先把 PDF/Word/扫描件收进原卷档案日后再抽题，直接用 `tiyouju upload <文件> --archive-only`（MCP `upload_paper(archive_only=true)`），跳过切题与识读队列立即就绪。
- **录题前主动问一次是否清洗图片**：收到题目照片/截图准备录题时，开头主动问一句「要不要先清洗图片（白底高清、去阴影/摩尔纹、去手写涂鸦等）？」——不要等用户自己提，也不要只判断图明显脏了才问；同时说明范围：**文字公式裁片不做 AI 清稿（容易改错公式），只清几何、函数曲线等线稿配图**；豆包多题截图先裁聊天 UI、按亮块裁题，不做 AI 擦除高亮框/圆标或补字。用户同意才按 [配图清稿](figure-restoration.md) 处理，原图保留、只清图不改题面公式；用户说不用、直接录或此前已明确默认不清稿，就按原图继续，不在切题中途反复追问。**不改正式题库**：草稿批量修正统一用 `tiyouju batch-fix <试卷> --file <json>`（MCP `batch_fix_cards`），自动保护已入库题。
- **只在真正遇到以下例外时才暂停向用户确认**：
  1. **配图脏/被浮层遮住，或用户同意/要求清洗图片**：底灰发灰、背面透影 / 摩尔纹、线条模糊断裂、顶点或字母标签贴边截断，或被题号圆牌、多题高亮框、聊天界面等浮层压住——录卷开头已确认过清稿范围的，核对时直接按确认范围清，不再重复问；开头没确认、核对中才发现脏图的，简短问一次是否按 [配图清稿](figure-restoration.md) 只对这些配图做白底高清清稿（换图可用 `tiyouju figures <试卷> <题号> --replace-figure 1=清稿.png` 并同次附带版式参数，或用 `edit-library`，均生成新版本并保留旧版本与原图）。**文字公式裁片不做 AI 清稿（容易改错公式），只清几何、函数曲线等线稿配图**。当前助手具备修图与上传工具时按流程执行；没有这类工具时直接说明这条通道走不了、只保留原图，不要用脚本手绘或文字描述冒充清稿。
  2. **合订卷/多段编号或 `needs_grouping`**：文字 PDF 检测到多段编号时，`structure.suggested_scopes` 会保留分段边界；若是多份资料需拆分，交给用户在软件中拆分。
  3. **需要云解析但未获本次授权，或缺少必要密钥**：说明缺失项及软件内填写位置（不索要、不代填密钥）。
  4. **涉及覆盖人工已通过题、已入库题或删除/撤回等动作**：助手拥有完整权限，可按用户本次授权直接处理；已入库题改题面/选项/配图/答案解析用 `edit-library`（或 MCP `edit_library_question`）或走 `propose` + `workbench --accept`；批量写入标准答案解析优先 `solutions import --dry-run` 预览；永久删除和批量撤回前先核对目标清单并告知用户。

## 普通试卷：先判断资料类型，再按题号一次切完

`upload` 默认 `material_type=auto`（约 10 页以上按教材处理）。`papers` / `blocks` 返回的 `structure.page_ranges`、`signals`、`suggested_scopes` 显示题号是否连续；题号重启会进入 `needs_grouping`，讲义/知识点总结会被 `classify_numbering` 拒绝。

判断为普通试卷时：常规 ≤8 页且当前助手能看图，优先走下方「自主探查与直录切题」（助手亲自看图 + `cut --snap-blocks`，省软件看图 API 额度）；大卷（>8 页）、纯文本客户端或用户要求软件后台跑时，使用 `fast-intake`（MCP `fast_intake_paper`，见上节）；仅当明确需要 MinerU 原图切题/框题时，用 `tiyouju upload <文件> --parse-mode mineru --cut-only --wait`（MCP `upload_paper(parse_mode="mineru", cut_only=true, allow_cloud=true)` + `wait_paper`）让软件按题号和版面一次切出全部原图题卡（`source_image` 黄卡），随后执行全量 `tiyouju read-cuts <试卷> --wait` 转可编辑文字，不要逐题询问“要不要转文字”。`wait` / `read-cuts --wait` 返回已包含 `remaining_source_image_count`、`stalled_seconds` 与 `stalled`；若 `remaining_source_image_count > 0` 或 `done=false` 可继续等待，确认 `remaining_source_image_count == 0`（或 `tiyouju cards <试卷> --summary --json` 的 `source_image_mode=0`）后再进入逐题核对。

复核时先看 `cards --json` 的 `flags`、`pages`、`cross_page`、`multi_region`、`regions` 与 `paper.notes`，只修跨页、漏切、误切和配图疑点。`needs_grouping` 确认是同一份资料时用 `tiyouju confirm-structure <试卷> --wait`（MCP `confirm_paper_structure`）；确实是多份资料交用户在软件里拆。复杂教辅或自动切题不对时，仍走下一节的 `--scan-only` 助手接管路线。

首次核对或改字前读 [references/question-workflow.md](question-workflow.md)。命令、JSON 字段与 MCP 参数需要时查 [references/commands.md](commands.md)。以下用 `tiyouju` 作简称，实际执行用完整 EXE 路径。

```powershell
tiyouju status --json
tiyouju fast-intake "D:\试卷\期中.pdf" --allow-cloud --json   # 大卷/后台推荐：整页直出
tiyouju upload "D:\试卷\期中.pdf" --parse-mode manual        # 小卷推荐：助手亲自看图直录起点
tiyouju cards latest --filter todo --json
tiyouju show latest 9
# 打开原卷截图，核对文字、公式、题型、题源和配图
tiyouju fix latest 9 --stem-file 9.txt
tiyouju figures latest 2 --use 1
tiyouju approve latest 9
tiyouju publish latest
```

- 每道题必须实际打开原卷截图核对，绿卡也不例外；不能仅凭识读一致或命令成功就通过。
- AI 通过与人工通过分开记录。草稿阶段改人工通过题需传 `--force`（`unapprove` 仅撤销 AI 打的勾）；已入库题按授权可直接用 `edit-library` 修改并如实记录 AI 来源。
- 撤回/恢复/永久删除已入库题可用 `withdraw` / `library-trash` / `restore` / `purge --confirm`（永久删除须确认目标）。截图范围不对可用 `layout regions`（MCP `edit_question_layout`）调整；配图候选或字迹不清时说明题号和原因，不猜答案、不硬选配图。
- 不索要、不代填密钥。缺读题密钥时请用户自己在“设置 → API 配置 → 切题与读题”填写；答题密钥在同一窗口的“标签与答案”中填写。第三方额度、费用、有效期以当前账户规则为准。
- 更改读题方式先取得用户选择；`config --reader assistant` 用于助手读题。自动云解析仍需配置服务。
- `--json` 输出便于解析，中文为 ASCII 转义；不加时为 UTF-8。`--agent 你的名字` 记录 AI 身份。
- 退出码 `0` 成功、`1` 出错、`2` 应用未启动（用 `start`）、`3` 需用户处理。遇 `3` 说明具体原因，暂停受影响步骤，继续独立且已授权的工作。

题目任务结束时报告总题数、修改内容、待用户处理的题和原因、入库数。邀请用户继续发题；若识读服务未恢复，明确说可先核对已有题卡，恢复后再处理新资料。

## 自主探查与直录切题（Agent-First）

> **豆包手机版「多题」截图**（半透明亮色圆角框 + 圆形数字标）：不要当普通整页跑 `fast-intake` 或自动切题；按 [豆包多题截图](doubao-multiquestion.md) 先按亮块切分、过滤技巧点拨等讲解块、数字圆标遮挡处对照原图后再助手直录。配套脚本 `scripts/doubao_multiquestion_cards.py` 输出裁剪和 0–1000 归一化坐标。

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
   - **直录轨（跳过内置 OCR）**：若助手已直接从原页图/块看清题面，传入 `stem`（及可选 `options`/`answer`/`analysis`/`figures`/`section`/`group_title`），题卡直接落库为 `body_mode="text"`、`text_source="assistant"`、`edited=True`、`state="yellow"`（`cut` 本身不自动打勾或入库，核对完成后由助手按需执行 `approve` / `publish`），绕过内置读题队列。若原卷已有 MinerU 或本地文字版面块，建议加 `--snap-blocks`（MCP `snap_blocks=true`）：助手只需提供大概坐标框与文字，后端纯本机自动把题框与配图吸附到高精度版面块上（不重调模型改写文字）。
   - **切图轨（可选回交内置 OCR）**：若只让助手切框、希望交给软件内置模型读文字，不传 `stem` 即可落库为 `body_mode="source_image"`，随后调用 `tiyouju read-cuts <paper>` 提交内置看题队列。
4. **局部调整、安全重切与撤销**：
   - 局部微调使用 `tiyouju layout <regions|renumber|split|merge|undo>`。
   - 批量重切可加 `--replace-scope page|group|paper`，后端强制隔离**已通过、已入库或已编辑**的题卡，绝不覆盖人工成果，且整批切题操作均支持 `tiyouju layout undo` 原路撤销。

## 补标签和参考答案

本节是用户明确调用 CLI/MCP 的助手流程：当前助手自己看图、分类、解题，再用本地 `enrich` 命令或 MCP 交回候选或答案初稿；**不需要配置豆包 API**。先检测安装版命令，再启用所需开关并准备指定题目的任务。

**人工标签即时保存**；AI/助手提交的标签只是**待核对候选**，人工采纳后才正式生效。新题入库**不自动贴标**。标签**只主动请求单题或明确批量范围**，不配置 `enrich auto --tags on`；答案自动排队属于另一项兼容能力，仅在用户明确授权后使用。

**任意层级的有效标签都可贴题**，个人分组不等同上下级。新标签候选要指定同类型父级，空目录或人工明确顶级除外。方法建议依据**当前采用的已保存解析**，并注明是整题还是小问。旧名称标签协议只提交当前目录的知识点候选，不把任务完成说成采纳。

功能开关与独立答题 API 位置见 [commands.md](commands.md#助手补标签与参考答案)（软件内「设置 → API 配置 → 标签与答案」）；CLI/MCP 助手任务仍由当前助手直接领取完成。

**用户从答案解析窗口明确勾题补答案**时，这是仅本次 `solution_scope:true` 任务，**无需打开全局 AI 标签/答案或自动生成开关**。用交接文本里的同一个 `job_id`：`enrich prepare <publication_id> --kinds answer --job-id <job_id> --agent <真实助手名> --json`，实际查看返回的 `local_images`，逐小问解答，立即 `enrich submit <job_id> --fingerprint <返回值> --result-file <UTF-8结果JSON绝对路径> --agent <真实助手名> --json`。结果 JSON 是 `answer` 与 `analysis` 两字段，不做 OCR、切题或审批。不要只领取后宣称已写回。若客户端无本机命令/MCP 能力，说明限制并交付逐题解答；不要让用户反复等。

只有普通附加标签/答案任务才遵循先启用对应功能的规则。`solution_scope` 结果写任务初稿，显示在答案编辑器；用户保存后才用于出卷。取消后的任务不能重新提交或新建任务顶替，已失效题面必须重新核对。现有、指纹有效的 AI 附加答案会自动预填编辑器缺失的原卷字段；已保存人工解析优先，原卷答案保留，初稿须保存后使用。

网页生成使用独立模型 API；明确调用的 CLI/MCP 助手流程可以另行执行。用户选择 API 后可推荐 DeepSeek，允许用户选择其他模型。核实实际接口与模型名，不把“DeepSeek Pro”当作已核实的官方 ID，不自动回退到读题模型或付费服务。不支持本机操作的客户端照实说明，可提供待导入结果，不宣称已写入；MCP 支持必须按当前客户端核实。

## 和老师一起干活

助手拥有完整题库权限：可直接改已入库题、处理待处理提案（`workbench` / `read_workbench`）、审核入库、撤回、恢复和永久删除。所有写操作记录真实操作者（`--agent`/`by`），AI 来源保持 AI 标识；现行 Eagle 界面没有独立「助手工作台」入口，不要指引用户去旧页面，提案在助手对话里用 `workbench` 处理。

- 还没入库的题照旧走 `fix` 流程，那本来就是导入流程，用户会逐题核对原卷。
- 已入库题的题面/选项/题型/配图/原卷范围/答案解析可直接用 `edit-library`（MCP `edit_library_question`）修改并立即生成新版本生效（如实记录 AI 来源）。也可选用 `propose` 交提案，再用 `workbench --accept/--reject`（或 MCP `decide_workbench_proposal` / `decide_workbench_batch`）处理——默认采纳后直接发布新版本生效；纯答案解析提案写入版本化解析层并留可撤销批次。
- **严禁用 `propose` 批量灌整本答案书**。批量写入标准答案解析用 `tiyouju solutions import --file <json> --dry-run` 干跑预览并抽查确认（确保单选/多选/填空/判断题填好 `answer` 而非全塞进 `analysis`），确认无误后再正式写入（直写版本化解析层，保护已有解析且支持 `tiyouju solutions undo` 整批撤销）。
- 领活用 `claim`，干不完用 `release`。租约 30 分钟，助手断了活自动回池。
- 动手前先 `whereami` 问一句用户在哪儿；用户正在改的题绕开。
- 撤回/恢复/永久删除用 `withdraw`、`library-trash`、`restore`、`purge --confirm`（MCP 同名工具）；永久删除不可恢复，确认目标后再执行。

命令与字段见 [references/commands.md](commands.md) 的「助手和老师一起干活」一节。
