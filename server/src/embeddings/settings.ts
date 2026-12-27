import { trimTrailingSlash } from "@ui-chat-mira/core";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { localModel } from "./local.js";

type Provider = "builtin" | "cloudflare" | "openai-compatible";
export type ModelConfig = {
  provider: Provider;
  model: string;
  dimensions: number;
  endpoint: string;
  credential: string;
  allowCloudTextEgress: boolean;
};
type PublicConfig = Omit<ModelConfig, "credential"> & { hasCredential: boolean };
export const builtinConfig: ModelConfig = {
  provider: "builtin", model: localModel.model, dimensions: localModel.dimensions,
  endpoint: "", credential: "", allowCloudTextEgress: false,
};
const invalid = () => new Error("Invalid embedding configuration");
const unavailable = () => new Error("Embedding settings are unavailable");

export function settingsKey(): Buffer {
  // The source Desktop backend can run without NODE_ENV. Never change the
  // process-wide key used by unrelated connectors or retry failed decryption.
  const dev = process.env.NODE_ENV === "development" ||
    (process.env.NODE_ENV === undefined && process.env.UI_CHAT_CLOUD_IPC_CHILD === "1");
  const value = (process.env.SETTINGS_SECRET ??
    (dev ? process.env.LANGUAGE_MODEL_SETTINGS_SECRET : undefined))?.trim();
  if (!value || value.length < 32 || value === "uichat-rag-test-secret-key-change-in-production") {
    throw unavailable();
  }
  return createHash("sha256").update(value).digest();
}

export function seal(AAD: Buffer, config: ModelConfig & { verified: boolean }): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", settingsKey(), iv);
  cipher.setAAD(AAD);
  const body = Buffer.concat([cipher.update(JSON.stringify(config), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function unseal(AAD: Buffer, value: string) {
  try {
    const parts = value.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw unavailable();
    const decode = (v: string) => {
      const b = Buffer.from(v, "base64");
      if (!b.length || b.toString("base64") !== v) throw unavailable();
      return b;
    };
    const iv = decode(parts[1]), tag = decode(parts[2]), body = decode(parts[3]);
    if (iv.length !== 12 || tag.length !== 16) throw unavailable();
    const decipher = createDecipheriv("aes-256-gcm", settingsKey(), iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const { verified, ...config } = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
    return { config: parseConfig(config, null), verified: verified === true };
  } catch {
    throw unavailable();
  }
}

function textField(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
  return value.trim();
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
  if (typeof v.dimensions !== "number" || !Number.isInteger(v.dimensions) || v.dimensions < 1 || v.dimensions > 8192 || typeof v.allowCloudTextEgress !== "boolean") throw invalid();
  let endpoint = textField(v.endpoint, 1024);
  if (v.provider === "cloudflare") {
    if (!/^[a-fA-F0-9]{32}$/.test(endpoint) || !/^@cf\/[A-Za-z0-9._/-]+$/.test(model)) throw invalid();
    endpoint = endpoint.toLowerCase();
  } else {
    let url: URL;
    try { url = new URL(endpoint); } catch { throw invalid(); }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalid();
    endpoint = trimTrailingSlash(url.href);
  }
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
