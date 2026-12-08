# Atlas POC (ATLAS-01)

Isolated technical validation for 知屿 Atlas. This directory is **not** part of the
pnpm workspace, the desktop build, CI, or any production runtime. It has its own
`package.json` / `package-lock.json` and stores runtime data under
`<repo>/.test-artifact/atlas-poc/` (git-ignored).

## What it proves

- A standard MCP stdio server/client can complete `initialize`, `tools/list`,
  and `tools/call` for `atlas_list`, `atlas_search`, and `atlas_read` without
  starting Mira Desktop, the backend, or any agent.
- Single-collection, multi-collection, and global search over the same SQLite
  data and index. An unavailable explicit scope returns `SCOPE_NOT_ACCESSIBLE`
  and never widens to global.
- Hybrid lexical + vector retrieval with RRF fusion, no rerank and zero
  generation calls.
- `SQLite + sqlite-vec + FTS5` versus `SQLite + sqlite-vec + Orama` on the same
  chunks, tokens, vectors, and query set, with Recall@k, nDCG@k, P50/P95,
  build time, and storage recorded in `evidence/benchmark.json`.
- Shared vector table with partition-key filtering versus per-collection vector
  tables, plus pre-filter vs post-filter candidate timing.
- Two MCP client processes plus one separate admin write process sharing one
  database, restart behavior, and rollback of an abruptly killed writer.

Machine-readable evidence lives in [`evidence/`](./evidence). The selection
report is [`docs/atlas/ATLAS-01-technical-validation.md`](../../docs/atlas/ATLAS-01-technical-validation.md).

## Requirements

- Node.js >= 22.18 (the POC runs `.ts` through Node's type stripping; no build
  step and no `tsx` dependency)
- npm

The POC deliberately uses Node's built-in `node:sqlite` (SQLite 3.54 with FTS5)
instead of `better-sqlite3`. This keeps the experiment free of native module
builds and does not add a production dependency; sqlite-vec is still loaded as
a real SQLite extension. A production decision must re-check the driver choice.

## Quick start

```bash
cd experiments/atlas-poc
npm install

# Seed the fixed synthetic corpus (3 collections, 12 docs, 36 chunks)
npm run admin -- seed --reset

# Independent MCP client (spawns a stdio server process)
npm run client -- tools
npm run client -- list
npm run client -- search --query "备份保留多少天" --scope zh-ops --limit 3
npm run client -- search --query "scope 会不会自动扩大" --scope global --limit 5
npm run client -- read --document zh-ops-backup --max 4000
```

`--scope` accepts `global` or a comma separated list of collection ids. All data
defaults to `<repo>/.test-artifact/atlas-poc/atlas.sqlite`. Override with
`ATLAS_POC_DB` or `--db` for admin commands.

## Verification

```bash
cd experiments/atlas-poc
npm run typecheck   # tsc --noEmit
npm test            # 24 tests: protocol, scope, retrieval, failure, stability
npm run stability   # two clients + admin write + restart + SIGKILL writer
npm run benchmark   # rewrites evidence/benchmark.json and benchmark-summary.md
```

The test suite always uses deterministic embeddings, clears inherited Atlas configuration, and writes `evidence/mcp-call-log.jsonl` and `evidence/stability.json`
on every run (synthetic data only, no credentials).

## Real embedding probe

The Worker run has no authorized embedding credentials, so offline evidence uses
deterministic hashing vectors and makes **no claim about real model quality**.
On a machine with authorization:

```bash
# Cloudflare BGE-M3 (candidate default). For Qwen3 set ATLAS_CF_EMBED_MODEL.
export ATLAS_POC_EMBED_PROVIDER=cloudflare
export ATLAS_CF_ACCOUNT_ID=...
export ATLAS_CF_API_TOKEN=...
export ATLAS_CF_EMBED_MODEL=@cf/baai/bge-m3
export ATLAS_CF_EMBED_DIM=1024
npm run probe -- --out /absolute/disposable/path/probe-cloudflare.json

# OpenCode / OpenAI-compatible embedding endpoint
export ATLAS_POC_EMBED_PROVIDER=opencode
export ATLAS_OPENCODE_BASE_URL=...
export ATLAS_OPENCODE_API_KEY=...
export ATLAS_OPENCODE_EMBED_MODEL=...
export ATLAS_OPENCODE_EMBED_DIM=...
npm run probe -- --out /absolute/disposable/path/probe-opencode.json
```

The probe prints provider/model/fingerprint, configured vs observed dimensions,
vector count/norms, per-call latency, and explicit diagnostics. It never prints
credentials. A credential or model-entitlement failure is reported as
`ok: false` with a stable code and exit code 1; there is no fallback provider.

To index and search with a real model, set the same variables for the admin seed
and the MCP client. Use a fresh disposable database for each model and layout.
The embedding fingerprint includes provider, model, dimensions, embedding
contract version, chunk strategy, and (OpenAI-compatible) endpoint identity.
An incompatible existing index or layout fails closed; in-place model reindex
is outside this POC.

