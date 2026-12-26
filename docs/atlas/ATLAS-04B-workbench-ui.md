---
status: historical
owner: Atlas
last_verified: 2026-12-17
layer: raw-source
module: Atlas
feature: AtlasWorkbenchUI
doc_type: implementation-report
canonical: false
related:
  - ../ATLAS_CURRENT_TRUTH.md
  - README.md
---

# ATLAS-04B.2 — 知屿工作台 UI

> 历史实现与验证记录（交付时状态）；文中测试数字与“现有入口”均指该交付基线。当前产品事实见 [[ATLAS_CURRENT_TRUTH]]。

Owning work item: #598. This report records the renderer delivery for the
approved ATLAS-04A design. Baseline `95bba284218f9d4464f4d8fde94792c41a769fb2`
on `feat/598-atlas-workbench-ui`.

## Delivered surface

- Standalone `/atlas` route inside the existing `StandaloneWorkspace`, using
  `AppPageLayout`/`PageHeader` and the shared page gutter. Tabs: 资料 / 检索 /
  设置, with arrow/Home/End keyboard switching and a header index summary.
- Connector “内部” catalog now includes 知屿 → `/atlas` as a navigation entry.
  It is not marked as a connected MCP server. 本报告交付时旧 Knowledge Base 入口仍存在；后续产品决定已将其退役，当前入口以 [[ATLAS_CURRENT_TRUTH]] 为准。
- 资料: all/uncategorized/flat collection navigation; system collection
  protection; collection create/edit/enable/disable/delete with real API
  confirmation and CONFLICT surfacing; lightweight cursor-paginated
  `react-virtuoso` document table (50 per page, backend title search and
  index-state filter, explicit end, retry for first/more-page failures, scroll
  continuation) with on-demand plain-text detail; versioned edit via
  `expectedVersion`; read-only version history; disable/enable/delete
  confirmations; import/create/paste through the real management routes.
- 检索: global or explicit collection scope (invalid scope blocks submission and
  never widens), query/limit 1–20, real result order, collapsed technical
  details, Reader-backed source windows, version-bound continuation, and
  request-sequence/AbortController fencing. The result limit defaults to the
  persisted retrieval policy and the details show the effective mode, weights,
  K, candidates and limit source. Pure lexical mode allows search without a
  configured model; hybrid/vector retain the model gate. Local “stop waiting” never claims a
  server cancellation.
- 设置: dedicated model form with temporary password state, same-endpoint
  credential reuse, endpoint-change credential requirement, explicit egress
  consent and revocation; real connection test; retrieval strategy section
  with hybrid/lexical/vector modes, linked keyword/vector weights, K, candidate
  and default-result values, validation, save and restore defaults; lightweight
  target/active and job receipt views; rebuild/resume/cancel/retry through
  existing endpoints; rerank shown as not configured; MCP boundary and
  read-only database fields.

## API mapping

Renderer client: `desktop/src/shared/api/atlas.ts`. It uses the shared
request/runtime adapter, so the local Mira login bearer token and the
development `/api` proxy behavior are unchanged. Backend route paths remain
prefix-free.

| UI operation | Endpoint |
|---|---|
| Collections list/create/edit/enable/disable/delete | `GET/POST /atlas/collections`, `PATCH/DELETE /atlas/collections/:id`, `POST /atlas/collections/:id/(enable\|disable)` |
| Document list/detail/version/import/edit/status/delete | `GET /atlas/documents`, `GET /atlas/documents/:id(/versions/:version)`, `POST /atlas/documents/import`, `PATCH/DELETE /atlas/documents/:id`, `POST .../(enable\|disable)` |
| Search/read | `POST /atlas/search`, `POST /atlas/read` |
| Retrieval policy | `GET/PUT /atlas/retrieval`, `POST /atlas/retrieval/reset` |
| Index status/jobs/actions | `GET /atlas/index`, `GET /atlas/index/jobs`, `POST /atlas/index/(rebuild\|resume\|cancel)`, `POST /atlas/index/jobs/:id/retry` |
| Model settings/test | `GET/PUT /atlas/model`, `POST /atlas/model/test` |

## Design and safety notes

- Document and version bodies are rendered as plain text (`white-space:
  pre-wrap`). No document HTML, script, image, or external resource is executed
  or loaded by the renderer.
- Import reads only user-selected files, decodes with
  `TextDecoder("utf-8", { fatal: true })`, checks the documented 2 MiB /
  1,000,000-character / 50-item / filename limits, and retries only failed
  items. No folder scanning, invented source path, PDF/Office import, or
  cross-collection move is offered.
- Indexed and retrievable are separate: a document is only shown as retrievable
  when its index state is `indexed` and the active generation fingerprint
  matches the currently bound provider. Target and active generation are shown
  separately.
- Search continuation sends `documentVersion` with `startOffset`; chunk reads
  bind the search result version and request the full chunk. `SOURCE_CHANGED`
  or `NOT_FOUND` clears the source window and asks for a new search.
- The credential input is password-only form state. It is cleared after save
  and never stored, logged, shown back, placed in a URL, or copied.
- The MCP section states the source-verified `atlas-mcp` tool surface and command
  and a copyable same-database configuration using the authenticated host path.
  The independent executable must be installed separately; no online status or
  credential is implied.
- Error copy uses the backend’s safe code/message envelope. No model call is made
  without an authorized provider; no real cloud model was invoked in this work.

## Verification

Local Mac arm64 / Node 26.13.1 / pnpm 9.12.0; frozen offline install.

