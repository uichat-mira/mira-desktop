import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { type ModelConfig, parseConfig } from "./settings.js";

const unavailable = () => new Error("Embedding settings are unavailable");

function settingsKey(): Buffer {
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

export function settingsKeyAvailable() {
  try {
    settingsKey();
    return true;
  } catch {
    return false;
  }
}

export function seal(aad: Buffer, config: ModelConfig & { verified: boolean }): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", settingsKey(), iv);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(JSON.stringify(config), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

export function unseal(aad: Buffer, value: string) {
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
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const { verified, ...config } = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
    return { config: parseConfig(config, null), verified: verified === true };
  } catch {
    throw unavailable();
  }
}
