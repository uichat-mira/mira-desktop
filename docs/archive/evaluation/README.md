---
status: archived
owner: docs / evaluation
last_verified: 2026-12-21
layer: historical
module: Evaluation
feature: EvaluationArchive
doc_type: archive
canonical: true
related:
  - ../../EVALUATION_CURRENT_TRUTH.md
  - ../../evaluation/README.md
  - ../../evaluation/workbench.md
  - ../../evaluation/package-format.md
  - ../../evaluation/runtime.md
  - ../../evaluation/metrics.md
---

# Evaluation 历史归档

> Evaluation 已于 2026-12-09 随旧 RAG 与冗余工具工作台退役（提交 `03581bd20`）。本目录与 `docs/evaluation/**` 都只作历史资料；当前没有 Evaluation 产品能力。

本目录保存 Evaluation 当前真相建立前的原始文档。

归档不是删除，而是阻止六月的薄总览继续回答退役前的评测包、运行恢复和指标算法问题。

## 原当前文档（均已退役）

以下页面记录退役前的合同，现在只作历史参考：

- [[EVALUATION_CURRENT_TRUTH]]；
- [[evaluation/README]]；
- [[evaluation/workbench]]；
- [[evaluation/package-format]]；
- [[evaluation/runtime]]；
- [[evaluation/metrics]]。

## 历史快照

| 文件 | 原路径 | 日期 | 历史价值 |
| --- | --- | --- | --- |
| `evaluation-overview-20260626.md` | `docs/evaluation/README.md` | 2026-06-26 | 旧模块入口，只指向 Workbench |
| `workbench-20260626.md` | `docs/evaluation/workbench.md` | 2026-06-26 | 旧页面级职责摘要 |
| `evaluation-workbench-moved-20260626.md` | `docs/evaluation/evaluation-workbench.md` | 2026-06-26 | 旧 moved 兼容说明 |

以上文件按原 blob 保存，没有用当前结论重写历史。

## 历史文档不能回答

- `evaluation` role 当前是否承担 Judge；
- 自动 ZIP 是否保存真实语料；
- Run 是否支持重启恢复；
- retrieve 模式是否真正不生成；
- MRR、Faithfulness、Source Hit Rate 的真实公式；
- Markdown weighted score 是否属于 Runtime；
- Dataset 是否有生命周期管理。

这些问题在退役前应使用当时的当前真相和代码核验；现在 Evaluation 已退役，不再有当前评测合同。
