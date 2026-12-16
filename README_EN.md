<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/readme-hero-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/readme-hero-light.svg" />
    <img src="docs/assets/brand/readme-hero-light.svg" width="100%" alt="TiYouJu — Turn scattered exam papers into your private, evidence-backed question bank." />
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
  <a href="https://tiyouju.com/"><strong>Website &amp; Download</strong></a>
  &nbsp;·&nbsp;
  <a href="https://community.tiyouju.com/"><strong>Question Pack Community</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/CEHNICA/question-bank-card/releases/latest"><strong>GitHub Releases</strong></a>
  &nbsp;·&nbsp;
  <a href="docs/使用指南.md">User Guide (ZH)</a>
  &nbsp;·&nbsp;
  <a href="AGENTS.md">AI Agent CLI/MCP</a>
  &nbsp;·&nbsp;
  <a href="CHANGELOG.md">Changelog</a>
  &nbsp;·&nbsp;
  <a href="README.md">简体中文</a>
</p>

> **Turn scattered exam papers into your private, evidence-backed question bank (Windows 10 / 11 · Local-First · Open Source)**
>
> Ingest Word, PDF, and photographed papers directly on your machine. Every question preserves its original paper provenance and student handwriting evidence, enters the bank only after human review, and exports to print-ready PDF or Word with pixel-accurate layout parity.

## Core Capabilities · `v3.6.0`

<table>
  <tr>
    <td width="50%" valign="top">
      <h4>Dual-Track Word (.docx / .doc) Parsing</h4>
      <p>Directly reads <code>.docx</code> without OCR to extract stems, OMML / MathType equations, bold vectors (<code>\boldsymbol</code>), and embedded figures (silently converts legacy <code>.doc</code> via local Word/WPS). Supports structured handout/example/variant splitting, full Adobe Symbol glyph mapping, automatic answer/solution separation, and background PDF rendering as review evidence.</p>
    </td>
    <td width="50%" valign="top">
      <h4>Offline Deduplication &amp; Multi-Source Evidence</h4>
      <p>Detects exact duplicates and skin-swapped variants locally in milliseconds across both review and library views. Merging keeps one clean question card while attaching multiple original papers and student handwritten work as evidence tabs. Unified <code>return_to</code> navigation restores filters, selections, and scroll position seamlessly.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>Exam Assembly, A3 Dual-Column &amp; WYSIWYG Figures</h4>
      <p>Supports per-question and section scoring, <strong>A4 single-column</strong> and <strong>A3 landscape dual-column</strong> layouts with mirrored binding margins, and usage history tracking to prevent duplicate test questions. Built-in <code>QBFigureWysiwyg</code> offers Word-grade drag-to-resize (<code>5–178mm</code>) and native OOXML <code>wrapSquare</code> text wrapping with shared layout logic across preview, PDF, and Word.</p>
    </td>
    <td width="50%" valign="top">
      <h4>/eagle 10k+ Virtual List, Dual Views &amp; Global Undo</h4>
      <p>Smooth virtual scrolling with KaTeX HTML caching and SQLite FTS5 full-text search handles 10,000+ questions effortlessly. Switch between <strong>Card</strong> and <strong>Compact</strong> views without losing scroll position, preserve scroll anchors when editing tags/stars/answers, double-click for <strong>Quick Look</strong> inspection, and undo across 7 domains via unified <code>UndoService</code> (<code>Ctrl+Z</code>).</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>Offline Ink Whiteboard &amp; AI Study Companion</h4>
      <p>Powered by <code>js-draw</code> (MIT), the whiteboard embeds crisp KaTeX cards and unlimited figures with multi-brand pen-tablet pressure calibration (Wacom, Huion, XP-Pen, Surface, etc.), vector lasso clipboard (<code>Ctrl+C/V/X/D</code>), and parametric geometry recognition. The optional study companion observes pauses and gives step-by-step hints.</p>
    </td>
    <td width="50%" valign="top">
      <h4>On-Demand Extension Center</h4>
      <p>Official plugins stay zero-footprint until enabled: <code>tiyouju-reader</code> provides multi-layer textbook annotation, margin zoom boxes, and drag-to-capture questions; <code>tiyouju-knowledge-graph</code> builds interactive knowledge networks from tag hierarchies. Updates are SHA-256 verified and backed up with your data.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>3-Pane Editor, 600% Anchor Zoom &amp; OneNote Sync</h4>
      <p>Side-by-side original paper lightbox (up to <strong>600%</strong> zero-drift cursor-anchored zoom, <code>[</code>/<code>]</code> sidebar toggles), central editor with inline tag creation, star ratings, and <code>A–H</code> options, plus live KaTeX preview. Deep-links directly to and from OneNote pages.</p>
    </td>
    <td width="50%" valign="top">
      <h4>AI Agent CLI / MCP &amp; Human-in-the-Loop Guardrails</h4>
      <p>Ships with the <code>tiyouju</code> CLI and MCP server (including <code>set_figures</code> and <code>check_layout</code> A4/A3 layout checks) for Claude Code, Codex, Cursor, or Doubao. Model channels pre-validate IDs with sanitized, readable errors—and AI agents can never overwrite human-approved questions without teacher sign-off.</p>
    </td>
  </tr>
