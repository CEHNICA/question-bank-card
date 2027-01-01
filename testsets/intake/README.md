# 录题助手测试集（intake corpus）

一组**程序合成**的页面 + 已知真值，用来量化录题助手的识读与框选质量，退化时能第一时间发现。页面由 `generate.py` 画出（文字、几何图形、双栏、旋转、图片选项），真值（题干、选项、图框坐标）按绘制坐标生成，不含任何真实试卷。

## 生成

```powershell
python testsets/intake/generate.py
```

得到 `cases/<name>/page.png` + `expected.json`：

| 用例 | 内容 |
|---|---|
| `text3` | 纯文字：填空、选择（A–D）、解答 |
| `geometry2` | 三角形、长方形两道带图题（图框真值已知） |
| `twocolumn` | 双栏排版 5 题 |
| `rotated180` | 整页旋转 180° |
| `imageoptions` | 图片选项 A–D 各一个图形 |

## 运行（需要本机服务在跑，且录题引擎已配置）

```powershell
# 1) 先起一个隔离实例（不要用在真实题库晚上跑），并确认录题引擎已测试通过
$env:TIYOUJU_URL = "http://127.0.0.1:8912"
python testsets/intake/run.py            # 本机图片快读路径
python testsets/intake/run.py --mineru   # 额外走 MinerU 扫描（块提示+图框对齐）
python testsets/intake/run.py --only geometry2,text3
```

评分规则：卡数/题号、题干归一化相似度（≥0.60）、选项包含关系、图框 IoU（≥0.5）都过才算 PASS；结果写到 `results-<时间戳>.json`，有任一 FAIL 退出码为 1。

注意：一轮会真实调用录题模型（每页 1–4 次），会产生 API 费用；`--mineru` 还会消耗 MinerU 额度。基线结果随每次发版前跑一轮，与上一版对比卡数/相似度/图框 IoU 有无回退即可。

## real_docx：真实 Word 试卷语料（Word 直录路径）

`real_docx/NN/` 下是从学科网下载的初中数学 Word 试卷（七年级 6 份、八年级 4 份，多数含原卷版 + 解析版），用于回归 Word 直录链路的版式还原：配图位置 / 尺寸 / 对齐 / 并排分组、公式 OLE 对象不被错拆。清单见 `real_docx/manifest.json`（来源 soft 编号、年级、文件名、内嵌图片与公式对象数）。

校验每个 .docx 是否为有效 OOXML 并刷新清单：

```powershell
backend\.venv\Scripts\python.exe testsets\intake\validate_real_docx.py
```

跑离线提取体检（逐份在独立子进程里走后端 `extract_docx`，检查题卡切分、题型、选项、公式占位配对与版式落位）：

```powershell
backend\.venv\Scripts\python.exe testsets\intake\run_real_docx.py
# --only 01,03  --out 路径.json
```

- 每份卷的题卡摘要落 `real_docx/results-extract.json`；子进程 worker 是 `_extract_worker.py`。
- 体检口径：空题干、选择题缺 A/B 选项、题型 unknown、公式占位缺对应公式图、几何图缺对齐/原宽、题号重复/断号。
- 对齐 / 原宽 / 并排分组覆盖率在末尾汇总；正常转为行内 LaTeX 的公式不计入图片数，仅未成功转换、保留原公式图的 OLE 对象才计入“公式占位”。
- 二进制试卷（.docx/.zip）被根目录 `.gitignore` 全局忽略，不进仓库；只保留脚本和清单。
- 学科网试卷版权归原作者，仅供本地版式回归测试，勿外传或再分发。
- 已知限制：暂无逐图框像素 IoU 自动打分，题干文本相似度暂未纳入门禁（版式与公式仍以逐页视觉对照辅助核对）。

### 真值对照打分（score_real_docx.py）

拿原卷 `document.xml` 里客观存在的手写题号当真值，核对提取结果是否漏题 / 重号 / 缺选项 / 题型未识别 / 空题干：

```powershell
backend\.venv\Scripts\python.exe testsets\intake\score_real_docx.py
# --only 01,07  --out 路径.json
```

- 报告落 `real_docx/score-report.json`；有漏题 / 重号 / 缺选项 / unknown / 空题干时退出码为 1。
- 解析版 media 含答案解析配图，与题面图不可强比，图数只作参考记录，不参与判定。

### 逐页视觉对照（visual_diff.py）

把每份卷转成 PDF 逐页 PNG，并和提取题卡并排生成对照 HTML，人工核对配图位置、对齐、原宽、并排分组是否与原卷一致：

```powershell
backend\.venv\Scripts\python.exe testsets\intake\visual_diff.py
# --only 01,07  --max-pages 3  --out 路径目录
```

- 产物在 `real_docx/visual/<文件夹号>/<docx 名>/`：`pages/` 原卷逐页 PNG、`figs/` 题面配图（按内容去重）、`index.html` 对照页。
- 转换走本机 Word/WPS COM（后端 `convert_docx_to_pdf`），PyMuPDF 渲染页面；离线、不起服务。

### 当前基线（18 个 docx，子进程隔离口径）

- 题型分布：单选 176、填空 116、解答 136；无 unknown、无空题干、无选择题缺 A/B。
- 公式还原：引入开源 `mathtypejx` 的 MTEF 解析（MIT，vendored 在 `backend/core/mtef_vendor/`）+ 自写纯 Python `mml2latex` 直连 LaTeX；18 份卷的旧版公式对象已全部转为行内可编辑 LaTeX，**公式降级占位图清零**（题图 `fig == geo` 在全部 18 份成立）。前端 KaTeX 实渲染通过。
- 几何图 233 张：对齐 100%、原宽 100%；并排分组 48 张（21%，仅同段 ≥2 图打同一 row_group）。
- 已覆盖的切题/公式缺陷：纯图选项判选择题、卷首须知编号误入、题干枚举编号并入当前题、手写题号与 Word 自动编号混用缺题、单位/小公式门禁误拦（单字母 `t`、单独度数 `^{\circ}`、单符号比较符 `>`），以及卷末无"参考答案"总标题、逐条 `【N题答案】` 的答案区切分与回填（答案区前的重复卷头/注意事项一并切离题卡）。
- 真值对照 18/18 通过；离线体检严重问题 0 条（03 青州卷精确切出 23 题，无重号，答案回填到对应题卡）。
- 剩余已知版式差异：个别同段双图会被合并成一张宽图（如 01#4 两个韦恩图视觉仍左右并排，但未拆成两个独立图片对象）；图片在句中的精确锚点目前主要按段落对齐与原宽落位。
