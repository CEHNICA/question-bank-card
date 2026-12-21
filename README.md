<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/readme-hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/readme-hero-light.svg" />
  <img alt="题有据 TiYouJu — 题有据，思有迹，岁月可回望。" src="docs/assets/brand/readme-hero-light.svg" width="100%" />
</picture>

<br />

[![Release](https://img.shields.io/github/v/release/CEHNICA/question-bank-card?style=flat-square&color=0f6f58&label=Release)](https://github.com/CEHNICA/question-bank-card/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0f6f58?style=flat-square&logo=windows&logoColor=white)](https://github.com/CEHNICA/question-bank-card/releases)
[![Local-First](https://img.shields.io/badge/Architecture-Local--First-047857?style=flat-square)](#本地优先与隐私边界)
[![CLI & MCP](https://img.shields.io/badge/AI%20Ready-CLI%20%26%20MCP-18221e?style=flat-square)](AGENTS.md)
[![License](https://img.shields.io/badge/License-AGPL--3.0-52635c?style=flat-square)](LICENSE)

<p>
  <strong>中文</strong> ·
  <a href="README_EN.md">English</a> ·
  <a href="https://tiyouju.com">官网下载</a> ·
  <a href="https://github.com/CEHNICA/question-bank-card/releases">Releases</a> ·
  <a href="docs/快速上手与常见问题.md">快速上手 & FAQ</a> ·
  <a href="docs/快捷键速查.md">快捷键速查</a> ·
  <a href="CHANGELOG.md">更新记录</a> ·
  <a href="PHILOSOPHY.md">设计哲学</a>
</p>

</div>

**题有据**是一座本地优先的个人数学档案库。把 Word、PDF 和拍下的试卷收进电脑，日后翻到同一道题，仍能找到它在原卷上的位置，读到自己历次留下的手写演算。

### 写给多年以后的你

十年后，你又遇见那道几何题。这一次，你一眼就看出了该连哪两个点。

翻开旧卷，才发现当年的你也画过这条线，后来又把它划掉了。图旁有一行小字，挤在页边。

> 如果把这个点移到圆的另一边呢？

你拿起笔，沿着圆弧，把那个点往前挪了挪。

## 真实界面一览

<p align="center">
  <img src="docs/assets/screenshots/review-workspace.webp" alt="题有据逐题核对工作台" width="100%" />
  <br />
  <sub>实际运行界面（<code>202510口镇高中数学.pdf</code> 第 4 题）：左侧保留真实手写演算与原卷对照，右侧核对题面、公式与配图，确认后入库留档。</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/source-view.webp" alt="原卷出处高亮定位" width="100%" />
      <p align="center"><sub><strong>原卷出处高亮</strong> · 橙框标文字、绿框标配图，随时一秒回到当年原卷页</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/compare-view.webp" alt="原卷与题面高清放大对照" width="100%" />
      <p align="center"><sub><strong>600% 锚点缩放对照</strong> · 鼠标指针锚点缩放、两点定框裁剪与局部识读</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/library-and-basket.webp" alt="Eagle 级万题档案工作台" width="100%" />
      <p align="center"><sub><strong><code>/eagle</code> 万题档案工作台</strong> · 卡片 / 紧凑双视图、多维标签与 FTS5 秒搜</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/paper-preview.webp" alt="按需带走：PDF 与 Word 一致排版" width="100%" />
      <p align="center"><sub><strong>按需带走</strong> · 偶尔需要打印讲义或考卷时，预览、PDF 与 Word 严丝合缝</sub></p>
    </td>
  </tr>
</table>

<p align="right"><sub>所有截图均采自本机实跑环境，隐私脱敏说明见 <a href="docs/assets/screenshots/README.md">截图与演示说明</a>。</sub></p>

## 核心能力 · `v3.6.5`

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>拾遗 · 原卷证据与多源历史归档</h3>
      <p>
        支持 <code>.docx / .doc</code> 双轨直读（免 OCR 提取 OMML / MathType 公式与答案）以及 PDF / 拍照卷切题。纯本机毫秒级离线查重：同一道题在不同年份、不同学生卷子上反复出现时，题库只保留唯一干净题卡，历次原卷与手写演算全部沉淀进「核验证据」多标签栏。
      </p>
    </td>
    <td width="50%" valign="top">
      <h3>回望 · <code>/eagle</code> 万题级档案工作台</h3>
      <p>
        内置连续虚拟滚动、KaTeX 缓存与 SQLite FTS5 全文检索，上万道题依旧秒开秒搜。<code>v3.6.0</code> 新增<strong>卡片 / 紧凑速览</strong>双视图切换、改标签/评星/答案原位锚定不跳顶、双击 Quick Look 放大审题，以及全站统一 <code>Ctrl+Z</code> 撤销服务；<code>v3.6.1</code> 补齐紧凑视图选中绿框与行内「展开」就地题卡，并支持 CLI / MCP 将清稿图写回题卡配图；<code>v3.6.2</code> 补上录题卡住时的进度与可点出口（停滞提示、跳过等待改为手工切题、文字模型提醒与「复制诊断信息」）；<code>v3.6.3</code> 选配图菜单新增「解析」（快捷键 <code>P</code>），并合入 MCP / CLI 工具分层、批量改草稿题、仅收档、清稿图暂存审阅与资料级交接单；<code>v3.6.4</code> 修复空选项 <code>D.</code>、欢迎页叠层、白板返回闪跳并新增伴学提示左手快捷键 <code>Q / W</code>，同时加固 P2 真模型工作台与无锚点解析配图同步；<code>v3.6.5</code> 单独区分内容安全审核 503 提示并透出服务商/模型、压缩伴学题图，同时优化进入白板与返回题库的卡顿。
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>落笔 · 手写白板、参数化几何与 OneNote</h3>
      <p>
        内置全屏手写白板，适配 Wacom / 绘王 / XP-Pen / Surface 等数位板压感与矢量套索剪贴板；支持参数化几何图形（拖动端点、圆内接多边形吸附、向量箭头与手写 <code>✓ / ×</code> 批改），并支持与 OneNote 做题页双向深链回跳。
      </p>
    </td>
    <td width="50%" valign="top">
      <h3>问道 · AI 助手 CLI / MCP 协同与按需导出</h3>
      <p>
        内置 <code>tiyouju</code> CLI 与 MCP 工具链（含配图版式与排版自检），可交由豆包、Claude Code、Codex、Cursor 辅助整理与伴学点拨，但 AI 永远无法越过人工核验覆盖已归档题面。需要带走资料时支持 Markdown 单题复制与 A4 / A3 双栏 PDF / Word 一致导出。
      </p>
    </td>
  </tr>
</table>

## 本地档案闭环

```mermaid
flowchart LR
  A["多源原卷进入<br/>Word / PDF / 拍照卷"] --> B["人工核验留痕<br/>原卷对照 · 公式与配图"]
  B --> C["数学历史档案库 /eagle<br/>FTS5 秒搜 · 多源证据 · 变式脉络"]
  C --> D["白板演草 / OneNote<br/>参数化几何 · 双向深链"]
  C --> E["AI 助手协同<br/>CLI / MCP · 伴学点拨"]
  C --> F["按需带走<br/>Markdown / PDF / Word"]
```

## 快速开始

### 1. Windows 安装与启动

- **图形安装版（推荐）**：前往 [题有据官网](https://tiyouju.com) 或 [GitHub Releases](https://github.com/CEHNICA/question-bank-card/releases/latest) 下载 `TiYouJu-Setup-3.6.5.exe`（当前用户安装、无需管理员、支持覆盖升级，卸载保留本地题库）。
- **免安装便携版**：下载 `QuestionBankCard-3.6.5-portable.zip` 解压即用，与安装版共用本机用户数据目录。
- **PowerShell 一行安装**：

```powershell
irm https://github.com/CEHNICA/question-bank-card/releases/latest/download/install.ps1 | iex
```

### 2. 不用密钥，3 分钟零成本体验

安装后点击 **「手工切题练习（不用密钥）」**（或进入 `设置 → 帮助 → 开始手工练习`），即可用内置示例卷走通「拉框切题 → 公式核对 → 入库归档 → 检索与导出」完整流程，完全离线、不写入正式题库。详细排查与入门见 [快速上手与常见问题](docs/快速上手与常见问题.md) 和 [安装与使用指南](docs/使用指南.md)。

### 3. 配合 AI 助手一起用

安装器会自动注册 `tiyouju` 命令行与主流智能体技能目录：

- **豆包 / 通用对话助手**：把仓库地址 `https://github.com/CEHNICA/question-bank-card` 发给它，即可按文档协助安装与整理。
- **Claude Code / Codex / Cursor**：直接调用本地 `tiyouju` CLI 或 MCP 工具链完成切题辅助、参考答案初稿、标签归类与配图排版自检，详见 [AGENTS.md](AGENTS.md)。

## 本地优先与隐私边界

题有据默认仅监听本机回环地址，SQLite 题库与所有原卷、手写图片均存放在本机磁盘，没有任何默认后台上传行为。

<details>
<summary><strong>查看各环节数据流向与安全说明</strong></summary>

<br />

| 处理环节 | 数据流向 | 说明 |
| --- | --- | --- |
| Word 双轨直读、本地查重、FTS5 检索、白板与导出 | **100% 本机离线** | 不连接外网；本机装有 Word / WPS 时在本地静默生成原貌 PDF 核验证据 |
| 手工框题与原图入库 | **100% 本机离线** | 无需 OCR 或 API 密钥即可完成切框、入库、按出处检索与归档 |
| MinerU 云端自动切题 | **显式授权后上传当前 PDF** | 仅在用户主动选择云解析时发送至 MinerU（详见 [MINERU_API.md](docs/MINERU_API.md)） |
| 看图读题 / 推荐答案 / 伴学点拨 | **显式触发后发送单题** | 仅发送所选题目到用户自选模型接口，密钥经 Windows DPAPI 加密保存 |

</details>

<details>
<summary><strong>开发者信息：技术栈、源码运行与测试门禁</strong></summary>

<br />

- **桌面与 CLI**：Python 3.12 · Win32 原生窗口（`app_launcher.pyw` / `app_window.py`）· PyInstaller + Inno Setup 7 · `tiyouju` CLI / MCP Server（`tiyouju_cli.py`）
- **后端引擎**：Django + SQLite（WAL + FTS5 倒排索引）· PyMuPDF · `python-docx` · Word OMML / MathType MTEF 解析 · 离线查重与多源证据归档
- **前端工作台**：零构建原生模块化 JS（ESLint + `tsc` 检查）· 万题连续虚拟滚动 · KaTeX · 全屏手写白板（`js-draw` + 参数化几何）· 全站 `UndoService`

```powershell
# 一键运行全部静态检查（ruff / eslint / mypy / tsc）、Django 迁移校验及全量测试
.\dev.ps1 -Task check

# 本地构建隔离打包目录与 Inno Setup 安装包（需与 backend/core/version.py 一致）
.\dev.ps1 -Task build -Version 3.6.5
```

更多说明见 [开发环境说明](docs/开发环境.md) 与 [CONTRIBUTING.md](CONTRIBUTING.md)。

</details>

<details>
<summary><strong>近期里程碑版本速查（v3.6.5 → v2.0.0）</strong></summary>

<br />

- **v3.6.5** — AI 伴学 503 审核节点不可用提示不再误报「上游繁忙」并透出服务商/模型、题图发送前压缩；优化进入白板与返回题库卡顿；闭源伴学引擎同步升级 `3.5.5`
- **v3.6.4** — 修复 3 选项题空 `D.`（#119）、欢迎页叠层（#120）、白板返回闪跳（#121），伴学提示新增左手快捷键 `Q / W`（#122）并加固 P2 工作台与解析配图同步
- **v3.6.3** — 选配图菜单新增「解析」（快捷键 `P`）；AI 助手 CLI / MCP 工具分层、批量改草稿题、仅收档、清稿图暂存审阅与资料级交接单
- **v3.6.2** — 录题卡住时给出可点的出口与停滞提示、文字模型提前讲清后果、录题助手新增「复制诊断信息」
- **v3.6.1** — 紧凑视图选中绿框与行内「展开」就地题卡、配图清稿指南与 CLI / MCP 本地清稿图替换配图
- **v3.6.0** — `/eagle` 新增「卡片 / 紧凑速览」双视图、改标签/评星/答案原位锚定不跳顶、模型渠道前置校验与可读报错
- **v3.5.8** — 原卷画布 600% 鼠标锚点无抖动缩放、打知识点当场新建标签、两侧栏 `[` / `]` 极简收放、审核页评星落库
- **v3.5.7** — Quick Look 放大审题全面修复、手写白板单源题卡与几何批改笔势、全站 `UndoService` 与 `return_to` 导航契约
- **v3.5.6** — 向量粗体全链路闭环、多品牌数位板压感校准、套索矢量剪贴板与圆内接多边形参数化几何
- **v2.3.0** — Word 双轨直读与答案同拆、Eagle 万题虚拟滚动、离线查重与一题多源手写证据归档、SQLite FTS5 秒搜
- **v2.0.0** — Eagle 级档案工作台上线、统一三区编辑器与原卷定位

完整逐版记录请参阅 [CHANGELOG.md](CHANGELOG.md) 与 [Releases](https://github.com/CEHNICA/question-bank-card/releases)。

</details>

<details>
<summary><strong>代码签名与安全提示（Code Signing Policy）</strong></summary>

<br />

当前公开的 `3.6.5` 安装包尚未数字签名。仓库已预留 SignPath 接口，但配置接口不等于已获得签名证书。详细构建与签名策略见 [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) 与 [PRIVACY.md](PRIVACY.md)。

提交公开 Issue 或讨论时，请勿附带真实学生姓名 / 手写隐私信息、本地题库 `.sqlite3`、运行日志或任何 API 密钥。

</details>

## 反馈、贡献与许可

[提交 Issue](https://github.com/CEHNICA/question-bank-card/issues) · [参与贡献](CONTRIBUTING.md) · [安全报告](SECURITY.md) · [隐私政策](PRIVACY.md) · [AGPL-3.0 许可证](LICENSE)


---

<p align="center">倘若有一天，题有据也成为了历史，愿你依然能够打开自己的历史。</p>
