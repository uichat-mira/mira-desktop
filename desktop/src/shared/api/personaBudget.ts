import { get, put } from "@/shared/lib/request";

type PersonaBudget = { maxTokens: number | null };

const path = "/roles/persona-budget";

export const getPersonaBudget = (signal: AbortSignal) =>
  get<PersonaBudget>(path, { signal });

export const updatePersonaBudget = (maxTokens: number | null, signal: AbortSignal) =>
  put<PersonaBudget>(path, { maxTokens }, { signal });