</table>

> See [v3.6.0 Release Notes](docs/releases/release-notes-v3.6.0.md) and [CHANGELOG.md](CHANGELOG.md) for full details.

## Interface Highlights

<p align="center">
  <img src="docs/assets/screenshots/review-workspace.webp" width="100%" alt="TiYouJu Question Review Workspace" />
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/source-view.webp" width="100%" alt="Source Paper Highlighting" /><br />
      <sub><strong>Source Provenance</strong>: Jump back to exact text and figure crops on the original paper.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/compare-view.webp" width="100%" alt="Side-by-Side Comparison" /><br />
      <sub><strong>High-Res Verification</strong>: Cursor-anchored zoom, two-point cropping, and region OCR.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/library-and-basket.webp" width="100%" alt="Question Library and Basket" /><br />
      <sub><strong>Library &amp; Exam Basket</strong>: Multi-dimensional tags, FTS5 search, smart folders, and batch selection.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/assets/screenshots/paper-preview.webp" width="100%" alt="WYSIWYG Exam Preview" /><br />
      <sub><strong>WYSIWYG Paper Preview</strong>: Section scoring, A4/A3 dual-column layout, and PDF/Word parity.</sub>
    </td>
  </tr>
</table>

## Quick Start (Windows 10 / 11)

- **Installer (Recommended)**: Download `TiYouJu-Setup-3.6.0.exe` from [tiyouju.com](https://tiyouju.com/#download) or [GitHub Releases](https://github.com/CEHNICA/question-bank-card/releases/latest) (per-user install, no admin required, supports in-place upgrades).
- **Portable Edition**: Download `QuestionBankCard-3.6.0-portable.zip` and extract anywhere. Both editions share the same local user data directory and keep your library intact on uninstall.
- **One-Line PowerShell Install**:

```powershell
irm https://github.com/CEHNICA/question-bank-card/releases/latest/download/install.ps1 | iex
```

- **Try Without API Keys**: Click **Manual Cropping Practice** right after launch (or import the bundled [demo paper](docs/demo/tiyouju-demo-paper.pdf)) to test the full workflow completely offline.

## Local-First Privacy Boundary

TiYouJu binds to `localhost` only and stores your SQLite database and original paper images locally with **zero background telemetry or uploads**. Cloud OCR (MinerU) or LLM vision/tagging endpoints are called strictly on explicit user action, with API keys encrypted via Windows DPAPI. See [PRIVACY.md](PRIVACY.md) for details.

## Development & Quality Gates

- **Stack**: Python 3.12 · Django + SQLite (WAL + FTS5) · PyMuPDF · `python-docx` · Zero-build modular JS + KaTeX · PyInstaller + Inno Setup 7
- **Run full checks**: `.\dev.ps1 -Task check` (ruff, eslint, mypy, Django migrations, 950+ frontend tests & 3,700+ backend tests)
- **Release regression checklist**: [docs/releases/REGRESSION_CHECKLIST.md](docs/releases/REGRESSION_CHECKLIST.md)

## License & Code Signing

- Licensed under [AGPL-3.0-only](LICENSE). See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).
- Current `3.6.0` public releases are unsigned ("未签名版"); see [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md).
- When opening public issues, **never attach real student names, handwritten personal data, `.sqlite3` files, logs, or API keys**.
