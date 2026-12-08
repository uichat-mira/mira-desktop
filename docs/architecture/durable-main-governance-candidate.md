# AGT-078 — Durable Main governed tool candidate

Contract: #560. Base: a394a0ee (AGT-077). This is an explicit server-internal candidate, not the default agent engine.

## State and execution boundaries

- Durable owns the submission, generation/tool tasks, sequential tool batches, native entries, and SQLite persistence. Mira owns the existing run/lease, canonical context preparation, scoped Capability View, normalization/freeze, Policy, Harness invocation and Evidence.
- AGT-092.2: the native registry contains eligible complete schemas; basic read/list are offered upfront, remaining tools use Pi Durable deferred and native tool_search/control.addTools. Pi owns persisted modelTools and rejects same-batch unoffered calls. The search input is clamped to live Mira authorization/readiness; it grants no permission. Only a resolved native invocation receives its canonical schema for existing normalization/freeze. Historical AGT-078 verification below describes its original metadata-only implementation, not the current disclosure mechanism.
- Before execution, the existing scope, current registry/readiness, run ownership, lease, and canonical governance chain are checked. No accepted approval is imported; approval-required calls stop without invoking the tool or creating the old pause checkpoint. Native tools are marked unsafe for replay; durable approval and recovery are deferred to AGT-079.
- The existing Evidence node produces execution records. Native tool-result details preserve the run ID, native task/call IDs, frozen call ID, input hash, actual invocation ID and bounded canonical Evidence summary. SQLite reopen verifies these details; this is not a new evidence authority or authorization ledger. The old AgentRun repository does not persist a full standalone Evidence field.
- The answer is the settled native assistant text, not a product completion certificate. Native turn limits are explicit. No JSON Planner loop, default engine change, HTTP route, Child/Skill migration, or model-specific argument repair.

## Verification

Mac arm64, Node v26.13.1, existing authorized research connection; disposable in-memory application DB, isolated workspace and per-run Durable SQLite.

```sh
pnpm check
pnpm --dir server exec vitest run src/agent/durable-runtime src/agent/native-loop
pnpm internal:build:server
# From server, using the project's Node 26 binary and an authorized research env:
DATABASE_URL='file::memory:' node --env-file=<authorized-env> --import tsx scripts/smoke-durable-governance.ts
```

T2: 51 tests across 7 files, including existing native-loop regression; actual list/read/edit registration and execution chain (only provider transport substituted). Metadata repeats, invalid/unregistered/hidden/ineligible calls, approval-required edit with unchanged file, later batch-call blocking, registry revocation, foreign owner/forged approval rejection, and native evidence persistence after reopening.

T3 success: deepseek-v4.1-flash, Main 4 requests, 4,235 native tokens, 15,490 ms, exit 0; one additional successful existing capability-resolution task-model request (3,729 ms; separate from native usage). Actual list twice and read once; fresh random filename, file marker and earlier history label all matched answer and committed invocation evidence. All three executions correlated with native call results. Report: `.test-artifact/server/workspace/durable-governance-6422-1796606412624/report.json`, log: `.test-artifact/agt-078/real-smoke-task-role.log`.

Retained failure: first real run used only llm configuration; existing lightweight task role fell back to unavailable local Ollama. The model emitted invalid metadata-call argument wrappers that the native schema rejected, exhausted 8 turns / 10,175 native tokens, and never read the file (exit 1). Report: `.test-artifact/server/workspace/durable-governance-5245-1796606132657/report.json`. The passing fixture explicitly configures the existing task role to the authorized model with bounded settings, leaving the product and validation logic unchanged. This is not a universal provider reliability claim.

No installed-app/Windows/Intel package smoke claimed for this card. No approval recovery, default switch or retirement of old execution paths.
