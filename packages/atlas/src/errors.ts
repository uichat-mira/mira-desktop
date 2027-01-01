export type AtlasErrorCode =
  | 'INVALID_ARGUMENT'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'SCOPE_NOT_ACCESSIBLE'
  | 'EMBEDDING_NOT_CONFIGURED'
  | 'EMBEDDING_FAILED'
  | 'INDEX_NOT_READY'
  | 'INDEX_FINGERPRINT_MISMATCH'
  | 'INDEX_TARGET_SUPERSEDED'
  | 'CANCELLED'
  | 'NATIVE_TASK_FAILED'
  | 'INTERRUPTED'
  | 'INTERNAL'
  | 'INDEX_REQUEST_SUPERSEDED'
  | 'SOURCE_CHANGED'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'DATABASE_IDENTITY_MISMATCH'
  | 'DATA_INTEGRITY';

export class AtlasError extends Error {
  readonly code: AtlasErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: AtlasErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AtlasError';
    this.code = code;
    this.details = details;
  }

  toJSON(): { code: AtlasErrorCode; message: string; details: Record<string, unknown> } {
    return { code: this.code, message: this.message, details: this.details };
  }
}

/** Convert arbitrary failures into a bounded, secret-free diagnostic. */
export function failureDetail(error: unknown): { code: string; message: string } {
  const code = error instanceof AtlasError ? error.code : 'INTERNAL';
  const raw = error instanceof Error ? error.message : String(error);
  const redacted = raw
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/(bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|token|secret)\s*[=:]\s*)\S+/gi, '$1[redacted]');
  return { code, message: redacted.replace(/\s+/g, ' ').trim().slice(0, 500) };
}
