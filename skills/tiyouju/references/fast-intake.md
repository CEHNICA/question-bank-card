# 快速录卷：一屏流水线（4 页 19 题 ≤ 15 分钟）

**适用**：手机拍的几页试卷（糊、带手写），要「核对文字 → 清配图 → 通过入库」一条龙。
**核心认知**：慢不是命令慢，是**来回轮次多**。2026-12-22 实测同一份 4 页 19 题：307 轮往返 = 51 分钟；把轮次压到 30 以内，墙钟可进 15 分钟。

CLI 直接看这一篇：`tiyouju skill --topic fast`；MCP 用 `skill_guide(topic="fast")`。MCP 的对应工具：`show_card(cards=[…])`、`set_figures(cards=[…], none=true)`、`set_figures(replace_figure={…})`、`approve_cards(green=true)`、`publish_paper`、`update_paper_folder`。

## 时间预算

| 段 | 目标 | 关键动作 |
|---|---|---|
| ① 上传→读完 | 工具自己跑 | `upload 01 02 03 04 --wait --allow-cloud --json`，**一次**；不要反复等 |
| ② 看卷 | 1 轮 | `cards <paper> --json` + `pages <paper> --pages 0-3 --grid --out pages_grid`，同一轮**并行 Read 4 张整页**；不逐题 `show`、不逐题放大 |
| ③ 改字 | 1–2 轮 | 直接写 `fix_all.json` → `batch-fix` 一次 → `cards --json --summary` 看汇总；别先单题 `fix` 试水 |
| ④ 配图判定 | 0–1 轮 | 只看 `cards --json` 里 `figures`/`figure_status`；可疑的才看 candidates 拼图；`--none` 放一个循环里一次做完 |
| ⑤ 清配图 | 与 ③ 并行 | `show` 顺手导出配图裁片 → `FileBatchUpload` 一次传 → `image_edit` **一次 request_list 放多张** → 等图时去改字 |
| ⑥ 写回 | 1 轮 | `figures … --replace-figure 1=A.png --replace-figure 2=B.png …`（**可重复传，多张一次写完**）|
| ⑦ 收尾 | 1 轮 | `approve <paper> --green` → `publish` → `folders paper <paper> --name "卷面标题（日期）"` |

## 省轮次的硬规则

1. **同一轮能并行的全发出去**：多张图 `Read`、多个只读命令、`show` 多题，都放一条消息里。每多一轮就多十几秒。
2. **整页通读，不逐题放大**：4 张整页（带 0–1000 网格）先过一遍；只有看不清的行才裁切放大。不要给每题跑行带统计/逐题截图（上次这类「体检脚本」占了约 1/3 时间）。
3. **改字一次成型**：一次写全 `fix_all.json`（数组项 `"card": 题号`，可带 `stem`/`options`/`type`）；`batch-fix` 一次提交；之后只 `cards --json --summary` 核对，不逐题 `show` 复查。
4. **配图判定看字段不看图**：`cards` 里 `figures` 数、`figure_status` 已足够判断；拿不准才看 `candidates` 拼图。
5. **清图和改字并行**：`show` 时把配图裁片拷出来（原图只读）；`FileBatchUpload` + `image_edit` 先发，生成期间做文字核对。
6. **清图分级（默认只清必须清的）**：
   - 必清：带文字/刻度/阴影/标注的图（会徽、坐标系阴影图、带字母的函数图）；
   - 可缓：纯曲线/纯线稿（无字）原裁片可用就先入库，以后要清随时 `--replace-figure` 补（已入库题生成新版本）。
