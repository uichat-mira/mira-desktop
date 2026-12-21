---
name: skill-creator
description: "用户明确要求把对话中的纠正、流程或验收规则保存为可复用技能，或修订已有技能时使用。仅执行一次任务或讨论技能时不用。"
metadata:
  displayName: "技能创建器"
  visibility: "public"
  source: "Igor Warzocha · Pi Skill Foundations"
  version: "0.0.3"
license: MIT
last-changed: "2026-08-23"
---

1. For revisions, read the existing `SKILL.md` and every file it directly loads before changing structure or removing material.
2. Check the available skill catalog in your context before drafting. Only read installed skills directly relevant to this request. Never probe unlisted skill:// names. Workspace drafts are private to their task. Never open another draft as a template.
3. Choose the package scope before drafting. A global skill must apply across workspaces in the user's environment. It may be specialist, but must not assume one repository's paths, packages, commands, versions, provider payloads, or internal lifecycle. Distill project evidence into portable decisions, invariants, and failure modes. Keep project mechanics in a project-scoped skill or guidance. A project skill may be a delta-only addendum: give it a distinct name, tell the agent to discover and load an applicable general skill, then state only local constraints, exceptions, paths, and completion. A project skill with the same name as a global skill shadows it, so use that name only for an intentional complete replacement. Check the global catalog before naming. Do not copy or hard-code the global package.
4. Ground the work in two or three real requests, observed failures, or explicit user corrections. Identify the decision, failure, or quality bar the skill must change.
5. Write the description as the shortest reliable call trigger, not a summary of the package.
   - Address the reading agent as you at selection time. Say when to read the skill or what behaviour now applies.
   - Prefer direct forms such as `Read before...`, `Use for...`, or `Must always apply.`
   - Do not describe what the skill offers, improves, helps with, or contains.
   - Add only the boundary needed to avoid the nearest real collision.
   - Keep package contents, routes, examples, and rationale in the body.
   - Do not pad with prompt synonyms or capability inventory.
   - Quote it. Aim for 175 characters or fewer. Characters 176 through 200 require justification. More than 200 is an error.
6. Start every skill and reference body inside execution. Do not add a title, filename heading, purpose, activation, or other preamble that repeats its trigger or route.
7. Keep the normal path and judgment needed on every run in `SKILL.md`. Put branch-specific detail behind exact reference paths. Use scripts only where deterministic code is simpler and more reliable than prose.
8. When one skill needs another capability, tell its reader to discover and load an available applicable skill for that capability. Never hard-code another package's name because skill inventories differ between environments. Name it as a skill, for example `load an applicable review skill`, not `load code-review` or `use "code review"`.
9. Keep a line only when it changes a decision, prevents a known failure, preserves user-authored intent, or defines observable completion. Remove model defaults, host guarantees, generic encouragement, duplicate checks, and facts cheaply recovered from the environment.
10. Match the body's register to how language affects execution.
   - Operational, coding, tooling, review, and SOP skills use terse instructions, explicit conditions, exact checks, and observable boundaries.
   - Creative, voice, taste, and ideation skills may use evocative, opinionated, or playful language when that language directly steers the output. Their call triggers remain direct and terse.
11. For revisions, preserve verified domain judgment and useful failure handling. Replace stale or conflicting guidance instead of appending history.
12. Exercise bundled scripts and verify every referenced path. Review call and near-collision requests only when the trigger changed materially or an observed selection failure warrants it. Do not build synthetic suites that merely prove the skill exists.

## Mira 本地草稿交付

仅使用当前对话中用户确认的做法。区分纠正和临时偏好，缺少关键判断时先问。不要复制对话记录、密钥、个人标识或本机路径，不上传、不安装、不执行生成的脚本。

- 如有同名技能，先用 read 读取 skill://<name>/SKILL.md 及相关附件。只有明确要求修订时才沿用该名称。修订时保留有效规则和未改附件。
- 用 write 在当前工作区 skill-drafts/<name>/ 下生成下列三个 UTF-8 文件。名称用小写英文和连字符。仅检查当前名称下的草稿，禁止读取其他草稿作参考。修订只编辑草稿，不改安装目录。
  1. SKILL.md 以 YAML frontmatter 开头，name 与目录相同，description 用引号注明适用范围与反例。正文写明用户纠正后的操作，要求每次执行前用 read 读取 skill://<name>/references/checklist.md，按清单验收。不要内联清单全部细节。
  2. references/checklist.md 记录具体检查、失败条件和可观察的验收标准。
  3. examples/cases.md 写至少一个正例及预期结果、一个不应触发的近似反例。用合成数据逐项检验，明确区分推演和实测。
- 回答给出规则变化、样例验证结论和草稿链接 [查看并保存技能](#mira-workspace/skill-drafts/<name>/SKILL.md)，将 <name> 换成实际名称。提醒用户在预览中确认保存，取消会保留原版。仅生成草稿不能声称已安装。
