---
status: current
owner: atlas / docs
last_verified: 2026-12-21
layer: wiki
module: Atlas
feature: Overview
doc_type: overview
canonical: true
related:
  - ../ATLAS_CURRENT_TRUTH.md
  - ../README.md
---

# Atlas（知屿）模块入口

> 当前事实以 [[ATLAS_CURRENT_TRUTH]] 为准。本页只负责导航，不定义新的合同。

## 先读这里

1. [[ATLAS_CURRENT_TRUTH]]：Atlas 当前产品事实、数据边界、索引/检索、模型配置与 MCP 接入；
2. [packages/atlas/README.md](../../packages/atlas/README.md)：独立数据底座与只读 MCP 的包级说明；
3. [ATLAS-04B-management-api.md](ATLAS-04B-management-api.md)：本地管理 HTTP API 的实现合同与边界；
4. [DSK-048-collection-index.md](DSK-048-collection-index.md)：集合索引代、增量发布与恢复；
5. [DSK-049-retrieval-policy.md](DSK-049-retrieval-policy.md)：检索模式、加权 RRF 与默认值；
6. [builtin-mcp.md](../architecture/builtin-mcp.md)：知屿内置 MCP 的接入、自检与 Agent Access；
7. [external-mcp-marketplace.md](../architecture/external-mcp-marketplace.md)：连接器产品入口与外部 MCP 边界。

## 设计与验证记录（历史证据）

以下页面保留当时的方案、交付基线与验证数字，不是当前事实入口：

- [PRD.md](PRD.md)：Atlas 初始产品需求（历史设计，部分决策已被后续实现/退役决定取代）；
- [design/README.md](design/README.md)：ATLAS-04A 工作台设计稿；
- [ATLAS-01-technical-validation.md](ATLAS-01-technical-validation.md)：ATLAS-01 技术验证（POC）；
- [ATLAS-02-data-foundation.md](ATLAS-02-data-foundation.md)：ATLAS-02 数据底座实现记录；
- [ATLAS-03-mcp-service.md](ATLAS-03-mcp-service.md)：ATLAS-03 独立 MCP 实现记录；
- [ATLAS-04B-host.md](ATLAS-04B-host.md)：04B.1 宿主、模型设置与管理桥接；
- [ATLAS-04B-workbench-ui.md](ATLAS-04B-workbench-ui.md)：04B.2 桌面工作台交付记录。

## 当前边界速记

- **Atlas**：本地知识资产、索引、检索与原文阅读；不生成回答，不管理对话。
- **数据**：独立 `packages/atlas` 与独立 `atlas.sqlite`；不迁移旧 Knowledge Base。
- **入口**：`/atlas` 工作台、本机管理 HTTP、内置 MCP `builtin~atlas`、独立 stdio `atlas-mcp`。
- **旧 Knowledge Base / RAG**：已退役，历史文档见 [[archive/knowledge-base/README]] 与 [[KNOWLEDGE_BASE_CURRENT_TRUTH]]（已标记 superseded）。
