# 题有据 2.3.44（未签名版）

**OneNote 练习页新增「AI 订正答案（OpenCode）」一键订正并严格遵守「一题一会话」；「接 AI 助手」内置 OpenCode 五步初始化与绑定向导；同步合入 Eagle 工作台树构造提速、模块拆解与高频刷新优化。**

## OneNote AI 订正答案（OpenCode）

- **题有据专属 OpenCode 项目**：自动在题有据数据目录下初始化 `题有据-数学学习/`（`AGENTS.md` + `opencode.json` + `.opencode/skills/tiyouju/`），将现有题有据 Skill 与 OneNote 批改指南原样部署，不改动用户全局 OpenCode 配置；默认选用带图片识别的免费模型，不产生未经授权的付费调用。
- **「接 AI 助手」五步首次配置与绑定向导**：在工作台或设置「接 AI 助手 → OpenCode（OneNote 订正）」内完成 OpenCode 安装检测、专属项目初始化、模型与 API 服务选择、Skill 与 `tiyouju://` 协议自检及固定绑定；绑定后不再每次订正重新选目录或模型。
- **一题一会话硬约束与并发防重**：以题目唯一 ID 绑定唯一 OpenCode 会话（持久化在题目的 `extras.opencode_session_id` 中，不加新数据库表、不动 OpenCode 内部库）；同一道题即使存在多个 OneNote 练习页也始终进入同一会话；通过单题互斥锁防连点与并发重复建会话，旧会话缺失时明确提示而绝不静默重开。
- **冷启动、多页精确读页与失败可见性**：`tiyouju onenote read` 新增 `--page-id` 支持多页同题时精确读取被点击练习页的手写截图；修复冷启动消费 `tiyouju://ai-correct` 丢失与运行中进程提前退出导致请求中断的问题；模型额度用尽、密钥无效、模型不存在均通过明确提示反馈，并保留首次发往模型服务商前的隐私说明弹窗。

## Eagle 工作台性能与可维护性优化

- **文件夹树预加载缓存与高频刷新提速**：新增单次构树预加载索引与 `Set` / `Intl.DateTimeFormat` 缓存，消除文件夹树、教材目录与归档选择器中的重复读盘及冗余全库扫描；合入 `codex/antigravity-workbench` 对收藏徽标局部刷新、筛选成员日期区间缓存及批量贴标整批单次重绘的优化，并统一清理 PyMuPDF `fitz` 弃用导入。
- **工作台核心域拆解**：从 `frontend/eagle/workbench.js` 拆出 `workbench-onenote.js`、`workbench-quicklook.js`、`workbench-export.js` 与 `workbench-recycle.js` 四个独立模块并保留零构建兼容与挂载测试覆盖。

## 官网兜底版本与验证

- 将官网静态兜底版本号同步更新至 `v2.3.44`。
- 真机 `opencode.exe` 重启与会话持久化实测、Edge 无头浏览器向导验证、全量前后端 / 桌面打包 / 官网 / 社区测试与代码规范检查全部通过。

仅 Windows 安装包，未签名；提供便携版、安装包、对应源码与 SHA-256 校验清单。
