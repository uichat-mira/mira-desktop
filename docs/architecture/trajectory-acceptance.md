# DSK-045 · Trajectory integrated acceptance evidence

Work item [#645](https://github.com/uichat-mira/mira-desktop/issues/645). Integrated base dev `1b06696d8658ff3cfac689aae2254c019a00cccc`; #641–644 verified completed. Candidate is this report's feature commit. Current Organization policy revision 2026-09-16.2; current repository AGENTS.md and testing standard read. Mac arm64, Node 26.13.1, Electron 45.1.0, Pi Durable/Chord 1.8.0. Isolated worktree and disposable fixture users/files, loopback model boundary, no paid provider, no user database. No production state change or acceptance/merge authorization.

## Product and code changes

The only production change is the renderer observation hook: commit-triggered refresh coalesces over 500ms rather than 200ms. Initial ready, closure/final refresh, identity guards, bounded retries and hide/unmount cancellation unchanged. No change to native execution, Host, model, approval, recovery, storage, Workbench core, UChat core or browser/Mobile. Test-only changes: paired native/HTTP scale case, paired real Electron scale mode, explicit burst regression, actual owned Host restart trajectory evidence. The restart smoke's historical Child maxTokens expectation was stale: current AGT-099 model config leaves Child output limit user-controlled while task and Child sampling remain managed. Corrected assertion to expect explicitly imported 2048 for Child; existing vision and real approval/cancel assertions retained.

## Joint execution and isolation

| Evidence | Result |
| --- | --- |
| Integrated pre-change server and UI regression | 15 files 189/189; 53 files 352/352 |
| Final server regression (incl scale, browser tools/observation, model settings) | 19 files 247/247 |
| Final desktop regression (incl browser, files, chat, UChat, Workbench, Trajectory) | 60 files 390/390 |
| Final pnpm check | exit 0 |
| Electron Main, live/history direct navigation, reload, files | exit 0; 1 POST / 1 reattach / 2 model fixture requests; real read; history identical; file preview, tree, click, save-byte identity, context menu |
| Electron Child, original native delegate/Child/read | exit 0; child:16/tool:29, 1 POST / 1 reattach / 4 model requests; history identical; exact reverse focus |
| Electron concurrent threads | exit 0; A/B Durable + C ordinary overlap 3, 3 POSTs, 2 reattachments, A cancelled/B completed/C final; no cross-thread content |
| Actual independent Host process restart (not Electron UI) | exit 0; vision upload/role params; waiting edit tool:15 survives restart as original native record; same approval; approve 1→2 model calls, one edit; cancel 1→1, no file mutation, original edit uncertain; no observation re-execution |
| Native Host HTTP negative cases | actual Main failed read, Child, concurrent Run, SSE abort and closure, denied foreign/direct/cloud, deleted binding, absent original store rejects without recreation, unmasked recorded fixture data |
| 500ms burst test | 20 changes → one invalidation; terminal refresh immediate; unmount cancels retry |
| Electron 500ms scale | exit 0, actual live, page/detail, max/close, no hidden requests or extra execution |

The Main/Child/navigation/files/concurrency smoke was run on the exact integrated production base before changing the cadence. The final renderer scale run and final full regressions exercise the modified cadence. Native failure, approval, restart and authorization are actual Host/Pi/SQLite/HTTP, not claimed as full Electron UI click coverage of failure/approval. Prior deterministic renderer fault injection and actual Host SSE disconnect tests cover their respective layers; no real external network outage. Private typed thinking/system/model request contexts excluded; recorded tool arguments/text deliberately not additionally masked, per explicit #642 decision. No real credentials used.

## Paired Host scale

Same deterministic workload per Run: 48 real reads of a 17,151-byte fixture, 49 model requests, 194 visible rows, 5 bounded pages, 1,146,880-byte native DB each. Open arm attaches real loopback SSE and samples page/detail every six model requests while the driver runs; closed arm has zero live reads. Both then paginate all native records, directly seek first/middle/last tool IDs, read 4096-character explicitly truncated previews, reopen detail 12 more times; original DB hash remains unchanged. Rename isolated original file temporarily, verify 409 and no recreation, restore in finally. No additional model/tool calls. Initial standalone trial (concurrent machine load) 4859/5044ms closed/open; final regression trial below. Different baseline load and garbage collection prevent treating this as a universal SLA.

| Final trial | Closed | Observed |
| --- | ---: | ---: |
| Execution span ms | 267.9 | 313.8 |
| Live JSON requests | 0 | 17 |
| Live JSON bytes | 0 | 106946 |
| SSE bytes | 0 | 13839 |
| First history page ms | 5.56 | 3.38 |
| Largest page bytes | 9722 | 9724 |
| Selected detail bytes max | 4875 | 4875 |
| Sampled RSS before / peak / after MiB | 305.6 / 320.2 / 330.0 | 330.0 / 341.7 / 324.5 |

Memory is a sampled process measure without forced GC, in a shared Vitest process; not a leak proof. Raw first trial and final per-page/request/heap samples in logs.

## Actual Electron paired scale

Each arm uses 24 real reads (8,521-byte fixture), 25 native streaming model requests, 1 chat POST; identical workload with controlled 60ms response delay, no extra calls. Open arm attaches before releasing the first model response. Execution span is from release until observed terminal message (includes polling); second/third pair also records actual fixture last response span. Request counts and response body bytes measured at renderer transport; SSE connection counts included separately in raw logs (not included in JSON bytes). DOM sampled during execution; no forced GC.

| Trial | Closed ms | Open ms | Open live JSON requests | Open live JSON bytes | First screen ms | Page ms | Detail ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 200ms, closed first | 3684 | 7145 | 22 | 168278 | 536 | 201 | 81 |
| 200ms, open first | 2632 | 4326 | 17 | 120716 | 561 | 160 | 51 |
| 500ms, open first | 2315 | 2490 | 8 | 48615 | 359 | 80 | 58 |

The pre-change difference reproduced with reversed order (4275 vs 2552ms provider span in second trial). Current observer re-queries a native page on commit bursts. Bounded 500ms coalescing is a small measured mitigation, not a new scheduler or persisted cache. Final reversed-order trial 2400 vs 2200ms provider span; request traffic 17→8 and 120716→48615 bytes compared to the previous open-first sample; observed completion difference 175ms versus 1694ms. Machine load varied and samples are few, so do not attribute all improvement to the cadence or claim zero overhead. Retained the change because observed traffic falls and ready/terminal semantics are tested. Final open arm maximum 37 rendered rows, total DOM 299→1129→875, sampled JS heap ~117→136→136 MiB; closed arm DOM 309→883→883, heap ~137→166→151 MiB. After close no trace rows, no new trace requests/reconnects over 1200ms, independent execution unaffected. No indefinite memory-retention claim. Actual selected-tool/maximized screenshot inspected: dsk045-scale-44706255.png. Other actual snapshots: dsk044-navigation-c8ffdfb8.png (Main), dsk044-navigation-1fe29f7c.png (Child), dsk040-three-active-c0c83825.png (concurrency), g08b-workspace-files-c8ffdfb8.png.

## Unfinished evidence / review decision

- The inherited `--chujie-observe --browser-workbench` smoke failed before browser opening at obsolete full thread title; its model fixture is Planner-specific. Independent `--browser-workbench` failed at old Browser entry; temporary test-only locator corrected to current Reach. Actual native fixture navigation/title and address focus/escape then passed, but the next old standalone Extensions control is now consolidated in the existing overflow menu (confirmed BrowserChrome and component test). Reverted the temporary selector modification, no browser source or test-script change committed. 19/60-suite browser-related tests pass; cannot certify full current native Chujie end-to-end smoke. This is a real remaining verification gap, not a diagnosed new Trajectory defect. Do not reintroduce old Planner/browser UI to satisfy it.
- Actual approval/restart and failed read tested via owned Host; full renderer approve/deny/failed-read interaction not separately smoke-tested. Actual Electron reattach/cancel tested; cross-account and original store guards at authenticated Host. Paid provider, Windows/Intel/packaged, real-user historic stores, adversarial local filesystem substitution and sustained multi-thousand-row/long-duration memory stress not tested. No production or test environment promotion. Project intake query returned no item; no invented second management field.
- This report requests maintainer review of the bounded-refresh correction and evidence; **not full SMOKE-06 acceptance or work item closure**. #645 remains open, outstanding gaps explicit.

## Reproduction / logs

```sh
export NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}"
pnpm --filter @ui-chat-mira/server exec vitest run src/agent/durable-runtime src/routes/proxy-provider/chat.routes.test.ts src/services/remote-device-auth.service.test.ts src/routes/thread/threads.routes.test.ts src/tools/core/permissions.test.ts src/tools/core/tool-risk.test.ts src/harness/file-mutation-approval.test.ts src/services/chujie-observation.service.test.ts src/tools/native/browser-tools.test.ts src/tools/native/browser-attached.tool.test.ts src/services/provider-settings.service.test.ts
pnpm --filter @ui-chat-mira/desktop exec vitest run src/features/trajectory src/app/workbench src/features/chat src/shared/uchat src/features/workspace-files src/features/browser
pnpm check
pnpm smoke:electron:chat:mac --durable-fixture --trajectory --trajectory-navigation --workspace-files
pnpm smoke:electron:chat:mac --durable-fixture --durable-child --trajectory-navigation
pnpm smoke:electron:chat:mac --durable-fixture --thread-concurrency
pnpm smoke:electron:chat:mac --durable-restart
pnpm smoke:electron:chat:mac --durable-fixture --trajectory-scale --trajectory-scale-open-first
```

All logs/screenshots are local to .test-artifact/ (not committed): dsk045-{server,ui,check,scale,final-server,final-ui,final-check,cadence}.log; dsk045-electron-{main,child,parallel,restart,restart-r2,restart-r3,scale,scale-r2,scale-500ms,browser}.log; dsk045-browser-workbench{,-r2}.log. First two restart failures kept: old managed maxTokens expectation and newly authored wrong waiting-status assertion, corrected to actual approval_wait (not a production defect); final owned Host restart pass. Before-cadence performance reruns done on integrated base with test instrumentation only. Exact production base verified by git before work; final test source changes plus one renderer constant. Rollback: revert candidate feature PR, no data migration.


## Code hygiene follow-up (maintainer-approved, after 75d4d3ae)

Scope is strictly behavior-preserving local cleanup, not permission or runtime governance. Run identity lookup selects only binding columns and the existing runtimeInputJson; it avoids decoding unrelated Run payloads while retaining exactly the old parse semantics, durableCandidate truthiness, thread/message checks and validation timing. Native tool detail shares already-read call/receipt records inside the same transaction, with no cross-request cache. Trajectory and log streams reuse the unchanged SSE frame parser; identity comparison is shared inside the feature. Unused findToolCall export removed. Active Run status consolidation intentionally deferred rather than touching unrelated runtime semantics. No schema, dependency, protocol, authorization, approval, execution, redaction or old-engine compatibility changes.

Moved the three original trajectory integration cases verbatim into trajectory.integration.test.ts and reused the existing native fixture lifecycle via durable-test-fixture.ts. Delegation file reduced from 1952 to 1462 lines; no test case removed or assertion loosened. The initial split exposed an existing import cycle during auth initialization; fixed test module import order only. An initial typecheck identified the fixture's argument type; now uses the actual fauxToolCall parameter type. Final full regression: server 20 files 247/247, desktop 61 files 392/392 (includes log-stream tests), pnpm check exit 0. Actual native paired scale retained 49 requests/48 reads/194 rows per arm; no extra execution. Real Mac Electron Main live/history navigation, reattach, original tool details, thread isolation and close without cancel passed again with one POST, one reattach and two model fixture requests. Real Electron Child smoke also passed, exact tool:29 in child:16, one POST, one reattach, four fixture model requests, zero extra navigation calls/posts, history identical. Logs .test-artifact/dsk045-hygiene-{targeted,isolated,server,ui,check-final,electron,child}.log. Earlier acceptance limits remain. No merge, closure or promotion.

## Post-#651 maintainer pre-acceptance (2026-12-14)

Maintainer explicitly requested engineering acceptance before their own product acceptance. Exact tested production candidate e9db0f60a1aad616d7e077f3e08460124408f9e0, dev base 2f326ba9, existing sole branch feat/uchat-finalization. Mac arm64 / Electron 45.1.0 / Node 26.13.1, real Host/Pi/SQLite/tools and isolated deterministic loopback model. No paid provider, live user data, production change, new branch, merge or closure. No product code changed in this follow-up.

- Full related server 20 files 249/249; desktop 60 files 403/403. Root pnpm check previously passed on the identical production candidate during UChat finalization; not rerun for this documentation and executable smoke-only delta. Commands are the reproduction commands above (direct node scripts/smoke-electron-chat.mjs with the same flags and loopback NO_PROXY).
- Main trajectory live/history and files: final exit 0, exact tool:15 in conversation 1, one chat POST, one subscription, two model requests, no additional model/POST from navigation, close without cancel, switch isolation, terminal parts equal on reload. Real SVG preview, tree, file byte copy and context menu passed.
- Child final exit 0, exact child:16/tool:29 with native ownership, order tool:15/child:16/tool:29, four model requests, one POST/one subscription, exact reverse focus, history identical. Narrow viewport activity width/scroll 342/342. First Main/Child scripts failed on newly collapsed process; test updated to operate the existing real disclosure controls and assert retained hidden nodes rather than unmounted nodes. Child second run still failed because terminal persistence preceded renderer settlement; final script waits for actual completed header and verifies it is collapsed before expanding. No force click or loosened identity/visibility assertions, no production change. Main r2 and Child r3 logs preserve the actual passes.
- Real Electron three concurrent streams: A/B Durable and C ordinary, three POSTs, two reattachments, A cancelled independently, B completed, C final; no cross-thread text. Actual Host restart: original approval and trajectory tool:15 preserved; approval 1->2 model requests, one edit, completion; cancel 1->1, cancelled with uncertain edit receipt, no new edit. Vision loopback wire/role parameters passed; this is not paid-provider vision verification.
- Native scale/integration, authorization, failed read, missing/deleted store, redaction and approval covered by the current server regression. Actual renderer approval/failure-specific interactions are still not separately covered; the current run verified these at Host level, not as Electron UI button tests.
- Paired actual Electron scale, identical 24 reads of 8,521-byte fixture and 25 model requests per arm, no extra execution:

| Order | Closed elapsed | Open elapsed | Open JSON requests/bytes during execution | Open first screen/page/detail |
| --- | ---: | ---: | ---: | ---: |
| open first | 2727ms | 4070ms | 10 / 65808 | 661 / 148 / 63ms |
| closed first | 3569ms | 3230ms | 9 / 57226 | 545 / 135 / 57ms |

Each open arm max 37 visible rows, close leaves zero rows and no additional trace JSON/SSE over 1200ms. Closed arms zero trace requests. Open-first JS heap before/peak/after 123331495/145409178/128916766 bytes; closed-first open arm 220265433/239248755/85204536. Reversed order changes the sign of wall-time difference, so no reproducible directional slowdown established; do not claim zero overhead, stable SLA or long-duration memory-leak proof. No additional optimization justified by these two noisy samples. Screenshot inspected: dsk044-navigation-3525aff2.png and dsk045-scale-ab89b76b.png (actual native Child result, page/detail; bounded preview).
- Logs .test-artifact/dsk045-final/{main,child,main-r2,child-r2,child-r3,parallel,restart,scale,scale-r2,server,ui}.log. Existing UChat finalization fault injection verifies initial live subscription failure and retry on this same production SHA. All isolated runners completed.
- Engineering pre-acceptance: core Mac functionality and bounded observation pass, conditional overall. Outstanding: full current Chujie Electron smoke, dedicated renderer approval/failure interaction, external network outage, Windows/Intel/packaged and sustained multi-thousand-row/long-duration stress not retested; no unconditional performance/SMOKE-06 certification. User product acceptance remains pending; do not close #645. Main Mac live worktree is untouched. Test-only correction can be reverted independently of the production candidate.
