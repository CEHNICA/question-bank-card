# 题有据 3.3.9

本版重点修复**部分 Windows 电脑打开题有据后一直停在「正在载入 / 正在载入试题数据...」且点击「设置」无反应**的问题（便携绿色版与安装版均受益）。

## 启动器：拦截 WebView2 缺失，不再静默回退到 IE11 内核

- **启动前核验 WebView2 运行环境**：在 `app_window.py` 新增 `_webview2_availability()`，创建桌面窗口前检查 `.NET Framework >= 4.6.2` 与 `Microsoft Edge WebView2 Runtime >= 86.0.622.0`。
- **自动改用新版 Edge / Chrome 独立窗口**：当本机缺少或损坏 WebView2（常见于 Win10 LTSC、精简版系统或卸载过 Edge 的环境）时，不再让 `pywebview` 静默降级为 IE11（MSHTML），而是自动改用本机 Edge / Chrome `--app=` 独立窗口打开并支持再次双击图标唤起已有窗口；若本机同时缺少 Edge 与 Chrome，则明确弹窗说明原因并引导安装 WebView2 Runtime。

## 题库工作台：初始化加固与纯 ES5 启动诊断看门狗

- **防顶层存储异常中断与启动竞态**：为 `frontend/eagle/workbench.js` 中剩余顶层 `localStorage` 读写补齐 `try/catch`（避免窗口存储目录受限或损坏时整份脚本在顶层直接中断），同时兼容 `DOMContentLoaded` 已触发时直接执行 `init()`，并为 `init()` 补齐可见错误提示与刷新入口。
- **纯 ES5 兜底诊断与设置按钮回退**：在 `frontend/eagle/index.html` 加入纯 ES5 的早期报错采集与启动看门狗。即使页面在老旧浏览器内核中打开或主脚本加载失败，也会自动替换「正在载入试题数据...」与「正在载入题库文件夹树...」为清晰诊断说明及刷新按钮，点击「设置」也会给出明确提示，不再毫无反应。
