import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { discoverNativeSkills } from "@/agent/durable-runtime/skill";
import { connectorPackages, indexConnectorSkills } from "@/mcp/connector-packages";
import { listSkillCatalogSummaries } from "./catalog";
import { readScopedSkill, readScopedSkillBytes } from "./native-read";
import { importMarkdownSkill } from "./user-skills";

// Add a second trusted package at the composition boundary only.
vi.mock("@/mcp/connector-packages", async importOriginal => {
  const original = await importOriginal<typeof import("@/mcp/connector-packages")>();
  const { createTimestampedTestArtifactPath } = await import("@/test-support/artifacts");
  const path = await import("node:path");
  const directory = createTimestampedTestArtifactPath("skills", "connector");
  const name = "sample-import";
  const connectorPackages = [...original.connectorPackages, {
    id: "builtin~sample" as const, requiredTool: "guide", directory,
    skills: [{ name, file: path.join(directory, name, "SKILL.md") }],
  }];
  return { ...original, connectorPackages, connectorSkills: original.indexConnectorSkills(connectorPackages) };
});

const sample = connectorPackages.find(pkg => pkg.id === "builtin~sample")!;
if (!sample?.directory.includes(".test-artifact")) throw Error("Missing isolated connector fixture");
const {name, file} = sample.skills[0]!;
const tool = "mcp:builtin~sample:tool:guide";
const manifest = "---\nname: sample-import\ndescription: Import sample data\n---\n";
const resource = "skill://sample-import/assets/source.bin";
const bytes = Buffer.from([0, 8, 255]);
const users = path.join(sample.directory, "users");

beforeAll(async () => {
  vi.stubEnv("MIRA_USER_SKILLS_ROOT", users);
  await fs.mkdir(path.join(path.dirname(file), "assets"), {recursive: true});
  await fs.writeFile(file, manifest + "Trusted sample");
  await fs.writeFile(path.join(path.dirname(file), "assets", "source.bin"), bytes);
  await fs.mkdir(path.join(users, name), {recursive: true});
  await fs.writeFile(path.join(users, name, "SKILL.md"), manifest + "Shadow copy");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(sample.directory, {recursive: true, force: true});
});

test("only declared, uniquely owned local packages enter the index", () => {
  expect(indexConnectorSkills([]).size).toBe(0);
  expect(indexConnectorSkills([{...sample, skills: []}]).size).toBe(0);
  expect(() => indexConnectorSkills([sample, {...sample, id: "builtin~other"}])).toThrow("Duplicate connector Skill");
  expect(() => indexConnectorSkills([sample, sample])).toThrow("duplicate connector package");
  expect(() => indexConnectorSkills([{...sample, skills: [{name, file: path.join(users, name, "SKILL.md")}]}])).toThrow("path");
});

test("connector names stay reserved offline and a user package cannot shadow the owner", async () => {
  expect((await listSkillCatalogSummaries()).some(item => item.id === name)).toBe(false);
  await expect(importMarkdownSkill({fileName:"SKILL.md", content:manifest + "Shadow"})).rejects.toThrow("reserved");
  await expect(discoverNativeSkills("$" + name, ["read"])).rejects.toThrow("unavailable");
  const active = await discoverNativeSkills("$" + name, ["read", tool]);
  expect(active.instructions).toContain("Trusted sample");
  expect(active.instructions).not.toContain("Shadow copy");
});

test("each attachment follows its own tool and read authority", async () => {
  const other = "mcp:builtin~wenshu:tool:wenshu_guide";
  const {scope} = await discoverNativeSkills("", ["read", tool, other]);
  expect(scope.get(name)?.connector?.requiredTool).toBe(tool);
  expect(scope.get("wenshu-docx")?.connector?.requiredTool).toBe(other);
  expect(await readScopedSkillBytes(scope, resource)).toEqual(bytes);
  await expect(readScopedSkillBytes(scope, "skill://sample-import/assets/../SKILL.md")).rejects.toThrow();
  await expect(readScopedSkillBytes(scope, "skill://sample-import/users/sample-import/SKILL.md")).rejects.toThrow();
  for (const allowed of [[tool], ["read", other], ["read", "mcp:builtin~sample:tool:other"]]) {
    const revoked = await discoverNativeSkills("", allowed);
    await expect(readScopedSkill(revoked.scope, "skill://sample-import/SKILL.md")).rejects.toThrow("unavailable");
    await expect(readScopedSkillBytes(revoked.scope, resource)).rejects.toThrow("unavailable");
  }
});
