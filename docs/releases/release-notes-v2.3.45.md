# 题有据 2.3.45（未签名版）

**修复 Windows 下 OneNote「AI 订正答案（OpenCode）」拉起全黑空框、消除后台黑框闪烁，并解决反复授权、窗口躲在后台与 Web 端模型切换失效问题。**

## 修复内容

- **原生 OpenCode 桌面窗口与离线 KaTeX 数学公式渲染**：打包桌面版优先用内置 WebView2 独立桌面窗口（`opencode_window.py`，`--internal-role opencode-window`）展示 OpenCode 原生会话界面，自带离线 KaTeX 字体与公式自动渲染（兼容 OpenCode CSP 策略与流式 Markdown 更新），支持单窗复用切换题目并自动置前到 OneNote 之前；其余环境依次回退 Edge/Chrome `--app=` 独立窗口、默认浏览器与保留真实控制台的 `opencode attach` 终端。
- **免去反复跨目录授权中断**：`opencode.json` 默认配置与旧项目自动补齐 `read` / `glob` / `grep` / `list` / `skill` / `external_directory`（均 `allow`，保持 `webfetch: deny` 与用户已改模型/权限不变），并在新建会话（`create_session`）同步带上会话级 `permission` 规则集；同时修正 `_has_busy_session`，排除卡在待授权确认的旧会话阻塞，确保升级后立即平滑切换并加载新权限。
- **稳定服务端口与同步 Web 端切换的模型**：`ensure_server` 优先固定使用 `18768` 端口，并把你在 OpenCode Web 端左下角切过的模型自动同步回专属项目 `opencode.json` 与首轮 `prompt_async` 请求（同时保留向导里的手动修改优先权）；无论重开同一道题还是切换到另一道新题，都不会被默认模型盖回。本机回环请求显式绕过系统代理，向导刷新到的可用视觉模型同步缓存展示，并在设置文案中说明左下角模型切换与 `Manage models` 开关位置。
- **消除后台服务子命令黑框闪烁**：`ensure_server` 与 `tiyouju_protocol._launch_server_process` 在 Windows 上改用 `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`（替换 `DETACHED_PROCESS`），避免 OpenCode 后台调用 `tiyouju.exe` 等命令时弹出控制台黑框；同时为 `.opencode-server.json` 记录 `window_hidden` 与 `config_sig` 标记，升级后自动平滑切换旧版空闲服务。
- **修复终端服务商登录入口**：`open_providers_terminal` 移除 `DEVNULL` 重定向，确保点击「去终端配置 API 密钥」能正常呈现交互式登录终端。
- **Eagle 工作台贴标与快捷键修复（合入 `codex/eagle-keyboard`）**：恢复单键 `T` 触发贴标并在右栏收起或专注模式下自动展开；修复鼠标滑过重绘 DOM 导致点击联想候选丢失的问题，完善批量贴标已有标签交集检查与防重提交、中文输入法/弹窗/`Space`/`Tab` 按键守卫，并更新收藏按钮提示（`Ctrl+S`）与快捷键说明面板。

## 回归与验证

- 新增覆盖原生 Web 会话窗口、Win32 前台置顶、权限向后补齐、配置变更自动重载服务、首选端口 `18768`、`ProxyHandler({})` 绕过代理、缓存模型清单、`open_providers_terminal` 及旧服务自动切换的单元测试。
- 本机隔离环境下通过 `runserver` 隐藏进程联调 `ensure_server` 与窗口拉起/置前流程，确认零 `ConsoleWindowClass` 黑框且 `/agent` 权限与二次置前均正常生效。
- `core` 全部测试、`unittest` 桌面与打包测试、前后端/官网/社区测试、`ruff check` / `ruff format --check` 与 `eslint` 全部通过。

仅 Windows 安装包，未签名；提供便携版、安装包、对应源码与 SHA-256 校验清单。
