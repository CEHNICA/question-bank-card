# tiyouju 命令手册

本手册只讲**怎么调**。权限边界、协作流程、什么不能做，见 [技能入口](../SKILL.md) 的「红线」「场景 → 用哪个命令」两节。

OneNote 步骤批改与同页追加建议见 [专项技能](onenote-review/SKILL.md)，或运行 `tiyouju skill --topic onenote-review` 获取完整离线说明；该命令只读指南，不读取或写入笔记。


`tiyouju.exe` 和题有据装在同一个文件夹，默认是 `%LOCALAPPDATA%\Programs\QuestionBankCard\`。它连接本机正在运行的题有据，端口从 `%LOCALAPPDATA%\QuestionBankCard\runtime\instance.json` 读，读不到就用 8768。环境变量 `TIYOUJU_URL` 可以指定别的地址。

所有命令都可以加这两个参数：

- `--json`：输出 JSON。出错时输出 `{"error": "原因", "code": 退出码}`。
- `--agent 名字`：你是谁。会显示在“××通过”上，默认是“AI 助手”。也可以设环境变量 `TIYOUJU_AGENT`。

偶发 HTTP 500/502/503/504（多为别的会话正占着库）时，客户端自动等 1 秒、2 秒各重试一次（共 2 次，stderr 会提示）；不用自己写 `Start-Sleep` 重试循环。设 `TIYOUJU_RETRIES=0` 可关闭。

退出码：`0` 成功，`1` 出错，`2` 题有据没打开，`3` 需要使用者处理。

`<试卷>` 可以写：试卷编号（前 8 位就够）、`latest`（最近上传的一份），或者名字里的一段。
`<题号>` 写数字，例如 `9`。一本书里题号会重复，这时用 `#题卡编号`（`cards` 会列出来）。

