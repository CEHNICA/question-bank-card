# 题有据 3.3.4

本版合入 `codex/backend-image-cost` 分支并进一步优化**本机查重准确度与全库扫描性能**、**题库目录树与图片处理开销**、**全仓格式化与跨测试索引隔离**，以及**官网主页文案修正**。

## 查重与检索优化

- **审核查重与全库查重召回修复**：为精确相同题干与题干骨架建立独立倒排索引（`inv.exact` 与 `inv.skel_exacts`），`inv.trigrams` 按去重后的唯一骨架建立索引；超过候选上限的完全相同副本不再挤占 40 条模糊候选名额，同骨架变式与非完全相同的高度相似原题仍可稳定召回。
- **全库查重双向候选与大模板优化**：`scan_library_clusters()` 改用规范化无序骨架对 `seen_skel_pairs` 去重，修复原先 `pid_b <= pid_a` 在单向候选列表下漏掉相似题的问题；完全相同题干桶改用基于非忽略边的连通分量构图，保留单向忽略隔离与未评分连通分量 0.92 兜底；同骨架模板超过 80 条变式时按数字多重集分组排查重复题并将变式输出有界截断为全局前 80 对。
- **热索引与增量更新免读正文字段**：`_indexed_library()` 热校验仅通过 SQLite `json_extract` 读取 `$.solution_id`（不再读出整块 `content` 或解析整块 `extras` JSON）；单题改标签、改答案或部分更新时仅按需增量加载缺失条目的正文；`scan_library_clusters()` 仅查询含 `dismissed_similarity_ids` 或 `variant_group_id` 的条目。
- **同骨架变式判别与缓存同步**：`_classify_pair()` 对同骨架且数字集合不同的题组直接以 $O(1)$ 给出 `variant`（1.0），跳过冗余序列比对；资料改名与正式标签投影更新在事务提交后同步失效相似索引缓存。

## 目录树、待重读索引与图片处理

- **目录树轻量化查询与子树记忆化**：`library_folders._build_tree()` 仅按需读取 `Paper` 核心字段，对教材仅通过 `json_extract` 提取 `content.section` 而不解析整道题 `content` JSON；修复指定文件夹取题 ID（`select_folder_id`）触发两次重复查询的问题，并为子树题目统计增加环路安全的记忆化；`library_tag_groups.list_groups_data()` 使用 `Prefetch(..., to_attr="ordered_tags")` 消除分组标签 N+1 查询。
- **待重读部分索引与图片处理**：为 `Question(deleted_at)` 新增条件索引 `question_pending_reread`（`reread_requested=True`）；`imaging.stack_regions()` 对单段 RGB 裁片直接复用并清空元数据免二次贴图，`imaging.trim_regions()` 改用预计算查找表配合 C 层字节计数与自底向上早停，`imaging.jpeg_data_url()` 去除冗余整图拷贝。

## 官网与工程规范

- **官网主页描述修正**：更新 `website/public/index.html` 中关于手写草稿过滤的描述与示意图，准确体现「识读忽略手写批注、两步排除纯手写草稿框，配图保留原卷裁切」。
- **代码格式与测试隔离**：修复 `imaging.py`、`models.py`、`0038_pending_reread_index.py`、`pipeline.py`、`qtypes.py`、`test_figure_crop_margin.py` 的 Ruff 格式问题；修复 `test_v1103_speed` 在全量测试中受跨用例 `_INV_CACHE` 残留导致查询数波动的问题。

## 验证

- **静态检查**：`ruff check backend tools`、`ruff format --check backend tools`、`mypy --config-file pyproject.toml backend/core`、`eslint frontend` 与官网版本同步校验全部 0 错误。
- **自动化测试**：后端全量 `manage.py test core`（**3,429 项**）、桌面与打包 `unittest`（**208 项**）、前端 `node --test frontend/test_*.js`（**766 项**）、官网 `website/test_*.mjs`（**13 项**）及社区类型检查、单测（**60 项**）与 `vite build` 全部通过。
