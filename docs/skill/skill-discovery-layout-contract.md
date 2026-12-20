# Skill Discovery / Directory Exposure Contract

Status: Current
Protocol: V1 Settled
Owner: chat / runtime / desktop
Last verified: 2026-12-20
Layer: raw-source
Module: SKILL
Feature: SkillDiscovery
Doc Type: current-contract
Canonical: true
Related:
  - ./README.md
  - ./skill-context-design.md
  - ./skill-package-runtime-contract.md

> AGT-091.2-A：备孕全景评估暂停发现和执行，MiraDocs 专属包已退役。旧 Planner 的执行兼容仅保留至 AGT-088；新运行时以 Pi 原生目录为准。

## Purpose

本合同定义：

1. 什么目录算一个用户可见 / Agent 可匹配的 Skill Package；
2. Skill 如何按分类组织；
3. internal helper / reference / script 如何保证不会误入 `SkillRegistry`。

## 1. Canonical 目录结构

新增和现有源码侧用户 Skill 统一使用：

```text
<skills-root>/
  <category>/
    <skill-id>/
      SKILL.md
      references/
      templates/
      examples/
      scripts/
      runtime/
```

固定语义：

```text
一级目录 = category / 展示分组
二级目录 = 一个独立 Skill Package
```

因此：

> **一个二级 Skill 目录 = 一个 Catalog 卡片 = 一个 Registry Manifest。**

canonical 两级目录下，一级目录名是分类真相源。`SKILL.md` 中的 `category` 作为展示元数据保留，但不得制造另一套目录分类真相。

## 2. Package boundary

一旦 Scanner 在某个 Skill 目录发现：

```text
<skill-dir>/SKILL.md
```

该目录立即成为完整 Skill Package boundary，Scanner 不得继续把其内部任何 `SKILL.md` 注册成新的顶级 Skill。

例如：

```text
内容创作/
  wechat-article-layout/
    SKILL.md                  <- 唯一顶级技能
    references/
      dark-mode-mapping.md           <- Resource，不是 Skill
      internal-helper/
        SKILL.md              <- 即使存在，也不得成为独立 Skill
```

这条边界防止：

- reference/helper 误显示成 Skill；
- 内部辅助文件出现在模型的技能目录中；
- scripts/runtime 说明文件污染 Catalog；
- 一个 Package 因内部目录产生多个“幽灵 Skill”。

## 3. Public exposure gate

管理目录与 Durable 目录都从安装根发现包，分别处理目录展示与对话资格。仅显式调用的技能可以在管理端可见，但不进入普通请求的模型目录。

必须保持：

```text
SKILL.md exists != Registry eligible
```

### 源码侧 Skill

非 built-in 的源码 Skill 必须同时满足：

```text
<category>/<skill-id>/SKILL.md
+
visibility: public
```

源码根目录下的平铺包：

```text
<skills-root>/<skill-id>/SKILL.md
```

只允许 `registry.ts` 明确注册的 built-in Skill 使用兼容路径。

**普通源码用户 Skill 不再允许通过平铺目录或“完整 manifest 看起来像公开 Skill”进入 Registry。**

### 用户安装目录

新导入统一写入：

```text
<user-skills-root>/<category>/<skill-id>/SKILL.md
```

用户明确导入的 Skill 默认 public；若 frontmatter 显式声明：

```yaml
visibility: internal
```

或 `private / hidden`，则不得进入 Registry。

旧版本已经存在的：

```text
<user-skills-root>/<skill-id>/SKILL.md
```

仅保留本地升级兼容读取，不作为新安装格式。编辑/迁移时必须整体移动 Package 到 canonical 两级目录，references/templates/scripts 一并迁移。

## 4. Reserved / internal directories

以下一级或二级目录名永远不参与 Skill discovery：

```text
.<anything>
_<anything>
```

推荐内部包统一放：

```text
<skills-root>/_internal/<helper-id>/...
```

即使内部文件写了 `visibility: public`，也不得绕过目录边界进入 Registry。

## 5. 当前边界

内置注册项以 `registry.ts` 为准。其他公开源码包遵循分类目录和可见性规则。已退役的 Office 技能不随包分发。暂停或退役的身份由 `availability.ts` 排除。前端隐藏仅改变展示。

## 6. Current implementation anchors

- `server/src/skills/context/scanner.ts`
  - canonical 两级目录发现；
  - Package boundary 不递归；
  - `_` / `.` internal directory exclusion；
  - source public eligibility gate；
  - 仅 built-in + legacy user install 保留 flat compatibility。
- `server/src/skills/user-skills.ts`
  - 新导入写入 `<category>/<skill-id>`；
  - 分类修改移动整个 package；
  - legacy 本地用户包编辑时迁移。
- `server/src/skills/registry.ts`
  - 明确 built-in Skill 集合。
- `server/src/agent/durable-runtime/skill.ts`
  - 对话目录使用 installedSkillEntries，结合运行时资格生成可读取范围。

## 7. Hard Rules

1. 源码用户 Skill 必须使用 `<category>/<skill-id>/SKILL.md`。
2. 一个二级 Skill 目录 = 一个 Catalog 卡片 = 一个 Registry Manifest。
3. 源码非 built-in Skill 必须显式 `visibility: public` 才能进入 Registry。
4. Skill Package 内部禁止递归发现新的顶级 Skill。
5. reference/template/example/script/runtime 内部文件不得自动进入 Registry。
6. `_` / `.` 开头目录永远是非公开发现区域。
7. 源码平铺兼容只属于 `registry.ts` 明确 built-in。
8. 用户新安装 Skill 必须写入 `<user-skills-root>/<category>/<skill-id>`。
9. 用户 `visibility: internal/private/hidden` 必须优先阻断。
10. 前端隐藏不是安全边界；内部 Skill 必须在 Scanner -> Registry 之前过滤。
