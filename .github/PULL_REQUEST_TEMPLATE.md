## 变更说明

<!-- 简述本次 PR 解决的问题、改动动机与关联 Issue（如 Fixes #123） -->

## 改动类型

- [ ] 功能新增（feat）
- [ ] 问题修复（fix）
- [ ] 界面 / 交互优化（ui/ux）
- [ ] 重构 / 工程化（refactor / chore）
- [ ] 文档更新（docs）

## 自检清单

- [ ] 已运行 `.\dev.ps1 -Task check`（或对应模块的 `npm test` / `python manage.py test core`）并确认通过
- [ ] 若改动涉及发版修复项，已对照 `docs/releases/REGRESSION_CHECKLIST.md` 补充自动化测试或手动冒烟说明
- [ ] 若改动官网首屏或版本文案，已通过 `python website/tools/check_hero_copy.py` 与 `node website/test_version_inject.mjs`
- [ ] 确认未提交任何真实学生隐私数据、`.sqlite3` 数据库、运行日志或 API 密钥
