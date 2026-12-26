import { get, post, put } from "@/shared/lib/request";

const TTS_ROUTE = "/speech";

export type TtsProviderId =
  | "macos_builtin"
  | "windows_builtin"
  | "piper_local"
  | "api_provider";
export type TtsSynthesisStatus = "queued" | "running" | "succeeded" | "failed";

export interface TtsProviderConfigRecord {
  id: string;
  providerId: TtsProviderId;
  displayName: string;
  enabled: boolean;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface TtsSynthesisJobRecord {
  id: string;
  providerId: TtsProviderId;
  status: TtsSynthesisStatus;
  text: string;
  voice: string | null;
  requestConfig: Record<string, unknown>;
  outputPath: string | null;
  mimeType: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TtsVoiceSummary {
  id: string;
  label: string;
  providerId: TtsProviderId;
}

export interface SpeechSettings {
  selectedProviderId: TtsProviderId | null;
  providers: TtsProviderConfigRecord[];
  api: { baseUrl: string; modelId: string; hasApiKey: boolean };
}

export function getSpeechSettings() {
  return get<SpeechSettings>(TTS_ROUTE + "/settings");
}

export interface SpeechDraft {
  config: Record<string, unknown>;
  api?: { baseUrl: string; modelId: string; apiKey?: string };
}

export function previewSpeech(providerId: TtsProviderId, draft: SpeechDraft, signal: AbortSignal) {
  return post<{ audio: string; mimeType: string }>(TTS_ROUTE + "/preview/" + providerId, draft, { signal });
}

export function saveSpeechSettings(providerId: TtsProviderId, payload: SpeechDraft) {
  return put<SpeechSettings>(TTS_ROUTE + "/settings/" + providerId, payload);
}

export function getTtsVoices(providerId: TtsProviderId) {
  return get<{ voices: TtsVoiceSummary[] }>(TTS_ROUTE + "/voices?providerId=" + providerId);
}

export function createTtsSynthesis(payload: { text: string }) {
  return post<{ job: TtsSynthesisJobRecord }>(TTS_ROUTE + "/syntheses", payload, { timeout: 0 });
}
