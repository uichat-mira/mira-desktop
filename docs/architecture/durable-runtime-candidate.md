---
status: draft
owner: agent-runtime
last_verified: 2026-12-07
layer: raw-source
module: Agent
feature: DurableRuntimeCandidate
doc_type: implementation-evidence
canonical: false
related:
  - native-main-loop-candidate.md
  - ../AGENT_CURRENT_TRUTH.md
---

# Pi Durable 候选运行时底座（AGT-077）

This is the server-only candidate checkpoint for [AGT-077 #559](https://github.com/uichat-mira/mira-desktop/issues/559). The default pi_loop, existing Pi Core candidate, user routes, approval ownership and formal application database are not migrated by this work. The maintainer has chosen Durable as the target; the Pi Core candidate is not a new long-term engine.

## Implemented boundary

- `server/src/agent/durable-runtime/session.ts` opens a real Durable Harness over its native Node SQLite storage. The trusted host supplies a server-owned storage root and authenticated run ownership. Each user/run tuple resolves to its own file; concurrent duplicate opens in the same backend process fail. The storage is not a public path selector. Only one driving process is allowed per Session; concurrent multi-process writers and a production storage placement/migration contract are not claimed.
- The existing Mira model role resolver supplies the explicitly configured llm binding. `configured-model.ts` projects that binding into the Pi AI 1.8 catalog and in-memory auth, without a second credentials store. A non-secret binding identity selects the native conversation model. An incompatible reopen is rejected rather than restarting a new conversation or silently changing model.
- `server/src/index.ts` exports one lazy, server-internal candidate entry. The build can include and exercise it without invoking it at default startup or exposing an HTTP endpoint.
- Pin Durable and Chord to 1.8.0. A pnpm alias selects the matching Pi AI 1.8.0 while the existing Pi Core/AI 1.0.2 path remains untouched. This is a migration isolation boundary, not a permanent dual-model dependency contract; remove the alias and obsolete dependencies when the legacy engine retires. Chord's optional React/esbuild peer warnings need not be resolved by upgrading unrelated frontend dependencies; validate the actual used backend surface.
- No new loop, intent classifier, lifecycle store, checkpoint system, prompt-specific routing or tools are introduced. Durable owns native Conversation, Submission and Entry. Real tool governance is AGT-078; exact approval persistence is AGT-079. Provider-specific parity, multi-modal input, Child and Skill are not accepted here.

## Original counterexample and repair

The AGT-076 historical POC on Node 26 entered a persistent `pi.generation` retry state after the first request hit `UND_ERR_CONNECT_TIMEOUT` (10s connection timeout). It then timed out waiting for quiescence. Its `onWake: () => {}` replaced the upstream native sleep timer without scheduling a wake. The published 1.8.0 HarnessOptions contract explicitly assigns wake scheduling to the host when onWake is supplied. The new candidate leaves native timers in charge. A deterministic provider transport test exercises a transient model error and the next real Durable generation attempt without polling or a second retry loop. The underlying transient network connection timeout itself has not been attributed to a Node defect; retain the failure as evidence and do not claim every provider/network condition is repaired.

The first source smoke launches accidentally resolved Node 22.23.2 (ABI 127) in the subdirectory despite the repository's Node 26 (ABI 147) native module. They failed at database initialization, before model execution. Direct loading with the repository Node worked. Re-run with the actual Node 26 executable pinned by absolute path and the tsx import hook; verify version in the process. Do not recompile to the wrong ABI. Failures are retained in ignored `.test-artifact/agt-077/`.

## Reproduction and evidence

Research fixtures from AGT-076: `server/scripts/research/pi-durable-poc/`. The original standalone lock and source are versioned; generated SQLite, logs and credentials are never committed.

T2/T3, Mac arm64: `pnpm --dir server exec vitest run src/agent/durable-runtime/session.test.ts`: two tests passed. Actual Durable/SQLite reopens a committed conversation, continues model context with deterministic provider transport, isolates users/runs, refuses duplicate opens and changed binding, and retries a transient error. `pnpm --dir server typecheck` and `pnpm check` passed after installing all workspace dependencies; an earlier filtered-install check failed at missing desktop vitest. Full server/desktop acceptance is separate from these checks.

Explicit paid real-model smoke, source path: in server/, use `DATABASE_URL=file::memory:` and the absolute project Node 26 executable with `--env-file=<authorized-research-env> --import tsx scripts/smoke-durable-main.ts start <unique-run-id>`, then the same command with resume and the same run ID. The fixture config is in-memory with stable non-secret identities; the authorized credential never enters the durable artifact or a Git commit. On 2026-12-07, run agt077-real-1796603496 completed both processes on Node 26.13.1 arm64 ABI 147, PIDs 96928 and 96939, each exit 0. Real deepseek-v4.1-flash repeated a random reference and recovered it on a new input after restart; same conversation ID 1, Entry IDs [7,10] then [7,10,11,14], 266 cumulative provider tokens. Receipts are under `.test-artifact/server/durable-real/agt077-real-1796603496/`. The real initial network error from the prior POC is not reproduced in these two successful calls; this is reachability and persistence evidence, not a reliability rate.

CJS bundle probe and actual `pnpm internal:build:server` completed. Packaged backend smoke: build mac-arm64 using the repository command, then invoke the packaged `resources/node-runtime/node` on `server/scripts/smoke-durable-bundled.cjs <resources-root> <new-empty-test-artifact-dir>` with the authorized research env. The script starts the actual server.cjs with an isolated file-backed app DB (Forge requires a durable SQLite path), checks health, configures llm through its existing authenticated API, exercises two native submissions across close/reopen, and checks health again. It does not install the app, modify an existing user's DB or expose the internal candidate over HTTP.

### Packaged runtime evidence, 2026-12-07

The official mac-arm64 packaging command completed and generated the DMG and blockmap at release/v0.107.1_20261207_083506/electron. The application resource payload from code a6cc74092b88d254bd37425f61e03630c3034d27 was exercised with its own Node 26.13.1 arm64 ABI 147 and server.cjs (SHA256 87a0467f6f6c2ce6fe8025ccd68c49dfcd4276c6b039518ce9fa8af0f282e5a0). The first bundled smoke failed at existing Forge initialization because its app DB was in memory. A test-only change to use an isolated file-backed DB fixed the fixture; no runtime code or package payload changed. The corrected smoke exited 0: actual deepseek-v4.1-flash, two submissions, same native conversation after close/reopen, correct random reference recall, 196 cumulative tokens, /health before and after. Evidence: .test-artifact/agt-077/bundled-6YCJic/report.json and bundled-smoke.log. No Windows or Intel macOS real-model packaged smoke has been performed.

Full package test reports: desktop 1488 passed, 4 failed; server 2202 passed, 36 failed, 11 skipped. The 5 files failing in the PR's Ubuntu/Windows server CI were compared on the same Mac/Node against exact dev da54abeef3561c75b579cdb1bd8554cb99593564 using a detached worktree and its frozen lockfile: both runs 15 failed, 96 passed, 5 skipped, 3 errors, identical failed test names (Terminal, Gateway, Browser Lab, Planner and progressive resolution). No new failures in this matched comparison. Additional full local suite failures require their own baseline classification; they are not blanket-classified as fixed or accepted. Targeted runtime regression: 61/61 across 10 files; pnpm check passed. Actual packaged smoke did not install or promote the app.

## Installed Agent Skills in the Durable candidate (AGT-091.1)

Main and an owned Child receive the standard Agent Skills summary catalog through Pi Durable's native Section when their governed capability view includes read. Both may open several packages through the existing read tool, work directly, or leave a package unused. The Main can also delegate a bounded task. Child results refer to actual tool receipts. Skill selection requires no preparatory model request.

Mira enumerates its installed package entries and uses the shared thin Agent Skills adapter in `server/src/skills/standard-manifest.ts` (YAML 2.9.0) to validate metadata and render the XML-escaped summary. Pi Coding Agent is not a production dependency; the host does not invoke its directory loader or introduce another Agent runtime. The system source is the shipped skills directory (or the host's MIRA_SKILLS_ROOT override). User packages come from the existing user installation root. The system root has precedence on name collisions. Source-tree packages follow Mira's public/bundled visibility rules. The current workspace, its ancestors and ambient .agents/skills directories supply no authority.

The latest user turn can start with `/skill:name` or `$name`. An explicit-only package is absent from automatic discovery and resource access until that turn names it. Names must match the package directory. Invalid YAML or standard metadata, private runtime dependencies, stateful flows and inconsistent identity or invocation declarations exclude packages. Explicit-only metadata restrictions are preserved across the management catalog and Durable. Standard imports retain their original bytes; legacy Markdown consumers retain their existing contract until retirement. An explicit request for an unavailable package returns an error.

A catalog location has the form `skill://name/SKILL.md`. Relative references resolve within the same package. Read serves regular UTF-8 text files up to 2 MiB through its existing line slicing. Bundled package resources use the references, scripts, assets, templates and examples directories (including supported singular forms). User-installed packages may use custom resource paths. The reader rejects traversal, hidden components and symlinks. Scripts can be read, staged with an authorized write and executed with an authorized terminal. Each operation keeps its ordinary policy and evidence. Reading a script has no execution side effect.

Pending approvals bind the admitted catalog and instruction hashes. Restoration checks content hashes from committed resource reads in each active conversation. Changed bindings require reconciliation. Terminal receipt replay retains the existing lifecycle behavior. The legacy Planner and WenShu keep their own Skill consumers. Binary asset rendering, Office domain runtime integration and the professional-package inventory belong to the subsequent compatibility review.

Maintainer decision (2026-12-08): the opt-in chat transport now admits up to 256 model requests shared across Main and Child, with the same 256 native tool-round ceiling. The existing 300-second wall-clock deadline, cancellation, exact approvals and usage accounting remain unchanged. This is an emergency bound, not a target for ordinary tasks. Already admitted candidate runs retain their persisted limits; a different binding is rejected on recovery rather than silently changing a running task. Historical smoke receipts using 8/20 requests remain historical evidence.

## Durable smoke entrypoints (AGT-111)

All scripts below are isolated verification fixtures. They never open a production user database, profile, workspace or credential store; generated state stays under `.test-artifact/`. Run them from `server/` with the repository Node 26.13.1 executable and `--import tsx`. Commands that call a real model require an authorized research environment passed with `--env-file`; `faux`, loopback and deterministic phases do not. Loopback fixtures need `NO_PROXY=127.0.0.1,localhost`.

| Entry | Command | Preconditions |
| --- | --- | --- |
| Approval recovery | `node --import tsx scripts/smoke-durable-approval.ts <start\|approve\|crash\|recover\|deny> <name> <real\|faux>` | Fresh `.test-artifact/server/durable-approval/<name>`; `DATABASE_URL=file:<dir>/application.sqlite`; `faux` exercises all phases, `real` only start/approve/deny and needs the research env. |
| Child approval recovery | `node --import tsx scripts/smoke-durable-child-approval.ts <phase> <name> <real\|faux>` | Same isolated database rule under `durable-child-approval`; `real` needs the configured llm/task/agentTask roles, `faux` uses in-process providers. |
| Governance | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-governance.ts` | Research env; registered read/list tools only. |
| Child delegation | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-child.ts` | Research env including the agentTask role. |
| Skill flows | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-skill.ts [scenario]` | Research env; isolated `MIRA_SKILLS_ROOT`/`MIRA_USER_SKILLS_ROOT` written by the fixture. |
| Pi MCP | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-pi-mcp.ts` | Research env; loopback HTTP and stdio MCP fixtures only. |
| Office DOCX/PDF | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-wenshu.ts <docx\|pdf>` | Research env plus the installed WenShu capability pack; native Office tooling. |
| Office PPTX/XLSX | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-wenshu-c.ts <pptx\|xlsx>` | Same as above for the presentation/spreadsheet pack. |
| Native vision | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-vision.ts` | Research env whose llm/agentTask model declares image input. |
| Direct session | `DATABASE_URL=file::memory: node --import tsx scripts/smoke-durable-main.ts <start\|resume> <unique-run-id>` | Research env; stable in-memory model binding, separate processes share one artifact directory. |
| Bundled backend | `node --env-file=<research-env> scripts/smoke-durable-bundled.cjs <resources-root> <new-empty-artifact-dir>` | Built package resources, packaged Node 26 runtime, empty fixture directory; no installed app or user data. |
| Driver lock | `node --import tsx scripts/smoke-durable-driver-lock.ts test <fresh-name>` | No model network or application database. |

The approval, child, governance, Skill, Pi MCP and Office candidate-entry scripts create a new Agent Run with `DEFAULT_NATIVE_EXECUTION` frozen into `runtimeInput.nativeExecution` and pass the same native configuration to the opener. Recovery reuses the persisted snapshot; an unsettled legacy Run without a supported native policy is not resumed. The isolated candidate uses 256 tool rounds for boundary verification, pending maintainer confirmation of the product default. The direct-session, vision, bundled and driver-lock fixtures exercise lower-level native Session primitives rather than the formal native candidate entry.
