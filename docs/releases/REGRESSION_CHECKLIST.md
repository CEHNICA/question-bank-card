# 发版回归清单（N5：更新后问题是否修好，必须可核对）

> 用途：每个版本打包前，先跑「自动化门禁」，再按「社区反馈矩阵」做手动冒烟。
> 每条反馈都要能指到：自动化测试文件（证据）或手动步骤（现象 → 预期）。
> 发版说明（`docs/releases/release-notes-v<版本>.md` 与 `CHANGELOG.md`）里写到的每条修复，
> 都必须在本清单里有对应勾选项，避免「更新了但问题还在、也说不清修没修」。

## 一、自动化门禁（打包前必须全绿）

| 门禁 | 命令 | 覆盖 |
|---|---|---|
| 前端单测 | `npm test`（= `node --test frontend/test_*.js`） | 列表渲染、筛选、撤销、标签星级、快捷键、提示文案等纯前端行为 |
| 后端测试 | `cd backend && python manage.py test core` | 读题/答题路由、模型报错、标签星级落库、错题与导出、迁移与校验 |
| 官网文案 | `python website/tools/check_hero_copy.py`；`node website/test_version_inject.mjs` | 官网首屏文案不被误删、版本号注入正确 |

基线（本轮）：前端 `node --test frontend/test_*.js` **954 通过 / 0 失败 / 0 跳过**；后端 `manage.py test core` **3741 通过 / 12 跳过 / 0 失败 0 错误**；官网 `check_hero_copy.py` ALL CHECKS PASSED、`test_version_inject.mjs` 13/13。原先两个依赖 `espree` 传递依赖的测试已改为复用零依赖的 `test_eagle_source.js` 抽取助手，干净环境（不装 `npm install`）即可跑通。

## 二、社区反馈矩阵（N1–N10）

### N1 题库列表滚动位置丢失（群：小红薯6089C18C、少陵清风附和）

- **现象**：改标签 / 星级 / 答案等只重画卡片的操作后，列表跳回第一题；找题要从头滑。
- **状态**：已修（v3.5.8 之后本轮）。
- **自动化证据**：
  - `frontend/test_eagle_list_scroll_preserve.js` —— 筛选没变时保留滚动锚点；筛选变了才回顶部。
  - `frontend/test_eagle_view_mode.js` —— 工具栏卡片/紧凑两种视图可切换，偏好存本机，切换保留位置，渲染按模式分发模板。
  - `frontend/test_eagle_first_batch.js` —— 首批先画 + 后台补拉，补完不动屏幕。
  - `frontend/test_eagle_book_section_load.js` —— 目录分段补拉后重画不丢位置。
  - `frontend/test_inspector_return_position.js`、`frontend/test_nav_return.js` —— 返回归位。
- **手动冒烟**：
  1. 题库滚到第 30 题左右，点一张题卡打标签 / 评星 → 列表停在原题卡附近，不回顶部。
  2. 工具栏「卡片 / 紧凑」切换视图 → 重画后停在原题附近；刷新页面后偏好保持。
  3. 换目录、换关键词搜索 → 列表回到顶部（这是筛选变化，属预期）。
  4. 从白板 / 阅读器返回题库 → 恢复原筛选、目录、勾选与滚动位置。
- **未做（路线图）**：「一页固定题数 + 上一页/下一页」经典分页未做；当前万题级虚拟滚动保留连续滚动，紧凑视图只调卡片疏密。

### N2 安装版与便携版区别不清（群：lear）

- **现象**：新人不知道下载哪个包。
- **状态**：已修（官网下载卡片 + 打包 README）。
- **自动化证据**：`website/tools/check_hero_copy.py`（旧文案零丢失）、`website/test_version_inject.mjs`。
- **手动冒烟**：官网下载区能看到安装版 / 便携版 / 数据互通说明；便携版解压即用、安装版写快捷方式且可覆盖升级。

### N3 魔搭（ModelScope）模型报错 / 不匹配（群：少陵清风）

