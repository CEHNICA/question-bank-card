<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/readme-hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/readme-hero-light.svg" />
  <img alt="TiYouJu — Local-First Personal Math History Archive" src="docs/assets/brand/readme-hero-light.svg" width="100%" />
</picture>

<br />

[![Release](https://img.shields.io/github/v/release/CEHNICA/question-bank-card?style=flat-square&color=0f6f58&label=Release)](https://github.com/CEHNICA/question-bank-card/releases/latest)
[![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0f6f58?style=flat-square&logo=windows&logoColor=white)](https://github.com/CEHNICA/question-bank-card/releases)
[![Local-First](https://img.shields.io/badge/Architecture-Local--First-047857?style=flat-square)](#local-first--privacy)
[![CLI & MCP](https://img.shields.io/badge/AI%20Ready-CLI%20%26%20MCP-18221e?style=flat-square)](AGENTS.md)
[![License](https://img.shields.io/badge/License-AGPL--3.0-52635c?style=flat-square)](LICENSE)

<p>
  <a href="README.md">中文</a> ·
  <strong>English</strong> ·
  <a href="https://tiyouju.com">Website</a> ·
  <a href="https://github.com/CEHNICA/question-bank-card/releases">Releases</a> ·
  <a href="docs/快速上手与常见问题.md">Quick Start & FAQ</a> ·
  <a href="docs/快捷键速查.md">Shortcuts</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

</div>

> [!NOTE]
> **Why TiYouJu?**
> TiYouJu is **not** an assembly-line test-paper factory — it is a **local-first personal archive of mathematical history**.
> Every problem collected from Word, PDF, or photographed sheets preserves its original source page, real handwritten work, and variant lineage after human verification. When you occasionally need to share a handout or print a sheet, it exports cleanly on demand.

## Interface Preview

<p align="center">
  <img src="docs/assets/screenshots/review-workspace.webp" alt="TiYouJu side-by-side verification workspace" width="100%" />
  <br />
  <sub>Live desktop workspace: original handwritten scan on the left, structured math & figure verification on the right before archiving.</sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/source-view.webp" alt="Original source highlight" width="100%" />
      <p align="center"><sub><strong>Source Provenance</strong> · Jump back to exact text & figure regions on the original paper</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/compare-view.webp" alt="600% cursor-anchored zoom comparison" width="100%" />
      <p align="center"><sub><strong>600% Cursor-Anchored Zoom</strong> · Side-by-side inspection, precision cropping & local OCR</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/library-and-basket.webp" alt="Eagle-style archive workbench" width="100%" />
      <p align="center"><sub><strong><code>/eagle</code> Archive Workbench</strong> · Card / Compact views, multi-axis tags & SQLite FTS5</sub></p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/assets/screenshots/paper-preview.webp" alt="On-demand PDF and Word export" width="100%" />
      <p align="center"><sub><strong>Export On Demand</strong> · Pixel-consistent preview, A4/A3 PDF & native Word output</sub></p>
    </td>
  </tr>
</table>

## Core Capabilities · `v3.6.5`

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>1. Provenance & Multi-Source Evidence</h3>
      <p>
        Direct <code>.docx / .doc</code> extraction (OMML / MathType formulas & answer splitting without OCR) alongside PDF and photo cropping. Offline millisecond deduplication keeps one clean canonical card while stacking every historical scan and handwritten attempt as multi-tab evidence.
      </p>
    </td>
    <td width="50%" valign="top">
      <h3>2. <code>/eagle</code> Archive Workbench</h3>
      <p>
        Smooth virtual scrolling for 10,000+ problems, KaTeX HTML caching, and SQLite FTS5 full-text search. <code>v3.6.0</code> adds a <strong>Card / Compact</strong> view toggle, scroll-anchor preservation after inline edits, Quick Look zoom inspection, and a site-wide <code>Ctrl+Z</code> <code>UndoService</code>. <code>v3.6.1</code> adds the compact-view selection highlight and inline <strong>Expand</strong> card, plus CLI / MCP replacement of question figures with cleaned local images. <code>v3.6.2</code> adds clear waiting feedback when intake gets stuck (stall hints, a skip-to-manual exit, text-only model warnings, and one-click diagnostics copy). <code>v3.6.3</code> adds an <strong>Analysis</strong> option (shortcut <code>P</code>) in the figure slot menu plus MCP / CLI tool profiles, batch draft fixing, archive-only uploads, staged figure restoration review, and material handoff summaries. <code>v3.6.4</code> fixes trailing empty options (#119), home/list overlap (#120), whiteboard-return flash (#121), adds left-hand <code>Q / W</code> shortcuts for companion tip chips (#122), and hardens P2 real-model staging/handoff plus anchorless analysis-figure sync. <code>v3.6.5</code> distinguishes moderation-unavailable 503 errors with provider/model details, compresses companion figures before upload, and cuts whiteboard enter/return latency.
      </p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>3. Whiteboard, Parametric Geometry & OneNote</h3>
      <p>
        Full-screen pen whiteboard with tablet pressure calibration (Wacom / Huion / XP-Pen / Surface), vector lasso clipboard, parametric geometry (draggable endpoints, circle-inscribed polygons, vector arrows, handwritten <code>✓ / ×</code>), and bidirectional OneNote deep links.
      </p>
    </td>
    <td width="50%" valign="top">
      <h3>4. AI CLI / MCP Collaboration & On-Demand Export</h3>
      <p>
        Ships with <code>tiyouju</code> CLI and MCP tools (including figure layout & print-overflow self-checks) for Claude Code, Codex, Cursor, or Doubao — with a strict human-review guardrail so AI never silently overwrites verified problems. Copy single Markdown cards or export A4/A3 PDF & Word whenever needed.
      </p>
    </td>
  </tr>
</table>

## Local Archive Loop

```mermaid
flowchart LR
  A["Ingest Sources<br/>Word / PDF / Photos"] --> B["Human Verification<br/>Original Scan · Math & Figures"]
  B --> C["Math History Archive /eagle<br/>FTS5 Search · Evidence · Variants"]
  C --> D["Whiteboard / OneNote<br/>Parametric Geometry · Deep Links"]
  C --> E["AI Collaboration<br/>CLI / MCP · Study Companion"]
  C --> F["Export On Demand<br/>Markdown / PDF / Word"]
```

## Quick Start

1. **Install on Windows 10 / 11**: Download `TiYouJu-Setup-3.6.5.exe` (recommended, per-user, no admin required) or `QuestionBankCard-3.6.5-portable.zip` from [tiyouju.com](https://tiyouju.com) or [GitHub Releases](https://github.com/CEHNICA/question-bank-card/releases/latest), or run:

```powershell
irm https://github.com/CEHNICA/question-bank-card/releases/latest/download/install.ps1 | iex
```

2. **Try Offline in 3 Minutes (No API Key)**: Launch and click **Manual Cropping Practice** to walk through cropping, formula verification, archiving, and export using built-in sample pages without touching your main library.
3. **Connect AI Assistants**: The installer configures the `tiyouju` CLI and MCP skills automatically. See [AGENTS.md](AGENTS.md).

## Local-First & Privacy

TiYouJu binds only to localhost (`127.0.0.1`). Your SQLite database, original papers, and handwritten scans stay strictly on disk with zero background telemetry or uploads. External OCR (MinerU) or LLM calls happen only when explicitly triggered, with API keys encrypted via Windows DPAPI.

<details>
<summary><strong>Developer Stack, Build & Test Gates</strong></summary>

<br />

- **Desktop & CLI**: Python 3.12 · Win32 native window · PyInstaller + Inno Setup 7 · `tiyouju` CLI / MCP Server
- **Backend**: Django + SQLite (WAL + FTS5) · PyMuPDF · `python-docx` · OMML / MathType MTEF parser
- **Frontend**: Zero-build modular JS (ESLint + `tsc`) · virtualized list · KaTeX · `js-draw` parametric whiteboard

```powershell
.\dev.ps1 -Task check
.\dev.ps1 -Task build -Version 3.6.5
```

</details>

<details>
<summary><strong>Code Signing Policy</strong></summary>

<br />

Public `3.6.5` installers are currently unsigned. See [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md) and [PRIVACY.md](PRIVACY.md) for signing roadmap and verification details. Never attach real student PII, `.sqlite3` databases, or API keys to public issues.

</details>

## Community & License

[Issues](https://github.com/CEHNICA/question-bank-card/issues) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Privacy](PRIVACY.md) · [AGPL-3.0 License](LICENSE)
