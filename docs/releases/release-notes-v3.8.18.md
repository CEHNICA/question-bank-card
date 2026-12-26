# 题有据 3.8.18

> 本次完成 **伴学助手前端视觉与图标体系同步（PR #174）**、**白板画笔图标朝向统一与顶栏瘦身（PR #172）**、**白板参数化几何 P0/P1/P2 补全（#87，PR #171）**、**API 配置流程精简（PR #168）**，以及 **工作台模块化拆分与历史脚本归档（#109，PR #169、#170）**。

## 伴学助手前端视觉与图标同步（PR #174）

- **白板右侧伴学栏与附属浮层统一暖灰石墨风**：重写 `frontend/whiteboard/whiteboard.css` 中 `.wb-companion` 局部变量，移除高饱和「橘叶窗台」橙/绿径向渐变与点阵底纹，改用与画布同源的暖灰石色（`#f0efe9` / `#fcfcf9`）与中性石墨灰（`#1f2933` / `#26313b`）；用户消息气泡改为深石墨灰 `#26313b`、发送圆钮 `#1f2933`，保留小橘子头像插画、情绪贴纸与画布轻指引圈的温暖活力，并保留柔和的语义提示色（轻提醒淡琥珀 `#fdfaf2`、庆祝淡松青 `#f3f8f5`）。
- **统一伴学侧栏操作图标**：`frontend/whiteboard/index.html` 中 `#wbCompanionPanel` 内全部 9 枚操作 SVG 统一升级为 `viewBox="0 0 24 24" stroke-width="1.75"` 线框规范。
- **清理白板残余旧绿硬编码**：同步清理方格/横线底纹、同步条、虚拟直尺、插空引导、遮罩帘、思考档案面板、步骤回放弹窗 `#wbReplayDialog` 与导师弹窗 `.wb-tutor-dialog` 中的残余旧绿硬编码，消除整页色温混杂。
- **伴学插件独立设置弹窗同步**：`frontend/plugins.css` 将 `.tug-plugin-dialog, .tug-companion-settings-root` 从冷薄荷绿全面切换至暖灰纸感 + 石墨灰（仅保留低饱和松青绿 `#2e7d5b` 用于「已就绪」状态点）；`frontend/companion-plugin-settings.js` 的 7 枚 `SECTION_ICONS` 功能图标全部统一为 `24×24 / 1.75px`。

## 白板画笔图标、光标与顶栏瘦身（PR #172）

- **5 支画笔与橡皮统一 45° 朝左下图标**：将钢笔、铅笔、制图针管笔、毛笔、荧光笔与橡皮擦全部重构为 45° 朝左下 `24×24 / 1.75px` 极简线框图标，解决原钢笔反向朝左上与多笔视觉不齐问题。
- **1:1 图标 ↔ 光标映射**：新增 45° 朝左下针管笔光标模板（`fineliner`）与 `resolveToolCursorKind()`，每支画笔与画布动态墨色笔尖光标一一对应。
- **顶栏瘦身与讲课教具折叠菜单**：`#wbToolDock` 由 17 枚精简为 12 枚高频直达，激光笔、插空、直尺、遮罩帘、插图与画笔循环收进 `#wbAidsPopover` 二级菜单，保留全部原有快捷键兼容。

## 白板参数化几何（#87，PR #171）

- 支持圆内接几何约束解绑/重绑与 `Alt` 拖拽脱附、实时角度读数显示、垂直平分线/高线/角平分线/中线/外接圆/切线几何作图（含直角标记）、网格吸附，以及长方体、圆柱、圆锥、棱锥 4 种参数化 3D 线框几何体，补齐 222 行回归单测 `frontend/test_whiteboard_geometry_p1_p2.js`。

## API 配置精简与代码可维护性整理（PR #168、#169、#170）

- **精简 API 配置流程（PR #168）**：优化「设置 → API 配置」主流程，主模型一次测通自动同步整页录题配置，减少重复填配步骤。
- **工作台拆分与脚本归档（#109，PR #169、#170）**：将 `frontend/eagle/workbench.js`（943 KB → 381 KB）拆分为 6 个业务域模块；将 51 个历史一次性/排查脚本归档至 `tools/archive/{mutations,probes,one-off}/` 并补充 `tools/README.md`。

## 验证

- **前置合入 PR GitHub CI 全绿**：PR #168、PR #169、PR #170、PR #171、PR #172（run `51863613605`）、PR #174（run `51868048795`）的 `checks` 与 `community-checks` 全部通过。
- **发版前本机核验**：`npm test`（`node --test frontend/test_*.js`）、`npm run lint`（`eslint frontend`）、`npm run typecheck`（`tsc -p jsconfig.json`）及根目录 `test_packaging.py` 打包与发版清单单测全部通过。
- 推送 `v3.8.18` Tag 后，GitHub Release 流水线将在构建安装版、便携版与 `tiyouju-skill.zip` 前再次执行完整自动化门禁。