- **现象**：魔搭选的模型报错，分不清是模型 ID 不对、密钥问题还是网络问题。
- **状态**：已修（本轮）。
- **自动化证据**：
  - `backend/core/test_reader_test.py` —— 非法模型 ID 发请求前拦截；404 / `not found` 报「模型 ID 不存在或已下线，请从推荐列表重选」；密钥不落进报错；400 自动去掉不支持的思考开关后重试。
  - `backend/core/test_free_providers.py` —— 模型不存在抛 `ReaderError`（不静默换别家兜底），且只打了魔搭一家、不重试其他渠道。
  - 读题模型保存侧由 `preferences.normalize_models` 用同一 `MODEL_ID` 正则 + 禁 `://` 拦截（`api_config.py:114`、`views.py:1410`）。
- **手动冒烟**：
  1. 魔搭填一个不存在的模型 ID → 测试连接明确提示模型不可用，不报笼统的「接口返回 HTTP 400」。
  2. 密钥错误 → 提示密钥不认；429 → 提示额度 / 限流；网络不通 → 提示网络。
  3. 报错文案里不出现密钥、Token 或完整网址。

### N4 排版机制 bug，绕行导出 Word（作者自述）

- **状态**：并入 #103 / #96 排版收敛专项，随配图版式与 Word 导出回归。
- **自动化证据**：`frontend/test_figure_layout_parity.js`、`frontend/test_stem_figure_layout.js`、`frontend/test_export_option_columns.js`、`backend/core/test_library_export.py`。
- **手动冒烟**：含配图、表格、选项多列的题卡，预览 / 打印 / Word 导出三者版式一致；自定义宽图不被 flex 挤乱。

### N5 更新后问题未修复、缺回归闭环（群：小红薯6089C18C）

- **状态**：本轮落地本清单；关于页新增「查看更新记录」入口。
- **自动化证据**：本文件 + 上面两组门禁。
- **手动冒烟**：关于页能看到版本号与更新记录链接；本版本 release notes 每条修复都能在矩阵里找到勾选项。

### N6 新人「不会用哈」（群：单兵）

- **现象**：首次进入不知从哪开始。
- **状态**：已有引导（欢迎对话框：上传 / 核对 / 入库 + 手工练习入口）；发现性待真机复核。
- **自动化证据**：`frontend/test_onboarding.js`、`frontend/test_startup_hint.js`、`frontend/test_practice_lifecycle.js`。
- **手动冒烟**：全新环境首次打开，欢迎对话框出现且「直接开始」为主按钮；无密钥不阻塞本地上手；练习流程可走完一轮。

### N7 笔记 / 主页无下载入口，全靠私信加群（推广）

- **状态**：官网 `#download` 区已有安装版 / 便携版路由；属推广文案与曝光问题，排营销侧。
- **手动冒烟**：官网首屏能直接看到下载按钮与两个版本说明。

### N8 Mac 能否安装（评论区）

- **状态**：路线图项。当前仅 Windows；回复口径需明确「暂不支持 macOS，路线图评估 Web 版 / 打包可行性」。

### N9 错题本需求（评论区「怎么建立错题库」）

- **状态**：路线图项（P2）。现状只有手动「我的错题本」文件夹与易错关键词；缺「错题标记 → 归集错题题包 → 重练 / 导出」闭环。
- **前置约束**：错题标记属元数据，不进 `content_hash`；入库 / 撤销走 `undo-service.js` 既有契约；新功能先补后端模型与迁移、再补前端。
- **手动验收（设计定稿后）**：标记错题 → 自动进错题题包 → 可只练错题 → 可导出；撤销标记能复原。

### N10 标签 / 星级默认关闭、发现性差（评论区）

- **状态**：随 #106 落地：审核页可见标签胶囊与星级胶囊、落库；常用标签可见性待复核。
- **自动化证据**：`frontend/test_entry_intake_tag_create.js`、`frontend/test_library_tag_add_unify.js`、`frontend/test_intake_meta_ui.js`、`frontend/test_eagle_tag_timestamps_and_menu.js`；后端迁移 `0046_intake_tags_and_stars.py`。
- **手动冒烟**：审核页能直接打标签 / 评星；换浏览器 / 清 localStorage 后标签星级仍在；套整卷只覆盖待核对题。

