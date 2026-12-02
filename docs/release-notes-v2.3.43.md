# 题有据 2.3.43（未签名版）

**重点修复 OneNote 批量/连续练习稳定性问题（丢题、无窗阻塞、删分区后卡死、XML 非法字符与低版本命名空间）；合并 PR #55 改版回收站视图并防止归档资料的子文件夹散落到根目录。**

## OneNote 批量练习与 COM 桥稳定性修复

- **瞬态 COM 重试与错误提示延长**：PowerShell COM 桥新增 `Invoke-OneNoteCom` 对 `0x80010001` / `0x8001010A` / `0x800706BA` 等瞬态 RPC 忙线错误的重试；工作台错误 Toast 停留时长延长至 `8000ms`，连续打开练习失败时延长至 `12000ms` 并附带「知道了」确认按钮，不再 2.4 秒一闪而过。
- **窗口就绪守护**：为 `practice_pages` 等非 `publish` 操作补齐 `Ensure-OneNoteWindow`，避免 OneNote 未打开界面时 COM 调用长时间挂起。
- **已删练习分区自动恢复与状态延迟落盘**：新增 `Test-OneNoteInRecycleBin`，遇到已进入 OneNote 回收站的练习分区时自动重建并重用新 `sectionId` 完成余下 `retry_ids`；初次练习直到桥接成功才持久化 `state`，失败自动清理空状态，避免整组题卡死。
- **命名空间、布局坐标与 XML 安全**：`Resolve-OneNoteNamespace` 兼容 OneNote 2007/2010/2013 页面命名空间，回写时保留 `<one:Outline>` 的 `<one:Position>`/`<one:Size>`；新增 `_xml_safe` 清理 XML 1.0 非法控制字符并扩展 `render_question_image` 异常捕获与 `_source_image_png` `image_sha256` 校验；`start_attempt` 转换缺失页面 COM 错误码；`list_linked_notes` 与 `tiyouju` CLI 兼容 `notebook_name`/`section_name` 与 `notebook`/`section` 字段。

## Eagle 回收站改版与归档资料子文件夹归位（PR #55）

- **克制分段视图 + `.hidden` 布局修复**：回收站改用单卡列表、下划线分段筛选（全部 / 文件夹 / 智能文件夹 / 试卷/教材 / 试题）和按类型图标着色；同时修复 `#questionListContainer { display: flex }` 覆盖 `.hidden` 导致回收站及 OneNote 时间轴顶部留出半屏空白的布局缺陷。
- **随资料归档的文件夹不再消失或炸根**：「文件夹」分类按资料聚合显示随资料归档的章节夹（`XX 下的 N 个文件夹 · 随资料归档`），可直接触发资料恢复；父资料已归档或不在列表中的自建子夹收进「原资料已归档」分组，不再平铺到「文件夹」根目录；更新 `isActiveSystemFolderParentId` 使刚恢复但 `published` 计数尚未刷回的活跃资料不会误判为孤儿。

## 官网文案与版本同步

- 包含已合并至 `main` 的官网 `2.3.42` 实拍截图替换与首页文案精简，并将官网静态兜底版本号同步更新至 `v2.3.43`。

## 验证

- 后端全量 `core` 测试、前端全量 JS 测试（含 OneNote 与回收站/文件夹归位新增回归用例）、桌面/打包测试、官网版本同步与文案检查、社区类型检查/单元测试/构建、`ruff check` / `ruff format --check` / `eslint` 全部通过。

仅 Windows 安装包，未签名；提供便携版、安装包、对应源码与 SHA-256 校验清单。
