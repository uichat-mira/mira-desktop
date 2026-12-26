---
status: historical
owner: Atlas
last_verified: 2026-12-17
layer: raw-source
module: Atlas
feature: AtlasManagementAPI
doc_type: implementation-report
canonical: false
related:
  - ../ATLAS_CURRENT_TRUTH.md
  - README.md
---

# ATLAS-04B.1-C — Management HTTP API

> 历史实现记录（04B.1-C 交付时状态）。后续 04B.2 与 DSK-047 已交付 `/atlas` 工作台、独立 stdio MCP 与游标分页；当前产品事实见 [[ATLAS_CURRENT_TRUTH]]。

Owning work item: #598. This document is the direct consumption contract for
04B.2. Routes live in the Electron-owned Fastify backend and never include the
development Vite `/api` prefix. All responses use the server-wide envelope:

```json
{ "success": true, "data": {}, "timestamp": "ISO-8601" }
{ "success": false, "message": "safe text", "code": "ATLAS_CODE", "timestamp": "ISO-8601" }
```

## Authentication and errors

Every route requires `Authorization: Bearer <fresh local Mira login token>`
(`verifyLocalBrowserProfileToken`). General JWTs are not accepted. There is no
remote-device or public access.

Errors return only a fixed safe message and an Atlas error code; source text,
credentials, original provider bodies, details and server paths are never
returned in errors. Job failure reasons use fixed code-based messages rather
than persisted arbitrary provider text. Malformed JSON, body-parser failures and oversized bodies are
answered as `INVALID_ARGUMENT`/413 without echoing the body.

| Code | HTTP |
|---|---|
| `INVALID_ARGUMENT` | 400 |
| `NOT_FOUND` | 404 |
| `SCOPE_NOT_ACCESSIBLE` | 403 |
| `CONFLICT`, `SOURCE_CHANGED`, `INDEX_*`, `CANCELLED`, `INDEX_NOT_READY` | 409 |
| `EMBEDDING_FAILED` | 502 |
| `EMBEDDING_NOT_CONFIGURED`, `INTERRUPTED` | 503 |
| other data/integrity failures | 500 |

Management remains fully usable with `provider: null`; only search and index
execution require a bound model.

## Collections

`GET /atlas/collections` — includes disabled collections. The system
uncategorized collection (`id: atlas-uncategorized`, `name: 未分类`) is created
idempotently at startup and marked `isSystem: true`. It cannot be renamed,
disabled, or deleted; its description/tags may be edited via `PATCH`.

```json
{
  "id": "atlas-uncategorized", "name": "未分类", "description": "",
  "tags": [], "status": "active", "isSystem": true,
  "activeDocuments": 3, "disabledDocuments": 1, "deletedDocuments": 0,
  "createdAt": "...", "updatedAt": "..."
}
```

- `POST /atlas/collections` `{ name, description?, tags? }` — never accepts a
  client id or initial status.
- `PATCH /atlas/collections/:id` `{ name?, description?, tags?, status? }`.
  Background status changes use the existing Manager enqueue path.
- `POST /atlas/collections/:id/enable` / `.../disable`.
- `DELETE /atlas/collections/:id` — non-empty collections are rejected with
  `CONFLICT`; tombstones alone do not block deletion.

The reserved name `未分类` is available only to the system id. Importing into a
disabled collection is rejected.

## Documents

`GET /atlas/documents` is cursor-paginated. There is no legacy full-array
listing mode. It returns lightweight metadata only and never returns `content`,
`normalizedText` or `contentHash`.

Query parameters:

| Parameter | Contract |
|---|---|
| `collectionId` | optional exact collection filter; empty string is treated as omitted |
| `includeDeleted` | `true` includes deleted tombstones; default excludes them |
| `q` | optional title substring search, trimmed, case-insensitive ASCII, at most 200 characters |
| `indexStatus` | optional `indexed`, `pending` or `excluded`, computed from document/collection state and the active generation |
| `limit` | optional integer `1..200`; default `50` |
| `cursor` | optional opaque cursor from the previous page's `nextCursor` |

