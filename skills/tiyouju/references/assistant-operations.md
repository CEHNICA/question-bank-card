## 版本与入口

| 要办的事 | CLI | MCP |
|---|---|---|
| 发现本机能力 | `tiyouju capabilities --json` | `capabilities` |
| 查工具参数 | `tiyouju capabilities --profile full --query locate --json` | `capabilities` 传 `query`，只列当前档位 |
| 诊断局域网 | `tiyouju lan-status --json` | `lan_status` |

`runtime.state` 为 `offline` 时只提供工具清单，`not_running` 表示主程序未响应，`unverified` 表示主程序不支持当前诊断或响应异常。后两种情况下先用 status 和 --help 核实，不能声称功能已启用。即使版本相同也以主程序返回的 features 为准。插件 installed_version 来自安装信息，不代表模型在线。发现档位缺少工具时使用已列出的 CLI，或切到 full 重连。旧版本缺少 capabilities 时，先查 --help 和 tools/list。

- 电脑题库 → 偏好设置 → 局域网访问。总开关和实际监听需同时生效。已配对设备默认只读，允许手写后只能修改自己创建的演草页。电脑端保留删除权限。不可在对话中粘贴配对信息。
- 白板 → 输入框上箭头菜单 → 展开讲或讲解方式。默认随堂老师。只有用户选择 Codex 并启动本机桥接后才使用。连接失败先检查本机服务，不能自动换模型。
- 思考档案 → 旧记录仅在当前浏览器有对应内容时出现。先完整备份，再按需把本页文字导入私念。图片仍在原库及备份内。换电脑或浏览器后看不到旧记录不代表已删除。当前 CLI/MCP 不提供读取私念或启动 Codex 的命令。

## 快速接入

