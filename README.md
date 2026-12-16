<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/readme-hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/readme-hero-light.svg" />
    <img src="docs/assets/brand/readme-hero-light.svg" width="100%" alt="题有据 TiYouJu — 把零散试卷，变成你的私家题库。" />
  </picture>
</p>

<p align="center">
  <a href="https://github.com/CEHNICA/question-bank-card/releases/latest">
    <img src="https://img.shields.io/badge/release-v3.6.0-2f9668?style=flat-square" alt="Release v3.6.0" />
  </a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-163f3a?style=flat-square" alt="Windows 10/11" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-AGPL--3.0--only-d6a65d?style=flat-square" alt="AGPL-3.0-only" />
  </a>
  <img src="https://img.shields.io/badge/architecture-Local--First-245e55?style=flat-square" alt="Local-First" />
  <a href="AGENTS.md">
    <img src="https://img.shields.io/badge/AI%20Agent-CLI%20%26%20MCP-54716c?style=flat-square" alt="CLI and MCP" />
  </a>
</p>

<p align="center">
  <a href="https://tiyouju.com/"><strong>官网介绍与下载</strong></a>
  &nbsp;·&nbsp;
  <a href="https://community.tiyouju.com/"><strong>题包社区</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/CEHNICA/question-bank-card/releases/latest"><strong>GitHub 下载安装版</strong></a>
  &nbsp;·&nbsp;
  <a href="#try-demo"><strong>不用密钥先练一遍</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/快速上手与常见问题.md">快速上手与 FAQ</a>
  &nbsp;·&nbsp;
  <a href="docs/快捷键速查.md">快捷键速查</a>
  &nbsp;·&nbsp;
  <a href="docs/使用指南.md">完整使用指南</a>
  &nbsp;·&nbsp;
  <a href="AGENTS.md">AI 助手协同</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">更新记录</a>
  &nbsp;·&nbsp;
  <a href="README_EN.md">English</a>
</p>

