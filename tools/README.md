# `tools/` 目录导航

本目录收录题有据（TiYouJu）的开发期验收、维护与基准评测脚本；**不随安装包或便携版分发**。
日常质量门禁（`ruff check backend tools` 与 `ruff format --check backend tools`）覆盖本目录及全部子目录。

## 1. 常驻维护与统一入口（根目录）

| 文件 / 目录 | 用途 | 常用方式 |
| --- | --- | --- |
| `run_acceptance.py` | 浏览器与端到端验收统一调度入口，自动发现并运行根目录 `check_*.py` | `.\backend\.venv\Scripts\python.exe tools\run_acceptance.py` |
| `bank_fingerprint.py` | 题库只读指纹工具（升级前后核对题数、标签数与内容哈希，绝不写库） | `python tools/bank_fingerprint.py` |
| `build_mathml_corpus.js` | 生成 KaTeX → MathML 语料固件，供 Python 侧 Word 导出测试使用 | `node tools/build_mathml_corpus.js` |
| `normalize_eol.py` | 按 `.gitattributes` 规范化工作区文本换行符 | `python tools/normalize_eol.py` |
| `audit_mutation_line_endings.py` | 审计变异校验脚本（含 `archive/mutations/`）是否误把 LF 文件改写为 CRLF | `python tools/audit_mutation_line_endings.py` |
| `measure_word_pictures.ps1` | 调用本机 Word COM 实测导出 `.docx` 配图排版位置（供 `check_figure_centring.py` 调用） | 由 `check_figure_centring.py` 自动调用 |
| `benchmark/` | 切题准确率离线评分与真实 API 速度/识别基准评测套件（详见 `tools/benchmark/README.md`） | `python tools/benchmark/score_layout.py ...` |

## 2. 活跃验收脚本（`tools/check_*.py`）

根目录保留由 `run_acceptance.py` 自动发现以及打包/发布验收文档直接引用的 `check_*.py`（共 63 个），按场景分为：

- **打包与安装版核验**：`check_assistant_setup.py`（见 `packaging/README.md`）、`check_assistant_release.py`、`check_frozen_pdf_browser.py`、`check_installed_tick.py`、`check_lan_mobile.py`
- **隔离数据浏览器回归**：`check_*_browser.py`（如 `check_api_setup_browser.py`、`check_library_ux_browser.py`、`check_question_layout_browser.py`、`check_tag_hierarchy_browser.py`、`check_practice_browser.py` 等），均使用隔离 `tmp/` 数据目录，不触碰用户题库
- **端到端交互与导出体检**：`check_bank_health.py`、`check_console_sweep.py`、`check_export_roundtrip.py`、`check_figure_centring.py`、`check_fullscreen_editors.py` 等

> 新增常驻验收脚本时请遵循 `check_<domain>.py` 命名，并在需要特定运行参数时同步登记到 `run_acceptance.py`。

## 3. 历史归档脚本（`tools/archive/`）

以下目录收纳特定版本的历史一次性排障、变异校验与临时实测脚本，保留在仓库中供溯源复查，不参与 `run_acceptance.py` 默认巡检：

- `tools/archive/mutations/`（27 个 `mutation_check_*.py`）：特定历史版本（如 1.25.x）为验证单测防退化而编写的一次性变异校验脚本
- `tools/archive/probes/`（10 个）：布局探针（`probe_*.py`）、1.12.7 专项压测（`check_1127*_stress.py`）、面板截图与 Word 自然排版探针（`shot_edit_panel.py`、`word_layout_probe.py`）
- `tools/archive/one-off/`（14 个）：历史临时实测、回环接收器与一次性数据修复脚本（如 `recover_swept_suggestions.py`、`export_receiver.py`、`measure_all_figure_rows*.py`、`verify_exported_files.py` 等）