| 命令 | 作用 |
| --- | --- |
| `status` | 题有据是否在运行、版本、密钥是否填好、上传条件是否满足、有多少试卷。缺密钥时列出缺哪个、去哪里申请；不检测云服务当前是否可用 |
| `config [--reader R] [--checker C] [--minimax-plan P]` | 看或改读题方式（不碰密钥，改之前取得使用者选择）。R：`assistant`（AI 助手读题，处理新原卷仍需 MinerU）、`modelscope`、`minimax`、`siliconflow`。C：`auto` 或同上的服务名。P：`auto`、`plus`、`max`、`ultra`、`payg`。不加参数只显示现状；第三方额度和费用以当前账户规则为准 |
| `provider-check [服务名] [--all]` | 用已保存的密钥向一家（或全部已配置的）看图读题服务发一张合成小图，确认**现在真的能连**：设置页「保存并测试」走的同一条后端路径。有一家没通过就退出码 3。换服务商、升级版本、发版之前先用它，别等识读到一半才发现。会消耗少量额度，所以只在明确需要时跑 |
| `assistant-setup [--skill-dir 绝对skills父目录] [--replace-skill] [--desktop show\|hide]` | **先检查安装版 `--help` 里有没有这条命令**。默认只读核实安装并列出技能/图标选择；用户明确选择后才安装配套技能或显示/隐藏本软件桌面图标。技能覆盖须获明确同意，`--replace-skill` 保留备份 |
| `setup-agents [--home 目录] [--appdata 目录] [--no-path] [--no-mcp] [--replace]` | 一键同步技能到主流国际与国内 AI Agent（含 `.workbuddy`、`.minimax`、`MiniMax Agent`、`.trae-cn`、`.qwen`、`.qoder`、`.lingma`、`.codebuddy`、`.kimi`、`.openclaw` 等），生成 `tiyouju-skill.zip`，自动注册 `tiyouju` stdio MCP 并写入用户 `PATH` |
| `mcp-config [--command-name]` | 离线输出标准 `mcpServers` JSON 配置、Codex 一行接入命令及豆包/WorkBuddy/MiniMax 导入说明，并检测本机客户端 MCP 配置状态 |
| `skill-pack [--out 路径或目录]` | 离线导出可直接拖入 **豆包电脑版 / WorkBuddy / MiniMax Agent** 的标准 `tiyouju-skill.zip` 技能压缩包 |
| `start [--timeout 90]` | 打开题有据，等它就绪 |
| `papers` | 列出试卷：编号、名字、状态、题数、通过数、入库数 |
| `fast-intake 文件… [--book] [--parse-mode auto\|native\|mineru] [--strategy auto\|block_guided\|vision_then_snap] --allow-cloud [--budget 1..200] [--timeout 秒]` 或 `fast-intake --paper <试卷> --allow-cloud` | **大卷/后台推荐：整页直出快速结构化一份试卷**。上传 `scan_only=1` → 启动 `mode=fast`（整页单遍 + 规则后处理 + 黄卡局部放大重读）→ 轮询 → 返回 `paper`、`done`、`stage`、`elapsed_seconds`、`job`、`fast`（`strategy`/`requested_strategy`/`snapped_pages`/`flagged`/`reread`）、`summary`、`cards`、`todo_numbers`。必须带 `--allow-cloud` 且模型支持看图；先落待核对题卡，随后由助手核对并直接 `approve` / `publish`。CLI 侧不再先空等 MinerU：`native` 不调用也不等 MinerU；`mineru` 默认 `block_guided`，仅后端单次等块；`--strategy vision_then_snap` 0 秒等待立即纯视觉，MinerU 块落库后只做本地几何校准不重调模型。超时/暂停后用 `--paper` 再运行可继续等/续跑，失败加 `--budget` 从已完成页续跑 |
| `upload 文件… [--book] [--parse-mode auto\|manual\|native\|mineru] [--allow-cloud] [--cut-only] [--scan-only] [--archive-only] [--wait] [--timeout 秒]` | 上传原卷/切题入口（常规 ≤8 页小卷助手看图直录用 `--parse-mode manual` 或 `--scan-only`；大卷快速结构化优先用上一行 `fast-intake`）。默认 `auto` 本地优先；`--parse-mode mineru --cut-only` 让软件先批量切出原图题卡由助手复核（需明确云授权，MinerU 切题模式不需要看图读题密钥）；`--cut-only` 只切题不调用内置看图识读；`--scan-only` 仅解析原页与版面块跳过自动切题停在 `READY`（`fast-intake` 内部即用此方式上传）；`--archive-only` 仅收档入库 |
| `wait <试卷> [--timeout 秒]` | 等试卷读完，打印进度。读完后告诉你有几道需要逐题核对 |
| `pages <试卷> [--pages 0,1 \| 0-3] [--grid] [--out 目录]` | 导出原页高清图；加 `--grid` 在导出副本上叠加 `0–1000` 坐标网格便于视觉精确定位切题坐标（不改动本机原页缓存） |
| `blocks <试卷> [--pages 0,1]` | 读取资料已提取的 MinerU / 本地文字层版面块（`seq`、`type`、`bbox`、`text`、`table_markdown`）及 `suggested_scopes` 结构 |
| `cut <试卷> (--file JSON \| --region p:x0,y0,x1,y1…) [--replace-scope none\|page\|group\|paper\|question_ids]` | 助手批量切题：传入 `stem` 走直录轨跳过内置 OCR；不传 `stem` 存为 `source_image` 原图题卡。`--replace-scope` 仅替换未审核/未入库/未编辑草稿，支持 `layout undo` 整批撤销。题目来自外部来源（视频链接等）、原卷上没有位置时，直录轨可省略 `regions`（留空）并指定已有题组（`group_id` 或已有 `group_title`），卡片标记「无原卷位置」；**不得编造占位坐标**。原图轨必须给真实范围 |
| `layout <regions\|renumber\|split\|merge\|undo> <试卷> …` | 调整已切题卡的原卷范围、改题号、拆题、合题或撤销最近一次原卷切题/布局操作 |
| `confirm-structure <试卷> [--wait]` | 任务因题号重启/疑似合订卷停在 `needs_grouping` 时，确认属于同一份资料（先看 `structure.suggested_scopes`），按建议分组继续切题；重复题号分属不同题组；确实是多份资料交用户拆分 |
| `read-cuts <试卷> [题号…] [--wait]` | 将已切好但仍是原图状态（`source_image`）的题卡提交给内置看图模型队列识读；**普通试卷默认不传题号一次转全部，不要中途问使用者**；`--wait` 可能提前返回，转完用 `cards --summary` 看 `source_image_mode=0` 确认 |
| `cards <试卷> [--filter F]` | 列出题卡和疑点。F 可以是 `todo`（需逐题核对）、`green`（识读完成、未通过）、`approved`、`ai`（AI 通过）、`human`（人工通过）、`all` |
| `show <试卷> <题号> [<题号>…] [--out 文件夹] [--no-images]` | 一道或几道题的全部信息；原卷截图、候选图编号截图、配图都存成 PNG。多个题号可一次传（如 `show 期中 3 5 12`），试卷详情只查一次、裁片一次导出 |
| `fix <试卷> <题号> [--stem 文字 \| --stem-file 文件] [--option A=内容]… [--clear-option E]… [--type T] [--origin 题源] [--section 章节] [--answer 文字] [--analysis 文字] [--force]` | 改字。没写的部分保持原样。`--stem -` 从标准输入读。只写 `--type` 时只改题型；只写 `--section` 时只改章节目录 |
| `batch-fix <试卷> --file JSON [--force]` | 批量修改多道草稿题（单次最多 500 条）；逐条独立执行并汇总成功/失败明细，严格跳过已入库题（已入库题请用 `edit-library` 直接改或 `propose` 交提案） |
| `figures <试卷> <题号>… [--use 1[:slot],… \| --keep \| --none \| --replace-figure 1=图片 \| --add-figure stem=图片] …` | 配图与版式；**多个题号只能配合 `--none` 一次批量确认无图**（如 `figures 期中 16 8 10 13 17 18 --none`，逐题报告成功/失败），其余动作一次一个题号。slot 是 `stem` 或 `A`–`E`（默认 `stem`）；可仅传版式参数而不重置审核；**同参重复幂等**；越界宽度与未命中锚点直接报错并返回合法区间/候选（不静默截断）。`--replace-figure N=本地图片` 用清稿图替换第 N 张配图（保留原图注/版式；草稿题直接替换，已入库题生成新版本；**可重复传多个**，如 `--replace-figure 1=A.png --replace-figure 2=B.png`，同一次写完多张），`--add-figure 位置=本地图片` 新增一张本地配图；两者可同次附带版式参数与 `--caption`（草稿题与已入库题均支持同次改图注）。整卷批量排版可用 `figures <试卷> --from-file layout.json`，支持 `layout undo` 整批回滚 |
| `figures-export (--folder 文件夹 \| --question 题目编号) [--out 目录]` | 批量导出一个题库文件夹（或一道入库题）的原配图到 `原图/`，生成 `manifest.json`、空的 `清稿/` 与使用说明；只读不改题库。MCP：`export_question_figures` |
| `figures-apply --manifest 清单.json [--dir 清稿目录] [--only 编号…] [--apply \| --dry-run]` | 把处理后的图片批量回填题库：默认（或显式 `--dry-run`）只预览，`--apply` 才替换并生成新版本（保留旧版本、原图注/槽位/版式）；未变化自动跳过，导出后题库配图有变会报冲突跳过。MCP：`apply_question_figures` |
| `figure-layout <试卷> <题号>` | 只读读回一道题每张配图的当前版式（`index`/`slot`/`width_mm`/`mode`/`align`/`anchor`/`row_group`/`number`/`caption`）及可用锚点候选（兼容别名 `figure_layout`） |
| `layout-check <试卷> [--cards 1,2,3] [--paper a4\|a3] [--columns 1\|2] [--seal-line]` | 配图排版自检：与前端 `exam-layout.js` 共用同一套环绕降级阈值（栏宽 58%、剩字宽 40mm、图高 140mm），逐图报告 `wrap_downgraded`、`width_ratio`、`remaining_text_mm`、`page_break_risk`、`column_conflict` 与可执行 `suggestion`（兼容别名 `layout_check`） |
| `approve <试卷> <题号>…` / `approve <试卷> --green` | 打勾，记为 AI 通过。`--green` 一起通过识读完成的绿卡；仍须逐题对照原卷 |
| `approve <试卷> --text-only [--apply \| --dry-run]` | 只批量通过助手直切的纯文字题（无图、无候选图、无其他疑点）；默认（或显式 `--dry-run`）只预览，`--apply` 才记为 AI 通过并入库 |
| `unapprove <试卷> <题号>` | 撤销 AI 打的勾。人工通过的不能撤 |
| `reread <试卷> <题号> [--force]` | 让软件的读题模型重读一道题 |
| `publish <试卷>` | 把通过的题入库，并列出还没通过、没入库的题 |
| `library [关键词…] [--paper P] [--folder 文件夹名称或ID] [--type T] [--review human\|ai] [--answer yes\|no] [--tag 知识点] [--sort S] [--offset N] [--exclude-used-days D] [--has-analysis] [--untagged] [--limit N]` | 在正式题库里分面搜题、翻页、排除近期已用题或查缺答案/未贴标题目；`--folder` 也支持 `paper:<id>`/`book:<id>`，返回条目带 `figure_count`（配图数量） |
| `stats [--paper P]` | 只读统计全库或指定试卷的题型、审核、答案、OneNote 笔记与草稿全景 |
| `locate <Q-xxxxxxxx \| UUID \| 定位文本>` | 通过短码或复制定位文本秒级调出已入库题干、答案、标签与本机原卷图 |
| `detail <Q-xxxxxxxx \| UUID \| 定位文本>` | 读取单题完整版本历史、一题多源证据、名称备注、已保存答案解析与本机原卷图 |
| `links <Q-xxxxxxxx \| UUID \| 定位文本> [--link URL[|说明|YYYY-MM-DD[|秒点]] …] [--clear]` | 查看或设置已入库题的参考链接；秒点写 `270`、`04:30` 或区间 `04:30-05:00`；不带参数只读 |
| `annotate <Q-xxxxxxxx \| UUID \| 定位文本> [--name 名称] [--note 备注] [--clear-name] [--clear-note]` | 查看或设置已入库题的名称与备注；不改题面、不生成新版本 |
| `annotations export <文件>` | 把名称、备注和参考链接导出成轻量 JSON，不搬整库 |
| `annotations import <文件> [--overwrite] [--dry-run]` | 导入注释；默认只补空，`--overwrite` 覆盖已有名称/备注，`--dry-run` 只预览 |
| `clear-ai-answers [Q-xxxxxxxx…] [--paper 试卷 \| --group-id N \| --all] [--apply \| --dry-run] [--undo 批次]` | 批量清除已入库题的 AI 参考答案；四种范围选一，默认（或显式 `--dry-run`）只预览，`--apply` 留撤销批次 |
| `relation <add \| remove \| tree \| import> <主线题或JSON> [子题] [--type guiding\|subproblem\|variant\|prerequisite] [--order N] [--note 说明]` | 添加、移除、导入或查看已入库题目的主线/子问脉络树（对应 MCP `link_questions` / `unlink_questions` / `get_question_tree`） |
| `regroup <Q-xxxxxxxx…> (--group-id N \| --group-title 标题) [--dry-run] [--undo 批次]` | 把已入库题目挪到另一题组（保留审核状态）；按标题找不到时在该资料新建 |
| `tags [--kind knowledge\|method]` | 只读查看当前用户的知识点与解题方法标签树（含题目计数） |
| `dedup scan` | 只读扫描潜在重题簇、相似变式建议与已有变式题组（不自动合并或删题） |
| `variants <bind \| unbind> …` | 绑定 2 道及以上同类题为变式题组，或解除一道题的绑定 |
| `usage [--limit N]` | 只读查看近期组卷出题记录（防撞车） |
| `drafts <list \| show \| create \| update> …` | 查看或保存组卷草稿（支持传 `Q-xxxxxxxx` 与 A4/A3 参数，不提供删草稿命令） |
| `export (--draft 草稿ID \| --questions 题号…) [--formats pdf docx split all] [--out 目录或文件] [--title 标题] [--paper-spec …] [--document …] [--answer-space …] [--option-layout …]` | 直接把组卷草稿或指定题目导出为 PDF / Word（`split` 为题目卷+答案卷 ZIP）。公式由服务端自动排版（无需打开预览或手写 rendered_fields）；`--out` 给目录时按卷名生成文件，单格式也可直接给 `.pdf/.docx/.zip` 文件路径。返回每个文件绝对路径、页数和排版提示。MCP：`export_paper` |
| `onenote list [--paper P] [--q 关键词] [--limit N]` | 只读列出已关联 OneNote 笔记的正式题目 |
| `onenote read <ref…> [--no-images] [--max-pages N]` | 严格只读提取关联 OneNote 页面的文字块与手写墨迹截图，供总结笔记和提建议 |
| `onenote open <ref…>` / `onenote create <ref…>` | 在桌面版 OneNote 打开本题笔记页，或为尚未绑定的题目新建答题页并关联 |
| `features [--enable knowledge_tags ai_answer] [--disable ...]` | 不加选项只读查看开关；明确要求生成后仅打开所需项，不自动发起模型请求 |
| `enrich tasks [--ids 入库UUID…] [--limit 1–50]` | 只读列出待当前助手处理的任务，默认最多50个；不开功能、不调用云API |
| `enrich auto [--tags on\|off] [--answer on\|off]` | 默认只读；`tags` 为兼容参数，当前版本始终不启用入库自动贴标。答案自动排队只在用户明确授权后设置，不开功能、不改 API、不扫旧题 |
| `enrich prepare 入库UUID [--kinds tags answer] [--out 目录] [--no-images]` | 准备指定任务，返回题面、目录、prompt和指纹；默认下载该题原卷截图与配图，整页原卷返回本机URL |
| `enrich submit 任务UUID --fingerprint 指纹 --result-file 结果.json` | 一次提交一种结果：旧名称知识点 `tags` 候选，或 `answer` 与可选 `analysis` 初稿；不成为正式标签，不改原卷或人工核对 |
| `claim [--limit 1–50] [--kinds tags answer] [--ids 入库UUID…]` | 领一批待处理的活。每道活带一个到期时间：助手中途没了（断网、崩了、关掉了），这道活自动回到池子里，别的助手能接着领；别人还占着、租约没到的活不会被抢走 |
| `release --job-id 任务UUID [--job-id …]` | 把没干完的活交回池子，别的助手能接着领 |
| `propose 入库UUID [--stem 文字 \| --stem-file 文件] [--option A=内容]… [--type T] [--answer 文字] [--analysis 文字] [--origin 题源]` | 给**已经入库**的题交一份**单题勘误**提案（可选流程，不直接改题；严禁用此命令批量灌整本答案书）。可用 `workbench --accept/--reject` 处理（默认直接发布新版本生效；纯改 `answer`/`analysis` 的提案写入解析层并留可撤销批次） |
| `solutions <import\|batches\|undo>` | **批量导入标准答案书/官方解析**到版本化解析层（不动源题卡、不清通过勾、默认不覆盖已有解析），支持 `--dry-run` 预览和整批 `undo` 撤销 |
| `edit-library <入库UUID \| Q-xxxxxxxx> [--file 补丁JSON] [--stem 文字 \| --stem-file 文件] [--option A=内容]… [--type T] [--body-mode text\|source_image] [--answer 文字 \| --answer-file 文件] [--analysis 文字 \| --analysis-file 文件] [--agent 助手名] [--dry-run]` | **直接编辑已入库题**并立即生成新版本生效。`--file` JSON 可含 `stem`/`options`/`question_type`/`body_mode`/`figures`/`regions`/`answer`/`analysis`；`--agent` 如实记录 AI 来源；`--dry-run` 只校验不写入 |
| `library-trash [--summary]` | 查看回收站（归档资料、已下架题目与计数） |
| `withdraw <题>` / `restore <题>` / `purge <题> --confirm` | 撤回入库（移入回收站）/ 从回收站恢复 / 永久删除（须显式 `--confirm`，不可恢复）；`<题>` 支持 UUID 或 `Q-xxxxxxxx` 短码，可一次多个 |
| `workbench [--limit N] [--from-agent 助手名] [--scope all\|solution_only\|face] [--images] [--accept ID]… [--reject ID]… [--accept-all \| --reject-all \| --clear] [--no-publish] [--dry-run] [--reason 说明] [--agent 助手名]` | 读待处理提案（真实总数、按助手汇总、谁在干活、人此刻在哪）；`--images` 附带题目原图/配图路径；可直接采纳/拒绝单条或批量处理（默认采纳题面提案后直接发布新版本生效，加 `--no-publish` 仅落草稿；`--clear` 是 `--reject-all` 别名），`--dry-run` 只预览 |
| `stage-figure --file <图片> [--question-id ID \| --publication-id UUID] [--action replace\|add] [--figure-index N] [--slot stem] [--caption 图题] [--note 说明]` | 暂存一张清稿图供老师并排对照；采纳前不改动草稿或入库题面 |
| `handoff --paper-id <UUID>` | 读取资料级交接单：汇总待审草稿题、存疑项、暂存清稿图与待核对提案（只读） |
| `whereami` | 问一句：老师此刻在看哪道题、有没有没保存的改动；你刚提的改动有没有被否决 |
| `ui [snapshot \| history \| wait \| status] [--full] [--focus ref] [--since N] [--timeout 秒]` | 只读查看当前软件界面文字树、最近操作/报错或等待界面变化（仅用于调试，见下文「看软件当前界面」） |
| `folders <list\|create\|rename\|move\|delete\|merge\|intersect\|delete-doc\|add\|remove\|sort\|reorder\|apply-tree\|custom-tree\|set-section\|paper\|tag-group\|undo>` | 直接查看和整理「我的文件夹」、资料节点位置（`paper:`/`book:` 自由归组）、文件夹并集/交集（`merge`/`intersect`）、删除资料文件夹（`delete-doc` 默认只删文件夹保留题）、书本纯数据驱动自定义目录（最多 8 层）、同级手动排序、整树 JSON 原子提交、教材章节目录（`section`）及标签个人分组，支持撤销并与前端双向同步 |
| `skill --topic 主题` | 与 MCP `skill_guide` 共用本机主题：`start` 导航、`fast` 快速结构化（整页直出）、`export` 豆包端到端成卷、`connect` 版本与连接、`intake` 录题、`multiquestion` 豆包手机版多题截图逐块录题、`question` 逐题工作流、`figures` 配图清稿、`library` 题库、`onenote-review` 批改。用 `skill --help` 查全部主题名 |
| `capabilities [--offline] [--profile core\|full] [--query 关键词] --json` | 从实际注册表查询命令及用法、MCP 工具及参数，联机时还检查主程序与插件 |
| `lan-status --json` | 只读查看局域网开关、实际监听、手写授权和本机设置地址，不生成配对码 |
| `mcp [--profile core\|full]` | 作为 stdio MCP 服务器运行（默认 `core` 仅暴露 已注册的核心工具，`full` 暴露全部工具；也可用 `TIYOUJU_MCP_PROFILE` 指定；`tools/call` 始终兼容全部工具） |