> **把零散试卷，变成你的私家题库（Windows 10 / 11 · 本地优先 · 开源免费）**
>
> Word / PDF / 拍照题直收本机，每道题都留原卷出处与学生手写证据，人工核验后才入库，随时一键组卷导出，预览、PDF 与 Word 三端一致。
## 核心能力 · `v3.6.0`

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>Word（.docx / .doc）双轨直读与答案同拆</h4>
      <p>直接打开 <code>.docx</code> 免 OCR 秒提题干、OMML / 常见 MathType 公式、向量粗体 <code>\boldsymbol</code> 与内嵌图片（本机有 Word / WPS 时自动静默转换兼容老版 <code>.doc</code>），支持直切讲义、例题与变式题（「例1 / 典例 / 变式训练 / 举一反三」等）。Symbol 字体里的根号、求和、积分等符号按完整 Adobe 编码表保留，题干单换行不吞并，自动剥离【答案】【解析】并在后台静默渲染原貌 PDF 留作「核验证据」。</p>
    </td>
    <td width="50%" valign="top">
      <h4>离线查重、一题多源证据归档与变式题组</h4>
      <p>纯本机毫秒级识别重复原题与换皮变式，并在「录题审核页」和 <code>/eagle</code>「全库查重整理」就地提醒。合并重复题时，题库列表只保留唯一干净题卡，历次空白原卷与不同学生的手写错解则追加挂进「核验证据」多标签栏；变式题可互绑并在出卷时一键替换。跨页跳转遵循统一 <code>return_to</code> 导航契约，返回时无损恢复筛选、勾选与滚动位置，工作台右栏静默对齐题库参考链接、名称与备注。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>考卷赋分、A3 双栏密封线与所见即所得配图</h4>
      <p>支持单题/分节赋分与总分自动汇总，支持 <strong>A4 单栏</strong> 与 <strong>标准 A3 横向双栏（奇偶页自动镜像密封线）</strong> 双规格。内置 <code>QBFigureWysiwyg</code> Word 级所见即所得配图缩放（<code>5–178mm</code>）与拖拽环绕、原生 OOXML <code>wrapSquare</code> 导出，以及三端同源的 <code>computeFigureLayout()</code> 排版引擎。按整份考卷自动合并记账「历史用题」，支持「排除近期已用题」防止周测撞车。</p>
    </td>
    <td width="50%" valign="top">
      <h4>/eagle 万题级虚拟滚动、双视图与全站撤销</h4>
      <p>内置连续丝滑虚拟滚动与 KaTeX 公式 HTML 缓存，支持 <strong>卡片 / 紧凑速览</strong> 双视图切换（偏好存本机、切换不丢位置），改标签 / 评星 / 改答案后按滚动锚点停在原位不再跳顶。配合 SQLite FTS5 万题秒搜、双击 <strong>Quick Look</strong> 放大审题（<code>V</code>/<code>F2</code>/<code>Esc</code>）、5 选项单行与自定义列数、题卡单源化展示，以及全站统一 7 域 <code>UndoService</code>（<code>Ctrl+Z</code>）。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>内置手写白板与流式伴学伙伴</h4>
      <p>离线手写引擎（<code>js-draw</code>, MIT）逐题贴入高保真 KaTeX 题卡与配图（已解除 3 图上限），支持多品牌数位板（Wacom / 绘王 / XP-Pen / 高漫 / 友基 / Surface）压感校准、<code>X</code>/<code>Shift+X</code> 画笔循环、套索矢量剪贴板（<code>Ctrl+C/V/X/D</code>）、参数化几何图形与跨笔划圆内接多边形识别。伴学伙伴支持双脑选型交互升级，在停笔后自动观察、分阶点拨、随时打断。</p>
    </td>
    <td width="50%" valign="top">
      <h4>扩展中心：按需开启，默认零占位</h4>
      <p>官方 <code>tiyouju-reader</code> 资料阅读器支持整本教辅多图层批注、页边放大写字框、随手框选摘题与按图层导出矢量 PDF；<code>tiyouju-knowledge-graph</code> 知识图谱基于标签层级生成知识网络。插件支持 SHA-256 校验一键在线更新，数据落在 <code>DATA_ROOT/plugins/</code> 并随整库备份一并带走。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>全屏三区编辑、600% 锚点缩放与 OneNote 联动</h4>
      <p>左侧高清原卷灯箱对照（缩放上限提升至 <strong>600%</strong>，<code>Ctrl+滚轮</code> 以鼠标为锚点零漂移缩放，<code>[</code>/<code>]</code> 单键极简收放两侧栏）、中间编辑题干/选项与默认展开的答案解析、右侧实时公式与光标同步预览。支持在「打知识点」浮层就地新建标签、审核页评星落库、<code>A–H</code> 八选项及对应配图槽位，以及单题跳转 OneNote 做题页与深链回跳。</p>
    </td>
    <td width="50%" valign="top">
      <h4>AI 助手 CLI / MCP 协同与模型渠道防护</h4>
      <p>内置 <code>tiyouju</code> 命令行与 MCP 工具，支持配图版式与 A4/A3 排版自检接口（<code>set_figures</code> / <code>check_layout</code>），可交由豆包、Claude Code、Codex 或 Cursor 探查原卷、起草答案与标签建议；模型渠道发请求前自动校验模型 ID 并输出可读脱敏报错，且 AI 助手永远无法跳过人工核对私自覆盖已通过的题面。</p>
    </td>
  </tr>
</table>

> 详细变更请查看 [v3.6.0 更新说明](docs/releases/release-notes-v3.6.0.md) 与 [CHANGELOG.md](CHANGELOG.md)。
## 端到端本地闭环

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/readme-workflow-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/readme-workflow-light.svg" />
    <img src="docs/assets/brand/readme-workflow-light.svg" width="100%" alt="题有据四步本地闭环工作流：多源导卷直读 -> 原卷核验与查重 -> 万题库与变式组 -> 正规赋分与组卷" />
  </picture>
