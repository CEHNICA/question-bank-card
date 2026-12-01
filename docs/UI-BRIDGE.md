# 界面桥（qb-ui/1，只读第一版）

给 AI 看软件当前界面用的。不是截图，是页面自己读出来的一棵**语义界面树**：
页面在哪、弹了什么框、有哪些按钮、哪个是灰的、为什么灰、刚才报了什么错。

普通浏览器 Agent 常常靠截图加坐标点击；这里走另一条路：页面比任何外部程序都清楚
自己的 DOM，所以让页面自己报一份“文字说明书”，AI 读文字就能看懂界面。这一版只读，
点击/填写等动作接口留到下一步，仍按提案与人工审核的规矩来。

## 命令

```powershell
tiyouju ui                      # 默认摘要：页面、状态、可操作项、提示、最近操作
tiyouju ui snapshot --full      # 连正文一起看
tiyouju ui snapshot --focus e12 # 只看某个 ref 所在的这一块
tiyouju ui --json               # 原始快照（含 ref、bounds、隐藏原因）
tiyouju ui history --limit 30   # 最近点击、请求、提示、控制台报错
tiyouju ui wait --since 37 --timeout 20  # 等界面变化，最多 25 秒
tiyouju ui status               # 有哪些页面/标签页连着，各自多新
```

MCP 对应：

- `look_at_screen(detail, focus, wait, tab)`：看当前界面。
- `wait_for_screen_change(since, timeout, tab)`：等界面变化。

## 窗口里能看到什么

AI 看界面时，窗口不是“悄悄看”：

- 左下角短暂出现「AI 正在看界面」的小胶囊；AI 等待界面变化时显示「AI 正在观察界面」。
- 带 `--focus e12` 时，对应控件会出现一圈高亮和一个小圆点，1 秒多后自动消失。
- 提示层在浏览器顶层（和弹窗同级），所以对话框打开时也能看见；它不拦截鼠标，不改变页面状态，也不会进入界面快照。

这一版不移动系统鼠标，也不显示 Ego Lite 那种真实光标轨迹；它是页面内的“Agent 在场提示”，
在 WebView2、Edge 和开发浏览器里都能用。

## 快照里有什么

```json
{
  "schema": "qb-ui/1",
  "revision": 37,
  "page": {"url": "/eagle", "title": "题有据 · 题库工作台", "kind": "eagle", "ready": true,
           "viewport": {"w": 1440, "h": 860, "dpr": 1.25}},
  "context": {"shown": 24, "total": 386, "basket": 2, "filters": {"type": "single_choice"}},
  "dialogs": [{"ref": "e40", "title": "答案编辑器", "dirty": true}],
  "focus": {"ref": "e3", "role": "searchbox", "name": "搜索题目"},
  "notices": [{"kind": "success", "text": "已显示 24 道", "at": "09:41:07"}],
  "errors": [{"kind": "console", "text": "保存失败：题库正在忙", "at": "09:41:08"}],
  "recent": [{"at": "09:41:02", "action": "click", "target": "筛选"}],
  "tree": [{"ref": "e1", "role": "button", "name": "保存", "actionable": true,
            "state": {"disabled": true}, "disabled_reason": "题库正在忙"}],
  "hidden": [{"ref": "h1", "role": "button", "name": "批量通过", "reason": "当前筛选下没有可入库的题"}],
  "stats": {"nodes": 84, "actions": 24, "truncated": false, "omitted": 0}
}
```

- `ref` 只在当前快照有效；界面一变，旧 ref 自动作废。
- `context` 是页面自己的业务状态（筛选、题数、试题篮、有没有未保存改动），不靠猜 DOM。
- `hidden` 专门回答“按钮为什么看不见/点不了”。
- 正文只给短预览；题干、选项、图片用现有的题库工具取，避免重复和 token 爆炸。

## 协议

页面侧 `frontend/ui-bridge.js` 长轮询，Django 侧 `backend/core/ui_bridge.py` 做内存中转：

| 方法 | 路径 | 谁用 | 作用 |
| --- | --- | --- | --- |
| POST | `/api/ui/page/register` | 页面 | 注册标签页 |
| POST | `/api/ui/page/state` | 页面 | 上报快照 |
| GET | `/api/ui/page/poll` | 页面 | 长轮询取命令（`snapshot` / `watch`） |
| POST | `/api/ui/page/result` | 页面 | 回命令结果 |
| POST | `/api/ui/page/leave` | 页面 | 页面离开 |
| GET | `/api/ui/agent/state` | CLI/MCP | 读最新快照 |
| POST | `/api/ui/agent/wait` | CLI/MCP | 等 revision 变化 |
| GET | `/api/ui/agent/history` | CLI/MCP | 最近操作/报错 |
| GET | `/api/ui/agent/status` | CLI/MCP | 有哪些页面 |

- 快照上限 512 KB；超过时页面退化成摘要。
- 命令 8 秒超时；页面卡住时 CLI 会明确说“页面没有回应”，这本身也是诊断。
- 单进程内存态：软件重启后页面重新注册，不写数据库。

## 安全边界

- 只读：这一版没有点击/填写/按键。后续动作会复用 ref，但写操作仍按现有提案/人工审核规则走。
- 本地：所有接口只接受 `127.0.0.1`/`::1` 和 `X-QB-Request`，不联网。
- 脱敏：密码框、`.credential-secret-text`、`.api-secret-input`、`data-qb-secret` 节点的值
  在页面和服务端各脱敏一次；服务端再次检查，页面漏标也漏不出去。
- 不执行任意脚本：桥没有 `eval`/`new Function`，AI 只能看和等。
- 测试只用隔离的虚构数据，不读取真实题库或密钥。

## 维护

界面改了，命令不用跟着改：命令里没有按钮名字，ref 是每次看界面时现场生成的。
需要动的只有三件约定：

1. 新页面记得在 HTML 里加载 `/ui-bridge.js`（`frontend/test_ui_bridge.js` 会检查）。
2. 页面有重要业务状态时，调 `window.QBUi.registerPage({kind, describe})`；不调也能看 DOM。
3. 将来加写操作时，新的人工专属控件加 `data-qb-human-only`；服务端还会有全局兜底。

## 已知边界

- 纯视觉问题（错位、遮挡、颜色）文字树看不出来；先用 `detail=full` 和 bounds，
  需要像素时再补截图。
- 画布内容（原卷、框选范围）不在 DOM 文本里；题干/原图走现有题库工具。
- 系统文件选择框、打印框、原生退出确认框会挡住页面；这时快照会超时，属于预期。
- 同一台电脑开多个页面时，默认选最近活跃的一个；`--tab` 可指定。

## 测试

```powershell
backend\.venv\Scripts\python.exe backend\manage.py test core.test_ui_bridge
node --test frontend/test_ui_bridge.js
```