## 组卷导出（软件界面、CLI、MCP 都能直接导出）

本地提供 A4 分页预览、直接 PDF 与 Word 导出。**豆包等 Agent 直接用 CLI / MCP 导出，不必打开界面，也不必回复「请到软件里点导出」：**

```powershell
# 已保存的组卷草稿：一次导出 PDF + Word 到目录（文件名按卷名自动生成）
tiyouju export --draft <草稿ID> --formats pdf docx --out "D:\试卷\二单元练习"

# 没建草稿：直接按题号组卷导出（默认 PDF；--formats all = pdf + docx）
tiyouju export --questions Q-c65f1f5f Q-d75f1f5f --title "二单元练习" --document combined --formats all --out "D:\试卷\二单元练习.pdf"

# 题目卷 + 答案卷（两份 DOCX 打成一个 ZIP）
tiyouju export --draft <草稿ID> --formats split --out "D:\试卷\二单元练习"
```

- MCP 对应 `export_paper(draft_id | questions, formats=["pdf","docx"], out="D:\\试卷", title=..., print_options=...)`；返回每个文件的绝对路径、题数、页数与排版提示。MCP `core` 档位默认已包含 `list_drafts` / `get_draft` / `save_draft` / `export_paper`。
- 公式由服务端自动排版（与界面预览同一套 `QBRender` + `ExamExport` 代码，在无头 Edge/Chrome 里生成 KaTeX MathML），**调用方不需要也不应该自己拼 `rendered_fields`**；`/api/library/export-auto` 是给 CLI/MCP 用的入口（界面仍走原来的 `/api/library/export-pdf`、`/api/library/export-docx`）。直接 PDF 使用本机已有 Edge 或 Chrome，不经过打印窗口；缺少可用浏览器时说明原因，不自行安装或改系统配置。
- 常用参数：`--paper-spec a4|a3_2col`、`--document questions|answers|combined`、`--answer-layout inline|appendix`、`--option-layout auto|single_row|four|two|vertical|tab`、`--group-mode by_type|basket_order|handout_tree`、`--font-size 12|14|16`、`--answer-space auto|<毫米数>`（解答题留白可设 `0`）、`--origin/--no-origin`、`--student-info/--no-student-info`、`--scoring/--no-scoring`；更多设置用 `--print-options 设置.json` 传完整 `print_options`。
- `--out` 给目录（或省略，默认当前目录）时自动按卷名命名；`split` 文件名以 `.zip` 结尾；单格式也可直接给文件路径。CLI 会核对返回类型、题目数量与文件签名后再落盘，并输出可读路径；排版提示（如「选项较宽，Word 已用两列」）会随结果一起给出。
- 界面「组卷预览」仍可交互查看 A4 分页并导出；「分别导出题目卷与答案卷」下载含两份 DOCX 的 ZIP。默认省纸排版，也可尽量保持单题完整；选项可全卷设置自动、一行四项或两列，再按题覆盖，单题可另起页。这些选择与字号、解答留白、姓名班级栏、输出内容一起随草稿保存和读取。
- 实际文件生成并可读取后才报告导出完成；缺题、旧版本、缺图片或不支持的公式须说明并处理，不能漏内容后报成功。PDF 与 Word 的公式能力分别检查，不把格式失败说成所有导出都不支持。Word 的选项一律走制表位（无表格线/黑框），整题同页名单沿用服务端排版判断。不因导出开启 AI 功能、生成缺失答案或调用云端错误解释；明确选用的 AI 参考答案保留“未核对”标记。

