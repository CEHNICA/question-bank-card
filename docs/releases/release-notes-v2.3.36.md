# 题有据 2.3.36（未签名版）

**工作台脚本再拆一层：264 个纯函数搬出主文件，主文件从 20,620 行降到 17,229 行。**

- `frontend/eagle/workbench.js` 里那些**不碰脚本顶层状态**的函数拆到了三个文件：
  `workbench-render.js`（渲染与格式化，48 个）、`workbench-folder.js`（文件夹与树，45 个）、
  `workbench-utils.js`（其余，171 个）。它们仍然是全局函数声明，页面里的调用点一个字没改。
- 为什么只搬这些：classic script 之间只共享 `function` 声明，顶层的 `const/let` 每个文件
  各一份、跨文件看不见。搬走的函数只要碰了一个顶层常量，运行时就会 `ReferenceError`——
  这种错测试也拦不住，所以宁可少搬。
- 被测试按整块标记取出来跑的两段代码**整块保留**：`SANITIZER-BLOCK`（净化器）与
  `folder-keyboard-nav`（文件夹键盘导航）。块里少一个函数块就断了。
- 测试这边同步现代化：原先有 8 个文件靠「函数 A 到函数 B 的字符区间」切源码，现在改成
  按函数名取（`test_eagle_source.js` 新增 `functionRange` / `functionSource`）。
  这类断言以后不受文件布局影响。
- **OneNote 连续做题**：工具栏新增「在 OneNote 连续做题」——把选中的题按顺序写进同一个
  OneNote 分区，先弹顺序对话框（可上下调整，保存后直接打开第一题），之后用
  `Ctrl + Page Down / Page Up` 翻页。后端新增 `api/library/onenote/practice` 与
  `practice/<id>` 两条接口，页面按顺序建页并在题卡上标出当前是第几题、共几题。

本版 Windows 安装包未签名。发布附带便携版、技能包、对应源码和 SHA-256 校验清单。
