export type AtlasErrorCode =
  | 'INVALID_ARGUMENT'
  | 'SCOPE_NOT_ACCESSIBLE'
  | 'NOT_FOUND'
  | 'INDEX_STALE'
  | 'INDEX_FINGERPRINT_MISMATCH'
  | 'EMBEDDING_FAILED'
  | 'EMBEDDING_NOT_CONFIGURED';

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