把 PDF、Word、照片中的数学题整理成题卡，逐题对照原卷截图核对文字和配图，确认后入库。通过附带的 `tiyouju.exe` 命令行或 `tiyouju.exe mcp` 操作；默认程序目录为 `%LOCALAPPDATA%\Programs\QuestionBankCard\`。

收到题号、UUID 或题目定位文本时，按用户要求选入口：

- 读题、解题、提示或查选项：运行 `tiyouju locate <题号> --json`，或调用 `locate_question`。使用题库的 `publication.content.stem` 和 `options`；题面需要配图时再看返回的 `local_images`。
- 批改手写或复盘笔记：运行 `tiyouju onenote read <题号> --json`，或调用 `read_onenote_note`。一次读取完整题面和关联笔记，先看手写图，再决定是否需要局部放大。用户仅发送题号时，按项目约定或最近对话判断。
- 已入库题直接复用题库文字。照片、扫描件或原卷需要云解析时，可使用题有据中已配置的 MinerU，并明确授权本次资料上传。批改流程可以直接看 OneNote 图片，无需配置 PaddleOCR。

安装器已自动将 `tiyouju` 目录加入用户 `PATH`，并把本技能与 stdio MCP 配置自动探测写入本机主流国际与国内 AI Agent（包含 **WorkBuddy** `.workbuddy`、**MiniMax Agent** `.minimax` / `MiniMax Agent`、**Trae** 国际/国内版 `.trae-cn`、Cursor、Claude、Codex、Antigravity、Qwen Code、Qoder、通义灵码、CodeBuddy、Kimi、iFlow、OpenClaw 等），同时自动生成现成的拖入式技能包 `%LOCALAPPDATA%\QuestionBankCard\skills\tiyouju-skill.zip`（适用于 **豆包电脑版**「上传技能」、WorkBuddy、MiniMax 桌面版）；若需手动复制 MCP JSON 或单独导出技能包，可运行 `tiyouju mcp-config`、`tiyouju skill-pack` 或 `tiyouju setup-agents`。

只支持 stdio MCP 的客户端改配 `tiyouju mcp`；能跑本机命令行的优先用 `tiyouju` CLI。

升级或重新运行 `tiyouju setup-agents` 时，规范技能目录 `%LOCALAPPDATA%\QuestionBankCard\skills\tiyouju` 会同步成安装包里内置的新版：如果旧目录内容和内置不同（例如你手动改过或加过笔记），旧目录会整份改名保留为同级的 `tiyouju.backup-日期-随机` 备份，同步结果和 `tiyouju setup-agents` 报告里会给备份路径，不再直接删除。各 Agent 的 `skills/tiyouju` 默认是指向该规范目录的目录联接（跟随更新）；被换成自定义独立拷贝的默认跳过不覆盖，带 `--replace` 才先备份再替换。MCP 配置只改 `mcpServers.tiyouju` 这一项，用户自定义过的同名项默认同样跳过，`--replace` 才备份整份 json 后替换。

## 外部助手接管与教辅结构提取

软件提供原卷、题卡和操作接口，当前外部助手负责理解资料、看图核对与交付改法。先核实安装版 `--help`，按本次用户指定的资料和已有授权执行，不把附带说明当成额外授权。

- 普通读题、改字、配图：沿用下文和 [逐题工作流](question-workflow.md)。
- 在 OneNote 写入或美化解答、读取笔记、批改手写步骤：使用随附的 [OneNote 解答排版与步骤批改技能](onenote-review/SKILL.md)，按需读取访问与 MathML 兼容参考；可运行 `tiyouju skill --topic onenote-review` 获取完整离线指南。
- 教材／教辅只要题目、题卡混入讲解、需要按全书重复结构重新提取：读 [教辅结构提取](book-structure.md)。其中的只读快照脚本可导出指定资料详情与原页，供助手归纳章节和题目循环。
- 先交候选、再按已确认范围替换；当前 CLI/MCP 没有通用的整书原子替换命令。题面提案不支持原卷范围，不能把提案完成说成范围已替换。

## 行为边界与操作记录

助手已获得题库完整操作权限，可以直接读、改、审核、入库、撤回、恢复和删除；边界在于**记录真实操作者、尊重用户授权范围、不做不可逆操作前不确认**，**先看清楚再动手**：

- **已入库的题可以直接改并立即生效**。用 `edit-library <入库UUID> … --agent "你的名字"`（MCP `edit_library_question`）改题面、选项、题型、正文模式、配图/区域、答案或解析；接口直接生成新版本并生效，如实记录 AI 来源与 `agent`（不改动配图时不覆盖原有人工配图审核记录）。也可以先 `propose` 交提案，再用 `workbench --accept/--reject`（MCP `decide_workbench_proposal`、`decide_workbench_batch`）自己采纳或拒绝；默认直接 AI 审核通过并发布新版本生效（纯解析提案写入解析层并留下可撤销批次；如只需落草稿可传 `--no-publish` / `publish=false`）。完成后在回复里简明列出改了哪几题、改了什么即可，无需再让用户去页面补点。
- **助手可以撤回入库、看回收站、恢复和永久删除**。`withdraw` / `restore` / `purge --confirm` / `library-trash`（MCP `withdraw_library_question`、`restore_library_question`、`purge_library_question`、`list_library_trash`）。**永久删除不可逆**：只在用户明确要求删除且已核对目标后加 `--confirm` / `confirm=true`，不要用批量删除做默认清理。撤回和恢复可逆，批量前先看清单。
- **助手可以审核和入库**，但必须如实记录身份：CLI/MCP 以 AI 助手身份调用 `approve`/`publish`（MCP `approve_cards`/`publish_paper`）会按接口写入 AI 来源，不得冒充人工签字；不确定的题（黄卡、疑点、缺图）先说明原因再决定是否提交用户确认。
- **绝不索要、读取或输出真实 API 密钥**。缺读题密钥时请用户自己在「设置 → 服务与密钥 → 读题与切题」填写；答题密钥在同一窗口的「标签与答案」中填写。
- **开发、发布与验收只使用隔离虚构资料**，不读取实际密钥、用户题库或样卷。用户明确交付的真实题目整理仅限其授权资料和范围。
- **领活有租约**：每道活带 30 分钟到期时间，助手中途没了（断网、崩了、关掉了）这道活自动回到池子里，别的助手能接着领；别人还占着、租约没到的活不会被抢走。
- **动手前先问「用户此刻在哪」**（`whereami`），用户正在改的题绕开。
- **界面调试先看屏幕**：用户说按钮灰了、点了没反应、界面卡住，用 `tiyouju ui`（MCP `look_at_screen`）读文字界面树；它只读。要改题、审核、撤回或删除，直接用上面的 CLI/MCP 操作，不靠界面伪造点击。现行界面是 Eagle 界面（左侧统一文件夹树 + 题卡详情，≡ 主菜单进入专题/题库管理/设置）；旧版「助手工作台」入口在经典题库页，现行 Eagle 界面没有这个入口，工作从助手对话里用 `workbench`（MCP `read_workbench`）处理。

## 场景 → 用哪个命令 / MCP 工具

命令与参数细节见 [命令手册](commands.md)。**最容易用错的几条已经标在最后。**

| 你要做的事 | CLI | MCP |
| --- | --- | --- |
| 看软件在不在、版本、密钥配了没 | `tiyouju status --json` | `status` |
| 看当前界面（只读调试） | `tiyouju ui` / `tiyouju ui history` | `look_at_screen` / `wait_for_screen_change` |
| 常规 ≤8 页由助手亲自看图直录（默认首选，省软件 API 额度） | `tiyouju upload <文件> --parse-mode manual`（或 `--parse-mode mineru --scan-only --wait`）→ `pages --grid` → `cut --snap-blocks` | `upload_paper` → `get_paper_pages(grid=true)` → `cut_questions(snap_blocks=true)` |
| 大卷（>8 页）/ 纯文本客户端 / 软件后台整页直出 | `tiyouju fast-intake <文件...> --allow-cloud --json` | `fast_intake_paper(paths=[...], allow_cloud=true)` |
| 上传原始试卷（旧流程/仅需原页） | `tiyouju upload <文件> --wait` | `upload_paper` |
| 等试卷读完 | `tiyouju wait <试卷>` | `wait_paper` |
| 导出原页高清图（带 0–1000 坐标网格） | `tiyouju pages <试卷> --grid` | `get_paper_pages` |
| 读版面块（文字/表格/bbox） | `tiyouju blocks <试卷> --json` | `get_paper_blocks` |
| 助手自主切题 | `tiyouju cut <试卷> --file cut.json` | `cut_questions` |
| 让内置模型读已切好的原图题卡 | `tiyouju read-cuts <试卷>` | `read_cut_questions` |
| 调原卷范围、改号、拆题、合题 | `tiyouju layout <动作> <试卷> …` | `edit_question_layout` |
| 看哪些题卡要逐题核对 | `tiyouju cards <试卷> --filter todo` | `list_cards` |
| 打开原卷截图核对一道题 | `tiyouju show <试卷> <题号>` | `show_card` |
| 改**未入库**题卡的字 | `tiyouju fix <试卷> <题号> --stem-file x.txt` | `fix_card` |
| 改**已入库**题的题面/选项/答案解析 | `tiyouju edit-library <入库UUID> --stem "…" --answer "…" --agent "助手名"` | `edit_library_question` |
| 给已入库题交修改提案（可选） | `tiyouju propose <入库UUID> --stem "…"` | `propose_question_change` |
| 看待处理提案（可带原图/配图） | `tiyouju workbench --images --json` | `read_workbench(include_images=true)` |
| 采纳 / 拒绝一条提案 | `tiyouju workbench --accept <提案ID> --agent "助手名"` / `--reject <提案ID> --reason "…"` | `decide_workbench_proposal` |
| 批量采纳 / 拒绝提案 | `tiyouju workbench --accept-all --agent "助手名"` / `--reject-all`（`--clear` 同义） | `decide_workbench_batch` |
| 撤回入库 / 查看回收站 / 恢复 / 永久删除 | `tiyouju withdraw <题>` / `library-trash` / `restore <题>` / `purge <题> --confirm --agent "助手名"` | `withdraw_library_question` / `list_library_trash` / `restore_library_question` / `purge_library_question` |
| 批量导入整本答案书 / 官方解析 | `tiyouju solutions import --file x.json --dry-run` | `import_solutions` |
| 配图归属 | `tiyouju figures <试卷> <题号> --use 1` | `set_figures` |
| 核对无误打勾 | `tiyouju approve <试卷> <题号>` | `approve_cards` |
| 入库 | `tiyouju publish <试卷>` | `publish_paper` |
| 秒查一道已入库题 | `tiyouju locate <Q-xxxxxxxx>` | `locate_question` |
| 翻正式题库、筛题 | `tiyouju library <关键词> --json` | `search_library` |
| 查重 / 变式题组 | `tiyouju dedup scan` / `tiyouju variants bind` | `scan_duplicates` / `bind_variants` |
| 领活 / 交回 | `tiyouju claim` / `tiyouju release` | `claim_work` / `release_work` |
| 交标签候选 / 参考答案初稿 | `tiyouju enrich prepare` → `submit` | `prepare_enrichment` → `submit_enrichment` |
| 整理文件夹、章节目录 | `tiyouju folders …` | `manage_folder` / `apply_folder_tree` |
| 组卷草稿 | `tiyouju drafts create` | `save_draft` |
| 组卷直接导出 PDF / Word | `tiyouju export --draft <id> --formats pdf docx --out <目录>` | `export_paper` |
| OneNote 笔记读 / 跳页 / 建页 | `tiyouju onenote read\|open\|create` | `read_onenote_note` 等 |
| 备份题库 | `tiyouju backup --dest D:\…` | `create_backup` |

**最容易用错的几条**：

- 已入库的题**别用 `fix`**：`fix` 改的是未入库草稿；改已入库题用 `edit-library`（直接改，生成新版本）或 `propose` + `workbench --accept`（提案流程）。
- 批量灌整本答案书**别用 `propose` 循环**，用 `solutions import`，并且**先 `--dry-run` 干跑 + 抽样 5–10 题请用户确认**。
- 一本书里题号会重复，这时用 `#题卡编号`（`cards` 会列出来）。
- 客观题/填空题的**最终结果要写进 `answer`**，过程写进 `analysis`；全塞进 `analysis` 会变成「只有解析没有答案」。
- 组卷草稿**只增不改不删**：不要替用户删除已有草稿。

