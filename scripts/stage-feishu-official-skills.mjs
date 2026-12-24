#!/usr/bin/env node
// Stage the official lark-cli embedded Skills into the Feishu office connector.
//
// Source of truth: the installed lark-cli's `skills list` / `skills read`.
// Output: server/src/integrations/feishu-office/official-skills/<skill>/...
//         plus manifest.json (CLI version, per-skill file count and hash).
//
// Usage: node scripts/stage-feishu-official-skills.mjs
//        LARK_CLI=/path/to/lark-cli node scripts/stage-feishu-official-skills.mjs
//
// lark-base and lark-doc stay in the host-adapted `skills/` directory and are
// deliberately excluded here.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { parse: parseYaml, stringify: stringifyYaml } = createRequire(import.meta.url)("yaml");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "server/src/integrations/feishu-office/official-skills");
const larkCli = process.env.LARK_CLI || "lark-cli";
const EXCLUDED = new Set(["lark-base", "lark-doc"]);

const run = (...args) => execFileSync(larkCli, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// Mira's skill manifest requires string metadata values; the official skills
// nest an object under metadata.requires. Flatten only that metadata; the body
// stays verbatim.
function normalizeSkillMarkdown(name, raw) {
  if (!raw.startsWith("---")) return raw;
  const lines = raw.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") { end = i; break; }
  }
  if (end < 0) return raw;
  const data = parseYaml(lines.slice(1, end).join("\n")) ?? {};
  if (data.metadata && typeof data.metadata === "object") {
    for (const [key, value] of Object.entries(data.metadata)) {
      if (typeof value !== "string") data.metadata[key] = JSON.stringify(value);
    }
    data.metadata.upstream ??= "larksuite/cli/skills/" + name;
  }
  data.license ??= "MIT";
  const body = lines.slice(end + 1).join("\n");
  return "---\n" + stringifyYaml(data, { lineWidth: 0 }) + "---\n" + body;
}

function walk(skill, prefix, files) {
  const listing = JSON.parse(run("skills", "list", prefix));
  for (const entry of listing.entries ?? []) {
    if (entry.is_dir) { walk(skill, entry.path, files); continue; }
    const raw = run("skills", "read", entry.path);
    files.push({ path: entry.path, content: entry.path.endsWith("/SKILL.md") ? normalizeSkillMarkdown(skill, raw) : raw });
  }
}

const version = /^lark-cli version (\S+)/m.exec(run("--version"))?.[1];
if (!version) throw new Error("Could not read lark-cli version");
const skills = (JSON.parse(run("skills", "list")).skills ?? []).map(s => s.name).filter(name => !EXCLUDED.has(name));

fs.rmSync(outDir, { recursive: true, force: true });
const manifest = { source: "lark-cli skills list/read", cliVersion: version, excluded: [...EXCLUDED], skills: [] };
let totalFiles = 0;
for (const skill of skills.sort()) {
  const files = [];
  walk(skill, skill, files);
  const hash = createHash("sha256");
  for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
    const target = path.join(outDir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.content, "utf8");
    hash.update(file.path + "\0" + file.content + "\0");
  }
  manifest.skills.push({ name: skill, files: files.length, sha256: hash.digest("hex") });
  totalFiles += files.length;
}
manifest.totalFiles = totalFiles;
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`staged ${manifest.skills.length} official lark-cli skills (${totalFiles} files, lark-cli ${version})`);
