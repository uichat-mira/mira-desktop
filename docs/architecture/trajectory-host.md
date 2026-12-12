---
status: active
owner: agent-runtime
last_verified: 2026-12-12
layer: raw-source
module: Agent
feature: Trajectory
doc_type: implementation-evidence
canonical: false
related:
  - trajectory-native-read-poc.md
  - ../TOOL_CURRENT_TRUTH.md
  - ../uchat.md
---

# DSK-042 · Trajectory Host interface

Work item [#642](https://github.com/uichat-mira/mira-desktop/issues/642). Base `7c5a79225a4d7c2f4cf4d03f10fa10629dd1a8b2` (DSK-041 accepted). This is the feature-branch implementation contract/evidence, not a shipped Workbench UI or an acceptance decision. Desktop local Host only. Pi owns execution; Mira owns safe projection; UChat/Workbench own presentation.

## Interfaces for DSK-043

Shared response types: `@ui-chat-mira/core/trajectory` (`packages/core/src/trajectory.ts`). Existing authenticated backend request adapter, normal success envelope, prefix-free Host routes (renderer development adds /api):

| GET path | Query | Response data |
| --- | --- | --- |
| /threads/:threadId/trajectory/runs | limit=20 (1–40), next (opaque run-list cursor) | TrajectoryRunPage |
| /threads/:threadId/trajectory/runs/:runId | conversationId=1, limit=20 (1–40), after (native creation ID) | TrajectoryPage |
| /threads/:threadId/trajectory/runs/:runId/rows/:rowId | conversationId (required) | TrajectoryDetail |
| /threads/:threadId/trajectory/runs/:runId/events | none | SSE TrajectorySignal |

JSON response schemas explicitly allow only the declared fields. Reads have Cache-Control no-store. Local JWT/authenticated owner; no paired or Cloud Remote Host scope. Unknown/mismatched/deleted thread, assistant message or Run is 404; native original source unavailable, absent or incompatible is 409 TRAJECTORY_UNAVAILABLE; invalid route/cursor inputs 400. A native driver closing between active lookup and read can fail the read; retry a new GET, never recover. No client-supplied file path, raw Entry, private context or authority changes.

### Paging and identity

- Run list uses existing application run records and matching assistant metadata; descending createdAt/id cursor. No new persisted index. A filtered empty page may have next.
- Root conversation ID is Pi ROOT_CONVERSATION_ID. Expand a child row by querying its conversationId. For that conversation, merge three bounded ascending native scan lanes (Entry, Task, directly owned Conversation) by the native shared numeric allocator ID. Each lane reads at most limit+1. The page advances over the selected raw IDs, including hidden bookkeeping, so an empty rows array with nextAfter is valid; continue until nextAfter is absent.
- Stable scoped IDs: model:entryId, generation:taskId, tool:taskId (same as Chat), receipt:entryId, child:conversationId. callId uses the existing Chat SHA256 identity. Child retains parentTaskId/parentConversationId; model rows link chatTextIds; tool rows link resultEntryId when native receipt exists. Recorded nativeTool remains available when the current registry no longer resolves the name.
- Entry/Task/Conversation IDs are creation order, not event timestamps. Generation and tool timing are task wall span including waits and approval; absent fields stay absent. Committed response usage and conversation reportedUsageTokens are provider/native reported counters only; zero/unknown is null, coverage reported_only. No billing, per-network-attempt latency or complete historical transition claims.
- Public committed root assistant text has a bounded preview; private Child report text, system/user/history entries and typed thinking are excluded. Result status reflects real receipt errors/uncertain diagnostics when recorded, not task terminal success alone. Nested task receipts that were not retained remain unavailable.

### Live update contract

The existing active chat Session supplies read access and observeCommits; no separate driver. SSE is a narrow invalidation stream, not an execution event replay/log. ready means observer attached; changed carries latest coalesced committed seq; closed means refresh once, then detach. Each signal carries threadId/runId/assistantMessageId/streamId. No raw commit objects. Coalesce outside native synchronous callback; bounded pending output (16 KiB threshold), release observation on disconnect. No model calls, polling loop, resume, cancel or driver close. No cross-process commit delivery assumed. A starting or ended session sends ready/closed; initial query may return unavailable while admission is pending. Clients must attach before fetching the first page, discard responses from old thread/Run/stream generations, refresh current visible pages/details on changed or closed, and reconnect/re-query on disconnect. Limit/identity checks are repeated on the Host; frontend selection and stale-response handling belongs to DSK-043.

### Original store guard

Reuse the writer's trusted storage root and user/run filename helper. Historical viewer opens the existing path with Node SQLite URI mode=rw (read/write, **no CREATE**), rejects a symbolic link or changed file identity, and checks SDK CURRENT_SQLITE_SCHEMA_VERSION and initialized metadata on the same connection before handing it to the official NodeSqliteDatabase + SqliteStorage.open + Harness.readOnly. This is the adopted native API, not a custom storage or SQL trajectory parser. It prevents accidental creation between lstat and open, does not run migrations on intentionally incompatible schema and does not acquire the driver lock. Actual reads are native scan/snapshot APIs; the SQL preflight reads only schema/allocator metadata. SDK normal initialization transaction/checkpoint/WAL physical operations remain possible. Reader closes only its own connection. App ownership and message binding checked before open and again after reads. Each conversation must connect to the root through recorded owner tasks and root submissionByRequest(runId); rejects fork/unrelated/absent identity. No arbitrary malicious local filesystem replacement immunity or concurrent external schema modification guarantee. Native files are currently retained after thread/message deletion; deleted bindings cannot be browsed.

### Disclosure boundary

Maintainer decision (2026-12-12): Trajectory is an inspection surface for the authenticated local owner. Preserve actual recorded model-facing tool arguments and text results, including rendered tool errors, independently of tool name/source. Do not add masking, field allowlists or sensitive-path restrictions. No separate raw runtime diagnostics, private system/model request context, typed thinking, tool details metadata or inline binary image data. Model-facing text is not a claim about raw upstream output; Pi may already have limited or transformed it before recording. The preview remains bounded to 4096 characters, with explicit truncated flag; non-text blocks are counted and explicitly indicated by omittedNonTextBlocks. States: available / non_text / not_recorded. Existing Chat public text projection stays unchanged; Trajectory adds no second redaction to it. This decision permits sensitive text that is actually present in the recorded tool payload to be visible to the authenticated local owner. It does not permit forwarding to remote clients, logging secrets, or expanding account/thread/message authorization. DSK-043 must render tool payloads as inert text, never execute them or insert raw HTML. Historical missing output cannot be reconstructed. Large native record decoding and long trace performance remain DSK-045.

## Verification

Mac arm64 Node 26.13.1, existing lock Pi Durable/Chord 1.8.0. All fixtures isolated in .test-artifact; deterministic models at external boundary, real Pi, SQLite, actual read tool and authenticated Fastify, no user history or paid provider.

- T1/T2 `trajectory-projection.test.ts`: exact synthetic credential-like arguments, nested fields, terminal/external tool payloads, recorded text/error preservation, explicit non-text omission, private detail/raw diagnostic exclusion, truncation, original missing and incompatible schema rejection. Local Node URI probe independently confirmed absent file cannot be created and existing file opens on original path.
- T2/T3 `trajectory.integration.test.ts` new trajectory HTTP test: two simultaneously active threads, Main and Child, successful and failed real read tools; page size 2, stable unique ordered IDs, parent linkage, details and identical reopened result, private thinking/Child report/other thread excluded; synthetic password-like text round-trips unmasked through the actual authenticated detail endpoint, and foreign detail access is denied. Real HTTP loopback SSE ready + abort while both drivers remain running; second observer sees closure; historical SSE closes without reexecuting. Missing auth, foreign account/thread, invalid child/row/limit, Direct and Cloud denied; deleted assistant binding denied with original file hash unchanged. Main 4 + Child 2 + other 1 deterministic provider requests at observation boundary, real read executions 3, no extras. Small fixture root 15 projected rows / 9 pages (including filtered bookkeeping), ~6.5 KB total JSON incl envelope; child 6 projected rows. Not a long-trace SLA.
- Related regression 12 files 173/173, includes Durable approval/recovery/budget/governance, ordinary/proxy chat, thread and remote auth routes. `pnpm check` exit 0; diff check clean. Reproduction from root:

```sh
NO_PROXY="127.0.0.1,localhost,${NO_PROXY:-}" no_proxy="127.0.0.1,localhost,${no_proxy:-}" \
  pnpm --filter @ui-chat-mira/server exec vitest run src/agent/durable-runtime \
  src/routes/proxy-provider/chat.routes.test.ts src/services/remote-device-auth.service.test.ts \
  src/routes/thread/threads.routes.test.ts
pnpm check
```

Local logs .test-artifact/dsk042-unmasked-regression.log, dsk042-unmasked-check.log (173/173 and check exit 0 after the disclosure correction). Revert feature PR to base `7c5a7922`; no migration or persisted state to revert. Not verified: Windows/Intel, packaged Electron, real paid provider, large-trace/lock contention stress, user DB, full cross-platform suite, inline image viewing or UI. No Mobile/Remote protocol, new ledger, DB schema, approval/resume behavior or model-call changes; no merge/closure/promotion authorized by work start alone.
