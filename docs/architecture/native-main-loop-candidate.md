---
status: draft
owner: agent-runtime
last_verified: 2026-12-05
layer: raw-source
module: Agent
feature: NativeMainLoop
doc_type: design
canonical: false
related:
  - ../AGENT_CURRENT_TRUTH.md
  - multi-agent-execution-truth.md
---

# Native Main Agent candidate — AGT-076

Work item: [#552](https://github.com/uichat-mira/mira-desktop/issues/552). Research: [#551](https://github.com/uichat-mira/mira-desktop/issues/551).

## First independently verified slice

The internal, explicitly invoked `runNativeLoop` uses the installed Pi Agent SDK for native model/tool turns, with a prepared `AgentNodeState`. It is not reachable from the default product facade or routes. The default `pi_loop` and LangGraph selection are unchanged. No new tool registry, approval authority or evidence store.

`governed-action.ts` hands a native request to the existing disclosure, normalize/freeze, policy, approval, tool and evidence nodes. The old `planner` frozen source is assigned by the canonical normalization node, not the provider. Metadata calls must be empty and can only disclose, never execute; the actual invocation must be fresh and schema-valid. The model-facing projected schema is not execution authority. The first slice handled direct tools only; the subsequent delegation slice connects the existing dedicated Child owners. Any approval boundary stops, and candidate entry refuses pending or approved invocation replay. Multiple tool calls in a single assistant message are blocked as an entire batch before execution. Request budget and run-control cancellation are enforced; the time budget integration is not complete.

`events.ts` assigns ordered per-agent sequence numbers, run/agent/turn identity and text block identity. It emits ordinary text deltas (using the existing think-tag filter) and lifecycle events, not reasoning blocks, raw tool parameters/results or provider scratchpads. SDK `tool_start`/`tool_end` mean **attempt**, not execution. `governed_action` records disclosure/actual outcome and binds the provider call ID to the canonical frozen call ID when one exists. A `terminal_candidate` is not an accepted completion; the explicit completion protocol below is required for delivered completion. The events are internal only; persistence, SSE, UChat projection and Child event aggregation are not implemented yet.

## Verification on base 3e64e612 (Mac arm64, Node 26.13.1)

- `pnpm --dir server exec vitest run src/agent/native-loop/engine.test.ts src/agent/__tests__/runtime-selection.test.ts src/agent/__tests__/runtime-checkpoint.test.ts src/agent/__tests__/run-control.test.ts src/agent/__tests__/finalization.test.ts`: 5 files, 22 tests passed. Only model transport is synthetic in the new seven tests; actual registered read/edit, governance, workspace and evidence are exercised. No approval replay or actual write was tested.
- `pnpm check`: exit 0.
- Real model: `server/scripts/smoke-native-main-loop.ts` runs explicitly in an isolated workspace/SQLite database with only actual list/read tools, a fixture capability view and the user's separately provisioned research connection. It writes a fresh random verification code into a disposable test file. No existing application DB or real user files are used. To reproduce, from `server/`, set a disposable `DATABASE_URL` under `.test-artifact/` and run `node --env-file=<authorized-research-env> ./node_modules/tsx/dist/cli.mjs scripts/smoke-native-main-loop.ts`. The env file must contain RESEARCH_BASE_URL, RESEARCH_API_KEY and RESEARCH_MODELS, and must remain untracked.
- Initial three real attempts failed: wrong root/path; Git ignored fixture caused empty listing and model guessed a nonexistent path; model confused metadata and full schema despite a successful disclosure. No tool safety logic was loosened. Explicit root and includeIgnored only apply to the disposable smoke fixture. The third attempt retained the model's incomplete answer. The two subsequent attempts succeeded with correct fresh code and both real list/read evidence records. Wire observations verify that read starts with no properties and acquires required path plus offset/limit on the next request after disclosure.
- Final instrumented smoke: 6 model requests, 7,784 provider-reported total tokens, 24.61s elapsed, 5.278s first ordinary text. Model emitted 'I'll list the workspace root first.' Two real governed successes, one metadata disclosure and two failed SDK-level attempts; each actual success was associated with its frozen call ID. The previous successful run took 16.947s with five requests. These are small-sample evidence, not a performance or task success-rate claim. Full reports and logs are local Git-ignored `.test-artifact/server/native-loop/` and `.test-artifact/agt-076/`.

## Open work within AGT-076

This is a draft implementation checkpoint, not task acceptance or a production runtime. The canonical prepareContext/facade entry, real provider role binding and multi-turn context projection, specialist real-model verification, durable checkpoint/resume and replay tests remain. The metadata same-name redeclaration can confuse the model even when the wire schema is correct; investigate reliable discovery semantics. Native tool names and multimodal output need compatibility verification. Full time budget, mid-run cancellation, failure classification, event identity across Child and retries, and unambiguous final-answer boundary remain. Preserve approval semantics and do not attach this engine to the default facade before the remaining contract is validated.


## Completion decision implementation

The candidate exposes two terminal control actions: mira_complete_task and mira_request_input. These are not progress reporting or business tools. The former validates criterion coverage, committed successful evidence references and empty unresolved gaps before freezing the existing finalization packet. The next turn has no tools and delivers ordinary text; the existing finalizeRun checks delivery. A plain model stop does not establish completion. Input requests use the existing deterministic ask-user path. An explicit conversation-only basis permits empty evidence references without fabricating evidence. The validator establishes structural coverage and provenance, not the semantic truth of every final claim.

Verification: 33 targeted tests in five suites passed; full pnpm check passed. Two real model cases using disposable fixture data: governed list/read with completed proof and final delivery (5 requests, 7392 reported tokens, 25.864 seconds), and no-business-tool arithmetic (3 requests, 2956 reported tokens, 10.479 seconds). The latter demonstrates the cost of routing simple conversation through the completion protocol. Ordinary conversation routing and optimization are deferred by the maintainer. No new model role or summary call is used. Child integration is described below; durable resume remains unfinished.

Previous Draft PR CI showed terminal-session test mock failures on both platforms, with additional Windows gateway and web-search tests failing. These files are unchanged in this branch. Baseline verification is still needed; no unrelated tests have been modified or disabled.


## Governed delegation implementation

The candidate maps the existing visible delegate_task protocol to genericTaskSubAgentNode and exposes mira_activate_skill only for discoverable summary-stage Skills. Activation reuses activateSkillNode and its specialist Child handoff; the Child execution engine, local criteria, policy and capability ceiling are unchanged. The returned observation is committed using the existing evidence writer before Main interprets its status. Generic completion returns control to Main; specialist completion freezes the canonical handoff packet and restricts Main to delivery. Needs-input and approval boundaries are preserved, and a Child without a successful evidence-producing execution trace cannot prove Main completion. The new delegation_result event links the native parent call to the existing child run identity and committed evidence reference; live Child ordinary-text projection is not implemented.

Verification on Mac: 57 tests across six targeted suites and full pnpm check passed. The --delegate smoke uses an in-memory database with an explicitly configured research provider and disposable local files. The real Main model delegated list/read to the existing Generic Child, which returned the random verification value and actual evidence. Main cited observation:0, froze completion proof, delivered completed output and executed no direct business tools. Parent reported 3 requests / 6519 tokens; total elapsed 37.712 seconds, first Parent text 8.690 seconds. These are Parent-only usage figures, not total Child cost. Local report real-model-91532-1796461076190.json. Specialist routing and handoff are verified with a controlled Child boundary in contract tests. The specialist real-model smoke was not executed because its launch was blocked; no specialist end-to-end claim is made. Durable approval resume remains open. Ordinary conversation behavior was not changed.
