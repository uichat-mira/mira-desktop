export const USER_ROLE_VALUES = ["admin", "user"] as const;
export const MODEL_TYPE_VALUES = [
  "llm",
  "embedding",
  "rerank",
  "task",
  "agentTask",
  "evaluation",
  "imageGeneration",
  "voice",
] as const;
// Historical MODEL_TYPE_VALUES is the persisted SQLite domain, not the active settings API.
export const NON_LANGUAGE_MODEL_TYPES = ["imageGeneration", "voice"] as const;
export type NonLanguageModelType = typeof NON_LANGUAGE_MODEL_TYPES[number];
export const isNonLanguageModelType = (value: string): value is NonLanguageModelType =>
  (NON_LANGUAGE_MODEL_TYPES as readonly string[]).includes(value);
export const MESSAGE_ROLE_VALUES = ["user", "assistant", "system"] as const;
export const THREAD_STATUS_VALUES = ["active", "archived", "deleted"] as const;
export const ROLE_STATUS_VALUES = ["active", "draft"] as const;

export const MAX_MESSAGE_CONTENT_LENGTH = 100 * 1024;