## 三、v3.6.1 回归项（2026-12-17）

门禁基线（v3.6.1）：前端 `npm test` 956 通过 / 0 失败；后端 `manage.py test core` 3744 通过 / 12 跳过 / 0 失败；官网文案 ALL CHECKS PASSED、版本注入 13/13；`test_packaging.AgentDocsTests` 3/3；eslint / tsc 无报错。

### C1 紧凑视图选中行不显示绿框、不知道右侧对应哪题（#111）

- **状态**：已修。
- **自动化证据**：`frontend/test_eagle_view_mode.js`（紧凑行选中类名与卡片视图一致，切换选中行高亮同步）。
- **手动冒烟**：题库切到紧凑视图，点任意一行 → 该行出现绿色高亮框；点另一行 → 绿框跟着切换，右侧详情与高亮行一致。

### C2 紧凑视图展不开题目、看不到完整题面（#111）

- **状态**：已修。
- **自动化证据**：`frontend/test_eagle_view_mode.js`（「展开」按钮就地渲染标准题卡、可收起、移出 / 滚出 / 切换视图自动收起）。
- **手动冒烟**：
  1. 紧凑视图每行右侧有写明「展开」的按钮；点击后该行展开为标准题卡，能看完整题干 / 选项 / 配图 / 解析 / 标签。
  2. 鼠标移出题卡后自动收起；移回延时内取消收起。
  3. 展开后滚动到视口外，或切换筛选 / 卡片视图，题卡自动收起。

### C3 清稿图无法通过 CLI / skill 写回题卡配图（#113 / #114）

- **状态**：已实现。
- **自动化证据**：`backend/core/test_tiyouju_cli.py::TiyoujuCliTests::test_figures_replace_and_add_with_local_images`（草稿题替换 / 追加、已入库题换图生成 v2、旧版文件不可变、新图像素校验、MCP `set_figures` 换图）、`backend/core/test_feedback_fixes.py`（draft upload 原地替换保留元数据）、`test_packaging.AgentDocsTests`（技能包文档与真实命令一致）。
- **手动冒烟**：
  1. 草稿题：`tiyouju figures <试卷> <题号> --replace-figure 1=清稿.png` → 右栏 / 题卡配图变成清稿图，原图注 / 宽度 / 排法保留。
  2. 已入库题：同一命令执行后返回新版本号，历史版本里旧配图仍在、新版本是新清稿图。
  3. 技能包 ZIP 内含 `references/figure-restoration.md`、`scripts/figure_compare.py`，其中写明 `--replace-figure` / `--add-figure` 用法。

## 四、v3.6.2 回归项（2026-12-17）

门禁基线（v3.6.2）：前端 `node --test frontend/test_*.js` **964 通过 / 0 失败 / 0 跳过**；后端 `manage.py test core` **3745 通过 / 12 跳过 / 0 失败**；桌面外壳 unittest **190 通过**；官网 `test_version_inject.mjs` 13/13、`check_hero_copy.py` ALL CHECKS PASSED；community typecheck / test（64 通过）/ build 全过；ruff / ruff format / eslint / mypy / tsc 无报错。

### D1 录题卡住时「切不了题」、界面只剩不动的进度（群反馈截图：已完成 1/7 页但「开始切题与校正」不可用）

- **现象**：录题助手或原卷准备还在跑，原卷占位说「点击下方按钮」却没有按钮；题卡区只有一句空话；不知道是在等模型还是已经卡死。
- **状态**：已修。非操作 / API 配置问题，是后台未完成且前端状态与文案互相打架。
- **自动化证据**：
  - `frontend/test_intake_feedback.js` —— 原卷占位在 `segmenting` / `reading` 状态给出可点按钮、失败展示原因；题卡空状态在后台录题时只给「查看录题进度 / 跳过等待改为手工切题」且不再同时递出「开始切题与校正」；90 秒停滞阈值与排队提示；诊断信息白名单不含 Key / Token。
  - `backend/core/test_intake_agent.py::test_describe_exposes_updated_at_for_stall_detection` —— `describe()` 返回 `updated_at`。