To compare real model retrieval over the fixed synthetic fixtures, configure
the provider as above and run `ATLAS_BENCH_REAL=1 npm run benchmark`. This
explicitly sends only the versioned synthetic corpus and queries to the chosen
provider, shares identical returned vectors across all engine/layout variants,
and writes its results under `.test-artifact/atlas-poc/benchmark-real-*/evidence`.
The default benchmark is offline and never sends external requests.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `ATLAS_POC_DB` | `.test-artifact/atlas-poc/atlas.sqlite` | Shared SQLite file |
| `ATLAS_POC_ENGINE` | `fts5` | `fts5` or `orama` lexical engine |
| `ATLAS_POC_VECTOR_LAYOUT` | `shared` | `shared` or `per-collection` sqlite-vec layout |
| `ATLAS_POC_FILTER_TIMING` | `prefilter` | `prefilter` or `postfilter` candidate filtering |
| `ATLAS_POC_EMBED_PROVIDER` | `deterministic` | `deterministic`, `cloudflare`, `opencode` |
| `ATLAS_BENCH_REAL` | unset | Explicit real provider benchmark; default sends no external requests |
| `ATLAS_POC_DIM` | `256` | Deterministic vector dimension |
| `ATLAS_CF_ACCOUNT_ID` / `ATLAS_CF_API_TOKEN` | unset | Cloudflare credentials (never logged) |
| `ATLAS_CF_EMBED_MODEL` / `ATLAS_CF_EMBED_DIM` | `@cf/baai/bge-m3` / `1024` | Cloudflare model and expected dimension |
| `ATLAS_OPENCODE_BASE_URL` / `ATLAS_OPENCODE_API_KEY` | unset | OpenCode-compatible endpoint |
| `ATLAS_OPENCODE_EMBED_MODEL` / `ATLAS_OPENCODE_EMBED_DIM` | unset / `0` | Model and expected dimension |

## Design notes

- `src/store.ts` owns the only SQLite file: collections, documents, chunks, FTS5,
  embedding cache, index metadata, and sqlite-vec tables.
- `src/service.ts` resolves scope before ranking, fuses global candidates with
  RRF (`k=60`), post-verifies active collection/document status, and bounds both
  search snippets (600 chars) and read output (default 4000, hard cap 12000).
- `src/embeddings.ts` provides deterministic hashing, Cloudflare, and
  OpenAI-compatible providers behind one interface, plus a fingerprint-scoped
  content-addressed cache in SQLite. Same fingerprint + same text is embedded at
  most once within a request; later cache hits reuse it across clients and
  restarts. Concurrent cold misses across processes can duplicate calls.
- `src/lexical-fts.ts` stores CJK bigram + Latin word tokens (deduplicated) in
  FTS5 `unicode61`; `src/lexical-orama.ts` feeds the same tokenizer to Orama.
  This isolates engine comparison from tokenizer differences. Single-character
  Chinese queries and dictionary segmentation remain weaker than ICU.
- Orama is an in-process index. Every query checks SQLite `corpus_version`; a
  stale in-process index is rebuilt before use, and a stale or different-database
  snapshot is ignored. Each database has its own snapshot path and identity.
  FTS5 is transactionally consistent with the chunk rows.
- Embedding runs before the write transaction. Provider failure records a
  `failed` index state with the reason and leaves documents untouched. A
  successful import writes documents, chunks, FTS rows, vectors, and the corpus
  version atomically under WAL with `BEGIN IMMEDIATE`.

## Known gaps

- Real Cloudflare/OpenCode embeddings were not executed in the Worker runner.
- Benchmark quality numbers come from deterministic hashing vectors and are
  synthetic protocol/index evidence, not a semantic quality claim.
- The corpus is small (12 documents / 36 chunks); results do not establish scale
  behavior or production resource budgets.
- QMD was not installed; see the report for the reference-only comparison.
- macOS/Windows runs, packaging cost, and rerank are out of scope for this card.

### Recorded real-vector benchmark (maintainer verification)

The benchmark accepts `ATLAS_BENCH_RECORDED_FILE=/absolute/path/to/recording.jsonl` instead of `ATLAS_BENCH_REAL=1`. Each JSONL batch contains `model`, `dimensions`, `latencyMs`, `source` (Cloudflare authorized connector), `texts`, and base64 Float32 little-endian `vectors`. Recordings must cover exactly the fixed synthetic chunk/query texts. Runtime recordings stay in ignored `.test-artifact/atlas-poc/`; the two reviewed synthetic recordings are frozen in `fixtures/recordings/` for reproducibility. Run `ATLAS_BENCH_RECORDED_FILE="$PWD/fixtures/recordings/bge-m3.jsonl" npm run benchmark` (or bge-small-en.jsonl). Never place secrets or user documents in the recording. This mode validates actual retrieved model vectors with the same retrieval pipeline and local timing methodology; it is **not** live inference or proof of the application's authentication path. The recorded source request counts and timings are reported separately from local benchmark timings. Live and recorded modes are mutually exclusive.
