---
status: historical
owner: Atlas
last_verified: 2026-12-17
layer: raw-source
module: Atlas
feature: AtlasHost
doc_type: implementation-report
canonical: false
related:
  - ../ATLAS_CURRENT_TRUTH.md
  - README.md
---

# ATLAS-04B.1-A — Backend host

> 历史实现与验证记录（交付时状态）；文中“当前/现有”均指该交付基线。当前产品事实见 [[ATLAS_CURRENT_TRUTH]]。

Owning work item: #598; design: [knowledge workbench](design/README.md).

The Electron-owned Fastify backend opens one Atlas host at the existing app data root / atlas / atlas.sqlite after binding the server port. Startup opens provider:null, then restores the dedicated encrypted model settings; only an explicitly authorized provider is bound.

- AtlasManager owns transactionally queued intents. AtlasHost.mutate wakes the existing runNextJob driver only after a successful mutation. One in-flight invocation per host; native mutex, Durable tasks and business receipts remain authoritative. No timer, persistent scheduler or second task state.
- Startup recovers existing work without creating another attempt. Stale/superseded intents are fenced by Atlas; other failures stop and surface a safe code. Explicit retry uses Manager.retryJob.
- User cancellation signals the active native task; graceful shutdown stops admission and waits for admitted operations. Abrupt process exit relies on native recovery, not cancellation or a replacement checkpoint.
- Rebind drains operations before opening the same database with the new provider; failed bind never reactivates the previous provider. Dedicated credential storage, consent/revocation fencing and connection testing are implemented below. Asset management HTTP routes remain in 04B.1-C.
- Access callbacks must not retain runtime handles. Independent MCP receives the same explicit database path.

## Evidence

Mac arm64 / Node 26.13.1: host tests 7/7, Atlas check 49/49 and SQLite smoke, Server typecheck. Full root check passed before final diagnostics and two additional host tests; final scoped checks passed. Isolated source Backend smoke: HTTP 200, Atlas tables and SIGTERM exit 0 with unique WebBridge socket. Initial HTTP probe failed; direct curl and corrected proxy-free repeat succeeded. No cloud model or real user documents were used. Full Electron experience, credential wiring, UI/MCP integration and product packaging are later work.

Commands:

    pnpm --filter @ui-chat-mira/server exec vitest run src/atlas/host.test.ts
    pnpm --filter @ui-chat-mira/server typecheck
    pnpm --filter @ui-chat-mira/atlas check

Test-only deterministic vectors are not semantic quality evidence.


## Dedicated model settings (04B.1-B)

- GET /atlas/model returns status, storageAvailable, changing, credential-free config metadata and the bound provider fingerprint.
- PUT /atlas/model accepts provider (cloudflare or openai-compatible), model, dimensions, endpoint (Cloudflare account ID or HTTPS base URL), credential and explicit allowCloudTextEgress boolean. Omitted credential retains the saved credential only for the same provider/endpoint; the endpoint change requires a new credential. Save persists the grant and binds the provider; an index target change requests the existing Manager rebuild. Same-target recovery does not manufacture another attempt.
- POST /atlas/model/test requires an active authorized provider and sends only fixed synthetic test text. It returns dimensions/fingerprint or a bounded error. No real document is used in the test.
- All routes require the existing fresh local-login authority; they are not part of the public or remote-device API. Errors and malformed JSON are sanitized; credentials are never returned. No model role, global env mutation, extra daemon or IPC.
- A singleton sealed settings row in the existing Server SQLite uses authenticated AES-256-GCM with a dedicated AAD and explicit host SETTINGS_SECRET. Reject absent/short/default keys, corrupted or plaintext records. The production Electron host already supplies its persistent key; Desktop development uses LANGUAGE_MODEL_SETTINGS_SECRET when SETTINGS_SECRET is absent. An explicit SETTINGS_SECRET always takes precedence, including validation failures. No decryption retries with another key. No JWT/default fallback; management-only remains available if settings fail.
- A persisted revoke or config change synchronously revokes the previous provider's abort signal before any asynchronous rebind. Existing requests may already have reached the provider; subsequent batches are fenced. A failed persistence operation is reported and does not acknowledge a new grant. Cached/old active generations remain stored but no new model request is allowed without a bound grant. Reauthorization drains existing queued intents; terminal failures still require explicit retry.
- Independent stdio MCP retains its own explicit environment/authorization contract; no Desktop credentials exported.

