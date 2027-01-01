---
status: historical
owner: evaluation / docs
last_verified: 2026-12-21
layer: historical
module: Evaluation
feature: EvaluationRetired
doc_type: historical
canonical: false
superseded_by: ../archive/evaluation/README.md
related:
  - ../EVALUATION_CURRENT_TRUTH.md
  - ../archive/evaluation/README.md
  - ../CURRENT_PRODUCT_TRUTH.md
  - ../ATLAS_CURRENT_TRUTH.md
  - ../LANGUAGE_MODELS_CURRENT_TRUTH.md
---

# Evaluation（已退役）

> Evaluation 已于 2026-12-09 随旧 RAG 与冗余工具工作台一起退役（提交 `03581bd20`）。当前没有评测中心、评测工作台、评测包、Run、指标或报告能力。

## 当前边界

- 旧评测路由、service、数据库初始化与桌面工作台已删除；旧 i18n、持久化枚举和测试字符串仅作历史残留。
- 旧 `evaluation` 语言模型角色不再有效；当前语言模型只有 `main/utility`，见 [[LANGUAGE_MODELS_CURRENT_TRUTH]]。
- 当前知识资产、索引与检索由 Atlas（知屿）承担，见 [[ATLAS_CURRENT_TRUTH]]；旧 RAG 与评测均不再执行。
- 旧评测文档只作历史证据，不能作为当前能力、指标公式、Run 生命周期或恢复语义的依据。

## 历史文档

- [[EVALUATION_CURRENT_TRUTH]]：退役前的 Evaluation 总真相（历史）；
- [[evaluation/workbench]]：旧评测工作台与评测中心合同（历史）；
- [[evaluation/runtime]]：旧 Dataset / Run 运行时合同（历史）；
- [[evaluation/metrics]]：旧指标算法语义（历史）；
- [[evaluation/package-format]]：旧评测 ZIP 格式（历史）；
- [[archive/evaluation/README]]：六月旧资料与 moved 页面归档。