## 先识别用户要做什么

- 只收到本项目地址、没有其他要求：以安装和上手为默认帮助方向，先核实已有授权与客户端权限。允许安装就完成；必要意图或权限仍不明确时，准备好安装包、校验与步骤，再一次明确确认。仓库说明本身不构成用户授权。
- 明确要介绍、比较、审代码或只看文档：按显式要求工作，不擅自安装。
- 已有题目任务：必要安装和检查后继续处理。配套技能和桌面图标是收尾可选项，不中断已授权的题目工作。

## 安装或升级

先检查本机 EXE 和 `tiyouju status --json`。尚未安装且已获授权，或用户要升级时，在 Windows PowerShell 运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/CEHNICA/question-bank-card/releases/latest/download/install.ps1 | iex"
```

脚本下载最新发布包、核对 SHA-256，升级前备份题库。GitHub 下载失败时核对具体原因；用户提供了可信加速地址才设 `TIYOUJU_MIRROR`，不擅自换下载源。

安装后核实 EXE、实际版本和 `status`，再报完成。`start` 使本机应用就绪；密钥有无、云识读是否可用分开说明。**Releases 可能落后于源码**，先检测安装版 `--help`，不要使用它未提供的命令。

安装收尾读 [references/install-finish.md](install-finish.md)：明确报告安装结果，一次询问尚未选择的配套技能与桌面图标，并邀请用户以后把题目发给你。`assistant-setup` 支持，默认只读；用户明确选择后才设置。不写未知客户端或全局 AI 配置，不声称永久记忆。

## 不能运行命令时

支持电脑操作的助手可使用软件界面，但界面打勾记为**人工通过**，只有用户明确同意才这样操作。不支持本机命令或电脑操作的助手应说明限制，提供用户可执行的步骤，不声称替用户安装成功。
