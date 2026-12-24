# 快速结构化试卷：整页直出（fast-intake）

**适用**：**大卷（>8 页）**、当前客户端不能看图、桌面端直投，或用户明确要求交给题有据软件后台（用软件「API 配置」里的看图模型）自动整页直出生成**待核对题卡**。若你在豆包 / WorkBuddy 等支持看图的助手里处理**常规 ≤8 页小卷**，默认优先由当前助手亲自看图 + `cut --snap-blocks`（MCP `cut_questions(snap_blocks=true)`），省去软件看图 API 额度，见 [录题与审核](intake-review.md#自主探查与直录切题agent-first)。
**流程**：一次上传 → 2 并发滑动窗口整页单遍识读（无版面块时纯视觉整页兜底；宽幅双页横拍照片自动先分纸页纠偏）→ 规则后处理 → 黄卡局部放大重读（与后续页重叠跑；MinerU 独立旁证高度一致时免冗余重读）→ 返回题卡与疑点。实测基线（4 页 19 题、开思考）：`block_guided` 约 **3 分钟**（题框最稳），`vision_then_snap` 干净轮次约 **2 分 40 秒**；旧多轮流程约 5 分 29 秒。实际以返回的 `elapsed_seconds` 和 `job.calls` 为准。

**容错与版本探查**：
- 先用 `tiyouju capabilities --json`（MCP `capabilities`）确认 `runtime.features` 含 `"fast_intake"` 且命令/工具存在；旧版未包含时走文末回退流程。
- 单页整页直出解析失败或触发长度截断时，重试请求直接并入滑动窗口并发池（不再串行阻塞其它页），截断重试自动抬高上限到 32k 并精简思考；仍失败才只对该页回退分区识读兜底，同批其它成功页不受影响并立即写入 `progress`。纯视觉跨页不知道上页末题号时，模型可把续题写成 `continued=true`、`number=0`，系统会并入上页末题并加核对提示；续题号对不上也只降级合并并提示。

**版面块与等待规则**：CLI/MCP 侧不再先空等 MinerU（已消除 CLI + 后端双等待），是否等待版面块由模式和策略唯一决定：
- `--parse-mode native`：不调用也不等待 MinerU；有本地 PDF 文字层用块，纯照片/扫描件 0 秒等待直接纯视觉直出。
- `--parse-mode mineru`：明确跑 MinerU，默认走 `block_guided` 策略，**仅后端单次等待**最多约 50 秒拿块后走块引导（最准基线）；扫描失败或超时立即退出等待改纯视觉。
- `--parse-mode auto`：服务端配置了 MinerU 时后台提交 MinerU 扫描，否则走 `native`；默认策略保持 `block_guided`（最稳）。
- `--strategy vision_then_snap`（可选提速策略）：**0 秒等待**，上传后立即纯视觉整页识读（MinerU 后台并行扫描）；哪页完成时 MinerU 块已落库，就只做**本地几何/文本对齐吸附**，把题框、配图框和块归属校准到 MinerU 块上，**不重新调用模型改写文字**；整批块晚到、部分页有块、全部无块和已有块续跑均自动适配。边界不确定或命中混合块时会写 notes 并标黄卡（不额外触发模型重读）。

每页最终来源记在 `fast.pages[*].source`（`block` / `vision` / `vision_snapped` / `spread_split` / `ai_fallback`）。

CLI 直接看本篇：`tiyouju skill --topic fast`；MCP 用 `skill_guide(topic="fast")`。
CLI 命令：`tiyouju fast-intake`；MCP 工具：`fast_intake_paper`。

## 前提与边界

- **必须明确云授权**：CLI 加 `--allow-cloud`，MCP 传 `allow_cloud=true`。这一步等价于用户同意把原卷照片/PDF 发送给当前配置的看图模型；没授权会停在待确认，不会偷偷上传。
- **模型必须支持看图（未配时改走助手亲自看图）**：`fast-intake` / `fast_intake_paper` 调用的是题有据软件「API 配置」里配好的看图模型（CLI/MCP 只检查 `ready` 与 `vision`，**不要向用户索要密钥或输出 token**）。如果软件未配看图模型，或者用户希望由当前助手（豆包 / WorkBuddy 等）亲自看图以省去软件 API 费用，**不要卡住催用户填 Key**——直接改走 `upload --parse-mode manual`（或有 MinerU 且获云授权时 `--parse-mode mineru --scan-only --wait`）→ `pages --grid` 亲自看图 → `cut --snap-blocks`（MCP `cut_questions(snap_blocks=true)`）批量直录，详见 [录题与审核](intake-review.md#自主探查与直录切题agent-first)。
- **只生成待核对题卡**：`fast-intake` / `fast_intake_paper` 不会自动 `approve`，也不会自动 `publish` 入库。核对完、并按与用户的约定确认后，才做收尾。
- 一份资料有题卡后不会重复跑；已暂停/失败的 fast 任务会自动续跑；同一份试卷的其它录题任务不会覆盖。
- 单次页数上限以接口 `max_pages` 为准（默认 40 页），超了请让用户拆分后分卷处理。
- `--parse-mode auto`：服务端配置了 MinerU 时后台提交 MinerU 扫描，否则走 `native`；可配合 `--strategy vision_then_snap`（零等待纯视觉 + 块到后本地校准题框）或 `--strategy block_guided`（后端单次等块 + 块引导）。显式 `--parse-mode native` 不等块走纯视觉/本地文字层，`--parse-mode mineru` 走等块 + 块引导基线。

## CLI 一条命令

```powershell
# 照片/PDF 直接整页直出（必须带 --allow-cloud）
tiyouju fast-intake 01.jpg 02.jpg 03.jpg 04.jpg --allow-cloud --json
tiyouju fast-intake 卷子.pdf --allow-cloud --json

# 混合提速模式：0 秒等待立即纯视觉，MinerU 块落库后本地校准题框与配图
tiyouju fast-intake 01.jpg 02.jpg 03.jpg 04.jpg --strategy vision_then_snap --allow-cloud --json

# 教材/讲义加 --book；本地已有文字层或 MinerU 不可用时可显式 native
tiyouju fast-intake 讲义.pdf --book --parse-mode native --allow-cloud --json

# 已有试卷续跑/等待（例如上次 --timeout 到点仍未结束，或任务暂停/失败）
tiyouju fast-intake --paper <试卷编号> --allow-cloud --json
tiyouju fast-intake --paper <试卷编号> --allow-cloud --budget 40 --json
```

常用参数：`--paper`（已有试卷编号/latest/名字片段，与文件二选一）、`--book`、`--parse-mode auto|native|mineru`、`--strategy auto|block_guided|vision_then_snap`、`--allow-cloud`（必需）、`--budget 1..200`（调用上限，默认按页数估算）、`--timeout 秒`（默认 900，超时返回 `done:false`，再运行同一条 `--paper` 命令可继续等）。

## MCP 调用

```json
{
  "paths": ["C:\\path\\01.jpg", "C:\\path\\02.jpg"],
  "allow_cloud": true,
  "parse_mode": "auto",
  "strategy": "auto"
}
```

对应工具 `fast_intake_paper`（在 core profile 里）。已有试卷时传 `"paper": "<编号>"`；需要教材模式传 `"book": true`；可选 `"strategy"`（默认 `"auto"` 走 `block_guided`，提速尝鲜可传 `"vision_then_snap"`）、`"budget"`、`"timeout"`。它内部完成「上传（`scan_only=1`）→ 等待页就绪 → 启动 `mode=fast` → 轮询到结束 → 取题卡」一次调用：**不要在它返回前反复 `upload_paper` 或重复启动**。

返回重点字段：

| 字段 | 含义 |
|---|---|
| `paper` | 试卷摘要（`id`、`name`、题数等） |
| `done` / `stage` | 是否完成；未完成时 `stage` 为 `queued`、`running`、`paused` 等 |
| `elapsed_seconds` | 本次调用从开始到返回的墙钟秒数 |
| `job` | 任务状态、`calls`/`budget`、`progress`、`message` |
| `fast.strategy` | `block_guided`（块引导）/ `vision_then_snap`（纯视觉+本地块校准）/ `mixed`（块+视觉）/ `vision_fallback`（纯视觉兜底） |
| `fast.snapped_pages` | `vision_then_snap` 下完成本地块校准的页码列表（从 0 起） |
| `fast.pages` | 每页明细：`source`、`questions`、`calls`、`started_s`、`elapsed_s`、`retried`、`retry_reason`、`fallback` |
| `fast.timing` | 任务并发耗时观测：`wall_s`、`max_in_flight`、`page_cap`、`total_cap`、`rereads` |
| `fast.flagged` | **优先核对**的题号与疑点 flags |
| `fast.reread` | 黄卡局部放大重读记录（最多 6 题；`result` 为 `accepted` / `same` / `kept` / `diff` / `rejected`） |
| `fast.reread_skipped_witness` | 因 MinerU 独立旁证与纯视觉高度一致而免重读的题号列表（仍保留黄卡提示） |
| `summary` / `cards` | 题卡汇总与待核对题卡列表；`todo_numbers` 是黄卡题号 |
| `next` | 建议的下一步命令（如 `cards <paper> --filter todo --json`） |

`done:true` 后先看汇总，再按需核对：

```powershell
tiyouju cards <paper> --filter todo --json
tiyouju show <paper> 3 5 12 --out show      # 疑问题一次导出原卷裁片/配图
tiyouju batch-fix <paper> --file fix_all.json --json --agent 豆包
tiyouju figures <paper> 16 8 10 --none --json --agent 豆包
```

MCP 对应：`list_cards(filter="todo")`、`show_card(cards=[...])`、`batch_fix_cards`、`set_figures`、`approve_cards`、`publish_paper`。

## 结果怎么核（质量关）

1. **先读 `fast.flagged`**：`flags` 里可能是选项/公式/配图/题型/空格等疑点；这些题优先对照原卷。
2. **看策略**：`block_guided` 边界最稳；`vision_then_snap` 纯视觉先跑、MinerU 块到后本地校准题框与配图（`fast.pages[*].source` 为 `vision_snapped`），若出现“未匹配版面块/版面块覆盖不全/混合版面块重叠”黄卡提示需按原卷核对题框；`vision_fallback` 说明没用版面块，题界和公式要更仔细看原图；`mixed` 表示部分页回退。`fast.pages` 里单页的 `retried: true` 表示该页重试过一次，`fallback: true` / `source: ai_fallback` 表示该页最终用了分区识读兜底；出现这些标记时请重点核对该页题界。若提示里出现“块X同时被第…题引用”或“同时匹配第…题，题框会重叠”，说明该版面块混合了相邻两题，题卡已保留但题框需按原卷核对。
3. **看 `fast.reread`**：黄卡重读只做保守合并——有旁证或能减少实质疑点才会改，`diff/rejected` 的记录要人工对原图确认，`same` 表示重读一致。
4. `todo_numbers` 非空时先用 `cards --filter todo` 逐题看；不要因为摘要写着「无黄卡」就跳过原卷核对。
5. **改字一次成型**：一次写全 `fix_all.json` 用 `batch-fix` 提交；配图判定/清稿按需做，不要整页清稿（AI 容易改错公式）。
6. **`approve`/`publish` 不自动做**：核对完成并得到用户确认后再执行；照片卷按卷面标题用 `folders paper` 改名。

失败/未完成时：

- 未授权、模型未配置/不支持看图、已有题卡、已归档、超过页数：CLI 退出码 3（需要用户处理），按错误提示先问用户或去软件里检查。
- 任务 `failed`：原卷保留，提示里会给出带 `--paper` 的重试命令；加 `--budget` 从已完成页续跑。
- `done:false`（超时或 `paused`）：不要重新上传；再运行 `tiyouju fast-intake --paper <编号> --allow-cloud --json`。

## 回退：旧版没有 fast-intake 时（一屏流水线）

若本机/服务端版本没有 `fast-intake`（MCP 无 `fast_intake_paper`），再走旧流程：`upload ... --wait --allow-cloud --json` → `cards --json` + `pages --grid` 整页通读 → 一次 `batch-fix` → 配图判定/清稿并行 → `approve --green` → `publish` → `folders paper --name "…"`。旧流程 4 页 19 题实测约 5 分 29 秒，靠的是少轮次（整页通读、不逐题放大、改字一次成型、清图与改字并行、多题 `--none` 批量确认、多张 `--replace-figure` 一次写回）。优先使用上面的 `fast-intake`；只有旧版回退时按这套做。