- `pnpm --filter @ui-chat-mira/desktop typecheck` — passed.
- Targeted renderer/API regression (Atlas pages, Atlas API contract, standalone
  routes, Connector catalog) — 81 tests passed.
  - `src/features/Atlas/__tests__/AtlasWorkbench.test.tsx` 2
  - `src/features/Atlas/__tests__/LibraryPage.test.tsx` 6
  - `src/features/Atlas/__tests__/SearchPage.test.tsx` 8
  - `src/features/Atlas/__tests__/SettingsPage.test.tsx` 7
  - `src/shared/api/__tests__/atlas.test.ts` 4
  - `src/app/routes/standaloneRoutes.test.tsx` 11
  - `src/app/ChatApplicationStateBoundary.test.tsx` 3
  - `src/features/Extensions/Connectors/index.test.tsx` 40
- Tests mock the HTTP boundary; they do not claim a real end-to-end cloud or
  Electron run. No real user documents, accounts, credentials, production
  services, or paid model calls were used.
- Full Electron UX, packaged MCP entry validation, and actual model/index quality
  remain 04B.3/ATLAS-05. No prototype screenshot is used as production evidence.

## Known gaps

- No independent MCP connection test/package-entry validation exists in this
  delivery; the UI reports “not tested” instead of online.
- Rerank remains `not_configured`; no button or fake capability is shown.
- Only the targeted renderer/API suites and desktop typecheck were run here.
  Remote Server-wide tests and Sonar results are outside this local evidence.

## Maintainer 04B.2 verification

Source browser and real isolated Backend: create/edit, selected Markdown import and
unsupported file, 5-second overview refresh retaining draft/files, no-model
search gate, settings, persisted data across reload, 1280 light / 800 dark.
Evidence: `.test-artifact/atlas-ui-worker/browser-hisacT` (8 screenshots).
Atlas 53/53, Backend 23/23, renderer 82/82, root check passed before the final
dialog refresh fix; renderer regression rerun passed after it. Four Desktop
failures reproduced on unchanged base (DefaultModelCard and three route guards).
No Electron or real cloud model acceptance claimed by 04B.2.

## 04B.3 native acceptance investigation

Candidate `63bfefc80016d37b28181e648eec9b8a9fbe168e`, macOS arm64, Node
26.13.1, Electron 45.1.0. The isolated native harness started the actual
Electron-owned source Backend (private IPC attached, `/health` 200, native
sqlite-vec loaded, isolated database and WebBridge). The renderer connection
timed out before login. Standard `prepare-electron-macos-dev.mjs` succeeded
and URL-based renderer discovery still timed out; Main IPC also timed out.
The Main process sample at `.test-artifact/atlas-ui-worker/electron-lEXrYG/main-sample.txt`
shows `SecItemAdd`, `SecKeychainItemCreateFromContent`, `makeLoginAuthUI`, and
`AuthorizationCopyRights` waiting synchronously. Main logs stop at
`safeStorage.isEncryptionAvailable`; cloud-account initialization calls this
synchronous API even before checking whether a stored session exists. This
establishes a Keychain authorization wait, not a failed Atlas route; whether
an OS prompt is visible or the login keychain is locked was not observed.
Only the owned isolated processes were stopped. No Keychain bypass, fake
storage, cloud-account change, or application security change was made.

Independent production stdio entry was exercised against the actual SQLite
file produced by the 04B.2 browser journey (`browser-hisacT/db/atlas/atlas.sqlite`):
three tools discovered, original version 2 read, version 1 rejected,
search without a configured provider rejected. Backend Atlas 23/23 rerun
passed, including controlled-provider same-DB Reader/MCP tests, cancellation,
and authorization. These are source/runtime evidence, not an Electron UI
journey. Local HTTPS fixture launch was blocked; no real cloud or bypass
was attempted. Actual native UI operations, configured-index UI/MCP parity,
reopen, packaged entry and maintainer hands-on acceptance remain unverified.

## DSK-047 cursor pagination and virtualized library list

- `GET /atlas/documents` is the only management list route and returns
  `{ items, nextCursor }`; the old full-array bypass is removed. `collectionId`,
  `includeDeleted`, `q`, `indexStatus`, `limit` (default 50, max 200) and the
  opaque filter-bound cursor are handled by the backend.
- `desktop/src/features/Atlas/useDocumentPages.ts` owns the serial cursor reader.
  It aborts and sequence-fences old requests on collection/search/filter
  switches, resets to the first page on those switches and mutations, dedupes
  keys, and exposes separate first-page retry and load-more retry. A search
  input is debounced before it becomes a backend query.
- The library renders rows with `TableVirtuoso`/`react-virtuoso` with stable
  document-id keys and sticky headers, so only the visible window plus overscan
  exists in the DOM. Clicking a row still loads `GET /atlas/documents/:id` on
  demand for source/detail and version history; no list response carries body
  text.
- Tests cover empty pages, invalid/mismatched cursors, default/max limits,
  equal-`updatedAt` key pagination without duplicates or gaps, backend
  search/collection/index-status filters, edit/disable/delete refresh, bounded
  virtualized DOM rows, cursor continuation at the list end, first/load-more
  failure retry, and concurrent collection-switch response fencing.
- Interface query plans, query counts, response bytes and the local 2×100,000
  document pilot are recorded in [ATLAS-04B-management-api.md](ATLAS-04B-management-api.md).
  Electron real-machine scrolling was not executed on this Linux runner and
  remains a validation gap.
