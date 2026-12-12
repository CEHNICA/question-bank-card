# 题目层级关系（主线大问题—引导性子问题）与 CI/架构优化设计

> 关联 Issue：#64（并承接 #59 的视频秒点链接与注释正式化方向）  
> 日期：2026-12-13

## 1. 背景

随着题有据从“扫描试卷切图”扩展到“系统化网课视频录题”（如邱维声高等代数第 1~5 集），课堂内容的核心结构呈现出**问题驱动树**：

- **主线大问题（母题）**：制造认知缺口，界定本节要解决的核心矛盾。
- **引导性子问题（子题）**：作为认知脚手架，按讲授先后顺序拆分大问题，逐步推导结论。
- **常规例题 / 变式题**：挂载在对应问题节点下，用于巩固计算与证明。

目前仓库已具备 `LibraryTagRelation`（标签树）、文件夹树、外部文本直录批量通过、以及视频秒点链接（`t` / `t_end`），但**题目与题目之间仍是扁平关系**，无法原生表达“主线大问题 → 有序引导子问题”的逻辑链。

---

## 2. 数据模型设计：`QuestionRelation`

在 `backend/core/models.py` 中新增独立关联模型（延续 `LibraryTagRelation` 的设计风格，不侵入 `PublishedQuestion.content` 与 FTS5 索引）：

```python
class QuestionRelation(models.Model):
    class RelationType(models.TextChoices):
        GUIDING = "guiding", "引导子问"
        SUBPROBLEM = "subproblem", "分解子题"
        VARIANT = "variant", "变式延伸"
        PREREQUISITE = "prerequisite", "前置铺垫"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    parent = models.ForeignKey(
        PublishedQuestion,
        on_delete=models.CASCADE,
        related_name="child_relations",
    )
    child = models.ForeignKey(
        PublishedQuestion,
        on_delete=models.CASCADE,
        related_name="parent_relations",
    )
    relation_type = models.CharField(
        max_length=24,
        choices=RelationType.choices,
        default=RelationType.GUIDING,
    )
    sort_order = models.IntegerField(default=0)
    note = models.CharField(max_length=200, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["parent", "child", "relation_type"],
                name="uniq_question_relation_edge",
            ),
            models.CheckConstraint(
                check=~models.Q(parent=models.F("child")),
                name="no_self_question_relation",
            ),
        ]
        indexes = [
            models.Index(fields=["parent", "relation_type", "sort_order"]),
            models.Index(fields=["child", "relation_type"]),
        ]
```

### 校验与一致性规则

1. **无环校验**：对于 `guiding` / `subproblem` / `prerequisite` 这类有向层次边，复用迭代拓扑排序（参考 `backend/core/library_tagging.py` 的 `_validate_relations`）阻止任意长度环路。
2. **版本升级承接**：当 `library_question_editor` 编辑题干迁出新 `PublishedQuestion` 版本时，可选将原题的入边/出边同步迁移至新版本，避免问题树断裂。
3. **导入导出与撤销**：在 `backend/core/library_transfer.py` 的快照导出、社区单题/精选裁剪、跨库合并（按 `publication_map` 重映射 `parent_id` / `child_id`）及 `undo_last_merge` 中完整纳入 `core_questionrelation`。

---

## 3. CLI / MCP 与工作台接口草案

### CLI（`tiyouju/`）

- `tiyouju relation add <parent_id> <child_id> --type guiding --order 1 [--note "…"]`
- `tiyouju relation remove <parent_id> <child_id> [--type guiding]`
- `tiyouju relation tree <publication_id> [--json]`：输出该题所属父节点与按 `sort_order` 排列的子问题树（附每题的视频秒点链接 `t/t_end`）。

### MCP（`tiyouju/mcp.py`）

- `link_questions(parent_id, child_id, relation_type="guiding", sort_order=0, note="")`
- `unlink_questions(parent_id, child_id, relation_type="guiding")`
- `get_question_tree(publication_id)`

### 工作台 UI 与导出

- 题卡右侧属性栏增加「问题脉络」折叠区：上方显示所属主线问题（可点击定位），下方按 `sort_order` 列出引导子问题并支持拖拽重排。
- 组卷 / 讲义导出新增可选项：选中主线大问题时，一键带出其下所有 `guiding` 子问题并按缩进排版。

---

## 4. 顺带发现的 CI 重复运行修复方案（`.github/workflows/ci.yml`）

当前 `.github/workflows/ci.yml` 同时监听无分支限制的 `push:` 与 `pull_request:`，导致每个 PR 都会并行触发两套完全相同的 `checks` + `community-checks`（共 4 个 job），且 `test_upload_123pan.py` 尚未纳入单元测试命令。

由于 GitHub OAuth 令牌默认不具备修改 `.github/workflows/*` 的 `workflow` 权限，请在本地应用以下改动并提交：

```yaml
on:
  push:
    branches:
      - main
  pull_request:
  workflow_dispatch:

concurrency:
  group: ci-${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}
```

并在 `Test desktop launcher` 步骤末尾追加 `test_upload_123pan`。

---

## 5. 中长期工程减负分期建议

1. **阶段一（低风险止血）**：合并上述 CI 去重配置，开启 GitHub 合并后自动删除分支并清理历史 `codex/*` 旧分支；补齐 Issue #59 的导出/上传注释分类选择面板。
2. **阶段二（落地问题树）**：实现 `QuestionRelation` 迁移、拓扑校验、CLI/MCP 与 `library_transfer` 同步；在前端作为独立新模块（例如 `frontend/eagle/workbench-relations.js`）接入，**不继续往 850 KB 的 `workbench.js` 里堆新代码**。
3. **阶段三（目录与巨石拆解）**：
   - 测试归目录：`backend/core/test_*.py` → `backend/core/tests/`，`frontend/test_*.js` → `frontend/tests/`，`docs/release-notes-v*.md` → `docs/releases/`。
   - 按职责渐进拆出 `workbench.js` 与 `pipeline.py` 的高内聚子模块，同时结合 `docs/类型检查待办.md` 逐步开启 JSDoc + `tsc --checkJs`。
