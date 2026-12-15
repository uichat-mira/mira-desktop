# Trajectory Workbench (DSK-043 / DSK-044 / DSK-046)

The desktop Trajectory is a read-only thread-owned Workbench surface, based on the accepted Host contract in [trajectory-host.md](trajectory-host.md). Reference interaction: DSH's dense event list and selected-event inspector, adapted to Mira tokens. No new driver, execution ledger, backend API or Chat protocol.

## Implementation boundaries

- Registration: `features/trajectory/TrajectorySurface.tsx` contributes one instance per Workbench session; recovery stores only the surface identity (null checkpoint), not tool results. The existing Workbench owns tabs, close, width and maximize. Inactive/hidden surfaces unmount the reader. Only the Electron desktop registers the entry.
- `api.ts` uses the existing authenticated request/runtime adapter; it validates thread/run/message identities, conversation/row IDs and advancing page cursors. The SSE observer validates stream identity and rejects unexpected closure. It sends no mutation.
- `useTrajectory.ts` owns abortable single-flight Run/detail reads and coalesced invalidation; `useTrajectoryPages.ts` owns continuous native event reads. Revisions refresh existing reads; changing the scope or hiding cancels the reader. Unexpected disconnect or normal closure while the selected Run is still nonterminal permits three bounded retries (1/2/4s), only while visible; a committed change replenishes the retry allowance. This accounts for the Host returning ready/closed before native admission finishes. A terminal Run refreshes once on normal closure, with no background polling. Transitions between nonterminal and terminal Run status cancel obsolete observations. After retry exhaustion the disconnected state remains explicit and manual refresh is available. Observation never resumes or cancels execution.
- `TrajectoryView.tsx` renders a continuous virtualized event list (native requests remain bounded to 40 records), native Child navigation and lazily fetched tool text. Empty filtered native windows preserve the cursor. Container queries switch between a narrow inspector/list and wide split view; no new window state. Tool content uses inert text, no masking, no raw HTML. Missing/non-text/truncated content is explicit; the detail is a 4096-character preview, not full native Entry. No sensitive result persisted in localStorage. Model usage is reported-only; task wall time includes waits. The event list has no page navigation or page overview; see the DSK-046 section below for cursor and virtualization behavior. No invented TTFT, throughput, raw context injection or model reasoning.
- Chat/Trajectory navigation is described in the DSK-044 section below; full long-trace/platform validation belongs to #645.

## Historical verification (DSK-043)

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

At DSK-043, Windows/Intel/packaged builds and paid providers were not verified. Native Child rendering was exercised at component boundary; that Electron smoke was Main-only. Long-history performance and forced network failure/reconnection were not covered by that smoke. Direct Chat-to-row navigation and actual native Child UI are covered by the later DSK-044 evidence below. The inspector resets when hidden/reopened; surface identity survives, not transient selection or result data. No server, execution or persistence changes; rollback by reverting the feature PR.


## Admission lifecycle review correction

The original head 6ff7477e treated a successful ready/closed observation as final even when Host admission was incomplete. A deterministic component regression reproduced the missing second connection. The correction is local to the renderer observation hook: active status uses the existing bounded reconnect policy on normal closure, committed changes replenish retries, terminal status cancels obsolete observation and reads final history. Hidden/closed surfaces still release all timers and readers. Three new tests verify the admission gate, later committed tool update, history/hidden cleanup, retry exhaustion and terminal transition. A first corrective test run revealed a fixture counting reads instead of representing admission; the fixture now holds an explicit admission gate (assertions preserved). The corrected run passed 52 files / 348 tests across trajectory, workbench, workspace files, chat and UChat; root pnpm check exit 0. Real Electron + actual Host/Pi/SQLite fixture smoke passed again (one POST, one reattach, two model calls, real read, zero extra calls; history identical). The deliberate early closure is reproduced at the renderer API boundary, not injected into the real Electron smoke. Logs: .test-artifact/dsk043-admission-before.log, dsk043-admission-regression.log, dsk043-admission-check.log, dsk043-admission-electron.log. If admission remains unavailable after the three retries, explicit disconnect and manual refresh remain available; not an unbounded background poll. No server, execution, persistence or shared protocol change.


## Chat / Trajectory navigation (DSK-044)

Base dev 52fae6fc4303f4580e38281ee3d5e440e822e39b. Navigation belongs to the visible ChatWorkspace, with no second ledger, global runtime state, new Host route, or persisted navigation/checkpoint data. The optional UChat activity action slot keeps the shared renderer independent of Workbench and its API. The application navigation provider owns transient focus/target intents and checks the current thread/session and actual assistant message binding on each action. The feature is available only when Trajectory is registered.

- Chat → Trajectory: derive the exact native tool/child identity and Run binding from the current message. Reuse the existing single thread-owned Surface and query the existing native page from the target creation ID minus one. Match the target's row/task/conversation/call identity; missing or mismatched rows are explicit, never substitute a same-name tool. A direct jump does not enumerate prior runs or pages before locating the target. DSK-046 supersedes the located-page label and return-to-beginning control with continuous browsing; earlier native windows are loaded only on browsing back toward the beginning. Tool detail opens on recorded content. Browsing the run list is a separate deliberate action.
- Trajectory → Chat: revalidate the thread, Run and owning response. Tool/receipt and Child rows map only by canonical IDs and recorded ownership; model rows may map to a matching committed text block. When no matching activity/text exists, the action explicitly identifies the owning response instead. If the response is absent, do not navigate. Reveal Chat by hiding the auxiliary group (including from maximized state), retaining the Workbench tab. The UChat focus intent opens the existing collapsed group/ancestor activity, scrolls within the current message and focuses the exact rendered element. It never resumes execution.
- Switching thread, hiding/closing the surface or deleting the owning message invalidates the relevant transient view. Existing abortable readers and response identity checks remain in use. No changes to Host routes, core UChat runtime, persistence, approvals, Mobile, Remote Host, browser/files capabilities or existing content disclosure. Tool payloads remain inert and unmasked.

