# Trajectory Workbench (DSK-043)

The desktop Trajectory is a read-only thread-owned Workbench surface, based on the accepted Host contract in [trajectory-host.md](trajectory-host.md). Reference interaction: DSH's dense event list and selected-event inspector, adapted to Mira tokens. No new driver, execution ledger, backend API or Chat protocol.

## Implementation boundaries

- Registration: `features/trajectory/TrajectorySurface.tsx` contributes one instance per Workbench session; recovery stores only the surface identity (null checkpoint), not tool results. The existing Workbench owns tabs, close, width and maximize. Inactive/hidden surfaces unmount the reader. Only the Electron desktop registers the entry.
- `api.ts` uses the existing authenticated request/runtime adapter; it validates thread/run/message identities, conversation/row IDs and advancing page cursors. The SSE observer validates stream identity and rejects unexpected closure. It sends no mutation.
- `useTrajectory.ts` owns abortable single-flight reads and coalesced invalidation. Revisions refresh existing reads; changing the scope or hiding cancels the reader. Unexpected disconnect or normal closure while the selected Run is still nonterminal permits three bounded retries (1/2/4s), only while visible; a committed change replenishes the retry allowance. This accounts for the Host returning ready/closed before native admission finishes. A terminal Run refreshes once on normal closure, with no background polling. Transitions between nonterminal and terminal Run status cancel obsolete observations. After retry exhaustion the disconnected state remains explicit and manual refresh is available. Observation never resumes or cancels execution.
- `TrajectoryView.tsx` renders bounded pages (40 native records requested), native child navigation and lazily fetched tool text. Empty filtered pages preserve the cursor. Container queries switch between a narrow inspector/list and wide split view; no new window state. Tool content uses inert text, no masking, no raw HTML. Missing/non-text/truncated content is explicit; the detail is a 4096-character preview, not full native Entry. No sensitive result persisted in localStorage. Model usage is reported-only; task wall time includes waits. The overview marks only the current page, not a complete timeline. No invented TTFT, throughput, raw context injection or model reasoning.
- Chat's existing activity rows are unchanged; cross-surface Chat positioning belongs to #644, full long-trace/platform validation belongs to #645.

## Verification

Mac arm64, Node 26.13.1, Electron 45.1.0, Pi Durable/Chord 1.8.0, base dev a9018982. Isolated worktree and disposable fixture storage.

- UI regression: 50 files, 338/338 (trajectory, workbench, chat and UChat). After the final row preview adjustment, targeted trajectory/workbench/files regression: 12 files, 66/66. The six new tests cover same-thread singleton, hidden/closed abort, late responses, Child/empty page navigation, inert unmasked payloads and authenticated scoped SSE framing/identity/EOF.
- Root `pnpm check` exit 0. Diff check clean.
- Real Electron + actual local Host + native Pi/SQLite + loopback model boundary: `pnpm smoke:electron:chat:mac --durable-fixture --trajectory` with test-process loopback NO_PROXY. Passed live model generation observation, real new read event, closing without cancelling, switching threads, reload/reattach, completed history read, maximize/restore, empty other thread, re-open/close. Exactly one chat POST, one reattach, two fixture model calls, real tool read; browsing added zero model calls.
- Local logs: .test-artifact/dsk043-regression.log, dsk043-final-targeted.log, dsk043-check.log, dsk043-live-electron-r2.log. Screenshots: dsk043-live-989dae43.png, dsk043-narrow-989dae43.png, dsk043-wide-989dae43.png. Actual UI exercised; visual acceptance remains the maintainer's decision.
- Earlier smoke preparation failed because the offline worktree lacked Electron binaries; restored the existing same-version local dependency distribution (not committed). First live smoke observed the native tool, then hit an existing reload/reattach timing assertion; the test-only model gate now waits for actual reattachment before finishing, preserving the assertion. Final rerun exit 0.

Reproduce from root:

```sh
pnpm --filter @ui-chat-mira/desktop exec vitest run src/features/trajectory src/app/workbench src/features/chat src/shared/uchat
pnpm --filter @ui-chat-mira/desktop exec vitest run src/features/trajectory src/features/workspace-files src/app/workbench
pnpm check
NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}" pnpm smoke:electron:chat:mac --durable-fixture --trajectory
```

Not verified on Windows/Intel/packaged builds or paid real provider. Actual native Child rendering exercised at component boundary with typed fixtures; the real Electron smoke is Main-only. Long-history performance, forced network failure/reconnection in Electron, and direct Chat-to-row navigation remain to verify. The inspector resets when hidden/reopened; surface identity survives, not transient selection or result data. No server, execution or persistence changes; rollback by reverting the feature PR.


## Admission lifecycle review correction

The original head 6ff7477e treated a successful ready/closed observation as final even when Host admission was incomplete. A deterministic component regression reproduced the missing second connection. The correction is local to the renderer observation hook: active status uses the existing bounded reconnect policy on normal closure, committed changes replenish retries, terminal status cancels obsolete observation and reads final history. Hidden/closed surfaces still release all timers and readers. Three new tests verify the admission gate, later committed tool update, history/hidden cleanup, retry exhaustion and terminal transition. A first corrective test run revealed a fixture counting reads instead of representing admission; the fixture now holds an explicit admission gate (assertions preserved). The corrected run passed 52 files / 348 tests across trajectory, workbench, workspace files, chat and UChat; root pnpm check exit 0. Real Electron + actual Host/Pi/SQLite fixture smoke passed again (one POST, one reattach, two model calls, real read, zero extra calls; history identical). The deliberate early closure is reproduced at the renderer API boundary, not injected into the real Electron smoke. Logs: .test-artifact/dsk043-admission-before.log, dsk043-admission-regression.log, dsk043-admission-check.log, dsk043-admission-electron.log. If admission remains unavailable after the three retries, explicit disconnect and manual refresh remain available; not an unbounded background poll. No server, execution, persistence or shared protocol change.