Filters, search and sorting are evaluated by the Atlas backend before
pagination. Results have a stable unique order `updatedAt DESC, id DESC`; the
cursor is a keyset predicate over `(updatedAt, id)` bound to the normalized
filter set (collection, deleted visibility, search text, index status). A
malformed, tampered or filter-mismatched cursor fails with `INVALID_ARGUMENT`.
The response shape is:

```json
{
  "items": [
    {
      "id": "uuid", "collectionId": "col-1", "title": "Runbook",
      "sourcePath": "runbook.md", "origin": "upload",
      "mediaType": "text/markdown", "contentVersion": 2,
      "status": "active", "createdAt": "...", "updatedAt": "...",
      "indexStatus": "indexed"
    }
  ],
  "nextCursor": "opaque-or-null"
}
```

`nextCursor: null` is the explicit end of the list. An empty result is
`{ "items": [], "nextCursor": null }`. Pagination uses schema-v4 keyset indexes
(`documents_page_live_idx`, `documents_page_all_idx`,
`documents_collection_page_all_idx`) and never uses `OFFSET`. Index status is
resolved in batch from one active-generation lookup per request (cached by
immutable generation id in-process); it does not issue one status query per
document. Editing, disabling, enabling or deleting a document changes the
next fresh first-page read; clients reset the cursor and re-read from the
start on filter/collection switches or mutations.

`GET /atlas/documents/:id` returns on-demand management detail:
`{ document, indexStatus, versions: [{ version, contentHash, sourcePath, origin,
mediaType, createdAt, chars }] }`. Disabled source content is readable here.
Deleted documents return `NOT_FOUND`; deletion purges content and versions and
never touches an external original file.

`GET /atlas/documents/:id/versions/:version` returns the immutable version
content on demand.

`PATCH /atlas/documents/:id` requires `expectedVersion` (positive integer) plus
any of `title`, `mediaType`, `content`. The optimistic check and the update run
inside one Manager write transaction; a stale version returns
`SOURCE_CHANGED` and changes nothing. `collectionId`/`sourcePath` patches are
rejected, so no cross-collection move exists.

`POST /atlas/documents/:id/enable` / `.../disable`, `DELETE
/atlas/documents/:id` use the existing Manager status/delete semantics and
queue index work through the same transaction.

### Import, create and paste

`POST /atlas/documents/import` accepts only user-supplied text. It never reads
or scans a server filesystem path. Batch failure is per item; a partial batch
still returns HTTP 200.

```json
{
  "items": [
    { "origin": "upload", "fileName": "runbook.md", "content": "# ...", "collectionId": "optional" },
    { "origin": "paste", "title": "Clipboard", "content": "..." },
    { "origin": "create", "title": "New note", "content": "", "mediaType": "text/markdown" }
  ]
}
```

```json
{
  "results": [
    { "index": 0, "ok": true, "origin": "upload",
      "document": { "id": "uuid", "collectionId": "atlas-uncategorized", "...": "summary fields" },
      "created": true, "contentChanged": true, "job": null },
    { "index": 1, "ok": false, "error": { "code": "INVALID_ARGUMENT", "message": "Invalid Atlas management request" } }
  ],
  "succeeded": 1,
  "failed": 1
}
```

