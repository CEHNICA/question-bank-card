# 题有据 3.8.9

> 把「手机拍试卷 → 豆包 → 题有据 → 组卷 → 导出 PDF / Word」整条线交给豆包：新增服务端自动排版导出接口、CLI 与 MCP 能力；同时修掉高清配图被放大到整页的问题，并让 Word 自动导出复用预览实测分页。

## 豆包端到端自动成卷

- **后端直接自动排版导出**：新增 `POST /api/library/export-auto`，传入草稿或试卷 ID 与排版选项，由服务端生成公式渲染数据并调用现有 PDF / Word 排版引擎，无需前端页面参与，也不要求豆包或 CLI 本地装 KaTeX。
- **CLI：一条命令出卷**：`tiyouju export --draft <草稿ID> --formats pdf docx --out <目录>`（也支持已发布试卷 / 文件夹），自动下载生成的 PDF、Word 到指定目录；配套 `tiyouju export --help` 与文档。
- **MCP：`export_paper`**：电脑版豆包连接题库 MCP 后可直接调用 `export_paper` 输出 PDF / Word；同时保留组卷草稿的增删改查，整条「上传照片 → 录卷 → 组卷 → 导出 → 发回文件」都能在豆包对话里完成。
- **技能文档补全**：新增 `tiyouju skill --topic export`（`references/paper-export.md`），把从试卷照片到 PDF 交付的完整步骤、CLI / MCP 示例和交付话术整理成一篇；`SKILL.md`、`commands.md`、`library-operations.md`、`assistant-operations.md` 同步补上导出行与入口。

## 配图尺寸与分页

- **默认配图最大宽度统一为 300px（约 79.4mm）**：过去高清清稿图（如 2076×969、1487×1436）按 150dpi 自然尺寸铺满 178mm 正文栏，导致第 12 题独占一页、前页留下半页空白。现在预览（`exam-layout.js`）、题库题卡（`qb-render.js`）、PDF / Word（`library_export.py`）和配图估算接口（`figure_layout_api.py`）四处统一收口到题库卡片口径，高度仍受 A4 页高兜底；老师手动填写的毫米数不受影响。
- **实测效果**：用真实 19 题高一数学周末测试草稿实测，导出由 5 页（第 12 题单图占一页、第 2 页半页空白）回到 4 页布局：第 1 页 1–7 题、第 2 页 8–12 题、第 3 页 13–17 题、第 4 页 18–19 题。
- **Word 自动导出复用 PDF 预览测量**：新增 `library_pdf.measure_layout`；Word / 分卷自动导出前先用同一套 PDF 预览排版引擎量出分页，再合并进 Word 排版参数。实测该 19 题卷 PDF 与 Word 均为 4 页、逐题分页一致；Word XML 中选项 0 个表格、143 个 OMML 公式、配图 6 张，选项四栏横排。

## 清稿提示词

- **斜拍数学配图自动摆正**：`figure-restoration` 增加【摆正纠偏（重要）】硬要求——斜着拍、透视拍到的几何图 / 函数图 / 坐标图必须还原成正视、水平垂直的规范图（斜二测图等原图本来斜视的除外），并补充核对表与提速要点，避免豆包把清稿做得「很清晰但坐标系还是歪的」。

## 验证

- 导出相关后端 246 项测试通过（4 项按环境跳过）；配图布局前端对照脚本通过。
- 真实 19 题草稿端到端：`tiyouju export` 22 秒输出 4 页 PDF 与 4 页 Word；Word 经 Microsoft Word 转 PDF 后逐页目视核对，题号、配图、选项分页与预览一致。