</p>
## 真实界面一览

<p align="center">
  <img src="docs/assets/screenshots/review-workspace.webp" width="100%" alt="题有据逐题核对工作台" />
</p>
<p align="center">
  <sub>实际运行界面（<code>202510口镇高中数学.pdf</code> 第 4 题）：左侧保留真实手写演算与原卷对照，右侧完成题面与配图整理，核对后一键入库。</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/source-view.webp" width="100%" alt="原卷出处高亮" /><br />
      <sub><strong>原卷出处定位</strong>：橙框标出文字范围、绿框标出配图裁剪，随时一秒回到原卷页。</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/compare-view.webp" width="100%" alt="原卷与题面放大对照" /><br />
      <sub><strong>高清并排核对</strong>：支持 Ctrl + 滚轮缩放、两点定框裁剪与框选局部识读。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/library-and-basket.webp" width="100%" alt="正式题库、检索与试题篮" /><br />
      <sub><strong>题库筛选与试题篮</strong>：多维标签目录、全文检索、智能文件夹与批量选题篮。</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/paper-preview.webp" width="100%" alt="组卷与打印预览" /><br />
      <sub><strong>所见即所得组卷预览</strong>：支持分节赋分、A4 / A3 双栏密封线与 PDF / Word 一致导出。</sub>
    </td>
  </tr>
</table>

<p align="right">
  <sub>以上截图均采自本机实跑环境，原始数据与隐私脱敏说明见 <a href="docs/assets/screenshots/README.md">截图与演示说明</a>。</sub>
</p>
## 快速开始

### 1. Windows 安装与启动