## 资源社区（CLI 直接发布到内置题包社区）

`community` 命令组：把题库里的试卷/教材、文件夹或单题打成题包发布到内置资源社区（community.tiyouju.com）。后台打包上传，用 `tasks` 轮询进度；发布前先在软件里完成社区账号授权。

```powershell
# 查看本机连接的社区账号与角色（只读）
tiyouju community session

# 统计选定范围可分享的题数、链接/署名/备注数量（只读）
tiyouju community counts --paper "高一数学期末测试卷"

# 先在本地打成题包（不上传、不公开），核对题数与文件
tiyouju community export --paper <试卷/教材> --dest "D:\题包"

# 后台打包并上传到社区；--confirm-rights 为必填，版权由使用者本人确认
tiyouju community upload --paper <试卷/教材> --title "高一数学期末测试卷（必修第一册）" `
  --stage 高中 --subject 数学 --year 2026 --tag 集合 --tag 函数 `
  --originality compiled --price-yuan 0 --description "必修第一册期末测试卷，30 题" `
  --confirm-rights

# 单题分享：--question 只能选一道（UUID 或定位码）
tiyouju community upload --question <题目UUID> --title "一道函数题" --confirm-rights

# 查看进行中的任务与历史记录；取消正在进行的上传
tiyouju community tasks
tiyouju community cancel <task_id>
```

- 范围三选一：`--paper`（试卷/教材，可多次，名称/缩写/UUID）、`--folder`（目录文件夹，名称或 UUID）、`--question`（单题，只能一道）。`counts`/`export` 不支持单题；`upload` 按范围自动判定 `collection`（整卷/文件夹）或 `question`（单题）。
- `--confirm-rights` 必填：明确确认你有权分发这份题包，版权由使用者本人确认，助手不代勾。`--include-originals` 附带原卷文件时，还要再给 `--confirm-originals` 确认原卷版权归属。
- `--share-field` 可多次指定随题包带出的附加信息：`links` 链接、`display_name` 署名、`note` 备注；整卷范围额外允许 `drafts` 待核对草稿。默认不带这些附加信息。
- `--include-originals=false` 仍会带出题目必需的配图（选项图/线稿图），这是题面完整性所需，不是未公开原卷；整页试卷照片不会被打包。
- 上传是后台任务：`upload` 立即返回任务编号，`tasks` 看进度、题数、大小、链接与报错；`cancel` 只能取消还在进行的任务。历史记录里 `pending` 表示已提交、待社区审核。

## JSON 里的字段

`cards --json` 的每张题卡，以及 `show --json` 的开头部分：

| 字段 | 含义 |
| --- | --- |
| `id` | 题卡编号（写成 `#id` 来指定题卡） |
| `number` / `group` | 题号 / 所在分组（书里的章节） |
| `type` | `single_choice` 单选、`multiple_choice` 多选、`fill_blank` 填空、`true_false` 判断、`free_response` 解答、`unknown` 题型未定 |
| `type_blocked` | 题型还没定：这时不能通过、不能入库，先 `fix --type` |
| `origin` | 题源：题干前印的出处，单独存放，不算题干 |
| `state` | `waiting` 等待识读、`reading` 识读中、`green` 识读完成（不保证多次一致）、`yellow` 需核对、`red` 识读失败 |
| `approved_by` / `approval_agent` | `human`（人工通过）、`ai`（AI 通过，以及是哪个 AI）、`""`（还没通过） |
| `needs_check` | 是否需要逐题核对 |
| `issues` | 疑点，按重要程度排列 |
| `flags` | 原始标记（如漏切「可能和第 N 题在同一张卡里」、跨栏待核查、MinerU 切题原图卡） |
| `pages` | 本题覆盖的原页码（0 基） |
| `cross_page` / `multi_region` | 跨页 / 多区域题（优先复核跨页、双栏、漏切）；`regions` 为区域数 |
| `figures` / `figure_status` | 配图张数 / 配图检查结果（`blocked_missing` 可能漏图，`conflict` 配图冲突，`ok`，`confirmed_no_figure`） |
| `published` | 是否已经入库 |
| `text_source` | 文字从哪来：`mineru`（AI 助手读题时 MinerU 的初稿，还没人对照原卷核对）、`assistant`（AI 助手改过）、`human`（人改过）、空（看图读题模型读的） |
| `stem` | 题干 |

`status --json` 和 `config --json`：

| 字段 | 含义 |
| --- | --- |
| `keys` | 每家服务有没有填密钥：`mineru`、`minimax`、`modelscope`、`siliconflow` |
| `assistant_mode` | 是否是 AI 助手读题 |
| `reader` / `checker` | 实际读题、复核的服务和模型。选的那家没填密钥时，是替它读题的那家 |
| `chosen` | 设置里选的读题、复核（引擎名，`assistant` 表示 AI 助手读题） |
| `pending_change` | 刚改过的设置还没用上（从下一份新卷子开始） |
| `services` | 每家看图读题服务：`service`、`label`、`model`、`has_key`、`free`、`note`、`signup`（申请网址） |
| `missing` | 还缺什么：`mineru`（附 `signup`），或 `vision`（附免费的 `options`，以及 `or`：改用 AI 助手读题） |

`show --json` 还有这些字段：

- `options`、`answer`、`analysis`。
- `readings`：几次识读各自的写法（`a`、`b`、`c`）。
- `candidates`：候选图，每项包括 `number`（图几）、`page`（第几页）、`used_as`（用作哪里，空字符串表示没用上）。
- `images`：`crop`（原卷截图）、`candidates`（候选图编号截图）、`figures`（配图）的文件路径。

## 安装收尾的 JSON

`assistant-setup --json` 不连接题库 API，默认不修改电脑。完整收尾流程见 [install-finish.md](install-finish.md)。

