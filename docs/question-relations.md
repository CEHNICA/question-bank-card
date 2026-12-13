# 问题脉络

选中一道已入库题，展开右侧「问题脉络」。粘贴另一道题的定位码，选择关系类型，点「关联」。当前题是主线，输入的题是下级。题面、审核状态和原卷都保持原样。

- 同一道题可以在多条主线下使用。拖动或使用上下箭头，只调整当前题下的顺序。点题干跳转，点上级题可返回。
- 引导子问、分解子题、前置铺垫共用无环校验。变式只展示一层。
- 「主线与引导子问加入试题篮」按顺序逐层加入，公共子问只添加一次。已有题目位置不变。普通组卷排版仍然生效。
- 解除关联仅移除当前关系。编辑题干生成新版本时，当前关系随题转移。备份合并按题目映射恢复，社区题包只带双方都已选中的关系，省略关系说明。

## 命令行

以下短码仅为示例，使用时替换为题库定位码。添加同一类型的已有关系会更新顺序和说明。

~~~text
tiyouju relation add Q-12345678 Q-87654321 --type guiding --order 1 --note "回顾定义"
tiyouju relation tree Q-12345678 --json
tiyouju relation remove Q-12345678 Q-87654321 --type guiding
tiyouju relation import edges.json --json
~~~

批量文件使用 UTF-8 JSON 数组，最多 200 条。有任意一条失败时整批不保存。

~~~json
[
  {"parent_id":"Q-12345678","child_id":"Q-87654321","relation_type":"guiding","sort_order":1,"note":"回顾定义"}
]
~~~

类型取 guiding、subproblem、prerequisite、variant。MCP 提供 link_questions、unlink_questions、get_question_tree。树的 JSON 结果按 nodes、parents、edges 分开返回，共享子问只保存一份节点，links 中保留视频秒点。
