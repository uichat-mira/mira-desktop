import { isUnavailableSkillId } from "./availability.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

export type PackageBinding = { directory: string; bodyHash: string; userInstalled: boolean };
export type SkillReadScope = ReadonlyMap<string, PackageBinding>;
export type SkillReadReceipt = { uri: string; hash: string };
export type SkillReadInvocation = { scope: SkillReadScope; receipt?: SkillReadReceipt };
// Propagates the native ToolTask scope across the existing MCP invocation chain.
export const skillReadScope = new AsyncLocalStorage<SkillReadInvocation>();

export function parseSkillPath(uri: string) {
  if (!uri.startsWith("skill:/")) throw Error("Invalid Skill resource URI.");
  const [id, ...parts] = uri.replace(/^skill:\/{1,2}/, "").split("/");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !parts.length ||
      parts.some(p => !p || p.startsWith(".") || /[\\:%\x00-\x1f]/.test(p))) {
    throw Error("Invalid Skill resource path.");
  }
  return { id, parts };
}

export async function readPackageText(file: string) {
  if (await fs.realpath(file) !== file) throw Error("Skill package links are unavailable.");
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    const current = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || stat.ino !== current.ino ||
        stat.dev !== current.dev || await fs.realpath(file) !== file) throw Error("Invalid Skill resource.");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(bytes);
    if (bytesRead !== bytes.length || bytes.includes(0)) throw Error("Expected a text Skill resource.");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

export async function readScopedSkill(scope: SkillReadScope, uri: string) {
  const { id, parts } = parseSkillPath(uri);
  if (isUnavailableSkillId(id)) throw Error("Skill is unavailable in this scope.");
  const entry = scope.get(id);
  if (!entry) throw Error("Skill is unavailable in this scope.");
  const isBody = parts.length === 1 && parts[0] === "SKILL.md";
  if (!isBody && !entry.userInstalled && !(parts.length > 1 && /^(references?|scripts?|assets|templates?|examples?)$/.test(parts[0]))) {
    throw Error("Undisclosed Skill resource directory.");
  }
  const body = await readPackageText(path.join(entry.directory, "SKILL.md"));
  if (hashSkillBody(body) !== entry.bodyHash) throw Error("Skill changed after discovery.");
  const content = isBody ? body : await readPackageText(path.join(entry.directory, ...parts));
  return { uri, kind: isBody ? "instructions" : parts[0], name: parts.at(-1)!, content };
}

export const hashSkillBody = (content: string) => createHash("sha256").update(content).digest("hex");