Evidence: Mac Node 26.13.1, real SQLite/Durable, both provider wire adapters with only the HTTP boundary stubbed. 8 model-config tests + 7 host tests passed. Final targeted typecheck passed; full root check passed before the final malformed-body redaction hardening, which was then covered by targeted tests/typecheck. Isolated source Backend twice started, authenticated via real local login, saved encrypted settings, refused unauthorized connection test (503), preserved grant across restart, and exited 0. Captured logs contained no test credential. No real paid cloud calls, actual Electron package, or user documents were used. No semantic retrieval-quality claim.

## Management HTTP bridge (04B.1-C)

`server/src/atlas/admin-service.ts` and `admin-routes.ts` expose the documented
management contract in [ATLAS-04B-management-api.md](ATLAS-04B-management-api.md):
collections including disabled/system uncategorized protection, lightweight
document lists with on-demand detail/version reads, user-provided MD/TXT and
paste/create imports with explicit identity/limits and per-item receipts,
atomic `expectedVersion` edits, Reader-delegated search/read, and lightweight
index status plus explicit rebuild/resume/cancel/retry. All routes reuse the
fresh local-login authority and sanitize errors/malformed bodies. The existing
Host, Manager, Reader, Durable driver and model settings were not semantically
changed; only `AtlasStore` status snapshots, Manager management helpers and the
miniature route registration in `server/src/index.ts` were added.

Evidence: real temporary SQLite plus Manager/Reader/Durable; test provider only
(no cloud calls, no real documents). New package management tests and five
server HTTP tests cover concurrent uncategorized imports, system protection,
non-empty deletion, no-model operation, partial import failures, atomic version
conflicts, disabled/deleted source isolation, same-database search/continuation
fencing, native/business index receipts, retry, auth rejection and secret-free
malformed bodies. See the final task report for exact commands and counts.


## Maintainer rectification — 04B.1-C

The candidate from OMP was retained. Provenance is stored in the Atlas
database schema v3 (documents and document_versions), preserving v2 identity,
source versions and active generation; unrecorded origins remain unknown.
Resume and cancel acknowledge admission/signaling only, with native/business
receipts as the source of truth. Explicit resume rejects missing provider;
cancel with no local active run returns false. No Durable semantics or MCP
wire contract changed. HTTP search bounds align with MCP, job error reasons
are fixed code-based messages, and the full diagnostic default on Manager
indexStatus remains compatible while the management polling route explicitly
opts out of integrity checks. Independent stdio same-DB verification uses
the production entry for no-model list/read, and the test-only launcher for
search with a deterministic provider. Actual packaged Electron experience
and cloud quality remain separate acceptance evidence.


## Atlas index worker

The host admits one native driver invocation at a time. Development loads
`index-worker.ts` using the pinned Node runtime. The server build emits
`atlas-index.cjs` beside `server.cjs`. Both use the same Manager, Pi Durable
storage, driver mutex and Atlas database. CLI and MCP entry points are unchanged.

The worker owns the indexing connection, chunking, vector cache, staging and
publication. Only cache misses cross the channel in bounded batches. The host
retains the authorized provider and performs network I/O. The worker receives
an explicit descriptor and an empty environment. Provider errors cross the
channel as failure codes. There is no automatic main-thread retry.

Cancellation aborts the host request and signals the native task. A shared
flag is checked before publication and inside the transaction before COMMIT.
An already committed receipt wins. Shutdown waits for worker exit. Unexpected
exit stops the driver and surfaces a failure. Explicit resume or subsequent
startup recovers unfinished work through Durable. A competing host database
write can return CONFLICT after a 50 ms SQLite busy timeout. This limit applies
only to the host connection, not the background writer.

### Isolated verification on pilot, 2026-12-17

- Atlas check passed (62 tests and SQLite smoke). Host, admin and model suites
  passed (26 tests), including worker termination and recovery, cancellation,
  competing writes, model switches and egress revocation. Root pnpm check passed.
- macOS arm64, staged Node 26.13.1 and built server. Used isolated local login,
  imported 52 synthetic documents before binding a model, stubbed fetch locally
  with constant four-dimensional vectors, and polled /health every 10 ms after
  each response until the index became visible. The 615,598 chunks included
  repeated paragraphs. In 21.21 s all 1,737 probes returned HTTP 200, p95
  0.80 ms and maximum 19.03 ms. A smaller 36,000-chunk run had 143 successful
  probes, p95 1.05 ms and maximum 2.06 ms. These measure responsiveness only.
  They do not establish model throughput, retrieval quality or chat latency.
- Roll back the server and worker together. This isolation change does not
  modify the DSK-048 schema or create a second task ledger.