Limits (`DOCUMENT_LIMITS`): 50 items per request, 16 MiB request body, 2 MiB
and 1,000,000 characters per document, 300 title characters, 255 filename
characters. Uploads accept `.md`/`.markdown`/`.txt`, must be valid UTF-8 and
must provide a bare filename (no `/` or `\`). `sourcePath` is that user-provided
filename for display provenance only. Paste/create always store an empty
`sourcePath`; the API has no field for inventing one.

Identity and duplicate strategy is explicit:

- Omit `documentId`: the server generates a UUID and returns it. Re-sending the
  same text creates a new document; there is no content-hash deduplication.
- Supply a stable `documentId`: the same id with identical content is a no-op
  (no version bump, no new job); changed content creates the next content
  version and queues one index job. Reactivating a deleted id stores only the
  newly supplied text, never the purged original.
- An active document id cannot be moved to another collection; omit
  `collectionId` to use the system uncategorized collection.

## Search and bounded source reads

`POST /atlas/search` `{ query, scope?, limit? }` delegates to `AtlasReader`:
scope is `{ "type": "global" }` or `{ "type": "collections", "ids": [...] }`.
Management search and independent MCP share the persisted retrieval policy
(`GET/PUT /atlas/retrieval`, `POST /atlas/retrieval/reset`): modes `hybrid`,
`lexical`, `vector`, weighted RRF, `rrfK`, per-path `candidateLimit` and
default `defaultLimit`. An explicit caller `limit` overrides the configured
default. The factory preset uses `max(40, 5 × limit)`. Custom policies use
`max(candidateLimit, effective limit)` candidates per path
up to 200. Collections never override the global policy; multi-collection
candidates share one deterministic global ranking (score descending, then
`chunkId` ascending). Updating or resetting the policy takes effect immediately
across processes and never rebuilds the index or changes the model fingerprint.

`AtlasReader` returns the real `results` and `meta` (`mode`, `limit`/
`limitSource`, `fusion` with `rrfK`, `candidateLimit`, effective `weights`,
full `policy`, resolved scope, index fingerprint/generation, stale flag,
embedding/timing receipt). Pure lexical mode requires no provider and reports
`embedding.required: false` with zero query-vector calls; pure vector skips
full-text recall. Missing provider/index dependencies fail explicitly with
`EMBEDDING_NOT_CONFIGURED`, `INDEX_FINGERPRINT_MISMATCH` or `INDEX_NOT_READY`
instead of switching mode. Unavailable scope is rejected, never widened. See
[DSK-049 retrieval policy](DSK-049-retrieval-policy.md).

`POST /atlas/read` `{ documentId, chunkId?, documentVersion?, startOffset?,
maxChars? }` also delegates unchanged to `AtlasReader`: `chunkId` and
`startOffset` are mutually exclusive, a nonzero continuation requires
`documentVersion`, and a stale version fails with `SOURCE_CHANGED`. Disabled or
deleted documents are not readable through the Reader even though management
detail can read a disabled source. Chunks from an old content version are
fenced by the Reader.

## Retrieval policy

Routes require the same fresh local login as other management routes.

- `GET /atlas/retrieval` → `{ policy, defaults, limits }`; absent persisted
  configuration returns equal-weight hybrid (`lexicalWeight: 50`,
  `vectorWeight: 50`, `rrfK: 60`, `candidateLimit: 40`, `defaultLimit: 5`).
- `PUT /atlas/retrieval` accepts the complete closed policy object. Weights are
  integers `1..99` summing to 100; `rrfK` is `1..1000`; `candidateLimit` is
  `1..200` and must be `>= defaultLimit`; `defaultLimit` is `1..20`. Invalid
  input returns `INVALID_ARGUMENT` without changing stored state.
- `POST /atlas/retrieval/reset` restores the default policy.
- Tampered persisted policy fails closed with `DATA_INTEGRITY`. Changes only
  update `meta.retrieval_policy`; they never modify index target, active
  generation, corpus version or job queue.

## Index status and explicit actions

`GET /atlas/index` is a lightweight polling snapshot. It deliberately does not
run `PRAGMA integrity_check` and omits the `integrity` field. It returns
`database` identity/version/size and read-only `dbPath` (authenticated local access), `corpusVersion`, `indexTarget`,
`activeGeneration` (including `stale`), collection/document/job counters,
`recentJobs`, and the process-local `driverFailure`. Target and active
generation are separate fields and must not be conflated.

`GET /atlas/index/jobs?status=queued|dispatched|succeeded|failed` returns
business receipts with their real native task view (`inspectJobs`), including
`nativeTask.id/status/outcome/abortRequested/restarts` and the embedding
receipt. A `dispatched` job with no native task is not running.

- `POST /atlas/index/rebuild` → existing `Manager.requestIndex` (explicit target
  change and queued job).
- `POST /atlas/index/resume` → existing `AtlasHost.wake`; recovers persisted
  work without manufacturing an attempt. Returns \`{requested, reason}\` with
  \`admitted\`, \`already-running\`, or \`no-pending-work\`; without an authorized
  provider it returns EMBEDDING_NOT_CONFIGURED. Admission is not completion.
- `POST /atlas/index/cancel` → existing `AtlasHost.cancelIndex`; aborts only
  the active locally owned run and does not roll back a published generation.
  Returns \`{cancellationRequested}\`; false means there was no locally owned run
  to signal. The actual native/business receipt determines the outcome.
- `POST /atlas/index/jobs/:id/retry` → existing `Manager.retryJob`; succeeded
  or superseded jobs are rejected, a failed job gets a new attempt.

No second database, scheduler, lease, heartbeat or provider egress path is
introduced. Job execution is driven by the existing Host/Manager/Durable path.
When no model is configured, imports still persist and management still works;
no document text leaves the process.

## Known boundary（04B.1-C 交付时）

> 本段仅保留 04B.1-C 交付时的边界；后续工作已经补上桌面 `/atlas` 入口、独立 stdio MCP 与游标分页，当前状态见 [[ATLAS_CURRENT_TRUTH]]。

The independent stdio MCP package entry (`atlas-mcp`) is not started or
validated by this HTTP delivery, and no UI entry is claimed here. MCP actual
entry/command availability must be verified separately before documenting it as
a usable product surface. Full product integration belongs to 04B.2/later work.

## DSK-047 pagination and virtualization evidence

Local GitHub-hosted runner (Linux x64, Node 24.22.3, SQLite 3.54.1), not an
Electron real-machine run. Reproduce with:

```bash
node --import ./packages/atlas/test/setup.ts packages/atlas/test/support/pagination-pilot.ts
```

The pilot seeds two collections with 100,000 documents each (200,000 total,
equal `updatedAt` values to exercise the `id` tie-breaker) and reads 100
consecutive pages of 50 from each collection:

- Query plan for a collection page:
  `SEARCH d USING INDEX documents_collection_page_all_idx (collection_id=?)`
  then collection primary-key lookup; no `TEMP B-TREE` and no `OFFSET`.
- Prepared statements: 400 for 200 pages (2 per page), independent of page size
  and document count; no statement selects content/normalized text.
- Response fields: `{ items, nextCursor }`; item fields are `id`,
  `collectionId`, `title`, `sourcePath`, `origin`, `mediaType`,
  `contentVersion`, `status`, `createdAt`, `updatedAt`, `indexStatus`.
- First page: 1.44 ms, 13,953 bytes. 200 pages (10,000 items): P50 0.43 ms,
  P95 0.61 ms, max 1.44 ms, average 13,953 bytes, 0 duplicates, 10,000 unique
  keys traversed.
- Legacy same-machine comparison (`store.listDocuments` + per-item
  `documentIndexStatus` over one 100,000-document collection): 2,565 ms and
  27,388,954 bytes (26.1 MiB) for the single full response.
- Renderer test evidence: with 50 loaded rows in a 600px virtual viewport
  (`VirtuosoMockContext`), only 16 document rows exist in the DOM; tests also
  cover scroll-to-end cursor continuation, first/more-page retry and stale
  request fencing. These are jsdom component tests, not Electron real-machine
  scroll evidence, which remains unavailable in this runner.