### DSK-044 verification

Mac arm64, Node 26.13.1, Electron 45.1.0, native Pi Durable/Chord 1.8.0, isolated worktree and loopback deterministic model fixtures. The four new navigation tests cover same tool IDs across Run/thread, Child identity and old-run direct page cursor, folding/reverse focus, late response abortion, missing target, deleted message and exact native text/receipt mapping. The initial component run failed an argument equality assertion because the expected fixture omitted the actual Run status; the corrected assertion includes status and preserves the identity checks. Focused component/API suite 5 files 46/46; full related regression 53 files 352/352; root pnpm check exit 0, diff check clean.

Actual Electron + authenticated local Host + Pi/SQLite, real read tool:

- Main: live Chat → exact tool:15 → Chat, reopen same tab, thread switch and reload/reattach, then historical Chat → exact row → maximize → reverse focus, reopen and close. One chat POST, one subscription, two fixture model calls; zero extra calls/posts from navigation. History identical.
- Child: original native delegate tool:15 / child:16 / read tool:29; history reload, collapse and expand existing activity, inspect Child conversation 16 and exact tool:29, maximize and reverse focus, reopen and close. One chat POST, one subscription, four fixture model calls, real read, zero navigation calls/posts; narrow group scroll width matched client width (342px); history identical. Multi-run and cross-thread late-response cases are covered at component boundary rather than all in real Electron; forced network outage was not exercised. No paid provider, Windows/Intel, packaged build or long-trace stress claimed; retain joint verification in #645.

Reproduction from root:

```sh
pnpm --filter @ui-chat-mira/desktop exec vitest run src/features/trajectory src/app/workbench src/features/chat src/shared/uchat src/features/workspace-files
pnpm check
NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}" pnpm smoke:electron:chat:mac --durable-fixture --trajectory --trajectory-navigation
NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}" pnpm smoke:electron:chat:mac --durable-fixture --durable-child --trajectory-navigation
```

Logs: .test-artifact/dsk044-{first,second,regression,check,electron,child-electron}.log. Screenshots: dsk044-navigation-6bc8f534.png (Main), dsk044-navigation-b66589a2.png (Child). Electron dependency distribution reused from existing local same-version installation; no source dependency modification. Rollback: revert DSK-044 feature PR, with no DB migration or persistent intent to undo.


## DSK-046 continuous event browsing

- The event list uses react-virtuoso (dynamic row measurement, stable native row keys and built-in tail following). No event-page buttons or all-row miniature timeline. The separate Run selector retains its existing historical Run-list cursor. Loaded event count denotes only records retrieved, not a fabricated total.
- `useTrajectoryPages.ts` owns the visible conversation's serial cursor reader. Each request preserves the Host's 40-native-record limit; empty filtered windows advance using native nextAfter. An explicit target opens directly at order - 1, validates the full existing native identity, and can browse earlier by reading the prefix with the existing forward cursor, merging without overlap. Virtuoso's firstItemIndex preserves the anchor when earlier records are prepended. The prefix read is sequential, so a very late direct target may take longer to browse back from; no new reverse Host API.
- Commit invalidation remains coalesced at 500ms. Live reads refresh the tail and windows with unsettled native tasks; terminal reads refresh loaded windows. A single in-flight reader deduplicates boundary signals; unmount aborts reads and observation. Tool detail remains independently lazy and inert. No new execution, authority, persistence, approval or recovery path.
- Actual Mac Electron/Host/Pi/SQLite scale fixture (24 real Read executions and 25 deterministic provider requests in each arm): 98 projected records loaded; 21 mounted when returning to the beginning, peak 24 mounted during observation. Live follow/reader-detach/resume reproduced: viewport bottom gap 0, scrollTop 120 and receipt:16 offset -9 px remained unchanged through new commits, then returned to bottom gap 0. Hidden arm had 0 trajectory JSON/SSE reads, closed visible arm did not issue further requests. These are isolated fixture results, not paid-model latency or production throughput claims.
- Reproduce with `node scripts/smoke-electron-chat.mjs --durable-fixture --trajectory-scale --trajectory-scale-open-first --trajectory-scroll-anchor` (loopback NO_PROXY). Logs: `.test-artifact/dsk-046/trajectory-{scale,anchor,tests-r3}.log`. Final targeted Trajectory and UChat regression: 63/63; root pnpm check exit 0 before unused translation cleanup. Real Child navigation smoke rerun after freezing renderer source: tool:29 in child:16, one chat POST, one subscription, four fixture model requests, zero extra model calls/POSTs from navigation, history identical. The first Child run was invalidated by concurrent Vite HMR while obsolete translations were removed; the clean rerun passed. Logs: trajectory-final-regression.log, trajectory-check.log, trajectory-child-r2.log. Maintainer visual acceptance, real provider and Windows remain separate.
