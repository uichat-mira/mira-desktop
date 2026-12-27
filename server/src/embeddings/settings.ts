import { BUILTIN_EMBEDDING, type EmbeddingSettings, trimTrailingSlash } from "@ui-chat-mira/core";

export type ModelConfig = EmbeddingSettings & { credential: string };
type PublicConfig = EmbeddingSettings & { hasCredential: boolean };
export const builtinConfig: ModelConfig = { ...BUILTIN_EMBEDDING, credential: "" };
const invalid = () => new Error("Invalid embedding configuration");

function textField(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
  return value.trim();
}

function cloudEndpoint(provider: "cloudflare" | "openai-compatible", value: unknown, model: string) {
  const endpoint = textField(value, 1024);
  if (provider === "cloudflare") {
    if (!/^[a-fA-F0-9]{32}$/.test(endpoint) || !/^@cf\/[A-Za-z0-9._/-]+$/.test(model)) throw invalid();
    return endpoint.toLowerCase();
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw invalid();
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalid();
  return trimTrailingSlash(url.href);
}

export function parseConfig(value: unknown, previous: ModelConfig | null): ModelConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !["provider","model","dimensions","endpoint","credential","allowCloudTextEgress"].includes(k))) throw invalid();
  if (v.provider === "builtin") {
    if (Object.entries(v).some(([key, val]) => val !== builtinConfig[key as keyof ModelConfig])) throw invalid();
    return { ...builtinConfig };
  }
  if (v.provider !== "cloudflare" && v.provider !== "openai-compatible") throw invalid();
  const model = textField(v.model, 256);
  if (!/^[A-Za-z0-9@._:/-]+$/.test(model) || model.includes("..")) throw invalid();
  if (typeof v.dimensions !== "number" || !Number.isInteger(v.dimensions)
    || v.dimensions < 1 || v.dimensions > 8192 || typeof v.allowCloudTextEgress !== "boolean") throw invalid();
  const endpoint = cloudEndpoint(v.provider, v.endpoint, model);
  // A retained credential may only be used for the same account/endpoint.
  const credential = v.credential === undefined
    ? (previous?.provider === v.provider && previous.endpoint === endpoint ? previous.credential : "")
    : textField(v.credential, 8192);
  if (!credential) throw invalid();
  return { provider: v.provider, model, dimensions: v.dimensions, endpoint, credential, allowCloudTextEgress: v.allowCloudTextEgress };
}

export function publicConfig(config: ModelConfig): PublicConfig {
  const { credential, ...metadata } = config;
  return { ...metadata, hasCredential: !!credential };
}