7. **整页清稿别试**：AI 会把印刷公式改错（实测：第 1 题选项 C 丢、D→B、3/5→3/3；第 4 题指数 1/5→1/3）。只清「配图」。
8. **清图的元素清单只照裁片写**，别照题干抄：题干里提到「太阳图形」但裁片里没有，写进清单就会多画一个 → 返工一轮。
9. **失败重试交给客户端**：Client 对偶发 HTTP 500/502/503/504（多是别的会话占 SQLite）自动等 1s、2s 各重试一次（共 2 次，stderr 提示），不用再手写 `Start-Sleep` 循环；`TIYOUJU_RETRIES=0` 可关闭。重试后仍失败、或题有据正在升级（exe 被换、命令启动失败），再等 1 分钟重试。
10. **收尾三连默认做**：`approve --green`（全部绿卡一次过）→ `publish` → `folders paper <id> --name "…"`。照片卷默认名是「哈希 等 N 张照片」，必须按卷面标题改名。

## 一页模板

```powershell
# ① 上传（同一组照片 4 张一次传）
tiyouju upload 01.jpg 02.jpg 03.jpg 04.jpg --wait --allow-cloud --json

# ② 一次拿全
tiyouju cards <paper> --json
tiyouju pages <paper> --pages 0-3 --grid --out pages_grid
tiyouju show <paper> 3 5 12 --json --out show    # 有配图的题一次导出多题裁片 + 配图

# ③ 改字（一次）
tiyouju batch-fix <paper> --file fix_all.json --json --agent 豆包

# ④ 配图判定（多道无图一次确认）
tiyouju figures <paper> 16 8 10 13 17 18 --none --json --agent 豆包

# ⑤ 清图：一次 image_edit 多张 → 批量对照图
python scripts\figure_compare.py batch --manifest 对照\manifest.json --out 对照\批量对照表.png

# ⑥ 写回（多张一次）
tiyouju figures <paper> 5 --replace-figure 1=A.png --replace-figure 2=B.png --replace-figure 3=C.png --replace-figure 4=D.png --json --agent 豆包

# ⑦ 收尾（一次）
tiyouju approve <paper> --green --json --agent 豆包
tiyouju publish <paper> --json --agent 豆包
tiyouju folders paper <paper> --name "某某中学 67 级高一数学周末测试题（2026.12.19）" --json
```

## 实测基线

- 2026-12-22 旧流程（同卷）：51 分钟（建卷 7:04 → 入库 7:55），307 轮往返、151 次读图、171 次命令行。
- 2026-12-22 新流程复测（同一份 4 张模糊手机照，`复测\timeline.txt`）：**5 分 29 秒**（14:36:15 上传 → 14:41:44 approve/publish/改名 完成；加上 show 复查共 5 分 41 秒），约 24 次工具调用、10 次读图，0 次 500、0 次返工——约为旧流程的 1/9。
  - 分段：上传 40 s（工具耗时）→ 导出 cards/pages/show + 看 4 张整页 ≈46 s → batch-fix 19 题 + `--none`×6（Q16/8/10/13/17/18）≈37 s → 6 张清图 image_edit ≈94 s → 下载/对照/漂白 ≈35 s → 写回 6 张（3 次命令，每个 1 次过）≈31 s → approve+publish+改名 ≈17 s。
  - 关键：`--replace-figure` 重复传多张一次写回（Q5 四张 1 条命令）；`--none` 放一个循环；元素清单照裁片写（q3 一次过，没多画太阳）；清图后台等待时做改字核对。

## CLI / MCP 已内置的提速点

- `tiyouju show <试卷> 3 5 12 --out 目录`：多个题号一次导出（试卷详情只查一次，裁片/候选图/配图一并落盘）。
- `tiyouju figures <试卷> 16 8 10 13 17 18 --none`：多题一次批量确认无图（逐题报告成功/失败）；其余配图动作一次一个题号。
- `tiyouju figures … --replace-figure 1=A.png --replace-figure 2=B.png …`：同一题多张清稿图一条命令写完。
- Client 自动重试：HTTP 500/502/503/504 自动 1s、2s 重试 2 次（`TIYOUJU_RETRIES=0` 关闭）。
- `tiyouju skill --topic fast`（MCP `skill_guide(topic="fast")`）：本篇可离线读取。
- MCP：`show_card(paper, cards=[…])` 一次看多题并返回全部图片路径；`set_figures(paper, cards=[…], none=true)` 批量确认无图。