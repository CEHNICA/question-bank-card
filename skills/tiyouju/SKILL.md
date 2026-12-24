---
name: tiyouju
description: 安装和操作题有据 Windows 本机软件，把数学试卷、题目整理成可追溯题库。用于安装升级、处理试卷、核对题卡、整理题库，以及在关联 OneNote 写入和排版解答、批改手写步骤；显式要求审代码或介绍项目时先按该要求工作。
---

# 题有据技能导航

本页只做**版本核对、红线提醒与主题路由**，各场景细节只保留在唯一权威参考文档里，不再重复铺陈。用 `tiyouju skill --topic <主题>` 或 MCP `skill_guide` 按需读取对应章节；用 `tiyouju skill --help` 查看全部主题。

## 起手核对与核心红线

1. **先查本机能力**：联机操作优先使用已连接 MCP 或本机 CLI；接手新环境或遇到参数差异时先跑 `tiyouju capabilities --json`（MCP `capabilities`），主程序未启动可加 `--offline`。
2. **只出待核对黄卡，不擅自通过/入库**：所有切题与整页直出均停留在待核对状态；已入库题面改动走 `tiyouju propose` 提案等待老师采纳（仅用户明确要求的配图清稿替换按清稿流程执行）。
3. **默认帮用户省软件 API 额度**：常规小卷（≤8 页）且当前助手自身支持看图时，优先由助手亲自看图直录（`tiyouju upload` → `tiyouju pages` / `tiyouju blocks` → `tiyouju cut --snap-blocks`）；大卷（>8 页）、纯文本客户端或用户指定后台跑时走 `tiyouju fast-intake`。
4. **隐私与授权边界**：白板默认先引导独立思考；LAN 共享、手写写入与云识读均须按用户明确授权执行，不得擅自读取或外传私人档案。

## 按任务查权威指南

| 任务场景 | CLI / MCP 主题 | 权威入口 | 一句话说明 |
| --- | --- | --- | --- |
| 安装、接入、权限与故障排查 | `connect` | [助手操作](references/assistant-operations.md) / [安装收尾](references/install-finish.md) | 安装升级、客户端接入、`tiyouju lan-status` 诊断与红线说明 |
| 收卷、切题、录卷前确认与双轨直录 | `intake` | [录题与审核](references/intake-review.md) | 省额度双轨选择、录卷前一次性确认与 `tiyouju cut` 直录规范 |
| 整页直出快速录卷（大卷/后台） | `fast` | [快速录卷](references/fast-intake.md) | `tiyouju fast-intake` 参数、策略选择与重试兜底 |
| 教辅按章节重复结构提取 | — | [教辅结构](references/book-structure.md) | 教材/教辅目录切分与只读快照脚本使用 |
| 查题、逐题核对、改字、补图与入库 | `question` | [逐题工作流](references/question-workflow.md) | `tiyouju locate` 查题、核对改字、配图处理与通过入库 |
| 题库文件夹、查重变式、标签与备份 | `library` | [题库操作](references/library-operations.md) | `tiyouju folders` 整树归档、查重变式、标签答案与备份迁移 |
| 配图清稿、摆正纠偏与批量对照替换 | `figure-restoration` | [配图清稿](references/figure-restoration.md) | 忠实复原不解题、批量导出清稿对照与确认后写回 |
| 端到端组卷与直接导出 PDF / Word | `export` | [豆包成卷流程](references/paper-export.md) | `tiyouju export` 直接出 PDF / Word / 拆分卷，无需进网页点导出 |
| OneNote 手写批改与笔记写回 | `onenote-review` | [OneNote 专项指南](references/onenote-review/SKILL.md) | `tiyouju onenote` 只读看图批改、放大疑点行与按需写回解答 |
| 全部 CLI / MCP 参数速查 | `commands` | [命令手册](references/commands.md) | 子命令完整参数与 MCP 工具映射 |
