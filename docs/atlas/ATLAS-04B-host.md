# ATLAS-04B.1-A — Backend host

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
- A singleton sealed settings row in the existing Server SQLite uses authenticated AES-256-GCM with a dedicated AAD and explicit host SETTINGS_SECRET. Reject absent/short/default keys, corrupted or plaintext records. The production Electron host already supplies its persistent key; dev must explicitly provide a valid key. No JWT/default fallback; management-only remains available if settings fail.
- A persisted revoke or config change synchronously revokes the previous provider's abort signal before any asynchronous rebind. Existing requests may already have reached the provider; subsequent batches are fenced. A failed persistence operation is reported and does not acknowledge a new grant. Cached/old active generations remain stored but no new model request is allowed without a bound grant. Reauthorization drains existing queued intents; terminal failures still require explicit retry.
- Independent stdio MCP retains its own explicit environment/authorization contract; no Desktop credentials exported.

Evidence: Mac Node 26.13.1, real SQLite/Durable, both provider wire adapters with only the HTTP boundary stubbed. 8 model-config tests + 7 host tests passed. Final targeted typecheck passed; full root check passed before the final malformed-body redaction hardening, which was then covered by targeted tests/typecheck. Isolated source Backend twice started, authenticated via real local login, saved encrypted settings, refused unauthorized connection test (503), preserved grant across restart, and exited 0. Captured logs contained no test credential. No real paid cloud calls, actual Electron package, or user documents were used. No semantic retrieval-quality claim.
