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
