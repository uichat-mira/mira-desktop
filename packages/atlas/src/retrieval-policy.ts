import { SEARCH_LIMITS } from './config.ts';
import { AtlasError } from './errors.ts';

export const RETRIEVAL_MODES = ['hybrid', 'lexical', 'vector'] as const;
export type RetrievalMode = (typeof RETRIEVAL_MODES)[number];

/**
 * Global retrieval policy persisted in the shared Atlas database.
 *
 * Weights are integer percentages for the hybrid split and must sum to 100.
 * Pure lexical/vector modes retain this split for switching back, while the
 * effective mode weights are fixed to 100/0 or 0/100.
 */
export interface RetrievalPolicy {
  mode: RetrievalMode;
  lexicalWeight: number;
  vectorWeight: number;
  rrfK: number;
  candidateLimit: number;
  defaultLimit: number;
}

export const RETRIEVAL_LIMITS = {
  minWeight: 1,
  maxWeight: 99,
  maxRrfK: 1_000,
  maxCandidateLimit: SEARCH_LIMITS.maxCandidates,
  maxDefaultLimit: SEARCH_LIMITS.maxResults,
} as const;

/** Initial and restore-default policy: equal-weight hybrid RRF with k=60. */
export const DEFAULT_RETRIEVAL_POLICY: RetrievalPolicy = Object.freeze({
  mode: 'hybrid',
  lexicalWeight: 50,
  vectorWeight: 50,
  rrfK: 60,
  candidateLimit: SEARCH_LIMITS.defaultCandidates,
  defaultLimit: SEARCH_LIMITS.defaultResults,
});

const POLICY_KEYS = [
  'mode',
  'lexicalWeight',
  'vectorWeight',
  'rrfK',
  'candidateLimit',
  'defaultLimit',
] as const;

function invalid(message: string, field: string): never {
  throw new AtlasError('INVALID_ARGUMENT', message, { field });
}

function integerField(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    invalid(`${field} must be an integer from ${min} to ${max}`, field);
  }
  return value;
}

/** Validate an explicit retrieval policy. Unknown fields are rejected. */
export function validateRetrievalPolicy(value: unknown): RetrievalPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid('retrieval policy must be an object', 'policy');
  }
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length !== POLICY_KEYS.length || keys.some((key) => !(POLICY_KEYS as readonly string[]).includes(key))) {
    invalid('retrieval policy has missing or unknown fields', 'policy');
  }
  if (typeof input.mode !== 'string' || !(RETRIEVAL_MODES as readonly string[]).includes(input.mode)) {
    invalid('mode must be hybrid, lexical or vector', 'mode');
  }
  const lexicalWeight = integerField(
    input.lexicalWeight,
    'lexicalWeight',
    RETRIEVAL_LIMITS.minWeight,
    RETRIEVAL_LIMITS.maxWeight,
  );
  const vectorWeight = integerField(
    input.vectorWeight,
    'vectorWeight',
    RETRIEVAL_LIMITS.minWeight,
    RETRIEVAL_LIMITS.maxWeight,
  );
  if (lexicalWeight + vectorWeight !== 100) {
    invalid('lexicalWeight and vectorWeight must sum to 100', 'weights');
  }
  const rrfK = integerField(input.rrfK, 'rrfK', 1, RETRIEVAL_LIMITS.maxRrfK);
  const candidateLimit = integerField(
    input.candidateLimit,
    'candidateLimit',
    1,
    RETRIEVAL_LIMITS.maxCandidateLimit,
  );
  const defaultLimit = integerField(
    input.defaultLimit,
    'defaultLimit',
    1,
    RETRIEVAL_LIMITS.maxDefaultLimit,
  );
  if (candidateLimit < defaultLimit) {
    invalid('candidateLimit must be greater than or equal to defaultLimit', 'candidateLimit');
  }
  return {
    mode: input.mode as RetrievalMode,
    lexicalWeight,
    vectorWeight,
    rrfK,
    candidateLimit,
    defaultLimit,
  };
}

export interface EffectiveRetrievalPolicy {
  mode: RetrievalMode;
  /** Effective fusion weights; pure modes force one path to 100 and the other to 0. */
  weights: { lexical: number; vector: number };
  rrfK: number;
  candidateLimit: number;
  limit: number;
  limitSource: 'caller' | 'setting';
}

/**
 * Resolve precedence for a search call:
 * - an explicit caller limit wins over the configured defaultLimit;
 * - otherwise the configured defaultLimit is used;
 * - each path retrieves at least the configured candidateLimit, and never
 *   fewer candidates than the effective result limit.
 */
export function resolveEffectiveRetrieval(
  policy: RetrievalPolicy,
  callerLimit: number | undefined,
): EffectiveRetrievalPolicy {
  const limitSource: EffectiveRetrievalPolicy['limitSource'] =
    callerLimit === undefined ? 'setting' : 'caller';
  const requested = callerLimit === undefined ? policy.defaultLimit : callerLimit;
  const limit = Number.isFinite(requested)
    ? Math.min(SEARCH_LIMITS.maxResults, Math.max(1, Math.trunc(requested)))
    : policy.defaultLimit;
  const weights =
    policy.mode === 'lexical'
      ? { lexical: 100, vector: 0 }
      : policy.mode === 'vector'
        ? { lexical: 0, vector: 100 }
        : { lexical: policy.lexicalWeight, vector: policy.vectorWeight };
  // Preserve the original candidate window for the factory preset only.
  const factory = POLICY_KEYS.every(key => policy[key] === DEFAULT_RETRIEVAL_POLICY[key]);
  const candidateLimit = Math.min(
    Math.max(policy.candidateLimit, factory ? limit * 5 : limit),
    RETRIEVAL_LIMITS.maxCandidateLimit,
  );
  return {
    mode: policy.mode,
    weights,
    rrfK: policy.rrfK,
    candidateLimit,
    limit,
    limitSource,
  };
}
