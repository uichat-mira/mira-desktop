import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseFrontmatter } from "./standard-manifest";
import { discoverNativeSkills } from "@/agent/durable-runtime/skill";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { getSkillCatalogDetail, listSkillCatalogSummaries } from "./catalog";
import { SkillScanner, getDefaultSkillRegistry } from "./context/scanner";
import { SkillContextProvider } from "./context/provider";
import { SkillMatcher } from "./context/matcher";
import { readScopedSkill, hashSkillBody } from "./native-read";
import { importMarkdownSkill, updateUserSkill, setUserSkillEnabled } from "./user-skills";

const ordinary = ["github-collaboration", "wechat-article-layout", "black-mirror-writer", "deep-interview", "product-critic"];
const unavailable = ["miradocs", "fertility-assessment", "fertility-report"];
const systemRoot = path.resolve(import.meta.dirname);
let root: string;
const previousSystem = process.env.MIRA_SKILLS_ROOT;
const previousUser = process.env.MIRA_USER_SKILLS_ROOT;
beforeEach(async () => {
  root = createTimestampedTestArtifactPath("skills", "native-package-contract");
  await fs.mkdir(root, { recursive: true });
  process.env.MIRA_SKILLS_ROOT = systemRoot;
  process.env.MIRA_USER_SKILLS_ROOT = root;
  getDefaultSkillRegistry().invalidate();
});
afterEach(async () => {
  if (previousSystem === undefined) delete process.env.MIRA_SKILLS_ROOT;
  else process.env.MIRA_SKILLS_ROOT = previousSystem;
  if (previousUser === undefined) delete process.env.MIRA_USER_SKILLS_ROOT;
  else process.env.MIRA_USER_SKILLS_ROOT = previousUser;
  getDefaultSkillRegistry().invalidate();
  await fs.rm(root, { recursive: true, force: true });
});