- **图形安装版（推荐）**：前往 [题有据官网](https://tiyouju.com/#download) 或 [GitHub Releases](https://github.com/CEHNICA/question-bank-card/releases/latest) 下载 `TiYouJu-Setup-3.6.0.exe`——按当前用户安装、无需管理员权限，自动建开始菜单/桌面快捷方式并支持覆盖升级。
- **免安装便携版**：下载 `QuestionBankCard-3.6.0-portable.zip`，解压到任意目录即用，不写快捷方式，适合 U 盘或多机切换。两个版本的题库数据均保存在本机用户目录且**完全互通**，卸载安装版会保留题库。
- **PowerShell 一行安装**：

```powershell
irm https://github.com/CEHNICA/question-bank-card/releases/latest/download/install.ps1 | iex
```

首次使用建议先看 1 页纸的 [3 分钟快速上手与常见问题](docs/快速上手与常见问题.md) 与 [高频快捷键速查表](docs/快捷键速查.md)；完整配置说明见 [安装与使用指南](docs/使用指南.md)（[安装与服务配置](docs/使用指南.md#安装与服务配置) · [组卷打印与 Word 导出](docs/使用指南.md#组卷打印与-word-导出)）。

<a id="try-demo"></a>

### 2. 不用密钥，3 分钟零成本体验

安装后直接点击 **「手工切题练习（不用密钥）」**（或进入 **设置 → 帮助 → 开始手工练习**），即可用内置示例走通「拉框切题 → 编辑公式 → 审核入库 → 选题导出 PDF」完整流程，不联网、不写正式题库、不消耗任何额度。也可导入仓库内置的 [原创三页演示卷](docs/demo/tiyouju-demo-paper.pdf)（[生成与字体说明](docs/demo/README.md)）实测完整导卷。

### 3. 配合 AI 助手一起用（豆包 / Claude Code / Codex / Cursor）

安装器会自动配置 `tiyouju` 命令行与主流编程助手技能目录：

- **交给豆包**：把本仓库地址 `https://github.com/CEHNICA/question-bank-card` 发给豆包，即可按文档带你安装和核对题目，参见 [先用豆包帮你核对](docs/使用指南.md#先用豆包帮你核对)。
- **交给本地智能体**：桌面版已自动接入 `tiyouju` CLI / MCP 工具链；在未配置云端 API 密钥时，也能由当前助手完成切题辅助、参考答案初稿与标签建议（详见 [AGENTS.md](AGENTS.md)）。
## 本地优先与隐私边界

题有据的服务默认仅监听本机回环端口，题库数据库与原卷原图完全存储在本地磁盘；**没有任何默认后台上传行为**。

| 处理环节 | 数据流向 | 说明 |
| --- | --- | --- |
| **Word 双轨直读、本地查重、FTS5 检索、组卷导出** | 100% 本机离线 | 不连接外网；本机装有 Word / WPS 时在本地静默生成原貌 PDF 核验证据 |
| **手工框题与原图入库** | 100% 本机离线 | 无需 OCR 或 API 密钥即可完成切框、入库、按出处检索与导出 |
| **MinerU 云端自动切题** | 显式授权后上传当前 PDF | 仅在用户主动选择云解析时发送至 MinerU（限制见 [MINERU_API.md](docs/MINERU_API.md)） |
| **看图读题 / 推荐答案 / 标签建议** | 显式点击后发送单题 | 仅发送所选题目截图或题干到用户自选模型接口，密钥经 Windows DPAPI 加密保存 |

更多细节与目录结构请参阅 [API 与隐私边界](docs/使用指南.md#api-与隐私边界)。
## 开发者信息与版本索引

<details>
<summary><strong>技术栈与核心模块架构</strong></summary>

- **桌面封装与启动**：Python 3.12 · Win32 原生窗口集成（`app_launcher.pyw` / `app_window.py`）· PyInstaller + Inno Setup 7 · `tiyouju` CLI / MCP Server（`tiyouju_cli.py`）
- **后端引擎**：Django + SQLite（WAL + `FTS5` 倒排索引 `core_publishedquestion_fts`）· PyMuPDF · `python-docx` · Word OMML / MathType MTEF 公式解析（`word_extract.py` / `word_omml.py` / `word_mtef.py`）· 离线查重与多源归档（`library_similarity.py`）· 考卷导出与用题记账（`library_pdf.py` / `library_export.py` / `library_usage.py`）
- **前端工作台**：零构建原生态模块化 JS（ESLint 严格校验）· 连续虚拟滚动（`eagle-virtual-list.js`）· KaTeX 数学排版 · 所见即所得分栏分页引擎（`exam-layout.js` / `exam-export.js`）· 全屏三区统一编辑台（`library-unified-editor.js`）

</details>

<details>
<summary><strong>从源码运行、构建与测试门禁</strong></summary>

完整环境搭建、依赖锁定与打包审计流程见 [开发环境说明](docs/开发环境.md)、[从源码运行与测试](docs/使用指南.md#从源码运行与测试) 与 [发版回归清单](docs/releases/REGRESSION_CHECKLIST.md)。

```powershell
# 一键运行全部静态检查（ruff / eslint / mypy）、Django 迁移校验及前后端 + 桌面全量测试
.\dev.ps1 -Task check

# 本地构建隔离打包目录与 Inno Setup 安装包（需与 backend/core/version.py 一致）
.\dev.ps1 -Task build -Version 3.6.0
```

</details>

<details>
<summary><strong>重要里程碑版本速查</strong></summary>

- **3.6.0** — 题库「紧凑速览」双视图切换、改标签/星级列表滚动锚点保持、模型渠道 ID 预校验与脱敏可读报错、安装版/便携版说明与发版回归清单 · [更新说明](docs/releases/release-notes-v3.6.0.md)
- **3.5.8** — 原卷画布 600% 鼠标锚点缩放、极简两侧栏 `[`/`]` 收放、打知识点就地新建标签、`return_to` 返回状态恢复与右栏静默对齐 · [更新说明](docs/releases/release-notes-v3.5.8.md)
- **3.5.7** — 题库 Quick Look 双击审题全面修复、题卡单源化、全站 7 域 `UndoService`（`Ctrl+Z`）、白板 `X` 画笔循环与 CLI/MCP 排版自检 · [更新说明](docs/releases/release-notes-v3.5.7.md)
- **3.5.6** — 多品牌数位板压感校准、白板套索矢量剪贴板与参数化几何、三端 `computeFigureLayout()` 同源排版、向量粗体 `\boldsymbol` 闭环 · [更新说明](docs/releases/release-notes-v3.5.6.md)
- **3.5.5** — 伴学插件无感在线热更新、扩展中心版本号与加载提速、白板长笔画流畅度、MiniMax 快脑快捷选型 · [更新说明](docs/releases/release-notes-v3.5.5.md)
- **3.5.4** — `QBFigureWysiwyg` Word 级配图拖拽环绕与原生 OOXML `wrapSquare` 导出、Word 直切讲义/例题/变式题 · [更新说明](docs/releases/release-notes-v3.5.4.md)
- **3.5.0** — 官方扩展插件体系上线、开源主仓与闭源伴学解耦、离线手写几何规整与讲义模式导出 · [更新说明](docs/releases/release-notes-v3.5.0.md)
- **3.4.0** — 内置离线手写白板与流式伴学伙伴、双脑协同 API 配置 · [更新说明](docs/releases/release-notes-v3.4.0.md)
- **3.3.25** — 录题助手进入安装版、参考链接/名称/备注进题库数据层、三条可预览可撤销的批量维护路径 · [更新说明](docs/releases/release-notes-v3.3.25.md)
- **2.3.0** — Word 双轨直读与答案同拆、Eagle 虚拟滚动、本地查重与一题多源手写证据归档、A3 双栏镜像密封线考卷及 FTS5 万题检索 · [更新说明](docs/releases/release-notes-v2.3.0.md)
- **2.2.11** — 统一全屏三区「编辑」工作台、选项扩展至 `A–H`、AI 推荐答案与 0 题待切引导 · [更新说明](docs/releases/release-notes-v2.2.11.md)
- **2.2.0** — 导出 Word 像素级对齐打印预览、按卷/目录打包分享与 OneNote 回跳加固 · [更新说明](docs/releases/release-notes-v2.2.0.md)
- **2.1.0** — 常驻分屏原卷画布双向联动、拍照旋图暂存、共享 API 串行队列 · [更新说明](docs/releases/release-notes-v2.1.0.md)
- **2.0.0** — Eagle 级题库工作台上线、统一解析编辑器、Word/PDF 导出对齐与索引加固 · [更新说明](docs/releases/release-notes-v2.0.0.md)

完整逐版历史请参阅 [CHANGELOG.md](CHANGELOG.md)。

</details>
## 反馈、贡献与许可

- [提交问题或功能建议](https://github.com/CEHNICA/question-bank-card/issues) · [参与贡献](CONTRIBUTING.md) · [报告安全问题](SECURITY.md) · [隐私政策 (Privacy Policy)](PRIVACY.md)
- 开源协议：[AGPL-3.0-only 许可证](LICENSE) · [第三方组件与字体许可说明](packaging/THIRD_PARTY_NOTICES.txt)

## Code signing policy

当前公开的 3.6.0 安装包（Release 名称标注「未签名版」）尚未数字签名。仓库已预留 SignPath 接口，但配置接口不等于已获得签名证书。

- 本项目的 Windows 可执行文件与安装包构建与签名策略见 [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) 与 [PRIVACY.md](PRIVACY.md)。
- 后续正式发布必须先配置签名服务，并验证主程序、命令行程序和安装包的签名与时间戳；缺配置或验证失败时停止发布。接入步骤见签名策略。
- SHA-256 只能核对下载文件是否与发布文件一致，不能证明发布者身份，也不能代替数字签名。SmartScreen 还会检查文件和发布者信誉，数字签名不保证新版本立即免提示；请勿关闭系统防护作为安装方案。

> 提交公开 Issue 或讨论时，请勿附带真实学生姓名/手写个人隐私信息、本地题库 `.sqlite3`、运行日志或任何 API 密钥。
