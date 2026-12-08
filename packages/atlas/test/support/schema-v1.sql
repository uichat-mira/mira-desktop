-- Immutable v1 migration fixture from e61a44a9; not a runtime dependency.
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  source_path TEXT NOT NULL DEFAULT '',
  media_type TEXT NOT NULL CHECK (media_type IN ('text/markdown', 'text/plain')),
  content TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  content_version INTEGER NOT NULL CHECK (content_version >= 1),
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'deleted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX documents_collection_idx ON documents(collection_id);
CREATE INDEX documents_status_idx ON documents(status);
CREATE TABLE document_versions (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  normalized_text TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  source_path TEXT NOT NULL,
  media_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (document_id, version)
);
CREATE TABLE index_generations (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  chunk_strategy TEXT NOT NULL,
  document_versions TEXT NOT NULL,
  corpus_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'failed')),
  created_at TEXT NOT NULL,
  activated_at TEXT NOT NULL,
  failure_code TEXT,
  failure_reason TEXT
);
CREATE INDEX index_generations_fingerprint_idx ON index_generations(fingerprint);
CREATE TABLE chunks (
  generation_id TEXT NOT NULL REFERENCES index_generations(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  document_version INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
  end_offset INTEGER NOT NULL CHECK (end_offset >= start_offset),
  text TEXT NOT NULL,
  token_text TEXT NOT NULL,
  PRIMARY KEY (generation_id, id)
);
CREATE INDEX chunks_document_idx ON chunks(generation_id, document_id);
CREATE INDEX chunks_collection_idx ON chunks(generation_id, collection_id);
CREATE TABLE embedding_cache (
  fingerprint TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (fingerprint, text_hash)
);
CREATE TABLE index_jobs (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  chunk_strategy TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  generation_id TEXT REFERENCES index_generations(id) ON DELETE SET NULL,
  claimed_by TEXT,
  claim_expires_at TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  failure_code TEXT,
  failure_reason TEXT
);
CREATE UNIQUE INDEX index_jobs_queued_fingerprint_idx
  ON index_jobs(fingerprint) WHERE status = 'queued';
CREATE INDEX index_jobs_status_idx ON index_jobs(status, created_at);