- **手动冒烟**：
  1. 上传一份扫描版 PDF 并选文字模型开始录题：原卷区先显示「正在准备原卷…」并可点「立即本机准备原卷并切题」；切题与校正按钮在无原页时置灰，悬停写明原因。
  2. 录题助手在跑时右侧题卡区显示「录题助手已完成 x / y 页」与两个按钮；点「跳过等待，改为手工切题」进入手工切题，点「查看录题进度」打开录题助手。
  3. 断网或把模型地址指向不可达地址让任务停住：超过 90 秒后顶部状态条、题卡空状态、录题助手状态行出现「已 N 秒没有新的进度更新…这不等于失败」。
  4. 选文字模型（如 deepseek）开始前提示会说明「不调用看图模型，公式与含图题请对照原卷核对」；换图文模型后该提示消失。
  5. 暂停 → 提示「当前页完成后生效，已发出的请求仍可能计费」；停止确认显示「已核查的 N 页草稿会一并丢弃」；暂停后继续 → 从第 N+1 页接着跑，已完成页不重复调用。
  6. 点「复制诊断信息」粘贴到记事本：含资料名 / 页数 / 原卷状态 / 任务状态 / 已核查页数 / 调用次数 / 模型 / 最近更新时间 / 消息 / 编号，不含 Key 或 Token。

## 五、v3.6.3 回归项（2026-12-19）

门禁基线（v3.6.3）：前端 `node --test frontend/test_*.js` **964 通过 / 0 失败 / 0 跳过**；官网 `test_version_inject.mjs` **13/13**、`check_hero_copy.py` ALL CHECKS PASSED；community typecheck / test（**64 通过**）/ build 全过；打包与签名校验单测 `test_packaging` / `test_release_signing` **46/46**；Targeted 后端单测（`test_figure_anchor` / `test_solution_figures` / `test_mcp_p0_ergonomics`（带 `PYTHONPATH`）/ `test_mcp_p1_batch_and_archive` / `test_mcp_p2_handoff_and_staging`）**34/34**；`ruff` / `ruff format` / `eslint` / `mypy` / `tsc` 无报错；全量 `manage.py test core` 与桌面外壳测试在 PR #115 / #116 / #117 / #118 CI 及发版流水线复核。

### E1 选配图菜单新增「解析」选项（#116）

- **自动化证据**：`frontend/test_interaction_round4.js`（更新 `SLOT_KEYS` 与 `data-figure-slot="analysis"` 断言）、`figuresFromBoxes` 四种 `anchor_host` 断言、`backend/core/test_figure_anchor.py` + `core/test_solution_figures.py`（20/20）。
- **修复**：修正原补丁 `isAnalysis` 声明顺序 TDZ `ReferenceError`，并补齐重开选图弹窗、上传合并 `prevDraft` 及切回题干时清除无锚点 `anchor_host` 的链路。
- **手动冒烟**：在原卷选配图菜单按 `P` 或点「解析」，确认画布短标显示「解」且保存重开仍保留；再切回「题干」保存确认该图回到题干。

### E2 MCP / CLI 协同增强三批（#115 P0 / #117 P1 / #118 P2）

- **自动化证据**：`backend/core/test_mcp_p0_ergonomics.py`（5/5，注：单独运行需带 `PYTHONPATH` 指向仓库根目录）、`test_mcp_p1_batch_and_archive.py`（4/4）、`test_mcp_p2_handoff_and_staging.py`（5/5）。
- **手动冒烟**：
  1. `tiyouju mcp --profile core` 与 `--profile full` 列表符合分层预期，`tools/call` 保持向后兼容。
  2. `tiyouju batch-fix` 批量修改草稿题时跳过已入库题；`upload --archive-only` 立即停在就绪态不入识读队列。
  3. `tiyouju stage-figure` 暂存清稿图后在工作台可见，采纳前不改动原图；`tiyouju handoff --paper-id <id>` 返回完整交接汇总。

## 六、v3.6.4 回归项（2026-12-19）

