# AGT-079 — Durable Main persistent approval candidate

Contract: #561; base c0f77d351e9ce2b51593bf0225d92c2f9e88dae8 (AGT-078).
Organization policy revision 2026-09-16.2. Explicit candidate only; no HTTP, default engine, legacy approval, Child or Skill cutover.

## Ownership and security

Durable owns the submission, ToolTask lifecycle, frozen invocation memo, native waiting Signal and persisted results. Mira remains the authority for run owner/lease, scope, freeze, risk policy, permission and invocation Evidence. The existing AgentRun supplies canonical request identity; it is not a parallel scheduler or approval checkpoint. Candidate opens require an owned running run and no legacy checkpoint or approved invocation. AGT-092.2: resume intersects the persisted initial authorization scope and definition/config fingerprints with the current eligible view, installs the clamped projection and restores the original submission. Pi owns persisted modelTools and previously loaded schemas; no scan of metadata-only disclosure receipts. The new scope version rejects old active candidate manifests rather than migrating them. AGT-092.3 binds Chujie capability fingerprints and frozen approvals to the authenticated local Profile. The existing local authority is held for the complete native driver lifetime, not the SSE subscription; a captured in-memory binding re-enters the same scope across native scheduler callbacks for Main/Child. Start/recover preflight checks the current live Workbench and local account/Thread. Approval of a browser mutation requires a fresh local credential for the same Profile and a new metadata-only preflight; neither bearer nor live lease is persisted. Remote routes cannot grant this binding. Revocation and driver closure invalidate the binding; dispatched actions with uncertain outcome are non-retryable terminal failures. Existing Electron host/Tab/handoff and approval mode remain authoritative. There is no public raw Signal or approval API.

The native ToolTask memo binds owner/account, thread/run, conversation/task, native call, frozen Mira invocation ID, canonical argument fingerprint, registered definition and workspace. The authenticated internal caller's actor and exact request identity must match a live sleeping task; validation and Signal admission share a native transaction. Recheck policy/registration/readiness/run ownership before executing; approval material only enters the existing invocation chain locally and is cleared afterwards. Same-argument calls have distinct task and approval IDs. Cancellation and denial do not authorize execution.

A per-Session separate SQLite driver-lock file holds an OS-backed write transaction while the driver owns the Session. It contains no execution state, is not unlinked and is released on process death. Scope is cooperating local processes sharing the same canonical storage directory; no distributed lock claim. Native unsafe replay prevents automatic re-execution after committed intent and an interruption. The candidate reports the observed interrupted call as uncertain/blocked, preserving native identity, and requires reconciliation before retry. This does not establish exactly-once for external systems; tool-specific idempotency is still required for safe replay. Multiple consecutive crashes reaching upstream restart_limit (where hooks may be skipped) and broader recovery scheduling/evidence projection are explicit review targets, not covered by the single crash fixture.

## Evidence (Mac arm64, Node 26.13.1)

- Final T2: 64/64, 10 files, exit 0. Includes exact owner/identity, wrong fingerprint, duplicate Signal, independent same-input calls, denial/cancellation/revocation, reopen and existing native-loop/lease/checkpoint regressions.
- pnpm check: exit 0 (107.18s). The subsequent change before the final T2/T3 run only corrected the owner-identity error message and trailing whitespace.
- Final T3 real model: deepseek-v4.1-flash, run 178e06c0-6ef1-4981-b747-aaa97eefb25c, conversation 1, submission 10, task 14. PID 18545 exits with effect count 0, PID 18559 reopens and approves the exact call, effect count 1, Evidence and answer match. Native 1763 tokens. Both exit 0. Fixture real-final-1796611088; logs final-real-start.log and final-real-approve.log.
- Final T3 crash: deterministic provider transport, actual edit tool, native SQLite, run c2e4fd3f-e495-4e66-b53d-7c8fe7e13e9a, submission 10, task 14. Start 0; approved real file effect followed by SIGKILL 137 before native tool result submission; recovery PID 18594 exits 0, effect count exactly 1, status blocked, result details uncertain. Fixture crash-final-1796611114; logs final-crash-start.log, final-crash-kill.log, final-crash-recover.log.
- Driver mutex: PID 18607 holder and 18604 contender; concurrent open rejected while holder alive; SIGKILL then reopen passes, exit 0. final-driver-lock.log.
- Initial test harness failures retained: wrong fixture directory; lock fixture exited prematurely because an unresolved promise alone does not keep Node alive; obsolete error-message assertion after identity rejection moved earlier. Corrected fixtures and reruns above. No checks disabled.

Logs live in .test-artifact/agt-079/ and disposable fixtures in .test-artifact/server/durable-approval/. No credentials or fixture databases committed. No installed-app/Windows/Intel or distributed filesystem verification claimed.

## Reproduce

From the worktree root:

```sh
pnpm check
pnpm --dir server exec vitest run src/agent/durable-runtime src/agent/native-loop src/agent/__tests__/runtime-checkpoint.test.ts src/agent/__tests__/run-control.test.ts
```

Use the repository's exact Node 26 binary (resolve its absolute path from the root before entering server). For each fresh run name, create the absolute .test-artifact/server/durable-approval/<name> directory, set DATABASE_URL to file:<absolute-directory>/application.sqlite, and from server run:
- Real: node --env-file=<authorized-research-env> --import tsx scripts/smoke-durable-approval.ts start <name> real, then approve <name> real in a new process.
- Crash: node --import tsx scripts/smoke-durable-approval.ts start <name> faux, then crash <name> faux (expected exit 137 on Mac), then recover <name> faux in separate processes.
- Lock: node --import tsx scripts/smoke-durable-driver-lock.ts test <fresh-name>.
