# 更新记录

这里记录源码改动；可下载安装包的版本以 [Releases](https://github.com/CEHNICA/question-bank-card/releases) 为准。


## 3.6.4

**集中修复 `v3.6.3` 反馈的 4 项体验与交互问题（#119 空选项 `D.`、#120 欢迎页与题库列表同屏叠加、#121 白板返回题库闪回总界面、#122 伴学提示左手盲按 `Q / W` 快捷键），并收口 P2 真模型工作台安全加固与无锚点「解析」配图同步防丢失。**

- **3 选项题不再多出空 `D.`（#119）**：`renderAdaptiveOptionsHtml` 统一过滤既无非空文字又无有效配图（`url` / `file`）的残留空键，并钳位 `cols = Math.max(1, Math.min(5, sortedKeys.length, Number(cols) || 2))`，使渲染选项与列数完全一致（中间空选项同样不会多出空列）。
- **欢迎页与题库列表严格互斥（#120）**：`applyFilters()` 在首页可见态不再解除 `#questionListContainer` 的 `hidden`；`tug-home.js` 移除 `listObserver` 对 3 秒 `bootGuardUntil` 的脆弱依赖；`tug-theme.css` 增加 `body.tug-home-active` 互斥隐藏兜底，彻底消除同屏上下叠加与底部快捷入口裁切。
- **白板返回题库不再闪回总界面（#121）**：`init()` 在调用 `loadRealData` 前先 `NavReturn.peekViewState('eagle')`；存在返回快照或 `back_forward` 恢复态时延迟默认首屏绘制并暂时隐藏列表，待目标目录 / 筛选 / 题目就绪后一次性渲染定位，异常或无匹配时自动回退显示。
- **伴学提示左手单键快捷键（#122）**：为「听听看 / 给点方向」绑定 `Q`、为「我再想想」绑定 `W`；严格限定在无输入框聚焦、非输入法组词、无弹窗/浮层遮挡且存在可见可用按钮时触发，作用最新一条卡片；补充 `aria-keyshortcuts`、`title`、轻量 `<kbd>` 角标与 `#wbShortcutsModal` 速查条目。
- **P2 真模型与安全加固（#123）**：修复 `material_handoff` 读取真实 `Paper.display_name` / `PublishedQuestion` 并跳过回收站题目；`stage_figure_restoration` / `decide_staged_figure` 拒绝符号链接、非图片扩展名/魔数及超 16 MiB 文件，修复 `replace` 槽位继承死代码，并自动保护已入库或暂存后入库的题目。
- **无锚点「解析」配图同步防丢失（#123）**：`sync_figure_anchors`、`sync_figure_display_metadata` 与 `figure_layout_api.serialize_figure_layout` 保留并正确返回无锚点 `anchor_host: "analysis"`，切回题干时正常清除。
- **测试**：修复 `test_mcp_p0_ergonomics.py` 独立运行缺少 `sys.path` 的问题；新增 `backend/core/test_mcp_p2_workbench_db.py`（3 条真库回归）、`frontend/test_v364_issue_fixes.js`（4 条覆盖 #119–#122）及 `test_figure_anchor.py` / `test_eagle_figure_anchor.js` 断言。

## 3.6.3

**选配图菜单新增「解析」选项（快捷键 `P`）并全链路保留无锚点的解析专用配图标记；同时合入 AI 助手 CLI / MCP 协同增强三批改动（P0 工具分层与原子化换图排版、P1 批量改草稿题 / 仅收档模式 / 软分卷边界、P2 草稿图题对称支持 / 清稿图暂存审阅 / 资料级交接单）。**

- **选配图「解析」选项（#116）**：原卷选配图菜单新增「解析」按钮（快捷键 `P`），将配图标记为 `slot: "stem", anchor_host: "analysis"`（画布短标显示「解」、完整标签显示「解析」），仅跟随解析展示而不出现在题干中；前后端保存、落盘 `_content_figure`、重开选图弹窗与题卡上传合并 `prevDraft` 均保留无锚点 `anchor_host: "analysis"`，切回题干或选项时正确清除。修复原补丁 `isAnalysis` TDZ `ReferenceError` 及 `frontend/test_interaction_round4.js` 中旧 `SLOT_KEYS` 断言。
- **MCP / CLI 工具分层与诊断增强（#115，P0）**：`tiyouju mcp` 新增 `--profile core|full` 工具清单分层（保留 `tools/call` 向后兼容）；`set_figures` / `figures` 支持原子化换图并同步更新版式字段；`wait_for` 增加停滞与剩余题数诊断字段；新增 `backend/core/test_mcp_p0_ergonomics.py`。
- **批量改草稿题、仅收档模式与软分卷边界（#117，P1）**：CLI 新增 `batch-fix`、MCP 新增 `batch_fix_cards`（单次最多 500 条），逐条独立执行并严格拒绝修改已入库题；`upload` 新增 `--archive-only` / `archive_only` 仅收档不入识读队列；`intake.py` 保留多套题检测出的 `suggested_scopes` 供界面与外部助手复用；精简 `skills/tiyouju` 文档并新增 `backend/core/test_mcp_p1_batch_and_archive.py`。
- **草稿图题对称、清稿图暂存审阅与资料级交接单（#118，P2）**：草稿图版式补丁补齐 `caption` 与入库题对称；新增 `stage-figure` / `stage_figure_restoration` 与工作台暂存审阅接口（采纳前不改动原图）；新增 `handoff` / `material_handoff` 汇总资料级待审草稿、存疑项、暂存清稿图与提案状态；同步更新 `skills/tiyouju` 文档并新增 `backend/core/test_mcp_p2_handoff_and_staging.py`。

## 3.6.2

**录题卡住时不再只剩一个不动的进度条：原卷占位、题卡空状态、顶部状态条和录题助手都会说清「在等什么、等了多久」，并给出可点的出口（跳过等待改为手工切题、查看录题进度）；文字模型（不看图）在开始前就讲明公式与含图题需对照原卷核对；录题助手新增「复制诊断信息」（白名单字段，不含 Key），暂停 / 停止 / 继续的代价与生效时机全部写明。**

- **原卷占位与「切题与校正」**：占位文案里提到的按钮现在一定会画出来（此前 `segmenting` / `reading` 阶段文案写「可点击下方按钮」却没有按钮，网友截图里「切不了题」就是这么来的）；失败时带出原因；写明「不用重复上传」。没有原页时画布工具栏「切题与校正」置灰并说明原因，占位按钮点击后进入「正在准备原卷…」等待态防连点；后台录题期间该按钮悬停会提示两条路会同时生成题卡。
- **题卡区空状态**：录题助手在跑时显示「已完成 x/y 页 · 任务消息」，给出「查看录题进度」与「跳过等待，改为手工切题」；排队中、解析中的文案区分开；后台录题时不再同时递出「开始切题与校正」，避免两条路一起写同一份题卡。
- **停滞提示**：后端 `describe()` 增加 `updated_at`；排队 / 运行中超过 90 秒没有新进展时，顶部状态条、题卡空状态、录题助手状态行都会写明已等待多久、可能是在等模型返回，并提示这不等于失败。
- **文字模型提醒**：录题助手的模型提示不再被「已测试」覆盖，始终带「图文 / 文字」；文字模型开始前就说明「有文字层的页直接用 MinerU 版面块建卡，不调用看图模型，公式和含函数图像的题请对照原卷核对」；缺少文字层的原卷会明确提示换支持看图的模型。
- **暂停 / 停止 / 继续**：暂停按钮与底部提示写明「暂停会在当前页完成后生效，已发出的请求仍可能计费」；停止确认按实际进度显示「已核查的 N 页草稿会一并丢弃，原卷保留」；暂停或失败后说明「已保留前 N / M 页进度，继续会从第 N+1 页接着跑，已完成的页不会重复调用」。
- **复制诊断信息**：录题助手底部新增「复制诊断信息」，包含资料名、页数、原卷状态、任务状态、已核查页数、调用次数、模型、最近更新时间、任务消息、提示列表与任务编号；只取白名单字段，不含 Key / Token；弹窗内剪贴板兜底路径可用。
- **测试**：新增 `frontend/test_intake_feedback.js`（8 条：停滞阈值、文字模型提醒、诊断信息不含密钥、占位文案与按钮一致、题卡空状态各出口）与后端 `describe()` 的 `updated_at` 断言。

## 3.6.1

**修复题库紧凑视图的两处体验问题：选中行补上与卡片视图一致的绿色高亮框，右侧详情对应哪题一眼可见；行内新增写明「展开」的按钮，点击就地展开为标准题卡，鼠标移出或滚出视口自动收起，紧凑模式也能完整看题。同时新增配图清稿指南（含原图 / 清稿对照脚本）与 `tiyouju figures --replace-figure / --add-figure`（含 MCP `set_figures`），用户确认后可直接把翻拍、手写等低质量配图换成清稿图：草稿题原地替换并保留原图注 / 版式 / 图号 / 跨栏，已入库题生成新版本、旧版本不变。**

- **紧凑视图选中高亮（#111）**：选中的紧凑行补上绿色高亮框，与卡片视图一致，右侧详情清楚对应左侧哪道题；点其他行高亮同步切换。
- **紧凑视图就地展开题卡（#111）**：每行右侧新增写明「展开」的按钮，点击后该行直接渲染为标准题卡（完整题干 / 选项 / 配图 / 解析 / 标签与全部操作），右上角可「收起」；鼠标移出延时自动收起、移回取消；滚出视口或切换筛选 / 视图时自动收起；公式缓存按渲染形态分键，紧凑预览与题卡完整题面互不串缓存。
- **配图清稿写回题卡（#113 / #114）**：`skills/tiyouju` 新增 `references/figure-restoration.md`（清稿边界、提示词模板、核对表、写回流程）与 `scripts/figure_compare.py`（左原图 / 右清稿对照图与批量对照表），补齐录卷前一次性确认清单；`tiyouju figures <试卷> <题号> --replace-figure 1=清稿.png` 用本地清稿图原地替换第 N 张配图（保留原图注、宽度、排法、图题编号与跨栏设置），`--add-figure stem=清稿.png` / `A=清稿.png` 追加新配图；草稿题直接生效，已入库题自动走编辑链路生成新版本、旧版本文件不变；MCP `set_figures` 同步支持 `replace_figure` / `add_figure`；`SKILL.md`、`intake-review.md`、`question-workflow.md`、`commands.md` 同步更新。
- **测试与工程**：修复 `backend/core/readers.py` 的 ruff format 门禁（#112）；新增紧凑视图选中 / 展开 / 自动收起前端测试、草稿题与已入库题换图、旧版本不可变与 MCP 换图路径后端测试。

## 3.6.0

**题库工作台新增「紧凑速览」视图（卡片 / 紧凑可切换、偏好存本机、切换保留位置）；修复改标签 / 星级 / 答案后列表跳回顶部的问题（N1）；模型渠道发请求前校验模型 ID、模型不存在定向报错且不静默换别家、密钥不落进报错（N3）；官网补齐安装版 / 便携版区别与数据互通说明，关于页新增更新记录入口（N2 / N5）；两个测试去掉对 `espree` 传递依赖的隐式依赖。**

- **紧凑速览视图（题库工作台）**：工具栏「全选」旁新增卡片 / 紧满分段切换；紧凑模式每道题收成单行横排摘要（题号 · 题型 · 题干截断 · 收藏 · 入篮），一屏扫更多题；偏好存本机 `eagle_view_mode_v1`，刷新保持，切换保留滚动位置；沿用既有万题级虚拟滚动，经典翻页分页仍留待后续。
- **列表位置保持（N1，群：小红薯6089C18C、少陵清风）**：打标签 / 评星 / 改答案等只刷新题卡内容的重画，重画前抓可见题卡与偏移锚点，筛选没变就按锚点归位；只有换目录 / 标签 / 关键词等真正筛选变化才回顶部；白板 / 阅读器返回按原筛选、目录、勾选与滚动位置归位。
- **模型渠道校验与报错（N3，群：少陵清风）**：发请求前用模型 ID 正则拦截非法格式；404 / not found 定向报「模型 ID 不存在或已下线，请从推荐列表重选」，不把密钥 / Token / 完整网址写进报错；模型不存在只走当前渠道、不跨渠道静默兜底；400 去掉不支持的思考开关后重试一次。
- **版本说明与回归闭环（N2 群：lear / N5 群：小红薯6089C18C）**：官网下载区说明安装版（快捷方式、当前用户安装、覆盖升级）与便携版（解压即用、U 盘 / 多机切换）区别，两版数据同存本机用户目录、互通，卸载安装版保留题库；关于页新增「查看更新记录」入口；新增 `docs/releases/REGRESSION_CHECKLIST.md` 发版回归矩阵。
- **测试工程**：`test_folder_click_sequence.js`、`test_folder_rename_keyboard.js` 不再 `require("espree")`，改用 `test_eagle_source.js` 零依赖抽取助手（函数名抽源码、监听语句括号配平并校验事件名）。门禁：前端 954 通过 / 0 失败，后端 3741 通过 / 12 跳过 / 0 失败，官网文案与版本注入通过，eslint / tsc 无报错。

## 3.5.8

**录题页与题库工作台的一轮交互打磨：原卷画布缩放上限补到 600%，并改成按滚轮速度变速、以鼠标位置为锚点、去掉整页重渲染与过渡抖动；「打知识点」支持就地新建标签（与题库右栏同一接口，修 #106）；两侧栏收放统一到左上角一个按钮与 `[` / `]` 单键；点左侧试卷列表里的文件后列表不再弹回顶部；从白板/阅读器返回按原筛选、目录、勾选与滚动位置归位；审核页评星与打知识点落库；题库侧被 CLI 或别处写入的链接、名称与备注现在会自己刷到右栏，不需要再按 Ctrl+F5。**

- **原卷画布缩放（录题页）**：缩放上限 240% → 600%，宽度改用确定像素（百分比宽与 `style.zoom` 在上游首帧会被吞掉）；`Ctrl+滚轮` 改为按滚动速度变速（`2^(-Δy/480)-1`，夹在 5%~100%）；缩放以鼠标位置为锚点（解析式反解 + 强制布局，实测漂移 0~1px）；放大后的抽搐抖动通过「只换纸宽不整页重渲染 + 写宽前摘过渡并强制布局 + `scrollbar-gutter: stable`」消除。
- **打知识点与录题列表**：知识点浮层支持就地新建标签，走与题库右栏同一个 `POST /api/library/tags`（`request_id` 必须是 UUID、409 重拉重试、`kind:"custom"`）；标签目录是 GET，必须显式带 `X-QB-Request` 否则 403（#106）。点左侧试卷列表里的文件后左栏保持原滚动位置；原卷画布顶栏不再被上方 sticky 工具条压住。
- **两侧栏收放统一**：只保留左上角「两侧栏」按钮与 `[` / `]` 单键，点一下两栏收、再点一下两栏回来；去掉右栏头收起箭头与竖排「题目属性」窄条；窄窗下侧栏不再塌成 1px。
- **审核页评星与打标签（#106）**：星级改为 `POST /api/library/<id>/difficulty` 落库并移出 localStorage；对照页可评星与打标签；套用整卷只覆盖待核对题；星级悬停不再重建列表 DOM。
- **返回导航与工作台显示层（#99）**：从白板/阅读器返回题库恢复原筛选、目录、勾选与滚动位置，白板/画板返回按题目与题内偏移归位；右栏渲染当前题时静默对齐题库的 `links / display_name / note`（每题目 8 秒节流，窗口重新获焦再对一次），本机还留着未同步值或正在输入时不覆盖。

## 3.5.7

**全面修复题库双击放大审题弹窗（Quick Look）的滚轮失效、缩放错位、浮图变形、原图题漏图、淡出幽灵外框与快捷键穿透问题；一次性落地 16 项社区与自用高频 Issue（#90–#105），涵盖全站统一撤销服务 `UndoService`、全站 `return_to` 导航契约、白板题卡单源一致与选项配图独立缩放、画笔 `X` 循环切换、画板秒开性能优化、轻量向量/小弧/对号叉号识别升级、问题脉络公式渲染与右键减噪、模型目录单源化、伴学双脑即时保存回滚以及 CLI/MCP 配图版式与排版自检接口。**

- **题库双击放大审题界面（Quick Look）综合修复**：为独立浮层题卡 `.ql-stem` 增加向 `#qlReadingPane` 的滚轮事件转发；重写 `syncQuickLookStemFrame()` 按实际 CSS 缩放比换算坐标并先定宽再量高、二次校验滚动条宽度，搭配 `max-height: min(100%, calc(92dvh / var(--eagle-ui-scale, 1)))` 彻底修复 125%/150% 界面缩放裁剪与错位；补齐 `.qb-stem` 浮图 `flow-root`、自定义 `width_mm` 与同行组样式，恢复 17px 字号并支持 `source_image` 原图题与 `options_layout`；边框与阴影从 `.ql-panel` 移至 `.ql-shell` 消除 `.is-idle` 淡出后的幽灵外框；补齐 `V` 键切换解析、方向键滚动、`F2` 聚焦题名、按层级 `Esc` 先关灯箱/原卷与卡片按钮防误双击。
- **手写白板全方位升级（#93 / #94 / #95 / #96 / #97 / #98 / #102）**：建立 `qb-card.css`（`--qb-fs: 12pt`）与 `qb-card.js` 单源题卡体系并将题干/选项配图升格为独立可缩放 `ImageComponent`（毫米落盘与 `≤24px` 吸附）；新增 `X / Shift+X` 画笔循环与四层视觉反馈；新增 `whiteboard-perf.js` 7 阶段埋点、24 条 IndexedDB SWR 缓存、编辑器实例复用、异步离板保存与 `scene.json` 快速反序列化；升级轻回锋向量箭头、尺度无关小弧 vs 直线判定与手写对号 `✓` / 叉号 `×` 识别。
- **全站统一撤销、导航回跳与工作台细节打磨（#91 / #92 / #99 / #103 / #104 / #105）**：新增全站唯一 capture 阶段 `UndoService`（`frontend/undo-service.js`）并接入 7 套界面适配器，同步修复选择题删除选项后 `Ctrl+Z` 复原；新增 `frontend/nav-return.js` 统一 `return_to` 返回契约；问题脉络改为公式安全截断 + KaTeX 渲染并收进右键菜单 flyout 与懒加载浮层；修复自定义宽图 flex 回流错排与预览/保存比例差异。
- **模型目录单源、伴学双脑闭环与 CLI/MCP 排版接口（#90 / #100 / #101）**：收口模型清单至 `provider_catalog.py` 并补充 `MiniMax-M3.1` 读题候选；伴学双脑支持即时保存、失败回滚、自定义性格脏守卫与未配密钥回落提示；开放 `tiyouju figures / figure-layout / layout-check` 与 MCP `set_figures / get_figure_layout / check_layout` 排版自检闭环。


## 3.5.6

**修复录题编辑题干单换行被吞与向量粗体全链路丢失问题，全面升级手写白板（4 图题卡全显、HiDPI 二次打开清晰度、通用数位板压感校准、乱划擦除防误删、套索 `Ctrl+C/V` 矢量剪贴板与参数化几何/圆内接多边形），同步优化题库工作台（防「1 题」闪烁、预览高亮对齐、关联收起+悬停弹窗、5 选项单行、展示页直接调图宽）、伴学双脑选型与反馈入口减噪。**

- **录题体验与向量粗体全链路闭环（#84 / PR #85）**：修复 `qb-render.js` 吞掉题干手动单换行的问题（按一次回车即时换行，不再需双换行造成大空行，且自动吸收显示公式前后多余空行）；全链路保留向量粗体 `\boldsymbol` / `\mathbf`（涵括识读/审校提示词、JSON 单反斜杠 `\x08`/`\x0c` 转义修复、`\boldsymbol{e_1}`→`\boldsymbol{e}_1` 防止 Word 退化为图片、Word 导入 OMML/Unicode 粗体保留、MinerU 本地向量复核护栏与比对实质差异告警）。
- **手写白板四大专项升级（#70 / #79 / #86 / #87 P0）**：移除题卡配图 3 张上限并优化多图双列排布；修复 Windows HiDPI 下 `js-draw` `RenderingCache` `maxScale` 钳制导致的二次打开模糊，修复异步贴卡居中竞态、将全屏缩放由裸 `0` 改为 `Ctrl+0` 防写字误触、首开 0 笔迹跳过重 PNG 合成并懒加载伴学设置脚本；消除双 `navigator.ink` Presenter 竞争引发的光标闪烁、优化粗细滑块 O(1) `rAF` 预览防卡顿与滚动条闪烁、新增工具感知笔尖光标、收紧乱划擦除核心判定防误删邻近字/坐标轴、补齐多品牌数位板压感区间自适应校准与侧键/尾擦位掩码；套索拆分「复制 / 再放一份 / 粘贴」并打通 `Ctrl+C/V/X/D` 矢量剪贴板（保留外部截图粘贴）；新增参数化几何 P0（SVG `data-wb-shape` 无损持久化、顶点/半径控制柄拖拽、圆内接多边形跨笔划自动识别与圆周滑动、`A/B/C` 顶点字母标注）。
- **题库工作台体验与三端图文排版同源（#72 / #89）**：修复切目录/返回后先闪「1 题」的问题；修复预览选区高亮 `\(...\)` 定界长度、小数表达式映射与 CSS `zoom != 1` 坐标漂移；题目关联改为默认收起的单行摘要胶囊与悬停弹窗；支持 5 短选项 `1×5` 单行及 `single_row / two / four / vertical` 全局与单题覆写；共享 `computeFigureLayout()` 统一编辑预览、题库展示与打印/Word 环绕边界，题库展示页支持悬停/双击/右键调整图宽并经 `POST /api/library/<id>/figure-display` 纯元数据落盘（零版本/零哈希变更，支持 `Ctrl+Z` 撤销）。
- **伴学双脑选型、设置页与反馈减噪（#76 / #88）**：更新 MiniMax / DeepSeek 推荐模型清单，快/慢脑统一升级为标准下拉选框 + 自定义输入 + 自动保存与非阻塞诊断测试，`/settings` 消除闪屏与渐变接缝并支持从白板一键返回；快捷反馈相机按钮默认隐藏，改为右键菜单、白板 `···` 菜单与 `Alt+Shift+F` 按需触发。


## 3.5.5

**修复 Windows 桌面端伴学插件在线更新占用失败与伴学 `3.5.3` 半句截断问题，为扩展中心与伴学设置补齐版本号展示、手写白板设置入口与 MiniMax `DeepSeek-Flash` / `MiniMax-M4` 快捷选型，并显著优化扩展中心加载速度与手写白板长笔画流畅度。**

- **伴学插件无感在线热更新修复**：启动器透传 `QB_COMPANION_PID`，停服链路升级为先请求认证 `/v1/shutdown` 优雅退出，再精确终止运行目录下的 `tiyouju-companion.exe` 托管进程并对目录替换增加 Windows 重试保护，解决升级到 `3.5.4` 时因文件占用报错的问题；伴学设置弹窗顶部新增版本徽标与「检查更新 / 一键更新」入口。
- **扩展中心提速、版本号展示与交互打磨**：扩展中心全卡片展示当前版本号与状态摘要，合并为单次请求并增加后端 1.5 秒伴学健康检查缓存、移除工作台偏好弹窗全屏 `backdrop-filter` 模糊重绘以提速打开响应；修复「刷新状态」按钮错行并提供明确加载与结果反馈。
- **手写白板设置入口与书写流畅度升级**：扩展中心「手写白板」卡片与白板导出菜单均新增「手写板与笔触设置」入口（跨标签页实时同步）；消除单帧 `pointermove` 重复两次 `previewStroke()` 的冗余绘制，支持 `pointerrawupdate` 低延迟硬件墨迹预测并对长笔画预览启用增量冻结分片渲染，大幅降低连续书写卡顿。
- **MiniMax 模型快捷选型与伴学引擎 `3.5.4` 防截断**：补齐 MiniMax 推荐列表中的 `DeepSeek-Flash` 与 `MiniMax-M4`，并在伴学快脑/专用密钥输入框下方新增一键点选推荐芯片；配套闭源伴学引擎同步发布 `3.5.4`，修复 `@knock:` 28 字硬截断半句、将快脑思考上限提至 `4096` tokens、增强未转义引号 JSON 与未闭合公式尾部容错并支持 `/v1/shutdown`。


## 3.5.4

**新增 Word 级所见即所得题目配图排版与原生 `wrapSquare` 环绕导出，增强 Word 直切讲义/例题/变式题与印刷答案匹配，升级手写白板配图/照片自由缩放、垂直双箭头生成坐标系与双脑接力稳定性，并接入 MiniMax `DeepSeek-Flash`（默认低思考快脑）/ `MiniMax-M4` 及配套伴学引擎 `3.5.3`。**

- **Word 级所见即所得配图排版（`qb-figure-wysiwyg.js/.css`）**：在审核、题库、统一编辑与组卷 A4 预览全链路支持点击配图出现 6 向等比缩放手柄（毫米宽磁吸、`Alt` 自由微调、`[ ]` / `- =` 步进微调）、6 种 Word 风格布局选项（整行左/中/右、左上/右上文字环绕、自动）与拖拽换位；`width_mm` / `align` 作为纯显示元数据保存不触发重审，Word `.docx` 新增原生 OOXML `wrapSquare` 环绕与带图下小字的无边框双栏面板，A4 打印预览/PDF 仅对显式 `left`/`right` 单图启用环绕以保护历史试卷。
- **Word 直切讲义/例题/变式题增强**：重构 `word_extract.match_question_start` 并保留 `label` / `alias_key` / `source_kind`，完整支持例题、变式、跟踪/对点训练、举一反三与中文题号并拦截正文引用/小数/【考点】等误触发，提升卷末印刷答案章节配对准确率。
- **手写白板效率与交互升级**：题卡配图与独立照片支持自由等比缩放（题卡放大超 `340px` 自动上下排布、照片保持原 `zIndex` 不挡辅助线且零误计笔迹）；支持圆/三角形/坐标系右键拖动与撤销、垂直双箭头轻提示一键生成直角坐标系、全局 `Ctrl+V` 捕获去重及双脑接力独立续说气泡（不撤回原话、主动提问不被误打断）。
- **MiniMax 新模型与伴学协议升级**：MiniMax 推荐清单与请求载荷适配 `DeepSeek-Flash` 与 `MiniMax-M4`；`minimax / DeepSeek-Flash` 快脑（自动配对、自定义与伴学专用密钥）默认采用低思考档（`thinking=True, reasoning_effort="low"`）以兼顾速度与实时 `@memo:` 捕获；主仓代理层透传 `blackboard.digest`，伴学设置页新增「伴学自省规则（`strategy`）」分类与效用标签，配套闭源伴学引擎同步发布 `3.5.3`。

## 3.5.3

**新增官方开源「资料阅读器」可选扩展（无损多图层整书批注、页边放大写字框、随手框选摘题、按图层无损导出矢量 PDF 与题库双向联动），并全面升级手写白板与阅读器共用的纸笔级书写墨水引擎。**

- **纸笔级书写墨水引擎（白板 & 阅读器共用）**：在 `frontend/whiteboard/whiteboard-ink-engine.js` 新增基于 `One-Euro` 自适应速度滤波的书写管线、双尺度采样率无关折角保真、收笔速度出锋、预测帧低延迟预览与三档书写笔锋（钢笔 / 中性笔 / 板书笔）及透字荧光笔；手写白板笔迹弹窗同步提供实时笔锋预览，告别「像在画板画图」的生硬写字手感。
- **官方开源「资料阅读器」可选扩展（`tiyouju-reader`）**：默认关闭（Zero Ghost UI），按需在「设置 → 扩展」免费开启并从工作台导航、试卷右键或题卡详情直达 `/reader`。支持整本 PDF 教辅、照片合集与 Word 渲染页的虚拟化流畅阅览（含书架、目录/章节、书签、页览与「批注页 / 有题页」筛选、护眼与暗色纸底、空格抓手拖拽）；支持多独立图层（如备课批注 / 课堂板书 / 分班板书）显隐、锁定与透明度调节，按页归一化 `0–1000` 坐标原子落盘至 `DATA_ROOT/plugins/tiyouju-reader/data/`（随整库备份一并带走，照片换序不错位，离页 `keepalive` 防丢墨），底层原 PDF / 原图与正式题面绝对只读零破坏。
- **课堂高频批注工具与题库双向联动**：内置 KaTeX 数学公式文字框（可改色、调字号、一键存为题库备注）、点击掀开的答案遮罩块（支持本页一键全掀/全盖）、激光笔；支持 **GoodNotes 风格页边放大写字框（`Z`）**（严格等比 `2×/3×/4×` 放大、辅助横线、右侧自动右移续写区与 `Alt+点击` 瞬移定位）、**随手框选摘题（`Q`）**（走正式 `question_layout` 原子事务写入待核对原图题卡，不自动识读、不自动通过或入库）以及 **按勾选图层无损导出带批注矢量 PDF**（支持全部页/批注页/当前页、保留答案遮罩打印空白练习卷，长中文批注防裁切）；书页点击题区即可联动查看题库解析、标签、变式题，一键跳转手写白板演草或将题区批注存为版本化解析配图。

## 3.5.2

**新增「设置 → 反馈」反馈箱与全站无干扰快捷截图收集，新增官方开源「知识图谱」可选扩展，并优化题库工作台题卡减噪与白板/OneNote 记录状态展示。**

- **设置独立「反馈」分区与快捷截图反馈箱**：在 `/settings` 与工作台偏好设置中独立拆出「反馈」分区，在工作台、录入页、旧题库与白板提供低调相机按钮（带积攒角标）与低冲突应用内快捷键（默认 `Alt+Shift+F`，屏蔽输入法组字与常用键冲突，可自由改键或一键关闭）。桌面版通过 WebView2 原生桥接精准只截当前题有据应用窗口，截图先仅留本机 `data/feedback/`（不自动上传、不进题库备份包）并轻提示「已送入反馈箱」；攒满 3 张（支持 2–5 张可调或关闭）时右下角弹出非阻断轻提醒条。反馈箱内置 Canvas 标注/打码器（红框圈出、红笔涂鸦、马赛克打码、撤销与恢复原图），支持一键「发送给作者」（直达 `community.tiyouju.com` 管理员后台并邮件提醒作者）或「导出反馈包 (.zip)」/「复制文字摘要」发给同事或群友。
- **官方开源「知识图谱」可选扩展（`tiyouju-knowledge-graph`）**：默认关闭（Zero Ghost UI），按需在「设置 → 扩展」免费启用并打开 `/knowledge-graph`；支持零导入基于当前题库标签层级与综合题共现关系实时生成知识网络、在用户明确确认 CC BY-NC 非商用协议后导入 `cn-math-taxonomy` 等外部数据包，以及自建可编辑学科图谱、自定义关系边与标签映射（数据隔离存放于 `DATA_ROOT/plugins/tiyouju-knowledge-graph/data/`，不改写正式题面与标签）。
- **题库工作台题卡减噪与演草状态升级**：移除中间题卡与紧凑行中冗余的 OneNote 有笔记徽标以保持题面清爽；右侧详情栏与右键菜单升级 OneNote 与手写白板记录状态（状态圆点、笔记次数 / 白板草稿页数与最近记录时间，并预聚合查询白板草稿计数）。

## 3.5.1

**针对高漫 M6 等数位板深度优化手写白板低延迟与真实压感曲线，新增文件夹右键「去白板做题」、紧凑键盘翻题快捷键与扩展中心一键在线更新，消除白板重开卡顿，修复英伟达 NIM / MiniMax 中文乱码与伴学设置窄屏右侧裁切问题。**

- **数位板低延迟与压感校准**：默认关闭高延迟弹簧防抖（旧配置一次性自动迁移，手动开启时改用高刚度低惯量参数），新增 `getCoalescedEvents()` 高频采集合批管线、按需懒扫描画布锚点、匹配画笔颜色/粗细的 WebView2 硬件墨迹预测与 `touch-action: none`；覆盖 `toStrokePoint` 消除 `0.3` 轻压死区，提供「轻柔 / 标准 / 锋利」三档压感曲线、实时采样率/压感自检条（自动诊断高漫驱动未勾选「启用 Windows Ink」的情况）及可选「笔速模拟」笔锋。
- **文件夹右键入白板、无 PgUp 翻题与流畅度优化**：Eagle 目录树单/多选文件夹、试卷/教材、标签、智能夹与章节右键新增「去白板做题」；白板多题切换新增 `Ctrl+←/→`、`Alt+←/→`、`Ctrl+,/.`、`Alt+↑/↓` 兼容无 `PageUp/PageDown` 键盘；伴学状态探测改为并行载入、KaTeX 内联字体 CSS 跨页缓存、延迟首屏自动落盘并提速后端 PNG 预览写入，消除退出重开白板卡顿；潜意识预思考防抖缩短至 600ms。
- **插件一键在线更新**：新增 `/api/plugins/<id>/check-update` 与 `/api/plugins/<id>/update` 端点，扩展中心已安装插件卡片支持「检查更新 → 更新至 vX.Y.Z」一键 SHA-256 校验原位升级并完整保留用户数据。
- **SSE UTF-8 解码与窄屏排版修复**：宿主伴学流式代理与识读/答题 SSE 读取显式按 UTF-8 解码，修复 NVIDIA NIM / MiniMax 等未声明 `charset=utf-8` 响应头的中文乱码；修复伴学设置弹窗在长模型名和窄窗口下右侧选项与性格卡片被裁切的问题（配套闭源伴学引擎同步发布 `3.5.2`，修复截断 JSON 外泄气泡并升级高频静默巡检与潜意识慢思考）。

## 3.5.0

**上线官方扩展插件体系并完成开源主仓与闭源伴学引擎解耦，新增离线手写几何规整与乱划擦除引擎、「看一眼画布」独立快捷入口、讲义模式导出、印刷解析自动归位与目录/试卷批量多选。**

- **官方扩展中心与闭源伴学 Sidecar 边界**：通过 `backend/core/plugins.py` 与「设置 → 扩展」统一管理内置及外置插件（默认开启手写白板、外部 AI 助手 / MCP；按需免费开启 OneNote 联动与独立闭源伴学插件 `tiyouju-companion`）。未安装伴学时白板零占位全宽展示，伴学专属配置、透明 Token 账单、记忆、贴纸与可选专用加密密钥全部收口至伴学插件设置弹窗；支持官方在线一键免费下载安装（Cloudflare R2 签名分发 + SHA-256 校验）与 `.tugplugin` 离线导入。
- **白板智能手写几何与伴学交互**：新增零依赖手写几何与手势引擎（停顿规整直线/箭头/圆/椭圆/常见多边形/圆弧/坐标系、右键按需微调、OneNote 乱划擦除防误触、3D 半虚线椭圆、磁吸与虚拟直尺）；侧栏底部将「看一眼画布」独立前置到「我做完了」右侧，更多点拨项收为简洁上下箭头按钮；新增四套离线人设插画头像与伴学快慢脑快捷选择浮层。
- **讲义树导出与印刷解析归位**：导出新增按问题脉络层级缩进的讲义模式（预览 / PDF / Word 三端一致）；菁优网及答案版截图中的印刷答案与解析自动识别落位且不覆盖人工修改。
- **批量整理与稳定性**：Eagle 文件夹与录题页试卷列表支持 `Ctrl`/`Shift` 多选和批量操作，新增全局同步指纹与活跃时间排序，改进桌面端退出确认与子进程安全收尾；开源主仓及社区 Worker 新增插件目录与邀请制开关。

## 3.4.0

**新增内置离线手写白板与流式伴学伙伴，并集中修复网友反馈的答案/解析贴图、删除选择题 D 选项与选择题选项自动归位问题。**

- **内置离线手写白板**：集成开源离线手写引擎 `js-draw`（MIT），题库支持单题打开、批量多题连续白板做题与自由白板；进入题目白板自动贴入高保真 KaTeX 题卡与配图，支持定制悬浮工具栏、多草稿页、防误触、PNG/SVG 导出及一键存为本题解析配图。
- **伴学伙伴与 SSE 流式对话**：右侧采用全新「橘叶窗台」视觉与动画伙伴形象，支持本地 0-Token 手绘 `?` 召唤、自主伴学（停笔自动观察、明显手写笔误直接提醒、顺畅书写静默不打扰）、分阶点拨、画布空间锚点、后台静默预思考（只读题目答案/AI 答案/标签）、SSE 端到端流式输出、随时打断（Barge-In）以及 4 套预设 + 自定义性格。
- **精简 API 设置与双脑协同**：「设置 → API 配置」精简排版并新增「推理与伴学」独立配置区，支持极速响应与深度推演自动协同（含 MiniMax M3.1 + M3 自动配对与截断优雅降级）。
- **网友反馈修复**：答案与解析支持直接 `Ctrl+V` 粘贴与上传图片；选择题允许删除 D 选项（保留至少 A/B 两项）；AI 识读选择题自动将选项拆分归位到对应选项槽。

## 3.3.26

新增问题脉络，可关联、排序和跳转，支持批量导入、按序加入试题篮及跨库迁移。社区上传和导出题包前可逐类选择链接、名称、备注及整卷未入库题卡，默认不附带。

修复题库桌面端迁移旧注释时可能误删本机记录的问题。只有数据库读回的完整链接、名称或备注与提交值一致，且提交后本机对应字段未变化时，才清理该字段。被拒收、有冲突或尚未确认的内容会保留，供下次打开时重新核对。

## 3.3.25

**录题助手正式进入安装版，并与普通上传合并为一个入口；参考链接、名称、备注进入题库数据层（链接可带视频秒点/区间），新增清除 AI 参考答案、入库后变更题组、纯文字直切题批量 AI 通过三条可预览、可撤销的批量维护路径。**

- **统一上传入口**：录入页“上传资料”默认走录题助手整卷核查（整页快读、双页并行、旋转/拼页、分区分组）；Word、多张照片或需手动排序走“普通上传”小入口，粘贴截图保留。助手只生成待核对题卡，不自动通过、不自动入库。
- **注释进题库**：链接（含 `t` 秒点/`t_end` 区间）、名称、备注不再只存浏览器本地；旧本地注释自动一次性迁移，修改不改题面、不生成新版本。可用 `annotations export/import` 单独搬注释（默认只补空）。
- **清除 AI 参考答案**：`clear-ai-answers` 按题目/整卷/题组/全库四选一，先预览后清除，整批可撤销。
- **变更题组**：`regroup` 把已入库题目挪到目标题组（编号或标题，找不到新建），保留审核状态，可撤销。
- **批量 AI 通过（仅纯文字直切）**：助手直切、无图、无候选图、无疑点、题型已定的题才整卷通过；先预览再确认，记为 AI 通过，不冒充人工。
- **2×2 配图排版**：按原图坐标推断行列，老卡不再错位成 3+1。
- **验证**：后端全量 3604 项通过（12 跳过）；录题助手真实模型连跑与突发压测全部完成，常规页约 15–23 秒。

## 3.3.24

**修复 3.3.23 的配图误判：多题截图拆出的选择题，选项文字没有读到时，不再把空的 A/B/C/D 当成四张缺失的选项图，不再一直提示“可能漏图”或把用户引向无法抠图的配图裁剪。**

- **拆题卡不再凭空要求 A-D 选项图**：只有识读结果明确描述 A-D 是图片选项时才要求补齐；缺选项文字交给选项编辑。
- **单图题保护不变**：单张截图里的图片选项仍保留 A-D 完整性检查。
- **人工确认仍有效**：此前在配图里人工保存过的卡不受影响。
- **验证**：相关配图、照片和选项测试 131 项通过；真实立体几何题卡原先的 `blocked_missing` 误判恢复为 `ok`。

## 3.3.23

**存疑卡会自动从原卷放大复核一次：优先换一家模型；只有一家时用同模型独立复核，并以 MinerU 旁证决定是否更新题面。复核结果只作证据，仍须人工通过；同一范围不会循环重读。**

- **自动入队**：读取报错、题干为空、选择题缺选项、题型未定、MinerU 旁证有明确差异的卡，自动进入持久化复核队列；已通过、人工改过、手动切题、停止识读、只缺配图或范围问题的卡不进入。
- **原卷放大**：按题目范围从原页重裁，留约 0.6% 边距，长边放大到约 2200 px；原图过小最多放大 4 倍，避免只放大出模糊图。
- **换模型或同模型复核**：优先使用与首次不同的已配置读图服务；只有一家时用同模型、独立提示重读，识读记录明确标注“换模型/同模型”。
- **三方对照**：第二次与 MinerU 旁证一致才更新题面；MinerU 支持第一次时保留第一次；没有旁证或三方不一致时保留第一次并标“放大复核与第一次识读不一致”。任何情况都不自动通过或入库。
- **异常不空转**：额度用尽或服务暂时不可用会暂停队列并稍后重试一次；第二次仍读不完整则保留第一次并给出提示。
- **界面与筛选**：“存疑”筛选包含排队中、复核中、仍有差异和复核失败的卡；成功复核后，第一次读取的历史报错不会再让卡一直挂在“存疑”。识读记录显示“放大复核（同模型/换模型）”。
- **其他收尾**：原卷左栏支持全屏；有图后不再显示旧的“配图失败”；自动拆分提示改为卷面一次，AI 读完整的卡不再重复提示。
- **验证**：后端全量 3530 项通过、12 项跳过；前端全量 808 项通过；ruff、eslint、迁移检查通过。

## 3.3.22

**Word 直读不再把公式符号读丢：Symbol 字体里的 √、∑、∫、∠、⊥ 等按 Adobe 编码完整保留，Wingdings/Webdings 图标按字体分别识别；认不出的符号会明确提醒，而不是悄悄消失。顺带修正 Word 公式上下标常挂错位置的问题。**

- **符号表补全**：`w:sym` 的 Symbol 字体映射从常用的十几个扩到整张 Adobe Symbol 编码表，根号、求和、积分、箭头、希腊大写字母等不再被丢掉；`w:char` 直接写 Unicode（如 `221A`）时也能保留原字符。
- **按字体识别**：Wingdings 3 的 `▸`、Wingdings 2 的勾选框、Wingdings/Webdings 的常用图标按各自字体的编码表解码，不再一律套 Symbol 表；`Home ▸ Paragraph` 这类菜单路径能完整读出来。
- **认不出就提醒**：遇到未知符号或未能完全转换的 Word 公式，导入结果会给出“请对照原卷核对”的提示，并列出字体与编码，方便手工补全。
- **上下标归位**：Word 把 `f(x) e`、`) r`、`1+t` 存成上下标的底数时，只把角标挂到最后一个变量上，得到 `f(x) e^{-2πixξ}`、`r^{2}`、`1+t^{2}`，不再整体加括号改变含义。
- **实卷验证**：用 OfficeCLI 的 `MsWord.docx` 复现并验证 Wingdings 3 箭头，用 `formulas.docx` 的 77 道公式核对积分、傅里叶变换、双曲函数等输出；新增 4 项回归测试。

## 3.3.21

**答题 API 不用再先去设置页“显性测试”：已保存密钥但还没测试通过时，答案区按钮直接变成“测试并生成答案”，点一次先测连接，通过后自动生成；不通过就在原地说明原因。**

- **一次点击**：`api_ready` 为 false 但 `configured` 为 true 时，按钮显示“测试并生成答案”；点击先调用 `/api/settings/library-ai/test`（会发一道合成题，可能消耗少量额度），通过后立刻生成当前题的答案，不再要求先离开编辑器去设置页。
- **不通过就地说清楚**：测试失败会在答案区显示具体原因和“去设置 → API 配置”入口，并弹错误提示；不会继续生成，也不会把失败藏起来。
- **没密钥仍去配置**：`configured` 为 false 时按钮仍是“去配置答题 API”，直接进设置页；测试通过后已打开的编辑器会自动恢复为“✨ AI 推荐答案”。
- **回归测试**：前端 803 项全过；测试覆盖 `checkApiReady`、`testApi`、配置按钮和超时/失败文案。

## 3.3.20

**答案与解析的 AI 推荐不再“没配置也转圈”：未配置或未测试答题 API 时，按钮直接变成“去配置答题 API”，并给出去设置的按钮；生成成功、失败、超时都有明确提示。**

- **先看配置**：编辑器的 AI 推荐组件打开时读取 `/api/settings/library-ai`；`api_ready` 不为 true 时，按钮改为“去配置答题 API”，答案区显示“尚未配置并测试答题 API……”和“去设置 → API 配置”按钮，不再发请求、不再转圈。
- **配置改变会跟上**：在设置里保存或测试后，已打开的编辑器会重新读取状态，按钮从“去配置”恢复为“AI 推荐答案”。
- **生成反馈**：成功在答案区留下“已生成，请核对后保存”并弹提示；失败弹错误提示并在答案区给出原因和设置入口；90 秒超时明确说“超时”，不再静默恢复按钮。
- **两处入口**：录题审核页和题库统一编辑工作台共用同一个组件；回归测试覆盖 `checkApiReady`、配置按钮和超时文案。

## 3.3.19

**两栏试卷“二、1–3”的裁片不再只剩一行：MinerU 把一个框里的几道短题各压成一行文字时，按字符比例分框高；补切 MinerU 时按题面内容配对，不再因为两栏同号只补出少数几张。**

- **分框修正**：`core/segment.py` 的 `_candidates` 遇到“框高远大于行数 × 一行”的合并文字框，改按题号在整段文字中的字符位置估算起点，并给行首题号 4 个单位的上留白；二、1–3 这类被压成一个文字框的短题现在各自拿到完整的两三行裁片。
- **补切配对**：`_assign_split_regions(missing_only=True)` 不再只认全卷唯一的印刷题号；题面文字与 MinerU 分块相似度达到 0.70 的题卡也允许补范围。两栏各从 1 编号时，不会因为题号重复而只补出 3 张。
- **实测**：`2ed181bc…` 照片 23 张卡全部拿到单题范围，二、1–3 的裁片覆盖完整题干，第 8 题由 AI 切法补出并标黄，完整性 23/23。
- **回归测试**：`test_layout_plan.py` 新增“高合并文字框按字符分题”用例；后端全量通过。

## 3.3.18

**修复“识读出错：image file is truncated”：页面缓存改为原子写入，读到半写文件时自动从原图重建，不再因为预览和识读同时生成同一张页面图而让整张题卡失败。**

- **原因**：`PageStore.load` 先看 `pages/page_0.png` 在不在，再打开；服务端预览和后台识读是两个进程，预览刚创建文件、还没写完时，识读打开的就是半张 PNG，Pillow 报 `image file is truncated`，题卡直接标红。
- **原子写入**：页面图和预览图先写到同目录的唯一临时文件，写完再用 `os.replace` 一次换名；任何进程看到的都是完整文件或还没有文件。
- **坏缓存自愈**：如果已有的缓存文件本身打不开（上次写到一半、断电、旧版本留下），`PageStore.load` 会从原始照片重新渲染并替换，不再把错误抛到题卡上；Windows 暂时不允许替换时，本次先用内存里的完整图，下次再换。
- **回归测试**：`test_photos.py` 新增“截断的页面缓存会被重建”；后端全量通过。

## 3.3.17

**修好“一张照片两栏、两栏都从 1 编号”时题文与裁片错位：题文按内容对回自己的 MinerU 分块，AI 切法补出的漏题也能落到现有题卡上。**

- **内容优先配对**：`core/pipeline.py` 的 `_match_split_items` 先用题卡文字与 MinerU 分块文字的相似度配对，再退回“大题+印刷题号/阅读顺序”；两栏各从 1 编号、拆分卡沿用占位卡大题时，不会再出现“一、1”的题文配到“二、1”的裁片。
- **合并块按行拆读**：新增 `_mineru_item_texts` 与 `_split_block_question_segments`，MinerU 把 2–3 道短题并进一个文字块时，按行首题号把文字分给各题，内容配对不再因为 `_text_in_regions` 只拿到整块而失效。
- **AI 切法补漏落到原卡**：`_layout_plan_split_items` / `_claim_planner_item` 把只有 AI 切法找到的题（如两栏中的第 8 题）配给已存在的识读卡并标黄；`_layout_plan_block_y` 在 MinerU 合并块里按块内比例切出新起点，`_trim_item_before_planner` 同时把上一题的裁片收回到新题起点之前，避免同一幅图出现在两张卡里。
- **完整性不再误报**：AI 切法补出的题从“可能漏题”清单中扣除；23 张卡、22 个 MinerU 分块、1 个 AI 补题时显示 23/23，而不是永久提示漏第 8 题。
- **实测**：`ee086f61…` 两栏照片 23 题全部配对正确；一、1–10，二、1–11，三、1–2 的题文与裁片一一对应，第 8 题由 AI 切法补出并标黄，无整栏/整页兜底卡。
- **回归测试**：`test_layout_plan.py` 新增两栏同号错位、共享文字块按行拆分、AI 补题认领与上一题裁片回退、合并块不重复切题四项；后端全量通过。

## 3.3.16

**允许同一份资料里出现重复题号：两栏各从 1 编号、同一页叠着两组练习、或大题标题没被 MinerU 认出来时，后面的题不再被当成“重复”丢掉。**

- **按真实断点分链**：`core/segment.py` 新增 `_number_runs`，在阅读顺序里遇到真正的题号回退（例如 1…5 之后又出现 1）就另起一条链；两条链都保留，不会只留第一条。
- **不误伤小问**：`17. … 2. … 18. …` 这种丢了括号的小问、以及同一行被 MinerU 重复输出的题号，仍按原来的规则跳过；只有行首、高置信度的题号才触发新链。
- **两栏同号**：左栏 1…5、右栏 1…5 的整页照片，现在两栏都会切出来；之前第二次估计分栏时只拿第一条链，右栏会被并成同一栏后整栏丢失。
- **大字标题缺失也能救**：同一页叠着“练习一 1…3、练习二 1…3”时，即使“练习二”不是“一、二、”格式的大题标题，也会按题号回退分成两组。
- **单图仍然顺序编号**：单张照片切完后仍由 `_renumber_split_family` 按大题和印刷题号重排成 1…N，列表不会出现两个“第 1 题”交错；试卷 PDF 继续保留原印刷题号。
- **回归测试**：`test_section_restart.py` 新增两栏同号、同页叠两组练习、以及小问重复号不拆链三项；后端全量通过。

## 3.3.15

**新增第三条异步“切法提案”线：AI 整页只看结构，和 MinerU、内容识读并行；用来补 MinerU 和视觉都漏掉的题。**

- **只回结构**：`core/readers.py` 新增 `plan_cut_layout` 与 `LAYOUT_PLAN_PROMPT`，整页只回 `{col, section, number, y}`，不抄题干、不抄选项；解析器丢弃无效行，同题号不同大题保留。
- **异步并行**：`core/pipeline.py` 新增 `_LayoutPlanAhead`，在 worker 里与 MinerU、内容识读同时跑；合并点等最多 12 秒，晚到保留已完成页，失败/超时不影响原流程。
- **合并切法**：提案转成 `located` 起点，吸附到真实文字行，再与 MinerU 起点按栏+题号合并；MinerU 漏号、视觉也没读到的题由提案补出。
- **补卡策略**：MinerU 有文字的补成黄色文字草稿；连文字块都没有的补成黄色原图卡，标明“AI 切法找到题号，请识读或核对原图”。
- **完整性与提示**：三方对账（AI 切法数 / MinerU 数 / 卡数），卷面显示“AI 切法补出 N 题”；旧“可能漏题”提示在有新卡后自动撤下。
- **实测**：`a2e8…` 单页 23 题连续两次 23/23、栏位题号顺序全对，位置中位误差 1.8%–2.0% 页高；`7fc9…` 10 题 10/10，且找回了 MinerU 本机切题漏掉的第 5、7 题（原 8 题）。
- **回归测试**：新增 `test_layout_plan.py`（解析器、提案合并、去重），并补单卡补题/切法线程/`segment_paper` 提案补卡测试；后端 3,499 项通过。

## 3.3.14

**修复单张整卷照片的“重新切题”：按大题分别排题号、补回 MinerU 漏掉的题号块、把未匹配的 MinerU 题补成黄色草稿卡，并在卷面显示识别完整性。**

- **按大题分链**：`core/segment.py` 不再用一条全页递增题号链。每个“一、二、三”大题各自排链，题号从 1 重新开始不会被当成重复或漏题；`2.2025年…` 这类年份开头的题号、`9下图…` 这类丢了点号的题号也能识别。
- **漏号块补回**：题号被照片阴影/扫描裁掉、但块本身仍是题目的，只有“缺号数=块数”时才按阅读顺序补，避免把续行当新题。
- **单图重新切题可用**：`vision_direct` 单图卷的 MinerU 结果留在 `mineru_result.zip`，重新切题和只读预演改为读取这份缓存，不再报“没有 MinerU 解析结果”。照片页即使标成 manual，也不再整页丢弃新题卡。
- **MinerU 补题**：视觉模型漏掉的整栏题，由 MinerU 的题号、单题范围和文字直接补成黄色草稿卡，标注“MinerU 补出的题”，不自动通过、不静默入库。
- **完整性提示**：按大题最大题号估算本页题数，卷面显示“共 23 题 / 当前 23 张卡”；不足时明确提示可能漏哪几题。
- **单图卡号**：单张照片的题卡按大题和印刷题号重排为 1…N，避免“第 4 题”在不同大题重复导致列表错序；试卷 PDF 仍保留原印刷题号。
- **重新切题按钮**：只有确实有 MinerU 来源（数据库或缓存）才显示；没有来源的卷不再给出必然失败的入口。
- **回归测试**：新增 `test_section_restart.py`，覆盖大题重编号、年份题号、裸题号和漏号块；后端 3,490 项、前端 803 项通过。

## 3.3.11

**MinerU 上传中断后可接回原批次继续切题，单题原图补切与选项数核对；修复 3.3.10 带图题下载成功后因 `img_caption` 整卷失败，以及统计题行首小数被误判成新题号。**

- 说明：[3.3.11 更新说明](docs/releases/release-notes-v3.3.11.md)

- **MinerU 中断续接**：`core/mineru.py` 在上传成功后写入 `mineru_batch.json`（批次号、原文件 SHA-256、账号摘要，不存 Token）；中断后优先轮询原批次，只有原文件与账号都匹配才复用。批次不存在/无权限/下载地址失效（`-60012` / `-60013` / HTTP 404 / 410）时删除检查点，下一次可重新提交；已有有效 `mineru_result.zip` 时直接复用并清理遗留检查点。
- **单题原图补切**：单张图片已有多张题卡时，“继续补切原图”只补 MinerU 单题范围与差分旁证，不重新识读、不改已保存题面；题号不完全对上的题仍可手工调整范围。
- **选项数与差分**：识读新增【选项数】，纯图选项也计数；题卡少读/多读时明确提示；编辑器按数量展开 A–H 并标注“未识读”。`cm` / `m` 等单位前缀差异整段报出；行首 `50.03` 不再被当成第 50 题的题号。
- **带图题解析修复（3.3.10 回归）**：MinerU 内容块带 `img_caption` 时不再把未知字段传给 `Block`，下载成功后不会整卷退手工。
- **回归测试**：补充中断批次失效清理、有效缓存清检查点、真实样式选项数、长度单位差分、测量数据题号与带图题块入库测试；后端 3,477 项、前端 803 项通过。


## 3.3.10

**实现题干配图原卷级 1:1 排版还原（同行底对齐、段间插图、框外图注、左文右图与防吞字裁图）、组卷本卷临时排版微调，以及配图编辑极简顶栏与全键盘工作流（响应 #58）。**

- 说明：[3.3.10 更新说明](docs/releases/release-notes-v3.3.10.md)

- **题干配图原卷级自动版面与全链路对齐**：新增 `backend/core/figure_layout_infer.py`，基于几何坐标自动聚类同行图组（`row_group`）、推断段间插图 `anchor`（带公式防截断与左文右图 `layout: "right" / "left"` 自动保留）、绑定严格框外子图标签 `caption`（`甲乙丙丁`、`图1~图10`、`图(a)`、`图Ⅰ`）并设置上下双向裁图防吞字护栏（`min_top_y` / `max_bottom_y`）；`anchor` / `row_group` / `layout` 豁免于 `content_hash`，改动自动就地同步不生成冗余版本；`qb-render.js`、`exam-layout.js`、`workbench-*`、`library_pdf.py`、`library_clipboard.py` 与 `library_export.py`（单行原子 `cantSplit` 无跨页孤行表）全链路 1:1 同步。
- **组卷本卷临时排版微调**：扩展 `library_drafts.py` 与前后端同构 `apply_figure_layout_overrides` / `applyFigureLayoutOverrides`，正式题库 A4 侧栏（`library.html` / `library.js`）与 Eagle 组卷「调整」浮窗（`eagle-print-preview.js`）支持单题临时切换「插图位置 + 多图排布（默认 / 同行一行 / 自然折行）+ 恢复原样」，仅作用于当前草稿且 Word / PDF 导出完全一致。
- **配图弹窗极简顶栏与全键盘闭环（#58）**：精简 `index.html` / `styles.css` 顶栏工具条与上下文条，将快填预设收纳为「快填 ▾」菜单并隐藏冗余多行快捷键条为右上角浮层按钮；`app.js` 新增框下实时小字徽章、方向键空间选框、`Enter`/`/`/`F2` 进小字框、`Esc` 仅回滚小字不关窗、`Tab` 连环打标、`M` 原地改归属、`Shift` 移框、`Ctrl` / `Ctrl+Shift` 四边独立缩放、同行组联动换位与 `figures` 模式完整撤销重做栈。
- **连接测试与社区端同步**：`library_ai_settings.py` 与 `reader_test.py` 增强合成连接测试答复校验，同步更新 `community/web` 样式与题包浏览体验。
- **回归测试**：新增 `backend/core/test_figure_layout_infer.py`、`frontend/test_stem_figure_layout.js` 与 `frontend/test_figure_keyboard_workflow.js`。


## 3.3.9

**修复部分 Windows 电脑缺少 WebView2 运行环境或本地存储异常时，题库界面一直停在「正在载入试题数据...」且点击「设置」无反应的问题。**

- 说明：[3.3.9 更新说明](docs/releases/release-notes-v3.3.9.md)

- **启动器 WebView2 环境检测与安全回退**：`app_window.py` 新增 `_webview2_availability()` 与 `_run_fallback_browser_window()`，启动窗口前核验 `.NET Framework >= 4.6.2` 及 Edge WebView2 Runtime `>= 86.0.622.0`，避免 `pywebview` 静默降级到 IE11（MSHTML）导致现代前端脚本全部无法解析；缺失 WebView2 时优先改用本机 Edge / Chrome `--app=` 独立窗口并保持双击图标焦点唤起，两者均缺失时明确弹窗提示安装并尝试默认浏览器打开。
- **题库工作台初始化加固**：`frontend/eagle/workbench.js` 为剩余顶层 `localStorage` 读写补齐 `try/catch`，兼容 `document.readyState !== 'loading'` 时直接执行 `init()`，并为 `init()` 增加异常兜底提示与一键刷新。
- **纯 ES5 启动看门狗与设置回退**：`frontend/eagle/index.html` 增加 ES5 早期错误采集与 4.5s 启动看门狗，即使被手动在 IE11 / 旧版内核中打开或主脚本未能载入，也会将「正在载入试题数据...」与「正在载入题库文件夹树...」替换为明确诊断提示与刷新按钮，并为缺失主脚本时的设置按钮提供原因提示。
- **回归测试**：新增 `frontend/test_eagle_boot_resilience.js`，并在 `test_app_window.py` 新增 `WebView2FallbackTests`。


## 3.3.8

**新增题库单题相似题查找与多维骨架匹配、修复人工改标误令 AI 标签建议整批失效、固定题卡「查看解析 / 收起解析」按钮位置并打磨三点更多菜单交互。**

- 说明：[3.3.8 更新说明](docs/releases/release-notes-v3.3.8.md)

- **单题相似题查找与多维骨架匹配**：`library_similarity.py` 新增 `find_similar_for_publication()`、`similar_questions_view`（`GET /api/library/<publication_id>/similar`）以及题干前缀清洗、数学原子抽取与候选骨架扩展召回；`eagle/index.html`、`eagle/workbench.js`、`eagle/workbench.css` 新增「查找相似题」弹窗（支持返回前 10 / 20 / 30 题），可直接在弹窗中定位原题、加入试题篮、绑定同源变式或合并去重。
- **AI 标签建议防误失效与局部过期**：`library_tagging.py` 新增 `_sync_active_suggestion_revisions()` 与 `StaleTagSuggestionError.partial_kind`，联动 `library_assistant.py`、`library_browse.py`、`library_jobs.py`，人工增删改或合并题目标签时同步推进在途/待核对建议的 `assignment_revision`，避免整批误判失效；任务落库时回写当前标签修订号；前端采纳遇 `partial_stale` / `stale` 时刷新题卡并提示具体失效原因。
- **题卡解析按钮锚定与三点菜单交互**：`eagle/workbench.js` 与 `eagle/workbench.css` 将题卡操作与标签栏（`.qc-card-footer`）移至展开解析区（`#analysis_box_`）上方并同步 `aria-expanded`，点击「查看解析 / 收起解析」时按钮位置保持原地不动；题卡与紧凑行「更多操作」改用精致 SVG 三圆点（`.eagle-card-more-btn`），菜单支持按弹出方向原地微弹动画、再次点击同按钮收起、`Esc` 收起以及滚动/缩放自动收起。
- **回归测试**：新增 `frontend/test_eagle_analysis_toggle_anchor.js`、`frontend/test_eagle_more_button_and_menu_ux.js`，并扩充 `test_library_similarity.py`、`test_library_tagging.py`、`test_eagle_dedup_and_variants.js` 与 `test_eagle_tag_suggest.js`。


## 3.3.7

**补齐截图后台补图连续计时与 MinerU 实时阶段、升级配图冲突分级策略、修复 OneNote 盲按缩放并支持自动全屏与恢复「复制题目 ID」，以及修复题库工作台缩放下三点/右键菜单偏移裁切。**

- 说明：[3.3.7 更新说明](docs/releases/release-notes-v3.3.7.md)

- **截图后台连续计时与 MinerU 实时状态**：`pipeline.py`（`_MineruAhead._run`）与 `figure_jobs.py`（`_run_mineru_followup`）补传 `on_state` 写入并清理 `mineru_state.json`；`views.py` 新增 `background_processing`（有活跃补图/切框时绕过 304 缓存）并在 `vision_direct` 读题阶段透出 `vision_direct_followup`；`app.js` / `styles.css` 改用 4 步并行阶段条（`排队 → AI 读题 → MinerU 抠图 → 待审核`），文字出完后顶部持续每秒走表直到后台全部完成，同步区分侧栏摘要、`QBNotify` 提示与全屏横条。
- **配图冲突分级策略（`FIGURE_REVIEW_POLICY_VERSION = 16`）**：`figure_policy.py` 扩充仅在已挂图且无主提示词时兜底生效的 `_BOUND_VISUAL_CUE`（覆盖阴影/涂色/彩色面积、数图形、网格/点阵/七巧板/钟面/三视图/展开图/数轴上）；新增 `is_verified_single_image_printed()`，单题截图（`single_image` + `mineru_parallel`）经墨迹初筛与结论直接确认为 `printed`/`mixed` 时解除 `conflict` 硬拦并保留黄卡提示；多题卷与存疑/手写/无审计配图继续硬拦；`app.js` 对无“如图”已挂图待确认卡改用温和标题「请确认配图是否属于本题」。
- **OneNote 缩放、全屏与复制题目 ID**：`onenote_bridge.ps1` 移除 `Set-OneNoteZoomByKeyboard` 盲按快捷键以保留用户缩放比例；新增 `Find-OneNoteComWindow` / `Enable-OneNoteFullPageView` / `Enable-OneNoteFullScreen` 在打开时默认最大化并幂等进入原生 `FullPageView` 整页视图（不盲发 `F11`），覆盖 `navigate`、`navigateFirst` 与 `ensure_window`；`library_onenote.py` 在顶部链接行恢复 `复制题目 ID`（`tiyouju://copy/<id>`，点击不抢焦点，标题保持 `第 N 题`）。
- **Eagle 工作台缩放下浮层定位修复**：`workbench-render.js` 新增 `getEagleViewportZoomScale(el)` 修复 `positionEagleContextMenu` 与悬停提示在 CSS `zoom` 下的二次放大偏移并支持点击 `···` 按钮右对齐锚定；同步修复 `workbench.js` 的 `openOneNoteHistory` 弹窗与 `workbench-utils.js` 的 `orientEagleMenuFlyout` 缩放宽度判定。
- **回归测试**：新增 `frontend/test_eagle_context_menu_zoom.js`，并扩充 `test_stress_regressions.py`、`tests.py`、`test_processing_progress.js`、`test_library_onenote.py`、`test_onenote_attempt_bridge.py` 与 `test_onenote_copy_question_id.js`。


## 3.3.6

**修复单图多题直读补图与 A3 双栏挂图、暗底/彩色截图误裁、并发上传 SQLite 锁死锁、KaTeX 平行符号公式隐身及审核页放大镜残留。**

- 说明：[3.3.6 更新说明](docs/releases/release-notes-v3.3.6.md)

- **单图直读、多题拆分与 A3 双栏挂图**：`pipeline.py` 新增 `_attach_split_figures()`、`_question_expects_parallel_figure()`、`_sort_boxes_reading_order()` 与 `_assign_split_card_slots()`，为单图多题直读按卡唯一挂接第 0 页 MinerU 抠图并整卷复用暗色 UI/两阶段手写过滤，单/多题路径均支持 4 图选择题自动映射 `A/B/C/D` 槽位；补齐 `FLAG_PARALLEL_FIGURE_PENDING` 轮询衔接与 `ahead` 线程在视觉拆分期间完成的竞态处理；新增 `_split_single_two_column_item()` 与 `_is_unsplit_column_panel()` 防止 A3 双栏被横切或未拆分整栏题卡抢图；`readers.py` 新增 `UNBOXED_FIGURE_RULES` / `has_candidate_boxes` 与 `_unboxed_missing_figure()` 对齐无框提示词，扩展 `_PARALLEL_FIGURE_VISUAL_CUE` 并优化截图状态栏裁剪。
- **暗底/低对比度图保护**：`photos.py` 的 `find_page_quad()` 新增亮度与内外对比度守卫防止误做透视裁剪；`imaging.py` 优化 `is_dark_ui_box()` 保留黑板/深色模式清晰数学配图同时继续过滤纯黑边与细长状态栏；`readers.py` 墨迹分类明确暗底数学图为 `印刷`。
- **并发上传 SQLite 写重试**：新增 `backend/core/db_retry.py`（`is_sqlite_lock_error()`、`run_sqlite_write()` 抖动指数退避），覆盖 `intake.py`、`views.py`、`pipeline.py` 与 `figure_jobs.py` 写事务，且 `prepare_auto()` 不再吞掉 `OperationalError` 误降级手工模式。
- **KaTeX `\parallel` / `\nparallel` 渲染修复**：`qb-render.js`、`eagle/workbench.js`、`eagle-filter-bar.js`、`library_export.py` 改用 `\mkern5mu/\mkern-6mu/\mkern5mu` 系列宏，规避 HTML5 `innerHTML` 解析 `<mo><mspace/>` 吞掉 `.katex-html` 导致整段公式隐身（`width: 0`）。
- **审核页放大镜残留修复**：`frontend/app.js` 跟踪 `lensTarget` 并在页面/弹窗/筛选切换、卡片重渲染替换及滚动/滚轮/失焦/移出/`Escape` 等事件中统一 `hideLens()`；`frontend/styles.css` 为 `.lens` 补充 `visibility` 切换。
- **新增回归测试**：新增 `test_stress_regressions.py`、`test_lens_dismiss.js`、`test_parallel_katex_render.js`，并扩充 `test_photos.py`、`test_figure_ink_classification.py`、`test_background_figure_refresh.js`。


## 3.3.5

**修复应用内自动更新遭遇 123 云盘跳转报错「更新地址不是 tiyouju.com。」、重制全端透明圆角图标消除桌面白边，并完善发版流水线 UTF-8 输出与镜像预热。**

- 说明：[3.3.5 更新说明](docs/releases/release-notes-v3.3.5.md)

- **应用内更新与官网分流兼容**：`website/lib/pan123.mjs` 与 `website/worker.js` 对客户端更新器请求（`User-Agent: tiyouju-update`，未显式指定 `?source=cn` 时）保留在同源 `tiyouju.com` Cloudflare R2 直吐，彻底解决国内用户点击软件内「下载并安装」因 302 跳往 `123clouddisk.cn` 触发「更新地址不是 tiyouju.com。」的问题（浏览器正常下载与 `?source=cn` 仍走 123 云盘直链 302 加速）；`app_update.py` 的 `INSTALLER_URL` 显式附带 `?source=r2` 固定走同源 R2 并发分段下载。
- **桌面与全端图标去白边**：重制 `assets/app-icon.png`（`256×256` RGBA）、`assets/app.ico`（16–256 全 7 档透明圆角帧）、`frontend/app-icon-256.png`、`frontend/favicon.png`、`website/public/assets/app-icon.png`、`community/web/public/app-icon.png`、`skills/tiyouju/assets/logo.png` 及分享封面 `og-cover.png`，清除四个圆角外的不透明白色三角与抗锯齿白边；在 `test_app_window.py` 新增四角透明像素回归检查。
- **发版流水线修复**：为 `packaging/upload-123pan.py` 强制启用 UTF-8 标准输出/错误重配置并设置 `PYTHONUTF8`/`PYTHONIOENCODING`，移除 `.github/workflows/release.yml` 镜像预热的无效 `-OutFile $null` 参数。


## 3.3.4

**查重倒排索引与全库扫描修复提速、目录树与图片处理轻量化、全仓 Ruff 格式修复，以及官网手写过滤描述修正。**

- 说明：[3.3.4 更新说明](docs/releases/release-notes-v3.3.4.md)

- **查重召回修复与增量索引**：`library_similarity.py` 按去重骨架建立三元组倒排索引并保留 `inv.exact`/`inv.skel_exacts`，消除多份完全相同副本对 40 条候选名额的挤占；`scan_library_clusters()` 使用无序骨架对 `seen_skel_pairs` 去重并按连通分量构图，解决单向候选取舍漏判与同骨架大批量变式退化；`_indexed_library()` 热校验与 `scan_library_clusters()` 改用 `json_extract` 避免加载/解析无关 `extras`/`content` 胖 JSON，并在索引变更时仅增量拉取缺失条目。
- **目录树、部分索引与图片处理**：`library_folders.py` 仅提取教材 `content.section`、消除 `folder_question_ids()` 重复查询并加入环路安全的子树计数缓存；`library_tag_groups.py` 预取分组标签；`models.py`/`0038_pending_reread_index.py` 新增 `question_pending_reread` 条件索引；`imaging.py` 减少单段拼接拷贝与行扫描开销。
- **工程门禁与官网修正**：统一修复 524 个 Python 文件的 Ruff 格式并通过全部静态检查；修正 `test_v1103_speed` 跨测试索引缓存隔离；同步更新 `website/public/index.html` 的纯手写草稿过滤文案。
- 回归：`ruff check`/`ruff format --check`/`mypy`/`eslint` 零错误，后端全量 **3,429 项**、桌面与打包 **208 项**、前端 **766 项**、官网 **13 项**与社区 **60 项**及构建全部通过。


## 3.3.3

**单图重读恢复异步 MinerU 补图与刷新按钮、配图裁剪自适应外扩与人工所见即所得、审核页题型选择器升级，以及 123 云盘直链加速与发版自动同步。**

- 说明：[3.3.3 更新说明](docs/releases/release-notes-v3.3.3.md)

- **单图重读异步补图与刷新控制**：`process_rereads()` 补齐单图异步 MinerU 补图（`FigureJob(MINERU_FOLLOWUP)` / 复用本地缓存 `mineru_result.zip`）；区分额度/异常自动回退与人工手动停止 MinerU；`figureJobNotice` 区分 MinerU 后台抠图文案并内嵌 `刷新题卡` 按钮；旧版已卡在 `blocked_missing` 的单图卡可直接点击 `自动补图 (MinerU)`。
- **配图裁剪精度与自然宽高比**：自动框按框边纸底亮度自适应计算墨迹阈值并支持未收敛边撤回、暗底图不外扩、小图按长边比例缩放余量；人工框选严格所见即所得；缓存摘要联动，画布按原图 `naturalWidth`/`naturalHeight` 适配缩放与比例。
- **审核页与分发提速**：重做题型选择器、内联快捷修复与过期旗标同步；官网与社区完成窄屏适配与关键 CSS/JS 内联缓存；接入 123 云盘国内直链 302 加速与 `upload-123pan.py` 发版自动同步（保留最近 3 版）。
- 回归：`ruff check`、`mypy`、`eslint` 零错误，后端核心配图/重读/切手工回归与打包单测全部通过。


## 3.3.2

**桌面端第二轮交互打磨、本机轻量还原点、社区导出含金量指标，以及资源社区 v2 全量上线。**

- 说明：[3.3.2 更新说明](docs/releases/release-notes-v3.3.2.md)

- **桌面端交互抛光与还原点**：雪白瓷面 Toast 避让、QuickLook 边界态与 `B`/`F` 快捷键、分屏页码点击跳转、`Ctrl+F` 找题键盘高亮与通透弹窗背板；新增 `restore_points.py` 本机数据库快照还原点（手动触发、上限可配、恢复前自动留档）；社区导出 `library_transfer.py` 写入 `stats` 含金量统计。
- **资源社区 v2 焕新上线**：三层内容发现（精选专题 / 好题板书 / 教学心得）、KaTeX 活版题样封面、列表 QuickLook 连续翻看（`←`/`→`/`B`/`Enter`）、`/p/:id` 微信 OG 短链与高清「教研分享图」生成器、留言与勘误反馈、收藏与关注、个人教研室主页、实时付款邮件提醒与可信作者免审通道（含原卷仍先审后发），以及 SWR 缓存/预取/拖拽上传本机核验。
- 回归：`ruff check`/`format`、`mypy backend/core`、`eslint` 零错误，前端 760 项、后端核心回归 57 项与社区 60 项及构建全部通过。


## 3.3.1

**录题首屏并行秒开、弱 ETag 304 与试卷列表缓存加速、工作台缩放视口溢出修复，以及全站高频交互手感深度抛光。**

- 说明：[3.3.1 更新说明](docs/releases/release-notes-v3.3.1.md)

- **录题页首屏并行秒开与后端缓存提速**：在 `frontend/index.html` 头部解析阶段同步并行发起 `/api/status`、`/api/papers`、目标卷详情与上次浏览页高优先级原卷图，彻底打破 4 级串行请求瀑布，并增加首屏瓷白骨架屏与空态零闪烁守卫；`frontend/app.js` 直接复用在途预取并支持目标卷先于侧栏列表渲染，侧栏试卷支持悬停/按下预取；修复 `paper_detail` 弱 ETag（`W/"..."`）304 协商失效与前端 `cache: "no-store"` 阻断 304 问题，为 `GET /api/papers` 增加 5 条聚合查询指纹缓存、每卷快照复用及 `?slim=1` 批量计数；`qb-render.js` 支持 `firstBatchSize: 5` 首屏首批 5 卡秒出画面并用 `WeakMap` 缓存题卡签名。
- **工作台首页缩放与矮屏适配修复**：在 `eagle/index.html`、`eagle/workbench.js` 与 `tug-theme.css` 同步 `--eagle-ui-scale` 变量并将 `body.tug-eagle-body` 高度折算为 `calc(100dvh / var(--eagle-ui-scale, 1))`，彻底解决开启界面缩放（>100%）时底部搜索栏与页脚被窗口/任务栏遮挡的问题；首页容器启用 `container-type: size` 与两档高度自适应紧凑排版。
- **全站高频交互深度抛光**：修复 `tug-theme.css` 中 21 处缺失时长的过渡规则；工作台搜索框新增内联 `×` 一键清空与 `Esc` 快捷清空，修复搜索框聚焦时 `Ctrl+V` 粘贴截图无响应问题，左右栏拖拽条支持双击复位默认宽度，题库长列表新增悬浮「回到顶部」按钮，试题篮计数变化新增轻弹反馈；录题页左侧原卷画布升级光标锚点 `Ctrl + 滚轮` 缩放、放大后拖拽平移与聚焦键盘翻页缩放，并在原卷与题卡间新增可拖拽记忆比例、双击复位的分屏分隔条。
- 回归：`ruff check` / `ruff format` / `mypy` 零错误，桌面与打包 `unittest` 202 项、前端 `eslint` + `node --test` 760 项、后端关键回归、官网 7 项及社区 54 项与构建全部通过。


## 3.3.0

**全站「清透晨光」视觉重塑、工作台快捷首页、单图直连看图快通道，以及从 SQLite / HTTP 缓存到 KaTeX / 虚拟列表 / GPU 合成层的全栈流畅度大提速。**

- 说明：[3.3.0 更新说明](docs/releases/release-notes-v3.3.0.md)

- **全站视觉焕新与交互精简**：新增独立可回退的清透雪白晨光主题层（`frontend/tug-theme.css`）与可切换工作台快捷首页（`frontend/tug-home.js`）；大幅减少厚重深绿并全面去除默认蓝色勾选框（定制统一亮翠圆角复选框）；重绘全选底部操作条为纯净雪白悬浮条；精简工作台左上角 `≡` 主菜单并将缩放/配图/面板设置归拢至「偏好与系统设置 → 显示与导出」；彻底重做录题页左上角、瑞士极简底线步骤轨、等高对称筛选/视图双组工具条与原卷画布顶栏；宽幅美化初次欢迎弹窗。
- **单张图片识读快通道**：单张图片（无论截图、手机图还是复制/拖入的文件）统一跳过 MinerU 排队直接交由看图模型整图识读，带图或多题时后台按需补图与收窄范围，并默认保留原图色彩不套扫描件滤镜。
- **全栈流畅度优化**：生产态启用 SQLite 持久连接（`CONN_MAX_AGE = 600`）保留 64 MB 页缓存与 256 MB mmap，冷启动磁盘清扫移入后台守护线程；修复 `FileResponse` 缺失 304 问题，为静态资源、原卷页图与题库配图快照补齐真 `ETag` / `304 Not Modified` 与 `immutable` 强缓存，并对原图快照 SHA-256 校验与页面 HTML 模板做内存缓存；`qb-render.js` 新增 3,000 条 KaTeX 公式 LRU 缓存；`eagle-virtual-list.js` 增加同窗口零回流快返、rAF 合并 `ResizeObserver`、增量偏移更新与 $O(1)$ ID 索引；工作台点击聚焦 $O(1)$ 化、搜索输入 IME 守卫 + 80ms 防抖、配图懒加载异步解码；录题分屏原卷增加相邻页预加载与同页题框原地高亮切换；去除滚动层 `backdrop-filter` GPU 模糊重绘与 `transition: all`，并为题卡接入 `contain: layout style` 与离屏 `content-visibility: auto`。
- 回归：`ruff check` / `ruff format` / `mypy` 零错误，桌面与打包 `unittest` 202 项、前端 `eslint` + `node --test` 760 项、后端关键回归 179 项、官网 7 项及社区 54 项与构建全部通过。


## 3.2.2

**完整发布手机截图原图收窄与暗色黑块过滤修复，并补全 `mode="mineru"` 单图兜底暗色剔除、`FigureJob` 查询性能优化与全仓 CI 门禁。**

- 说明：[3.2.2 更新说明](docs/releases/release-notes-v3.2.2.md)


## 3.2.1

**修复手机截图原图收窄与暗色 UI 黑块误加配图问题，全面加固录题流水线、`FigureJob` 队列、前端交互与 Eagle 教材小节加载。**

- 说明：[3.2.1 更新说明](docs/releases/release-notes-v3.2.1.md)

- **手机截图原图收窄与暗色 UI 黑块过滤**：`intake.is_small_screenshot()` 改为读取图片真实像素尺寸而非 72dpi PDF point；`imaging.is_dark_ui_box()` 与墨迹分类新增 `非配图`（`non_figure`）双层拦截手机相册黑边与暗色工具栏；`_attach_parallel_blocks()` 自动收窄 `single_image` 左侧裁框到题干与有效配图区域，教师改字不再阻止 `MINERU_FOLLOWUP` 补图，异步模式直接复用在途 `_MineruAhead` 不重复上传。
- **后台配图队列与入库管线加固**：`FigureJob` 新增 SQLite 锁冲突重试、`reusing_active_ids` 缓存、`CLASSIFY_BIND` 优先调度、租约超时与额度耗尽清理待处理标记，并修复 `cancel-figure-job` 后 `question.save()` 覆盖回写的问题；`parse_mode="mineru"` 正确透传看图授权并回写 `figure_layout` / `figures_handwritten`；`compute_deferred_figure_binding()` 按题卡页码过滤版面块避免全书扫描；`readers._post()` 新增 `ChunkedEncodingError` / `ContentDecodingError` 重试；`run_worker` 后台配图通道使用低优先级租约与配置锁隔离。
- **录题前端与 Eagle 侧栏修复**：`pollFigureJobs` 编辑态同步清理已完成状态并在保存/关闭编辑后自动刷新；`E` 键与原卷对照编辑改用同步展开折叠卡；`intake-split-canvas` 同页切卡复用原卷 `<img>`；修复 `refreshPaper` 404 停轮询、快速切卷防串台与全局粘贴弹窗守卫；修复 Eagle 题库侧栏部分教材小节仅显示 1 题的问题。
- 回归：后端关键回归套件（`test_photos`、`test_figure_jobs`、`test_figure_ink_classification`、`test_local_intake`、`test_mineru_outage` 等）与全量前端 `eslint` + `node --test frontend/test_*.js`（760 项）全部通过。


## 3.2.0

**手写草稿两阶段自动过滤并支持一键恢复；有图题卡文字先出、配图改由持久化 `FigureJob` 后台队列处理；新增可选“图下小字（`figure.caption`）”。**

- 说明：[3.2.0 更新说明](docs/releases/release-notes-v3.2.0.md)

- **手写配图两阶段自动过滤（Phase 1）**：`imaging.figure_batch_sheets()` 采用 3–4 张无蓝框外置顶部编号干净拼条（宽图自动纵向堆叠），`figure_ink.classify_candidates()` 先批次初筛再对疑为手写者做单张放大独立二审，仅两次均确认为纯手写时自动剔除，覆盖自动认领、`mineru_parallel` 与几何检查全通道；选择题选项槽受保护，混合框不误删；`FIGURE_REVIEW_POLICY_VERSION` 升至 `15`，防止策略升级复活已过滤手写；题卡与放大预览新增折叠恢复面板及 `POST /api/questions/<id>/restore-ink-figure` 一键恢复（`QB_FIGURE_INK_AUTO_EXCLUDE=0` 可关闭）。
- **文字先出 + 持久化后台队列 `FigureJob`（Phase 2）**：新增 `FigureJob` 模型及数据库迁移 `0037_figurejob`、worker 独立 `figure_job_lane` 与启动中断恢复。含候选图的题卡先交出题干与选项，老师编辑文字不被后台配图覆盖；纯文字题创建 0 任务；处理中拦截通过与入库，提供「手动框图 / 确认无图」随时取消接管、失败一键「重试配图」、指数退避（5s/20s/60s）、配额耗尽同卷暂停与 `/api/papers/<id>/figure-jobs` 轻量轮询（`QB_ASYNC_FIGURE_JOBS=0` 可退回同步模式）。
- **可选图下小字 `figure.caption`（Phase 3）**：支持最多 80 字可选图注；留空不写入快照与 `content_hash`，不渲染 DOM、不占 Word 段落/间距；非空时在审核卡、Eagle 工作台、A4 预览、PDF、Word（含紧凑分页同页锁定）、剪贴板与 OneNote 一致展示并按图宽折行；审核配图窗、题库统一/独立编辑器、CLI `figures --caption` 与 MCP `set_figures.captions` 全线支持。
- 回归：前端 752 项、后端配图与导出相关 388 项、打包与桌面工具链 202 项全部通过。


## 3.1.0

**解析图和题干图可以放到右上/左上环绕，尺寸可直接调；纸面用左文右图的双栏面板，截图先收白边。**

- 说明：[3.1.0 更新说明](docs/releases/release-notes-v3.1.0.md)

- **解析图排法**：每张解析图可选「自动 / 整行 / 左上 / 右上」，并保留原来的「解析前 / 解析后 / 指定段落」位置。右上、左上让正文从图旁边绕过去，最多占正文 46%；自动只在高图且正文够长时环绕，短解析仍整行。编辑器里新增「适合环绕」一键把图收到 75 毫米并放右上。
- **图的大小直接可调**：解析图宽度现在是「毫米输入 + 滑杆 + 小/中/大/整行预设」，旁边实时显示按原图比例算出的高度。环绕最多 75mm（字号 14/16 磅时纸面会再收一点），要更大就点「整行」；这比只填一个毫米数直观。
- **题干配图排法**：统一编辑台的题目配图可选「自动 / 整行 / 左上 / 右上」。长题干自动环绕，短题干保持整行；Eagle 右键的图片排布也新增「左上环绕」，并优先采用保存的排法。
- **后台补图继续轮询**：MinerU 在后台补图或切范围时，题卡页面继续自动刷新，并在题卡上给出「刷新题卡」入口；不再让老师自己找刷新按钮。
- **截图收白边**：新上传的解析图先裁掉接近纯白的页边、窗口线、滚动条和隔着大片空白的页脚；裁完仍留 1.5% 呼吸位。新图默认按「正文高度不超过 110 毫米」收宽度，避免手机截图按 150dpi 直接变成整页大图。
- **纸面用双栏面板**：A4 预览、PDF 和 Word 里，右上/左上解析图改成无边框的两列表格——左格按图高选 1–N 段文字、右格图，其余段落回到整行；表格行不拆分，图不会跨页切成两半。按字号估算图旁能放多少行，只选填到图高约 55% 的段落；填不满、第一段就超出或含表格/行间公式时退回整行图。屏幕阅读、题卡展开和全屏看题仍用真正的右上/左上环绕；排法只改显示，不生成新的题目版本。
- 回归：前端 750 项、后端相关 144 项通过（含 `core.test_solution_figure_panel`、`core.test_library_export`、`core.test_library_pdf`、`core.test_pdf_pagination`、`core.test_paper_detail_perf`）。


## 3.0.0

**多题截图拆卡、A3 双页预切、粘贴截图、OneNote 初始化；本版修复 OneNote 缩放、页面 ID 和复制后抢焦点。**

- 说明：[3.0.0 更新说明](docs/releases/release-notes-v3.0.0.md)
- **OneNote 打开时真的会放大**：有些 OneNote 版本不把缩放控件暴露给 UI Automation；现在改用 OneNote 视图快捷键，打开题目后放大到约 160%。
- **OneNote 页面更干净**：新页面标题只写“第 N 题”，不再显示“题目 ID / 复制题目 ID”。旧页面已写入的内容不自动改写。
- **复制 ID 后原地不动**：`tiyouju://copy/...` 只写剪贴板，不再把题有据窗口拉到前台，也不改变 OneNote 当前页和滚动位置。
- **上下题卡不再左右误切**：A3 预切要求中缝居中、两侧接近、空白带够宽；没有 MinerU 块时按可见卡片间隙上下切；碎片卡会被拦下。
- **预览/组卷弹窗按钮不再被裁**：窗口较矮或界面放大时，弹窗高度按视口减内边距计算，标题栏和状态条固定，右上角“预览 A4 试卷 / 导出”不会被顶部挡住。
- 其余内容与 [2.3.55 更新说明](docs/releases/release-notes-v2.3.55.md) 相同：多题截图拆卡、A3 双页预切、粘贴截图、OneNote 新电脑初始化、后台补原图和配图。

## 2.3.55

**小截图先出文字题；一张截图有几道题就拆几张卡，MinerU 给每题切原题卡；配图在后台补。**

- 说明：[2.3.55 更新说明](docs/releases/release-notes-v2.3.55.md)
- **OneNote 新机器自动初始化**：机器上从来没有建过/打开过 OneNote 笔记本时，不再停在“请先打开笔记本”。题有据会先唤起桌面版 OneNote，在本机 `Documents\题有据笔记` 创建专用笔记本和「题有据」分区；这一步不需要微软账号或 OneDrive。当前 OneNote 版本不允许建笔记本时，退回独立 `.one` 分区或 OneNote 的「未归档笔记」，单题笔记仍可写入。连续做题需要笔记本时会明确提示。
- **OneNote 首次启动不再被误杀**：旧桥接把启动超过 2 秒、还没露出主窗口的 OneNote 当成无头进程清理，首次启动/杀软扫描/漫游配置下会被反复拉起又杀掉。现在只清理明确的 `/hyperlink` 无头进程，普通启动给 60 秒宽限，并识别首次设置、登录等非主窗口。
- **公式选项不再被四栏挤断**：预检测量选项栏宽时，正文里的公式也按住不折行。`$\ln(y-x+1)>0$` 这类选项在四栏里会整条量出 126px（正文只有 115px），自动降到两栏；导出的 Word / PDF 里 `>0` 不再掉到第二行。原来只按住正文，公式内部仍按打印样式在运算符处折行，`scrollWidth` 正好等于 `clientWidth`，被误判成放得下。
- **文字先出**：识读结束最多只等 2 秒 MinerU；还没切好单题范围或抠完图，就先把文字题卡交出来，范围和配图在后台继续补，补好后自动更新题卡。
- **多题自动拆卡**：小截图只发一次识读；模型看到几道互相独立的题，就按同一级题号（`1.`、`2.`、`3.`）返回几段，有几道建几张卡。并行的 MinerU 同时切出每题范围，按题号（题号不全时按阅读顺序）和识读文字对上后，每张卡左边就是自己那道题的原图。`(1)(2)` 小问不拆。多题拆出来的卡全部标黄“自动拆分，请核对”。
- **没有印刷题号也能分**：截图本身是几张题卡拼在一起、没有 `1.`/`2.` 时，按题卡之间的空白先分成上下/左右块，不再退回整张截图；MinerU 找到印刷题号时仍以 MinerU 为准。
- **A3 双页先切中缝再识读**：横向 A3 双页/双栏截图如果中间有一条贯穿上下的空白中缝，先切成左右两半，再并行识读；每半页题更少、字更大，单次输出也更短。不是按 50% 硬切，而是找贯穿页顶到页底的空白带；切两条线，左块往右多留、右块往左多留，中缝落在两块重叠区里，切边不会切到字。MinerU 的栏线还要复查没有题目/配图跨过。中缝被阴影挡住时，问看图模型报两个 0–1000 的数：左切（裁左页的右边界，保证不漏左边题、少带右边内容）和右切（裁右页的左边界，保证不漏右边题、少带左边内容）。两个数各自吸附到最近的空白带，重叠区有成片文字或太宽就不切。找不到明确中缝、单张 A4、竖版、单栏横版或题目跨过中缝时不切；一半失败会退回整图识读。
- **不再把上下两张题卡左右切开**：A3 预切要求中缝居中（约 38%–62%）、两侧宽度接近、空白带够宽；文字和右侧“查看解析”按钮之间的窄缝不算中缝。上下两张题卡的截图会保持整图识读，再按可见卡片间隙上下切。
- **MinerU 没块时也立即切**：截图没有配图、MinerU 被取消时，不再把两张卡都留在整张截图上等一个不会来的结果；直接按可见卡片间隙切好左右原图。MinerU 还在跑时仍先显示临时切分，完成后自动细化。
- **处理说明只留一句**：卷名下的“小截图先整图识读……”历史说明不再显示；未切出的页面只写“另有 N 页没切出题，可回原卷补。”
- **MinerU 没切出来才退回整图**：MinerU 还没好时先把文字卡交出来，范围在后台补齐；MinerU 不可用、也没法按版面分块时，才暂用整张截图并提示“调整范围”。
- **后台进度看得见**：审核页顶部显示“MinerU 正在后台核对原题卡范围”，完成后自动刷新，不再停在旧画面。
- **粘贴截图少点几次**：录题页左侧和空状态新增“粘贴截图”，点一下直接读剪贴板并上传；单张截图不再先弹“继续上传”和照片窗口，直接开始处理。浏览器读不到剪贴板时，桌面窗口用本机只读接口兜底。题库工作台第一次粘贴改为站内弹窗选择“允许云端识读 / 仅保存在本机 / 取消”，不再弹系统“确定”框；允许后本窗口后续粘贴直接上传。确认框的“确定”按钮也改成更清楚的绿色主按钮。
- **多题不混图**：多题先按 MinerU 的单题范围分图，不再把整页图块硬挂到第一张卡；配图逐题对照原图确认。
- **补图失败不影响文字卡**：并行挂图异常只记日志，不再把已经识读成功的资料标失败。
- **旧结果不写回**：后台补图/切范围前检查任务版本，停止、重试、手动调整范围/配图或通过后，旧结果直接丢弃。


## 2.3.54

**单张小尺寸截图先看图识读，不再先等 MinerU；题目没有图就直接丢弃 MinerU 结果，有图才并行抠图。**

- 说明：[2.3.54 更新说明](docs/releases/release-notes-v2.3.54.md)
- **小截图先识读**：手机截图、单题截图（单张、最长边 ≤1800、总像素 ≤200 万）即使配了 MinerU，也先整图交给看图模型识读，省掉一次云端版面解析等待。
- **无图直接丢弃 MinerU**：看图模型判断题目没有配图时，不等 MinerU、不使用它的结果；题干提到图形或模型标记缺图时，才把 MinerU 检出的图形块挂到题卡，不重新识读文字。
- **并行抠图**：需要配图时，MinerU 版面解析与看图识读同时发出；识读结束按需取图，失败只提示核对配图，不影响文字题卡。


## 2.3.53

**OneNote 做题快捷方式补齐：`Ctrl+M` 打开当前题，`Ctrl+Shift+M` 新建一次练习；打开页面和练习时都会自动缩放并定位。**

- 说明：[2.3.53 更新说明](docs/releases/release-notes-v2.3.53.md)
- **新建练习快捷键**：在当前题上按 `Ctrl+Shift+M`，直接在 OneNote 里追加一次练习；`Ctrl+M` 仍然只打开已有笔记，没有笔记时才新建第一页。快捷键说明面板已同步。
- **打开时的缩放与位置**：修复 OneNote 缩放不生效。现在不依赖有时为空的 COM 当前窗口，改从 OneNote 主窗口读取视图；缩放值改为直接写入并回车提交。纯页面跳转、打开某次练习、新建练习都会应用，练习定位保留自己的滚动位置。


## 2.3.52

**普通试卷默认流程：软件先判断资料类型，是普通试卷就直接按题号切出原图题卡并全量转可编辑文字；复杂教辅仍由助手接管。OneNote 页面新增「复制题目 ID」，不用切回题库就能把短码发给 AI。**

- 说明：[2.3.52 更新说明](docs/releases/release-notes-v2.3.52.md)

- **普通试卷默认快车道**：`tiyouju upload <文件> --parse-mode mineru --cut-only --wait`（MCP `upload_paper(parse_mode="mineru", cut_only=true, allow_cloud=true)`；仍需明确云授权，MinerU 切题模式不需要看图读题密钥）——MinerU 扫整卷后软件按题号和版面一次切出全部原图题卡（`source_image` 黄卡，不识读、不打勾、不入库），普通试卷随后直接全量 `read-cuts --wait` 转可编辑文字，不再中途询问使用者；`--wait` 可能提前返回，转完用 `cards --summary` 看 `source_image_mode=0` 确认。复杂教辅或自动切不对时仍走 `--scan-only` 由助手自己划题。Skill 的 `references/intake-review.md`、`references/commands.md` 与 MCP 说明同步改默认。
- **`tiyouju confirm-structure <试卷>` / MCP `confirm_paper_structure`**（`tiyouju/scanning.py`、`tiyouju/commands.py`、`tiyouju/mcp.py`）：包装已有 `POST /api/papers/<id>/confirm-structure`；`needs_grouping` 时确认题号重启的资料属于同一份、按建议分组继续切题（重复题号分属不同题组），确实是多份资料仍交用户拆分；`wait` 的退出提示同步指向它。
- **复核分流数据**：`cards --json`（MCP `list_cards`）每道题带 `flags`、`pages`（基础原页码）、`cross_page`、`multi_region`、`regions`（`tiyouju/core.py`）；`papers`/`wait`/`cards` 的 `paper.notes` 带出试卷级切题提示（漏题号、题数少于页数、缺号被吞、云端未读出的页）。
- **配图疑点统计**：`summarize_cards` 的 `figure_issues` 只按 `figure_status` 统计，不再把“MinerU 切题原图卡”“已确认无图”等普通标记误报成配图问题。
- **OneNote「复制题目 ID」**：新建或追加的答题页在「在题有据中打开此题」旁显示本题短码与「复制题目 ID」链接；点击后题有据前台弹出并复制 `Q-xxxxxxxx`，可直接粘贴给 AI Agent。已有页面可重新建页或追加练习区获得该链接。
- **选择题公式选项不再被挤成两行**：选项列数估算把 `\ln`、`\frac`、`\sqrt` 等公式命令按实际宽度计算；四个 `\ln(...)` 选项现在排成两列，不再出现 `>0` 被挤到第二行、和 C/D 对不齐的情况。
- **回归**：`core.test_agent_cutting.ConfirmStructureCliTests`；已跑 `test_grouping_lifecycle`（`confirm-structure` 后端）、`test_cut_image_library_flow`（`cut_only` MinerU 无读题密钥）、`test_agent_cutting`、`test_cut_reconciliation` 通过。


## 2.3.51

- 支持单张无题号截图整图成题：MinerU 未检出印刷题号时自动整图切为第 1 题；未配 MinerU 但已配看图读题服务时，单张截图直接由看图模型识读。
- 修复透明底 PNG/WebP 截图变纯黑、以及小截图被扫描件去阴影滤镜涂糊的问题；剪贴板截图默认关闭扫描件效果。
- 支持在 Eagle 题库工作台直接 `Ctrl+V` 粘贴或拖入截图上传识读。
- [2.3.51 更新说明](docs/releases/release-notes-v2.3.51.md)


## 2.3.50

- 打开题目关联的 OneNote 页面时，使用默认缩放和页面位置。
- AI 批改手写步骤时，题干、选项、题面配图和关联笔记可一次读取。
- 缩短题有据技能的读题入口，录题、组卷和安装说明按需查阅。

## 2.3.49

- 重设计复制题目 ID 后的「已复制」状态徽章：轻盈翠绿圆底白色对勾图标与胶囊提示，并同步高亮左侧 `Q-...` 定位码。
- 选中文件夹的常驻底色与鼠标悬停暗度保持完全一致（`rgba(15, 23, 42, 0.05)`）。
- 支持右键「原资料已归档」分组一键展开或整组移入回收站（支持 `Ctrl+Z` 撤销，不动正式题库试题）。
- [2.3.49 更新说明](docs/releases/release-notes-v2.3.49.md)


## 2.3.48

- 修复左侧目录树点击选中文件夹后不保持暗灰高亮的问题（现在会一直保持选中高亮，明确指示右侧内容来源）。
- 修复回收站中点击「彻底删除」或「清空回收站」时因“还有题在正式题库里”或 `archived` 标记导致无法删除的问题：现在支持先撤回再一并永久清除关联试题与原卷，并同步清理随资料归档的孤儿文件夹。
- [2.3.48 更新说明](docs/releases/release-notes-v2.3.48.md)


## 2.3.47

- 试题篮「组卷与排版导出」窗口重新设计：右上角放「预览」和「导出」。「导出」默认折叠，鼠标悬停时展开，可选导出 Word、导出 PDF 或分别导出题目卷与答案卷。
- 导出结果和文件去向显示在标题栏下方的状态条里。文件已保存到设置的文件夹时，提供「打开文件夹」按钮。
- 没有设置导出文件夹、文件由浏览器下载时，状态条说明文件通常在“下载”文件夹，并提供「设置导出位置」入口。
- 修复新建文件夹后，右键「查看此文件夹」时文件夹消失的问题。
- 题库删除与贴标接入统一撤销，支持界面前进/后退，并恢复题库删除、撤销、文件夹切换和录题页返回时的阅读位置。
- 文件夹单击沿用悬停外观，展开时隐藏计数；移除题库顶栏撤销按钮。
- 保留 OneNote 回跳时的做题状态，移除 OneNote 的 OpenCode 一键订正入口与相关服务。
- [2.3.47 更新说明](docs/releases/release-notes-v2.3.47.md)


## 2.3.46

- 标签「＋」按钮悬浮时显示「添加标签 (T)」。
- 单题贴标、批量贴标和粘贴标签保存后，列表保留当前题的阅读位置。若贴标后题目离开筛选结果，列表保留附近的位置。
- [2.3.46 更新说明](docs/releases/release-notes-v2.3.46.md)


## 2.3.45

**修复 Windows 下点击 OneNote「AI 订正答案（OpenCode）」弹全黑空框与后台黑框闪烁的问题，并解决反复授权、窗口躲在后台与 Web 端模型切换失效。**

- 说明：[2.3.45 更新说明](docs/releases/release-notes-v2.3.45.md)（仅 Windows 安装包，未签名）

- **OpenCode 原生桌面窗口、公式排版与自动置前（`opencode_window.py`、`internal_runtime.py`、`backend/core/opencode_correction.py`、`backend/core/tiyouju_protocol.py`）**：修正 `launch_tui` 在 `CREATE_NEW_CONSOLE` 下绑定 `DEVNULL` 导致全黑空框的问题；打包桌面端优先通过内置 WebView2 独立窗口（`--internal-role opencode-window`）展示 OpenCode 原生会话界面，内联离线 KaTeX 字体与渲染器自动把对话里的 `$...$` / `$$...$$` / `\(...\)` / `\[...\]` 渲染为数学公式，支持单窗切换会话、应用图标与前台置顶；找不到桌面运行时依次回退 Edge/Chrome `--app=` 独立窗口、默认浏览器与无 `DEVNULL` 遮蔽的 `opencode attach` 控制台，并同步修复 `open_providers_terminal` 的 `DEVNULL` 重定向。
- **免反复目录授权、稳住端口与绕过本地代理（`backend/core/opencode_correction.py`、`backend/core/tiyouju_protocol.py`、`frontend/assistant-connect.js`）**：默认配置与旧项目自动补齐 `read`/`glob`/`grep`/`list`/`skill`/`external_directory` 允许规则（不覆盖用户已改模型与权限），并在新建会话时同步下发会话级 `permission` 规则集；`ensure_server` 排除卡在待授权状态的旧会话阻拦，按配置指纹与 `window_hidden` 标记在空闲时平滑切换，优先使用固定端口 `18768` 并把 OpenCode 窗口左下角（含 Edge 与 WebView2）切换过的模型自动同步回专属项目 `opencode.json`（及首轮 `prompt_async` 请求），确保跨题打开或重启后依然沿用所选模型；本机回环 HTTP 显式绕过系统代理，向导缓存已发现视觉模型并在设置中提示 Web 端模型开关位置。
- **隐藏后台服务（`backend/core/opencode_correction.py`、`backend/core/tiyouju_protocol.py`）**：将 `ensure_server` 与 `_launch_server_process` 从 `DETACHED_PROCESS` 改为 `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`，避免 OpenCode 后台调用 `tiyouju.exe` 时连串弹出黑框。
- **Eagle 工作台贴标与快捷键修复（`frontend/eagle/workbench.js`、`frontend/eagle/index.html`、`frontend/eagle/workbench-render.js`、`frontend/test_eagle_tag_suggest.js`，合入 `codex/eagle-keyboard`）**：恢复单键 `T` 打开贴标并在右侧属性栏收起或处于专注模式时自动展开；改为原地切换联想高亮并保留鼠标焦点，修复鼠标点击候选丢失与批量贴标已有标签交集判断、重复提交防护及 `ESC`/中文输入法守卫；修正窄屏收起断点（`<=`）、`Space`/`Tab`/`Ctrl+F` 守卫，以及收藏按钮（`Ctrl+S`）与快捷键面板提示。
- **回归**：补充 `core.test_opencode_correction`、`test_packaging` 与 `frontend/test_eagle_tag_suggest.js` 单测，通过本机隔离联调与全量前后端/打包测试。


## 2.3.44

**OneNote 练习页新增「AI 订正答案（OpenCode）」与「接 AI 助手」五步配置绑定向导，严格坚持「一题一会话」；同步合入 Eagle 工作台构树提速、四模块拆解与收藏/日期筛选/批量贴标防重刷优化。**

- 说明：[2.3.44 更新说明](docs/releases/release-notes-v2.3.44.md)（仅 Windows 安装包，未签名）

- **专属 OpenCode 项目（`backend/core/opencode_correction.py`）**：首次初始化或使用时自动建出 `题有据-数学学习/`（`AGENTS.md` + `opencode.json` + `.opencode/skills/tiyouju/`），把题有据现有 Skill 和 OneNote 批改指南原样搬过去，支持启发式教学与自然追问；重复执行不覆盖用户改过的 `opencode.json`，也不污染用户全局配置。
- **首次环境检测与绑定向导（`frontend/assistant-connect.js`、`backend/core/assistant_connect.py`、`backend/core/opencode_correction.py`）**：在「接 AI 助手 → OpenCode」提供 5 步向导（安装检测 → 项目初始化 → 免费视觉/自定义模型与 API 配置 → Skill 与协议自检 → 完成绑定），绑定后固定使用该专属项目。
- **一题一会话硬约束与并发防重（`backend/core/opencode_correction.py`、`backend/core/library.py`）**：以题目唯一 ID 绑定唯一 OpenCode 会话（持久化在题目的 `extras.opencode_session_id` 中，不加新表、不动 OpenCode 内部库）；同一道题即使存在多个 OneNote 练习页面，也始终进入同一个会话。通过单题互斥锁与服务锁防止连点/重试建出重复会话；旧会话缺失或被删时明确报错，不静默新建。
- **页面链接、精确读页与冷启动链路（`backend/core/library_onenote.py`、`tiyouju/library.py`、`backend/core/tiyouju_protocol.py`、`app_window.py`）**：答题页与重做区带 `tiyouju://ai-correct`；`tiyouju onenote read` 支持 `--page-id` 精确读取被点击的练习页手写图；修复已运行实例退出的线程竞态及冷启动 `consume_deep_link` 丢弃 `ai_correct` 的问题；`launch_tui` 使用 `--dir` 锁定专属项目目录。
- **失败必须说人话（`backend/core/opencode_correction.py`）**：模型额度用尽、密钥无效、模型不存在都弹窗说明原因，不让调用方干等；OpenCode 同步接口在模型报错时不返回，改用 `prompt_async` 加轮询会话状态。
- **发到云端前先说清楚（`backend/core/opencode_correction.py`）**：第一次把这一页交给模型服务商之前弹一次说明——手写照片与题目内容会发给模型服务商，对话记录只存本机、不自动公开分享；之后不再重复打扰。
- **Eagle 工作台性能与模块化拆解（`frontend/eagle/`、`frontend/test_eagle_tree_optimization_and_splits.js`）**：引入单次构树预加载索引、`Set` / `Intl.DateTimeFormat` 缓存，拆分出 `workbench-onenote.js`、`workbench-quicklook.js`、`workbench-export.js`、`workbench-recycle.js`；合并 `codex/antigravity-workbench`（减少收藏、日期筛选和批量贴标重复刷新），并清理 PyMuPDF `fitz` 弃用导入。
- **回归**：完善 `core.test_opencode_correction`、`frontend/test_assistant_connect.js`、`frontend/test_eagle_tree_optimization_and_splits.js` 与全量回归（涵盖一题多页复用同会话、并发防重、冷启动与重启恢复、向导接口校验）。


## 2.3.43

**修复 OneNote 批量做题丢题/COM 阻塞/命名空间/已删分区卡死等 7 项稳定性问题；合并 PR #55 改版回收站与随资料归档文件夹归位，并修复列表 `.hidden` 失效导致的半屏空白问题。**

- 说明：[2.3.43 更新说明](docs/releases/release-notes-v2.3.43.md)（仅 Windows 安装包，未签名）

- **OneNote 稳定性与错误可见性（`backend/core/library_onenote.py`、`backend/core/onenote_bridge.ps1`、`tiyouju/library.py`、`frontend/eagle/workbench.js`、`frontend/eagle/workbench-utils.js`）**：为 `Invoke-OneNoteCom` 增加瞬态 RPC 重试；为 `practice_pages` 等补齐 `Ensure-OneNoteWindow` 窗口守护；新增 `Test-OneNoteInRecycleBin` 自动恢复已删练习分区并延后写入初次练习 `state`；`Resolve-OneNoteNamespace` 兼容 2007/2010/2013 页面命名空间并保留 `Outline` `Position`/`Size`；`_xml_safe` 清理 XML 1.0 非法控制字符并补全 `render_question_image` 异常处理与原图 `image_sha256` 校验；`start_attempt` 转换 `0x80042005`/`0x8004200b`/`0x80042014` 报错；`list_linked_notes` 与 CLI `show_onenote` 兼容 `notebook`/`section` 字段；延长桌面错误 Toast 时长并提供手动关闭按钮。
- **Eagle 回收站改版与随资料归档文件夹归位（`frontend/eagle/index.html`、`frontend/eagle/workbench.css`、`frontend/eagle/workbench-render.js`、`frontend/eagle/workbench.js`，合并 PR #55）**：回收站采用单卡列表与下划线分段筛选，按资料聚合随资料归档的章节夹簇，并将父资料已归档的自建子夹收拢进「原资料已归档」分组；修复 `#questionListContainer { display: flex }` 盖住 `.hidden` 导致回收站/OneNote 时间轴上方留白问题，并避免独立函数抽出测试缺少 `DETACHED_FOLDER_PARENT`；放宽活跃资料判断同时识别 `entryArchived` 状态。
- **回归**：`core.test_library_onenote`、`core.test_onenote_attempt_bridge`、`core.test_tiyouju_cli`、`frontend/test_onenote_attempt.js`、`frontend/test_eagle_recycle_and_detached_folders.js`、全量前后端/桌面/官网/社区测试与代码规范检查。


## 2.3.42

**Eagle 工作台交互与视觉精修：减噪悬浮提示、3 秒停留防误触「最近浏览」、Eagle 式自动显隐兼靠近放大滚动条、卡片左右对称留白；新增「最近在 OneNote 做题」筛选与文件夹右键多选/连续记笔记。**

- 说明：[2.3.42 更新说明](docs/releases/release-notes-v2.3.42.md)（仅 Windows 安装包，未签名）

- **悬浮提示减噪（`frontend/eagle/workbench.js`、`frontend/eagle/workbench-utils.js`、`frontend/eagle/index.html`）**：委托悬浮加入 `380ms` 防闪烁延迟并仅 `:focus-visible` 键盘焦点弹出；去掉「查看解析」「+ 试题篮」「收藏」及筛选芯片等自明控件的冗余 `title`，支持 `data-no-tip` 与通用短符号拦截。
- **「最近浏览」防误触与单题移出（`frontend/eagle/workbench.js`、`backend/core/library_browse.py`）**：单击选中题卡停留满 `3 秒` 或触发查看解析/审题（切换停留 `1.2 秒`）/原卷/编辑/OneNote 等主动行为后才计入；支持在「最近浏览」中右键单题移除（`DELETE /api/library/<id>/view`）并新增批量浏览同步接口 `POST /api/library/views/sync`。
- **Eagle 式滚动条、边距对称与左栏防整块染黑（`frontend/eagle/workbench.css`、`frontend/eagle/workbench.js`）**：固定 `8px` 透明占位并扣减列表/目录树/属性栏右内边距，保证题卡左右视觉外距精确对称（`16px / 16px`）且零重排；移出面板自动隐藏滑块，移入显现 `3px` 细滑块，靠近边缘 `22px` 或拖拽时原地放大到 `6px` 并让开侧栏调整手柄；修正左栏 `[id^="ftree-section:"]` 外框随子项 `:hover` 变暗的问题。
- **「最近在 OneNote 做题」筛选与文件夹批量操作（`backend/core/library_browse.py`、`backend/core/library_onenote.py`、`tiyouju/`、`frontend/eagle/workbench.js`）**：打开/练习 OneNote 笔记记录 `last_active_at`/`last_opened_at`，列表支持 `viewed_source=onenote` 与 `onenote_desc/onenote_asc` 排序，CLI/MCP `list_onenote_notes` 新增 `--days` 过滤；左栏文件夹支持多选与右键批量/连续进 OneNote 练习；移除右侧属性栏 OneNote 行冗余 `✕` 删除按钮。
- **回归**：`frontend/test_eagle_hover_silence_and_recent_dwell.js`、`frontend/test_eagle_boundary_sensitivity.js`、`frontend/test_folder_onenote_multiselect.js`、`frontend/test_eagle_recent_window.js`、`frontend/test_onenote_attempt.js`、`frontend/test_onenote_practice_history.js`、`core.test_library_view_tracking`、`core.test_library_onenote`、`core.test_tiyouju_cli`、`test_packaging`。


## 2.3.41

**OneNote 连续练习按日期分区、保留每一次练习；新增 Ctrl+Alt+↑/↓ 在 OneNote 里翻题；全屏时 OneNote 会到前面来。**

- 说明：[2.3.41 更新说明](docs/releases/release-notes-v2.3.41.md)（仅 Windows 安装包，未签名）

- **分区名带日期（`backend/core/library_onenote.py`、`backend/core/onenote_bridge.ps1`）**：`12-02 · 3 题`；同一天第二个同题数分组自动加 `(2)`。同一组题同一天再打开复用当天分区，换一天就是新的一次练习。旧的 `2 题 · 哈希` 分区保持不动。
- **每次练习都进历史（`backend/core/library_onenote.py`）**：题目的 OneNote 关联里记录每一次练习页（日期、分区、页面链接、题数）。没有单题笔记时最新一次是默认入口；有单题笔记时笔记仍是主入口，练习页只进记录。
- **页首写清第几次（`backend/core/library_onenote.py`）**：第二次起显示 `第 2 次 · 上次 11-30`（可点回旧页），不加图标，也不写翻页快捷键。
- **详情栏选日期（`frontend/eagle/workbench.js`、`frontend/eagle/workbench.css`、`frontend/eagle/index.html`）**：OneNote 的「打开」右侧多一个细下拉箭头，按「今天 / 11-30」选择打开哪一天的练习页；只有一条记录时不显示箭头；右键菜单保持原样。
- **时间轴收录练习页（`backend/core/library_onenote.py`、`frontend/eagle/workbench-render.js`）**：连续练习的每一页都算一次记录，可直接跳页；从日期菜单的「查看全部记录」进来时只显示这一题。
- **OneNote 翻页快捷键（`onenote_hotkeys.py`、`app_window.py`）**：`Ctrl+Alt+↑ / ↓` 只在 OneNote 前台时接管，翻译成 OneNote 自己的 `Ctrl+PageUp / PageDown`；其他软件和其他按键原样放行。不需要 PgUp/PgDn，OneNote 页面不加字、不加链接。
- **全屏时 OneNote 到前面来（`app_window.py`、`frontend/eagle/workbench.js`、`frontend/eagle/workbench-utils.js`）**：打开 / 新建 / 连续做题前先让出全屏置顶，OneNote 建好后能显示在最前面；切回题有据后自动恢复置顶。
- **等待条提示**：连续做题时只显示一句「小提示：OneNote 里 Ctrl+Alt+↑ / ↓ 切换题目」；`?` 快捷键指南同步加一行。
- **回归**：`core.test_library_onenote`（日期键、页首第几次、练习历史、时间轴、日期编号校验）、`frontend/test_onenote_practice_history.js`、`test_app_window`（OneNote 翻页键判断与发送顺序、全屏让出前台）、`frontend/test_onenote_attempt.js`。


## 2.3.40

**批量栏统一「雅纸·黛绿」、列表到底回弹、F11 真正盖住任务栏；OneNote 连续练习大幅提速，失败时会说明题号和原因。**

- 说明：[2.3.40 更新说明](docs/releases/release-notes-v2.3.40.md)（仅 Windows 安装包，未签名）
- **批量操作浮动底栏**：深蓝胶囊改为暖纸底、细墨边、松绿主按钮，和题卡同一套视觉；布局与入口不变。
- **列表到底回弹**：题目列表/回收站已经滑到底时继续向下滚轮，会轻弹一下；不改滚动位置，尊重 `prefers-reduced-motion`。
- **F11 真全屏**：按整块屏幕铺满并临时置顶盖住任务栏；切到其它软件自动摘掉置顶，退出时收回工作区；修正 `SetWindowPos` 传 int `-1` 被截断导致置顶不生效的问题。
- **OneNote 连续练习提速**：复用状态里的笔记本、列页/排序/切页合并到同一次桥接、已有页不再重复渲染、新建页跳过 Outline 回读。2 页二次打开 4.39 秒 → 1.73 秒，6 页热打开约 1.7 秒，单题打开维持 1.43 秒。
- **失败原因**：连续练习未完整打开时提示题号与中文原因，并写入后端日志；状态页被删除时自动补渲染重试一次。
- **回归**：`core.test_library_onenote`（热路径跳过 list/渲染、失败原因中文化）、`test_app_window`（全屏几何与置顶）、`frontend/test_eagle_bottom_bounce.js`。

## 2.3.39

**修复部分老题库升级到 2.3.38 启动迁移时因历史悬空外键（`core_question.group_id` 等）触发 `IntegrityError` 无法启动的问题。**

- 说明见 [2.3.39 更新说明](docs/releases/release-notes-v2.3.39.md)。本版 Windows 安装包未签名。
- **迁移前自动修复历史悬空外键（`backend/core/migrations/0036_publishedquestion_view_tracking.py`）**：在 `AddField` 之前先将所有 `on_delete=SET_NULL` 可空外键的悬空引用归 `NULL`（保留全部题卡与入库题），并清理父记录已彻底不存在的衍生/关联孤儿行，通过 SQLite `PRAGMA foreign_key_check`。
- **修复撤销合并产生悬空外键的源头（`backend/core/library_transfer.py`）**：`undo_merge` 删除 `core_questiongroup`、`core_questiondeletionbatch`、`core_question`、`core_paper`、`core_librarysolution` 前先清空引用它们的可空外键。
- **回归测试**：`core.test_library_view_tracking.Migration0036DanglingForeignKeyTests`。

## 2.3.38

**「最近浏览」正式落库并支持按时间窗回炉复盘；工作台升级「雅纸·黛绿」视觉与批量底栏；Windows 启动更快；新增 AI 只读界面桥。**

- 说明见 [2.3.38 更新说明](docs/releases/release-notes-v2.3.38.md)。本版 Windows 安装包未签名。

**「最近浏览」落库持久化与按时间窗筛选（近 7/30/60/90 天、翻旧账）**

- **本机数据库持久化（`backend/core/models.py`、`0036_publishedquestion_view_tracking.py`、`library.py`、`library_similarity.py`、`library_browse.py`）**：`PublishedQuestion` 新增 `last_viewed_at` 与 `view_count`（`db_default=0`，兼容旧备份合并），改题重新入库与去重合并时自动继承；新增 `POST /api/library/<id>/view`（记录浏览）与 `POST /api/library/views/sync`（旧版 `localStorage` 记录一次性幂等补录）；`/api/library` 原生支持 `viewed=7d|30d|60d|90d|any|older_30d|older_60d` 筛选及 `sort=viewed_desc|viewed_asc`。
- **工作台时间窗芯片与复盘闭环（`frontend/eagle/workbench-utils.js`、`frontend/eagle/workbench.js`）**：取消 30 条上限；筛选条统一范围在前、搜索在后，点击「最近浏览 · 近 30 天 ▾」可切换时间窗并查看当前搜索/标签在各区间的实时命中数；点 `×` 仅移出最近浏览范围而保留搜索与标签条件；自定义智能文件夹支持保存/恢复 `recentWindow`；修补交集空状态与服务端搜索计数口径。
- **测试**：`core.test_library_view_tracking`、`frontend/test_eagle_recent_window.js`。

**界面视觉统一、批量底栏重构与 OneNote 排版技能补充（#42、#52、#53、#54）**

- 统一题库工作台、设置页与录入页为「雅纸·黛绿」视觉体系并精修图标与布局；重构批量操作浮动底栏，消除竖排折字并分层收纳低频操作（#54）；精简 AI 建议失败提示并直达设置（#53）；修复发布完整性、服务检测和 OneNote 连续练习（#52）；补充题有据 OneNote 数学解答排版与写后核验指南（#42）。

**AI 能看到软件当前界面了（只读调试）**

- 新增 `frontend/ui-bridge.js`：页面把自己的 DOM 读成语义界面树（页面、弹窗、可操作项、禁用/隐藏原因、焦点、提示、最近点击/请求/报错），通过本机 Django 中转给 CLI/MCP；不截图、不执行任意脚本。录入页、题库、Eagle 工作台和练习页都加载了它。
- 新增 `tiyouju ui`：默认摘要，`snapshot --full` 看正文，`snapshot --focus e12` 看某一块，`history` 看最近操作与报错，`wait` 等界面变化，`status` 看有哪些页面连着。MCP 对应 `look_at_screen` / `wait_for_screen_change`。
- 只读第一版：不能点击、填写、按键，也不能通过界面代替人工通过/采纳/删除/发布；密钥、密码框和已显示的密钥文本在页面与服务端各脱敏一次。协议与边界见 [docs/UI-BRIDGE.md](docs/UI-BRIDGE.md)。
- Agent 在场提示：AI 看界面时窗口左下角短暂显示「AI 正在看界面」，`--focus` 时对应控件高亮 1 秒多；提示层在浏览器顶层、不拦截鼠标，也不进入快照。
- 测试：`core.test_ui_bridge`、`frontend/test_ui_bridge.js`，以及隔离数据下的手动冒烟；不读取真实题库或密钥。

**OneNote 连续练习不再往题面上写翻页快捷键，调整题序的入口做得更清楚。**

- **题面只留顺序入口（`backend/core/library_onenote.py`）**：去掉每页顶部的「下一题 Ctrl + Page Down　上一题 Ctrl + Page Up」。Ctrl + Page Up / Page Down 本来就是 OneNote 自己的翻页键，不必逐页再教一遍；页首只保留一个「调整本组题序 →」链接。
- **顺序对话框重做（`frontend/eagle/index.html`、`frontend/eagle/workbench.css`、`frontend/eagle/workbench.js`）**：改成带说明的卡片，每行有序号、题干和预览，上移/下移换成图标按钮，底部显示题数；保存时状态行只写「正在按新顺序写入…」。
- **提示清理（`frontend/eagle/index.html`、`frontend/eagle/workbench.js`、`frontend/test_onenote_attempt.js`）**：批量条按钮不再挂 `title` 气泡（悬停会盖住题面），打开成功只提示「已打开第一题，可以从这里做起」；不再向用户重复快捷键。

**题库的编辑工作台在放大界面后不再把保存按钮和右侧预览推出屏幕。**

- **铺满视口不再用 100vw/100dvh（`frontend/question-editor.css`）**：题库页把界面缩放放在 `<html>` 的 zoom 上（0.9～1.5），`100vw`/`100dvh` 会再乘一次缩放 —— 125% 时对话框变成 1.25 个屏幕宽，保存按钮和右侧预览直接跑出屏幕。改为 `inset: 0` + `width/height: auto`，任何缩放比例都正好铺满视口。
- **窄窗口顶栏吸住（`frontend/question-editor.css`）**：单列布局下整个对话框会滚动，顶栏改为 sticky，返回/保存始终看得见；≤1100px 顶栏改两行，缩放后三列不再挤在一起。
- **回归测试（`frontend/test_library_answer_editor.js`）**：锁住铺满规则与吸顶，禁止回退到 `100vw`/`100dvh`。

**Windows 版打开更快：跳过多余的 migrate 子进程与启动系统检查，窗口先出来再拉后台工作者。**

- **迁移没变就不再单独跑一次 migrate（`start_question_bank.py`）**：先比对迁移文件指纹和数据库 `django_migrations` 里的记录，全部齐了就直接跳过那次完整的 migrate 进程（约 1–2 秒）。换题库、从旧备份还原或上次迁移中断会对不上，仍照常迁移（`test_launcher.py` 锁住这两条路）。
- **桌面版 runserver 跳过启动系统检查（`start_question_bank.py`、`app_window.py`）**：冻结版每次启动都先把 Django 整套系统检查跑一遍（约 1.5 秒）；检查由测试与发布流水线保证，源码模式仍然保留。
- **后台工作者改到网页就绪之后再启动（`start_question_bank.py`、`app_window.py`）**：它只接新卷，不和网页服务抢启动时的 CPU 与磁盘。
- **启动耗时写进 `launcher.log`（`app_window.py`）**：`启动耗时：运行环境与数据库 / 本机设置 / 服务就绪 / 窗口已显示 / 页面载入完成`，下次觉得慢可以直接看数字。

## 2.3.37

**被省略号挡住的字，现在一定能看到全名；题号上限从 999 放宽到 9999。**

- 说明见 [2.3.37 更新说明](docs/releases/release-notes-v2.3.37.md)。本版 Windows 安装包未签名。

- **截断判据改用实测排版宽度（`frontend/eagle/workbench-utils.js`）**：`text-overflow: ellipsis` 时 Chromium 的 `scrollWidth` 会把被裁掉的尾巴算进省略号里，文字多出来不到 1px 时 `scrollWidth === clientWidth`，老判据（`scrollWidth > clientWidth + 1`）因此判成「没被挡住」，气泡不弹。新增 `isEagleTextClipped()`，用 `Range.selectNodeContents()` 量文字未裁剪的真实排版宽度，和元素 padding box 比（`Range` 与 `getBoundingClientRect()` 共用同一套缩放后坐标，界面缩放不影响判断）。
- **章节、小节节点的气泡补上路径（`frontend/eagle/workbench.js`）**：类型名是 `bookchapter` / `booksection`（没有下划线），早先写成 `book_chapter` / `book_section` 导致「路径：…」永远算不出来，气泡里只剩时间戳。章、节仍然遵守「被挡住才弹」。
- **左右栏比例一次性回到默认（`frontend/eagle/index.html`）**：新增一次性迁移 `eagle_layout_reset_20261201`，清掉 `eagle_sidebar_width_px` / `eagle_inspector_width_px`，让左栏回到 180、右栏回到 240。只复位一次，之后用户再拖以拖的为准。
- **题号上限 999 → 9999（`backend/core/question_layout.py`、`frontend/original-paper-layout.js`、`frontend/app.js`、`frontend/index.html`）**：数据库字段本来就是 `PositiveIntegerField()`（无上限），卡的是应用层 6 处校验；合书后一个题组里塞进几百上千题就会撞上 999。前后端统一改用 `MAX_QUESTION_NUMBER = 9999`。

## 2.3.36

**工作台脚本再拆一层；OneNote 支持「放进一个分区连续做题」。**

- `frontend/eagle/workbench.js` 从 20,620 行降到 17,229 行；拆出的 264 个函数按用途放进 `workbench-render.js`、`workbench-folder.js`、`workbench-utils.js`。详见 [2.3.36 更新说明](docs/releases/release-notes-v2.3.36.md)。本版 Windows 安装包未签名。
- **只搬不碰顶层状态的函数**：classic script 之间只共享 `function` 声明，顶层 `const/let` 各文件独立；搬走一个引用顶层常量的函数就是运行时 `ReferenceError`。被测试按标记整块取用的净化器与文件夹键盘导航两段原样保留。
- **测试现代化（8 个文件 + `frontend/test_eagle_source.js`）**：把「函数 A 到函数 B 的字符区间」切片改成按函数名取（`functionRange` / `functionSource`），不再依赖文件布局；`eslint.config.mjs` 为这四份脚本按实际情况关掉跨文件误报并写明原因。
- **OneNote 连续做题（`backend/core/library_onenote.py`、`onenote_bridge.ps1`、`frontend/eagle/workbench.js`、`frontend/eagle/index.html`）**：工具栏新增「在 OneNote 连续做题」，把选中的题按顺序写进同一个 OneNote 分区，并弹出顺序对话框（可调整、保存后直接打开第一题）；翻页用 `Ctrl + Page Down / Page Up`。后端新增 `api/library/onenote/practice` 与 `practice/<id>` 两条只读/建页接口。

## 2.3.35

**工作台那个两万六千行的页面拆开了；发版流水线不再「永远红着」。**

- `frontend/eagle/index.html` 从 26,739 行降到 2,077 行：样式搬进 `frontend/eagle/workbench.css`，脚本搬进 `frontend/eagle/workbench.js`；页面结构、加载顺序、样式级联和 `?v=` 缓存指纹都没变。详见 [2.3.35 更新说明](docs/releases/release-notes-v2.3.35.md)。本版 Windows 安装包未签名。
- **发布流水线（`.github/workflows/release.yml`、`packaging/check_release_signing.ps1`、`CODE_SIGNING_POLICY.md`）**：没有 SignPath 凭证时不再让整条运行变红，明确走未签名通道并在标题写明「未签名版」；八个签名相关步骤按 `enabled` 门控。凭证齐备时照旧：签完必须校验通过才发布。
- **测试入口（`frontend/test_eagle_source.js` 与 61 个测试）**：测试改读"还原后的一整页"，断言不用改；新增路由守护（`backend/core/test_frontend_files_served.py`），拆出去的文件取不到就会红。

## 2.3.34

**新增 `tiyouju provider-check`：发版前先用真 Key 连一次；测试不再被本机设置带红。**

- `tiyouju provider-check opencode_go`（或 `--all`）用已保存的密钥发一张合成图，确认这家**现在真的能用**；没通过退出码 3。详见 [2.3.34 更新说明](docs/releases/release-notes-v2.3.34.md)。本版 Windows 安装包未签名。
- **服务商连通性（`tiyouju/`、`tiyouju_cli.py`、`skills/tiyouju/references/commands.md`）**：命令行的错误响应体也认 `message`，不再只认 `error`；命令可以自带退出码。
- **测试隔离（`backend/core/test_v110_types_origin.py`、`test_origin_editor.py`）**：`use_temp_data()` 现在把模型偏好、凭据、标签答案设置一并指到临时目录。以前只隔离 `DATA_ROOT`，本机把读题方式切成「助手」后，区域识读的两条用例就会红，而 CI 上是绿的。
- **抖动（`backend/core/test_tiyouju_cli.py`）**：`LiveServerTestCase` 先探到端口应答再跑用例，不再因为机器忙而整批败在「连不上题有据」。
- **发版脚本（`packaging/release-local.ps1`）**：把「打包 → 组装附件 → 建 Release → 上传 → 官网预热」固化成一条命令，上传前自校验安装包 SHA-256。

## 2.3.33

**OpenCode Go 能用了：补上网关要的会话号；「保存更改」不再挂在“已保存”旁边。**

- 修 OpenCode Go 的 `HTTP 400 MissingSessionID`：请求补上 `x-opencode-session` 与自己的 `TiYouJu` User-Agent。详见 [2.3.33 更新说明](docs/releases/release-notes-v2.3.33.md)。本版 Windows 安装包未签名。
- **网关请求头（`backend/core/provider_catalog.py`、`readers.py`、`library_ai_settings.py`、`reader_test.py`）**：读题、框选识读、连接测试、标签答案四条路都带同一份会话号；别的服务商不受影响。**配置底栏（`frontend/api-settings.js`、`frontend/api-redesign.css`）**：没有未保存改动时不显示「保存更改 / 放弃更改」，只留一行结果文字。

## 2.3.32

**新增 OpenCode Go 服务商：一个 Key 用 DeepSeek / MiniMax / Qwen 等多家视觉模型。**

- 「设置 → API 配置」的看图读题与标签答案都能选 OpenCode Go，默认模型 DeepSeek V4.1 Flash 1017（`deepseek-v4.1-flash`）。详见 [2.3.32 更新说明](docs/releases/release-notes-v2.3.32.md)。本版 Windows 安装包未签名。
- **服务商目录与读题请求（`backend/core/provider_catalog.py`、`readers.py`、`library_ai_settings.py`）**：接口 `https://opencode.ai/inference/go/openai/v1`（OpenAI 兼容）；读题温度 0、`reasoning_effort: none`，网关不认这个字段时自动去掉重发；答案侧可用同一份密钥，也能复用读题侧已保存的。前端同步服务商名与建议模型（`frontend/api-settings.js`、`frontend/eagle/index.html`）。

## 2.3.31

**全屏时任务栏不再盖住最后一题的按钮；窗口也不会再落到任务栏下面。**

- 窗口按自己所在那块显示器的工作区收放（多屏、任务栏在左侧或顶部都算得对），启动尺寸不再超出可用区域。详见 [2.3.31 更新说明](docs/releases/release-notes-v2.3.31.md)。本版 Windows 安装包未签名。
- **全屏与任务栏（`app_window.py`、`test_app_window.py`）**：软件全屏（F11）原先按**整块屏幕**铺，任务栏仍压在最上层，题卡上吸底的按钮条正好落在被盖住的那一条里 —— 最后一题的按钮看不见也点不到。现在进全屏先退出最大化、再按工作区铺满（最大化的窗口不接受 `SetWindowPos` 改几何），退出全屏和从桌面图标 / OneNote 回到窗口时各再收一次。

## 2.3.30

- 「API 配置」首屏直接显示 MinerU 整卷自动切题、Token 输入与保存状态。
- 看图读题和答案与标签建议分别在各自卡片选择服务、填写密钥和测试连接。同一家服务共用一个密钥。详见 [2.3.30 更新说明](docs/releases/release-notes-v2.3.30.md)。本版 Windows 安装包未签名。

## 2.3.29

**助手拿到的手册只有一份；命令行与 MCP 服务器拆成独立模块。**

- 说明见 [2.3.29 更新说明](docs/releases/release-notes-v2.3.29.md)。本版 Windows 安装包未签名。

- **接管指南单一事实源（`tiyouju_cli.py`、`skills/tiyouju/`）**：`tiyouju skill` 改成直接输出技能包里的原文件（SKILL.md + 命令手册 + 逐题工作流 + 安装收尾），不再输出手抄在 CLI 里的另一份命令清单 —— 命令改了，手册自动跟着改。
- **助手手册去版本化（`skills/tiyouju/SKILL.md`、`skills/tiyouju/references/commands.md`）**：去掉「1.21.1 当前规则」「1.11.13」这类按版本号叠加、互相覆盖的写法，规则按主题归到唯一位置；新增「红线：不能做的事」与「场景 → 用哪个命令 / MCP 工具」对照表。
- **命令行与 MCP 拆包（`tiyouju/`、`tiyouju_cli.py`）**：近 4000 行的 `tiyouju_cli.py` 拆成 9 个模块（连接底座 / 启动配置 / 录题 / 读库 / 助手协同 / 文件夹 / 切题 / MCP 服务器 / 命令表），根目录只留门面文件；`python tiyouju_cli.py`、`import tiyouju_cli` 与打包入口都照旧可用，命令与工具输出逐字节未变。

## 2.3.28

- 「下载并安装」把下载、校验、备份和安装连成一次操作。编辑进行中会暂停安装，已校验的安装包可直接续用。
- 用应用内进度卡展示更新步骤。详见 [2.3.28 更新说明](docs/releases/release-notes-v2.3.28.md)。本版 Windows 安装包未签名。

## 2.3.27

- 题有据助手在 OneNote 写回评语、提示或解答前应用 `eli5`，根据读者已掌握的步骤和本次需求调整讲法。
- 官网增加按要求把提示写回 OneNote 的示例。详见 [2.3.27 更新说明](docs/releases/release-notes-v2.3.27.md)。本版 Windows 安装包未签名。

## 2.3.26

**屏幕上的正文换成思源宋体，中文不糊、西文有书卷气**

- 说明见 [2.3.26 更新说明](docs/releases/release-notes-v2.3.26.md)。本版仍为未签名修复版。

- **屏幕正文字体（`frontend/eagle/index.html`）**：题干、解析、选项的屏幕正文改成「Times New Roman + 思源宋体（Source Han Serif SC）」。教辅原书本是宋体，但屏幕小字号下 SimSun 笔画会粘连发虚，整屏看下去发胀；中文换思源宋体后清晰度明显改善，西文保留 Times New Roman 的书卷气与数学斜体惯例。
- **只改屏幕，不改打印**：打印导出走 `styles.css` 的 `--content-font`，仍是宋体，导出的 PDF 与改前一致；界面本身的字体也一个字没动。
- **回落链完整**：没装思源宋体的机器依次退到 Noto Serif CJK SC、Songti SC、STSong、SimSun、宋体、serif，不会出方块字。

## 2.3.24

**配图回到它被引用的地方；题面里的多张图横排；配图怎么摆可以自己掌控**

- 说明见 [2.3.24 更新说明](docs/releases/release-notes-v2.3.24.md)。本版仍为未签名修复版。

- **配图随文（`frontend/eagle/index.html`、`backend/core/library.py`）**：题面里写着「如图①」「如图②」的图不再一股脑排在题干末尾，而是回到引用它的那句话旁边，还原书上「文在左、图在右」的版式。印在解析旁边的图跟着解析走，学生展开解析才看见；配图上印刷的「图①/图②」编号也补齐了，不用靠数第几张去猜。
- **多图横排（`frontend/eagle/index.html`）**：同一道题有多张图时排成两列，不再竖着摞成一列占掉大半屏、左边空一大块。
- **Word 式配图排布面板（`frontend/eagle/index.html`）**：Eagle 主菜单「题目配图」里可设「单图环绕」（自动/嵌入/环绕/上下/衬底）和「多图排列」（横排/竖排）；在题卡上右键某一张图，还能单独改那张图的摆法。设置存在本机，改完立刻生效。
- **题库编辑器统一对照原卷与重识草稿（`frontend/library-unified-editor.js`、`frontend/eagle/index.html`、`backend/core/library_recrop.py`、`backend/core/library_question_editor.py`）**：保存后把改动过的字段在题卡上标出来，并可打开保存前后的对照预览；重框裁剪与重识的结果也统一到同一处对照。

## 2.3.23

- 修复目录单击与双击互相抵消、教材章节漏绑双击，以及 Enter 改名确认后又进入编辑的问题。
- 修复目录箭头/题数点击后的键盘焦点、快速审题 Tab 焦点及长题遮挡操作栏的问题。
- 说明见 [2.3.23 更新说明](docs/releases/release-notes-v2.3.23.md)。本版仍为未签名修复版。

## 2.3.22

**双击文件夹可以展开，已经展开时连同下级一起收起；快速审题的按钮栏晚 2 秒再淡出，题卡大小不变**

- 说明见 [2.3.22 更新说明](docs/releases/release-notes-v2.3.22.md)。

- **文件夹双击（`frontend/eagle/index.html`、`frontend/test_eagle_folder_keyboard.js`）**：收着的文件夹双击展开一层；已经展开时，双击收起这一支和下面的子文件夹。改名仍用 Enter 或 F2。

- **快速审题（`frontend/eagle/index.html`、`frontend/test_eagle_quicklook_focus_mode.js`）**：界面分成题卡和周围白底两层。只有鼠标移到周围黑色遮罩上才开始计时，满 2 秒后周围白底作为一整块按 1.2 秒淡出，只留题卡。顶栏、阅读区和底栏不再各画一块底、也不再分开滑走。系统开了「减少动态效果」时，这层外壳仍按 1.2 秒播放。指针还在白底或题卡上时不淡出。鼠标回到按钮上，外壳瞬间显示。题卡的大小和位置不动。


## 2.3.21

**录入页入口留在原位、文件夹用键盘改名、上传遮罩盖住顶栏、空标签框不再乱弹**

- 说明见 [2.3.21 更新说明](docs/releases/release-notes-v2.3.21.md)。
- **录入页侧栏（`frontend/index.html`、`frontend/styles.css`、`frontend/test_entry_redesign.js`）**：滚动条改到按钮下面，试卷一多时「题库工作台」和「设置」仍留在原位。
- **文件夹（`frontend/eagle/index.html`、`frontend/test_eagle_folder_keyboard.js`）**：改名改为 Enter 或 F2，双击改为连同下级一起收起。键盘选文件夹不再把焦点交给题目。
- **上传记录遮罩（`frontend/eagle/index.html`、`frontend/test_eagle_upload_and_folder_perf.js`）**：灰色遮罩盖住顶栏，不再在上面留一条白。
- **标签搜索（`frontend/eagle/index.html`、`frontend/test_eagle_tag_suggest.js`）**：没输入时不展开列表，不再按拼音倒出目录最前面的无关标签。输入之后仍可搜索或新建。


## 2.3.20

**更新分步安装、子文件夹右键收起、快速审题不再闪一下、切换原卷模式时整页留在右栏**

- 说明见 [2.3.20 更新说明](docs/releases/release-notes-v2.3.20.md)。

**按空格打开快速审题时，顶栏和底栏不再闪一下**

- **快速审题打开的第一帧不再先藏起界面（`frontend/eagle/index.html`、`frontend/test_eagle_quicklook_focus_mode.js`）**：指针不在白色卡片上时会把顶栏、题名行和底栏淡出。按空格打开的瞬间，指针还没被算进刚出现的卡片，这条规则会先生效，大约 0.18 秒后再淡回来。悬停监听挂上之后只在指针真正离开卡片时才压暗；脚本没跑起来时，原来的兜底仍然有效。


## 2.3.16

**修复工作台题卡跨行显示公式与 LaTeX 表格被拆行导致 KaTeX 无法渲染的问题**

- **题卡跨行显示公式与表格块整块保留渲染（`frontend/eagle/index.html`、`frontend/test_eagle_bug_fixes.js`、`frontend/test_eagle_source_image.js`）**：
  - 提取共享格式化函数 `formatEagleStemBlocksHtml(rawStem)`，统一替换 `convertPaperQuestionToItem`、`convertLibraryListItem` 和 `buildEagleCardContentHtml` 三处按 `\n` 拆行的题干拼接逻辑；
  - 先将跨行 `$$...$$`、`\[...\]` 及未外包定界符的 KaTeX 数学/表格环境（如 `\begin{array}...\end{array}`、`\begin{cases}...\end{cases}` 等）保留在单个 `<div class="eagle-stem-math ... overflow-x-auto">` 容器内再交给 KaTeX 排版，防止首尾定界符落入不同 `<p>` 导致原文露出，同时支持宽表格在题卡内横向滚动；
  - 补充 `vendor/katex/katex.min.js` 真实渲染回归测试覆盖跨行 `\begin{array}` 与裸 `\begin{cases}` 场景。


## 2.3.15

**修复应用内自动更新无法弹出安装与重复下载、OneNote 一次带图建页加速、窗口工作区防任务栏遮挡及 `F11` 全屏快捷键**

- **应用内更新安装与复用修复（`packaging/installer.iss`、`backend/core/app_update.py`、`backend/core/test_app_update.py`、`test_packaging.py`）**：
  - 移除安装包 `StopRunningAppProcesses()` 中误杀子进程树的 `/T` 参数，避免应用内拉起安装程序时把安装程序自己一并终止；新增 `IsMainAppRunning()` 与 `ShouldAutoRelaunch()`，装完后自动重开新版软件；
  - 安装启动改用脱离父进程标志并传入 `/SILENT /AUTOSTART=1` 展示标准安装进度窗口；下载前优先校验 `%TEMP%\TiYouJu-Setup-<version>.exe` 的官网 SHA-256，命中一致即跳过重复下载。
- **OneNote 一次带图建页与选中预渲染（`backend/core/library_onenote.py`、`backend/qb_server/urls.py`、`frontend/eagle/index.html`、`backend/core/test_library_onenote.py`）**：
  - 首次建页将题面图渲染与 OneNote 分区准备并行执行（8 秒预算内直接一次带图建页，超时才后台补图）；
  - 新增 `POST /api/library/<id>/onenote/prewarm` 接口，在工作台选中未建页题目停留 0.8 秒后后台悄悄预渲染题面图进缓存。
- **窗口工作区防任务栏遮挡与 `F11` 软件全屏（`app_window.py`、`frontend/eagle/index.html`、`frontend/app.js`、`frontend/shortcut-help.js`、`test_app_window.py`、`frontend/test_eagle_upload_and_folder_perf.js`）**：
  - 桌面端启动按 `SPI_GETWORKAREA` 与系统 DPI 计算可用工作区宽高并钳制窗口范围，主菜单定位 `positionEagleAppMainMenu()` 同步扣除越过系统任务栏的不可见高度，防止菜单底部「偏好与系统设置」被任务栏挡住；
  - 新增桌面端 `_OwnWindowApi.toggle_fullscreen()` 与全局 **`F11`** 全屏快捷键及工作台 ≡ 主菜单全屏按钮，并在快捷键面板同步展示。


## 2.3.14

**修复社区题包上传被 Cloudflare 拦截报错、经典页更新进度头及 SignPath 开源签名工作流接入**

- **社区直传请求头与错误透传修复（`backend/core/transfer_views.py`、`backend/core/test_library_transfer.py`）**：
  - 为社区登记题包（`/api/packs/init`）、同步账号角色（`/api/me`）、流式/直传上传（`PUT /api/packs/:id/bundle`）与社区题包下载统一加上 `User-Agent: TiYouJu-Desktop/<version>`，避免被 Cloudflare 边缘风控误判 `Error 1010` 返回 403；
  - 统一提取 `_parse_community_error_body()` 解析非 `error` 键名（如 `detail` / `title` / `message`）与空响应体，真实错误原因不再被覆盖为泛化提示。
- **经典页更新进度请求头修正（`frontend/app.js`）**：
  - `api()` 透传自定义请求头并在轮询 `/api/update/progress` 时携带 `X-QB-Request: 1`，消除本地守卫 403 拦截。
- **SignPath Foundation 开源签名策略与流水线接入（`CODE_SIGNING_POLICY.md`、`PRIVACY.md`、`packaging/build.ps1`、`.github/workflows/release.yml`）**：
  - 新增开源代码签名策略与隐私说明文档，打包流水线按密钥开关自动支持先签名主体可执行文件再重新封包并签名安装器。


## 2.3.13

**应用内更新 6 路并发加速、实时下载进度条、官网直达入口及小窗菜单滚动修复**

- **应用内更新多线程分片加速与实时进度条（`backend/core/app_update.py`、`backend/qb_server/urls.py`、`frontend/eagle/index.html`、`frontend/index.html`、`frontend/styles.css`、`frontend/app.js`、`website/worker.js`）**：
  - 安装包下载改为首段嗅探 + 6 路 HTTP `Range` 并发分片下载（2 MB 分片 + 自动重试 + 仅限 `tiyouju.com` 校验与 `SHA-256` 整包核对），实测官网下载速度提升至 4+ MB/s；服务器不支持分片时无缝回退单流下载；
  - 新增异步更新任务与进度接口 `/api/update/install/start`、`/api/update/progress`，工作台与经典页的更新浮窗和「关于与更新」同步显示百分比进度条、已下载/总大小、实时网速与预计剩余时间；
  - 官网 Worker 已知文件大小的 `Range` 请求跳过多余 `RELEASES.head()` 预检，非分片请求接入 `caches.default` 边缘缓存。
- **「关于与更新」与更新浮窗附上官网地址（`frontend/eagle/index.html`、`frontend/index.html`）**：
  - 在工作台与经典设置页的「关于与更新」区域新增官网键值行与「前往官网」按钮（`https://tiyouju.com/`），并在右下角更新浮窗底部操作栏附带直达官网链接。
- **小窗口主菜单滚动与更新角标排版修复（`frontend/eagle/index.html`）**：
  - 按按钮底边到视口底部的实际可用高度动态计算 `#eagleAppMainMenu` 的 `maxHeight` 并开启 `overscroll-behavior: contain`，修复窗口缩小或调大缩放比例时菜单底部设置入口被截断无法滚到底的问题；
  - 底部设置按钮 `.eagle-menu-footer-link.has-update-pill` 在窄宽状态下允许更新角标自然折行，避免左侧「偏好与系统设置」文字被压成竖排单字。


## 2.3.12

**大文件夹流畅切换、社区大包进度与上传记录、OneNote 静默读取、磁盘空间止血及启动弹窗修复**

- **题库工作台大文件夹性能优化与定位码反馈（`frontend/eagle/index.html`）**：
  - 将 `readUserFolders`、`readDocFolderOverrides`、`readDocPlacements` 解析逻辑内聚缓存并暴露零拷贝只读路径，目录树重绘开头统一执行一次 `assignTextbookChapters()` 并向各级子树传递 `chaptersAssigned: true` / `skipAssign: true`（避免单轮渲染重算百余次章节归属）；
  - 使用单遍索引 `buildCategorizedQuestionIdSet()` 与 `buildQuestionTagIndexMap()` 替代逐题循环重扫；点击已展开节点原地刷新高亮且按卷拉取改走 `bulk=1&limit=500`；
  - 复制题目定位码（`#btnCopyInspectorLocator`）增加按压凹陷与深色「✓ 已复制」视觉状态反馈。
- **社区大包上传、关闭二选一提示、实时进度与上传记录（`community/`、`credential_store.py`、`backend/core/tiyouju_protocol.py`、`backend/core/library_transfer.py`、`backend/core/transfer_views.py`、`frontend/eagle/index.html`）**：
  - 社区 Worker（`packs.ts`、`auth.ts`、`index.ts`、`env.ts`）与桌面端同步识别社区账号 `role`，管理员/作者账号导出社区题包时放开 100 题、250 图、8 MB 原卷与 15 MB 打包上限（线上支持至 Cloudflare 单包 `ADMIN_MAX_PACK_MB = 95 MB`）；
  - 新增后台流式上传任务接口（`/api/backup/community-upload/start`、`tasks`、`cancel`、`history`）；上传过程中关闭弹窗提供「取消上传 / 后台继续」二选一确认，收起后顶栏与右下角浮动条持续显示上传进度与历史记录。
- **OneNote 静默读取步骤、彻底清理自动备份与主库防膨胀（`backend/core/library_onenote.py`、`backend/core/onenote_bridge.ps1`、`backend/core/library_transfer.py`、`backend/core/library_jobs.py`、`backend/core/library_job_control.py`、`backend/core/app_update.py`、`start_question_bank.py`、`app_window.py`）**：
  - AI Agent 调用 `read_onenote_note` / `export_page_step_images` 时默认 `silent=True`，直接通过 COM 静默导出不把 OneNote 窗口顶到前台；
  - 彻底下线并从工作台设置移除残留「每天自动打一份备份」开关，启动时自动清理历史 `题有据自动备份-*.zip`；升级前库快照（`before-*`、`pre-migrate-*`）滚动保留最新 3 份；修复 `_clear_stale_cache` 同步清扫 `Default` / `EBWebView\Default` 下的浏览器缓存；
  - 后台自动补标签（`enqueue_untagged_background`）排除 `FAILED` / `STALE` 建议并跳过 >6 配图题目，排队与失败行不再重复存入整份目录快照，启动恢复时自动精简既有失败行大快照。
- **桌面窗口启动置前与官网 R2 同步加速（`app_window.py`、`website/worker.js`、`website/wrangler.toml`、`.github/workflows/release.yml`）**：
  - 启动关闭启动画面并创建 WebView2 窗口后主动执行恢复与置前（必要时短脉冲置顶拉回前台），避免界面缩在任务栏后面；
  - 官网 `tiyouju.com` 接入 Cloudflare R2 存储桶 `tiyouju-releases`、5 分钟 Cron 预同步与 GitHub 发布完成预热步骤，安装包与版本清单直接从边缘节点高速分发。


## 2.3.11

**录题界面视觉重塑、设置与原卷窗统一，以及国内 AI 助手（豆包 / WorkBuddy / MiniMax）一键接入**

- **国内 AI Agent 探测、一键技能包与双向协同引导（`assistant_setup.py`、`tiyouju_cli.py`、`backend/core/assistant_connect.py`、`frontend/assistant-connect.js`、`skills/tiyouju/`、`website/`）**：
  - 扩展 `setup-agents` 与 `mcp-config`，支持 **腾讯 WorkBuddy（`.workbuddy`）、MiniMax Agent（`.minimax` / `MiniMax Agent`）** 及 **CodeBuddy（`.mcp.json`）** 自动发现与注册；新增 `tiyouju skill-pack` 与打包产出的现成拖入式 `tiyouju-skill.zip`，方便豆包电脑版「上传技能」及各类桌面 Agent 直接导入；
  - 新增本机 HTTP 接口 `/api/assistant/connect`、`/setup`、`/open-skill-zip`、`/skill-zip` 及跨页复用的「连接 AI 助手」3 步交互卡片（豆包 / WorkBuddy / MiniMax / MCP 页签、一键复制接入提示与指令、0 密钥直用与 MinerU 切图+助手核对两档协作说明），同步更新官网交互式 3 步接入展示区与 `/download/skill` 下载入口。
- **录题界面整体视觉重塑与交互统一（`frontend/index.html`、`frontend/styles.css`、`frontend/api-redesign.css`、`frontend/app.js`、`frontend/intake-split-canvas.js`、`frontend/api-settings.js`）**：
  - 移除冗余整行顶栏并在左侧边栏顶部提供紧凑「题库工作台 / 设置」入口；将顶部步骤条收拢为轻量行内面包屑，恢复桌面端筛选工具栏文字标签并严格区分激活状态；
  - 打开左侧「对照原卷」分屏画布时自动隐藏题卡内重复原图、释放完整宽度并对齐单行底栏操作，同时修复关闭后再开分屏时原卷图片首帧空白的重绘问题；
  - 录题页点「设置」改为直接弹出与题库工作台一致的居中双栏弹窗（去掉多余三步进度条、保留右上角 `✕`/`Esc` 关闭与未保存改动保护），看图读题选项直接明示「交给 AI 助手（豆包 / WorkBuddy / MiniMax · 或原图审核）」；
  - 「试卷操作」菜单升级为带线性图标的分栏现代浮层；简化「只切图，不转文字」文案；合并重复「编答案/解析」入口，只保留唯一「编辑」与「在题库中看」；
  - 重设计录题原卷编辑窗（`#pageDialog`），顶部新增 `调整范围 ｜ 管理配图 ｜ 框选识读` 一键互切分段条与现代画布控制条。
- **题库工作台体验打磨（`frontend/eagle/index.html`、`frontend/eagle-solution-editor.js`、`frontend/library-unified-editor.js`）**：
  - 将左右侧栏拖拽分隔线由 6px 绿色光柱改为 1px/2px 柔和中性细线，并下调左右栏最小可拖宽度（左侧 `150px`、右侧 `180px`）；
  - 修复工作台「关于」页更新开关对接 `/api/update`；「重框/重识」弹窗进入画框态后防误点外部关闭，点 `✕` 关闭后自动退回对应编辑窗口。


## 2.3.10

**国际与国内 AI Agent 技能/MCP 全自动接入，以及右下角软件更新悬浮弹窗**

- **全平台（含国内 Agent）技能探测与 MCP 自动注册（`assistant_setup.py`、`tiyouju_cli.py`、`skills/tiyouju/`）**：
  - 安装器自动执行的 `tiyouju setup-agents` 除原有目录外，新增自动探测并链接 **Trae 国内版（`.trae-cn`）、Qwen Code（`.qwen`）、Qoder（`.qoder`）、通义灵码（`.lingma`）、CodeBuddy（`.codebuddy`）、Kimi（`.kimi`）、iFlow（`.iflow`）、OpenClaw（`.openclaw`）、Cline、Roo Code、Kilo Code** 及 `CODEX_HOME`（仅在对应客户端目录已存在时写入）；
  - 安全自动将 `tiyouju` stdio MCP 写入上述主流客户端的标准 JSON 配置文件（含 `~/.cursor/mcp.json`、`%APPDATA%\Trae CN\User\mcp.json`、`Claude\claude_desktop_config.json`、`~/.claude.json` 等，格式异常或已有同名自定义项默认跳过保护，加 `--replace` 时自动备份再更新）；
  - 新增离线命令 `tiyouju mcp-config`（支持 `--command-name`、`--json`），方便 Cherry Studio / Chatbox 等客户端一键复制标准 `mcpServers` 配置或 Codex CLI 一行接入命令，并查看本机各客户端接入状态。
- **右下角官方版本更新悬浮弹窗（`frontend/eagle/index.html`、`frontend/index.html`、`frontend/app.js`、`backend/core/app_update.py`、`website/worker.js`）**：
  - 检测到 `tiyouju.com` 有新版本时，工作台与录题页右下角主动弹出悬浮更新卡片，展示当前与最新版本号、本次更新亮点摘要（由 `tiyouju.com/api/latest-release` 透传随版本附带的发布说明），并提供「**立即更新**」「稍后提醒」（本次会话不重复打扰）与「设置」快捷入口；
  - 同步修复 Eagle 工作台「偏好设置 → 关于」中“自动检查更新”开关对接 `/api/update/status` 与 `/api/update/settings`，主菜单版本徽标点击可随时唤起更新卡片。


## 2.3.9

**CLI / Skill / MCP 协同全面升级：OneNote 笔记只读总结、全景统计、重题扫描与防撞车智慧组卷**

- **OneNote 笔记只读提取与快速协同（`backend/core/library_onenote.py`、`tiyouju_cli.py`）**：新增 `GET /api/library/onenote/notes` 与 `GET /api/library/<id>/onenote/read` 严格只读接口，CLI 开放 `tiyouju onenote list/read/open/create`，MCP 开放 `list_onenote_notes` / `read_onenote_note` / `open_onenote_note` / `create_onenote_note`，支持提取文本块与裁边压缩手写墨迹图供 AI 总结思路、指出疏漏与给复习建议。
- **读库统计、单题详情、标签目录、重题扫描与组卷草稿（`tiyouju_cli.py`、`skills/tiyouju/`）**：
  - 新增 `stats`（`library_stats`）、`detail`（`get_question_detail`）、`tags`（`list_tags`）、`usage`（`list_exam_usage`）、`drafts list/show/create/update`（`list_drafts`/`get_draft`/`save_draft`）、`dedup scan`（`scan_duplicates`）及 `variants bind/unbind`（`bind_variants`/`unbind_variant`）；
  - 扩展 `library` / `search_library` 分页（`offset`）、`sort`、`exclude_used_days`、`has_analysis`、`untagged`；MCP 补全 `locate_question`、`list_cards(summary)` 与 `create_backup`，并同步更新 `tiyouju skill` 离线指南与技能手册。
  - 修复 `/api/library/locate` 返回 `local_images` 时遗漏 `crop.png` 原卷主图的问题，确保 Agent 定位入库题时可直接看原卷截图。
- **社区存储与官网升级（`community/`、`website/`）**：社区采用 R2 热层 + 123 云盘 WebDAV 定时冷归档分层，冷读 `stream.tee()` 流式返回同时带 `FixedLengthStream` 异步回温；官网升级深色曜石翡翠主题并突出 AI-Native Skill/MCP、OneNote 联动、杂卷抽卡与 4 大 Agent 日常场景。


## 2.3.8

**原卷重框重识、社区多范围压缩上传、OneNote 思路随包分享与「来自云端」自动归类**

- **原卷重框裁剪与重新 AI 识读（`backend/core/library_recrop.py`、`frontend/eagle/index.html`、`frontend/library-unified-editor.js`）**：题库原卷证据弹窗、统一编辑左栏与快速审题支持两点画框重裁配图/原图题干，并可一键提交 AI 重新识别更新题卡。
- **工作台界面精简与防误触快捷键（`frontend/eagle/index.html`、`frontend/index.html`）**：录入按钮收进 `≡` 主菜单、题库字母快捷键统一改为 `Ctrl + 键` 防误触、去除多余刷数计数与刷题时间轴，并将定位码复制、原卷核验、`✨ 建议`与 OneNote 操作栏精简为直观图标与短标签；文件夹悬停展示完整祖先路径。
- **社区上传扩展、压缩与 OneNote 步骤分享（`backend/core/library_transfer.py`、`backend/core/library_onenote.py`、`backend/core/library_folders.py`）**：
  - 除整套试卷/教材外，新增**普通自定义文件夹**右键、**单题卡片**右键及**多选批量操作栏**打包上传社区；
  - 导出社区题包时在临时包内等比缩放并压缩图片，卡控单包 `15 MB` / `100 题` / `250 图` 上限；支持可选导出作者 OneNote 页面（未启动自动打开 OneNote，裁边压缩后入临时解析层随包展示在题目下方）；
  - 云端下载并合并社区题包后，自动创建并放入顶级 **`来自云端`** 文件夹。
- **社区后端存储适配与空间配额（`community/`）**：新增 `storage.ts` 存储适配层支持 **R2 封面 + 123 云盘 WebDAV 题包**混合存储；增加普通用户个人 **500 MB** 累计配额与每日上传限制（管理员不限），详情页展示 `含作者 OneNote 思路` 徽章与首图试看。


## 2.3.7

**题有据自己的窗口**

- 窗口由程序自己创建，不再另开 Edge。关掉这扇窗口才停止后端。
- 从 OneNote 点「在题有据中打开」会把这扇窗口拉回前台并定位到该题。
- 左栏「资源社区」用系统默认浏览器打开。
- 设置 → 关于里可以打开「自动检查更新」。有新版本时从官网 tiyouju.com 下载安装包，核对 SHA-256 后再安装，安装前先备份题库。

## 2.3.6

**题有据社区正式上线、桌面端直达社区入口、流式直传 R2 与 `tiyouju.com` 官网发布**

- **题包导出与社区分享闭环（`backend/core/library_transfer.py`、`frontend/eagle/index.html`）**：
  - 桌面端新增「题包导出」与社区直达入口（默认指向 `https://community.tiyouju.com/`），支持在桌面浏览器或系统默认浏览器安全打开外部 HTTPS 社区站点并导入结构化题包。
  - 社区支持分享者发布免费题包或原创题包站外收款与兑换码验证，平台不代收任何款项。
- **Cloudflare Workers 社区后端加固（`community/`）**：
  - 改为两步流式直传 R2，避免 128 MB 内存限制溢出；增加 8500 MB R2 免费额度硬顶、每用户每日 10 次上传限流与过期孤立文件清理。
  - 修复 Turnstile 服务端校验时对密钥与令牌做首尾空白裁剪并记录详细错误码。
- **题有据官网介绍与下载页上线（`website/`）**：
  - 上线 `https://tiyouju.com/`（与 `https://www.tiyouju.com/`）官方产品介绍、四步工作流、实跑界面轮播预览、Windows 安装包 / 便携版 / PowerShell 一行安装说明，并与 `https://community.tiyouju.com/` 双向互通。


## 2.3.5

**CI / 类型检查修复与测试 / Lint 全量收口**

- **类型检查修复（`backend/core/library_folders.py`）**：修正 `_mutate_reorder` 节点字典类型收窄与 `add_questions` 分支局部变量 `doc_added_count` 命名冲突，消除 `mypy` 全部报错。
- **前端测试与导出脚本清理（`frontend/test_eagle_bug_fixes.js` 等）**：保留 Eagle 顶栏精简搜索占位符（`"搜索题干、名称、标签…"`）与完整 `aria-label` 无障碍提示，同步对应测试断言并清理导出脚本 ESLint 报错。
- **完整包含 `2.3.4` 全部功能**：大一统数据驱动文件夹树（8 层上限）、书本自定义自由目录接管、资料节点归组拖排与整树 JSON 原子提交。


## 2.3.4

**大一统数据驱动文件夹树、书本自由目录接管、资料节点归组与整树原子提交（含 2.3.3 界面收口）**

- **书本纯数据驱动自定义目录接管（`backend/core/library_folders.py`、`frontend/eagle/index.html`）**：
  - 新增 `custom_tree_docs`：任一教材启用后，前端彻底跳过硬编码页码表、` · ` 拆两层与 `习题N.M` 猜章号，直接按 `user_folders` 数据树与 `sortOrder` 渲染任意多级目录（支持空目录）；未启用的老书保持完全兼容。
- **大一统自由树与 8 层深度上限（`library_folders.py`、`frontend/eagle/index.html`）**：
  - 层级上限从 `4` 层放宽至 `8` 层，容量上限提升至 `5000`；新增 `doc_placements`，支持把 `paper:` / `book:` 资料节点自由归入任意 `user_folder` 或文件夹根目录、与普通文件夹混合同级拖拽排序（`manual` / `sortOrder`），并在父夹自动汇总内部书/卷题目数量；删除包含资料的文件夹只释放资料回默认分组，绝不删资料或删题，且支持 `Ctrl+Z` / `undo` 完整撤销。
- **整树 JSON 原子提交与 CLI / MCP 全量开放（`library_folders.py`、`tiyouju_cli.py`、`skills/tiyouju/`）**：
  - 新增 `apply_tree`（CLI `tiyouju folders apply-tree` / MCP `apply_folder_tree`），支持 `--dry-run` 预览、按 `id` 或 `(parentId, name)` 稳定复用已有文件夹 ID、树内挂载资料、可选 `--sync-sections` 同步 `section`（不新建 `PublishedQuestion` 版本也不掉审核勾）及单步 `undo` 回滚目录与 `section`；同步开放 `tiyouju folders reorder`、`custom-tree`、`move <book:|paper:>` 及 `SORT_MODES` 中的 `manual`。
- **一并包含 `2.3.3` 正式安装包**：包含 Eagle 工作台安静收口、统一毛玻璃悬浮提示、文件夹拖排撤销与详情页参考链接图标化。


## 2.3.3

**Eagle 工作台安静收口、文件夹拖排撤销、统一悬浮提示、详情页链接图标化**

- **查虫遮罩、考题属性折叠、AI 建议安静化与顶栏收口（`frontend/eagle/index.html`）**：查虫中心不再挡整页；考题属性可折叠；后台补标与生成建议改图标/悬停说明；搜索缩短；去掉含糊「当前第几题」与重复「共 N 题」。
- **文件夹手动排序、拖排、撤销与展开滚入视野（`backend/core/library_folders.py`、`frontend/eagle/index.html`）**：支持 `manual` / `sortOrder`；拖题有影子；展开后自动滚到眼前。
- **统一自定义悬浮气泡（`frontend/eagle/index.html`）**：半透明毛玻璃；未截断不弹；左栏长名侧栏外窥；全选计数改悬停显示。
- **详情页参考链接（`frontend/eagle/index.html`）**：去掉「开 / 复制」文字，改为链接图标直开；点输入框全选，再点取消全选。


## 2.3.2

**（未正式发 Release；改动并入 2.3.3）**


## 2.3.1

**标签打标时间右键查看、打标时间全链路保真与改题继承、真实年份/时间排序、标签时效筛选及筛选栏收口**

- **仿 Eagle 标签右键菜单与打标时间透传（`library_tagging.py`、`library_browse.py`、`frontend/eagle/index.html`）**：
  - `LibraryTagAssignment` 原有的 `created_at` 与 `updated_at` 统一透传至全量接口、`/api/library?slim=1` 列表瘦身载荷与单题/批量标签接口，老题库无需迁移即可直接回溯历史打标时间。
  - `/eagle` 题卡底栏与右侧属性栏保持悬停纯净（不显示时间），右键点击任意标签胶囊弹出仿 Eagle 风格菜单：顶部展示相对时长、精确日期时间与来源，下方提供只看/筛选/排除、按打标时长筛选、按此标签时间排序、复制标签名与从本题移除快捷动作。
- **打标时间全链路保真与「改题干后丢标签」P0 修复（`library.py`、`library_tagging.py`、`pipeline.py`、`library_similarity.py`）**：
  - 修复 `library.publish()` 在编辑已入库题干生成新版时未继承旧版 `LibraryTagAssignment` 导致标签与时间丢失的问题；同步在撤销打标、原图 AI 转文字升级、重复题合并与单/批量标签合并中精确保留原始（或更早）打标时间。
- **真实年份排序、打标/入库时间排序、标签时效筛选与顶栏收口（`library_browse.py`、`frontend/eagle/index.html`）**：
  - 修复前端写死 `year: 2024` 导致「最新年份优先」失效的问题；新增「最近入库优先 / 最近打标优先 / 最早打标优先」排序及 `tag_age` 标签时效筛选（支持智能文件夹持久化）。
  - 将「不排除已用」与「🕒 用题记录」从顶栏移入「筛选」展开栏的 `🕒 排除已用` 胶囊中，同步计入「筛选」徽标。


## 2.3.0

**Word 双轨直读与答案同拆、Eagle 虚拟滚动、本地查重与一题多源证据归档、A3 双栏密封线考卷及 FTS5 万题按需检索**

- **Word（`.docx` / `.doc`）双轨直读与答案同拆（`word.py`、`word_extract.py`、`word_omml.py`、`word_mtef.py`、`intake.py`、`printed_answers.py`、`tiyouju_cli.py`）**：
  - 免 OCR 秒提 `.docx` 文字、OMML 原生公式、常见 MathType 公式与内嵌图片（本机装有 Word 或 WPS 时同步兼容老版 `.doc` 静默转换）；后台优先自动调用本机 Word / WPS 静默生成原貌 PDF 留作「📄 核验证据」（无办公软件时自动降级预览兜底）；支持题后及卷尾参考答案与解析（含配图）全自动剥离归位，疑难古董公式与矢量几何图诚实标黄提醒。
- **`/eagle` 连续丝滑虚拟滚动与公式缓存（`frontend/eagle-virtual-list.js`、`frontend/eagle/index.html`、`backend/core/views.py`、`backend/qb_server/urls.py`）**：
  - 保留连续一滚到底的手感，可视区外自动回收卡片、缓存排好的 KaTeX 公式 HTML；实时显示「当前第 X / 共 N 题」并支持输入题序秒跳；全选依然覆盖当前筛选出的全部题目。
- **本地相似题查重、一题多源证据归档与变式题组（`library_similarity.py`、`models.py`、`library.py`、`views.py`、`urls.py`、`frontend/app.js`、`frontend/eagle/index.html`）**：
  - 纯离线毫秒级识别重复原题与换皮变式，并在录题审核页入口挂提醒、在 `/eagle` 提供「全库查重整理」专区；合并重复题时保留唯一正式题卡并把新卷（含学生手写错解原图）追加到「📄 核验证据」多标签切换栏；支持同源变式题组互绑与组卷时一键切换变式。
- **考卷赋分、A3 横向双栏镜像密封线与按卷用题历史（`library_usage.py`、`library_drafts.py`、`library_pdf.py`、`library_export.py`、`library_browse.py`、`library_transfer.py`、`frontend/exam-layout.js`、`frontend/exam-export.js`、`frontend/library.css`、`frontend/eagle/eagle-print-preview.html`、`frontend/eagle/eagle-print-preview.js`、`frontend/eagle/index.html`）**：
  - 支持单题/大题分节赋分与总分自动汇总；新增标准 A3 横向双栏版式（奇偶页自动镜像密封线），并确保屏幕打印预览、PDF 与 Word 三端版式一致；按卷合并自动记录用题历史，支持筛选「排除近期已用题」防止周测撞车。
- **SQLite FTS5 全文检索与万题级按需数据流（`library_fts.py`、`apps.py`、`migrations/0035_publishedquestion_fts_and_display_index.py`、`management/commands/refresh_search_index.py`、`library_browse.py`、`library_tagging.py`、`library_transfer.py`、`frontend/eagle/index.html`）**：
  - 内置 `core_publishedquestion_fts`（FTS5 Unicode61 分词 + 中文逐字 / ASCII bigram 索引）实现万题库毫秒级检索，通过 Django 信号实时同步并支持迁移与命令重建；题量超 `2000` 时自动切换按需分批加载、服务端全文搜索与跨页全选；数据库快照备份自动安全跳过 FTS5 虚拟与影子表。


## 2.2.11

**统一全屏三区「编辑」工作台、选项扩展至 A–H、AI 推荐答案与录题 0 题待切整理**

- **统一全屏三区「编辑」工作台与题库整合（`qb-editor-helpers.js`、`question-editor.css`、`library-unified-editor.js`、`library-answer-editor.js`、`eagle-solution-editor.js`、`eagle/index.html`、`index.html`、`app.js`）**：
  - 统一录题审核与题库工作台（`/eagle`）的全屏三区「编辑」体验，采用精简三分栏顶栏（`← 返回` + 状态徽标 / `‹ 上一题 │ 序号 │ 下一题 ›` / 题型 + `保存`），默认展开「答案与解析」区块；移除 `/eagle` 冗余的 `#editQuestionModal` 与 `#solutionEditorModal` 双弹窗，统一为单一「✏️ 编辑」入口，按场景定位至题干或答案字段，并内置 Top-Layer 原卷高清放大对照层；保留 `/library` 整卷批量解析编辑模式。
  - 新增「插入填空线 ____」与纯文本表格工具栏、`✨ AI 推荐答案`（`/api/questions/<id>/recommend-answer` 与 `/api/library/<id>/recommend-answer`，空框直填标初稿、非空弹出对比确认），以及联合保存改版题干后向新版安全迁移解析配图资产（`library_solutions._adopt_previous_publication_asset`）。
- **选项支持扩展至 `A–H` 并保持既有四选项兼容（`library.py`、`readers.py`、`library_question_editor.py`、`qb-render.js`、`exam-export.js`、`eagle/index.html`）**：
  - 全链路支持 `A–H` 动态选项增删及对应选项配图槽位，`BASE_OPTION_KEYS` 保留 `A–D` 不破坏存量四选项题目哈希与审批状态；渲染与导出支持 6 选项 3 列（`cols-3`）、7–8 选项 4 列（`cols-4`）及多选答案直立输出。
- **录题 0 题待切页面整理与「改字 → 编辑」文案统一（`intake.py`、`app.js`、`styles.css`、`control-wording.js`、`shortcut-help.js`、`readers.py`、`region_reads.py`）**：
  - 去除重复警告提示、在有原卷待切且 0 题时自动展开分栏画布并隐藏无意义 `0/0/0` 工具栏与重复步骤条；将前端与相关界面交互文案中的「改字」统一改为「编辑」（快捷键保留 `E`）。


## 2.2.10

**核验证据支持翻页：题目在第 1 页、答案在第 2 页也能核**

- **原卷核验弹窗可翻页（`eagle/index.html`）**：题库工作台「📄 核验证据」打开的原卷扫描件弹窗新增翻页条（上一页 / 下一页 / 页码直接输入 / 总页数 / 回到本题所在页），键盘 ← / → 直接翻页；翻到别页时照旧画出题目的橙框与绿框（本题不在该页则不画框、显示整页），输入超出本卷页码时明确提示「这份原卷没有第 N 页」。
- **新增只读接口 `GET /api/papers/<id>/pages`（别名 `/api/documents/<id>/pages`）（`views.py`、`urls.py`）**：返回该原卷实际存在的页码清单，口径与 `pages/<n>/preview` 一致（能预览的页才能翻到）；不走 `/api/papers/<id>` 是因为后者带 structure / question_groups / counts，一份 270 页教材实测 1.4 MB、首次 1.6 秒，新接口只有几 KB。


## 2.2.9

**正式题库解析版本层批量导入与整批撤销、助手工作台升级、有答案统计口径统一及免费模型池扩展**

- **解析版本层批量写入、干跑预览与整批撤销（`library_solutions.py`、`urls.py`、`tiyouju_cli.py`、`skills/tiyouju/`）**：新增 `/api/library/solutions/batch`、`batches`、`undo` 与 `tiyouju solutions <import|batches|undo>` CLI / `import_solutions`、`list_solution_batches`、`undo_solutions` MCP 工具，支持整本标准答案书/官方解析直写 `LibrarySolution`（不动源题卡、不清审核勾、默认不覆盖已有人工解析），内置重复与未配对 `$` 校验、客观/填空题漏填 `answer` 告警及按 `batch_id` 整批撤销（保护后续人工改动）。
- **助手工作台真实总数、批量处理与纯答案/解析直写（`assistant_workbench.py`、`workbench_views.py`、`library.js`、`library.css`）**：修复工作台待核对总数被 `limit=50` 截断的问题，展示全库真实总数与按助手汇总；纯答案/解析提案单条或批量采纳直写 `LibrarySolution` 不再打回黄卡，支持一键/按助手批量拒绝清空工作台及 `tiyouju workbench --clear`。
- **统一「有答案」统计与筛选口径并消除列表页 N+1 查询（`library.py`、`library_browse.py`、`eagle/index.html`）**：绑定有效 `LibrarySolution` 的题目统一纳入「有答案」计数与筛选；`publications_json` 批量预取整页解析版本，保持查询次数恒定。
- **免费视觉与答题服务池扩展及体验优化（`provider_catalog.py`、`library_ai_settings.py`、`readers.py`、`api-settings.js`、`eagle/index.html`、`qb-render.js`）**：接入英伟达 NIM、Google Gemini、智谱 BigModel 免费多模态及 OpenRouter 免费池；补充校验失效原因展示与教辅解析段落换行保留渲染。


## 2.2.8

**AI 助手自主探查与双轨切题、题库文件夹全量整理端口，以及圆弧公式渲染与导出兼容性升级**

- **AI 助手自主探查与双轨批量切题（`agent_cutting.py`、`imaging.py`、`intake.py`、`pipeline.py`、`views.py`、`urls.py`、`tiyouju_cli.py`、`skills/tiyouju/`）**：支持 `--scan-only` 仅扫描原页与 `Block` 版面块停在 `READY`（跳过内置自动切题与读题）；新增 `/api/papers/<id>/blocks` 与 `?grid=1` 内存坐标网格预览；新增 `/api/papers/<id>/agent-cut` 批量切题端口，支持直录轨（传入 `stem` 跳过内置 OCR）与切图轨（`source_image` 可后续 `read-cuts` 识读），对已通过/已入库/已编辑题卡实施强制保护并支持 `layout undo` 整批撤销；同步扩展 `tiyouju pages / blocks / cut / layout / read-cuts` CLI 命令与 MCP 工具。
- **题库文件夹全量整理与前后端双向同步（`library_folders.py`、`library_tag_groups.py`、`library.py`、`views.py`、`eagle/index.html`、`tiyouju_cli.py`）**：将工作台「我的文件夹」、智能文件夹、排序方式及标签「个人分组」持久化至后端并与前端双向同步；新增 `tiyouju folders` 及对应 MCP 工具，支持直接建夹/移动/排序、批量归档、教材章节（`section`）批量规整、重命名/切换「试卷 ↔ 教材」与操作撤销。
- **圆弧公式渲染导出与 API 配置优化（`library_export.py`、`qb-render.js`、`eagle-filter-bar.js`、`provider_catalog.py`、`reader_test.py`、`api-settings.js`、`api-redesign.css`）**：补充 `\wideparen` / `\overparen` → `\overgroup` 与 Word `<m:groupChr>` 可伸展圆弧转换；完善多账号密钥分隔提示、模型连接测试与筛选栏公式渲染。


## 2.2.7

**修复工作台生成答案与标签失败问题，精简 API 设置界面，并将「AI 语义推荐」正名为「AI 标签建议」**

- **修复单题生成答案与标签被误拦/报错不清（`eagle/index.html`、`library_ai_settings.py`）**：单题点击「AI 一键生成推导与解析 / AI 补充推导」时不再受全局「AI 参考答案 / 知识点标签」开关关闭影响而直接失败，改为按 `api_ready` 状态就地提供「一键改用已填密钥服务并测试」「确认测试连接并立即生成」或「前往设置」动作；右栏点击「生成标签建议」时也会先检测就绪状态并就地给出开启开关或测试连接的快捷按钮，不再闪现误导性排队提示。同时在 `library_ai_settings._request` 中提取并脱敏展示上游 HTTP 错误摘要，便于快速定位模型或余额问题。
- **大幅精简「设置 → API 配置」页面（`api-settings.js`、`api-redesign.css`、`index.html`）**：对齐顶栏三步引导与下方设置卡名称；当第 3 步当前服务无密钥而上方已配好读题密钥时，顶部主动显示「一键改用并开启功能」横幅；默认先展示 4 家常用读题/切题密钥卡，并将 DeepSeek / 豆包 / 自定义密钥、模型 ID / Base URL / 看图 / Thinking 等技术项收纳至默认折叠区域，开关下方的关联子项改用清晰缩进。
- **「AI 语义推荐」统一更名为「AI 标签建议」（`eagle/index.html`、`test_eagle_locator_and_queue_ui.js`）**：工作台右栏卡片名称改为直观的「AI 标签建议」。


## 2.2.6

**去网页端助手模式、题目身份证定位体系，以及无标签题后台并行慢跑与高优先级插队**

- **去网页端「助手模式」陷阱（`api-settings.js`、`eagle/index.html`、`views.py`）**：设置页移除易误选的「AI 助手模式 vs 独立 API」单选开关，工作台所有标签与答案生成动作直连已配置的模型 API，彻底告别静默落入无人消费队列造成的假排队卡死。
- **每道题目的「身份证 / 定位码」（`library.py`、`views.py`、`urls.py`、`tiyouju_cli.py`、`eagle/index.html`）**：为每条入库题目生成唯一短定位码（如 `Q-950683dc`），在题卡与右侧栏提供「📋 复制给 AI」一键复制完整位置信息，支持工作台顶部搜索框粘贴定位，并新增 `tiyouju locate` 命令供 AI Agent 秒定位题干与本机原卷截图。
- **后台无标签题并行慢跑 + 单题高优先级插队（`models.py`、`0034_alter_libraryjob_options_libraryjob_priority_and_more.py`、`library_jobs.py`、`library_job_control.py`、`run_worker.py`、`features.py`）**：`LibraryJob` 新增 `priority` 优先级字段（支持低优后台任务原地提权插队），`run_worker` 新增独立 3 线程并行 `library_job_lane` 与 `auto_tag_background` 节流补标签机制（工作台可直接开关「后台补标」）；同步修复工作台 AI 标签建议卡片「提示叫重试但按钮禁用成 `⏳ 排队中…`」的死胡同交互，新增「⚡ 优先插队 / ↻ 取消并重试 / × 取消」。


## 2.2.5

**启动与首页版本号展示，及仿 egolite 的多 AI Agent 技能与命令行自动接管**

- **启动与首页版本号直观展示（`app_window.py`、`eagle/index.html`、`index.html`、`styles.css`、`app.js`）**：桌面启动画面在标题旁新增版本号徽标；工作台（`/eagle`）左栏底部与 `≡` 主菜单底部、录题首页（`/`）顶栏品牌区同步展示实时版本号。
- **安装即自动配置 AI Agent 技能与 PATH（`assistant_setup.py`、`tiyouju_cli.py`、`skills/tiyouju/`、`packaging/installer.iss`）**：安装器自动将规范技能目录同步至 `%LOCALAPPDATA%\QuestionBankCard\skills\tiyouju` 并通过目录联接接入 `.agents`、`.gemini/antigravity`、`.gemini/config`、`.claude`、`.codex`、`.cursor` 等主流 Agent 目录，同时将 `tiyouju.exe` 目录加入用户 `PATH`；新增 `tiyouju skill`（输出对齐当前安装版本的接管指南）与 `tiyouju setup-agents` 命令，并补充 `skills/tiyouju/agents/openai.yaml` 元数据与图标。


## 2.2.4

**OneNote 唤起防卡死加固、工作台与录题界面视觉升级、精简为手动按需备份**

- **OneNote 桌面唤起与防卡死修复（`onenote_bridge.ps1`、`library_onenote.py`、`test_library_onenote.py`）**：改用 Win32 `EnumWindows` 精准识别可见的 `Framework::CFrame` 主窗口；在无可见主窗口时自动清理阻塞单实例锁的无头 `/hyperlink` 或 DCOM 宿主进程、归零 `ConsecutiveBootCrashes` / `ConsecutiveEarlyCrashes` 避免弹出恢复询问框，先拉起正常桌面窗口再建页/跳转，并在 `shell_open_onenote` 与 `_refine_open` 消除无窗口假成功反馈。
- **工作台与录题首页体验升级（`eagle/index.html`、`index.html`、`styles.css`、`test_eagle_ui_scale_wheel.js`）**：工作台移除顶栏 `A− 100% A+` 改为全局 `Ctrl + 滚轮` 缩放界面（避让 `#opViewport` 原卷放大）、对齐三栏顶栏、新增右侧收起竖条导轨、区分空库引导卡，并重整左上角 `≡` 主菜单 5 层分区与视口高度适配；录题首页新增顶栏标识、消除多余外层滚动条并重排主卡片按钮与三步流程卡。
- **精简自动备份为手动按需备份（`features.py`、`library_transfer.py`、`transfer_views.py`、`run_worker.py`、`urls.py`、`library-transfer.js`、`tiyouju_cli.py`）**：下线 `auto_backup` 开关、后台自动备份与 `/api/backup/auto*` 接口，保留手动整库/按卷/按目录文件夹备份导出（`tiyouju backup` 统一通过 `--dest` 指定保存目录）与合并恢复。


## 2.2.3

**统一全站 API 配置与密钥池架构，并合入原图切题直入库、按需转文字及题卡排版修复**

- **统一全站 API 配置、唯一加密凭据池与单宿主设置界面（`provider_catalog.py`、`credential_store.py`、`credential_settings.py`、`library_ai_settings.py`、`api_config.py`、`api_key_reveal.py`、`api-settings.js`、`index.html`、`app.js`、`library-ai-settings.js`）**：
  - 将 `mineru`、`modelscope`、`minimax`、`siliconflow`、`deepseek`、`doubao`、`custom` 全平台 7 家服务的配置目录、默认端点/模型与路由角色收敛至 `provider_catalog.py`，消除多处重复定义。
  - 统一将全站 API 密钥加密保存在 `credentials.dat` 账号池（首次加载时无损合并旧 `library-ai*.dat` 并保留原文件作为备份，不再需要手动「共用读题密钥」）；新增统一协调接口 `/api/settings/api-config`、`/api/settings/api-config/test` 与 `/api/settings/api-config/key/reveal`（保留原接口兼容旧脚本），GET 不触发 DPAPI 解密，POST 单次校验保存全部配置。
  - 前端新增 `api-settings.js`，移除三卡片重复 HTML、隐藏阴影控件及设置页/弹窗跨父节点 DOM 搬运逻辑，收敛为单宿主就地渲染、统一 60 秒明文查看/切后台掩码组件与单套未保存离开守卫。
- **原图切题直接入库、Eagle 按需转文字与 OneNote/题卡修复（`pipeline.py`、`library*.py`、`eagle/index.html`、`original-paper-layout.js`、`exam-export.js`、`styles.css`）**：
  - 支持录入页「只切题不识读」与切割原图题卡批量直接入库，引入 `unknown`（题型未定）快捷键标注、按纸/组记忆题型及导出混排分组；Eagle 工作台支持原图/纯文本筛选、空题干原图保存、单题及批量 AI 转文字轮询及 OneNote 适配。
  - 修复录题审核页展开态已通过题卡右上角「已入库」徽章与「收起」按钮重叠问题。


## 2.2.1

**合入无候选识读漏图误报根治并修复题包分享归档书籍、Word 题号段落与启动自愈锁库问题**

- **合入并加固无候选识读漏图误报根治（`figure_candidate_repair.py`、`figure_policy.py`、`pipeline.py`、`run_worker.py`、`repair_figure_candidates.py`）**：识读前自动回填范围图块、升级 `figure_policy` 至 v14 消除悬空键误阻塞并支持选择题自动归图、后台启动自动找回存量误报配图；并将 `apply=True` 改为逐卡短事务防 SQLite 全库长时间锁表，补充 `approved` / `ocr_pending` 守卫及布尔 `seq` 类型防护；同步适配新手教学示例卷第 2 题在 v14 下的配图练习状态。
- **修复按卷/书打包分享归档资料与历史版本边界（`library_transfer.py`）**：`list_exportable_papers` 改为允许已归档但仍有在库正式题目的书/卷导出分享（继续屏蔽回收站废卷与示例卷）；裁剪分享快照库时同步剔除 `superseded` 历史入库版本，仅保留在用 `published` 记录。
- **修复 Word 导出题号段落制表符与行距（`library_export.py`）**：统一为题号段落设置标准行距，且在题干为原图、首块为表格或行间公式（且无题源）时不插入孤立 `\t`。


## 2.2.0

**统一合入 Word 导出对齐打印预览、按卷/目录文件夹打包题包分享与 OneNote 回跳加固**

- **导出 Word 排版对齐打印预览（`library_export.py`、`library_drafts.py`、`exam-export.js`、`library.js`）**：合入全套 27 项 Word 导出精度改进及题号两栏悬挂缩进对齐，覆盖表格列宽/行高/内边距/对齐/边框表头、选项与题干位置、考生信息行字体与自然宽度、页首/页脚/相邻块间距、答案区纵向节奏、答题留白跨页分段与「第 N 题答题区（续）」标题，以及关闭行末标点溢出边界。
- **按试卷/书籍与目录文件夹打包题包分享（`library_transfer.py`、`transfer_views.py`、`urls.py`、`library-transfer.js`、`styles.css`、`tiyouju_cli.py`）**：支持在备份恢复界面与 CLI（`--paper` / `--folder`）中按选定试卷、书籍或目录文件夹（含下级子文件夹）裁剪打包干净快照分享给他人，自动剔除回收站废题并校验外键。
- **OneNote 回跳与编辑器交互优化（`eagle/index.html`、`tiyouju_protocol.py`、`library.js`）**：Eagle 窗口重新聚焦或可见时重启深链回跳轮询以支持连续多次回跳定位；源码模式 `tiyouju://` 协议统一转交窗口启动器且默认不外开浏览器；经典题库页单题保存答案解析后停在本题不再自动跳下一题。


## 2.1.4

**解除重提取候选原图题「已有人工文字，不再识读」误拦截并清理历史重提取提示条**

- **精准区分未定稿助手候选与真实人工改字（`cut_guard.py`、`views.py`、`pipeline.py`、`library.py`）**：对仅保留了旧版按章节重提取助手候选草稿的原图题（`body_mode="source_image"` 且 `text_source="assistant"` 或含「文字是本次候选…」），不再作为 `manual_text` 拦截单题或批量 AI 识读；发起识读及 `tidy_saved_cards` 时自动清除未定稿草稿锁，同时严密保留真实人工改字题卡的保护。
- **清理重提取与候选文字两行历史提示条（`library.py`、`views.py`、`app.js`）**：自动剔除「按章节结构重新提取，请对照新原图范围核对；原审核记录保留在旧版本中。」与「文字是本次候选，显示和出卷以原图题面为准；如需文字题面请另行校订。」提示，保留缺图、题型未定及实质校对提醒。


## 2.1.3

**去掉题号核对与“范围内还印着第 N 题”黄色提示条并自动转绿**

- **停用并清理两类题号提示（`pipeline.py`、`library.py`、`views.py`、`app.js`）**：停用「AI 看到的题号是 …，请确认」和「这张卡的范围里还印着第 … 题的题号，卡上只有这一道；请对照原书确认那几道题是不是漏进来了」提示生成；在 `library.tidy_saved_cards`、`question_json`/`card_verdicts`、`approve_all_green` 与前端 `questionFlags` 四处统一自动清理存量卡片的此类历史提示并恢复无其他问题卡片的绿色状态，保留缺图、看不清字、混入答案及跨节等核心提醒。


## 2.1.2

**跨机 Edge 应用窗口任务栏图标加固、`/favicon.ico` 补齐与 OneNote 打开等待条恢复**

- **桌面窗口任务栏独立应用标识与图标守护（`app_window.py`）**：为 Edge/Chrome `--app` 窗口通过 `SHGetPropertyStoreForWindow` 写入独立 `AppUserModelID` 与图标重启属性；缓存 `LoadImageW` 图标句柄并持续校验 `WM_GETICON`，防止冷启动超 2 秒或跨页跳转被浏览器覆盖回默认图标；进程定位改用原生 Win32 快照与 `NtQueryInformationProcess`，兼容长短路径与特殊目录字符，并增强 PowerShell 回退及 `shutil.which` 浏览器查找。
- **全站 `/favicon.ico` 路由与品牌图标路径统一（`system_views.py`、`urls.py`、各 HTML 页）**：新增 `/favicon.ico`（映射 `assets/app.ico`），统一根路径图标声明与 `practice.html` 高清品牌图标。
- **恢复打开 OneNote 笔记期间的等待进度条（`eagle/index.html`、`library_onenote.py`）**：`openOneNotePage` 重新接回 `showOneNoteBusy` 顶部进度条与按钮加载状态，后端 `/onenote/open?wait=1` 支持同步等待唤醒完成，避免进度条提前消失或无反馈。


## 2.1.1

**高清图标与 DPI 适配、帮助系统同步更新、批量识读进度与断点续读修复**

- **高分屏启动画面与图标高清化（`app_window.py`、`index.html`、`library.html`）**：为启动画面开启 Windows DPI 感知并按系统缩放比等比缩放窗口，启动图标改用 Pillow `LANCZOS` 高质量重采样替代 `subsample` 抽样；任务栏大小图标按系统指标加载；欢迎弹窗与题库顶栏图标升级为 `256×256` 高清图标（`/app-icon-256.png`）。
- **帮助系统同步更新至 2.1.x（`index.html`、`shortcut-help.js`、`eagle/index.html`）**：补全分屏原卷画布双向定位、三步流程条、拍照旋转调序、安全移入回收站、直达 Eagle 答案编辑器及断点续读说明；Eagle 工作台新增「📖 工作台使用指南」弹窗。
- **修复批量识读进度统计、已撤回记录拦截与断点续读（`app.js`、`views.py`、`pipeline.py`）**：修正 `cutReadingSummary` 已完成/受保护题数统计，修复 `paper_read_cut_questions` 漏滤 `status='published'` 导致已撤回记录被整批跳过的问题；改进 `read_questions` 为按实际提交清除 `reread_requested`，支持中途退出重开自动续读，并加固 SQLite 锁冲突退避重试。


## 2.1.0

**录题分屏工作台重构、统一 API 队列、暂存旋图与 Eagle 解析直达**

- **共享 API 客户端与按资源串行修改队列（`frontend/qb-api-client.js`）**：统一注入 `X-QB-Request: 1`、`Content-Type: application/json`、409 版本冲突识别与按 `paper:<id>` 串行排队写入机制，录入页与 Eagle 页共用统一请求内核。
- **拍照暂存预处理升级（`frontend/intake-staging.js` + `#photoDialog`）**：支持缩略图预览、自然序提示、前移/后移/移除与顺时针 90° 旋转（上传前通过 Canvas 实像素转正），并在同窗汇总页数、体积、扫描增亮及云端辅助处理授权策略。
- **常驻分屏原卷画布与三步流程导航（`frontend/intake-split-canvas.js`）**：桌面端（`>=1120px`）默认展示左侧高清原卷画布（支持翻页、缩放、题框开关），实现「右卡 ↔ 左框」双向定位高亮、双击进入局部调框及移动端一键折叠；新增 `① 导卷切题 → ② 逐题核对 → ③ 完成归档` 顶部流程导航条。
- **录题安全移入回收站与 Eagle 答案编辑无缝衔接**：试卷菜单新增「移入回收站（安全撤回）…」，复用归档+整批按卷撤回原子回滚链路（永久删除遇在库题时亦提供一键改用移入回收站逃生口）；已入库题卡新增「编答案/解析」按钮直达 `/eagle?q=<id>&edit_solution=1` 并自动打开统一 `LibraryAnswerEditor`。


## 2.0.3

**录题界面与设置页交互及窄屏布局优化**

- **空状态主舞台直接上传**：在 `/` 空状态新增「选择文件或照片上传」主按钮直达系统文件选择框，「自动切题入门」引导弹窗点击「开始导入」同步触发选择文件，无需再侧边栏折返寻找。
- **多照片合成弹窗支持调序与移除**：上传多张照片合并为一份试卷前，可在 `#photoDialog` 中直接「← 前移」「后移 →」调整页序或「移除」误选照片，再提交切题。
- **修复窄屏/手机端溢出裁切**：重构 `<=760px` 下 `.paper-list` / `.paper-item` / `.entry-chapter-nav` 纵列自适应约束，以及设置页 `#credentialUi .credential-service` 窄屏响应式布局，消除 390px 视口下的右侧越界溢出。
- **失效缓存静默清理与文案对齐**：彻底删除旧卷后回到 `/` 时静默清理过期 `sessionStorage` 现场（不再误弹回退提示）；统一帮助、入门弹窗与行内改字说明文案为「设置 → API 配置」及「原卷参考答案与解析」。


## 2.0.2

**修复 Eagle 回收站「移入回收站失败」及恢复/彻底删除 415 报错**

- **补全 Eagle 回收站请求头并保持后端守卫一致性**：`movePaperToTrash`、`restoreTrashPaper`、`restoreTrashQuestion`、`purgeTrashQuestion` 统一补充 `Content-Type: application/json` 与 `{}` 请求体，解决调用 `/archive`、`/restore`、`/purge` 时触发 HTTP 415 导致「移入回收站失败：归档试卷失败」的问题。
- **提升整卷删除与超限批处理的可靠性**：删除整份资料调整为先归档校验再批量下架题目（下架失败自动回滚归档），避免报错的同时把题目孤立撤进回收站；超过 500 题的批量移入回收站、恢复与清空操作按 `MAX_BATCH_IDS=500` 自动分片。


## 2.0.1

**修复 Eagle 工作台答案编辑链路与本地 OneNote 测试注册表隔离**

- **打通 Eagle 统一答案编辑器（`eagle-solution-editor.js` → `LibraryAnswerEditor`）**：在 `frontend/eagle/index.html` 中加载 `/eagle-solution-editor.js` 并暴露 `window.renderQuickLook` / `window.quickLookQuestionId`；将 QuickLook 解析区（录入/编辑/转为正式解析）、题卡内联解析区、右键菜单及左上角主菜单接入统一 `LibraryAnswerEditor`。
- **修复「修改与校订题目」弹窗的版本与解析同步问题**：打开时优先回填 `q.savedSolution` 正式答案与解析，提交前等待版本校验信息避免竞态；修改题干生成新版本 `PublishedQuestion` 后自动迁移前端题号/篮子/收藏/展开集合 ID，并基于新版本与权威 `base_revision` 提交 `/solution`；后端报错时保留弹窗内容并明确提示，不再静默关闭丢修改。
- **修复 `saveAiSolutionToBank` 冲突与假成功提示**：提交时携带 `base_revision` 并校验响应状态，失败时弹出真实错误而非误报成功。
- **OneNote 单测注册表隔离**：`backend/core/test_library_onenote.py` 在 `setUp` 中 mock `core.tiyouju_protocol.ensure_registered`，防止本地跑单元测试覆盖用户 Windows `HKCU\Software\Classes\tiyouju` 安装版协议路径。


## 2.0.0

**Eagle 题库工作台、统一答案解析编辑器与底层性能／稳定性全面升级**

- **合流 `1.26.56`–`1.26.59` 全量工作台与导出体系**：包含 Eagle 题库工作台、A4 打印预览与 Word/PDF 排版保真对齐、OneNote 关联与回跳、统一回收站与整份下架、列表瘦身批量加载（`bulk=1`/`slim=1`）。
- **Eagle 界面缩放与单题答案编辑器统一**：合入界面整体缩放调节（`A−`/`100%`/`A+`）、`eagle-solution-editor.js` 单题桥接以及统一精简后的 `LibraryAnswerEditor` 交互与独立样式（`library-answer-editor.css`）。
- **题库检索索引与分面查询提速**：新增迁移 `0033_publishedquestion_browse_indexes`，为 `PublishedQuestion` 与 `LibraryTagAssignment` 建立 6 个高频复合索引；`library_browse.py` 的多标签筛选改用 `Exists` 子查询，`facet_counts` 改用 SQL 聚合与激活维度复用。
- **切题与流水线空值安全收口**：清理 `pipeline.py`、`segment.py`、`library_browse.py` 中的空值下标与类型隐患，并将三者正式纳入 `mypy` 类型检查门禁。


## 1.26.58

**任务栏图标改回 TUG**

- **Eagle 补 favicon**：启动默认进 `/eagle`，原先没挂图标链接，Edge `--app` 任务栏掉成浏览器默认图标。
- **Win32 再刷一次**：窗口句柄出现后用 `assets/app.ico` 发 `WM_SETICON`，页面加载后再刷一遍，避免被浏览器改回去。


## 1.26.57

**修好 OneNote：关联、打开、回跳**

- **回跳**：安装版 `tiyouju://` 改为 `QuestionBankCard.exe --tiyouju-uri`；深链定位题目；已运行时只置前窗口。
- **打开**：不再整页跳到 `onenote:`；优先 COM 定位，失败再用系统打开链接。
- **关联**：建页写回时补字段并兜底保存，避免 OneNote 有页、题有据没记录。


## 1.26.56

**录入与题库工作台分流，Eagle 筛选与右键精简**

- **录入只留待完成卷**：录入页与题库分开；全部入库后自动归档收起；归档不再被回收站题卡挡住。
- **启动默认进 Eagle**：桌面窗口与命令行启动打开题库工作台（`/eagle`），切题核对仍在 `/`。
- **右键去重、筛选独立一行**：去掉与题卡按钮重复的右键项；生效条件芯片挪到工具栏下方；移除「疑似重复」；修正题型筛选 code。
- **新图标**：更新 `app-icon` / `app.ico` / `favicon.png`。


## 1.26.55

**教材目录（左栏）现代 Clean UI 深度升维**

- **重构分类与学段为现代分段控制器（Segmented Control）**：彻底消除「知识点/解题方法/自定义」椭圆胶囊与「全部/初中/高中」方块切换器拼接违和的缺陷，统一为浅灰微凹底座配以白色微投影卡片式分段选择器，视觉高度和谐精致。
- **剔除斑马虚线打孔手柄**：移除零题章节左侧粗糙杂乱的打孔竖虚线（`repeating-linear-gradient`），空章节保持素雅宁静，有题章节配以圆角优雅指示条，全面提升树形目录质感。
- **题目计数徽标微胶囊化**：将题目数量从裸露数字升级为圆角微胶囊 Badge，0 题透明低调淡雅、有题清爽高对比呈现，高亮行联动翠绿微底，阅读重点清晰分明。
- **新建操作与说明气泡优化**：「+ 按课本目录新建」升级为虚线清爽交互条，hover 呈现淡翠绿回馈；说明文案升级为柔和圆角浅卡片，整栏容器赋予 `14px` 圆角与细腻微阴影。


## 1.26.54

**修复题卡「更多」下拉菜单截断、全界面深度统一现代 Clean UI**

- **修复题卡「更多」下拉菜单无响应与被截断**：定位并排查题目卡片在改版后父容器 `overflow: hidden` 将绝对定位的 `.library-card-menu` 底部操作面板直接裁剪裁切的问题。修正为 `overflow: visible`，在卡片头部与底栏独立保留圆角，并引入 `:has(.library-card-more[open])` 动态提升 `z-index`，彻底消除卡片下拉菜单无法弹出以及被下方题目卡片遮挡层级的缺陷。
- **全软件全界面现代 Clean UI 深度统一**：将高质量的现代 Clean 视觉语言从题库检索页全面铺设到整个客户端：
  - **全局顶部导航条 (`.topbar`)**：统一为高透磨砂玻璃白（`backdrop-filter: blur(12px) saturate(160%)`），圆角胶囊导航标签，与题库页完全无缝衔接。
  - **核对题目工作台 (`index.html`)**：试卷左侧栏（`.sidebar`）、试卷列表项（`.paper-link`）、审核进度指示条（`.review-meter`）、工具栏（`.toolbar`）、核对题卡（`.card`）及卡片「更多」菜单（`.more-menu`，提升 `z-index: 50` 并支持向上弹出与防遮挡）。
  - **系统设置界面 (`/settings`)**：分区导航（`.settings-nav`）重构为现代 Segmented Control 分段控制器；各设置分区（`.settings-section`）重构为统一的现代冷白卡片，优化开关（`.settings-switch`）、帮助与路径向导卡片（`.help-path`）。
  - **新手练习界面 (`practice.html`)**：步骤条（`.practice-steps`）、练习卡片列表及预览浮层。
  - **全局弹窗（Dialogs）**：原卷出处（`.source-dialog`）、快捷键（`.keys-dialog`）、全屏看题、草稿箱等统一磨砂背板与圆角阴影。
- **新增回归防劣化测试套件**：新增 `frontend/test_dropdown_and_clean_ui.js`，163 项前端测试全部通过，保证「更多」菜单的 `overflow`、`z-index`、浮层可见性及全界面 Clean UI 选择器严格无误。


## 1.26.53

**助手工作台字符级 Diff、SQLite WAL 并发无锁、CLI 题卡体检与教辅黄金语料集**

- **SQLite 开启 WAL 并发模式**：老师在网页界面查题翻页的同时，外部 AI 助手并发交提案、改题不再报 `database is locked`。底层连接自动开启 `PRAGMA journal_mode=WAL`，读写互不阻塞，1 秒无锁导出 168MB 全库快照。
- **助手工作台字符级 Diff 差异对比**：原生实现 `library-diff.js` 字符级动态规划算法，审题时删改红标（`<del>`）与新增绿标（`<ins>`）清晰可辨，坚持零 Webpack/Vite 前端打包依赖，杜绝 XSS 风险。
- **CLI 题卡体检大盘（`cards --summary`）**：针对《高中数学思想方法导引》等 500+ 道题的大教辅，一键输出审核状态、题型缺失、拦截疑点与高频原因统计，耗时从几秒压缩至 1 秒以内，避免海量刷屏。
- **冷备导出支持外部目录（`backup --dest`）**：命令行支持将全量题库快照与切片打包直接输出至指定移动磁盘或归档路径。
- **建立教辅排版黄金语料集**：建立 `test_golden_corpus.py` 固化 9 类复杂题源与锚点防误报形态，2 毫秒极速回归，守住排版清洗规则底线。
- **后端架构解耦**：从 `views.py` 抽离 `system_views.py` 与 `workbench_views.py`，保持 100% 路由兼容与轻量化架构。


## 1.26.51

**「AI 识读这题」不再点一下就弹红条：撤回过的题重新能识读了**

- 老师报的现象：这道题是原图题，本来就该让 AI 识读，可点「AI 识读这题」就弹一条
  红褐色提示「这道原图题已有审核、入库或人工文字，已保留；请对照原卷手动修改。」
- 查清楚了 —— **这条提示对这道题是错的**。
- 挡住它的不是「审核」，不是「人工文字」，而是一条**已经被撤回的入库记录**。
- 老师撤回一道题，意思正是「这道我不入库了，我要回原卷重做」。
  可撤回过的记录照样挡住识读 —— 这就说不通了。
- 本机真库实测：**392 道**原图题是被这样挡住的。这些题的入库记录**全都撤回了**，
  题库里**一条活的都没有**（在用的入库记录计数为 0），入库时保存的题面与当前题目
  **逐字相同**（397 条里 394 条完全一致）—— 也就是说那些记录里**根本没有人工成果**，
  挡不住任何东西。
- 这一版改判据：**只有还在用的入库记录才挡识读**。撤回的、被新版替代的都不挡。
- 真正的保护一条没少：**已审核通过的**照样挡（要重新识读请先撤销通过）；
  **题干里已经有人工或助手改过的字**照样挡（AI 会盖掉它，要改请用「改字」）；
  **还在题库里的**照样挡（要改请到题库里改）。
- 上一版（1.26.47）补上的是「按钮该灰没灰」：被保护时按钮在点之前就灰掉，
  并且说清是哪一条挡着、下一步去哪。这一版把该灰的灰住，更把**不该灰的放行**。
- 题库里的东西一个字没改：题干、答案、解析、图片、标签、搜索索引原样；
  不调用识读服务、不花额度 —— 要不要识读还是老师自己点。
- 验收：这一版的「改坏了就废」检查一共 **27 条，全部被挡住**（识读护栏 15 条、
  题库面板 12 条）；前端 136 项全过。

## 1.26.50

**软件打开快了：先亮出来，数据在后面慢慢跟上**

- 老师提的原话是「你先打开再说嘛，其余的加载你慢慢的加载，先打开呀」。
  这一版就照这个改：**窗口先出来**，试卷列表在后面慢慢准备。
- 以前软件开着之前，会先把整份试卷列表先算一遍才开窗（实测要 **13 秒**），
  老师只能对着启动画面干等。现在改成：**服务一就绪就开窗**，
  列表在窗口里慢慢加载。
- 列表还没加载好的时候，左边「试卷」那一栏**不再是一片空白**，
  写着「正在准备试卷列表…」，就在老师看的那儿，不弹到屏幕中间挡视线。
  列表一出来，这句话自动收走。等超过一分钟还没好，会改成
  「试卷列表还没准备好，程序会自己再试一次」—— 说明白程序没死。
- **第二次打开明显快了**：每道题要算的「判定」（能不能通过、配图有没有挡住、
  题库里是不是已经这一版）现在**存到磁盘上复用**。题目一个字没改，
  判定结果就一定是同一个，所以可以跨次复用；题目改了，指纹就变，立刻重算。
  实测冷启动那一遍要 3.9 秒、其中光是把几千道题的文本解析一遍就占 3.3 秒，
  现在第二次打开不用再解析。
- 顺带删掉了后台那条「抢着先算一遍列表」的活：它跟老师自己的请求各算一遍，
  反而更慢；改成**谁请求谁算，算完存下来**。
- **不碰老师的数据**：存下来的只有「题目编号 + 指纹 + 判定」，
  没有题干、没有答案、没有图片。文件坏了、规则变了，一律当作没有缓存，重算一遍。
- 题库里的东西一个字没改：题干、答案、解析、图片、标签、搜索索引原样，
  不调用识读服务、不花额度。
- 验收：这一版的「改坏了就废」检查一共 **15 条，全部被挡住**；
  后端 2525 项、前端 160 项、桌面外壳 147 项全过。

## 1.26.49

**「复制题目图片」点了之后，看得见它在做什么了**

- 上一版有个毛病：点了「复制题目图片」，菜单立刻就关上了，
  而那行「正在生成…」是写在菜单里那个按钮上的 —— 菜单一关，老师**根本看不见那行字**，
  点了跟没点一样。
- 这一版：**点了菜单不关**，按钮就停在原地变成「正在生成…」，
  一眼就看出它在忙什么。图片出来了，按钮自己变回「复制题目图片」。
- 另外补了一条**提示条**：一上手就写「正在生成题目图片，要排一次版，约 3 秒…」，
  说清楚在做什么、大概要等多久；成了再说「已复制：题目 1 张、配图 1 张…」。
  就算菜单被点到别处关掉了，这条提示也还在。
- 别的什么都没动：题库里一个字没改，不花额度。
- 验收：这一版的「改坏了就废」检查一共 **20 条，全部被挡住**；
  后端 2522 项、前端 155 项、桌面外壳 147 项全过。

## 1.26.48

**题目能一键变成图片，粘到 OneNote 里还能分开摆**

- 题库的每道题现在都能**做成图片放进剪贴板**：在题卡的「更多」里点「复制题目图片」，
  这道题就变成一张图，粘到 OneNote、Word、画图、聊天软件里都能用。
- **带配图的题，题目和配图是两张分开的图**。粘过去是两个独立的对象 ——
  题目文字那张放左边，配图那张拖到想要的位置、想放大就放大，互不干扰。
  这正是老师要的效果：以前一张图里配图的位置是死的，想挪都挪不动。
- 题面图里**只有文字和选项**，公式照常排版（和组卷打印出来的一样清楚）。
- 题目图里**不含配图**（老师定的方案）：配图单独给一张，
  老师可以自己把配图摆到题目旁边或别处。
- **只复制题目，不含答案解析**；也不改题库里的任何东西 ——
  题干、答案、标签、搜索索引一个字都不动，不调用识读服务、**不花额度**。
- 按钮在「更多」菜单里，悬停说明写清了复制的是什么、能干什么。
  出图要排一次版（一两秒），这段时间按钮写「正在生成…」，不会看着像坏了。
- 别的电脑上的网页调不动这个接口 —— 只能从本机题库页面发起。
- 验收：这一版的「改坏了就废」检查一共 **18 条，全部被挡住**；
  后端 2522 项（新增 19 项）、前端 155 项、桌面外壳 147 项全过。

## 1.26.47

**题库打开得快多了，「还有活没干」的面板也不会再甩到屏幕最右边，「AI 识读这题」也不再点了才报错**

- 老师报的那个现象查清了：点「还有活没干」，弹出来的面板跑到屏幕最右边去了。
  原因是它本来贴着按钮的右缘往左摆，屏幕窄一点就摆不下，程序只好改贴屏幕右缘 ——
  于是宽屏上它就甩到了另一头。
- 这一版改成：面板落在按钮**正下方**，左缘跟按钮的左缘对齐，横向压住按钮也没关系
  （它本来就是盖在页面上的浮层）。这样它一定在屏幕里，也不会跑到别处去。
- 题库打开慢这件事，这一版从两头下手。
- 第一头是**回传的数据变小**：题库一页 40 道题，回传的数据从 **61 万字节**压到 **14 万字节**。
  原来中文全被转成了 `\uXXXX` 这种编码，浏览器得再转回中文才认得；现在直接就是中文。
- 第二头是**少来回查库**：以前每一道题都要单独去库里翻它的标签、翻它的 AI 建议，
  一页 40 道题就是几十上百次来回；现在一整页**一次查完**，再分给每道题。
  顶栏那几个待办数字（缺答案、有 AI 初稿）也不再把 809 张卡的题面全读进内存里数，
  改成让数据库自己数。
- 列表里那份「标签目录快照」不再捎带（一页重复捎带 40 份，白白多出三十多万字节）；
  那个快照真正要用的「AI 标签记录」窗口走的是另一个接口，那边照旧带着。
- 实际效果（同一台电脑、同一份真库实测）：题库这一页的数据从 **61 万字节**降到 **14 万字节**，
  取数耗时从 **约 250 毫秒**降到 **约 110 毫秒**。
- 显示出来的内容一个字没变：缺答案 **459**、有 AI 初稿 **348**、没知识点 **802**、待核对 **189**，
  和上一版完全一致。
- 不动题库里的任何东西：题干、答案、解析、图片、标签、搜索索引一个字都不改；
  不调用识读服务、**不花额度**。
- 老师发来一张截图：题卡上的「AI 识读这题」按钮是亮的，点下去却弹一条红条说不行。
  查清楚了 —— 那道原图题**审过、或者进过题库、或者已经有人工/助手改过的字**，
  后端拒绝重读是为了保住人写过的东西。**问题不在红条，在按钮**：这种情况按钮本来就不该亮。
- 页面以前只认「已审核」和「在用的入库记录」，于是漏了两种题：
  **入库记录已撤回或被替代**的（本机真库 **392 道**）、**题干里已有人工/助手改过的字**的（**42 道**）。
  合计 **434 道题**点了必然被拒 —— 弹的就是截图里那条红条。
- 这一版把这条保护收到**一处**（`backend/core/cut_guard.py`）：识读接口、落库保护、
  页面判灰读的是同一条规则。后端把「这道题还能不能识读」和**挡它的是哪一条**一起透出来，
  按钮点之前就灰掉，并且**说清为什么灰、下一步去哪**（按钮本身 + 悬停说明 +
  旁边那行常驻小字）；批量识读里受保护的题也不再进候选。
  后端的拒绝**没有放宽** —— 那是保护，不是不合格。
- 验收：这一版的「改坏了就废」检查一共 **23 条，全部被挡住**（题库面板 11 条、识读护栏 12 条）；
  后端 **2503 项**（新增 22 项）、前端 **154 项**、桌面外壳 **147 项**全过。

## 1.26.46

**锁在旧标签里的那批知识点，终于接回来了**

- 之前报给老师的「437 道现成 AI 建议要不要采纳」，核对后发现**前提不成立**：
  待核对的 AI 标签建议是 **0 条**，并没有攒着可以批量采纳的东西。
- 真正存在的一批是：**433 张已入库的题卡锁着旧标签**。当年标签目录清空过一次
  （老师主动点的破坏性动作），清空之前旧版 AI 已经给这 433 张打过标签；
  清空时这些标签被挪进「留底」就再没动过 —— 于是既看不见、也筛不出来，
  界面上只剩一句「802 题没知识点」。
- 这一版把能对上的接回正式目录：**按名字找现在目录里启用中的正式标签**
  （和平时贴标签同一把尺子），**对得上才接，对不上的原样留着**，不猜、不硬凑。
- 实际接回 **189 张卡、229 条标签**（125 张卡的旧标签全部对上，64 张接上一部分）。
  剩下 **244 张**的旧标签只对得上**当年封存的历史标签**（38 个名字，
  像「函数的概念及其表示」）—— 那些是清空目录时封起来的旧版本，
  接回去等于把封存的东西复活，这一版不碰，原样留着。
- 升级后顶栏那句「没知识点」**还是 802** —— 待核对的不算已确认，老师的标签库
  要等逐题确认之后才算数。这 189 张卡出现在题库页的**待核对**筛选里。
- 接回来标成「**待核对**」：旧版 AI 的结果没有逐条理由，老师一眼就能看出对不对；
  确认之后才算正式标签、才进筛选结果 —— 软件本来就有这套「待核对 → 确认」的流程，
  这一版只是把货送进去。
- **只写标签这一样**：题干、答案、解析、图片、搜索索引一个字都不动；
  不调用识读服务、不花额度。老师已经贴好标签的卡不动，回收站里的卡不接。
- 顺带把「待核对」那一栏的话改准了：那一栏里其实有两种东西 —— **AI 建议**，
  和**旧标签**（从留底接回来的）。原来只有一句「AI 建议待核对」，旧标签一批接回来之后
  就成了假话（那 189 张卡的 AI 建议其实一条都不剩）。现在分开报数、分开说话：
  只有旧标签时说「旧标签待核对」，两种都有时说「待核对」，悬停说明也把两笔分开讲。
- 顺带把老师待决那几个数字按同一把尺子核准了一遍，写进《题库现状对账》：
  题库 1267 张卡（已入库 809 + 回收站 445 + 被新版本替代 13）、
  **缺答案 459**、**没知识点 802**（其中 446 张有旧标签底子、356 张真没打过）、
  待核对 AI 建议 0 条。
- 验收：这一版的「改坏了就废」检查一共 **9 条，全部被挡住**；
  后端 2480 项（新增 14 项）、前端 152 项、桌面外壳 147 项全过。
- 真机验：造一份「升级前」的库走一遍真实升级流程，确认锁着的标签接回来了、
  对不上的没硬凑、老师已经贴好的没被动。

## 1.26.45

**卡面上印着的章节名，终于真搜得到了**

- 上一版让教材的小节名回到了卡面上（「第 232 页 · 5.5.2 简单的三角恒等变换」），
  这一版把最后半截接上：**印着的那段字，拿去搜要搜得到**。
- 原来搜索靠的是入库时算好的那一列索引，改了章节名的规矩以后，老卡片还存着旧索引 ——
  卡上写着有，搜又搜不着，说不清哪边错了。真库实测：1267 张卡里 **318 张**对不上。
- 上一版留了条命令让人手动补。但**每台机器升级后都会欠一次**，老师不会去敲命令，
  欠一次就一直搜不到。所以这一版把补写放进**升级流程** —— 软件升级时自己补齐。
- **只重算搜索索引那一列**：题干、答案、解析、图片、旗标、标签一个字都不动；
  不重新切题、不调用识读服务、不花额度。升级前照旧自动备份整个数据库。
- 验收：这一版的「改坏了就废」检查一共 **8 条，全部被挡住**；后端 2466 项（新增 10 项）全过。
- 真机验：造一份「升级前」的库走一遍真实升级流程（退回旧版本 → 升级到新版本），
  确认索引自动补齐、再升一次不重复折腾。老师的真库在补写前整份备份留底。

## 1.26.44

**教材的小节名，不会再被「太长」两个字吃掉了**

- 上一版给每张卡都补上了原卷页码，定位句定成「第 X 页 · 章节名 · 第 N 题」。
  这一版把**章节名那一段**修好：它有一条「12 字以内才算章节名」的规矩，
  而教材的小节名普遍比这长（「5.5.2 简单的三角恒等变换」15 字），整段被丢掉 ——
  卡面上只剩「第 X 页」，定位得到页、定位不到节。
- 现在的规矩有两条：**短标签**照旧（12 字以内、不带冒号逗号）；
  **教材的小节名**另算一条 —— 前面是多级点号编号（4.5.3 这种）、后面是中文标题、
  标题里没有句读、最长 20 字。
- **试卷的大题说明仍然一律不显示**（「一、单选题（每题3分，共30分）」这种），
  数字噪音（「1.178 097 245.」）和整句话（「1. 观察实际情景，发现和提出问题」）也不显示 ——
  它们放上去是噪音，进了搜索还会把不相干的卷子都搜出来。
- 真库实测：受影响的是《（A版）必修 第一册.pdf》里的 **4 道题**
  （2.1 等式性质与不等式性质、4.5.3 函数模型的应用、5.5.2 简单的三角恒等变换 ×2）。
- 顺带补了件正事：**卡面上印着的章节名要真搜得到**。实测真库 1267 张卡里有 358 张的
  搜索索引是旧规则算的 —— 印得出来、搜不到。新加一条命令按现规则重算一遍，
  **只写搜索索引那一列**，题干、答案、解析、图片、标签一个字都不动；
  默认只列出要改哪些，加 `--apply` 才真写。
- 验收：这一版的「改坏了就废」检查一共 **22 条，全部被挡住**；前端 152 项、后端 2456 项、
  桌面外壳 147 项全过。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.43

**正式题库里的题，也能对回原书了**

- 上一版把「怎么指出一道题」收成了一套说法，结果面板、回收站、找题三处通用。
  这一版把**正式题库那一屏**补齐 —— 老师平时翻的就是这一屏。
- 改之前每张卡上只有一句「第 8 题」。问题是：**这类教辅里「第 8 题」在书上有上百处**，
  光这一句等于没写，老师拿着它回原书翻不到那道题。
- 现在每张卡都带**原卷页码**：写成「第 42 页」；有章节名的再补一节，写成「第 42 页 · 习题 6.1」。
- **页码永远在场** —— 章节名（「练习」「思考」）和题号都会重号，只有页码是硬锚点，
  所以页码不再只在缺章节名时才报。
- **卡面拆成两格**：卡头大标题说「这是第几题」，卡上那行小字说「在书上第几页、哪一节」——
  同一句话不说两遍，题号、页码、章节各出现一次。
- 顺带把**章节名的规矩收成一处**（原来导出那边和定位那边各抄了一份），
  并把「第 N 组」这种位置标签排除掉 —— 它不是章节名，印上卡面只会更乱。
- 验收：这一版的「改坏了就废」检查一共 **20 条，全部被挡住**；前端 152 项、后端 2448 项、
  桌面外壳 147 项全过。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.42

**回收站里的题，也能对回原书了**

- 上一版把「怎么指出一道题」收成了一套说法，结果面板、回收站、找题三处通用。
  这一版把**回收站那一处补齐**：回收站里那些旧题多数**既没有章节名也没有小节**，
  界面上只剩「第 1 题」—— 而这类教辅里「第 1 题」在书上有上百处，老师根本对不回是哪一道。
  现在这些题会带上**原卷页码**，写成「第 167 页 · 第 1 题」，跟结果面板里的写法一模一样。
- 顺带把页码的算法收到一处（结果面板和回收站共用），以后不会出现同一个题在两处算出两个页码。
- 验收：这一版的「改坏了就废」检查一共 **19 条，全部被挡住**；前端 151 项、后端 2446 项、
  桌面外壳 147 项全过。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.41

**「批量通过可入库题目」的结果，从 509 行平铺改成了一份总账**

- 这一版只改一件事：**点完「批量通过可入库题目」之后弹出来的那个结果面板。**
- 改之前那个面板，把没通过的题**一条一条平铺出来**。在老师那本 771 题的书上实测，一按就是 **509 行**，
  每行只有一句「第 N 题」，而且**509 行重复着同一句原因**。老师要自己从 509 行里翻，哪几道才是真要管的。
- 改之后是这样：
  1. **先给一份总账**：「已入库 N 道」。一道都没入库时，再加一句「最多的一类是 N 道，卡在同一件事上：X」——
     老师不用自己数，也不用自己判断该先管哪一类。
  2. **按原因分组折叠**：一类原因占一条，标题就写「原因（N 道）」，展开才看到具体是哪几道。
     509 道全卡在同一件事上时，占的是**一行**，不是 509 行。
  3. **每一行都能对回原书**：写清是**哪一节哪一题**（比如「章节01 · 公式法 · 第 1 题」），再补上**原卷页码**
     和**题干开头**。
- 为什么非要带章节和页码？因为**这类教辅里「第 1 题」重号上百处** —— 光写「第 1 题」等于没写，
  老师拿着这句话回原书根本翻不到那道题。所以定位的说法定成一条：**先章节小节、再题号；没有章节名就用原卷页码；
  再补题干开头 60 字**。
- 这套说法**收在一处**，**结果面板、回收站、找题三处用同一套** —— 同一个操作只有一套说法，
  不会再出现「结果面板这么叫、回收站那么叫」。
- 每一类原因后面那句「下一步做什么」也重写了：以前 509 行**重复同一句话**，现在**每条只写自己多出来的那一句**
  （没读出题干的写「请先改字或重新识读」，题型没定的写「请先在题号旁边选一下题型」，配图没确认的写清楚卡在哪张图）。
- 验收：新增 **15 条「改坏了就废」的检查，全部被挡住**；前端 151 项、后端 2444 项、桌面外壳 147 项全过。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.40

**把「能点、看得见、但看不出对谁做什么」的控件，说清楚了**

- 这一版没有新功能，只有一件事：**把整个软件里那些「点得动、看得见、但看不出对谁做什么」的控件挑出来，一个一个说清楚。**
- 怎么挑的：真浏览器里把软件跑起来，先把**看得见**的控件都过一遍，再把范围收窄到**字面特别短、又没有说明**的那批 ——
  42 类、1105 个。人工一个个看过之后，大部分其实**本身就说得清**（「取消」「保存」「确定」「关闭」「上一题」
  「通过」「上传」「加载更多」……），不动它们。真正含糊的是**五处**。
- 改的五处：
  1. **右侧详情面板里那颗「收起」**，改成「**收起详情**」，并说清收起之后怎么再打开（点左边的题卡就行）。
     同时把**顶栏那颗开关**的说法统一 —— 它原来叫「收起右侧详情／展开右侧详情」，跟面板里那颗一个叫「收起」、
     一个叫「收起右侧详情」，**同一个操作两个名字**，老师得自己猜它们是不是一回事。现在两边统一叫
     「收起详情／展开详情」。
  2. **教材目录面板里的「收起」**，改成「**收起目录**」，并说清再打开是点筛选栏里的「目录」。
  3. **答案解析里裁剪条上的「收起」**，改成「**收起裁剪条**」，并说清要再裁剪就重新点「从原卷裁图」。
  4. **题卡上的「更多」**，现在停上去会看到里面到底有什么（改题目、编辑答案解析、回到题卡、撤回……）。
     这句话是**照着菜单里实际有的项现生成的** —— 菜单里没有的，一个字都不会出现（承诺了界面上没有的东西，
     比不说更糟）。核对页那张题卡上的「更多」同样处理。
  5. **原卷那三颗按钮**（「只看本题」「整页位置」「适合窗口」），各补了一句说明。
- 另外修了一个老问题：**没选中题目时，顶栏那颗开关是灰的**，可它一声不吭。现在**灰的时候按钮上直接写着
  「先选中一道题」** —— 因为按钮灰着的时候浏览器压根不发鼠标事件，悬停气泡根本弹不出来，
  **光写悬停说明等于没说**。
- 所有这些说法**收在一处**（一张表），各个页面只管照着接 —— 不会再出现同一个控件在两个地方一个叫「收起」、
  一个叫「收起右侧详情」。
- 这一版加了 **23 条「改坏了就废」的验收检查，全部被挡住**，另有 **27 项真机实测全部通过**。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.39

**把「教辅按章节重复结构提题」这件事，交给外部助手来干**

- 这一版不动软件界面，只加了一条**给外部助手看的入口**：`skills/tiyouju/SKILL.md` 新增
  「外部助手接管与教辅结构提取」一节，写清普通活怎么走、教辅活怎么走，以及那条不许吹牛的边界
  （不能把「候选生成完了」说成「整本书已经换掉了」）。
- 新增《教辅结构提取》流程文档 `skills/tiyouju/references/book-structure.md`：
  怎么看出「章节 × 题型」的重复结构、怎么用只读快照归纳、怎么对应回具体题目、该给老师看什么。
- 新增**只读**快照脚本 `skills/tiyouju/scripts/book_structure_snapshot.py`：
  把**明确指定**的一份资料的详情与原页导出成快照（`manifest.json` / `paper-detail.json` / `pages/*.jpg`），
  供助手归纳结构。**不碰题库、不写库、不替换** —— 归纳可以自动做，动题库必须老师点头。
- `AGENTS.md` 同步加了对应规则段，入口、参考文档和边界都写清楚。
- 验收：新脚本按仓库 ruff 规矩重排（`ruff check` / `ruff format --check` 全绿）；
  **拿已安装的软件实跑通过**，导出题数与页数都对得上；
  全套检查全绿 —— ruff、eslint、mypy、后台测试 2441 项、前端测试 147 项、桌面外壳测试 147 项。
- 这次升级对老师没有任何操作变化；好处是外面的 AI 助手多了一份说明书和一只趁手的只读工具。

## 1.26.38

**把全软件的灰按钮扫了一遍：剩下的最后一处不吭声的，已经修好**

- 这一版没有新功能，只有一件事：**把整个软件里所有「灰着的按钮」扫了个遍**，看每一个是不是都开了口。
- 怎么扫的：真浏览器里把软件跑起来，**把所有弹窗、所有折叠面板都打开**，再把所有灰控件逐个过一遍 ——
  既看它是不是**真能看见**（有些控件整条工具条是藏着的，老师根本看不见，不该算成问题），
  也看它**带不带说明**。
- 结果：第一遍报出 20 个「灰着还没说明」，加上「看不看得见」这一判之后，**19 个是误报**（藏在看不见的
  工具条里）；再把所有弹窗都展开扫一遍，42 个看得见的灰控件里，**只剩 1 个真不吭声** ——
  重新切题预演弹窗里的「确认并应用重新切题」。
- 修法：这颗按钮现在有**两套**说明。鼠标停上去看到的**长句**（说清为什么灰、下一步去哪），和按钮旁边
  **一直挂着的一行小字** —— 因为按钮灰着的时候浏览器压根不发鼠标事件，悬停气泡根本弹不出来，
  **光写悬停说明等于没说**。六种情况分开说：正在算预演／算完还没勾确认框／预演失败／服务端不给只读预演／
  正在应用／可以应用了。
- 真机验过：真浏览器里把弹窗开起来，把三个状态一个一个走了一遍 ——
  正在算的时候说「正在按最新规则生成只读预演，等它算完就能确认应用。」；
  算完、还没勾确认框的时候说「先勾上上面的确认框，看完这次影响才能应用重新切题。」；
  勾上以后按钮能点了，旁边那行提示**自动收起来**。
- 这一版加了 **20 条「改坏了就废」的验收检查，全部被挡住**。写这批检查时当场发现一个漏洞：
  第一条检查写得太松（只要求「那颗按钮附近有 title 字样」，结果会跨过整页匹配到**别的按钮**的说明），
  这种检查等于没写 —— 已改成只认那颗按钮自己的标签。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.37

**灰掉的按钮都会开口说话；筛选条上那颗小标签看得清了**

- **四个灰按钮现在都会说清为什么灰、下一步去哪**：上一版把「调整范围」面板整体做了说明，
  但面板里片段那一排的「前移」「后移」，和工具条上的「撤销」「重做」，鼠标停上去还是一个字不说 ——
  老师只能猜是软件坏了，还是自己操作不对。现在每个灰按钮各自带说明：只有一段时说清
  「先点『再加一块』框出第二段，就能调顺序了」；第一段说清「往前没有位置可挪，要调顺序先选后面那一段」；
  「撤销」「重做」没东西可撤时说清「先改点东西（比如挪一下题框）」，能撤的时候说
  「撤销刚才那一步改动，把范围调回去」。切题那套片段列表（前移／后移／移除／撤销／重做）
  用的是同一套话术，两边不会跑偏。
- **筛选条上那颗标签小片看得清了**：以前小片拿标签自己的颜色当字色，浅色标签在浅底上只有
  **3.88:1**，低于看得清的那条线（4.5:1）。现在改成「淡底 + 同色边 + 深字」—— 颜色还是那个标签的颜色，
  但字认得清了，真机量到 **7.13:1**。
- 这一版加了 **23 条「改坏了就废」的验收检查，全部被挡住**；写这批检查时当场发现上一版的一个漏洞：
  当时的检查只验「话术写得对不对」，**没验按钮上到底挂没挂上去** —— 按钮不挂话术，检查照样绿。
  这一版补上了真按钮、真属性的检查（面板开起来、按钮点得动、悬停说明真的在上面）。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。

## 1.26.36

**点试卷不再卡住；「调整范围」那块面板会出来，也会说清为什么灰**

- **点试卷卡顿修好了**：那份 762 道题的书，以前点下去界面**整整八秒不动**（最长一次连续
  卡顿 8050 毫秒），看着像死机。查出来不是题多也不是图多，是两件事叠着：以前一口气把
  762 张卡片全画出来，画完还要给每张卡片量选项该排几列 —— **量一次宽度浏览器就得把整页
  重排一遍**，每排一张后面所有卡片位置都跟着变，整页被反复重排几十遍。
  现在改了三件事：**一批一批画**（先画 24 张，页面马上有东西，每批之间浏览器能画也能响应点击）、
  **只量浏览器已经排好版的卡片**（屏幕外的压根没排版，硬量它就是逼浏览器重排整页）、
  **卡片滚到眼前再精确量一次**。修完**最长卡顿 151 毫秒**，762 张约 5 秒出齐，选项排版没退化。
- **「调整范围」的面板会出来了**：使用者「崔mm」反馈「有的时候点击调整范围不出现这个内容」
  「只有一个查看题目的选项」。原因是那份资料还没处理完（AI 读题中）或已归档 —— 这时候题目
  范围**本来就不许改**（改了等处理完会被覆盖）。但以前只是**把按钮变灰，一个字都不说**，
  看着像软件坏了。现在：面板顶部有一块提示写明卡在哪一步；灰掉的「补一题」「修改题号」「合题…」
  各自带说明，说清为什么灰、下一步去哪；题卡上「调整范围」按钮的悬停说明也跟着变。
  三种情况分别说清：还在处理（等它处理完）／处理失败（去点「继续整理」）／已归档（去点「恢复到试卷列表」）。
- **升级装不上的问题修好了**：老师的题库里躺着 **38 条坏引用**（指向早被删掉的任务的标签建议）。
  升级时软件要给任务表加字段，SQLite 重建整张表收尾会跑一次整库外键校验 —— 撞上这 38 条
  直接报错，**升级卡死在这一步，软件装不上**。现在升级时先把坏引用断开：**建议本身一条不删**，
  老师看到的「生成失败」记录原样留着。
- **这一版带上了那套性能改动**（上一个会话做完、交付了报告就停下，一直没提交）：
  试卷详情传输量 **2,880 KB → 400 KB**，服务器组装这份卷子 **约 2.4 秒 → 约 1.8 秒**。
  具体是：开压缩（以前一个字节都没压）、静态文件给缓存和指纹、列表轮询 15 秒 → 60 秒
  （窗口在后台时停掉）、启动时后台预热、SQLite 页缓存和内存映射调大。
  不带上就会倒退 —— 老师本机跑的已经是加速版，装不带这套的版本等于换回慢版。
- 真机验在老师真题库的一份副本上做，老师的真库一个字没动。两个问题都真机跑过：
  卡顿用真实浏览器量了长任务；「调整范围」在副本上先把卷子状态改成「AI 读题中」，
  复现出和微信群里一模一样的坏样子，改完再验正常状态没有退化。
- 这一版加了 **15 条「改坏了就废」的验收检查，全部被挡住**；写这批检查时当场暴露两处真问题
  并已修好：一处是屏外卡片的宽度兜底没被盯住（检查形同虚设），一处是题卡按钮的话术没被盯住
  （工作区用的是旧拷贝，新检查没同步过去）。

## 1.26.34

**这一版把软件交给 AI 助手用；但改题面这件事，最后还是老师说了算**

老师的原话：「下一步的建议就是将这个软件可以由 ai agent 控制。你有什么建议」

- **助手能领活了**：一道活连着到期时间一起领走（30 分钟）。助手中途没了（断网、崩了、
  关掉了），这道活自己回到池子里，别的助手能接着领；别人还占着、租约没到的活抢不走。
  干不完的可以主动交回池子。
- **助手改「已经入库」的题，改不动**：直接改会把老师打过的勾弄没，还看不出是谁改的。
  所以助手的改法先交成**提案** —— **题面一个字不动**，等老师在题库页点「采纳」。
  采纳后题卡改成助手提议的样子，卡上留一条「助手 X 改了题面，请对照原卷核对后再通过」，
  并回到「待核对」；老师对照原卷点「通过」，题库才更新。**不自动通过、不自动入库。**
- **不采纳也要记下来**：同一个助手再提一模一样的改法，会被直接拒掉，并把老师的理由带上；助手随时能问「刚才那条被否了吗」。
- **选项按整体算**：助手只改 A，意思是「A 改了、其余照旧」，不会把 B、C、D 抹掉。
- 这一版加了 19 条「改坏了就废」的验收检查，全部被挡住；写这批检查时当场发现并修好了上面那两处。
- **题库页里多了一块「助手工作台」**（不是新页面）：一屏看到待核对几条（题面改动、标签、
  答案各多少）、谁在干活、采纳多少次、不采纳多少次。老师就在那块里点「采纳」或「不采纳」。
- **助手能问「老师此刻在哪」**：老师正在看哪道题、有没有没保存的改动，助手据此绕开那几道题。
- **没给助手开的权限**：删除题卡、撤回入库、改标签目录、无人值守自动通过并入库。
- 还没入库的题照旧走原来的改字流程 —— 那是导入流程，老师本来就要逐题核对原卷。
- 助手自己写出来的改动，仍然要老师说「就是这样」才算数。

- 真机验在老师真题库的一份副本上做（10 卷、858 题、870 个入库版本），老师的真库一个字没动。
## 1.26.33

**识读读不出字时，说清是哪一种情况；整块手写的题能自动誊录**

老师的原话：「识别不出来题目之后，给他一个反馈……这是手写题啊，这是照片题啊，是吧？」
「还不还不会影响印刷题目的识别，因为印刷题目有时候会混杂着大量的手写，
如果他真的能把手写看出来，那题目基本上就没法看了。」

- **原来只有一句「识读未返回有效正文」**：只说了事实，没说老师下一步该干什么
  ——自己写下来？范围框偏了？这道题本来就不该用看图识读？老师只能自己猜。
- **现在先问清楚**：只在「这次一个字都没读出来」时，多问一句
  「这块范围里到底有没有印刷出来的内容？」
  - 有印刷内容 → 「多半是范围框偏了或图太糊。点「调整范围」框准一点，
    再点「AI 识读这题」重读一次。」
  - 一个字印刷都没有（整块手写、板书、照片）→ **改成誊录它**：
    识读把手写内容誊成文字当题面，并挂一条「这道题是手写的，文字是识读誊录的，
    请对照原图核对」。誊不出来就明说：「是手写题或照片题，识读誊不出字，
    请点「改字」对照原图把题干写下来 —— 这张图里的图形程序已经认好了，可以直接用。」
  - 判不出来 → 两种可能都写上，让老师对着原图看一眼再决定。
- **印刷题一个字都没动**：誊录提示词没改，印刷题的识别流程、调用次数、结果全不变；
  「有没有印刷内容」这一问只在读出白卷时才问。判据和程序里早就有的
  「这张插图是不是整幅手写」那道闸门同一把尺子：只要有一个印刷元素就算有 ——
  印刷题里混着学生手写批注时，誊录仍然只取印刷体。
- **顺带修好「识读卡在正在识读出不来」**：写结果被数据库锁挡住时重试，
  重试不行就先把题卡放出来；程序重启后把半途停下的题放出来并写明原因。
- 本机真数据里那道白板题（库里唯一一道原图题）已按新流程走过一遍，
  组卷导出的 PDF 上题干规范、配图正确。

**另外：框选识读改成快捷键 C，读到的字直接进剪贴板**

老师的原话：「算了算了，不要放到更多里面。你搞个快捷键吧……我只需要我在任何一个界面，
我都可以实现这样的一个操作。」

- **「更多」里少了两个按钮**：「查看识读记录」和「框选识读（纠错）」都撤了；
  「修改题目来源」和「让 AI 重读这题」留着。识读记录现在只在
  「其他读法还有不同内容」那块里展开 —— 那才是它有用的时候。
- **多了一个快捷键 C**：审核页、放大对照页、改字的时候、题库页都能按。
  按一下打开原卷，框一块，AI 把框里看到的字都读出来（印刷的和手写的都认），
  读完**自动复制到剪贴板**，可以立刻粘到 Word、微信、别的软件里。
  题卡一个字都不会改 —— 这一路只抄字，不填题。
- **不让自动复制时也有退路**：题卡上留一个「复制到剪贴板」按钮，
  老师自己按一下就行（浏览器只在鼠标点击里才肯复制）。
- **和印刷题的识读是两条路**：印刷题怎么读一个字都没变，还是只誊印刷体，
  混在里面的手写批注照样忽略 —— 只有「框里抄字」这一条新路才连手写一起认。
- 题库里按 C 会带着当前选中这道题跳到录入终审、直接打开原卷画布
  （题库那边没有画布，框不了）。

## 1.26.32

**导出失败会说人话，不再只剩一句「请稍后重试」**

老师转述的用户反馈：「他 Word 显示『Word 未能导出，请稍后重试』」。

- **那句话不是后台给的结论，是网页上的兜底话。** 后台回了一个「不是成功」、
  正文又不是带错误说明的 JSON 时，前端只能这么说。导出这条路上**已知的失败全都带原因**
  （配图损坏、浏览器排不了版、选题太多、题目被撤回……），所以那个用户碰到的是
  **没被接住的意外错**。
- **后果被放大了两层**：一是网页上只说「请稍后重试」—— 原因若是永久性的，
  重试一万次也没用；二是**日志里连堆栈都没有**（程序只把「core」这个 logger 接到输出上，
  Django 自己那个「这次请求炸了」的 logger 没人接，8.6 MB 日志里一条堆栈都没有），
  事后连「到底为什么失败」都查不出来。
- **这一版**：Word 和 PDF 导出撞上意外错时，回一句能转述的话 + 一个查得到的诊断号
  （本机诊断号 EX-…），并把堆栈记进日志；Django 的报错 logger 接上输出；
  前端最后那道兜底不再叫「请稍后重试」，改成说清「后台没给出原因」，
  并请用户把出问题的题目和时间告诉开发者。
- **导出本身没坏**：本机真数据真点「导出 Word」，5 道题 2 秒导完，后台回 200，零报错；
  196 张入库配图一张不缺。三条改回老样子的变异全被挡住。

## 1.26.31

**拆题这个按钮删了；合题改成把两段文字接成一道**

老师的原话：「这个拆题我觉得也没有什么价值，我说实话真的拆题没有价值，然后合题的话也没有价值。合题合题的话有价值，因为如果它在两个页上的话，那我拉两个框可以把它合在一块儿，这个有价值。但是拆题真的没有价值，因为拆题的话完全可以删掉，删掉之后呢，我重新拉两个框不就完了。」

**一、拆题的入口删掉。** 查了一下，拆题这个功能从上线到现在**一次都没被用过**（操作历史里只有补题、调范围、改题号三类）。而且它实际做的事就是「删掉旧题 + 生成新题」：拆出来的新题是空白的原图题，题干、答案、解析、标签、已入库版本一样都不继承，识读还得重新跑一遍。老师自己说的没错 —— 删掉重拉两个框更快，回收站里也留得住历史，功能上它并不比「删题 + 补两题」多做什么。现在面板上只剩「补一题」「修改题号」「合题」三个。

**二、合题把两段文字接起来，不再是空壳题。** 以前合题只合并原卷范围，出来的是一张空白原图题，两道题读出来的字全丢了还得重读。现在：

- **题干、答案、解析都接起来**（中间空一行）；题源取第一道题的；两边的配图都带到新题上。
- **选择题不让合**。两道题都有选项时，合并后 A、B、C、D 会撞在一起 —— 那是「一道选择题被切开了」，该用「调整范围」把两半框回去，不是合题。**题型不一样的也不让合**（合出来的题会一个型、另一段字）。在选的时候就说清，不让你走到保存才被拒。
- **合出来的题是「请看一眼」**。文字是两段接起来的，没人核对过，标成待核对；对照原卷看完再打勾入库。
- 确认前能看到**合出来的文字长什么样**，不是盲合。

**顺带**：合题和补题现在都在面板主操作上，不用再翻「更多操作」。

## 1.26.30

**带出处的题不再被误报成「卡上可能是另一道题」**

老师的原话：「这个bug修复一下，它不是没识别出来，它是把那句话它转成题源了。」

截图里那张卡（《5年高考3年模拟 A版 数学》能力拔高练第 3 题）挂着一条黄条：

> 这张卡题号那一行印着「届江苏盐城射阳中学开…」，但识读出来的内容里认不出这句话，卡上可能是另一道题

可卡上明明写着「题源 2025届江苏盐城射阳中学开学考，6」，题干是「函数 f(x)=1+lnx 与 g(x)=e^x-1 图象的公切线的纵截距为」——**题读对了，那句话也认出来了**。它只是被拆进了「题源」字段。

**根因：判据取样取错了地方。** 这条判据是防「切题范围罩到下一节正文，识读把正文读成题干」的，样本取的是「题号那一行里最长的一段汉字」。教辅在题前印出处「(2025届江苏盐城射阳中学开学考,6)」，这一句比题干还长，于是每次取样都取到出处。而出处早被单独拆进「题源」字段了，压根不在题干里 —— 拿它去题干里找字，当然找不着。

**真库实测**：857 张卡里挂了这句的有 10 张，**9 张是这么误报的**（#1085~#1099，全是同一份卷子）；剩下 1 张（#1100）是真问题 —— 锚点那行印的是第 7 题，卡上装的是第 1 题。

**修法**：取样前先把出处剔掉。出处认两处：卡片上的「题源」字段，和印刷行开头括号里那一段（两者可能对不上，谁认得出算谁的）。剔掉之后样本落在真正的题干上。

**判据一点没削弱**：卡上真是另一道题时照报 —— #1100 锚在第 7 题、卡上装的是第 1 题，样本照样认不出来，旗标留着；而且报出来的字从出处换成了真正的题干（「的图象分别交于…」），比原来准。

**顺带补上撤销**：「重算旗标」这一步以前只加不减。现在会按新判据重算，之前按老判据挂上去的 9 张误报旗标会被撤掉，卡恢复成绿的 —— 内容一个字没动，它本来就没问题。

撤销的口径跟「加旗标」那边有意分开：人工**改过字**、**已通过**的卡不动（那是人对这张卡的结论），但人工确认过「这题确实没图」的不挡着 —— 那是另一件事，不能因为它让误报永远撤不掉。#1089 就是这么卡住的：凌晨人工确认了无图，同一条误报就再也没人撤得掉。撤旗标不动他那个确认。

## 1.26.29

**切题时不再让老师替程序选题组；题组名改成「第 3 页 · 第 3 组」**

老师的原话：「我既然在这一页我改题目，我肯定是改了这个题组的题啊。我不理解它为什么会有这个选项，而且它默认还不是我改的这这些题的题组，它可能会切换到其他其他题组里面去。」

查出来确实有两个毛病，叠在一起。

**一、默认题组取的是「第一个组」，跟老师所在的页毫无关系。** 补一题时，程序在没有选中题的情况下直接拿资料里的第一个题组当默认值。一份资料有多个题组时（老师那份教材切出了六组），老师人在第 3 页补题，题目却被塞进第 1 页的组里。改一个下拉框默认值就把题放错了地方，这是最不该出错的地方。

现在改成：**按当前页推导**。这一页属于哪个题组，新题就归哪个；一页横跨两个组时，看**原卷上这段题号在哪个组**——原卷第 43–54 题在一个组、第 55 题之后在另一个组，那么补在第 3 页的题就该跟着第 55 题之后那个组。（题卡上显示的题号是每个组各自从 1 重新数过的，跨组没法比大小，只能看原卷的题号段。）只有当这一页真的同时属于两个组、必须由人来定的时候，才让老师选一次。

**二、改题时这个下拉框是锁死的，却还占着一行。** 题组对已有题不会变，锁死就等于摆设。现在改题、拆题、合题都不再显示这一行。

**三、题组名以前直接甩文件名。** 那份教材被当成了试卷，六个组的名字全是「IMG20261025105610 等 3 张照片」「…（2）」到「…（6）」，下拉框窄到只显示得下「IMG2026102510561」，几个组长得一模一样，根本分不出哪个是哪个。教材的章节名（"第三章 · 习题"）老师认得出来，保留；试卷改用位置标签「第 3 页 · 第 3 组」，一眼就知道管的是原卷哪一块。

另外清掉了那份资料里两个空题组：一个从建立起就没有一道题，另一个的题号区间写着 48–42（首尾反了）。空组只会在下拉框里添乱，留着没用。

## 1.26.28

**给这个项目装上一套「专业造软件」的环境 —— 以后改代码有门禁守着，发版一条命令**

这一版没有新功能，是把「怎么改、怎么验、怎么发」这件事做专业。

- **一条命令装好开发环境**：`.\\dev.ps1 setup` 建虚拟环境、装依赖、装工具；
  `.\\dev.ps1 check` 跑规范 + 类型 + 三组测试。不用再靠记性拼命令。
- **四道门禁，每次提交都自动跑**（GitHub Actions）：
  ruff（写错的、写漏的）、ruff format（排版统一）、mypy（类型、会不会拿 None 直接用）、
  eslint（前端：没定义就用、声明了没用、循环里的坑）。
- **发版不用再手动一步步来**：改版本号 → 打 `v*` 标签 → 推上去，
  CI 自动打包、审计、建 Release、传附件。标签和 `version.py` 对不上会直接停手。
- **门禁真抓出了两个问题**：
  一是「去右边面板核对」这个按钮点了没反应 —— 代码里引用了一个根本不存在的变量；
  二是表格导出里有一段闭包抓着循环变量（当时恰好用对，以后挪一下就会静默出错）。
- **清掉了没人用的死代码**：一个旧流程留下的函数、几个只写不读的变量、几处重复的键。
- **顺带修了一个会悄悄丢东西的问题**：1.26.27 放开了「标签不再按类型分家」，
  可编辑标签时那个「上级标签」下拉还按类型筛 —— 改个名字一保存，
  那条跨类型的上下级关系就被抹掉了，界面上一点提示都没有。
  现在上级下拉不再按类型筛，和标签管理页那套规矩统一；同名的两颗标签把类型标出来；
  自己的后代（跨类型的也算）不再能当成上级 —— 那会成环。
- **统一了 Python 的代码格式**（358 个文件）：排版按 ruff 的标准走，
  代码行宽定 120（跟原来的习惯一致），也保住了「一行放一串键值」的写法。
- **类型检查先从干净的模块做起**：33 个模块已经进类型门禁；
  另外 32 个模块还没写类型标注，mypy 挑出的 264 条逐条记在
  [类型检查待办](docs/类型检查待办.md) 里 —— 其中不少是「这里可能是 None，
  却直接拿去比较或下标了」，那是真能崩的。
- 写了两份新文档：[开发手册](CONTRIBUTING.md) 和
  [开发环境详解](docs/开发环境.md)（每个工具干什么、为什么这么配、常见坑）。

## 1.26.27

**标签不再按类型分家：知识点和解题方法可以合并、可以挂在一起、可以并列**

- 老师原话：「知识点标签儿和什么各种各样标签儿之间啊，他没法就好像给强行区分开来了。
  那我觉得其实没必要，他们都是标签儿而已，你没必要给他区分开。我今天啊我拿两个标签儿，
  想给他合并啊，想给他并列来着，结果他给我说什么一个是知识点标签儿，一个是解题方法。」
- **合并放开**：以前只让同类型的合并（跨类型的那颗根本不出现在「保留哪一颗」的下拉里）。
  现在别类的标签也能选；合并后类型跟着「保留的那颗」走。
- **挂靠、并列放开**：拖一颗知识点标签到一颗解题方法标签上，以前弹一句
  「知识点和解题方法是两类，不能相互挂靠」；现在照常弹「两颗标签怎么排？」，选哪个都行。
- **后台那道类型关卡也拆了**（以前前后端各拦一次）。
- **跨类型的子标签在目录和文件夹树里看得见**，名字后头标出它是哪一类 ——
  以前按类型过滤，那颗会「消失」，等于白挂。
- **有一件事会跟着变，先说清楚**：知识点是整题，解题方法可以只对某几小问。
  知识点合成到解题方法上时，那个方法在这道题上会变成**整题**。合并前的确认框里会写明。
- 「相关方法」那条关系不变：还是知识点指向解题方法，它不参与上下级。

## 1.26.26

**「本机自动备份」这一块的话说短了**

- 老师原话：「这个地方介绍的太麻烦，简洁点，就是备份两次就可以了」。
- 现在标题下就一句：**每天自动打一份备份，只留最近两份。放在本机，不联网、不上传。**
- 底下那行只报眼下的情况：**一共 2 份，占 174.0 MB。旧的自动删掉。**
  （以前「留几份、占多少、放在哪」在同一段里说了三遍。）
- 开关旁边那句也压短了：「救的是『题库自己坏了』：软件出毛病、磁盘写坏时能救回来。
  误删的题找回收站，原卷在你自己的硬盘上。」
- **顺带修掉两处对不上的话**：
  一是把开关打开后那行一直写死着「留最近 10 份」，实际是两份 —— 现在按后台给的真实份数说；
  二是「（今天和昨天）」—— 手动打过一次备份，留着的两份就都是今天的；隔几天没开软件，
  两份比昨天还旧。写死那句话就是承诺兑现不了的事，去掉了。

## 1.26.25

**试题篮里的和导出的 PDF 对不上了 —— 现在改到一模一样**

- **差的是每个大题前面那一行**：屏幕上组卷预览写的是「二、填空题」，
  导出的 PDF 写的是原卷那一整行「二、填空题：本题共 4 小题，每小题 5 分，共 20 分」。
  题目内容、题号两边都一样，就差这一行。
- **原卷那一行不再印**：它带着**原卷**的题数、分值和题号范围
  （「第 17 题~第 21 题为必考题」）。组出来的卷子题数是你自己挑的、题号从 1 重排，
  那一行对不上 —— 印出来学生会以为卷子漏了题。现在屏幕和导出的文件都印题型名。
- **教材那种短章节名照旧印**：「习题 3.1」「练习」说的是这些题出自哪一节，
  对新卷子依然成立，没有一起丢。
- **规则只有一处**：屏幕上和导出的文件用同一个定义，不再各写一遍
  （以前改了一边、另一边没跟上，这种事真出过）。
- 顺带修掉一个真问题：PDF 排版那个页面跑的就是预览的真代码，
  以前少加载一个模块，导出会直接失败。

## 1.26.24

**把一颗标签拖到另一颗上面时，多了一个「并列」的选择**

- **拖完不再直接挂上去**：以前捏住一颗标签放到另一颗上面，松手就直接变成它的子标签，
  老师没有选择的余地。现在松手以后弹出一张小卡片，问一句「这两颗标签怎么排？」，
  两个排法都摆在上面，选一个才动目录；不选就什么都不改。
- **两个排法都写清了对谁做**：
  「让「不会」成为「特殊语法」的子标签」——被拖的那颗收到目标里面；
  「让「不会」和「特殊语法」并列（同一个上级）」——两颗挂到同一个上级下面；
  目标自己就在最外层时，写「都留在最外层」。
- **会动到原来那个上级，就先说清楚**：卡片上直接写
  「「不会」现在挂在「某处」下面，选这个就改挂」。
- **做不到的排法，灰掉并且写明为什么灰**：已经是子标签、已经是同一个上级、
  上级和下级之间怎么排都会成环 —— 每一条都在卡片上写一句人话，
  不是只有鼠标放上去时才看得见。
- **顺手补上一个漏网的环**：以前把「上级」拖到「下级」身上，前端没拦，
  要靠后台报错才没成环；现在两个方向都拦住了。
- 后台没改：并列走的是目录里本来就有的「整体替换上级」，操作记录里能撤销。

## 1.26.23

**备份恢复之后图片没了 —— 修好了，而且以后再恢复一次是安全的**

- **原卷文件真的回到硬盘上了**：以前还原文件是「按卷子的编号去包里找前缀」，
  而包里用的是带横杠的编号、硬盘上用的是连写的，前缀对不上，**一个文件都回不来**；
  清单和数据库的编号又对不上，卷子的原卷路径被写成空的 —— 原卷预览当场坏掉，
  审核页只剩一个白框。现在改成**包里怎么写就按同一个相对路径放回去**；
  卷子或入库快照换了新编号时，目录名跟着换。
- **题库里的小图（入库题的裁片）也进备份包了**：以前打包时把整个题库图目录跳过了，
  恢复之后小图再也回不来。现在包里带上它，恢复时按本机的入库编号落位。
- **清单不再只看库里那个绝对路径**：库是从别的电脑恢复来的、或者数据文件夹挪过家时，
  库里存的是别人的路径，反推就推不出来、清单里的文件记录整条空掉。
  现在改成**文件名取自库里、位置按本机这套卷自己的文件夹去找**。
- **以前被写空的原卷路径，这次给你指回去**：本机已有的卷子如果原卷路径是空的，
  恢复时顺手补上，文件也确实在那儿。
- **审核页多一道退路**：原卷预览打不开时，再退到「现场重裁这道题里的图」，
  至少还能看到图，不至于只剩一个白框。
- **撤销会把放回硬盘上的原卷文件一起带走**（以前用的编号写法不对，文件会留在盘上）。
- **自动备份只留最近 2 份（今天和昨天）**：一份 84 MB，十份就是 840 MB；
  备份包大小跟着题库走，题库再大十倍，十份就十倍，硬盘会被这些包撑满。
  两份就封住了；空间检查按「新包 + 已经留着的旧包」一起算，磁盘真不够时它自己停下来。

## 1.26.22

**自动备份加了开关，并说清楚它到底救什么**

- 卡片里新增开关「每天自动打一份备份」：用不上就关掉，不再自动占磁盘；
  关掉后「现在备份一次」照旧能用。开关只在「数据备份与迁移」里出现一次。
- 卡片里用一句人话说清它的边界：**救「题库自己坏了」**（软件出 bug、迁移出错、
  磁盘写坏 —— 上周磁盘满那次就差点写坏库）；**不救**误删（有回收站）、
  不救原卷（在老师自己硬盘上）、不救硬盘坏掉（包在同一块盘上）。

## 1.26.21

**自动备份改成每天一份，卡片改成人话**

- **每天打一份、留 10 份**（间隔从 7 天改成 1 天）：占的磁盘一样（十份约 840 MB），
  拿到的却是最近十天而不是最近十周 —— 真正会用到的是「我昨天弄错了」。
- 卡片里不再摆程序里的文件名，改成「今天 10月24日 02:11　84.0 MB」（文件名挪进提示），
  并说明一共几份、共占多少磁盘、最多留几份。

## 1.26.20

**备份写到一半坏了不留残骸（1.26.19 之后又发现的一个问题）**

- **备份先写临时文件、写成了才改名**：打完并自己打开验过（清单在、题库在）才算数；
  中途失败的半成品当场删掉 —— 1.26.19 之后在真机上留下过一个 16.9 GB 的坏包，
  程序打不开还白占磁盘。
- **同一时刻只准一份备份**：界面「现在就打」和后台每周那次撞上时会被挡住
  （「已经有一次备份在做了，等它打完再试」），旧锁自动过期。
- 1.26.17 / 1.26.18 / 1.26.19 都可能留下坏包，**请直接装 1.26.20**。

## 1.26.19

**修掉自动备份把磁盘塞满的毛病（1.26.17 那个功能自己的错）**

- **备份包绝不再包含备份包**（`SKIP_DIRECTORIES` 加上 `backups`/`imports`）：
  以前新打的备份把旧备份也装了进去，越滚越大 —— 实测写出过一个 63 GB 的包，
  把 C 盘塞满，题库页全部 500（`database or disk is full`）。删掉坏包后立刻恢复，
  8 套卷子一道没少。
- **磁盘不够就不备份**：打一份要整库的大小，盘不够直接跳过并说明原因；
  旧备份先腾地方再打新的；失败日志不重复刷。
- 1.26.17 / 1.26.18 都有这个毛病，**另一台电脑请直接升到 1.26.19**。

## 1.26.18

**修掉老师反馈的两处界面毛病**

- **「删除密钥」压在「测试连接」上**：1.26.15 的一行式排版把删除按钮绝对定位在卡片
  左下角，正好压住测试连接那一行。只有存过密钥的账号才看得见（没存密钥时按钮不
  出现），所以平时发现不了。改回正常排在右下角。
- **同一句"配图没在原卷目录里"连着出现两遍**：一道题缺两张配图时会连着出现两句一模一样
  的话。现在说清是哪一张（题干配图／第 2 张题干配图／选项 B 的配图），原话不变。

## 1.26.17

**备份区补上两件一直缺着的事**

- **每周自动备份**：软件自己打一份，放到 `%LOCALAPPDATA%\QuestionBankCard\data\backups\`，
  旧的只留最近 10 份。工作者每五分钟看一眼，离上次备份过了 7 天就打一份；单独一个
  后台线程，不挡处理试卷，也不联网不上传。设置里还能「现在备份一次」。
- **从某一次备份恢复**：每一份自动备份后面有「从这一份恢复」，先说清这份里有什么，
  再走和上传备份包一样的合并流程（只增不减，本机原有的题一道不删，可以撤销）。
  **没有"删掉现有题库再还原"** —— 一份坏备份就能抹掉一年的活儿。

顺带：备份列表和合并记录只在本机能看；「从这一份恢复」只认自动备份目录里自己起的
名字，别的路径一律拒绝。

## 1.26.16

**设置页整体规划，第一轮动工**

规划写在 [docs/设置界面规划.md](docs/设置界面规划.md)。这一版先做两件事：

- **五个区统一成一种视觉语言**：卡片圆角 14、淡边、极淡投影，标题与说明统一字号；
  页面元素只用开关行、键值行、按钮行、说明行四种，五区通用。
- **每个区开头一句引导**：页头按区换（API 配置／显示与导出／数据备份与迁移／帮助／关于），
  不再是题库页那句"核对题目与正式题库共用"。备份区自己那句重复的话删掉。

另外：导入记录的时间写成人话（"今天 10 月 23 日 05:28"／"3 天前 · 10 月 20 日 09:00"），
不再显示机器时间戳。

一个 id 都没改，五区的开关、按钮、折叠区行为一个字没动。

## 1.26.15

**API 配置这一页重新排了一遍**

老师说这页"不好看"。数出来的真问题：同一信息说了四遍（"共保存 0 个密钥"／"已保存 0 个"／
"未存密钥"／"暂无已保存密钥"）、步骤编号像贴纸、四张服务商卡片长得一模一样、大半篇幅
是重复输入框和灰色小字。

改法：

- **顶上先说"配到哪一步了"**：三步各一颗点，配好的那步是绿的；第三步的状态由答题面板
  自己报上来；
- **服务商卡片一行式**：左边"是哪家、什么状态"，右边"要填什么"，标签和输入框挨着；
- **去掉重复**：空列表不再塞"暂无已保存密钥"，总数和说明合成一行，步骤编号改成贴着
  标题的圆角徽章，勾选行像可点的卡片。

一个 id 都没改，密钥的保存/加密/查看/删除/测试连接一个字没动；弹窗里那份配置用同一套
样式（那里吸底的保存栏保持原样）。重新排版在单独一个 `frontend/api-redesign.css`，
删掉一行 `<link>` 就退回原样。页面从 2631px 缩到 2435px。

## 1.26.14

**测试连接跟着每一家自己的卡片走**

1.26.13 的测试按钮摆在勾选行下面，是个"不知道说的是谁"的按钮。现在：

- 看图读题：魔搭、MiniMax、硅基流动**每家的卡片里各有一个测试按钮**，测的就是眼前
  这家，结果留在自己卡片里，不串；
- 生成标签和答案：「连接测试」搬进当前这家的卡片（DeepSeek 的卡片里就是 DeepSeek
  的测试），不再单独一张卡片飘在下面。

抄 Chatbox（Check 在服务商自己那页）、LobeHub（检查在服务商卡片里）、Cherry Studio
（检测在对应服务商名下）——三家都是这么摆的。MinerU 仍然没有测试按钮（官网没有公开
的 Token 验证接口），卡片里写清楚了。

## 1.26.13

**看图读题这一段也有测试连接了**

之前只有「标签与答案」有测试按钮：读题这边填了密钥，只能等真读一份资料才知道能不能用。
现在勾选行下面有「测试连接」：测勾中的那一家，发一张软件自己画的合成图（白底两个
黑点）问模型几个点 —— 不发老师的试卷、不带题库内容，用的是已保存的密钥，每测一次
要重新勾一次同意。密钥没通过、额度用完、服务商拒绝、有回应但没数对点（模型看不懂
图片）、连不上，各有对应的说法。MinerU 没有这一项（官网没有公开的 Token 验证接口）。

顺带修：「模型名称」标签在窄栏里被挤成两行。

## 1.26.12

**保存按钮的位置，和模型名怎么填**

- 「保存密钥」改名**「保存读题密钥」** —— 平铺之后它夹在两段内容中间，还摆成一条横贯
  整页的工具条，看着像整页的保存，其实只管读题这一段。现在改成一行普通操作。
- **模型名从折叠区搬出来，跟着它那一家的卡片走**：读题侧勾了哪家的看图服务，那家卡片
  下面就有它的模型输入框；答题侧紧跟着勾选行。输入框**已经填好这家的默认模型名**，
  想换就照着服务商后台里的名字改，不改就用默认。折叠区里只剩 API 地址和"支持图片 /
  数学思考"这些少碰的。

## 1.26.11

**按调研结论补的两件事**

派子代理查了 Cherry Studio、Chatbox、LobeHub、NextChat、kaogong-shuati（考公题库）、
jikao-project（成考助手）和你那个高中数学题库怎么摆 API 配置，抄两条：

- **每家服务商自己身上写明"存没存密钥"**（"已存 1 把 / 未存密钥"）—— 不用一家一家点开
  才知道该配哪家。抄 kaogong-shuati 的"已启用/未启用"徽标和 Chatbox 的绿点。
- **测试连接失败时给一张能照着做的排查清单**（复制是否完整/有无空格、余额、服务商是否
  选对、是否过期）—— 原来的真实报错照旧给，清单加在后面。抄 Chatbox 的失败文案。

调研提的"标签和答案分两家"**不做**：那个项目分家是因为识图必须多模态、文字任务用纯
文本模型；题有据已经是「看图读题」一家、「生成标签和答案」一家了，标签和答案都是纯
文本，再拆只会多一个下拉框。

## 1.26.10

**审计查出的两个真回归，修了**

1.26.9 把 API 配置平铺到设置页之后，请了四个子代理去查别的题库怎么摆 API 配置，
同时把我们自己的代码审了一遍 —— 审出两个我自己引入的回归：

- **离开设置页时刚填的密钥会悄悄消失**：平铺之后这一页就是配置的所在地，但离开守卫
  独独漏了新填的读题密钥（弹窗路径和原生卸载都查了）。现在会问一次。
- **弹窗里的「取消」按钮点了没反应**：整份配置抽成可搬动的块之后，它从弹窗里搬
  出去成了兄弟节点，加载期求值的 `dialog [data-close]` 匹配不到，那个按钮从来没被
  绑上监听器。现在显式接线。

顺带修掉：弹窗关掉后设置页的配置整块消失、旧书签首屏不滚到答案区、勾选行"勾了又
弹回去"、勾选行忙闲不分、"共保存 N 个密钥"平铺时看不见、临时弹窗清空刚填的密钥；
仓库里 8 个浏览器 QA 脚本改成新界面。

新增 `test_credential_inline_move.js`：钉住"整份配置只有一份"、"没保存的密钥离开时
被拦下"、"取消按钮点得动"、"列表没到不让勾"。

## 1.26.9

**API 配置不再收起来 —— 一页平铺，勾选厂家**

原来：设置 → API 配置 只是一行说明 + 一个「配置 API」按钮；点开是弹窗；弹窗里还分
「切题与读题」「标签与答案」两个标签页；每家服务又是一个下拉框，选完才知道选了谁、
密钥存没存。

现在：

- 整份配置**直接摆在设置页上**，没有那个按钮，也没有标签页 —— 云端切题、看图读题、
  生成标签和答案三段连在一起；
- 厂家改成**一排勾选**：谁在用、谁有密钥，一眼看得见（看图读题一家、生成标签和答案
  一家）；
- 整份配置只有一份（同一个 DOM）：从题库或答案编辑器打开时把它搬回弹窗，密钥和
  未保存的改动跟着走，不会出现两处各填一半；
- 旧书签 /settings#ai、#api 不再另开窗口，改为滚到"标签与答案"那一段。

## 1.26.8

**连接测试那块，逻辑重做一遍**

「同意发起一次 API 测试」原来单独占一行，长得和上面那些功能开关一模一样 —— 老师
当成又一个开关勾了，测完它又自己弹回去，看着像出 bug。按钮为什么灰着也不说
（还没保存？还没填密钥？没勾同意？），状态还藏在上面另一张卡里。

现在：勾选框紧挨着按钮、样式和功能开关分开、写明是"这一次"；卡片有自己的徽标
（还没测过 / 测试中 / 已测通）和一行提示（下一步做什么：先填好并保存 / 先点
「保存设置」/ 已经测通）。徽标只说测试的状态，服务本身的状态仍在上面那张卡，
不重复。

## 1.26.7

**教材目录照着课本自己写；两个在设置页和题库里卡住老师的地方**

**⓪ 教材目录可以照着课本自己写了**
来自交流群的反馈：「目录能不能自己根据教材目录来编写，现在根据标签模板生成的目录感觉还是
不够细，也不太自由」「那个教材目录怎么设置，我没有搞懂」。
题库左栏的「教材目录」就是标签的层级树，以前只能整套套模板、或一个个建标签 —— 想按课本
的目录来，得手工敲几十上百个。现在面板标题下面多一个「＋ 按课本目录新建」：把课本目录
**贴进来**，实时看到解析出来的树，确认了再点「建好这份目录」，一次建好整棵。认得
「第一章」「1.1」「（一）」「一、」和缩进；页码行不算目录；已有的同名目录直接接上不重复
建；建完可以撤销。

**① 点「测试连接」一律报"设置状态读取不完整"**
设置页拿同一把尺子校验每个答复（少一个字段就说"读取不完整"）。「测试连接」和
「共用读题密钥」的答复**少了 `backlog`**（"还差几道"那个数字）—— 读取和保存都有，
就这两个没有。于是点一下「测试连接」，**不管连接通不通一律报"读取不完整"**，
密钥能不能用根本看不出来。现在这两个接口和「读取设置」返回完全一样的形状，并加了
一条测试：设置页读的每个答复，形状必须一致。

**② 「AI 标签记录」弹出 "Unexpected token '<' ... is not valid JSON"**
接口在**这道题属于某个题组**时崩了 —— 也就是书里的题（每章一个题组）。题组的字段
叫 `title`，代码写成了 `.name` → 500 → 生产环境返回 HTML 错误页 → 前端一解析就是那句
英文。现在改用 `title`，并加了测试：题组里的题要能读出记录，答复必须是 JSON。

## 1.26.6

**点「测试连接」一律报"设置状态读取不完整"**

设置页拿同一把尺子校验每个答复（少一个字段就说"读取不完整"）。「测试连接」和
「共用读题密钥」这两个接口的答复**少了 `backlog`**（题库里"还差几道"那个数字）——
读取和保存都有，就这两个没有。

于是点一下「测试连接」，**不管连接通不通，一律报"设置状态读取不完整"**，密钥能不能用
根本看不出来。

现在那两个接口和「读取设置」返回**完全一样的形状**；另加一条自动测试：设置页读的
每一个答复，形状必须一致。

## 1.26.5

**去重：重复的卷怎么认，重复的题怎么认**

**重复的试卷**：认的是原文件内容的 sha256（不是文件名 —— 改了名照样认得出）。本机留着
好几份一样的（重录过）时挑得**确定**：先排除归档的（归档的那份老师看不见，题并进去
等于藏起来），剩下里挑题最多的；全都归档了就另建一份看得见的。**卷子自己的编号也要
重新给** —— 本机可能已经有同一个编号了，照抄会撞车。

**重复的题目**（这一版最要紧的）：原来的认法是 (卷, 题号) —— **错的**：一本书每章都从
第 1 题开始编，第一章的第 1 题就被拿去和第二章的第 1 题配对，题干一对不上 → 判成
"题号一样但内容不同" → 又搬一遍。真机上量到：同一本书合并两次，**712 道题被当成冲突
又搬了一遍**。

现在认题是 **(卷, 题组, 题号)**，再拿**题干**核一遍 —— 题干才是硬证据，题号只是显示
用的。验证：第一次合并搬 898 道题，**第二次、第三次一道都不动**。

**顺带修掉一个从来没生效过的兜底**：插一行时"这个编号已经有了就跳过"捕的是
`sqlite3.IntegrityError`，Django 抛的却是 `django.db.utils.IntegrityError` —— 这条兜底
一直是死的：同一个包合并两次就会当场失败。

## 1.26.4

**真合并报错了：外键断了**

在另一台电脑上合并备份时，预览好好的，一点「合并进来」就报
`FOREIGN KEY constraint failed`。

原因：题目不光是"一张卡"，它外面还挂着**题组**（一、二、三 大题这些"题号作用域"）、
**删除批次**（一次"删掉这几道题"的动作）、**题上贴的标签**、**标签属于哪个目录**。
原来的合并只搬卷子、题、快照、解析、标签 —— 这几样没搬，搬过来的题就指向了不存在的
行。

**为什么预览看不出问题**：预览只读不算；SQLite 又是**提交那一刻**才查外键，一查就整次
退回。真机上量到：898 道题里 599 道指向没搬过来的题组、69 道指向没搬过来的删除批次，
另有 20 条标签挂接断了。

现在：题组、删除批次、标签挂接、标签目录归属都跟着走，指向一律改成本机编号；认题组
**只按序号**（组名会重复，按名字认会把题落进错的组）；已撤回的旧快照也照搬；撤销一并
把这些行带走。

拿真导出的备份包（8 套卷子、829 道题、302 个标签、88MB）在隔离环境里跑：合并后
**外键 0 违反**，各表行数与备份包一一对得上，撤销一次全部回到 0。

## 1.26.3

**页面不再自绘窗口按钮 —— 右上角只剩浏览器标题栏那一套**

1.26.0 到 1.26.2，页面右上角一直有一份自绘的"最小化 / 最大化 / 关闭"。起意是好的
（标题栏有时够不着），但**它和浏览器标题栏上那三个按钮并排**，老师看得眼花 —— 两套
控件摆在一起，反而不知道该点哪一个。1.25.90 当初删掉页面按钮就是为这个理由，是后来
又加回来的。

现在**彻底撤掉**：宿主窗口本来就是普通的浏览器窗口，标题栏自带那三个按钮，一个都
不缺，页面不必再画。一并撤掉的还有为它专门做的东西：页面上的按钮、样式、图标；
`POST /api/window/minimize|maximize|close` 与 `GET /api/window/available`；启动器读
控制文件、执行窗口动作的那条通道；"标题栏还在不在"的状态文件；两个探针脚本。

**没有少任何功能** —— 最小化、最大化、关闭一直都在标题栏上，浏览器自己就能做。

## 1.26.2

**撤掉一套按钮 —— 而且撤对地方**

1.26.1 的规矩是"标题栏够不着时页面才画按钮"，但有个漏洞：**页面自己不知道它是在题有据的
窗口里，还是在别的浏览器标签页里**。在别的标签页里打开题有据，那个标签页**自己也
没有标题栏** —— 老师看到的正是"按钮没了，怎么关、怎么缩"；可页面以为"标题栏还在"
（那是**应用**窗口的标题栏，不在眼前），就把按钮藏起来了。

现在分得清了：

| 页面在哪 | 眼前的标题栏 | 页面右上角 |
|---|---|---|
| 题有据自己的窗口 | 有（自带三个按钮） | **不画** —— 两套并排会让人不知道点哪个 |
| 题有据自己的窗口，整屏显示（F11）或拖到屏幕边缘外 | 够不着 | **画出来顶上** |
| 别的浏览器标签页 | 那个标签页自己也没有 | **画出来** —— 从那儿关掉软件的唯一出口 |

"我在题有据自己的窗口里"这个标记由启动器给：它打开窗口时用
`http://127.0.0.1:8768?qbhost=app`，页面记在 sessionStorage 里，页内跳转也不丢。

## 1.26.1

**刚加的页面按钮和标题栏的并排了 —— 一看就是两套**

1.26.0 把窗口按钮放回页面右上角，解决了"整屏时标题栏够不着"的问题，但**没有管住
"标题栏明明还在"这种情况** —— 于是页面上三个、标题栏上三个，两套并排。这正是
1.25.90 当初删掉页面按钮的理由，被我推翻了。

现在按"标题栏还在不在"来：

- 宿主（启动器）守着窗口，窗口一变就把状态写过来（`window-state.json`）；
- 普通窗口、最大化 → **标题栏自带三个按钮，页面不画**；
- 整屏显示（F11）、窗口被拖到屏幕边缘外面 → 标题栏整个够不着 → **页面右上角那份顶上**；
- 普通浏览器标签页 → 不显示。

**两套按钮从此不会同时出现。**

## 1.26.0

**右上角那三个按钮回来了；合并到底怎么合，也说清楚了**

### 窗口按钮

1.25.90 把窗口从"整屏无边框"改回"普通窗口"，页面自绘的两个按钮（最小化、关闭）
就删掉了，理由是两套控件并排会让人不知道点哪一个。**这个判断漏了一种情况**：窗口
拖到屏幕边缘、最大化、整屏看题时标题栏不在眼前，页面上又没有别的入口 —— 老师看到的
就成了"按钮没了，我怎么关、怎么缩"。

现在页面右上角**又放了一份**：最小化、最大化、关闭，样式和 Windows 标题栏一样。
真正操作窗口的仍然是启动器（浏览器没有"最小化/关闭本窗口"的脚本接口，网页把请求
写进控制文件，由启动器去动窗口句柄）。**只在真的由桌面程序启动时才出现** —— 页面
先问一句 `/api/window/available`，普通浏览器标签页里没有可操作的窗口，显示了也是
摆设，就不显示。

### 合并的规矩：不是并集，是"认得出就当成同一个，认不出的两个都留着"

并集会把同一道题在题库里变成两张卡。题有据的规矩是：

- 同一套原卷（sha256 一样）+ 同一个题号 + 题干一样 → **还是那道题**：本机空着的
  补上，两边都有的**保留本机的**；
- 题号一样但**题干明显不是同一道题** → **两道都留着**，备份里的那道放到本卷末尾的
  空题号上，报告里说清"原来第几题、放到了第几题"；
- 同一个入库版本号但内容不同 → 保留本机的；对方多出来的版本（v2、v3…）带进来；
- 两边都有解析 → **两个版本都留着**（题有据的解析本来就是一串版本）；
- 标签取并集；**通过/审核状态不动本机的**（"通过"是人的决定）。

**"题号一样但题干不同"以前是悄悄跳过的**，界面却写着"两道都留着" —— 现在代码和
界面一致了。

### 顺带修掉一个会"悄悄丢题"的坑

题目的主键是**整数自增**，两台电脑各自从 1 开始编 —— 对方的第 42 题和本机的第 42 题
根本不是同一道题。照抄编号撞上了就被当成"已经有了"跳过，**那道题就悄无声息地没了**。
现在撞上就另编号，并把指向题组的那些关系改到新编号上；`source_key` 一律重新生成。

演练里加了一条：**乙机有一套本机没有的卷子**（题目编号和甲机全部撞车）→ 整卷 2 道题
一道没丢地搬了过来。

## 1.25.99

**题库只能待在这一台电脑上 —— 现在能带走，也能并进来了**

群里提了三件事：迁移、数据合并、多设备同步。这一版把前两件做成了真功能
（[同步方案](docs/同步方案.md)里的第 1、2、3 步），多设备同步（坚果云那条）留到后面。

**设置里多了第五区「数据备份与迁移」**，三件事：

1. **导出备份** —— 选一个文件夹，题有据把整库打成一个 zip：题目、答案解析、标签、
   原卷照片。**密钥和设置不在里面**（那是这台电脑的事），也不带能重新生成的中间产物
   （切题缓存、渲染页、缩略图）。
2. **从备份合并** —— 选一个备份包，**先给一张"会发生什么"的卡片**：会多进来几套卷子、
   几道题，哪几道题会补上答案，哪几道题两边都有（保留本机的），哪几道题题号一样但
   内容不同（两道都留着）。看完点「合并进来」才真的动。**合并只增不减：本机原有的题
   一道不删。** 两边都有答案时保留本机的；两边都有解析时两个版本都留着（题有据的解析
   本来就是一串版本）。
3. **导入记录** —— 每次合并都记着"这次动了什么"，能撤销最近一次 —— 连**填进已有题里
   的答案也会还原回去**（只删新加的行是不够的，那不算撤销干净）。

**两处差点出事的地方，都是演练逼出来的：**

- 拍数据库快照原来用 SQLite 的 `backup()` 接口 —— 它在**开着事务的同一个连接**上会
  自己把自己锁住（备份要读源库，源库正被这个连接写事务锁着），表现为整个程序卡住
  不动。改成逐表读、逐表写，读到的是连接此刻看到的样子。
- 插入原来用 `INSERT OR IGNORE` —— 它连 NOT NULL 违规也一起吞掉，会让"少搬了一半"
  悄无声息地发生。改成只吞"这个编号本机已经有了"（合并因此幂等），别的一律报错。

演练用**两个独立进程**当两台电脑跑通：预览说补 2 道、真合并补 2 道（两边数字一致，
老师先看的那张卡不能骗人）、本机已有的答案一道没被覆盖、撤销后本机回到合并前的样子。

## 1.25.98

**一份解析攒了几版，界面上却只看得见最后那一版**

题有据的解析本来就是一串版本：每一份解析（答案 + 解析过程 + 解析图）都是不可变的一行，
用「上一版」串成一条链，题卡上记着当前用的是哪一版。接口也早就把全部版本带回来了
（`history`）—— 但前端存进 `record.history` 之后**一直没再用过**。老师改了三次解析，
界面上只看到最后那一版，前两版像是从来没存在过。

现在编辑器里多了一块「这份解析有 N 个版本」：每一版标着时间、写着内容、哪一版是当前
在用的、哪一版已经和现在的题面对不上。点「看内容」展开那一版，点「填回编辑区」把它
放进编辑区（还要自己保存，保存后成为新的一版）。填回之前若老师已经改过内容，先问
一句 —— 那种丢字最贵。

**刻意不做成下拉、不做成切换器。** 1.11.5 那个「版本下拉」被删掉是对的：它切的是整个
编辑区，又藏在「原卷」折叠面板底下，老师会以为下面的字也跟着换。现在是一块只读清单，
默认收起来，不挤占编辑区。

顺带把[同步方案](docs/同步方案.md)改了：两台电脑都有解析时**不选边，两个版本都留着**
（题有据的版本链正好接得住）；备份放本机，每周一份、留最近 10 份；「用备份整个替换
本机题库」先不做 —— 合并已经覆盖搬家场景，而替换不可逆。

## 1.25.97

**配图存不进去：「无关候选图格式不正确」，而且重试永远没用**

老师在题卡上配图时点保存，弹出一行红字「未保存: 无关候选图格式不正确。框选仍保留，请重试。」—— 框确实留着，可点一百次「重试」也是这句话。查下去是两个原因叠在一起：

**一、同一张候选图，网页和后端算出两个身份。**

候选图的身份是「页码 + 框的位置」。网页算它用 `Math.round(v*10)/10`（逢五进位），后端算它用 Python 的 `round(v, 1)`（银行家舍入）。90.55 在网页是 90.6、在后端是 90.5 —— 同一张图，两个身份。网页把自己那份发给后端，后端说不认识，于是**整份配图一起被拒**。

拿 25 万个随机坐标实测：旧规则下两边有 **2,174 处**会分叉；把后端改成和网页同一套规则后是 **0 处**。命令行工具里还藏着第三份算法，这次也一起对齐了（不然助手按自己那份去核对，结论和界面对不上）。

**二、改过题目范围之后，之前「与本题无关」的判断会被悄悄丢掉。**

范围一改，后端重算本题的候选图；原来那张被标成无关的图已经不在范围内了。但「这张不是本题的图」这个判断本身没错 —— 以前后端会因此把整份配图一起拒掉，回给网页时还会把那条判断悄悄抹掉，下次重算它又冒出来。

现在：原卷里确实存在的那张图（哪怕已经不在本题范围内）继续算数；连原卷里都没有的 key 仍然是格式错误（这个保护留着）。

**三、存不下时不再只说「请重试」。**

改成说清是哪一步卡住了、接下来该点哪里：关掉窗口，重新打开「配图」再保存一次（那一步会重新核对候选图）。

## 1.25.96

**「挡住了，让他在右边展示」——「还有活没干」这块面板甩出了屏幕**

老师 10 月 21 日早上 7 点发来一张截图，指着题库页上「还有活没干」点开的那块面板：

> 挡住了，让他在右边展示

截图里左边一列按钮（AI 建议待核对 · 437 题、未标知识点 · 801 题……）只剩右半截，右边「答案」栏那颗「补齐缺的参考答案 · 474 题」却完好。

实测（真实程序，1.25.95）查出来是**两个病**：

1. **位置病**：这块面板原来写的是「贴在『还有活没干』按钮右边」，而那个按钮住在吸顶的批量条里。窗口一窄（实测 1100 像素宽），按钮被挤到批量条左边，560 像素宽的面板跟着甩出屏幕左缘，落在 x = -141 —— 「标签」栏五颗按钮只剩右半截，「答案」栏却完好。**跟老师那张截图一模一样。**
2. **层级病**：面板在吸顶条（层级 20）里，「更多筛选」在筛选行（层级 21）里 —— 整层压着整层。1442 像素宽、更多筛选一展开，面板就被盖住一部分。1.25.18 修过同样毛病的「更多筛选」面板，这次漏了它。

这一版：

1. **面板自己算位置**：贴按钮右缘；这样会跑出屏幕左缘时，改贴**屏幕右缘**（老师要的「在右边展示」）；视口比面板还窄时，面板按视口收窄，贴着左缘。窗口多窄、别的浮层开没开，它都完整落在屏幕里。
2. **面板挂到最上层**：改挂到题库工作区下（那里不建层叠上下文），层级 58 ——「更多筛选」和题目详情都压不过它了。
3. **顺带修掉一个真问题**：面板宽度原来按 `100vw` 算，把竖滚动条也算进去了，比可用宽度宽十几像素 —— 有滚动条时右边会出屏。改成按可用宽度算。
4. **补了一条会算位置账的测试**（`frontend/test_library_todo_panel_position.js`）：把位置规则抽成纯函数真跑一遍，并写成**性质**——不管视口多窄、按钮在哪儿，面板整个都得落在屏幕里；另外钉住层级、挂载位置、收起时的显隐、以及面板搬家后那几处选择器（它们原来带 `#libraryTodos` 前缀，搬家后会一个都圈不到：按钮锁不住、排队文案不刷新）。
5. **12 条变异全部被挡住**：去掉「贴屏幕右缘」那条分支 / 去掉「别顶出右缘」的保险 / 面板太宽时不收窄 / 样式改回 `100vw` / 改回「贴在按钮右边」/ 层级降到 30 / 搬回折叠板里 / 去掉收起时的隐藏（两处各一条）/ 去掉窗口变化时的重摆 / 选择器加回旧前缀 / 位置算错。
6. **顺带改了使用指南里一处过时的话**：它还写着「筛选栏上常驻『AI 建议待核对』和『未标知识点』两个入口」——那在 1.25.20 就搬去「还有活没干」里了。

## 1.25.95

**「把字体挡住了，颜色太深」——贴在题上的那颗标签，深底压着深字**

老师 10 月 21 日零点发来一张截图，指着「整理勾选题的标签」窗口里「已经在这道题上」的那两颗标签：「把字体挡住了，颜色太深」。

实测（真实程序）：底色 `rgb(71, 122, 158)`（标签自己的深蓝），字 `rgb(31, 35, 32)`（近黑）—— **对比度只有 1.83:1**。字和「×」并没有重叠（差 2 像素），是**深底压着深字**，看着像被挡住。

根因是一条早于 1.25.93 的样式：它把标签的颜色**整个当底色**用（`background: var(--tag-color)`）。1.25.93 之前这颗标签上根本没有颜色，底色落回浅灰，看着正常；1.25.93 统一给标签上色之后，它就变成了一块深蓝底牌，配上一直没改过的深色字 —— 正好撞上。

这一版：

1. **改成淡底 + 同色边 + 深字**，跟题卡上那颗、题目详情里那颗一样（那两处 1.25.93 就改对了，只有这一处漏了）。实测对比度 **7.50:1**（原来 1.83:1）。
2. **补了一条会算账的测试**（`frontend/test_library_tag_contrast.js`）：把样式里的混色比例读出来，按 WCAG 的算法自己算一遍文字和底色的对比度 —— 浅底要 ≥ 4.5:1；同时算一遍「拿颜色整个当底色」的老写法，断言它**不合格**（1.83:1），这样这个毛病以后有人改回去时会被挡住。
3. **顺带扫了一遍全站**：还有没有别的「拿颜色当底色、上面还压着字」的地方。三处彩色圆点保留纯色（圆点上面没有字），其余贴标签的地方都是淡底。

## 1.25.94

**「加标签」这两处入口，操作方式不一样，有点乱 —— 同一件事做成同一套**

老师 10 月 20 日晚上 23 点发来一句：

> 这个整理勾选的标签这个按钮你点进去啊，它是可以添加标签的啊，它是可以添加标签的。然后呢，这种添加标签的方式跟在右边添加标签的方式是不一样的，你发现了吗？当然我并不是说这种不一样不被允许，但是这说实话有点有点有点乱了，你觉得呢？

他说得对。1.25.93 统一了**颜色和长相**，但没统一**怎么操作**。两处差得很远：

| | 右边「＋添加标签」（一道题） | 「整理勾选题的标签」（一批题） |
|---|---|---|
| 打开后 | 一个输入框 + 一行键盘提示，**下面一片空白** | 左边章节树 + 右边 263 条全铺着 |
| 怎么找 | 必须先打字才出候选，最多 8 条 | 搜索框，或者点左边某一章 |
| 一条候选长什么样 | 圆点 + 名字 + 上级路径 | 圆点 + 名字 + 「知识点 · 初中 › 方程与不等式」+ 一整段说明 |
| 新建标签 | 在列表最后一条：「新建「函数」并贴上」 | 右上角一个孤零零的「新建标签」按钮 |
| 提示 | ↑↓ 选择 · 回车贴上 · Esc 收起 | 点一下贴上，再点一下拿掉。 |

两个入口本身都得留（一个管一道题、一个管勾选的那几道题，范围不同，不是重复）；乱的是**同一件事两套操作习惯** —— 学会了一边，另一边还得重新学，同一个词在两边搜出来的结果还不一样。

这一版：

1. **候选行长成同一副样子**：彩色圆点 + 名字 + 上级路径。路径只写上级、不再带「知识点 · 」这种类型前缀，类型和说明都挪到鼠标放上去才出现。
2. **右边那个空着的输入框改成有话可说**：不打字时列出「最近用过的」，点一下就贴上 —— 跟批量窗口打开时列的是同一份。（以前不打字就是一片空白，看着像坏了。）
3. **批量窗口打开先列「最近用过的 + 收藏」**，不铺满两百多条；点左边某章才列那一章，要看全部就点上面的「全部标签」。
4. **新建标签统一放在列表最后一条**：「新建「XXX」并贴上」。右上角那个孤零零的「新建标签」按钮去掉了。
5. **提示语统一成同一句**：「点一下贴上，再点一下拿掉。」
6. **顺带修掉一个真 bug**：「最近用过的」那份是 Set，代码却按数组取 —— 单题那边空着打开时会直接报错（是新测试跑出来的）。

## 1.25.93

**「标签系统的界面感觉还是有问题」——同一个标签在六个地方是六种颜色，因为颜色只有一处真算了**

老师 10 月 20 日晚上发来一句：「标签系统的界面感觉还是有问题。」问下来是「整理勾选题的标签」那个窗口，毛病是「同一个标签在几个地方长得不一样，操作也不一样」。

查下来，根子不在样式，在**颜色只有一处真算了**：

- **教材目录**算了 —— 规则是「这颗标签自己设的颜色 → 同型祖先的颜色 → 按类型/学段从调色板取一个」。
- **标签管理、标签选择窗口、题目详情、题卡**只看了「这颗标签自己有没有设颜色」。

而老师的标签几乎都没设过颜色（302 个里只有 17 个章设了）。于是同一个标签在几个地方长成几个样：

| 在哪儿 | 原来长什么样 |
|---|---|
| 教材目录 | 蓝的/绿的（算过） |
| 标签管理列表 | 灰绿的（没设色就是灰的） |
| 标签选择窗口 | 灰的 |
| 题目详情 | 灰的 |
| 题卡 | 一律绿 |

代码里那行注释写着「目录、筛选条、详情里的颜色都是同一根」—— **注释是这么说的，代码没这么干**。

这一版：

1. **颜色只算一次**。规则搬到共享的一份代码里（标签管理页在另一个文件里，也得用同一套），上面五处都调它。同一个标签，现在在六个地方是同一个颜色。
2. **形状也统一**：列表里的一颗标签一律「彩色圆点 + 名字」（标签管理列表、教材目录里的子标签、标签选择窗口的那一行、标签地图）；一个章节仍是左边那条色条；贴在题上的那颗是「淡底 + 同色边」。
3. **题卡和详情终于一样了**。题卡上原来所有标签一律绿（跟标签自己的颜色无关），详情里原来一律灰。
4. **选择窗口里的话改成人话**。原来那三句「全部都有／部分有 2/3／全部没有」说的是「这个标签」怎么样，读起来像库里没这个标签；改成「3 道都有／3 道里有 2 道／3 道里都没有」，说的是这次要整理的那几道题。
5. **选择窗口左栏按类型分组**。原来二十来个顶层标签平铺着排，知识点和解题方法混在一起，只能靠名字前缀去分；现在分成「知识点／解题方法／自定义」几组，跟标签管理页一致。
6. **实机复验时又逮到一颗漏网的**：「平面向量的应用」既没有上级、又同时属于初中和高中，只能去调色板里取色；而那个调色板写的是「初中绿、高中蓝」，**正好跟老师自己给章设的颜色拧着来**（老师给初中章设的是蓝、高中章设的是绿）。结果 204 个知识点里有 1 颗是绿的，混在 99 颗蓝的初中知识点里。现在改成：找不到上级时，先去问「同学段、同类型里那些顶级的章自己是什么色」，跟着它走；写死的那一份也跟老师的选择对齐。老师改某一章的颜色，底下那颗标签也跟着变。

## 1.25.92

**「这个试题栏啊会有bug，当我开启那个目录的时候，试题栏会有bug」——篮子和题目被摆进了同一列，篮一打开就把题目整片盖住了**

老师 10 月 20 日发来一句话：「这个试题栏啊会有 bug，当我开启那个目录的时候，试题栏会有 bug。」

复现出来一看，确实是坏的，而且是**整片盖住**那种坏法：

1. 左边打开「教材目录」；
2. 右边缘那条常驻把手点开，试题篮展开；
3. 篮面板直接**铺在题目列表上面** —— 中间那一列的题一道都点不着，篮子里那两行题孤零零悬在一大片空白上。

根因不在逻辑，在**两处样式抢同一件事，谁赢看谁后加载**：

- `library.css` 第 296 行写着「篮面板放第 3 列」；
- `library-reading.css` 第 42 行写着「篮面板放第 2 列」，而这个文件在页面里是**最后加载**的。

两条选择器一样具体（`.library-page .library-workspace > .basket-panel`），于是后加载的那条赢。平时看不出问题 —— 不开目录时栅格本来就是「题目 | 右栏」两列，篮子放第 2 列正合适。

**一开目录，栅格变成三列（目录 | 题目 | 详情），题目挪到了第 2 列，篮子那条「第 2 列」的规则却还活着** —— 两个面板摞在同一列上。目录这个功能是 1.25.58 加的，当时把目录、题目、详情三样都挪了，**唯独漏了篮子**。

这一版：

1. **目录开着时，篮面板回到第 3 列**，跟「题目详情」那个面板并排 —— 左边目录、中间题目、右边篮子，三样各占一列，谁也不压谁。实测篮子和题目之间还留着 22 像素空隙。
2. **顺带把「更多筛选」浮层也量了一遍**：它贴的是筛选行的左边缘，不受目录影响，目录开着时照样整个落在屏幕里，不会被切掉。
3. **补了一条会算账的测试**。以前这类布局问题只能靠肉眼看截图，这次的测试不比对规则长什么样，而是照 CSS 的真实算法来：解析两份样式表 → 算每条规则的选择器特异性和先后顺序 → 取出真正生效的那一条 → 断言篮面板和题目列表**不在同一列**。五种场景都过：目录开/关、专注模式、窄窗口、篮子收起。改之前这条测试是红的（明确报「第 2 列 ≠ 第 3 列」），改完才转绿。

## 1.25.91

**「AI 建议标签好像打不了标签了」——不是功能坏了，是那颗按钮一直灰着，灰着的时候又没把话说清楚**

老师 10 月 20 日发来一句话：「这个 AI 建议标签好像打不了标签了。」查下来，功能没坏，坏的是「说不清」：

- 10 月 16 日晚上换过一次密钥。软件按规矩认为「换了凭据，之前那次测试通过的结论就不作数了」，要求重新测一次连接。老师没再测，这之后那颗按钮就一直灰着 —— 这是对的，密钥换了确实该重测。
- 不对的是：按钮灰着的时候，鼠标放上去只写一句「需要先到设置里配置并测试通过」。老师看到的是一颗灰按钮加一句笼统的话，**看起来就像功能坏了**，而不是「你只差再点一次测试」。他这句话就是这么来的。
- 还有第二层：设置页和题库页是同一窗口的两个页面，从设置页测通了回到题库页，题库页会重新读一次状态 —— 但只要不刷新，那颗按钮就还是按旧的状态画着。

这一版改的是「把话说清楚」：

1. **按钮改名叫「批量生成标签建议」，旁边常驻一行字**。原来的「AI 建议标签」看着像「贴标签」的按钮，老师以为贴不上就是功能坏了；现在名字里写明是「生成建议」，旁边那行字直接写差哪一步、去哪做。悬停说明看不见就等于没说，所以这行字是常驻的，不靠鼠标悬停。
2. **三种「用不了」分开说**：功能没开（去设置里打开）／还没填密钥（去填上）／填了但没测过（去测一次）。以前一律写成「配置并测试通过」，老师换过密钥后看到的是「你还没配好」，其实他只要再点一次测试。
3. **题库页现在能分清这三种情况**。以前题库页只知道「能不能用」，不知道「差哪一步」。
4. **单题卡上那颗也改了名**（原来也叫「AI 建议标签」），并补上悬停说明 —— 那颗原来一个字说明都没有。
5. **顺手修掉待办折叠条上的负数**：原来写着「题库里没有入库答案的是 437 题，其中 **-37** 题已有 AI 初稿」。那是拿「当前筛选下的题数」去减「全题库的题数」，两个口径混着减就减出了负数。现在三个数都按全题库算。

## 1.25.90

**窗口改成普通浏览器窗口：最小化 / 最大化 / 关闭 + 能拖大小**

之前桌面版是整屏无边框打开的（浏览器 kiosk 模式），页面右上角自己画了「最小化」和「关闭」两个按钮。好处是页面从屏幕最顶端开始、很干净；代价是**窗口不能最大化、不能拖边框改大小、也不能最小化到任务栏去看别的窗口** —— 老师没法同时开题库和别的资料对照着用。

现在改成和普通浏览器窗口一样：

- 标题栏上有系统的最小化 / 最大化 / 关闭三个按钮；
- 能拖边框改大小，也能最小化到任务栏；
- 打开时是一个默认大小的窗口（不再写死尺寸：这款 Edge 的 app 窗口会忽略 `--start-maximized`，写死的宽高在小屏笔记本上还会超出屏幕），想铺满点□就是；
- 页面不再自绘那两个按钮，顶栏从五列回到四列 —— 两套控件并排只会让人不知道该点哪个。

（如果浏览器启动失败、退回系统默认浏览器打开，那本来就是浏览器自己的窗口，行为一致。）

## 1.25.89

**目录名字放不下就折行；顺便修掉缩进越深越挤的老毛病**

老师一直在说目录里的长名字被挡住。查下去发现两层原因：

1. 名字原本是「一行 + 省略号」，13–15 字的标签（"两边之和大于第三边"、"二次函数与一元二次方程、不等式"）永远只露出前十来个字；
2. 更严重的是**缩进会累加** —— 子行是嵌在父行里的，父行的 `padding-left` 已经把子行推过一次，代码却又按「绝对深度 × 18px」再设一遍，于是第四层实际缩进是 18+36+54+72 = 180px。240px 的面板里，深层名字只剩几十像素。

现在：

- 每层只加**一格 18px**（子行本来就继承父行的缩进），第四层是 72px，不再吃掉整个面板；
- 名字改成**放不下就折行**（`white-space: normal` + `overflow-wrap: anywhere`），长名字一次看全，不用拖宽面板、也不用悬停等提示；
- 折行后箭头和右边题数按第一行对齐。

## 1.25.88

**目录选中态不再把字染成饱和色 —— 长名字看着累**

选中行的背景仍是 `--directory-color` 14% 浅蓝，提示当前筛的这一章/标签。但**字色**之前是同色饱和 100%（例如 `#477a9e`），叠在 14% 同色底上对比度只有 3:1，"两边之和大于第三边"这种深度 3 的长名字在 54px 缩进里看着累。

现在选中行字色改 `var(--ink)` 深灰 + 字重 600 —— 背景仍是浅蓝提示选中，但字色进屏幕。

## 1.25.87

**目录宽度可拖拽调 — 长名字想露就露**

之前章根和子标签的字号 / 字重 / 缩进都试过，但 240px 面板里"三角形的三边关系"这类长名字还是会截，老师截的地方要 hover 一次看全名。

现在在目录右边缘加了 6px 拖拽手柄：

- 鼠标拖动改宽度（clamp 在 200–480px）；
- Tab 到手柄、左右方向键 ±8px，Shift 加速到 ±24px，Home/End 跳边界；
- 宽度写到 `localStorage`，下次保持。

主区的网格列也用同一个 CSS 变量，目录宽的时候主区不会挤塌。默认还是 240px，习惯窄目录的老师什么都不用做。

## 1.25.86

**子标签的 4px 左边色条去掉 — 层级靠缩进 + 字重传达**

之前每一行（章根 + 子标签 + 孙子标签）都画一条 4px 左边色条。章根和子标签颜色还差，叠在一起不显眼；但**子标签的孙子标签**出现时，多条色条贯穿成一条长带，正好压在右边的「▸」「1」上，看着像被线盖着。

现在：

- 章根（深度 0）保留 4px 色条 + 中等 600 字重 —— 一眼认出顶级章；
- 子标签（深度 ≥ 1）**不画色条**，靠"更深一级 ↦ 更深一级"的缩进和字重传达层级。

「1」和「▸」再也不会被任何色条压到。

## 1.25.85

**目录里的标签名被截时，鼠标悬停能看见完整名字**

章根和子标签的同款 button 上加 `title`：标签完整名 + 描述。被截时鼠标停上来一眼就能看到 —— 不再需要把面板加宽。

## 1.25.84

**目录字色、字重、缩进改温和**

1.25.83 把章根加到 font-weight: 700 + 全黑，看起来太跳眼；子标签颜色接近 ink-2，长名字在 14px 缩进里被截得很急。

改：

- 章根字重从 **700 降到 600**，颜色从 `var(--ink)`（全黑）改成 `var(--ink-2)`（淡一点）；
- 子标签颜色从 `var(--ink-2)` 改成 `var(--muted)`（更淡）；
- 缩进从 `14px / 层` 加到 `18px / 层`，长名字不再贴边；
- 移除章根底下的 dashed 下划线 — 一整条虚线让长名字立刻被截掉。

## 1.25.83

**目录层级一眼分清 + 不再默认展开**

题库左栏的目录之前：章根和子标签字号一样、字重一样、颜色一样，老师要看哪一章在哪个章节下面要看半天。

现在深度 0 的章根（"初中·"和"高中·"开头的）**加粗、字号略大、底下加一条虚线分隔**；深度 ≥ 1 的子标签**字重降到常规、颜色变淡、计数字号更弱**。章根和子标签之间用字号 / 字重 / 颜色三处分，不用看缩进也能数出谁是谁的上级。

顺便把**默认展开的章都收回去**——上次会展开所有"真有题目的章"，14 章里 11 章被自动展开，整屏"还有 X 个没用到的"刷下来。现在默认就只展开当前筛选的那一章（包含它的祖先），其他都折成 ▸。

## 1.25.82

**答完一道题，编辑器自动跳到下一道没答案的题**

题库里 474 题还没写答案。老师点右侧面板的「为本题写答案」进编辑器写完、保存 — 之后编辑器自己关掉、回到列表，要老师自己找下一道没答案的题。

现在保存之后自动跳到**当前可见列表**（尊重筛选 / 搜索条件）里下一道没有正式解析的题、选上它、再打开编辑器。直接接着写下一道，不用回到列表找。

打开组的草稿、批量补解析那种一次处理多道题的入口不走这条 — 不会强行打断出卷流程。

## 1.25.81

**答案编辑器顶栏的「保存答案解析」按钮，跟着 AI 状态换名字**

题库里 474 题有 AI 参考答案还没核对。进编辑器时 AI 写的答案 / 解析被自动填进两个框，老师没改过任何一个字时，顶栏的主按钮从「保存答案解析」变成「**采纳 AI 解析并保存**」，悬停说明"点了之后 AI 字就成正式解析"。

改了一个字符（哪怕加感叹号、改个错别字）就回到「保存答案解析」—— 改过的不再被当作一键采纳。

## 1.25.80

**AI 参考答案自动填的两个字段加了「AI 初稿」浅底色和角落小角标**

题库里 474 题有 AI 参考答案还没核对，点「编辑 / 核对答案解析」进编辑器时，AI 写的答案 / 解析会被自动填进两个框 — 之前光看字看不出来哪些是 AI 写的，老师点保存之前心里没数。

现在两个框被 AI 自动填时，背景变成浅黄，角落多了一颗「AI 初稿」小角标。老师改过一个字符（小数点、错别字都行），浅底色和角标立刻消失，回到正常样式 —— 改过的不再被当成 AI 写。

## 1.25.79

**标签管理的文件夹从「本级 0 题」改成「含下级 N 题」**

之前标签管理 → 列表 → 文件夹那一栏，整列都是「0 题」 — 题目都是贴在子标签上，章根上贴的人不多；这一眼看下去像是全空，老师不知道哪一章是常用的。

现在改成「含下级 N 题」 — 章根上贴的少没关系，子标签贴的都算进去；真正没题的整行淡灰，不抢眼。一眼看出哪一章是热区。

## 1.25.78

**开了「AI 建议待核对」后多了「处理完自动跳下一条」开关**

1.25.75 加了「全部采纳」、1.25.77 加了「上一条/下一条」。这一次把两者串起来：开启后，提交本题建议会自动滚到下一道仍有未处理建议的题 —— 让"清空 440 条建议"那种连点一遍过任务。

默认关。开着时才显示。不想被打断可以一直关着。

## 1.25.77

**AI 建议面板的标题行加了一组「上一条 / 下一条」导航**

核对 440 条 AI 建议时，老师看完一道就要回头翻主列表、找下一张卡、再点开。新的「上一条 / 下一条」按钮直接在面板头部，按主列表当前顺序跳到下一道仍有未处理建议的题；点完主列表自己滚到位，老师不用手找。题目只剩这一条时按钮置灰，并把"第 N / 总 N 条"的计数显示出来。

## 1.25.76

**右侧面板的"暂无答案解析"多了一颗「为本题写答案」**

之前给本题写答案得先点"查看出处"（跳到全屏看题）→ 再点"编辑答案解析"。两步。现在在右侧面板的"答案解析:暂无答案解析"这一行右边直接有一颗**「为本题写答案」按钮**，点一下就打开答案编辑器，少跳一层。

已经写过的题仍按原来的事实行走（"已保存解析" / "原卷提供答案" / "有 AI 参考答案 · 未核对"），不重复打扰老师。

## 1.25.75

**AI 建议面板加了一颗「全部采纳」和「全选/全不选」**

440 条 AI 标签建议，一条一条点采纳很费手。现在每道题的 AI 建议面板多了一颗强调色的「全部采纳」（一次提交所有未处理的下标）和两颗灰色「全选」「全不选」小按钮（勾选状态再改）。需要挑学段、挑上级的建议，后台会自己停下来提示，老师补一遍再续做。

## 1.25.74

**「有答案」按钮加了悬停说明**

「有答案 0」很多人会读成"老师你一个答案都没给过吧？" — 其实它是"题库里保存了答案解析"，上传和切题不会自动写答案，所以新题进来都是 0。鼠标停在「有答案」「无答案」上面会看到一句说明。

## 1.25.73

**「有答案 0 / 无答案 807」这种中间夹一个 0 的筛选条不再跳眼**

- 0 题的筛选项（判断题 0 / 有答案 0）颜色变淡、不再有实心背景，跟旁边的 807 错开；
- 仍然可见 —— 老师还是需要知道"现在没有答案"，只是不再抢戏；
- 点了它能正常选/取消，点中之后颜色比其它选中态更克制；
- 同样适用于"题型"行下的 0 项。

## 1.25.72

**目录重新设计 — 区分"有货"和"还空着"，不再一排"还有 X 个没用到的"刷下来**

之前 1.25.70 把每一章都默认打开，结果 14 章里 11 章是空的，每章下面挂着一行「还有 N 个没用到的」—— 整个面板变成噪音墙。现在：

- 默认只展开**真有题目的章**（一眼看到"目录里有货"）；
- 空的章节自动带 `is-empty` 样式：名字更淡、左边的色条变成虚线、计数更灰；
- 章节里子标签**全部空**时，连「还有 N 个没用到的」也不画了（纯噪音）；
- 顶部那一行帮助文字改成左边一条 2px 的灰线、不再抢眼；
- 「全部题目」「未标知识点」字重稍大，看起来像两个一级入口。

## 1.25.71

**修了目录开关点不动的 bug**

之前关错了菜单的复现路径：第一次关掉以后，本机记住「关」（localStorage 是 "0"），下次进来不自动打开 — 监听被写在「首次打开」的代码里，没自动开就没绑上。点「目录」就什么也不发生。

把监听挪到初始化末尾，不管状态如何都先绑好。

## 1.25.70

**标签地图默认收起没题目的标签；目录默认展开每一章**

- 标签地图（标签管理 → 标签地图）：工具栏多了「只看用到的」开关（默认开），整个子树没题目的标签全部收起来；底下状态栏报告「收起 N 个还没题目的标签」。需要看完整结构就关掉它；
- 目录：第一次打开时，把每一章（顶级）都默认展开；不再需要点 ▸ 才能看到下面的节和知识点；筛选了具体哪一章后，这一支继续自动展开，方便从一个标签路径跳回全章。

## 1.25.69

**Ctrl+Z 撤销当前题上一次标签改动**

详情里操作标签后，**Ctrl+Z** 撤销那一步——和点「撤销」按钮同一条命令；文字输入框里仍然是浏览器原生的"撤销改字"，不抢它。

- 撤销的是当前选中题最近的那一条（操作标签已在「操作记录」里，可撤销）；
- 不支持重做（页面只持有最近一步的 operationId；要做更深的撤销去标签管理或操作记录）；
- 帮助 → 快捷键说明里加了一条「Ctrl+Z 撤销当前题上一次标签改动」。

## 1.25.68

**标签可以拖了 —— 拖一颗到另一颗上 = 把它挂为子标签，被挂的那颗在本题上收起**

详情里每颗标签现在是可拖动的：

- 按住一颗标签，拖到另一颗标签上松手——它就成为后者的子标签；
- 父子两颗粒粒都在这一道题上时，**父标签收起**，子标签顶位（例：拖「嵌套测试」到「测试ABC」下面后，详情里只看到「嵌套测试」）；
- 走的是目录的 `add_parent` 操作（保留其它上级，可撤销）；
- 不同类型（知识点 vs 解题方法）拖不动，避免乱挂；
- 拖成自己的后代（形成环）会提示并拦住；
- 在卡片正文里也一样应用父子收起规则。

## 1.25.67

**加标签的输入框改紧凑了；目录里没有的名字，回车就建出来；目录加了学段切换**

- 输入框收成一条：一个输入、候选贴着它、右边一个 ×，不再有三行说明；
- 候选行只留一个颜色小圆点 + 名字 + 淡路径；
- 敲的名字在目录里找不到时，候选末尾出现「新建「xxx」并贴上」，**回车直接建并贴上**——建在当前选中的那一章下（学段也跟着那一章），没选章就按顶级建；
- 同名标签已经贴在本题上时，提示「已经贴在这道题上了」，不会再建一个；
- 目录顶部加学段切换：全部 / 初中 / 高中，两边章节不再混在一起。学科不单列——这是数学题库。

## 1.25.66

**题目上加标签：点开就输入，输入就有匹配，回车就贴上**

之前题目详情里点「＋ 添加标签」会跳出标签窗口，看着像另一件事。再点一下目标，要把手顺过来。这一版把它拉回题目旁边：

- 点「＋ 添加标签」出现输入框，边输边匹配；
- 输入框下面实时列出 8 条匹配，按名字 / 别名 / 路径打分的同名相近项、已经用在本书的章节高居榜首；
- 已经贴在本题上的不再列出来；
- 上下键、回车、点选都能贴上，贴错了照旧可以撤销；
- 匹配不上时给一个「去标签管理里新建」的入口，仍然不需要另开页面。

颜色是同一个标签的颜色；艾拉森搜索、跨章路径搜索都走同一套打分。

## 1.25.65

**Eagle 那种"颜色 = 这章的色"—— 目录、筛选条、详情、卡片都是同一根色**

每个标签的色现在贯穿到所有出现它的地方：

- 目录每行左边有一条 4px 的色条；选中那一行整行底色也跟着走；
- 顶部筛选条件条「标签：xxx ×」不再是灰色框，而是和这个标签同色的软底；
- 详情区、卡片上的标签是同色的描边 + 软底。

颜色按这套规则取：标签自己设的色 → 最近的同名祖先的色 → 学段/类型调色板（初中一色、高中一色、解题方法一色、自定义一色）。打开软件不需要任何设置就能看出"这行是函数、那行是几何"。改一次颜色，四处一起变。

## 1.25.63

**目录里的题数跟着筛选走；解题方法也能在目录里翻；筛选和目录各管一件事说清楚**

- 左栏每个节点后面的题数改用题库接口的标签计数，而不再用目录自己记的全库数字——筛了来源、题型、答案再翻目录，数字和右边列表一致（例：筛到某份卷子后「初中 · 函数 13」变 8）；
- 目录顶部加了分类切换：知识点 / 解题方法 / 自定义。解题方法本来也是一层层的方法目录（代数与函数 → 因式分解…），以前只能去标签管理里看；
- 「更多筛选」里的标签勾选补了一句分工：左边按章看题，这里把几个标签组合起来（配合「标签关系」）；
- 「未标知识点 · N 题」加了说明：那是整个题库的数字，不受上面筛选影响。

## 1.25.62

**题目详情可以收起来，收起后顶栏出现「题目详情」把它叫回来**

收起来以后右边那一列整个让给题目（列表从 809 变回 1040 宽），不再是一块空地；顶栏那颗平时隐藏的「题目详情」在收起时出现，点一下就展开。

## 1.25.61

**「更多筛选」回到同一行**

加了目录开关以后，筛选行从两列变三列，「更多筛选」被挤到第二行，孤零零的。现在目录、来源、更多筛选并排一行。

## 1.25.60

**标签管理：左边和中间不再把同一批标签各列一遍**

没有上下级的类型（历史标签、多数方法、自定义）左边不再长一棵树 —— 那棵树和中间的列表是同一批标签。有上下级的知识点，在「顶级」这一层中间改成一句提示（去左边选一章），进入某一章后右边才显示这一章的标签；左边目录留作导航。

## 1.25.58

**目录长在题库里：点一章，直接看这一章的题**

之前标签目录是"另一个页面"：先开标签管理、找到标签、再跳回题库筛。这一版把目录搬进题库左栏：

- 左栏是教材目录（章 → 节 → 知识点），每个节点写这一层有几道题；没题的子标签先收在「还有 N 个没用到的」里；
- 点一章就筛成这一章（含子标签）的题，右上角显示「标签：初中 · 函数 ×」；点「全部题目」回去；
- 「未标知识点 · N 题」也是目录里的一等入口；
- 目录开合记在本机；窄屏上变成左滑层；
- 标签管理退回去只做编辑目录（增删改、层级、地图）。

目录上的题数是整个题库的统计，不受当前筛选影响。

## 1.25.57

**贴标签有了流水线：一道题、输入即搜、回车贴上、自动下一题**

题库 807 道题，只有 3 道贴了知识点；300 个标签里有题的只有 7 个。目录做得再顺，空货架还是空货架 —— 所以这一版先解决"贴上"这件事。

在「未标知识点 · N 题」旁边加了「逐题贴」：

- 一次只显示一道题，左边是题目原样（公式、选项、配图都在），右边是标签搜索；
- 输入标签名就搜，上下键选，**回车贴上并自动跳到下一题**；空格跳过，Esc 退出；
- 顶部写「第 N 题 · 未标 M 题」，贴上后数字立刻减一；
- 最近用过的标签排在下面，点一下就能贴；搜索结果里也会把最近用过的往上提；
- **这道题已有的 AI 建议直接列在搜索框下面**，点一下就采纳并贴上 —— 走的是「AI 建议待核对」同一套采纳接口，建议会被标记为已采纳，不是另贴一个标签。建议里要新建标签的那一条先禁用，流水线不悄悄建标签；
- 贴错了点「撤销上一次」，不用回题库再找；
- 走完这一批会写「这一批贴完了」。

贴上用的仍是原来的标签接口（带版本号，不会覆盖别处刚做的修改），只动你点下去的那一道题。

## 1.25.53

**点减号、点叉号，作用在你正在用的那个窗口上；白屏会自己恢复**

老师原话：「点击右上角的减号，和叉号会没有反应，或者白屏是什么原因」。

查下去是三个原因叠在一起。

**一、窗口多开过，后台认错了窗口。** 反复启动和升级会在系统里留下好几个缩成一条的旧窗口。负责执行最小化/关闭的后台线程启动时按「面积最大」挑一个窗口句柄，挑中的常是其中一个旧窗口 —— 你点的是眼前这个，它去操作那个，所以没反应。现在先认当前前台窗口，没有前台信息时挑没最小化的那个；多开过窗口也只落在你正在用的那一扇上。

**二、白屏是淡出之后没关掉。** 关窗时页面先淡出成白，再请后台关窗口。后台没关掉（原因见上），页面就一直白着。现在点叉号 1.6 秒后若窗口还在，页面自动恢复，并再补一次关闭请求；不会再永远白屏。

**三、启动时窗口可能还是最小化的。** 浏览器会把上次的最小化状态带回来，启动后只剩任务栏里一条。现在启动找到窗口后先恢复；两秒后再查一次，防止浏览器又把它缩回去。

实机验过：点最小化，窗口从 1920×1080 缩下去；点关闭，窗口消失、服务随之停止；重新启动，窗口自动恢复可见。新增测试：动作跟随前台窗口、最小化的旧窗口不被挑中、启动恢复最小化窗口、关窗兜底恢复页面。

## 1.25.50

**标签管理改成文件夹：▸ 展开，点名字进去**

标签本来就该按文件夹看。左侧原来只显示「当前所在的那一条路径」，子级和顶层同一个缩进，看起来像一堆平级标签。

- 每一层前面有 ▸ / ▾；点箭头只展开这一层，点名字打开这一层，右边列出这个文件夹的内容；
- 进入某一层时自动展开它上面的文件夹，不会「进去了却不知道在树里的哪儿」；
- 一个标签挂在多个上级下只画一次；
- 第一次打开标签管理直接进「知识点」文件夹；切到「全部标签」或「用过的」会记住。

## 1.25.48

**标签地图原来被挤在 240 像素宽的一列里**

地图视图套用了「未选中标签时收起详情栏」的对齐规则，结果画布只占左边 240 像素，右边一千多像素全空着。修好后地图用满整幅宽度（240 → 1238 像素）。

另外两处：展开某个分支后，新节点会移到视野中间（不缩放）；左侧树的子级按 16 像素逐层缩进。

## 1.25.47

**记住上次看的是「全部标签 / 用过的 / 收藏」**

标签目录里大多是模板，真正用过的只有十来个。现在关掉再进来还是上次那一个范围；想回全部随时点「全部标签」。

## 1.25.46

**「全部标签」按类型分段，章节排在段首**

300 个标签原来按拼音混排：知识点、解题方法、历史标签一行一个类型。现在分成知识点 / 解题方法 / 自定义 / 历史标签四段，段头写数量；段内先摆顶级章节，再摆下面一层。行里不再重复「知识点」三个字。

## 1.25.44

**题库顶上的数字不再互相打架；全部入库的卷子不再摆「开始审核」**

- 待办入口从「440 题等你核对 · 804 题没知识点 · 539 题没答案」改成「804 题没知识点（440 题有 AI 建议） · 539 题没答案」——440 本来就在 804 里；
- 悬停说明写清两种「没答案」：连 AI 初稿也没有的是 539，题库里没有入库答案的是 807（其中 268 已有初稿）；AI 建议里 411 题现在就能采纳，另 29 题对不上当前标签库；
- 卷子全部入库后，步骤卡不再摆「开始审核」（下面绿条已经写了「全部处理完 · 下一份」），只留「继续切题与校正」；
- 新建知识点叫「不会 / 易错 / 重点 / 难点」时提醒一句，并可一键改成自定义标签；
- 欢迎框的主按钮改成「直接开始」，入门说明退成次要入口。

## 1.25.43

**答案编辑器左右对照；入库的题能一键回题库**

- 答案编辑不再上下堆叠：左边题目、右边答案与解析，两栏并排、一页滚动；
- 改字时答案、解析两个预览自动撑开（答案 46–220、解析 160–520 像素），不再把内容裁掉；
- 小问答案也带答案区标记，不再多画一行「答案：（当前为空）」；
- 题库里入库的题，核对页可以「在题库中看」，并定位到那道题；
- 重复启动只留一个窗口，第二次启动会聚焦已开的那扇。

## 1.25.39–1.25.42

**答案没被裁掉；装完不再看到旧界面**

- 答案编辑的成对布局与自动撑开（见 1.25.43）；
- 装完还显示旧页面的问题：页面响应加 `Cache-Control: no-cache`，启动时清理浏览器缓存目录；
- 只开一个窗口：第二次启动时先把已有窗口调到前台，不再叠出第二扇。

## 1.25.38

**点「退出」不再卡住；重开时不会打开一个连不上的窗口**

老师的原话：「点击缩小点击退出按钮，有时候会卡住，甚至白屏，怎么回事」。

查出来不是错觉。**一个题有据窗口背后实际挂着 8 个 Edge 进程**：1 个管窗口的主进程，加崩溃收集器、显卡进程、3 个工具进程、2 个页面进程。退出时等的是「这个配置目录下还剩几个进程」，等的是它们，不是老师等的那扇窗。

崩溃收集器是 Edge **故意留着**的——窗口没了它还要把崩溃记录写完才走。赶上写盘就多等几秒，赶上残留就**永远等下去**。本机历史上 172 次启动只有 106 次干净收尾。

**一、「关好了」改成只看窗口本身。** 窗口句柄一失效就是老师已经关了窗，立刻收工去停服务。浏览器那些后台进程随后自己退，退得再慢也不拖住软件。原来每问一次进程要起一个 PowerShell（三四百毫秒实测），现在这一问是纳秒级的，也不再起子进程。

**二、窗口赖着不走时有兜底。** 拿不到窗口句柄的那条退路以前没有上限，一个卡住的崩溃收集器就能让退出永远停在那儿。现在到点就收手，照样停服务，并在日志里留一句。

**三、窗口还没出现时不再每一轮都重查。** 重查要起 PowerShell，比 100 毫秒的轮询还贵。现在隔一会儿才查一次，点「最小化」不用先等这些 PowerShell 排完队。

**四、重开时先核对登着的那个进程还在不在。** 退出卡住时运行记录留在原处，而那时服务往往正被半路截断。原来只按端口去试，于是双击图标会打开一个连不上的窗口——这就是「白屏」。现在先问内核那个进程还在不在，人不在了这条记录就不作数。

**五、服务正在收尾时再宽限地试一次。** 登着的进程还在、健康检查第一次不应答，多半是正在收尾。这时候直接当成「没在运行」重新起一份，是两套服务抢同一个数据库，最坏的结果就是数据库被锁住、首页一直转圈。

另外：退出时把那条没人再听的控制请求清掉，省得下一次启动还得先读一遍才知道该跳过。

**六、装上去实测才发现的一条：认窗口要按标题，不能按大小。**

这是上面那条的后患。同一个浏览器进程里除了题有据窗口，还挂着「无法更新 Microsoft Edge」的气泡、加载期的空白窗口、宽度为零的辅助窗口。以前是「取面积最大的那个」，本来是为了躲开气泡窗——可真碰上上一次运行没退干净、进程组里多出一个比题有据窗口还大的临时空白窗口时，挑中的就是它。

那个临时窗口随后自己消失，程序便认为「用户已经把窗关了」，当场停服务退出去；而真正开着、又连着一个已经死掉的服务的题有据窗口被留在屏幕上。老师看到的就是：点了退出，窗口还在，页面白了。实测复现过，窗口确实留在屏幕上。

现在先按标题认：题有据窗口的标题永远带「题有据」三个字，气泡窗和临时窗没有。等着窗口出现的那段路还多一道——前一半的宽限期只认标题，等的就是页面把标题填上那一刻，而不是随手抓一个窗口回来。

## 1.25.37

**面板里加回「定位题目」；回到顶部改成审核界面那颗；搜索框不再独吞整条顶栏**

老师三句话：应该加上定位题目的按钮；回到上方的按钮可以和审核界面的那个一致，鼠标移过去他才会显示出来；搜索框太长。

**一、右侧面板加了「定位题目」。** 点一下，左边列表滚回这道题的位置，并且让那道题亮一下。题本来就看得见的时候，这颗按钮自己藏起来不占地方。

1.25.19 曾经把「定位题卡」当废话删掉——那时候卡片就在眼前，伸手能点。现在这个面板是用来核对 AI 标签的，干完活眼睛已经在面板上，左边那道题往往早就滚出屏幕了。同一个动作，当时的判断在那个界面成立，在这一个不成立。

题还没加载出来时（比如还在后面几页），按钮不会干说「找不到」，而是写清要滚到底或点「加载更多」。

**二、右下角「回到顶部」改成审核界面那颗一样的图标钮。** 原来是个写着「回到顶部」四个字的胶囊，滚过去就一直杵在右下角。现在改成 42×42 的圆形箭头，两页长得一样了。

按老师的原话「鼠标移动过去他才会显示出来」：默认给一点透明度，鼠标进到这一块才实起来。不做成完全看不见——那样触屏和键盘就再也找不着它了，所以键盘 Tab 过来同样会变实。

**三、搜索框不再占满整条顶栏。** 量过：1520 宽的屏上它一个人占 1077 像素，顶栏里只剩一颗标签管理按钮，搜两个字用不着这么宽。现在封顶 560 像素；窄屏仍旧撑满，那边本来就不够分。

## 1.25.36


**上传时不再问「这是一份试卷还是一本书」**

原来上传区要先选一个。现在改成程序自己判断，判错了在「试卷操作」里能改回来。

分界是 40 页：单份试卷极少超过，教材和讲义都远超。40 页以上按书/讲义处理——**本机不自动切题，原页整份保留**，因为书里每章重新编题号，硬切会把不同章节的题并成一条。照片一律按试卷处理。

顺带修掉一件事：书和讲义「保留原页、等你手工框」本来是预期结果，以前会被记成「处理失败」，让人以为文件有问题。

重复文件的检查挪到了判断类型之后——同一份文件按卷和按书是两个不同的东西，判断完再查重复才对。

## 1.25.33

**筛选行不再吸顶**

原来是筛选行和批量条整块一起吸住，中间出了问题：跳到某道题时题卡会被筛选行盖住一截。现在只有批量条吸住。

## 1.25.31

**题库页加了一整轮操作上的便利**

- **滚到底自动接着加载。** 800 道题原来要点 19 次「加载更多」，每次等 0.3 秒；现在滚到底就续上。
- **「选中全部 N 道」**：按当前筛选去后端只取编号，一次勾上（最多 500 道）。原来一次只能勾屏幕上加载出来的那几十道。
- **按题号排序**加进排序选项。跨资料的题号本来会重号，所以第二排序键仍是资料名，同一份卷里才是真正的「按题号」。
- **滚过几屏以后才露「回到顶部」**，免得刚打开就挡着题。
- **后台刷新只读有任务的那几道题。** 原来 AI 在跑的时候，每隔几秒就把屏上几百道题整屏重读一遍；现在只取那几行回来合并。这条走的是独立的请求，不碰主列表的状态。

## 1.25.29

**抽屉里只剩「去哪一页」这一组**

组卷草稿搬进了试题篮（组卷时接着备课的地方），快捷键设置 → 帮助里已有、这一页按「?」也能打开。既然只剩一组，就不摆组标题了。

当前页除了浅绿底和左边一条绿条，右边再写一个「当前」两个字——色觉不敏感的人也分得清。

题库页原来常驻两条快捷键提示条外加一个「恢复操作提示」按钮，三样加起来横在题目上方，眼睛得先扫过它才看得到题。内容设置里都有，这一页不再挂常驻提示。

隐私说明原来是一段四行的长句，几个生词挤在一起，拆成三条短句，一条只说一件事。

## 1.25.27

**标签筛选不再用系统那个灰框**

原来是个系统自带的多选列表框：点一下选中、按住 Ctrl 才能多选、鼠标划过还会留一条深色高亮——看起来就是一个灰盒子，点一下题目就少了一半。

换成带勾选框的一排：能多选、看得见选了哪几个、取消就是再点一下。

另外两处实际用起来才烦的地方：

- **勾一个标签，列表不再跳回顶部。** 勾完要重新读一次题库、列表重建，原来滚动位置和键盘焦点都丢，勾到靠下的标签就得重新翻。
- **折叠的题卡上直接显示短选项。** 选择题的题干常常只有一句「下列正确的是」，光看这句认不出是哪道题。选项很长、或选项本身带图时仍然折叠，不然一张卡能占掉半屏。

## 1.25.26

**修掉一个一打开就可能白屏的崩溃**

知识点标签功能没开（这是默认状态），题库里又有没打标签的题（几乎每个用过一阵的题库都有）——这时候打开题库，整页白掉，屏幕上只剩一行英文「Cannot read properties of null」。分栏时把一个空值当成了节点。

之前那些检查全是「源码里有没有这句话」，一条都跑不到这里，所以全绿也没拦住。这次补了一条**真把那段代码跑起来**的测试。

还有一处：没开「AI 参考答案」时，面板里根本没有处理答案的入口，折叠条却照样写着「N 题没答案」——点开找不到任何能处理它的地方，等于把老师引到死路。现在有入口才报这个数。


## 1.25.25

**筛到 0 道题时，标签框里显示的是一串内部编号**

装好 1.25.24 复验「更多筛选」面板时拍到的：筛到 0 道题，标签那一栏写着「已选标签 · 531aebeb6」。

那串数字是数据库里的标签编号，不是标签名字。现在列表接口额外带上当前正选着的标签叫什么名字（不受筛选影响），标签框显示名字。名字确实查不到时（标签已被删除）写「标签已被删除」，不再拿编号冒充。

查名字那一步只认编号。`tag` 是按名字筛的老写法，值是中文标签名，把它塞进编号查询会把整个列表页打成 500 —— 后台全量当场报了两条 `badly formed UUID`，已修并补了测试钉住。

## 1.25.24

**「更多筛选」不再随着筛选结果改格局**

老师第三次提这一块：「这个界面啊不够稳定啊，我选择了两三个标签之后，这个界面就变了，格局就变了。」附的截图上题型、谁审核的、有没有答案的数字全变成 0，而「谁审核的」那张卡片是凭空冒出来的 —— 它把下面所有卡片往下顶了两行。

两层根因，缺一不可：

- 每一维的数字都是「换到这一维后还剩多少题」，所以筛选一变数字就变（数字变本身是对的）；
- 界面有条兜底规则「别把这里本来还有什么一起收走」，筛到 0 时把整组顶出来 —— 而「谁审核的」这一维在题库里从来就没有过数据。

修法：新增「题库事实」这一组数（有没有 AI 审核入库的题、有没有缺答案的题、有没有打上正式标签的题），走全库统计不受任何筛选影响；卡片出不出现只认它。保留「当前正选着的那一维永不消失」这条逃生口。筛不到标签时多选框写「当前筛选下没有可用的标签」，不留一个空盒子。

装后实机复验三种情形：筛到 1 道题、筛到 2 道题、筛到 0 道题，六张卡片的名称、所在行、横向位置与筛之前逐个比对，**一个像素都没动**。

## 1.25.23

**面板出屏幕了；待办按钮分成两栏**

两件都是老师发截图指出来的。

**一、「点开更多筛选，这内容都出了屏幕了都」。** 这是 1.25.22 带出来的：面板原先以「更多筛选」按钮为定位基准、按它右缘对齐；1.25.22 把按钮往左挪了 700 多像素，面板跟着甩到屏幕左边 276 像素外，题型、排序、有没有答案、标签关系全被切掉一半。1.25.22 只量了间距就发版，没打开浮层看。

修法不是逐个断点打补丁，而是**把定位基准上移一层**（去掉按钮自己的定位，让本来就有定位的筛选行当基准），宽度跟着基准走，于是「按钮挪到哪、窗口多窄」都出不了屏幕。

**二、「这么多按钮无非分成两类，一个处理答案，一个处理标签，给它分为别类。」** 待办面板改成标签栏／答案栏两栏，中间有分隔线；每颗花钱按钮上带一枚「AI」小标，1.25.21 那两个组标题退役。

## 1.25.22

**筛选行上两个控件之间，还剩 395 像素空地**

1.25.21 把筛选行第一列从「撑满」改成「按内容」，以为空地补掉了。装上实测仍剩 395 像素。

根子在于 `auto` 轨道：一方面它的最大值确实是按内容算，另一方面 `auto` 同时又是**能被对齐方式撑大**的那种轨道。所以「列宽写 auto」这句话没错，只是没钉住真正发生的事。两条一起写才成：列宽取「按内容」的最大值 + 内容贴到行首。

**没有改写已发布的 1.25.21**，另出这一版，好让发布记录保持诚实。

## 1.25.21

**免费的两个筛选被 AI 排队锁死；花钱与不花钱一眼分得开**

对手上一版做了一轮对抗式审查，查出四处，一处是真 bug：

**真 bug：AI 排队时，「来源」和「更多筛选」跟着变灰，点不动了。** 锁按钮的代码有两段循环，管的是有重叠的两组按钮、判据还不一样，**后写的赢** —— 于是本该只锁 AI 那几颗的逻辑，把两个免费筛选也锁了。修法是让筛选组不再落进那组按钮的范围里。

另外三处是「看得见但分不清」：

- 五颗按钮长得一模一样（同样大小、同样圆角、透明底、连边框都没有），唯一区别是 AI 三颗前面多个加号。改成两组各加可见组标题，花钱那组加实线边框。
- 折叠条和按钮是同一件事却两个名字（「建议待采纳/没打标签」对「AI 建议待核对/未标知识点」）。统一成「等你核对/没知识点」。
- 「只处理当前这批」没写代价。改成把次数写出来（不筛的时候是 807 次 AI 调用）。

**查清了一处不是 bug 的：**「未标知识点」这个词是对的。标签分知识点/解题方法/自定义/历史四类，这个筛选只排除知识点类；一道题打了「解题方法」没打「知识点」，确实还算没打知识点。改成「未打标签」会撒谎。

## 1.25.20

**「让 AI 提标签建议」的按钮找不到 —— 其实它一直都不在那儿**

老师问：「我想让 AI 提一下标签的建议，我发现好像没有这个按钮啊。」

量出来是这样：

- 那个按钮**只在勾了题之后才出现**。不勾题，页面上一个入口都没有。
- 勾题之前唯一的 AI 入口，是批量行右边那个折叠着的小条，写着「批量补标签和答案　要花额度　3 项」。名字说的是"补"不是"提建议"，警告还占了半个名字，**整屏没有一处出现过「让 AI 提标签建议」这句话**。
- 另外两件「还有活没干」（439 题建议待采纳、805 题没打标签）挂在筛选行上，和上面那个折叠条本来就是同一件事，却分在两行、两种长相。

顺带查清了一件要紧事：**建议早就提好了。** 全库 807 道题里 439 道已经有建议，其中 412 道现在就能采纳；真正还没生成过建议的只剩 1 道。采纳的位置是筛选行的「AI 建议待核对 · 439 题」→ 点任意一道题 → 右边面板上每条建议后面就是「采纳 / 拒绝」。

这一版按老师选的做：

1. **筛选行只留「来源」和「更多筛选」**，空掉的两列格子一并从排版里拿掉——留着会变成两道空缝，把「更多筛选」推离来源。
2. **三样待办收成一处折叠条**，名字上直接把那三样数出来：「还有活没干　439 题建议待采纳 · 805 题没打标签 · AI 能补 3 项」。折叠起来的东西要让人看得见里面有什么。「要花额度」从名字里挪走 —— 那是警告不是动作，挤在名字里只会让人认不出这是干什么的；挪进展开后的第一行和每颗按钮的悬停说明。
3. **「AI 建议标签」改成常驻**：没勾题时灰着，鼠标放上去说清要先勾什么；功能没开或 API 没配时同样留着按钮，说清去哪儿开。以前是藏起来，藏起来等于没有入口。

合成一处以后有个坑差点踩上：锁按钮的那一处原来用一网切的写法，会把新搬进来的两个筛选入口一起锁掉，筛选在「已选题」视图里就再也点不动了。测试专门盯着这个。

## 1.25.19

**题库页再精简一遍：右边那块不再把左边抄一遍**

老师发了题库页截图问「能不能再精简一下」。先量了那一屏，发现右边那块面板基本是左边题卡的复印件：

- 题号、题型、试卷名，面板上都有一份，左边题卡上也有一份；
- 还有一个折叠的「查看当前题面」，点开之后整道题连选项带公式渲染了第二份；
- **同一屏之内，试卷文件名出现了 17 次。**

还有两条是废话：「当前选中」和「定位题卡」—— 这两条合起来是在说「这里讲的就是左边那道题」，而那道题本来就绿框标着，伸手就能点。

面板现在只留真正能做的事：整理标签，加一个折叠的「题目信息」（核对状态题卡上没有）。强调竖线从标题挪到了标签区头上，面板看着仍然知道是在讲当前这道题。

顺带把面板上已经删掉的东西从文案里也拿掉 —— 开关的悬停说明原来写着「这里才有它的来源」，面板里已经没有来源了，承诺一个不存在的东西比不说更糟。

**试卷名同一张卷只写一次**

一张卷连着几十道题，原来每张题卡都写一遍卷名。40 张卡的一屏里写了 17 次。现在一串里的第一张写，后面几张不写 —— 实测降到 3 次（那一屏里有 3 张卷）。

判断刻意放在渲染循环和「展开题面」两处，而不是建卡的时候：题卡是复用的（签名没变就拿旧节点），展开题面还会整张换掉。埋在建卡函数里，上面那张被筛掉之后这一张会从「不写」变成「要写」，而它自己并不会重新建。

**顺带修：一个标签都没有的新库里，面板上会挂着两张空卡片**

1.25.18 为了让每张卡片竖排，给每个孩子都写了 `display: flex`。作者样式压得住 `[hidden]` 自带的 `display: none`，于是标着「先藏起来」的「标签」「常用筛选」照样露出来。之前只给「卡片里包着一个空维度」写了隐藏规则，漏了「卡片自己带 hidden」这一种。实测把这两张标成先藏起来，现在确实藏住了。

## 1.25.18

**「更多筛选」打开是一堆控件挤在一起，看着不像样**

1.25.17 把题型和排序收进了「更多筛选」，顶上那一行是干净了，可这块面板本身没跟着收拾 ——
老师打开一看，题型那排标签的最后一个「解答题 629」右边紧贴着「排序」两个字，排序的下拉框又孤零零飘到下一行右端；有没有答案、标签、标签关系、常用筛选各占各的列，没有一条统一的竖线；标签那个多选框还是系统灰列表框，和旁边的圆角控件不是一个世界。

量出来面板 680×311，七块的高度是 30 / 61 / 35 / 105 / 61 / 96 —— 没有任何节奏。

现在每个筛选项一张卡片：标题在上、控件在下、卡片之间间距一致，两列对齐；题型和常用筛选最宽，独占一行。窄屏自动收成一列。

顺带补了两处：

- 「有没有答案」和「谁审核的」原来只有读屏用的名字，屏幕上没有标题，夹在有标题的控件中间像低一档的东西。补上可见标题，并且这个维度没数据时标题跟着控件一起消失，不留一个空壳。
- 标签那个多选框撑满卡片，否则还是原来那个窄窄的系统灰框。

这条是实机才发现的：写完一看「谁审核的」那张空卡片还杵在面板里 —— 我给隐藏空维度的那条规则少写了一层选择器（卡片是筛选面板的子元素，不是它的直接子元素），整条规则静默失效。少写一层 CSS 选择器不会报错，只会不生效。

## 1.25.17

**题库页收拾干净：去掉一个关不住的按钮，三行控件并成一行**

老师在真机上指出来的两处，都先量过再动手。

**一、顶栏那个「题目详情」按钮是废的。** 它和右侧面板里的「收起」是同一件事，两个入口；更关键的是宽屏上点任何一张题卡，面板都会自动弹回来（`selectInspectorQuestion` 里写死了 `setInspectorOpen(true)`）—— 按它关掉，下一点题卡又回来了，根本关不住。窄屏上它是唯一能打开浮层的入口，所以只在宽屏藏起来，面板里那个「收起」留着。

**二、看到第一道题之前有三行控件、21 个。** 用户选了更彻底那版：题型和排序一起收进「更多筛选」，明面只留一行（来源 + 两道待办 + 更多筛选），有筛选时才在下面多出那行标签。题型筛选用着的时候本来就会在 `#activeFilters` 里显示成「题型：单选题」，搬进折叠板不会丢 —— 实机点了一次：807 题变 90 题，标签照常出现。

量完的效果：同一屏从 21 个控件降到 12 个，从三行筛选降到一行。

顺带修了两处搬动带出来的问题：题型不再是筛选条的直接子元素，那两条贴边距的窄屏规则已经匹配不到，删干净；窄屏上原本有一条 `.library-filterbar .library-select span { display: none; }` 用后代选择器，会把「更多筛选」里「标签关系」「常用筛选」两个下拉的前字一起藏掉 —— 藏了就等于没有名字，改成只藏筛选条上直接的那一个（来源）。

两条旧测试跟着改了：它们原来查的是「来源、题型、排序、更多筛选四个挨在一起」的先后顺序，顺序一变就红；可它们真正要说的是「这四个都在题目上方的筛选条里、不在侧栏」，搬进折叠板之后这句话照样成立。改成查归属，不查先后。

## 1.25.16

**主按钮灰掉也不说话；草稿菜单里摆了两个其实一样的入口**

把组卷预览剩下的「更多排版」和「草稿」也走了一遍，又量出两件事。

**一、「导出 Word」和「导出 PDF」也是灰着不解释。** 1.25.15 只给「分别导出题目卷与答案卷」补了悬停说明，把这两颗漏了 —— 偏偏它们是这一屏最常按的两颗。把「输出内容」选成「答案与解析」、再把 AI 参考关掉，答案一下子全没，三颗按钮一起灰，鼠标放上去一个字都没有（`title=''`、`cursor: not-allowed`）。现在四颗导出按钮按四种原因各说各的：正在忙 / 选了答案卷可题没答案 / 有题没载入 / 有图表排不进一张 A4；版面真报错时，悬停就把那条错原样说出来。

**二、「保存草稿」和「复制为新草稿」在没打开草稿时是同一个操作。** 读代码确认的：`copy` 只影响 `existing`，而没有草稿时 `existing` 本来就是空的 —— 两颗按钮发的是同一个请求、同一份内容。同一件事摆两个入口，第一次用的人只会愣一下。现在没打开草稿时「复制为新草稿」不出现，真打开了一份才出现（那时候它才有意义：另存一份，原稿不动）。两颗按钮的悬停也各自说清自己：保存那句会点名覆盖的是哪一份，复制那句会点名原稿不会被动。

这一处还改了做法。原先是让同步函数去藏那颗按钮，测试里直接调同步函数也就过了；实机复验才发现**刚打开预览那一帧它还露着、悬停是空的** —— 那一刻没人同步过。改成把正确的初始状态直接写进页面（默认就藏着，保存那颗默认就带着悬停说明），错的初始状态根本出不来；测试也顺手断言了页面里写的默认说法和脚本里那一句完全一致，以后改一处不会穿。

## 1.25.15

**组卷预览里有四个控件按不了，页面上一个字都没说为什么**

往篮子里放几道题，点开组卷预览。顶栏的「答案解析」鼠标停上去有解释，**「分别导出题目卷与答案卷」鼠标停上去是空的**（实机量到 `title=''`）。再展开「调整单题」，「本题留白」是灰的，下面那句提示讲的却是「这题另起一页」—— 那是另一个控件。同类的控件有的带解释有的不带，不是设计，是漏了。

四处都补上了：

**一、「分别导出题目卷与答案卷」** 灰掉时按四种情况分别说：篮子空 / 有题没载入 / 题没答案 / 可以导了。四句话互不重复，说的都是「为什么按不了」或者「按下去会怎样」。

**二、「输出内容」里锁着的「答案与解析」** 一项同样零解释，而被锁的原生下拉选项连悬停都不给，比按钮更没辙。所以那句话里把两个按不了的入口一并点名：哪个按钮、哪个下拉项。

**三、出路写进那句话本身。** 以前只说「没有原卷答案，可选择附上明确标注的 AI 参考」，等于让人自己把这句话和灰着的按钮连起来。现在明说「要等打开上面的『附 AI 参考（未核对）』才能用」。实机照这句话去做，按钮真的会解禁，状态随即变成「4 题均有答案或解析。」；AI 参考用不上时，改口指向顶栏真正管用的「答案解析」。解禁之后那句话整个消失 —— 说了没用的话，下次就不信了。

**四、「本题留白」和「这题另起一页」各说各的。** 这两个锁不锁是互不相干的事，挤在一句提示里，读的人猜不出哪句说的是哪个。现在两个控件各自带解释：留白只对解答题有用、答案紧跟题后不留白、第一题本来就在第一页。原来那句「首题已在第一页，无需另起页。」只覆盖了后一件，留白为什么灰着一个字没提。

另外把「更多排版」「调整单题」两个折叠条从 20 像素加到 30 —— 侧栏里唯二没有高度的点击区，隔壁「清空试题篮」是 34 像素。加高时保留 `display: list-item`：改成 flex 会让 Chrome 把折叠三角去掉，而全应用的折叠条都有三角。

## 1.25.14

**篮子里那三行，一行是 57 像素，另外两行是 40**

在篮子里真放了三道题，按真人路线走这一屏。三行题目行量出来是 57px / 40px / 40px —— 明显参差。查下来两个毛病在**同一行**上：

**一、「第 4 题」印了两遍。** 粗体行已经写「第 4 题 · 单选题」，下面那行又写「初三特殊的平行四边形(二次过关).pdf · 第 4 题」。

**二、文件名那行可以在任意位置断行。** 试卷名字一长，「· 第」留在上一行，「4 题」单独掉到下一行 —— 屏幕上就是文件名后面挂着一个孤零零的「第」，下一行才是「4 题」。行高参差就是这么来的。

现在下面那行只说「这道题出自哪份卷子」，题号不再重复；文件名单行放不下就省略，鼠标停上去能看到完整名字（「初…关).pdf · 第 4 题」）。改完三行实测都是 40px。

**没有把信息删掉。** 「移出」按钮的读屏标签仍然是「移出初三特殊的平行四边形(二次过关).pdf · 第 4 题」—— 满屏都是「移出」三个字的时候，念屏的人靠这句才知道移的是哪一道。

另外顺带钉住了一处将来会漂的地方：题号原来在同一个行里算了两遍（`sourceLocator(item)` 出现两次），今天改回原样打印结果一样、看不出问题，可两处各算一遍就意味着将来能算出不一样的值。现在两行必须用同一个值。

## 1.25.13

**走进空篮子：它叫人把题放进来，却没说在哪儿放。顺便修掉上一版自己造出来的两个数字打架**

**一、空篮子只说「把需要的题加入这里」，没说在哪儿加。**

右边缘有条常驻把手，26 像素宽，上面写着「0」。点开是一块 300×924 的面板，里面只有三行字：一个计数、一个灰着的「清空」、以及「把需要的题加入这里，跨试卷、跨筛选保留。」然后下面是九百像素的空白。

问题是：题卡右下角确实有个「加入试题篮」按钮（那一屏有 40 个），可篮子里一个字都没提它。走进空篮子的人，除了把面板关掉，没有第二条路。

现在这句话是：「篮子是空的。在左边任意一道题的右下角点「加入试题篮」，就会出现在这里；跨试卷、跨筛选都保留。」—— 引号里的按钮名和题卡上写的一模一样，不另起一套说法。

**二、上一版把「待核对」这个数算成了两套，两个数摆到了两个页面上。**

1.25.12 在标签页写「另有 443 条 AI 标签建议等你核对」，而题库页的筛选写着「AI 建议待核对 · 439 题」。443 是**建议条数**，439 是**题目数** —— 一道题可以挂两条建议，两个数都没错，可它们同时出现在界面上，人来回一看只会以为有一个算坏了。

现在标签页直接借用题库页那个函数算出来的数：同一个算法、同一份结果，两个页面必然一致。而且顺带把「其中多少道现在就能采纳」也带上了 —— 实测 439 道待核对里 **412 道现在就能采纳**，另外 27 道对不上现在的标签库、需要重新生成。这个区别以前只在题库页的悬停里说，现在标签页也说。

**边界仍然守着**：一条都不剩时按钮换成「回题库给题目贴标签」，不会叫你去核对零条；题都贴满时整条说明不出现；旧版服务不送这几个数时也不出现，不会显示成「题库 0 道题里只有 0 道贴了标签」。

## 1.25.12

**走标签管理：一整屏「0 题」，却没人说这是怎么回事**

接着上一版的真人路线，这一版走进标签管理和组卷预览。标签管理这一屏量出来的东西很难让人忽略：

打开标签管理，299 个标签，**291 行写着「0 题」**。侧栏里「自定义 0」「收藏 0」。页面从头到尾没有一句话解释这是怎么回事。

只读查了库，事实是这样：

- 已发布的题目 **807** 道
- 真正贴过标签的只有 **2** 道
- 用到过的标签只有 **5** 个（299 个里的）
- 后台已经攒着 **443 条 AI 标签建议**，状态是「待核对」，采纳**不花钱**

也就是说，走进这一屏的人看到的是一整屏 0，却无从判断是统计坏了还是题真的一道都没贴；更没有人告诉他，程序里已经躺着 443 条可以直接采纳的现成建议 —— 那恰好就是让这些 0 变成真数字的一步，而页面上一个字都没提。

**现在列表正上方会先说清楚现状，再给出唯一走得通的那一步：**

> 题库 807 道题里只有 2 道贴了标签，所以下面几乎都是「0 题」。另有 443 条 AI 标签建议等你核对，采纳后直接贴上，不用花钱。

配一个按钮「回题库核对这 443 条 AI 标签建议」。点下去会先把标签管理收起来，再回到题库并直接筛出待核对的那一批 —— 不用人自己再找一遍筛选条件。悬停会说明「采纳这一步不再调用 AI，也不消耗额度」，免得被当成又要花钱的生成操作。

数字不是写死的：题库里每道题都贴了标签、或者一条建议都不剩时，这条说明整个不出现；建议清空后按钮也会换成「回题库给题目贴标签」，不会叫你去核对零条。

**排版上量过一次，不是凭感觉。** 第一版把文字和按钮并排放，实测文本区只剩 771px、12px 字号一行最多 64 个字，而句子 66 个字 —— 第二行只挤得出三个字，看着像坏行。改成上下排，文字占满整行，在 1280 和 1560 两种窗口下都是一整行。

## 1.25.11

**接着走录入审核页：同一个数字说了两个名字，一屏里摆着两句互相打架的话**

上一版走了题库和设置页，这一版接着走审核页。走的办法还是先量再说 —— 量出来的事实摆在下面，不是看代码猜的。

**一、卷子名字旁边写「已入库 25」，正下方那条彩色细线却说「不用再看 25」。**

左边列表每份卷子下面有一条 3 像素的细线，绿的橙的。鼠标放上去，以前回答「不用再看 25 · 还要看 0」。可同一份卷子的上一行字明明写着「已入库 25」—— 同一个数字隔十几像素换了两个名字。而且「不用再看」这四个字整个界面上再没有第二处，用户根本不知道是不用再看原卷、不用再核对，还是不用再入库。八份卷子全都是这样。

现在悬停直接说清楚这条线是什么、颜色代表什么：「这条细线是这份卷子的进度：绿色 25 题都处理完了，没有还要看的题。」还在等的卷子会说「绿色 9 题已经处理完，橙色 16 题还要看」。审核页顶上那个进度数字的悬停也一起改了。

**二、标题下面写着「还有 4 页没切出题目」，再往下 236 像素写着「全部 25 题已处理完」。**

两句话其实都对：原卷里有 4 页没切出题，而切出来的 25 道题都审完了入库了。可它们挨在同一屏上，一句在卷名正下方（最显眼的位置之一），一句在下面的绿色完成条里，读的人只会看见「还有活没干」和「都干完了」摆在一起，以为程序前后打架。

现在这句自己把关系交代清楚：「原卷另有 4 页没切出题目，不在上面这 25 道题里。需要更多题时可从原卷补齐。」页面上「不用再看」和「尚未自动切出题目」这两个说法已经一个都不剩。

**顺带修了一个会静默失效的门禁。**

`tools/mutation_check_control_wording_truth.py` 用来还原源码时用的是 `write_text()`，在 Windows 上会把整份文件重写成 CRLF。这个脚本同时改两个行尾不同的文件（app.js 是 LF，index.html 和 library.js 是 CRLF），跑一次 app.js 就会从九千多行 LF 变成九千多行 CRLF：diff 全红，还会让靠源码切片当门禁的测试重新失效一次（切片标记写死换行符时 `indexOf` 返回 -1，`slice` 悄悄切出空串，测试照样往下跑）。现在还原走原始字节，一个 bit 都不动。

同一类问题在 `test_processing_progress.js` 里也顺手钉住了：切源码前先确认标记找得到、切片里真的含有目标函数，否则直接停下。

## 1.25.10

**把软件当成人用的走了一遍，三处「看不懂 / 看不出来」**

这一版不是报上来的 bug，是自己按真人路线走一遍走出来的：打开题库、点题卡、开面板、翻设置页、看试卷篮，然后把每个控件问一遍「你知道我是干什么的吗」。

**一、设置 → API 配置 整页不回答「这台电脑现在能不能用」。**

量出来的事实：那一页正文只有 93 个字，内容到 y=320，窗口 1000 —— 下面 680px 是白的，整页就一个「配置 API」按钮。而这台电脑上其实全套都配好了（MinerU、识读服务、生成答案），页面一个字都不说。走进来的人问的正是「缺哪家的密钥」，答案却在另一个窗口里。

现在页第一行直接写：「现在可以直接上传 PDF、Word 或照片，程序先在本机切题。自动切题用 MinerU，已经配好。识读和生成答案用 MiniMax-M3，可以用。」齐了是绿的，缺了是琥珀色，缺哪一家就点名哪一家，还会补一句「不影响上传和手工切题」——让人知道缺了以后还能干什么。

**二、顶栏「题目详情」是个开关，却看不出是开关。**

它一直在变（收起／展开），但字面只有四个字的名称，不写现在开着还是收着，也不说按了会发生什么，鼠标放上去什么都没有。同一个页面上另一个收侧栏的开关就写着「收起筛选栏」—— 两个开关两套说法，读者只能猜。

现在悬停写「收起右侧详情：当前题目的来源、标签和待核对建议都写在这一栏」，收起来以后自动换成「展开右侧详情」。没选中任何题时按钮是灰的，这时会说「先在左边点一道题，这里才有它的来源、标签和待核对建议」，而不是只给一个灰按钮让人猜是自己哪里做错了。状态和说法收在同一个函数里，不会再各写各的。

**三、面板里两行折叠条一高一矮。**

「查看当前题面」是 30px，「题目信息」是 18px —— 并排看得出差一半，18px 那条手指头都点不准。两者是同一种东西，现在一样高。

**顺手修掉一个会自己冒出来的坏**：有两个前端测试是靠源码里 `\n  }\n` 这个串当切片结束标记的。源码一旦被存成 CRLF，这个串一次都匹配不上，`slice` 会**悄悄**切出一段空字符串 —— 少了一个函数，测试照样往下跑，直到那个函数真的被调用才炸，而那时看起来像是新改动弄坏了旧东西。这次就被它绊了一次。现在切之前先统一行尾，并加了一条断言：切出来的片段必须真的含有那个函数。

**验收**：变异验证新增 **9 条**并全部挡住（设置页回到只摆按钮、缺 MinerU 不再点名、永远报「已就绪」、选了没密钥的服务不点名、刷新状态不刷新这行、开关不再说那一栏里有什么、禁用时自称开着、说法退回固定名词、第二行折叠条变回一半高）。真实浏览器实测 11 项全过：设置页第一行有内容且颜色分档；开关的悬停说明与状态始终一致，收起后那一栏真的消失；两行折叠条都 30px。前端 113、启动器 134、后台 2245（skipped=6）全过。

## 1.25.9

**空格是全屏看题的开关：进去，再一下出来**

1.25.8 按空格能进全屏看题了，但进去之后再按空格会**放大题目** —— 那是我照你上一句「无法放大题目」自己接的，你的本意不是这个。

空格在这套软件里本来就是「打开／关掉那个对照窗口」的键：审核界面里按空格是放大对照原卷，再按一下退回题卡。1.25.7 那个把空格改成「放大」是接错了线，现在接回去：

- 题库页选中一道题，按空格打开它的全屏看题；
- 在全屏看题里按空格，退回题库，焦点回到这张题卡的「全屏看题」按钮（实测焦点落在题卡底栏那个按钮上）。

放大改回它本来的办法：工具栏的「＋」「－」、按住 Ctrl 再滚滚轮、按 `0` 回到适合宽度。放大键的悬停说明里写的是「也可以按住 Ctrl 再滚滚轮」，不再说空格。返回按钮上写成「返回题库 · Esc / 空格」，两个键都写在明面上。

空格在别处仍然是老样子：焦点在按钮上照旧是按那个按钮；在「看答案」那条折叠上按空格是收起答案，不会把窗口关掉；搜索框里照旧打空格。

**验收**：变异验证 27 → **29 条**并全部挡住。盯这一条的两条换掉了：「空格在里面不再退出去」「退出去时不挡页面跟着滚动」；另加「空格改成放大而不是退出」「返回按钮不再写空格也退得出去」。真实浏览器实测 16 项全过：题库页按空格弹出第 19 题且缩放仍是 100%，里面再按空格退出来、页面滚动恢复正常、焦点回到题卡；焦点在「看答案」上时空格是收起答案而不是退出；焦点在「全屏看题」按钮上按空格打开、再按一下退出。前端 113、启动器 134、后台 2245（skipped=6）全过。

## 1.25.8

**题库页按空格进不了全屏看题**

你在题库列表上点了一道题（右侧「当前题目」跟着换成了它），按空格，什么也没发生 —— 这一页原来只认「/」和「?」两个键，空格是空的。按下去像软件没反应。

现在：题库页选中一道题，按空格直接打开那道题的全屏看题，Esc 回来时焦点回到这张题卡的「全屏看题」按钮。

空格在别处仍然是老样子，没有被抢走：

- 焦点在按钮上（题卡底栏的「全屏看题」、「更多」折叠条等），空格还是「按一下就执行」那个意思 —— 实测在「全屏看题」按钮上按空格，打开的正是那道题。
- 焦点在搜索框里，空格照旧打出空格（实测输入「方程 根」成功）。
- 一道题也没选中时不拦空格，空格仍然是往下翻页；程序不替你挑一道。
- 中文输入法组合输入、按住不放、Ctrl／Alt／Shift 类组合键都不触发；标签管理窗口和组卷预览打开时也不触发。

全屏看题里的空格仍然是放大（1.25.7 的行为），快捷键说明和使用指南里的话都跟着改了。

**验收**：变异验证 19 → **27 条**并全部挡住，新增 8 条盯的是这一条路径（列表页空格不再打开全屏看题 / 打开的是别的题 / 没选中时替人挑一道 / 被按钮和「更多」折叠抢走 / 不挡页面跟着翻页 / 无视组合键和输入中 / 说明里不再说这个键 / 题库页干脆不认空格）。真实浏览器实测 10 项全过：选中的第 19 题按空格弹出「第 19 题」，答案仍收起，列表没跟着翻；搜索框里打「方程 根」正常。前端 113、启动器 134、后台 2245（skipped=6）全过。

## 1.25.7

**全屏看题：空格放大题目，答案等你点一下再看**

两个都是你实际遇到、而且都不该你发现的毛病。

**空格按了没反应。** 全屏看题原来只有 Ctrl＋滚轮能缩放，工具栏上摆着「−」「＋」两个小按钮，看板里的快捷键说明里也只写了 Ctrl＋滚轮。空格在这套软件里本来是「放大」的键（审核界面对照原卷就是空格），你顺手按一下，屏幕上什么也不会发生。现在空格直接放大一档，和工具栏上那个「＋」一模一样；按 `0` 回到适合宽度，配图也跟着回到版心以内。焦点在按钮或「看答案」那条折叠上时，空格仍然是「按一下就执行」，不会被抢去放大。

**一打开就把答案摊在题面下面。** 你是来看题的，答案却占着题面正下方一大块。现在答案收进「看答案」里，和题卡同一套说法和外观，自己点一下才显示；这一轮浏览里点开了，翻到下一题不用再点一次，但从题库重新打开一道新题，又是收起的。一点答案都没有的题不摆这个按钮 —— 点开是空的，比压根不点更像出了故障 —— 直接写一句「原卷未提供答案与解析」。

打开全屏看题时，键盘焦点现在落在题面而不是「返回题库」上。这一点是被逼出来的：焦点留在「返回题库」上的话，你一按空格会先把窗口关掉，那比不响应还糟。

**验收**：变异验证新增 **19 条**并全部挡住，包括「空格不再放大」「放大时不挡页面跟着滚动」「空格不再拦按钮和折叠上的空格」「切题时把已经点开的答案又合上」「没有答案也摆一个点开是空的『看答案』」「『看答案』建了却没落进看题的那块白底」「打开后焦点仍停在『返回题库』上」。前端测试 113 条、启动器 134 条、后台 2245 条（skipped=6）全过。

## 1.25.6

**右侧详情面板下面空着 97 像素，却要你点一下才能看见 AI 建议了什么**

量出来的事实：标签区底边在 412，面板底边在 509，中间那块空着没放任何东西。而同一屏里就摆着一个「AI 有 3 条建议待核对 · 去核对」的按钮 —— 想看 AI 到底建议了哪几个标签，得先点开另一个窗口。

更麻烦的是：**「核对」这件事本来就是被拆开的**。右侧面板只给一个入口，剩下全在标签窗口里：看建议要点一次，勾选、采纳、拒绝、改名全在那边。于是「改个名再采纳」要在两个地方之间来回跳。

- 现在整套核对都在右侧面板上就地做完：AI 建议了哪几个标签、每个为什么、整题还是第几问、勾选框、「采纳 / 拒绝」，打开就能看、点就能办。「去核对」按钮消失了 —— 它只在一条建议都画不出来时才作为兜底出现。
- 面板上那块空白从 97px 变成 1px，没有纵向或横向溢出。
- 标签窗口不再重复摆第二份清单，只留一条「去右边面板核对」，点一下就把面板切到那道题并滚到建议处。两处内容看两遍，还得对得上两份，改一处另一处就过期 —— 这才是该避免的重复。
- 界面上凡是还在说「采纳在这个窗口里」的说明都改了，免得把人引到没有按钮的地方。

**验收**：浏览器验收新增一组直接量真实渲染 —— 面板上确实列出了建议、确实没有「去核对」按钮、采纳/拒绝/批量按钮都在、改名入口没有挤在面板上、面板既不纵向也不横向溢出；窗口里建议卡、勾选框、采纳/拒绝、批量按钮**全都不许有**，且必须有一条指路按钮。变异验证从 24 条增到 **29 条**，新增五条分别盯：面板又把建议藏回按钮后面、窗口又画一份、窗口指错地方、窗口的说明改回旧话、跳转时清「已渲染」标记的顺序反了（反了等于没清，面板不会重画，也就滚不到）。

## 1.25.5

**题库页的按钮一屏二十几个，看久了只觉得乱**

量了一遍才发现，乱的来源不是数量，是三处视觉上的自相矛盾：

- **题型那六个按钮平分整行。** 「判断题 0」这种一格里空着一大片，一屏十二个数字再配上大片留白，扫不出重点，只觉得吵。
- **待办入口挂着放大镜图标。** 「AI 建议待核对」「未标知识点」其实是**筛选**（点了就把列表筛一遍），不是搜索。挂个放大镜一眼就像「去搜一下」，和下面那排纯文字的题型对不上 —— 于是同一屏里出现了三种筛选长相。
- **批量入口成了全场最扎眼的那个。** 上一版把它改成实心主色，解决了「藏得深」，却又在一屏浅灰细线里变成视觉焦点。可它恰恰是这一屏里**最贵、最不该随手点**的按钮：每题花一次额度。

- 题型按钮改成按内容宽度排，左对齐，不再平分；900～1920px 都不会折行。
- 待办入口去掉放大镜，改成和题型同一套文字筛选：平时安静、灰的，选中才加粗加绿下划线（和点题型完全一致），鼠标放上去仍然说明筛的是什么。
- 批量入口平时和「更多筛选」一样低调；**只有 AI 真的在逐题处理时才亮成主色**，也就是「该看它」的时候它才显眼。

**验收**：变异验证新增四条——把批量入口改回常驻主色、让它不再随处理状态亮起、把题型按钮改回平分、把放大镜加回去，每一条都必须失败。浏览器验收新增两条直接量：没有活干时批量入口的底色必须和「更多筛选」完全一致，以及待办入口和题型筛选上都不许再有图标。

**顺手挖出来的：1.25.3 那个「正在排队…」扛不住刷新**

验收脚本本来隔三差五挂一次，一直以为是环境抖动。连着抓了三次错误才发现是两个不同的病，其中一个是**上一版功能自己的漏洞**：

- 排队登记要好几秒，这期间界面会自己重画（题数回来、定时刷新），按钮节点会被换成新的。而「正在排队…」这几个字当时只写在**点下去那一个节点**上，一重画就没了 —— 按钮重新变回原名、却仍然点不动，正是 1.25.3 要消灭的那个「以为卡死」的老样子。所以它平时怎么测都测不出来，只有在排队那几秒里偶发。
- 现在「排队时按钮显示什么」和「按钮能不能点」一样，只由那一处统一说了算，重画多少次都会重新写上；面板上那一行每秒的打字也改成每次重新找当前那一个，而不是抱着旧节点写。
- **认「刚才点的是哪一个」靠的是渲染时就写死的标记**，不是那个节点（会被换掉）、也不是按钮名（里面带着题数，重画后会变）。这里第一版写错了一次：三个按钮一起显示「正在排队…」，用户会以为自己排了两队 —— 浏览器验收当场抓出来，已修好。现在只有被点的那个改名字，别的只是被锁住。

**另外：验收工具自己会撒谎，一并修了**

浏览器验收和变异验证都靠在最后打印中文小结，Windows 控制台默认编码打不出「正在排队」「挡住 ✓」这类字 —— 脚本在**所有检查都通过之后**崩在最后一行，退出码变成 1。外面看和「界面坏了」一模一样。同一类毛病在仓库里另有 48 个工具脚本也有，这一版只修了当发布门禁用的这两个。

**验收**：变异验证从 18 条增到 **24 条**，其中六条盯这次修复：重画后不再写排队文案、秒数不再写进被丢弃的旧节点、重画后的面板提示行忘了自己在排队、三个按钮全都在说「正在排队」、按钮不再带稳定身份。浏览器验收不再只查「某一刻在排队」，而是**整段在途时间里不停取样**，任何一刻按钮不说话就算失败。

## 1.25.4

**那个按钮到底叫「批量补标签和答案」，不是「让 AI 批量处理题目」**

1.25.3 把入口从「AI 批量处理」改成了「让 AI 批量处理题目」，还是有人问：批量处理啥呀？名字里没出现真正被处理的东西。

现在叫「**批量补标签和答案**」：和下面两条按钮（「补齐缺的知识点标签」「补齐缺的参考答案」）用同一个动作词，一眼能对上；七个字，一眼扫完。要不要花钱仍然挂在按钮上（「要花额度」），有活干时变成「处理中 N 道」。

配套把验收断言也改成盯住新名字本身 —— 名字这件事连着改了两次，说明它值得被钉住，免得下次又被改回一个说不清干什么的名字。

## 1.25.3

**点了「AI 批量处理」，界面一动不动，像卡死了**

点下按钮以后，软件要先把上千道题一道一道登记进去，这段时间要好几秒到十几秒。原来这段时间里按钮不禁用、不变样、没有任何提示，屏幕上一动不动——你只能以为程序死了，然后反复点。

顺带查出来两件事，都比「没反应」更麻烦：

- **按钮上写的题数是假的。**「补齐缺的知识点标签 · 805 题」用的是「还没打标签的总题数」，可这里面绝大多数已经在等、在生成、或者已经有建议等你核对了，点下去一道也排不上。按钮写着 805、实际排 0，比不给反馈更容易让人以为程序坏了。
- **「补齐缺的知识点标签」和「补齐缺的参考答案」根本没有确认框。**只有中间那条有。一顺手点下去就直接排队、花额度，误点没法撤回。

这一版：

- 点下去的那一下，按钮立刻变成「正在排队…」，同面板其它批量按钮同时锁住，面板上直接打出「正在登记 368 道题，已等 5 秒」。回话以后一样样还原；排不上队也会还原，不会把按钮永久卡住。
- 按钮上的数字改成**真会排上的那一批**。没有需要排的题时按钮自己变灰，悬停说明为什么；左键点它会先弹确认框，写清处理多少道、会不会花额度。
- 排完之后不用再盯着：批量入口上直接显示「处理中 N 道」，做一道少一道。
- 排队本身也快了：清理过期任务原来每道题做一次，整批只做一次；上千道题时这一项单独就省下约两秒。

**另外三处界面**：

- 那个批量入口原来只有「AI 批量处理」四个字，看不出要花钱、也不知道会动多少题，又是个贴在右边缘的浅灰小按钮。现在叫「让 AI 批量处理题目」，按钮上直接挂着「要花额度」，有活干时变成「处理中 N 道」。
- 题型筛选不再折成两行。根因是一批样式选择器把题型那组当成筛选栏的直接子节点，而它在页面里其实是孙节点 —— 规则从来没生效过，于是被自动排版塞进窄格子，左边「题型」两个字被挤成一字一行，右边几个按钮折到第二行。现在明确占满整行，六个平分宽度。
- 你说的双击弹出浏览器复制菜单已经挡掉了。

**验收**：新增变异验证十二条（退回实现后每条都如期失败，且逐条互相隔离）。其中三条一开始是**假通过**——断言量的是测试自己造的替身，不是代码真正算出来的禁用状态；改成让代码自己算禁用、真的按住一次排队请求量「服务端还没回话时界面长什么样」，才真正挡住。浏览器验收新增：题型筛选在 768～1440px 都是一行、批量入口名字自带代价、点下去先弹确认框、确认后请求还在路上时按钮已经变成「正在排队…」、回话后还原。同时修好一条早就失效的旧断言：待办入口藏起来本来就不该改变筛选栏高度，那条以前一直没真跑过。

## 1.25.2

**439 条待核对建议本来全都还能用，却被判成「对不上现在的标签库」**

1.25.0 把标签分组改成章节父标签时，把标签目录的版本号往上抬了一格，但忘了把还在等待核对的建议一起抬上去。结果界面上「现在就能采纳」变成 0，你点任何一条采纳都撞一句「标签目录已变化，请按新目录重新建议」——而实际上那些建议引用的标签一个都没少。

系统自己的规矩写着：新增标签、改名、重新分层级都不算破坏，只有建议引用的标签消失或停用才算。1.25.0 做的正是「重新分层级」，按这条规矩不该让任何一条建议失效。这次补上漏掉的那一步，判据沿用同一套，不另发明标准。

- 完好且题目标签没被改过的建议，版本号自动追平，立刻恢复可采纳，**不用重新生成**。
- 建议引用的标签真的已经停用或删掉的，仍然保持失效，不会被顺手救回来。
- 重新对齐只追版本号，不会替你采纳任何标签。

## 1.25.1

**有待办，题库页却一个提示都不给**

题库筛选栏上有两个入口：「AI 建议待核对」和「未标知识点」，上面的数字就是等着你处理的题数。之前它们被收在「更多筛选」里面，而这个折叠板在没有筛选内容的时候会把整个自己藏起来 —— 于是题库里明明有几百道题等着打标签，页面上却一个字提示都看不见，只能自己一家一家点进去翻。

根因是一次搬迁留下的：2026-10-12 撤掉左栏时把待办入口顺手挪进了「更多筛选」浮层，但没跟着挪它的「什么时候该出现」。

- 这两个入口现在常驻在筛选栏上，和来源、题型、排序并排；没有待办时不占位置。
- 手机上第一行放不下，会自动换到下一行，不会把筛选栏撑破、整页横向滚动。
- 「更多筛选」本身没变：仍要点开才展开，展开成浮层，不推动题卡。

**验收**：新增变异验证五条（退回实现后每条都如期失败，且逐条互相隔离，不会靠上一条的坏状态蒙混过关）；浏览器验收新增一条直接复现原故障的用例——把「更多筛选」藏起来，待办入口必须照样可见。

## 1.25.0

**标签不再有「分组」，只有父标签和子标签**

原来一个标签可以同时塞进好几个「分组」，于是同一个知识点被摊在好几处，分组名和章节名各说各话。现在只剩一条路：教材章节就是父标签，具体标签挂在它下面，还能再往下挂自己的子标签。

- 已有数据自动改好：17 个章节分组变成父标签，原有标签一个不少，「历史标签」那批旧标签不参与转换。升级前自动备份，退回去也还原得回来。
- 初中、高中都教的三个知识点（函数图象、平面直角坐标系、统计图表）两边都找得到，不必为同一个概念建两份标签。
- 标签管理页左边改成按类型浏览：知识点、解题方法、自定义、历史标签四个入口，下面是顶层标签树，展开箭头逐层往下看。
- 给标签挑位置的窗口里，「所属分组」整个去掉，只留「上级标签」；新标签、AI 建议的新标签、模板选择器都是如此。
- 选标签时按章节过滤：点一个章节，看到的是它自己加上它下面所有层级；每行下面还写出这个标签归在哪条路上。
- 追加模板时选的是章节，导入后章节直接成为父标签；撤销会把章节父标签和层级一起还原。

**AI 任务失败提示不再复述已经过期的配置原因**

「标签与答案 API 尚未配置并通过测试」说的是当时失败的原因，不是现在的状态。服务后来配好了，这句话还摆在那儿，人就会反复回去检查已经配好的东西。现在写成过去时，并按当前能不能用分别说：已经配好的，告诉你整批落下的活在哪儿补；还没配好的，才让你去设置。

**验收**：四个浏览器验收脚本（标签界面、标签层级、标签地图、AI 建议）全部改成测新界面并实跑通过；把实现改坏的变异验证五条全部如期失败。

## 1.24.9

**配图排版交给老师决定，导出照搬预览**

组卷预览的「调整单题」里，每张题干配图可以单独缩放（滑块或直接填毫米数，两者同步），整行可以靠左／居中／靠右，指定某张图可以换到下一行。设置随草稿存，只对这一份卷子生效，题库题目不动；题被移出卷子时设置也跟着清掉。第一张图的换行开关锁住——它本来就另起一行。

**预览 = Word = PDF**：预览和 PDF 用同一套分页排版，只有 Word 是第二份实现；两边引用同一组尺寸常量并由前端测试钉住。两种排版路线（挤成一行装表格、一行放不下各占一段）都实测过，宽度、位置和页码逐位一致。

**闪退修复**：导出 PDF 收尾原本用「按进程号连整棵树一起强杀」结束临时浏览器。进程号退出后会被系统分给别人，`/T` 又放大范围，可能连无辜程序一起杀掉，而题有据正是那种父进程——一杀整个软件消失且不留任何记录。现在记下浏览器出生时刻，收尾前核对，对不上就整个不动。

**崩溃可查**：原生崩溃不再让日志留白（启动器、服务与后台处理进程都打开崩溃记录）；「你关了窗口」与「服务自己退了」在日志里分开记并带上退出码——此前两者写的是同一句话，这是查不出根因的直接原因。

**窗口**：去掉系统标题栏并改用整屏模式；最小化从 1.2 秒降到 100 毫秒；重复启动时守住已经开着的窗口，最小化与关闭按钮恢复可用。

**其他**：标签只留一个入口，不再两处各点一次；标签窗口保住可用高度；试卷名折两行；定位句不再被挤成一竖列；`姓名／班级／得分` 那一行居中；配图逐行居中，第二行只有一张图也不再偏左。

## 1.24.0

把 81 条切题与排版修复并进来，全是「卷面不对、题会丢」这类问题。按你什么时候能感觉到分三类。

**已经存在于你题库里的问题**

- 题目跨页后，续页的题面被压成一整段（整卷 149 处）
- 原卷印着的答案混进了题干——学生做卷子时，答案就摆在题后面
- 卷面上印出 HTML 注释和「**做一做**」这类只有机器看得懂的记号
- 图挂错了地方：不在本题范围内的图、配图跑进选择题的 A~D 选项槽、上一题的草稿被当成本题的图
- 卷面表格右侧被印出一条浏览器滚动条
- 搜 sin / cos / tan 搜不到那些题（正体的函数名被整个删掉了）
- 卡面印着「习题 8.6」，搜「习题 8.6」却搜不到这道题
- 教材那批卡都写着「原卷第 1 题」，翻书根本分不出是哪一章；现在带上章节名
- 大题标题上的分值和答题要求不再丢，改为按原卷印的那行来

**导入新卷时才生效，但都是丢题级别**

- 字体里的私有区字符被当成乱码：只要整页出现一个，整页就降级成手工框题——一份真卷 19 题丢了 11 题
- 教材双栏习题只读到左栏，右栏的小问在成品卷上直接消失
- 教材「做一做」「随堂练习」里的题一道都没进过库
- 切题会把一道小问吞掉，卷上印成 (1)(3)
- 同一道题被切两遍，整本停摆
- 下载链接失效存下的 404 页面，被当成一份 1 页的正常卷子收下
- 畸形坐标不再打断整份卷子的处理

**导出排版**

- 答题区被切成写不了字的碎片，成品卷上像「忘了给答题区」
- 题型标成填空题的卡，卷上一点书写空间都没有
- 移出缺题后提示会消失，导出的卷子静默少几道题
- 一整页高的图组会让整卷导出直接失败
- Word 宽表每列等分，把装得下的列一起缩窄；函数名印成 sinx

**另外**

- 教材栏目题（纸面上没有印刷题号）以前会印出「第 0 题」「第 undefined 题」这种翻书翻不到的话，现在没有题号就给栏目标题
- 卡上装的是另一道题、配图挂在题目范围外，这些情况以前卡片还是绿的、旗标是空的，现在会明确提示
- API 设置保存失败时会真正回滚，密钥和设置一起还原，提示改成人话

## 1.23.6

- 同一组数字只显示一次。卷名下面那句「34 道题，32 题需要核查。」和进度条的「2 / 34 已入库」、页签的「需要核查 32」是同一件事说了三遍，现在只留进度条和页签。真正需要单独说一句的状态（处理中、失败、题号乱序、没有题卡、全部处理完）照旧显示文字。
- 删掉进度条那块从来不显示的图例。它在页面里写死了「隐藏」，程序却每次都在往里填「已入库 2 / 需要核查 32 / 识读中 N」。控制台里看着有内容、页面上什么都没有，很容易据此误判。连页面、样式、代码一起删干净。
- 「让 AI 重读这题」补上说明。照片题在题卡上有一个醒目的「重新 AI 识读」按钮并写清了后果，而 PDF 题（题库里的大头）走的是「更多」里那行灰字，以前一点说明都没有：既不知道它会替换掉现有文字，也分不清和「框选识读」的范围差别。鼠标放上去现在会说明它重读全部片段、改过的地方会先问你、只纠一小块请用「框选识读」。

## 1.23.5

- 打开一道题的标签只剩一个地方：标签窗口里从上到下三块——**已经在这道题上**（点 × 拿掉）、**AI 建议的**（在原地核对，采纳后就地变成正式标签）、**想加的**（搜索标签库，或新建）。以前 AI 建议另在右侧摆一套采纳/拒绝，同一个决定有两个地方能点，两边各点一次还会打架。现在右侧只留一个入口：「AI 有 N 条建议待核对 · 去核对」。
- 标签窗口加高，三块各自带标题，「新建标签」归到「想加的」那一块里，不再悬在中间。

## 1.23.4

- 修数据损失：新建一个标签不再把你全部待核对的 AI 建议一笔勾销。早上加两个标签，四百多批建议当场作废——旧逻辑是「目录一变就全部作废」，而新建标签根本不会影响别的建议。现在只作废真的指向了已停用或已删除标签的那几批，其余的自动对齐到新的目录版本、继续可以采纳；调整上下级、改名、分组同样不再牵连它们。撤销一次目录操作后也一并重新对齐，否则那批建议会卡在一个已经不存在的版本上、再也采纳不了。
- 被扫的建议提示语改成人话：原来写「标签目录已变化；旧建议保留在 AI 标签记录中。」，现在写「标签目录已变化，旧建议已按本次改动重新核对。」

## 1.23.3

- 旧标签重新启用后再也不用去挑上级了：AI 提议一个名字时如果你的库里本来就有这个标签（只是以前没启用），建议卡片会直接说「你的库里已经有『椭圆』了」，并让你选它适用初中还是高中；采纳即重新启用。改的标签状态会记进操作历史，可原样撤销，退回后仍是原来的旧标签。
- 转正一个旧标签不再把其余待核对建议一并作废。旧标签从来没出现在 AI 看到的目录里，重新启用它只会让相关建议更好采纳，不会让任何建议变坏，因此不计入目录版本变更。真正改动目录结构（新建、删除、改名、合并、调整上下级）时，原有的作废与重新核对照旧。
- AI 把一个已在用的标签当新名字再提一次时，直接认成那个已有标签，不再开一个还得挑上级的重复提案。
- 「AI 建议待核对 · N 题」不再把点不动的算成待办：鼠标悬停会说明其中多少现在就能采纳、多少对不上现在的标签库或题目后来改过标签而需要重新生成；同一道题也不会被重复计数。

## 1.23.2

- 点「最小化」立刻生效：真机上量到原来要等 1.2 秒（请求 20~100ms 就到了，窗口一秒半后才缩），现在约 0.1 秒。启动器把窗口句柄缓存住，不再每秒重新起一个进程去定位窗口，轮询也从一秒一次压到一百毫秒一次。

## 1.23.1

- 窗口改为整屏（kiosk）打开，真正没有标题栏：页面内容从屏幕最顶端开始。1.23.0 用 Win32 摘窗口样式里的标题栏位（`WS_CAPTION`）在这版 Edge 上无效——那条标题栏是浏览器自己画在客户区里的，样式位摘掉后屏幕上仍然在。
- 启动器改为在应用浏览器进程的所有可见窗口里挑面积最大的那个，不再按 Z 序取第一个：同进程里常驻的「无法更新 Microsoft Edge」气泡窗会把最小化和关闭作用到错的窗口上。
- 窗口控制通道（页面右上角的最小化与关闭）行为不变。

## 1.23.0

- 窗口去掉系统标题栏的尝试（1.23.1 换成整屏模式后才真正生效，见上）：右上角的最小化与关闭由页面发出请求、由启动器操作窗口本身。
- 录入终审与正式题库共用同一套顶栏骨架：页面导航统一收进 ☰，品牌图标不再跳回首页，搜索框吃掉剩余宽度，题库页不再同时存在两个试题篮入口。
- 「AI 批量处理」的三个按钮改名成人话（补齐缺的知识点标签 / 只处理当前这批 / 补齐缺的参考答案），鼠标悬停会说明处理哪些题、会不会被筛选影响、会消耗多少额度；确认框同样改成可直接读懂的说明。
- 标签地图在没有任何层级关系的题库上不再排成单列竖线，缩放保住标签文字的可读性，统一加减号并修正搜索空状态的图标。
- 打包测试随 UCRT 过滤同步，CI 恢复完整执行后端与前端测试。

## 1.22.0

- 正式题库标签管理增加可操作的标签地图：逐层展开、搜索定位、多父级关系共享稳定节点，按任一节点找题并包含其后代。
- 从题卡标签可打开局部地图，查看对应题目及标签上下级；明确执行同类型标签替换后，阅读位置和勾选状态保持，操作可撤销。
- 地图浏览、搜索和画布移动不保存标签关系、不调用 AI；目录关系编辑复用现有版本核验、历史记录和撤销服务。
- 保留空目录、模板明确导入、个人分组与知识层级分离、AI 建议经人工核对后采纳，以及审核、原卷校正和 PDF 导出。
- Windows 安装版、便携包、对应源码、依赖源码、校验清单和验收材料见 [1.22.0 发布页](https://github.com/CEHNICA/question-bank-card/releases/tag/v1.22.0)。

## 1.21.1

- 正式题库的搜索、全部题目、试题篮和标签管理移至顶部，左侧栏不再常驻；右侧保留当前题的标签与详情。
- 筛选与批量操作整齐编排，题号成为题卡标题，配图预览更清楚，选中题目使用轻量绿色标记。窄屏顶部排成两行，搜索与标签管理继续可用。
- 公开交付分级标签、个人分组、可选模板、人工贴标及 AI 建议核对：任意层级可贴题，多父级目录与后代筛选保持稳定身份。
- 悬停标签可逐层浏览，点击名称只替换当前这一条关联，支持受保护的撤销和响应丢失后的核实，保持阅读位置。
- 保留审核、原卷校正、拆合历史、人工内容及 Windows PDF 导出修复。升级不强制改动旧目录，也不自动发起 AI 请求。
- Windows 安装版、便携包、对应源码、校验清单与验收材料见 [1.21.1 发布页](https://github.com/CEHNICA/question-bank-card/releases/tag/v1.21.1)。

## 1.21.0（本地验收版）

- 知识点和解题方法支持各自的多父层级；个人分组继续独立整理。任何层级都可以贴题，新增子标签保留旧关联。
- 题卡和详情栏共用悬停校正浮层：箭头浏览上下级，点击名称只替换当前这一条标签，并提供撤销。知识点的相关方法通过添加入口处理。
- 标签管理可以添加子标签、增加或移动某条父级关系、调整相关方法；循环关系会被拒绝。删除父节点保留子标签。
- 全部、任一和排除标签筛选包含所选节点的后代，按题目去重；仅贴父标签的题不会被推断成具体子标签。
- 即时标签修改局部更新题卡及详情，保留阅读位置与勾选；已退出筛选的当前题暂留并注明原因。
- 系统模板增加宽主题、具体概念和方法适用条件，经明确预览导入；升级不自动调整原目录。AI 新建议保存生成目录快照，新标签由人工确定父级后创建采纳。
- 替换、关系修改和撤销均核验版本及唯一请求编号，保护人工内容和迟到结果。保留审核、原卷校正与 PDF 导出修复。
- 本版提供本地验收安装包及便携包，未公开发布，也不自动升级当前安装。使用说明见 [1.21.0 标签说明](docs/releases/release-notes-v1.21.0.md)。

## 1.20.3（本地修正版）

- 采纳或拒绝 AI 标签建议后，题库刷新会保留当前题目的屏幕位置，不再跳回页面顶部。
- 右栏说明当前对应的绿色高亮题卡，并提供“定位题卡”按钮；选中题目使用更清晰的绿色边框和柔和光晕。
- 生成失败时提供就地“重新建议”；不再把所有本机任务异常都误报为 API 密钥或模型配置问题，也合并重复的失败提示。
- 将待核对、未标知识点留作侧栏快捷查看；全库标签建议、当前筛选批量建议和参考答案任务移到题目列表顶栏的默认折叠“AI 批量处理”，展开后以浮层呈现。标签管理保留单独入口。
- 将来源、题型、排序和更多筛选移到题目列表上方；左栏保留搜索、全部/已选切换和标签快捷查看。更多筛选以浮层展开，不挤动题卡；窄屏下筛选项自动换行。
- 常用筛选的保存与删除按钮放在选择框下方并排显示，名称明确标出保存当前条件或删除所选项。
- 保留已有题目标签、建议历史及撤销数据；本版仅供本地验收，尚未公开发布。

## 1.20.2（本地修正版）

- 修复专注模式收起右侧详情后，题目列表仍被旧网格列位置挤窄的问题；收起后题目使用完整可用宽度。
- 移除详情侧栏底部与题卡底栏重复的“查看原卷出处”和“全屏看题”按钮，保留题卡上的操作入口。
- 本版为本地修正版，尚未公开发布。

## 1.20.1（本地验收版）

- 点击题卡后，右栏只整理当前题的标签与 AI 建议；勾选题的批量贴标使用单独入口，并显示操作范围。
- 正式标签以紧凑标签块显示，提供直接移除及撤销；标签信息中的“查找同标签题目”明确执行筛选。
- 修复多标签关系、未标知识点和待核对条件未正确传入查询的问题；从标签查看题目时清除原有冲突标签条件。
- 标签管理改为独立工作区，分组、标签列表和选中标签的信息分别显示；支持多选整理分组、合并及删除。
- 单题标签选择器保留搜索、常用、最近使用和新建标签；模板与清空目录移到标签管理，避免日常贴标时误操作全库。
- AI 建议支持逐条采纳或拒绝，处理后立即收起；保留同一浏览器会话内尚未提交的修改，并在提交期间锁定操作。
- 窄屏点击题卡不再自动弹出遮挡题面的详情栏；通过“标签与详情”主动打开。保留 PDF 导出、原卷校正和人工题库成果。
- 本版仅供本地验收，不公开发布，也不自动升级已安装程序。见 [1.20.1 使用说明](docs/releases/release-notes-v1.20.1.md)。

## 1.20.0（本地验收版）

- 标签目录可以保持空白；系统数学模板只读预览，用户选择分组后才导入，也可从空白目录开始。
- 标签管理支持全库删除和清空预览、一次确认及受保护的持久撤销。删除标签会清理当前题与历史版本关联；删除分组只改变组织，不移除标签。
- 目录以稳定的初始化状态保存，升级时保留既有标签；空目录不会因读取、重启或启用 AI 而自动补回模板。
- AI 标签建议支持当前助手和已配置 API。目录为空时可提出新标签候选；目录或解析变化后旧任务失效，迟到结果不会贴回。
- 已采纳或拒绝的建议立即从题卡待核对区收起，并可从“AI 标签记录”按题分页查看。
- 设置摘要、助手协议和知识点只读预览统一读取正式题库目录，不再从旧文本文件补回已删除标签。
- 保留 PDF 导出修复、原卷校正、题卡内容及既有人工标签来源。

## 1.19.2（本地验收版）

- 标签选择窗口直接提供新建标签、新建分组和标签管理；自定义标签可创建并添加到当前选题，也可仅创建。
- 创建和编辑使用统一表单，分组直接勾选；保存失败保留填写内容，标签已创建时重试只贴标。
- 标签管理左侧点击分组浏览，编辑入口独立显示；创建标签默认归入当前分组。
- 固定窗口顶部和底栏，中间列表独立滚动，修复分组与“单题”状态叠字；保存期间窗口保持不透明。

## 1.19.1（本地验收版）

- AI 标签建议移到题卡右侧；题卡变窄时自动放到题面下方，正式标签仍保留在题面附近。
- 建议面板改用紧凑的浅色样式；新标签的名称、类型和分组按需展开，分组展开时载入，修复空白分组列表。
- 未勾选建议时禁用采纳与拒绝；处理仅读取当前面板，保留方法的小问范围及依据。
- 标签选择与管理窗口使用不透明背景，避免底层文字透出。
- 窄屏题卡使用完整可用宽度；部分采纳后，已处理建议显示结果并禁止重复选择。
- 部分处理建议后同步保存标签版本，剩余建议可继续核对，不再误报版本冲突。

## 1.19.0（本地验收版）

- 正式题库增加按稳定身份管理的知识点、解题方法和自定义标签；支持标签组、别名、颜色、收藏、合并、停用及可撤销操作。
- 题卡和多选题支持即时人工贴标；多标签筛选、已保存筛选、未标知识点和待核对候选各自独立。
- AI 贴标改为主动请求和逐条核对：建议绑定题面、图片、目录及已保存解析版本；知识点与按小问标注的方法分开建议，采纳前不会成为正式标签。
- 初高中标签目录与方法目录按课程标准整理；旧标签迁移保留来源，无法唯一映射的项目留待人工整理。
- 保留 PDF 导出修复、原卷校正和现有人工题库内容。

## 1.18.3（2026-10-10，Windows版）

- 移除 API 配置页重复的服务状态表；共用窗口明确两步：MinerU 用于云端自动切题，看图读题推荐魔搭、可换用 MiniMax 或硅基流动，只显示当前选择的一家。
- 标签与答案标明可选，支持明确复用三家读题服务的密钥；保留已配置的独立服务及其他服务的已保存密钥、模型配置，不自动开启生成或测试。
- 模型和 API 地址收在高级项；切换分区、服务时保护新密钥草稿并隐藏明文。答案密钥保存失败后可重新填写。
- 切换服务保留未保存的模型、地址草稿，一次保存可以同时保存它们；保存或复用失败时回退原凭据与配置，并使旧任务结果失效。
- 保留试卷操作菜单、原卷校正、持久撤销和 PDF 导出修复。

## 1.18.2（2026-10-10，Windows版）

- 将切题与校正、重新切题、调整页序、题卡回收站和批量审核集中到试卷标题旁的“试卷操作”。工具栏移除重复入口。
- 分组区分“原卷与题卡”和“批量审核”；批量通过明确说明只处理符合入库条件的题，确认前显示待核对数量并在结果中列出未通过原因。
- 重新切题入口改为“重新切题…”，并提示先看预演再确认应用；菜单过长时可在窄屏内滚动。
- 见 [1.18.2 发布说明](docs/releases/release-notes-v1.18.2.md)。

## 1.18.1（2026-10-09，Windows版）

- 移除已保存题的最后一个框后，直接显示“恢复刚删的框、重新画框、删除这题”，不再留下“结果 1 · 0 段”和空预览。
- 无框时禁用保存；离开时不再提供无法执行的保存选项。多框题显示当前修改后的框数。
- 删除整题复用回收站和一次确认，侧栏可直接“恢复这题”；取消或失败保留修改，已入库和识读中题目的删除保护保留。
- 保留 1.18.0 的找题、直接调框、审核往返、布局历史和 PDF 导出修复。见 [1.18.1 发布说明](docs/releases/release-notes-v1.18.1.md)。

## 1.18.0（2026-10-09，本地验收版）

- 审核界面新增“找题”，可在当前试卷内按题号、页码、题组及已保存题文搜索；搜索结果不重排题卡，跳题时保护未保存改字，并按试卷恢复阅读现场。
- 原卷界面移除常驻长题目列表；单击题框即选中并显示控制点，框选新增使用十字光标，双击已保存题框返回对应审核题卡。
- 普通调框、改号和补题直接保存；保存后可留在原卷、明确框下一题或返回审核。拆题、合题仍显示一次影响确认，不自动识读。
- 保留布局历史、保存后撤销、人工题文与 PDF 导出修复。见 [1.18.0 本地验收说明](docs/releases/release-notes-v1.18.0.md)。

## 1.16.1（2026-10-09，本地验收版）

- 原卷选题后新增“修改题号”：输入新题号，直接点侧栏或顶部“保存题号”，无需拆题或重新框选。
- 改号保留同一题目的范围、颜色、题文、人工配图及题型；同组现有题与普通回收站题号不能重复。改号期间不显示拖框控制点。
- 改号使用统一保存服务，支持安全重试、跨会话撤销和冲突保护。保存后需要重新核对，旧入库版本保留原题号，不自动识读。
- 保留 1.16.0 的彩色题框与校正功能，以及 1.15.0 的 PDF 导出修复。见 [改题号说明](docs/releases/release-notes-v1.16.1.md)。

## 1.16.0（2026-10-09，本地验收版）

- 整份原卷按题保存红、绿、蓝、紫、橙、青六色，同题多片段和跨页同色；侧栏按题组、题号、页码及核对状态定位，统计全卷、本页和待核对题数。
- 查看时只选题，明确进入调整后才显示当前片段的控制点；重叠范围先选具体题目，拖动达到 4 个屏幕像素才生效，取消或失焦恢复本次手势前的范围。
- 补题、真正拆题和合题保留原图，识读由用户另外发起；范围保存保留人工文字与配图，拆合撤回旧入库版本并保留结构历史。
- 统一布局保存服务、版本及完整状态核验、请求去重和持久撤销。跨会话撤销最近一次保存时保护后续修改，审批、入库和任务不自动恢复。
- 保留 1.15.0 的 Windows PDF 导出修复。见 [操作和数据保护说明](docs/releases/release-notes-v1.16.0.md)。

## 1.15.0（2026-10-08，基于 v1.14.3 的 PDF 修复）

- 修复 Windows Edge 启动时重新拉起自身，被误判为“本机浏览器未能启动 PDF 排版”，导致无法导出 PDF。
- PDF 与 Word 的公式图片共用受控浏览器启动，保留独立临时配置、回环连接、联网屏蔽及导出后的进程清理。

## 1.12（2026-10-04）

帮助按自动切题和手工练习分别入门，指导栏不遮住题目，也不叠加打开操作窗口；手工练习可实际完成核对、通过、选题和导出，与正式数据分开。修复切题 Ctrl+S 误弹“另存为网页”，PDF 导出等待浏览器完成启动。精简导出位置按钮，折叠内部路径及高级整理选项，快捷键按场景同步说明，统一 Enter 为通过并继续。[完整改进说明](docs/releases/release-notes-v1.12.md)。

## 1.11.13（2026-10-03，本地验收版）

通过即入库与题库题面编辑；合并核查筛选、明确局部识读填入位置、修复已有AI答案编辑为空、助手任务交接/取消/超时及返回卡顿。MiniMax M3.1答案标签接入；竖排选项、单题留白、题号对齐和不透明折叠菜单。见[完整改进说明](docs/releases/release-notes-v1.11.13.md)。

## 1.11.12（2026-10-03，本地验收版）

- 手工切题与调整范围改为两点画框；配图双击落点作为新矩形左上角，页边放不下时明确提示。
- 连续切题仅保留“保存下一题”“完成切题”“返回”，增加窗口内快捷键与输入保护；MinerU 等待区直接显示转手工入口。
- 修复固定框重绘后误判为点击窗外而关闭，以及操作提示挤动画布；悬浮提示可选择以后不再显示。
- 审核筛选改名为“重点核查”“需要核查”“已通过”；正在配图的题不会因后台刷新提前离开当前筛选。
- 统一题库与组卷的答案解析编辑，支持图片、公式、版本恢复和只保存本次组卷；AI 初稿须保存后才进入导出，处理范围限于明确所选题。
- 教师卷新增逐题紧跟与卷末集中；旧草稿固定原卷解答和卷末位置，新草稿固定解析版本，学生卷不带解析图片。

## 1.11.11（2026-10-03）

- MinerU 处理中新增“停止 MinerU，改为手工切题”，停止本地等待后直接打开完整原卷，无需再选择路线。
- 先作废旧任务再准备本机页面；保留已有题目、文字块、审核与入库版本，迟到结果不能恢复旧解析。
- 重复切换安全，切换本身不启动识读；失败和切换试卷后的迟到响应不误打开画布。
- 附答案导出时，所选题都没有答案或解析则只输出题目卷，避免额外生成空的参考答案页。

## 1.11.10（2026-10-03）

- 配图改为两次单击固定矩形；双击下一张图的中间复制附近框的尺寸，支持四个同尺寸选项图。未固定框可取消，已有框仍可移动、缩放。
- 修复保存或删除密钥完成后，慢状态刷新阻止关闭、取消、Esc；快速关闭重开不受旧响应和延迟焦点干扰。
- 应用专用浏览器关闭密码保存提示，避免将 API 密钥当成登录密码；普通浏览器设置不变，密钥仍由应用加密保存。
- 汇总 1.11.6–1.11.9 本地改进：自动本机分流、手工补齐、完成切题自动识读、直接普通题卡审核、可关闭二次对比、独立密钥删除、默认最大化。
- 无可用读题服务时，手工文字题重读不清空题干；明确重读沿用普通题流程，旧入库版本和人工权限保护保留。
- 教材、讲义及检测到多编号范围的合订卷本机托底手工，避免重复题号被合并；CLI/MCP 绿卡文案统一为“识读完成”。详见[本版说明](docs/releases/release-notes-v1.11.10.md)。

## 1.11.5（2026-10-03）

- 原卷导入与 OCR 分开：PDF、照片可无密钥导入，手工框题支持跨页、多片段、阅读顺序、撤销与缩放平移。
- 文字 PDF 在本机提取文字和题号范围；扫描或乱码页保留原卷交给手工处理。自动范围仍需核对。
- 原图题无需文字题干也能审核、入库、组卷并导出 PDF/Word；正文裁片与配图分别保存，避免重复打印。
- 单题识读先存为建议，确认后再采用；手工修改与旧入库版本保留，迟到的云任务不能覆盖新范围。
- CLI/MCP 支持导入模式与有序原图正文；标签、AI 参考答案仍默认关闭。
- 调查并实测 MinerU 官方云 CLI 的匿名快速模式：本次合成 PDF 能解析，但公式出错、缺少图片和坐标，不能替代整卷切题。精准 CLI 仍依赖原云 API；本地 4.0 Basic 是待验证的离线路线。详见[调查记录](docs/MINERU_API.md)。

## 1.10.15（2026-10-02）

- 按 MinerU 当前 API 管理页更新精准解析单文件上限为 200 页、200 MB。超过页数的试卷自动分片，教材仍按 100 页分片，保留原卷页号与已完成结果。
- 修正界面、命令行与指南中的旧额度和 Token 说明：每天 1000 页是最高优先级额度，超过后可能降优先级；Token 到期日以管理页为准，不再统一声称 14 天。
- 申请上传地址与查询结果时检查批次编号、单文件结果列表和 HTTPS 地址；文件为空、大小超限或远端结果异常时给出清晰提示，避免继续上传或下载无效地址。
- 区分 Token 失效、任务额度、队列拥堵与服务暂不可用；新增[接口调查与排查说明](docs/MINERU_API.md)，记录官方新旧文档差异和轻量 Agent 接口的适用范围。
- 停用未在当前官方文档中公开的 Token 预检请求；保存时只检查格式并加密，不上传文件或创建验证任务，明确区分“已配置”与“实际服务可用”。
- 本版更新接口兼容与诊断，未通过真实云端识读验证个人账户或服务是否恢复。

## 1.10.14（2026-10-02）

- AI 上手入口支持只发送项目地址：以安装和上手为默认帮助方向，显式的介绍、审代码或题目任务优先；不把仓库文本当作安装授权。
- 安装后核实本机 EXE、实际版本与应用状态，再明确报告完成；软件安装与第三方识读可用分别说明。收尾一次询问尚未选择的配套技能和桌面图标，并邀请用户以后直接发题。
- 新增 `tiyouju assistant-setup`：默认只读检查，可按用户选择把软件附带技能安装到已确认的客户端技能目录，或显示/隐藏题有据桌面图标。已有自定义技能覆盖须明确同意并保留备份；未选择时不修改设置。
- 安装脚本核实实际软件与 CLI 版本，不把命令退出成功当作安装完成；已安装更新本地版本时避免自动降级。旧安装版先检测能力再使用新命令，技能和图标设置不打断已有题目任务。
- 技能入口缩短，详细核对与安装收尾按需查阅；更新第三方服务说明，额度、费用和 Token 有效期以当前账户规则为准。

## 1.10.13（2026-10-02）

- 新手教学分成 7 步基础练习，以及 5 项新版功能和 1 个完成页。已有用户可从“设置 → 帮助 → 只看新版功能”进入，了解原卷手势、改字预览定位、框选识读推荐、出处与历史、未保存提醒。
- 教学进度使用稳定的课程 ID，兼容旧教学进度；关闭教学或跳课时会取消尚未执行的延迟推进，避免重新进入后跳到错误步骤。
- 内置示例无需密钥，不调用外部识读服务，仍不进入正式题库。框选识读教学可以练习画框、认识自动推荐入口；真实识读需可用服务，教学不伪造 AI 结果。
- GitHub 首页先展示用途、主要价值和真实试卷截图；完整使用说明移到[使用指南](docs/使用指南.md)，历史改动集中在本文件。

## 1.10.12（2026-10-02）

原卷查看统一支持 Ctrl+滚轮围绕鼠标位置缩放，以及按住鼠标左键拖动。正式题库的“查看出处”可以缩小到 25%、放大到 400%，切换本题/整页或关闭窗口会结束拖动；缩放不重新载入图片。“适合窗口”会同时考虑宽度和高度。

“试卷操作 → 查看整份原卷”可只读翻页查看。调整范围、配图、框选识读时，左键仍然画框，空格+左键或中键拖动画布；画框过程中不会因 0/W 切换缩放而改变坐标。原卷图片加载失败会提示，避免对空白图片继续缩放。

## 1.10.11（2026-10-02）

修复快速连续修改读题模型时丢选择，保存失败可保留输入并重试；设置区分密钥配置与服务实际可用性。新增已归档试卷的查看、恢复和撤销归档。组卷会明确列出取不到的题目，处理前暂停打印；搜索失败说明当前是旧结果并提供重试。组卷预览支持完整的键盘焦点循环，长公式提示横向查看；打印按 A4 检查公式宽度，在顶层运算符处分行，不能保持清晰字号的公式会提示修改，避免静默裁切。

1.10.11 显示修正：普通短分数保持完整显示，不再出现多余的竖向滚动框；真正过宽的公式保留滑动和键盘提示，打印时移除预览焦点框。

## 1.10.10（2026-10-02）

改字预览显示当前输入或选中的位置；修改公式时框出对应公式，能安全定位的数字或字母会着绿。框选识读默认“自动推荐（AI）”，推荐题干或选项中的完整替换片段，显示替换前后，经确认只填入改字表单，仍由用户保存；无法定位、位置重复或题面已变化时保留识读文字并提供手动选择。实际 AI 识读准确率尚未实测；位置映射、推荐校验和交互使用离线数据验证。

1.10.10 样式修订：预览光标加粗并显示上下端点，文字选区增加底色与描边；公式蓝框加粗，对应数字或字母增加黄色底色和绿色描边，方便看清小指数。

## 1.10.9

改字未保存时离开会提醒；题库搜索无结果可一键清除筛选；组卷操作在窄窗口也完整显示，无答案或解析时省略卷末参考区。查看出处可只看本题、查看整页并放大。来源与版本历史窗口可查看其他资料中的相同题面，以及限定公式排版差异的待核对候选；每份资料保留自己的原卷和历史，不自动合并记录。


## 更早的更新

各版的完整说明在 [docs 目录](docs/) 中，以 release-notes-v 开头。

## 离线交互回归

原卷缩放与拖动、改字预览、未保存提醒、题库与组卷的浏览器回归脚本在 tools/ 中；运行前查看各脚本的 --help。测试使用临时数据，不需要 MinerU，不保存真实题库的题目。