门禁基线（v3.6.4）：PR #123 GitHub Actions CI run #670 全绿；本地前端 `node --test frontend/test_*.js` **968 通过 / 0 失败 / 0 跳过**；`eslint` / `tsc` / `ruff` / `ruff format` / `mypy`（121 文件）全过；独立 `core.test_mcp_p0_ergonomics` **5/5**；相关 8 个后端测试集 **79/79**。

### F1 v3.6.3 反馈集中修复（#119 / #120 / #121 / #122）

- **自动化证据**：`frontend/test_v364_issue_fixes.js`（4/4，直接执行 `renderAdaptiveOptionsHtml` 覆盖尾空/中间空/图片选项/空对象，并校验 #120 互斥、#121 `peekViewState` 延迟首帧、#122 `Q / W` 绑定与速查表）。
- **手动冒烟**：
  1. #119：3 选项题 `{ A: "42", B: "38", C: "70", D: "" }` 仅显示 `A/B/C` 三列，不再多出空 `D.`。
  2. #120：停留在欢迎面板超过 3 秒及切窗口返回，底部快捷入口完整、下方不露出题目卡片。
  3. #121：从深处滚动的某题进白板再点返回，首帧不闪回总界面第 1 题，直接回到原题目与偏移位置。
  4. #122：出现折叠提示或开场确认时，左手按 `Q` 展开/给方向、按 `W` 延后；输入框打字或弹窗打开时不触发。

### F2 P2 真模型与无锚点「解析」配图同步加固（#123）

- **自动化证据**：`backend/core/test_mcp_p2_workbench_db.py`（3/3 真库回归）、`backend/core/test_figure_anchor.py` 新增无锚点 `anchor_host: "analysis"` 同步与读回断言、`frontend/test_eagle_figure_anchor.js` 新增 TDZ 与 `figuresFromBoxes` 断言。

## 七、v3.6.5 回归项（2026-12-19）

门禁基线（v3.6.5）：主仓后端 `manage.py test core --noinput` **3782 通过 / 12 跳过 / 0 失败**；前端 `node --test frontend/test_*.js` **968 通过 / 0 失败 / 0 跳过**；官网 `node --test website/test_version_inject.mjs` **13/13**、`check_hero_copy.py` ALL CHECKS PASSED；`ruff` / `ruff format` / `mypy`（121 文件）通过。闭源伴学仓库 Python unittest **37/37**、JS `node --test tests/test_*.js` **5/5**、`ruff check` 通过。

### G1 AI 伴学 503 审核节点不可用与白板进出卡顿

- **自动化证据**：`backend/core/test_app_version.py` / `test_app_update.py` / `test_ai_safety_unavailable.py` / `test_library_sources.py` 共 **42/42**；闭源仓库 `tests/test_llm_transient.py` 随全量 **37 项**通过。
- **改动要点**：审核类 503 单独归类并透出「服务商 · 模型」、同 Key 退避 2s 重试一次、题图发送前等比压缩；题库批量序列化减负、单题详情 `?light=1` 轻量返回、虚拟列表仅排版题干与已展开解析区、从白板返回并行预取资料首屏并去除重复筛选。

## 八、v3.7.0 回归项（2026-12-20）

门禁基线（v3.7.0）：主仓后端 `manage.py test core`（串行，`QB_EXPORT_BROWSER_TEST=1`）**3863 通过 / 0 跳过 / 0 失败**；前端 `npm test`（`node --test frontend/test_*.js`）**986 通过 / 0 失败 / 0 跳过**；桌面外壳单元测试（12 模块）**221 通过 / 2 跳过 / 0 失败**；官网 `node --test website/test_*.mjs` **13/13**、`python website/tools/check_hero_copy.py` ALL CHECKS PASSED；community `typecheck` / `test`（**64 通过 / 0 失败 / 0 跳过**）/ `build` 全过；`ruff check` / `ruff format --check`（599 文件）/ `mypy`（125 文件）/ `eslint` / `tsc` / `manage.py check` / `makemigrations --check --dry-run` 全过。

