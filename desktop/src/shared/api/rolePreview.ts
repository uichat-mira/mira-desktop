import type { PersonaCoverage } from "@ui-chat-mira/core";
import { del, get, post } from "@/shared/lib/request";
import type { RoleContent } from "./roles";

export type TrialModel = { modelId: string; effort: string };
export type TrialSession = { id: string; revision: number; turns: number };
export type TrialReply = TrialModel & {
  text: string;
  coverage: PersonaCoverage;
  usage: { input: number; output: number; totalTokens: number };
  session?: TrialSession;
};
export type TrialDraft = Pick<RoleContent, "name" | "prompt"> & {
  preferencesRoleId?: string;
  revisionId?: string;
};
export type TrialInput = TrialDraft & {
  question: string;
  session?: Pick<TrialSession, "id" | "revision"> & { retry?: true };
};

export const getPreviewModel = (signal: AbortSignal) =>
  get<TrialModel>("/roles/preview/model", { signal });

export const openPreviewSession = (draft: TrialDraft) =>
  post<TrialSession>("/roles/preview/sessions", draft);

export const stopPreviewSession = ({ id, revision }: TrialSession, signal: AbortSignal) =>
  post<TrialSession>("/roles/preview/sessions/" + encodeURIComponent(id) + "/stop", { revision }, { signal });

export const closePreviewSession = (id: string) =>
  del<{ closed: true }>("/roles/preview/sessions/" + encodeURIComponent(id));

export const sendPreview = (input: TrialInput, signal: AbortSignal) =>
  post<TrialReply>("/roles/preview/chat", input, { signal });
