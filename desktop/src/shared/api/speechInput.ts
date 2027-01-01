import { get, post, put } from "@/shared/lib/request";

export const SPEECH_INPUT_UPDATED = "speech-input-updated";

export type SpeechInput = {
  engine: "api" | "macos";
  localLanguage: string;
  baseUrl: string;
  modelId: string;
  language: string;
  deviceId: string;
  hasApiKey: boolean;
  revision: number;
};

export const loadInput = () => get<SpeechInput>("/speech/input");

export const loadLocalLanguages = () => get<{ languages: string[] }>("/speech/input/languages");

export async function saveInput(input: SpeechInput, apiKey?: string) {
  const { engine, localLanguage, baseUrl, modelId, language, deviceId } = input;
  const saved = await put<SpeechInput>("/speech/input", engine === "macos"
    ? { engine, localLanguage, deviceId, baseUrl: "", modelId: "", language: "" }
    : { engine, baseUrl, modelId, language, deviceId, apiKey });
  window.dispatchEvent(new Event(SPEECH_INPUT_UPDATED));
  return saved;
}

// Apple Speech consumes mono, 16 kHz, signed little-endian PCM. Keep both formats in memory.
async function localPcm(audio: Blob) {
  const context = new OfflineAudioContext(1, 1, 16000);
  const decoded = await context.decodeAudioData(await audio.arrayBuffer());
  const samples = decoded.getChannelData(0);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  }
  return new Blob([pcm.buffer], { type: "audio/pcm" });
}

export async function transcribe(audio: Blob, settings: SpeechInput, signal: AbortSignal) {
  const { engine, revision } = settings;
  const form = new FormData();
  if (engine === "macos") form.append("file", await localPcm(audio), "recording.pcm");
  else form.append("file", audio, "recording.webm");
  signal.throwIfAborted();
  const result = await post<{ text: string }>("/speech/transcriptions", form, {
    params: { revision }, signal, timeout: 65000,
  });
  return result.text;
}
