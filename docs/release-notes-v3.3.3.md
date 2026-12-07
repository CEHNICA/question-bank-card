# 题有据 3.3.3

本版聚焦**单图重读异步补图修复**、**配图裁剪精度升级**、**审核页题型选择与快捷修复体验**，以及**官网 123 云盘国内直链加速与发版自动同步**。

## 配图与单图识读修复

- **单图重读恢复异步 MinerU 补图与刷新按钮**：修复单张图片在看图模型额度耗尽后切换模型点「重新识读」时不触发后台 MinerU 自动抠图的问题；区分**额度/异常自动回退手工**与**人工明确停止 MinerU**（仍严格遵守云授权与手动停止边界）；兼容 `3.3.2` 及之前已受影响的旧单图卡，在「可能漏图」面板提供 **`自动补图 (MinerU)`** 入口，后台任务提示条区分 `MinerU 正在后台自动抠图` 文案并内嵌 **`刷新题卡`** 按钮（同时避免与旗标重复展示）。
- **配图裁剪精度与自然比例适配**：自动框裁图改为按框边纸底亮度自适应计算墨迹阈值（偏灰/阴影拍照图不再把纸底误判为墨迹、暗底图不做自动外扩、小分辨率截图按长边缩放余量），并支持对让满余量仍压墨的边撤回原框；人工在「配图」编辑器里框选或调整的框严格所见即所得、不做外扩；配图 URL 缓存摘要联动更新，画布缩放与容器 `aspect-ratio` 改用原图自然宽高比（`naturalWidth` / `naturalHeight`）。

## 审核页交互升级

- **题型选择器与内联快捷修复**：重构审核页题型选择交互、内联编辑快捷修复工具与过期旗标同步逻辑，减少审题改字和选题型时的多余跳转。

## 官网、社区与下载分发

- **123 云盘国内直链 302 加速与自动发版同步**：官网下载接口接入 123 云盘直链空间（`.cn` 官方直链域名自动 302、海外走免费 R2、支持 `?source=cn`/`?source=r2` 与异常自动回退 R2）；`packaging/upload-123pan.py` 集成至 `release-local.ps1` 与 GitHub Actions 发版流水线（支持幂等跳过、指数退避重试与保留最近 3 个版本）。
- **窄屏适配与慢代理秒开**：修复官网与社区在 320px–480px 窄屏下的横向裁切与溢出；官网与社区 Worker 内联关键 CSS/JS，补充静态资源长缓存与首屏下方截图懒加载。

## 验证

- **静态检查**：`ruff check`、`mypy` 与 `eslint frontend` 零错误。
- **自动化测试**：后端 `core.test_figure_jobs`（**15 项**）、`core.test_figure_crop_margin`（**12 项**）、`core.test_photos` / `core.test_switch_to_manual` / `core.test_reread_lane` / `core.test_manual_intake_review` / `core.test_local_intake`（**137 项**）、`core.test_figure_endpoint_errors` / `core.test_figure_no_figure_confirm` / `core.test_reader_readiness`（**25 项**），前端相关回归测试，以及 `test_packaging` / `test_upload_123pan` 均已通过。