describe("AGT-091.2-A installed package contract", () => {
  it("discovers the five ordinary packages through the standard catalog and reads their actual resources", async () => {
    const native = await discoverNativeSkills("");
    const managed = await listSkillCatalogSummaries();
    for (const id of ordinary) {
      expect(native.scope.has(id)).toBe(true);
      expect(managed.some(s => s.id === id)).toBe(true);
      const uri = "skill://" + id + "/SKILL.md";
      const body = await readScopedSkill(native.scope, uri);
      const { frontmatter } = parseFrontmatter(body.content);
      expect(frontmatter.name).toBe(id);
      expect(typeof frontmatter.description).toBe("string");
      expect(Object.keys(frontmatter).sort()).toEqual(["description", "metadata", "name"]);
      expect(native.prompt).toContain(uri);
      const detail = await getSkillCatalogDetail(id);
      expect(detail).not.toBeNull();
      for (const file of detail!.files.filter(f => f.contentAvailable && f.path !== "SKILL.md")) {
        const content = await readScopedSkill(native.scope, "skill://" + id + "/" + file.path);
        expect(content.content.length).toBeGreaterThan(0);
      }
    }
  });

  it("scopes plugin authoring to a live browser with observation and actions", async () => {
    for (const tools of [[], ["chujie_look"], ["chujie_act"]]) {
      expect((await discoverNativeSkills("", tools)).scope.has("chujie-plugin")).toBe(false);
    }
    const { scope } = await discoverNativeSkills("", ["read", "chujie_look", "chujie_act"]);
    expect((await readScopedSkill(scope, "skill://chujie-plugin/SKILL.md")).content).toContain("pluginAction");
  });

  it("loads all four Office packages only from an eligible domain scope", async () => {
    const unavailable = await discoverNativeSkills("");
    expect(unavailable.scope.has("docx")).toBe(false);
    expect(unavailable.scope.has("pdf")).toBe(false);
    await expect(discoverNativeSkills("/skill:docx")).rejects.toThrow("unavailable");
    const doc = await discoverNativeSkills("/skill:docx", ["read", "office_document"]);
    expect(doc.scope.has("docx")).toBe(true);
    expect(doc.scope.has("pdf")).toBe(false);
    const ready = await discoverNativeSkills("", ["read", "office_document", "office_pdf", "office_presentation", "office_spreadsheet"]);
    expect(ready.scope.has("docx")).toBe(true);
    expect(ready.scope.has("pdf")).toBe(true);
    expect(ready.scope.has("pptx")).toBe(true);
    expect(ready.scope.has("xlsx")).toBe(true);
    expect(doc.scope.has("pptx")).toBe(false);
    expect(doc.scope.has("xlsx")).toBe(false);
    expect((await readScopedSkill(ready.scope, "skill://pptx/references/minimal-deck.json")).content).toContain("pageFiles");
    expect((await readScopedSkill(ready.scope, "skill://xlsx/references/create.md")).content).toContain("office_spreadsheet");
    expect((await readScopedSkill(ready.scope, "skill://docx/references/office-runtime-reference.md")).content).toContain("workspace");
    expect((await readScopedSkill(ready.scope, "skill://pdf/references/toc-layout.md")).content.length).toBeGreaterThan(0);
  });

  it("keeps standard imported manifests byte-identical and explicit-only semantics intact", async () => {
    const raw = "---\nname: standard-example\ndescription: >-\n  Use this exact\n  original package.\ndisable-model-invocation: true\nmetadata:\n  author: upstream\n  version: '2026.12'\n---\n\n# Original\n\nNo private instructions.\n";
    const installed = await importMarkdownSkill({ fileName: "SKILL.md", content: raw });
    expect(await fs.readFile(installed.entry, "utf8")).toBe(raw);
    expect((await discoverNativeSkills("standard-example")).scope.has(installed.id)).toBe(false);
    const explicit = await discoverNativeSkills("/skill:standard-example");
    expect((await readScopedSkill(explicit.scope, "skill://standard-example/SKILL.md")).content).toBe(raw);
    const manifests = await new SkillScanner().scan();
    const matcher = new SkillMatcher();
    const context = await new SkillContextProvider().prepare({ query: "Unrelated request", messages: [] });
    expect(context?.skillVisibility?.skills.some(s => s.skillId === installed.id)).toBe(false);
    expect(matcher.match({ query: "standard-example", messages: [], manifests }).primary).toBeNull();
    expect(matcher.match({ query: "$standard-example", messages: [], manifests }).primary?.skillId).toBe(installed.id);
    const updated = await updateUserSkill(installed.entry, { name: "Example" });
    const { frontmatter, body } = parseFrontmatter(updated.content);
    expect(frontmatter["disable-model-invocation"]).toBe(true);
    expect(frontmatter.metadata).toMatchObject({ author: "upstream", version: "2026.12", displayName: "Example" });
    expect(body).toContain("No private instructions.");
    expect((await discoverNativeSkills("/skill:standard-example")).scope.has(installed.id)).toBe(true);
    await setUserSkillEnabled(installed.id, false);
    await expect(discoverNativeSkills("/skill:standard-example")).rejects.toThrow("unavailable");
    await setUserSkillEnabled(installed.id, true);
    expect((await discoverNativeSkills("/skill:standard-example")).scope.has(installed.id)).toBe(true);
  });

  it("rejects malformed standard imports and keeps invalid installed manifests out of both catalogs", async () => {
    const invalid = [
      "---\nname: invalid-example\ndescription: a\ndescription: b\n---\nBody",
      "---\nname: invalid-example\ndescription: a\ndisable-model-invocation: 'true'\n---\nBody",
      "---\nname: invalid-example\n---\nBody",
      "---\ndescription: missing name\n---\nBody",
      "---\nname: invalid-example\ndescription: test\ncompatibility: []\n---\nBody",
      "---\nname: invalid-example\ndescription: test\nmetadata: {version: 2}\n---\nBody",
    ];
    for (const raw of invalid) {
      await expect(importMarkdownSkill({fileName: "SKILL.md", content: raw})).rejects.toThrow();
    }
    const folder = path.join(root, "invalid-example");
    await fs.mkdir(folder);
    for (const raw of invalid) {
      await fs.writeFile(path.join(folder, "SKILL.md"), raw);
      expect((await new SkillScanner().scan()).some(s => s.id === "invalid-example")).toBe(false);
      expect((await discoverNativeSkills("")).scope.has("invalid-example")).toBe(false);
      await expect(discoverNativeSkills("/skill:invalid-example")).rejects.toThrow("unavailable");
      await expect(updateUserSkill(path.join(folder, "SKILL.md"), {name: "Should not repair implicitly"})).rejects.toThrow();
    }
  });

  it("preserves the existing explicit-only metadata restriction across both catalogs", async () => {
    const raw = "---\nname: nested-policy\ndescription: Test metadata\nmetadata:\n  disable-model-invocation: 'true'\n---\nBody";
    const installed = await importMarkdownSkill({fileName: "SKILL.md", content: raw});
    const manifest = (await new SkillScanner().scan()).find(s => s.id === installed.id);
    expect(manifest).toBeDefined();
    expect(manifest?.disableModelInvocation).toBe(true);
    expect((await discoverNativeSkills("")).scope.has(installed.id)).toBe(false);
    expect((await discoverNativeSkills("/skill:nested-policy")).scope.has(installed.id)).toBe(true);
  });

  it("preserves standard identity and rejects duplicate imports", async () => {
    const raw = "---\nname: unique-example\ndescription: A standard package\nmetadata:\n  id: other-identity\n---\nBody";
    const installed = await importMarkdownSkill({fileName: "SKILL.md", content: raw});
    expect(installed.id).toBe("unique-example");
    await expect(importMarkdownSkill({fileName: "SKILL.md", content: raw})).rejects.toThrow("identity");
    expect((await new SkillScanner().scan()).some(s => s.id === "other-identity")).toBe(false);
    expect((await discoverNativeSkills("")).scope.has("unique-example")).toBe(true);
  });

  it("blocks retired and suspended identities even when old installed copies exist", async () => {
    for (const id of unavailable) {
      const raw = "---\nname: " + id + "\ndescription: Old package\n---\nOld instructions.";
      const directory = path.join(root, id);
      await fs.mkdir(directory);
      await fs.writeFile(path.join(directory, "SKILL.md"), raw);
      await expect(importMarkdownSkill({ fileName: "SKILL.md", content: raw })).rejects.toThrow("unavailable");
      await expect(discoverNativeSkills("/skill:" + id)).rejects.toThrow("unavailable");
      await expect(getSkillCatalogDetail(id)).resolves.toBeNull();
      await expect(setUserSkillEnabled(id, true)).rejects.toThrow("unavailable");
      await expect(readScopedSkill(new Map([[id, {directory, bodyHash: hashSkillBody(raw), userInstalled: true}]]), "skill://" + id + "/SKILL.md")).rejects.toThrow("unavailable");
      expect(await fs.readFile(path.join(directory, "SKILL.md"), "utf8")).toBe(raw);
    }
    const manifests = await new SkillScanner().scan();
    expect(manifests.some(s => unavailable.includes(s.id))).toBe(false);
    const catalog = await discoverNativeSkills("");
    expect([...catalog.scope.keys()].some(id => unavailable.includes(id))).toBe(false);
  });
});
