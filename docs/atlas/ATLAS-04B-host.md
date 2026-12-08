# ATLAS-04B.1-A — Backend host

Owning work item: #598; design: [knowledge workbench](design/README.md).

The Electron-owned Fastify backend opens one Atlas host at the existing app data root / atlas / atlas.sqlite after binding the server port. Startup explicitly uses provider:null until the dedicated configuration owner is wired.

- AtlasManager owns transactionally queued intents. AtlasHost.mutate wakes the existing runNextJob driver only after a successful mutation. One in-flight invocation per host; native mutex, Durable tasks and business receipts remain authoritative. No timer, persistent scheduler or second task state.
- Startup recovers existing work without creating another attempt. Stale/superseded intents are fenced by Atlas; other failures stop and surface a safe code. Explicit retry uses Manager.retryJob.
- User cancellation signals the active native task; graceful shutdown stops admission and waits for admitted operations. Abrupt process exit relies on native recovery, not cancellation or a replacement checkpoint.
- Rebind drains operations before opening the same database with the new provider; failed bind never reactivates the previous provider. Dedicated credential storage, consent/revocation fencing and connection testing belong to 04B.1-B; management HTTP routes to 04B.1-C.
- Access callbacks must not retain runtime handles. Independent MCP receives the same explicit database path.

## Evidence

Mac arm64 / Node 26.13.1: host tests 7/7, Atlas check 49/49 and SQLite smoke, Server typecheck. Full root check passed before final diagnostics and two additional host tests; final scoped checks passed. Isolated source Backend smoke: HTTP 200, Atlas tables and SIGTERM exit 0 with unique WebBridge socket. Initial HTTP probe failed; direct curl and corrected proxy-free repeat succeeded. No cloud model or real user documents were used. Full Electron experience, credential wiring, UI/MCP integration and product packaging are later work.

Commands:

    pnpm --filter @ui-chat-mira/server exec vitest run src/atlas/host.test.ts
    pnpm --filter @ui-chat-mira/server typecheck
    pnpm --filter @ui-chat-mira/atlas check

Test-only deterministic vectors are not semantic quality evidence.