| 字段 | 含义 |
| --- | --- |
| `software.installed` / `path` | 是否找到实际软件 EXE，以及其路径 |
| `software.version` / `version_verified` | 本机 EXE 的 Windows 产品版本及是否已核实，不使用源码版本代替 |
| `software.cli_path` | 与软件相邻的 CLI 路径，若存在 |
| `skill.status` / `bundled_path` / `target` | 配套技能状态、本机附带资源和目标目录 |
| `skill.backup` / `verified` | 覆盖前保留的备份与是否核实安装结果 |
| `desktop.status` / `path` / `target` / `backup` / `verified` | 本软件快捷方式的操作状态、路径、指向、备份和核实结果 |
| `desktop.requested` | 本次是否明确指定显示或隐藏；重复执行可核实已有状态，`changed` 为假时不宣称刚做了改动 |
| `questions` | 仍未选择的可选项，ID 为 `install_skill`、`desktop_icon`；结合用户已给出的选择处理，不重复询问 |
| `invitation` | 收尾时邀请用户继续发题的提示；助手应按实际能力和服务状态表达 |

默认报告中的可选设置不能代替用户同意。`--skill-dir` 必须是当前客户端已确认支持的绝对 skills 父目录；命令会安装到它下面的 `tiyouju`，不能用猜测目录。执行多项设置后按各项 `verified` 核实，不把软件安装等同于识读服务可用。

## 助手补标签与参考答案

先检查安装版 `tiyouju enrich --help`；旧发布包可能没有这些命令。本节是用户明确调用 CLI/MCP 的助手流程，由当前豆包工作版或当前助手自己完成，不需要豆包 API。用户明确要求为指定题目生成后，才启用所需开关；不趁安装或升级批量处理全部历史题。

**用户从答案解析窗口明确勾题补答案**时，走的是仅本次 `solution_scope:true` 任务，**无需打开全局 AI 标签/答案或自动生成开关**。用交接文本里的同一个 `job_id`：

```powershell
tiyouju enrich prepare <publication_id> --kinds answer --job-id <job_id> --agent <真实助手名> --json
# 实际查看返回的 local_images，逐小问解答
tiyouju enrich submit <job_id> --fingerprint <返回值> --result-file answer.json --agent <真实助手名> --json
```

结果 JSON 是 `answer` 与 `analysis` 两字段，不做 OCR、切题或审批。不要只领取后宣称已写回。若客户端无本机命令/MCP 能力，说明限制并交付逐题解答；不要让用户反复等。

`solution_scope` 结果写任务初稿，显示在答案编辑器；用户保存后才用于出卷。取消后的任务不能重新提交或新建任务顶替，已失效题面必须重新核对。现有、指纹有效的 AI 附加答案会自动预填编辑器缺失的原卷字段；已保存人工解析优先，原卷答案保留，初稿须保存后使用。只有普通附加标签/答案任务才遵循上文先启用对应功能的规则。

功能开关与独立答题 API 集中在“设置 → API 配置 → 标签与答案”，位于共用配置窗口中；旧 `/settings#ai`、`#api` 链接仍打开该分区。设置外层为“API 配置、显示与导出、数据备份与迁移、帮助、关于”五区，读题密钥和模型在同一窗口的“切题与读题”中。网页使用独立 API，CLI/MCP 协议保留。标签必须主动请求单题或明确批量范围，当前 `on_intake.tags` 始终为 false，不执行 `enrich auto --tags on`；旧版自动贴标签示例已作废。答案自动排队仍是兼容能力，仅在用户明确授权后设置。助手任务由当前助手继续领取，不代表豆包后台常驻。

```powershell
tiyouju features --json
tiyouju features --enable knowledge_tags ai_answer --json
tiyouju library "关键词" --json
tiyouju enrich tasks --ids <入库UUID> --json
tiyouju enrich prepare <入库UUID> --kinds tags answer --agent 豆包 --json
# 实际打开 local_images 中的原卷和配图；按 knowledge.points 选标签，自己解题并复核。
tiyouju enrich submit <标签任务UUID> --fingerprint <该任务指纹> --result-file tags.json --agent 豆包 --json
tiyouju enrich submit <答案任务UUID> --fingerprint <该任务指纹> --result-file answer.json --agent 豆包 --json
```

旧名称兼容协议的 `tags.json` 是 `{"tags":["当前目录中的知识点名称"]}`，选 1–3 个；它只保存待核对候选，不正式贴标，不能通过该协议创建新标签或提交方法范围。新标签与方法使用实际安装版支持的界面或结构化接口，不给旧 CLI 虚构 `tag_result` 参数。`answer.json` 是 `{"answer":"参考答案","analysis":"参考解析"}`，解析可省略。UTF-8 文件最多 256 KiB；不夹带题面、密钥、审核或任务身份字段。也可用 `--tags 标签1 标签2`，或 `--answer-file answer.txt [--analysis-file analysis.txt]`；任务 ID、指纹和助手名称由命令参数提供。

- `tasks` 返回 `tasks`、`total`、`limit`、`mode`、`message`。每项含任务 `id`、`publication_id`、`kind`、`executor`、`status`、`fingerprint`、`agent`、`enabled`、`stale`。关闭功能的任务仍可列出，但不能准备或提交。
- `prepare` 返回 `publication`（完整题面与入库版本）、每种任务一项的 `jobs`（`id`、`kind`、`fingerprint`、`prompt`）、`knowledge.points`（`point`、`chapter`）、`images` 和 `local_images`。CLI只下载同一道题的本机原卷截图和配图，原卷整页URL供需要时打开；MCP直接附截图与配图。
- 一次 `submit` 只交一个任务的标签候选或答案初稿；必须用它自己的指纹。`complete` 返回 `job.status=done` 与当前 `publication` 后才报告候选或初稿保存成功；不把 done 说成人工采纳或解答正确。过期版本、配图变化、关闭开关、已完成任务或目录外标签会拒绝；重新准备并核对，不强行覆盖。
- 内容保存为 AI 附加信息，记录真实助手来源，参考答案始终“未核对”。不使用 `fix --answer` 写入原卷答案，不因此打勾或撤销人工审核。
- 整批按用户指定的入库UUID领取，每个题目分别准备，每种任务分别提交。完成当前最多50项后再取下一批；不能把批量题目拼成一个任务结果。新题任务在成功入库后才创建，识读开始前不会有生成答案。

独立模型 API 是网页生成使用的途径，明确调用的 CLI/MCP 助手流程仍可独立执行。用户选择 API 后可推荐 DeepSeek，也允许其他服务。实际模型名按服务核实或由用户填写，不虚构“DeepSeek Pro”官方 ID，不自动调用收费测试或 OCR 读题模型。

## 助手和老师一起干活（完整题库权限：改题、提案、审核入库、撤回恢复）

助手可以领活、直接改已入库题、处理提案、审核入库、撤回/恢复/永久删除。先检查安装版 `tiyouju --help` 里有没有这些命令；现行 Eagle 界面没有单独的「助手工作台」入口，提案从助手对话里用 `workbench` 处理即可。

**权限与记录。** 助手拥有全部开放权限：未入库草稿继续走 `fix`/`approve`/`publish`；已入库题可直接 `edit-library`（题面/选项/题型/配图/原卷范围/答案解析，直接生成新版本生效），也可走可选提案 `propose` 再自行 `workbench --accept/--reject`（默认直接发布新版本生效）；审核通过、撤回、恢复、永久删除也都可调用。所有写操作都记录真实操作者（`--agent` / MCP 参数），AI 来源保持 AI 标识，不冒充人工；永久删除不可逆，确认目标后再加 `--confirm` / `confirm=true`。

```powershell
tiyouju claim --limit 20 --kinds tags answer --agent 豆包 --json
tiyouju release --job-id <任务UUID> --agent 豆包 --json
tiyouju edit-library <入库UUID> --stem "新的题干" --answer "参考答案" --agent 豆包 --json
tiyouju propose <入库UUID> --stem "新的题干" --agent 豆包 --json
tiyouju workbench --json
tiyouju workbench --images --json
tiyouju workbench --accept <提案ID> --agent 豆包 --json
tiyouju workbench --accept-all --agent 豆包 --json
tiyouju workbench --reject-all --from-agent 海鸥 --reason "改走批量解析导入" --agent 豆包 --json
tiyouju withdraw <入库UUID> --json
tiyouju library-trash --summary --json
tiyouju restore <入库UUID> --json
tiyouju purge <入库UUID> --confirm --json
tiyouju solutions import --file answers.json --dry-run --agent 豆包 --json
tiyouju solutions import --file answers.json --note "必修第一册" --agent 豆包 --json
tiyouju solutions batches --json
tiyouju solutions undo --batch-id <批次UUID> --json
tiyouju whereami --json
```

