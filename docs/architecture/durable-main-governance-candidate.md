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


### AGT-093.1 — Native image result projection

The existing Harness invocation record intentionally carries text-only serializable content. The completed, owner/thread/tool-bound invocation's private model content is retrieved by the governed action and passed directly to Pi Durable's native text/image result blocks. It is not put into Mira public activity, tool details, or an additional persisted evidence store. External MCP image blocks in structured result metadata omit the binary data; the explicit tool content retains it.

The existing user-input image validation and native result validation share MIME/base64/image dimension checks. Native tool results and explicit Child image handoffs are limited to four images and an aggregate 8 MiB (the existing attachment byte ceiling), with a 25 MP decoded-pixel bound including frames. These are transport safety bounds, not model token budget promises. Non-visual models, malformed/over-limit images, and cancellation produce explicit withheld-image result errors. Main and Child use their own configured model modalities. Native delegation defaults to findings and Entry references; only an explicit includeImageEvidence request can carry actual successful Child image evidence after the parent authorization recheck. Old delegation schema/loop remain unchanged pending retirement.

This uses Pi AI 1.8.0's OpenAI-compatible native image_url projection; no new provider architecture. Existing protocol-compatible configurations remain available without new Cloudflare/Ollama-specific work. Existing historical-image omission and unsupported document attachment restrictions are not expanded here. The opt-in Mac smoke below verifies real-model pixel recognition independently of the protocol fixtures.

Atlas / 知语 boundary: #596 completed the independent atlas-mcp/v1 stdio list/search/read contract in packages/atlas, with explicit local DB, single-user scope, and cloud text-egress authorization. #598 owns host management/lifecycle, configuration and shared DB binding; do not globally register Atlas with arbitrary database credentials or invent ACLs. The existing Pi MCP client is the intended governed consumption path when that binding is ready. No legacy RAG compatibility or additional retrieval implementation is introduced by this change.


**AGT-093.1 verification (2026-12-09, macOS, Node 26.13.1, Pi 1.8.0).** Runtime implementation SHA `7008897b84fe6ae8149f96dde77d175fed63b820`. T2/T3: 163/163 across 14 files, including actual HTTP MCP image privacy, native read images, text-only rejection, explicit Child image transfer, persisted native entries after reopen and actual Pi OpenAI-compatible image_url serialization against a loopback protocol fixture. `pnpm check` passed.

Explicit real-model smokes (use the existing authorized research model environment, never production user data):

- `server/scripts/smoke-durable-vision.ts`: deepseek-v4.1-flash, random six-digit user image recognized exactly, 226 tokens, actual native image, exit 0.
- `scripts/smoke-browser-host-electron.mjs --durable-vision-only`: same model, real hidden Electron view / preload / owned Node IPC / governed Chujie and actual stdio Pi MCP. Main reads a canvas-only random receipt. Child reads the top six digits of an MCP image and reports only those digits; Main reads the bottom six digits independently through explicit native image evidence. The smoke verifies the actual Child receipt/Entry and matching native call, one approved Child MCP dispatch, no bottom digits in the handed-off text, and no MCP image bytes in the application evidence or saved message. Run `48d7e02e-cd7a-4d96-a25b-a0b5646794c9` completed, 8 requests, 23,727 native tokens, exit 0. First screenshot attempt reported Electron UnknownVizError; the model recovered with an actual screenshot and completed. This is not evidence of universally reliable screenshot capture. No packaged Windows / production UI or 093.2 verification is claimed.

Local evidence: `.test-artifact/agt-093/0931-input-vision.log`, `.test-artifact/agt-093/0931-real-vision.log`, `.test-artifact/agt-093/0931-regression-final.log`, `.test-artifact/agt-093/0931-check.log`. The smoke generates disposable random fixtures; the native profile and database are isolated and removed afterward.

### AGT-096 — Native registration reuse and conditional scope publication

Baseline `f0d73b6a` (dev, #612 merged). Pi Durable `@earendil-works/pi-durable@1.8.0` native mechanisms used unchanged: `createRegistry`/`install`, `defineExtension`/`defineTool`, `GenerationTask`/`ToolTask` hooks, `deferred` + persisted `modelTools`, and the upstream `createToolSearchTool`. No second tool executor, scheduler, catalog, Code Mode namespace, or wrapper-only profile map is introduced.

- The existing prepared `eligibleTools`/`exposedTools`/`toolMeta` view remains the sole authorization envelope. A run creates one stable `ToolRegistration` per tool id from the single `ToolDefinition` and keeps the extension name, tool order, `deferred` flags, hooks and sections. After a native tool round, governance recomputes the allowed ids from live registry/readiness plus the frozen authorization fingerprint and compares the ordered published names. The extension is replaced in place only when that set actually changes; an unchanged normal round does not rebuild tools or republish the registry. Because a failed check revokes for the run, the published set only shrinks, so reuse can never widen authority or resurrect a revoked tool.
- Native initial disclosure now comes from the authored capability profile (Workspace Lookup retains the existing read/list baseline). The prepared exposure strips Planner-only schemas and preserves the existing initial-schema metadata contract; native registrations and governed actions read the authoritative ToolDefinition. Pi owns subsequent deferred disclosure. The same profile member definitions enter a single existing per-conversation extension; separate product group extensions are not required for ordinary Pi tool execution and would change persisted extension selection. The remote core catalog remains a separate consumer of the same authored profiles and definitions.
- Main and Child use the same governance factory. Child keeps its existing persisted extension name `mira.governed-child.<taskId>`, parent-derived eligible/offered scope, authorization fingerprints, revocation, restore and committed evidence correlation. Pi still owns submissions, generation/tool tasks, sequential rounds, `tool_search`/`control.addTools`, persisted extension names and `modelTools`; Mira still owns capability scope, policy/approval, invocation and Evidence; MCP remains a consumer of the same tool definitions rather than the runtime.

Verification (macOS arm64, Node 26.13.1, Pi 1.8.0, disposable `.test-artifact/` state):

```sh
NO_PROXY=127.0.0.1,localhost pnpm --dir server exec vitest run src/agent/durable-runtime src/agent/native-loop
NO_PROXY=127.0.0.1,localhost pnpm --dir server exec vitest run \
  src/harness/core-capability-scope.test.ts src/harness/capability-profiles.test.ts \
  src/services/remote-tool-gateway.service.test.ts src/services/remote-tool-gateway.thread.integration.test.ts \
  src/routes/remote-mcp.test.ts src/routes/remote-mcp-auth.test.ts src/routes/remote-mcp.thread-context.test.ts
pnpm check
```

T2: 135/135 Durable/native-loop tests pass, including the new stable-registration test (no publication on an unchanged round, one in-place publication plus retained registration identity when a tool is revoked, no further publication afterwards). The remote/core selection is 51/52: one persistent-terminal integration case reports `posix_spawnp failed` from the local `node-pty` host in this worktree; no terminal code changed here, and the dedicated terminal suite passes 26/26. `pnpm check` passed.

The local proxy environment intercepts loopback HTTP, so loopback protocol fixtures require `NO_PROXY=127.0.0.1,localhost`; without it, three pre-existing `configured-model` fixture tests fail before issuing their fixture request. No authorized research model environment was available in this worktree, so no real-model request/token/latency comparison is claimed for AGT-096. The fixture vertical slice executes actual registered `read`/`list` tools through native registration, execution and evidence, but substitutes model transport. Remaining platform gap: packaged/Windows/Electron smoke was not run.
