import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { createRouteError } from "./route-errors.js";

const unavailable = () =>
  createRouteError({
    statusCode: 503,
    code: "LANGUAGE_MODEL_STORAGE_UNAVAILABLE",
    message: "Secure language model settings are unavailable; check LANGUAGE_MODEL_SETTINGS_SECRET",
  });
function key() {
  const secret = process.env.LANGUAGE_MODEL_SETTINGS_SECRET?.trim();
  if (!secret || secret.length < 32 || secret === "uichat-rag-test-secret-key-change-in-production")
    throw unavailable();
  return createHash("sha256").update(secret).digest();
}

export function sealSecret(value: string, associatedData: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(associatedData);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(
    ".",
  );
}
export function unsealSecret(value: string, associatedData: Buffer) {
  try {
    const parts = value.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw unavailable();
    const [iv, tag, body] = parts.slice(1).map((part) => Buffer.from(part, "base64"));
    if (iv.length !== 12 || tag.length !== 16 || !body.length) throw unavailable();
    const decipher = createDecipheriv("aes-256-gcm", key(), iv);
    decipher.setAAD(associatedData);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    throw unavailable();
  }
}