- `claim` 领一批活，每道活带一个到期时间（30 分钟）。助手中途没了（断网、崩了、关掉了），这道活自动回到池子里，别的助手能接着领；别人还占着、租约没到的活不会被抢走。干不完的用 `release` 主动交回。
- `edit-library` 直接修改已入库题并立即生成新版本生效，可改题面、选项、题型、正文模式、配图/原卷范围（用 `--file` 补丁 JSON）以及 `answer`/`analysis`（写入版本化解析层）。`--agent` 如实记 AI 来源（未改配图时不覆盖原有人工配图审核记录）。
- `propose` 是**可选**的提案通道：给已入库题交一份**单题**勘误提案，原题不动，等 `workbench --accept` 采纳后生效。采纳纯答案/解析提案时直接写入版本化解析层并留下可撤销批次；采纳题面提案默认直接 AI 审核通过并发布新版本生效（需要仅改草稿时可加 `--no-publish`）。同一个助手重复提一模一样的改法会被拒并带回理由。
- `workbench` 读待处理提案：返回全库真实待核对总数（不被截断）、按助手/类型汇总、谁在干活、采纳/不采纳次数、用户此刻在哪；`--images` 附带每条提案对应题目的本机原图/配图路径。单条用 `--accept <提案ID>` / `--reject <提案ID>`，批量用 `--accept-all` / `--reject-all`（`--clear` 同义）并可配 `--scope`/`--from-agent`/`--reason`；`--dry-run` 只预览不写入。
- `withdraw` / `library-trash` / `restore` / `purge` 覆盖撤回、查看回收站、恢复、永久删除；`purge` 必须 `--confirm` 且不可恢复，不要用它做默认清理（注：当前后端接口暂不记录这三个动作的 `--agent` 操作者字段）。
- `solutions import` 用于**批量写入整本标准答案书/官方解析**（每次最多 500 条，支持 UUID 或 `Q-xxxxxxxx` 短码）。严禁用 `propose` 循环提交几百条答案提案。务必先加 `--dry-run` 预检并抽样请老师确认：单选/多选/填空/判断题要把最终结果写入 `answer` 字段、过程写入 `analysis` 字段，切勿全塞进 `analysis` 导致“仅解析无答案”。默认 `--overwrite` 关闭以保护已有人工解析；入错可随时用 `solutions undo` 整批撤销（自动跳过老师后续手工改过的题）。
- 题卡后来改过、还没重新入库，或题库里的版本已经变了，旧提案就作废；用 `edit-library` 或按现在版本重新处理。
- `whereami` 问一句：用户此刻在看哪道题、有没有没保存的改动；你刚提的改动有没有被否决。**用户正在改的题别去碰（不领活、不覆盖其未保存改动）。**

### 看软件当前界面（只读调试）

用户说“这个按钮怎么灰了”“点了保存没反应”“界面卡住了”时，先看界面，不要靠猜。

```powershell
tiyouju ui                                  # 摘要：页面、弹窗、可操作项、禁用/隐藏原因、提示、最近操作
tiyouju ui snapshot --full                  # 连正文一起看
tiyouju ui snapshot --focus e12             # 只看某个 ref 所在的这一块
tiyouju ui --json                           # 原始快照（含 ref、bounds、hidden）
tiyouju ui history --limit 30               # 最近点击、请求、提示、控制台报错
tiyouju ui wait --since 37 --timeout 20     # 等界面变化（最多 25 秒）
tiyouju ui status                           # 有哪些页面连着、各自多新
```

MCP 对应 `look_at_screen` 和 `wait_for_screen_change`。

- 返回的是**文字界面树**，不是截图；`ref` 只对当前快照有效，界面变了要重新看。
- 这一版**只读**：不能点击、填写、按键，也不靠它代替接口操作。要改题、处理/采纳提案、审核、撤回或删除，直接用 `edit-library`、`workbench`、`withdraw` 等 CLI/MCP 命令。
- 密钥、密码框和 `.credential-secret-text` 会在页面与服务端各脱敏一次；不要把看到的 `••••` 当成真实值。
- 页面没有回应时，CLI 会明确说“页面没有回应”；这通常说明窗口卡住、正在加载，或停在系统对话框里。
- 看界面时窗口左下角会短暂显示「AI 正在看界面」；带 `--focus` 时对应控件会高亮 1 秒多，方便老师看到 AI 在看哪里。提示层不拦截鼠标，也不会进入快照。
- 协议与边界见源码仓库的 `docs/UI-BRIDGE.md`；安装包里以本页说明为准。

助手权限已全部开放：可直接改已入库题、处理提案（含题面）、审核入库、撤回/恢复/永久删除；写操作记录真实操作者，不冒充人工，永久删除前确认目标。现行 Eagle 界面没有独立「助手工作台」页面，不要指引用户去旧版入口。

## 整理题库文件夹 · 完整命令与示例

文件夹整理（自建文件夹树、题目归档、排序、教材 `section` 章节小节、试卷/教材名称与类型、标签管理里的个人分组）通过 `/api/library/folders`、`/api/library/tag-groups` 与 `PATCH /api/papers/<id>` **直接生效并支持撤销**，不会篡改正式题面或审核状态，且会与题库工作台网页自动双向同步。

```powershell
# 1. 查看完整文件夹树（我的文件夹、试卷、教材章节树、智能夹、排序、个人分组）
tiyouju folders list --json

# 2. 我的文件夹与资料归组：新建 / 建子夹 / 重命名 / 移动层级 / 手动排序 / 删除（最多 8 层）
tiyouju folders create "专题一 · 三角函数" --json
tiyouju folders create "恒等变换" --parent "专题一 · 三角函数" --json
tiyouju folders rename "恒等变换" "三角恒等变换" --json
tiyouju folders move "三角恒等变换" --json                     # 不传 --parent 移回根目录
tiyouju folders move book:<uuid> --parent "一轮复习" --json     # 把整本教材归入自定义主题夹
tiyouju folders move book:<uuid> --parent default --json       # 恢复到默认「教材版本」分组
tiyouju folders sort section:folders manual --json             # time_desc / time_asc / name / count_desc / manual / default
tiyouju folders reorder "专题一 · 三角函数" "基础篇" "提高篇" --json
tiyouju folders delete "三角恒等变换" --json

# 2.1 文件夹并集 / 交集（与前端拖拽三态一致；并集保留目标名称位置，交集新建同级文件夹）
tiyouju folders merge "提高篇" --into "专题一 · 三角函数" --json
tiyouju folders intersect "专题一 · 三角函数" "期中复习" --name "专题一 ∩ 期中复习" --json

# 2.2 删除试卷/教材资料文件夹（默认只删文件夹，题目保留在题库；显式加 --delete-questions 才下架题目）
tiyouju folders delete-doc <paper> --json
tiyouju folders delete-doc <paper> --delete-questions --json

# 2.5 书本自定义自由目录接管与整树原子提交（不改题目版本、支持 dry-run 与单步 undo）
tiyouju folders custom-tree <paper> on --json                  # 启用纯数据驱动自由目录（跳过硬编码页码表）
tiyouju folders apply-tree --file book-tree.json --root book:<uuid> --dry-run --json
tiyouju folders apply-tree --file book-tree.json --root book:<uuid> --sync-sections --json

# 3. 批量归档 / 移出题目（支持入库 UUID 或 Q-xxxxxxxx 短码）
tiyouju folders add "专题一 · 三角函数" Q-1a2b3c4d Q-5e6f7a8b --json
tiyouju folders remove "专题一 · 三角函数" Q-1a2b3c4d Q-5e6f7a8b --json

# 4. 整理教材/教辅章节与小节目录（直接写入，不新建版本且保留原有审核，支持撤销）
tiyouju folders set-section --section "第1节 公式法 · 例题" Q-1a2b3c4d Q-5e6f7a8b --json
tiyouju folders set-section --map-file section-map.json --json

# 5. 重命名试卷/教材或切换「试卷 ↔ 教材」
tiyouju folders paper latest --name "高中数学思想方法导引" --type book --json

# 6. 整理标签管理里的个人分组（不改动知识点上下级）
tiyouju folders tag-group list --json
tiyouju folders tag-group create "高一上期末复习" --tags "集合的概念" "基本不等式" --json
tiyouju folders tag-group add-tags "高一上期末复习" "函数的概念" --json
tiyouju folders tag-group remove-tags "高一上期末复习" "集合的概念" --json
tiyouju folders tag-group undo --json

# 7. 撤销最近一次文件夹或章节整理操作
tiyouju folders undo --json
```

