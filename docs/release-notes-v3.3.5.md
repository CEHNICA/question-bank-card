# 题有据 3.3.5

本版重点解决**桌面图标白边**与**开启 123 云盘直链加速后的应用内自动更新报错**，并纳入发版同步流水线的 Windows UTF-8 兼容修复。

## 应用内更新与官网分流修复

- **修复「更新地址不是 tiyouju.com。」报错**：客户端应用内更新器（`backend/core/app_update.py`）基于安全校验要求最终响应域名必须留在 `tiyouju.com` / `www.tiyouju.com`。开启 123 云盘直链加速后，官网 Worker 原本会对国内 IP 的 `/download/installer` 一律返回 `302` 跳转到 `123clouddisk.cn`，导致应用内更新器报错中断。
- **按端精准分流**：官网 [pan123.mjs](https://github.com/CEHNICA/question-bank-card/blob/main/website/lib/pan123.mjs) 与 [worker.js](https://github.com/CEHNICA/question-bank-card/blob/main/website/worker.js) 识别到 `User-Agent: tiyouju-update`（且未显式指定 `?source=cn`）时，自动保留在 `tiyouju.com` 同源 Cloudflare R2 直吐（支持 6 路并发 `Range`）；浏览器正常下载和 `?source=cn` 仍享受 123 云盘国内直链 302 加速。
- **客户端显式固定**：`app_update.py` 的 `INSTALLER_URL` 现显式携带 `?source=r2`。

## 桌面端与全站图标透明圆角重构

- **消除桌面图标白边**：此前 `assets/app-icon.png` 与 `assets/app.ico`（16–256 全 7 档尺寸）在圆角外侧垫了纯白底色，在 Windows 桌面、任务栏和深色背景下呈现明显白边。现已对图标四角进行超采样圆角透明化与边缘去白边着色处理。
- **全端同步更新**：同步更新了 [assets/app.ico](https://github.com/CEHNICA/question-bank-card/blob/main/assets/app.ico)、`assets/app-icon.png`、`frontend/app-icon-256.png`、`frontend/favicon.png`、官网与社区图标及分享卡片 `og-cover.png`。
- **回归守卫**：`test_app_window.py` 新增 `test_brand_icons_have_transparent_corners` 断言，确保多尺寸 `.ico` 每帧与各 PNG 图标四角透明无白边。

## 发版同步脚本修复

- 为 `packaging/upload-123pan.py` 强制设置 UTF-8 控制台编码，并在 `.github/workflows/release.yml` 补充 `PYTHONUTF8`/`PYTHONIOENCODING`，避免 Windows Runner 上打印中文日志报 `cp1252` `UnicodeEncodeError`。
- 移除 `.github/workflows/release.yml` 官网镜像预热步骤中的无效参数 `-OutFile $null`。