### H1 局域网扫码配对、按需监听与白板隐私/写权限隔离

- **自动化证据**：
  - `backend/core/test_lan_access.py` —— 默认关闭、6 位一次性配对码与限速、设备撤销立即 401、白板默认只读（403 `lan_read_only`）、删除一律仅限电脑端（403 `lan_delete_forbidden`）、电脑端/其他设备白板写保护（403 `lan_board_protected`）、严格元数据白名单隔离（不泄漏伴学状态/工作记忆/预思考答案/设置/密钥）、伴学脚本对局域网返回空桩或 403 且不启动本机服务、`lan-access.json` 排除出题库备份。
  - `test_launcher.py` —— 主进程恢复仅绑定 `127.0.0.1`，开启局域网后按需监听真实局域网/Tailscale IPv4，关闭后立即停止监听。
  - `frontend/test_lan_access_settings.js` —— 总开关、「允许局域网设备手写白板」子开关、共享范围与 Wi-Fi 风险说明、设备管理 UI。
  - `frontend/test_whiteboard_archive.js` —— 配对设备不启动仅限本机的思考档案客户端；收到局域网拒绝后停止退避重试且保留已有历史队列。
- **手动冒烟**：
  1. 新安装或升级后确认「设置 → 局域网访问」默认关闭，关闭时不监听局域网网卡。
  2. 开启后扫码配对：浏览、搜题、组卷及 Word/PDF 浏览器下载正常，不会写入电脑本地导出目录。
  3. 默认只读打开电脑端已有白板：可查看与导出 PNG/SVG，工具栏显示只读提示条，无档案/删除/伴学入口。
  4. 开启「允许局域网设备手写白板」后，在受保护白板点「新建本设备演草页」书写并同步回电脑；原电脑白板不可被覆盖或删除，且本机伴学记录完整保留。
  5. 电脑端撤销设备授权后平板刷新立即失效；关闭总开关后局域网地址立即拒绝连接。

### H2 Word 选择题制表位对齐（兼容 EE）

- **自动化证据**：`backend/core/test_library_export_tab_options.py` —— 制表位对齐模式不生成无边框表格、短/中/长选项自动四栏/两栏/竖排、超长/配图/多行/嵌套表格保守回退竖排，不影响原有自动排版模式。
- **手动冒烟**：在导出弹窗勾选「制表位对齐（兼容 EE）」导出含短选项、长选项与配图选项的选择题 Word 文档，核对无多余边框且排版整齐。

### H3 白板思考记录与回放、Eagle ES5 首屏预取及 SQLite 持久化加固

- **自动化证据**：
  - `backend/core/test_whiteboard_archive.py`、`backend/core/test_whiteboard.py`、`backend/core/test_companion_reliability.py`、`frontend/test_whiteboard_replay.js`、`frontend/test_whiteboard_perf.js` —— 增量保存、周期快照、只读历史回放、分支新建、切题取消在途请求防串题。
  - `frontend/test_eagle_boot_resilience.js` —— 内联首屏预取脚本严格保持 ES5 兼容，且冷启动时三条首屏读请求立即并行发出、不串行等待 `/api/sync/revision`。
  - `backend/core/test_sqlite_safety.py` —— 统一在线备份（WAL 合并与完整性校验）、轻量非阻塞 checkpoint 与退出收尾。
- **手动冒烟**：
  1. 在电脑端白板书写后切题、返回题库并重开白板，确认笔迹与思考记录完整保留、历史回放正常。
  2. 升级旧版数据目录后启动，确认原有题库、草稿与白板记录完整可读。

## 九、发版签核步骤

1. 跑通第一节全部自动化门禁，记录通过 / 跳过数与已知环境性失败。
2. 按第二节矩阵逐条手动冒烟，把本文件里的「手动冒烟」勾完；未通过项不带入发布。
3. 写 `release-notes-v<版本>.md`：每条修复带 Issue / 反馈编号，写明验证方式；同步更新 `CHANGELOG.md`。
4. 打包后在干净安装环境复跑 N1 / N2 / N3 / N6 / N10 五条主路径，再发群内公告。