## 配图版式与排版自检闭环（录题 → 挂图定版 → 自检 → 回调 → 提交）

录题时可一次把配图尺寸、排法、对齐、题干锚点、同行分组与图题编号设好，并用 `layout-check` 自检收敛，避免回桌面端逐题手调：

```bash
# 1. 挂图并设版式（宽度支持 mm 或栏宽百分比；--after 须精确命中题干原文，否则报错并返回前 5 条候选）
tiyouju figures latest 9 --use 1,2 \
  --width 1=62mm,2=40% \
  --mode 1=wrap,2=block \
  --align 1=right,2=center \
  --after 1="求 △AOB 的面积。" \
  --number 1=图3 --json

# 2. 只读读回当前配图版式（多轮调整前先读回，避免盲写覆盖；兼容别名 figure_layout）
tiyouju figure-layout latest 9 --json

# 3. 排版自检（默认 A4 单栏；A3 双栏加 --paper a3 --columns 2；兼容别名 layout_check）
tiyouju layout-check latest --cards 9 --paper a4 --columns 1 --json
# 若某图返回 wrap_downgraded=true，按 suggestion 缩小 width 或改 mode=block 后再次 layout-check，直到 ok=true

# 4. 整卷批量排版与整批撤销（单条非法不影响其余条目，返回 operation_id）
tiyouju figures latest --from-file layout.json --json
tiyouju layout undo latest --json
```

`layout.json` 示例（支持数组或 `{"items": [...]}`）：

```json
{
  "paper_size": "a4",
  "columns": 1,
  "items": [
    {"card": "1", "figures": [{"index": 1, "width": "62mm", "mode": "wrap", "align": "right", "after": "求 △AOB 的面积。", "number": "图1"}]},
    {"card": "2", "width": "45%", "mode": "block", "align": "center"}
  ]
}
```

## MCP 工具

`tiyouju mcp` 默认以 `--profile core` 运行，`tools/list` 暴露已注册的高频工具（含 `list_folders`、`list_tags`、`import_solutions`、`library_stats`、`get_question_detail` 等完整读写闭环）以降低上下文占用；需要列出全部工具时传 `tiyouju mcp --profile full` 或设置环境变量 `TIYOUJU_MCP_PROFILE=full`（无论何种 profile，`tools/call` 均向后兼容全部工具）：

