import type { PersonaCoverage } from "@ui-chat-mira/core";
import { get, post } from "@/shared/lib/request";
import type { RoleContent } from "./roles";

export type TrialModel = { modelId: string; effort: string };
export type TrialReply = TrialModel & {
  text: string;
  coverage: PersonaCoverage;
  usage: { input: number; output: number; totalTokens: number };
};
export type TrialInput = {
  name: string;
  prompt: RoleContent["prompt"];
  question: string;
  preferencesRoleId?: string;
};

export const getPreviewModel = (signal: AbortSignal) =>
  get<TrialModel>("/roles/preview/model", { signal });

export const sendPreview = (input: TrialInput, signal: AbortSignal) =>
  post<TrialReply>("/roles/preview/chat", input, { signal });
