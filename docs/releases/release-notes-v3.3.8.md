# 题有据 3.3.8

本版聚焦**题库单题相似题查找与多维骨架匹配、AI 标签建议防误失效**，以及**题卡「查看解析 / 收起解析」按钮位置固定与三点更多菜单交互抛光**。

## 单题相似题查找与多维骨架匹配

- **单题相似题检索接口**：在 `backend/core/library_similarity.py` 新增 `find_similar_for_publication()` 与 `GET /api/library/<publication_id>/similar`（`similar_questions_view`），按题干骨架、数学原子、结构特征与标签综合排序返回本机最相似题目，支持切换返回前 10 / 20 / 30 题。
- **骨架归一化与召回增强**：新增题干前缀清洗（`_strip_stem_prefixes`）、空格规范化（`_unify_spaced`）、数学原子提取（`_extract_math_atoms`）与候选骨架扩展（`_expand_candidate_skeletons`），提升变式题与同源题的召回准确度。
- **工作台「查找相似题」弹窗**：在 Eagle 题库工作台新增 `#similarQuestionsModal`，支持直接在弹窗内查看目标题与候选相似题对比，并一键定位原题、加入试题篮、绑定同源变式或合并去重。

## AI 标签建议防误失效与局部过期处理

- **改标不误杀待核对建议**：在 `backend/core/library_tagging.py` 新增 `_sync_active_suggestion_revisions()`，在人工编辑、重命名或合并标签时同步推进排队中/运行中/待核对建议的 `assignment_revision`；`library_assistant.py`、`library_browse.py`、`library_jobs.py` 在校对与保存建议时聚焦题面指纹与目录版本，不再因人工微调标签而整批作废 AI 标签建议。
- **局部过期清晰提示**：`StaleTagSuggestionError` 新增 `partial_kind` 区分局部失效场景；前端采纳建议遇到 `partial_stale` 或 `stale` 时自动刷新当前题卡并展示具体失效原因。

## 题卡解析切换位置固定与三点菜单交互

- **查看解析 / 收起解析位置不动**：将 Eagle 题卡的操作与标签栏（`.qc-card-footer`）移至展开解析区（`#analysis_box_`）上方，并更新 `workbench.css` 选择器与按钮 `aria-expanded` 状态，展开或收起解析时按钮始终停留在原位，便于连续点击。
- **三点更多按钮与菜单微弹动画**：题卡与紧凑行「更多操作」改用精致 SVG 三圆点（`.eagle-card-more-btn`），菜单支持按上/下弹出方向原地锚定微弹动画（`eagle-ctx-pop-down` / `eagle-ctx-pop-up`）、再次点击同按钮收起、搜索框按 `Esc` 收起，以及列表滚动或窗口缩放时自动收起。