- `skill_guide(topic)`、`capabilities(query)`、`lan_status()`：按主题读取操作指南、按关键词核对本档位版本/工具、只读检查局域网共享与白板权限（不返回配对码）
- `status`、`start_app`、`list_papers`
- `configure_reading(reader, checker, minimax_plan)`：同 `config`，不传参数只看现状
- `fast_intake_paper(paths=[...], paper=..., book=false, parse_mode="auto"|"native"|"mineru", strategy="auto"|"block_guided"|"vision_then_snap", allow_cloud=true, budget=..., timeout≤900)`：**大卷/后台推荐快速结构化试卷**。上传（`scan_only=1`）或指定已有试卷 → 启动 `mode=fast` 整页直出 → 等完成 → 返回 `paper`、`done`、`stage`、`elapsed_seconds`、`job`、`fast`（`strategy`/`requested_strategy`/`snapped_pages`/`flagged`/`reread`/`reread_limit`/`pages`）、`summary`、`cards`、`todo_numbers`。必须显式 `allow_cloud:true` 且模型支持看图；先落待核对题卡，随后由助手核对并直接 `approve_cards` / `publish_paper`。`strategy="vision_then_snap"` 零等待纯视觉并在块到后只做本地题框/配图校准；`done:false` 时用 `paper` 再调可继续等/续跑；`failed` 可加 `budget` 从已完成页续跑
- `upload_paper(paths, book, parse_mode="auto"|"manual"|"native"|"mineru", allow_cloud=false, cut_only=false, scan_only=false, archive_only=false)`、`wait_paper(paper, timeout≤600)`（返回含 `stage`、`remaining_source_image_count`、`stalled_seconds` 与 `stalled`，提前返回时无需再补调 `list_cards(summary=true)` 判断剩余原图题）；常规小卷看图直录传 `parse_mode="manual"` 或 `scan_only=true`，大卷快速结构化优先 `fast_intake_paper`。`scan_only=true` 仅生成原页和 `blocks` 并停在 `READY`，跳过自动切题；只有显式 `allow_cloud:true` 或 `parse_mode="mineru"` 才调用 MinerU。
- `confirm_paper_structure(paper)`：`needs_grouping` 时确认题号重启的资料属于同一份（重复题号分属不同题组）继续切题；多份资料要拆分交用户。
- `get_paper_pages(paper, pages, grid=false)`：导出原页高清图（单次最多附加 8 张），`grid=true` 时叠加 `0–1000` 归一化网格。
- `get_paper_blocks(paper, pages)`：返回 MinerU/本地文字版面块及 `bbox`、`table_markdown` 与 `structure`。
- `cut_questions(paper, questions, snap_blocks=false, replace_scope="none", ...)`：助手批量切题（适合助手亲自看图直录，无需软件看图 Key），双轨支持直接录入文字或保留原图；原卷已有版面块时 `snap_blocks=true` 自动纯本机把粗框与配图吸附到版面块；严格保护已通过/已入库/已编辑题卡，支持撤销。
- `edit_question_layout(paper, action="regions"|"renumber"|"split"|"merge"|"undo", ...)`：微调原卷范围、改号、拆合或撤销布局/批量切题操作。
- `read_cut_questions(paper, cards, wait=false)`：把原图题卡提交给软件内置看图模型进行识读。
- `list_cards(paper, filter, summary)`、`show_card(paper, card | cards)`：返回文字，以及原卷截图（有候选图时是编号截图）和配图；`summary=true` 只返回统计摘要；`cards` 数组一次看多道题（如 `cards=["3","5","12"]`，试卷详情只查一次，图片一并返回）
- `batch_fix_cards(paper, items, force=false)`：批量修改多道草稿题（单次最多 500 条），逐条返回成功/失败明细并严格拒绝已入库题（`published_card_readonly`）
- `fix_card(paper, card, stem, options, type, answer, analysis, origin, section, links, clear_links)`：`options` 里值为空字符串，表示删掉这个选项；`section` 设置章节小节目录；`links` 设置参考链接，`clear_links=true` 清空
- `set_question_links(ref, links, clear_links)`：查看或设置已入库题的参考链接；不改题面、不生成新版本
- `set_question_annotation(ref, name, note, clear_name, clear_note)`：查看或设置已入库题的名称与备注；不改题面、不生成新版本
- `export_question_annotations(path)`、`import_question_annotations(path, overwrite=false, dry_run=true)`：轻量导出/导入名称、备注和链接；默认只预览导入
- `clear_ai_answers(questions | paper | group_id | all, apply=false)`：批量清除 AI 参考答案，默认只预览；执行留批次
- `regroup_questions(refs, group_id | group_title, dry_run=false)`、`undo_metadata_batch(batch_id)`：变更已入库题的题组归属（保留审核状态），或整批撤销清除/改组
- `set_figures(paper, card | cards, use | keep | none | replace_figure | add_figure, captions, widths, modes, aligns, anchors, rows, numbers, span_columns, paper_size, columns, from_file, items)`：处理配图与版式。**`cards` 数组 + `none=true` 可一次确认多道题无图**（如 `cards=["8","10","13"], none=true`；其余动作一次一个 `card`）。单题可传 `widths`/`modes`/`aligns`/`anchors`/`rows`/`numbers`（与 UI 共用清洗语义；同参幂等；越界宽度/未命中锚点/A3 跨栏 wrap 直接报错并返回错误码与候选）；`replace_figure`（如 `{"1":"C:/clean.png"}`）用本地图片替换配图、`add_figure`（如 `{"stem":"C:/clean.png"}`）新增本地配图，可同次传 `widths`/`modes`/`aligns`/`anchors`/`rows`/`numbers`/`span_columns`/`captions` 一次生效，已入库题单次生成新版本；整卷批量可省 `card` 传 `items` 或 `from_file` 并支持 `edit_question_layout(action="undo")` 整批回滚
- `export_question_figures(folder | question, out_dir)`：只读导出一个题库文件夹（`folder` 名称/ID 或 `paper:`/`book:`）或一道入库题的全部配图到 `out_dir` 的 `原图/`，生成 `manifest.json` 与空的 `清稿/`；不改题库
- `apply_question_figures(manifest, from_dir, only, apply=false)`：把 `清稿/`（或 `from_dir`）里处理好的图片批量回填；默认只预览不写入，`apply=true` 才替换并给每题生成新版本（保留旧版本与原图注/槽位/版式）；`only` 可按配图编号或题目编号筛选
- `get_figure_layout(paper, card)`：只读读回本题每张配图的 `index`/`slot`/`width_mm`/`mode`/`align`/`anchor`/`row_group`/`number`/`caption` 及锚点候选
- `check_layout(paper, cards, paper_size, columns, seal_line)`：配图排版自检，逐图返回 `wrap_downgraded`/`width_ratio`/`remaining_text_mm`/`page_break_risk`/`column_conflict`/`suggestion`
- `approve_cards(paper, cards | green)`、`approve_text_direct_cards(paper, apply=false)`、`unapprove_card(paper, card)`、`reread_card(paper, card)`：后者默认只预览纯文字直切题的批量 AI 通过，`apply=true` 才通过并入库
- `publish_paper(paper)`、`library_stats(paper)`、`search_library(keywords, paper, folder, type, review, answer, tag, sort, offset, exclude_used_days, has_analysis, untagged, limit)`（`search_library` 返回带 `figure_count`）
- `locate_question(ref)`、`get_question_detail(ref)`、`list_tags(kind)`、`scan_duplicates()`、`link_questions(parent_id, child_id, relation_type, sort_order, note)`、`unlink_questions(parent_id, child_id, relation_type)`、`get_question_tree(publication_id)`、`bind_variants(question_ids)`、`unbind_variant(question_id)`
- `list_onenote_notes(paper, q, limit)`、`read_onenote_note(ref, include_images=true, max_pages=3)`、`open_onenote_note(ref)`、`create_onenote_note(ref)`：完整覆盖 OneNote 笔记只读总结与跳页/建页（不删不改原笔记）
- `list_exam_usage(limit)`、`list_drafts()`、`get_draft(draft_id)`、`save_draft(title, question_ids, draft_id, print_options)`、`export_paper(draft_id | questions, formats, out, title, print_options, paper_spec, document)`、`create_backup(dest, papers, folders)`：`export_paper` 服务端自动排版公式并导出 PDF / Word / 分卷 ZIP，返回可读文件绝对路径
- `configure_features(enable, disable)`：不传选项只看开关；按明确生成需求启用所需的 `knowledge_tags`、`ai_answer`
- `configure_enrichment_auto(tags, answer)`：不传只看现状；当前 tags 保持关闭，标签只主动请求；答案自动排队仅在明确授权后设置，不暗自开功能、改模型或处理旧题。
- `list_enrichment_tasks(ids, limit≤50)`、`prepare_enrichment(publication_id, kinds, agent)`：准备后当前助手自己看图、选标签或解题
- `submit_enrichment(job_id, fingerprint, agent, tags | answer, analysis)`：只交一种任务的知识点候选或答案初稿；候选须人工采纳，初稿须核对并保存。
- `claim_work(limit, kinds, agent, ids)`、`release_work(job_ids, agent)`：领活与交回；每道活带到期时间，别人租约没到的活抢不走
- `propose_question_change(publication_id, agent, stem, options, type, answer, analysis, origin)`：给**已经入库**的题交一份**单题**勘误提案（可选流程，不直接改题；严禁用此工具批量灌整本答案书）
- `edit_library_question(ref, stem, options, question_type, body_mode, figures, regions, answer, analysis, agent, dry_run=false)`：**直接编辑已入库题**并生成新版本；支持题面/选项/题型/配图/原卷范围/答案解析，`agent` 记录 AI 来源，`dry_run=true` 只校验预览
- `import_solutions(items, overwrite, dry_run, note, agent)` / `list_solution_batches(limit)` / `undo_solutions(batch_id)`：批量将标准答案书/官方解析写入解析层，不动源题卡、不清通过勾、默认不覆盖已有解析，支持先 `dry_run=true` 干跑预览及整批撤销
- `read_workbench(limit, agent, scope, include_images=false, max_images=12)`：读待处理提案（真实总数、按助手汇总、谁在干活、人此刻在哪）；`include_images=true` 时 MCP 会附上题目原图/配图内容块（默认 `limit=10`、最多附带 `max_images` 张以防撑爆上下文）
- `decide_workbench_proposal(proposal_id, action, publish=true, by, reason)`：采纳或拒绝一条待处理提案（含题面/解析改动；默认直接发布新版本生效，记录 `by` 操作者）
- `decide_workbench_batch(action, scope="all", proposal_ids, agent, publish=true, by, reason, dry_run=false)`：批量采纳/拒绝待处理提案（默认直接发布新版本生效）；`dry_run=true` 只返回匹配数量与清单
- `list_library_trash(summary=false)`：查看题库回收站（可只取计数）
- `withdraw_library_question(refs)` / `restore_library_question(refs)`：撤回入库到回收站 / 从回收站恢复（支持 UUID 或 Q-短码）
- `purge_library_question(refs, confirm)`：永久删除回收站里的题目，必须显式 `confirm=true`，不可恢复
- `stage_figure_restoration(staged_path, question_id | publication_id, action, figure_index, slot, caption, note, source_asset, agent)`：暂存一张清稿图供老师并排对照（采纳前不改动原图）
- `material_handoff(paper_id)`：读取某份资料的交接单（待审草稿、存疑项、暂存清稿图与待核对提案一屏汇总）
- `where_is_the_teacher()`：问人此刻在看哪道题、有没有没保存的改动，以及我提的改动有没有被否决
- `look_at_screen(detail, focus, wait, tab)`、`wait_for_screen_change(since, timeout, tab)`：只读查看软件文字界面树或等待界面变化（仅用于界面调试，不用于操作题库）
- `list_folders()`：查看全部文件夹树（我的文件夹、根目录资料、试卷夹、教材章节树/自定义目录、智能夹、排序、标签个人分组）
- `manage_folder(action, ...)`：直接新建/重命名/移动我的文件夹或 `paper:`/`book:` 资料节点、同级手动排序(`reorder`)、切换书本自定义目录(`set_custom_tree`)、文件夹并集(`merge`: `source_id` + `target_id`)、交集(`intersect`: `source_id` + `target_id`，可带 `name`)、删除资料文件夹(`archive_doc`: `doc_id`，默认只删文件夹不删题，`delete_questions=true` 才把题目移入回收站)、批量归档/移出题目、设置排序、撤销（最多 8 层）
- `apply_folder_tree(tree, root, mode, takeover, set_manual_sort, sync_sections, dry_run)`：一次性原子提交整棵多级目录树（支持空目录、树内挂载资料、稳定复用 ID 及单步 `manage_folder(action="undo")` 撤销）
- `set_question_sections(section, question_ids | items)`：批量整理已入库题目的教材章节/小节目录，直接生效且支持 `manage_folder(action="undo")` 撤销
- `update_paper_folder(paper, name, material_type)`：重命名试卷/教材或切换 `exam` / `book`
- `manage_tag_groups(action, ...)`：整理标签管理里的个人分组及组内标签（支持 `undo`）

AI 的名字默认取 MCP 客户端的名字。
