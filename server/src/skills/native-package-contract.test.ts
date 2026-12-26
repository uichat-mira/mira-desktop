import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import bundledFiles from "./bundled-files.json";
import { parseFrontmatter } from "./standard-manifest";
import { renderDirectory } from "@/agent/durable-runtime/directory";
import { discoverNativeSkills } from "@/agent/durable-runtime/skill";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { getSkillCatalogDetail, listSkillCatalogSummaries } from "./catalog";
import { SkillScanner, getDefaultSkillRegistry } from "./context/scanner";
import { loadSkillResource } from "./context/loader";
import { readScopedSkill, readScopedSkillBytes, hashSkillBody } from "./native-read";
import { importMarkdownSkill, updateUserSkill, setUserSkillEnabled } from "./user-skills";

const prompt = (catalog: Awaited<ReturnType<typeof discoverNativeSkills>>, child = true) =>
  renderDirectory([], new Set(["read"]), catalog, child);
const ordinary = ["skill-creator", "github-collaboration", "wechat-article-layout", "black-mirror-writer", "deep-interview", "product-critic"];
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
  it("discovers the bundled ordinary packages through the standard catalog and reads their actual resources", async () => {
    const native = await discoverNativeSkills("");
    const managed = await listSkillCatalogSummaries();
    for (const id of ordinary) {
      expect(native.scope.has(id)).toBe(true);
      const item = managed.find(s => s.id === id);
      expect(item).toMatchObject({ origin: "built-in", invocation: "automatic" });
      if (id === "wechat-article-layout") expect(item?.runtimeRequirements).toContain("Python 3");
      const uri = "skill://" + id + "/SKILL.md";
      const body = await readScopedSkill(native.scope, uri);
      const { frontmatter } = parseFrontmatter(body.content);
      expect(frontmatter.name).toBe(id);
      expect(typeof frontmatter.description).toBe("string");
      expect(Object.keys(frontmatter).sort()).toEqual(id === "skill-creator" ? ["description", "last-changed", "license", "metadata", "name"] : id === "wechat-article-layout" ? ["compatibility", "description", "metadata", "name"] : ["description", "metadata", "name"]);
      expect(prompt(native)).toContain(uri);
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
    const directory = "development/chujie-plugin";
    expect(scope.get("chujie-plugin")?.directory).toBe(path.join(systemRoot, directory));
    expect(bundledFiles[directory]).toContain("SKILL.md");
    expect((await readScopedSkill(scope, "skill://chujie-plugin/SKILL.md")).content).toContain("pluginAction");
  });

  it("discloses summaries only and keeps explicit reads local to their scope", async () => {
    const id = "manual-example";
    const uri = `skill://${id}/SKILL.md`;
    const raw = "---\nname: manual-example\ndescription: Manual only\ndisable-model-invocation: true\n---\nPRIVATE_BODY";
    await importMarkdownSkill({ fileName: "SKILL.md", content: raw });
    expect(await getSkillCatalogDetail(id)).toMatchObject({ invocation: "explicit" });
    const ordinary = await discoverNativeSkills("manual-example");
    const explicit = await discoverNativeSkills("/skill:manual-example");
    expect(prompt(ordinary)).not.toContain(uri);
    expect(prompt(explicit)).toContain(uri);
    expect(prompt(explicit)).not.toContain("PRIVATE_BODY");
    expect(prompt(explicit, false)).not.toContain(uri);
    expect(explicit.instructions).toContain("PRIVATE_BODY");
    await expect(readScopedSkill(explicit.scope, uri)).resolves.toMatchObject({ content: raw });
    await expect(readScopedSkill(ordinary.scope, uri)).rejects.toThrow("unavailable");
  });

  it("expands composer selections once in user order without interpreting unrelated variables", async () => {
    for (const name of ["first", "second"]) {
      const content = `---\nname: ${name}\ndescription: Fixture\n---\nBODY_${name}`;
      await importMarkdownSkill({ fileName: "SKILL.md", content });
    }
    const selection = await discoverNativeSkills("先 $second 再 $first，最后 $second");
    const {instructions} = selection;
    expect(instructions.match(/BODY_\w+/g)).toEqual(["BODY_second", "BODY_first"]);
    expect(instructions).not.toContain("description:");
    expect(prompt(selection)).not.toContain("BODY_");
    expect((await discoverNativeSkills("echo $variable")).instructions).toBe("");
    await expect(discoverNativeSkills("/skill:missing")).rejects.toThrow("unavailable");
    await setUserSkillEnabled("first", false);
    await expect(discoverNativeSkills("请使用 $first 检查")).rejects.toThrow("unavailable");
  });

  it("reads only listed resources and observes refreshed files and revoked packages", async () => {
    const skillId = "resource-example";
    const content = "---\nname: resource-example\ndescription: Test references\n---\nBODY_MARKER";
    const { entry } = await importMarkdownSkill({ fileName: "SKILL.md", content });
    const directory = path.join(path.dirname(entry), "references");
    await fs.mkdir(directory, { recursive: true });
    const file = path.join(directory, "guide.md");
    await fs.writeFile(file, "RESOURCE_MARKER");
    const uri = `skill://${skillId}/references/guide.md`;
    const read = () => loadSkillResource({ skillId, uri });
    const native = await discoverNativeSkills("an unrelated task");
    expect(prompt(native)).toContain("Test references");
    expect(prompt(native)).not.toMatch(/BODY_MARKER|RESOURCE_MARKER|guide[.]md/);
    await expect(readScopedSkill(native.scope, uri)).resolves.toMatchObject({ content: "RESOURCE_MARKER" });
    await expect(read()).resolves.toMatchObject({ content: "RESOURCE_MARKER" });
    await expect(loadSkillResource({ skillId, uri: uri.replace("guide.md", "../SKILL.md") }))
      .rejects.toThrow("Unknown skill resource");
    await fs.writeFile(file, "revised");
    getDefaultSkillRegistry().invalidate();
    await expect(read()).resolves.toMatchObject({ content: "revised" });
    await setUserSkillEnabled(skillId, false);
    getDefaultSkillRegistry().invalidate();
    await expect(read()).rejects.toThrow("Unknown skill");
    expect((await discoverNativeSkills("")).scope.has(skillId)).toBe(false);
  });

  it("binds connector skills only for eligible tools, outside the standalone catalog", async () => {
    const tool = "mcp:builtin~wenshu:tool:wenshu_guide";
    const available = await discoverNativeSkills("", ["read", tool]);
    const managed = await listSkillCatalogSummaries();
    for (const format of ["docx", "xlsx", "pptx", "pdf"]) {
      const name = "wenshu-" + format;
      expect(managed.some(item => item.id === name)).toBe(false);
      expect(prompt(available, false)).not.toContain(name);
      expect(prompt(available)).not.toContain(name);
      expect(available.scope.get(name)?.connector?.summary.name).toBe(name);
      const uri = "skill://" + name + "/SKILL.md";
      const {content} = await readScopedSkill(available.scope, uri);
      expect(content).toContain("wenshu_validate");
      const explicit = await discoverNativeSkills("$" + name, ["read", tool]);
      expect(explicit.instructions).toContain(parseFrontmatter(content).body);
      await expect(discoverNativeSkills("$" + name, ["read"])).rejects.toThrow("unavailable");
    }
    expect((await discoverNativeSkills("", [tool])).scope.has("wenshu-xlsx")).toBe(false);
  });

  it("loads the PDF guide and copyable slide helpers only in the WenShu scope", async () => {
    const { scope } = await discoverNativeSkills("", ["read", "mcp:builtin~wenshu:tool:wenshu_guide"]);
    const disabled = (await discoverNativeSkills("", ["read"])).scope;
    const forms = "skill://wenshu-pdf/references/FORMS.md";
    expect((await readScopedSkill(scope, forms)).content).toContain("Zoom Refinement");
    await expect(readScopedSkill(disabled, forms)).rejects.toThrow("unavailable");
    for (const [file, symbol] of [["image", "imageSizingCrop"], ["layout", "warnIfSlideHasOverlaps"]]) {
      const uri = "skill://wenshu-pptx/assets/" + file + ".js";
      expect((await readScopedSkillBytes(scope, uri)).toString()).toContain(symbol);
      await expect(readScopedSkillBytes(disabled, uri)).rejects.toThrow("unavailable");
    }
  });

  it("does not advertise retired Office packages", async () => {
    const unavailable = await discoverNativeSkills("");
    for (const id of ["docx", "xlsx", "pptx", "pdf"]) expect(unavailable.scope.has(id)).toBe(false);
    await expect(discoverNativeSkills("/skill:docx")).rejects.toThrow("unavailable");
  });

  it("keeps standard imported manifests byte-identical and explicit-only semantics intact", async () => {
    const raw = "---\nname: standard-example\ndescription: >-\n  Use this exact\n  original package.\ndisable-model-invocation: true\nmetadata:\n  author: upstream\n  version: '2026.12'\n---\n\n# Original\n\nNo private instructions.\n";
    const installed = await importMarkdownSkill({ fileName: "SKILL.md", content: raw });
    expect(await fs.readFile(installed.entry, "utf8")).toBe(raw);
    expect((await discoverNativeSkills("standard-example")).scope.has(installed.id)).toBe(false);
    const explicit = await discoverNativeSkills("/skill:standard-example");
    expect((await readScopedSkill(explicit.scope, "skill://standard-example/SKILL.md")).content).toBe(raw);
    expect(prompt(await discoverNativeSkills("Unrelated request"))).not.toContain(installed.id);
    expect((await discoverNativeSkills("$standard-example")).scope.has(installed.id)).toBe(true);
    const updated = await updateUserSkill(installed.entry, { name: "Example", version: "2026.12" });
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

  it("edits top-level display metadata without leaving stale values in the catalog", async () => {
    const raw = "---\nname: demo-edit\ndisplayName: Original\nversion: '1.0.0'\nfeatured: true\ndescription: Demo\n---\nHello";
    const item = await importMarkdownSkill({ fileName: "SKILL.md", content: raw });
    await updateUserSkill(item.entry, { name: "Updated", version: "2.0.0", featured: false });
    expect(await getSkillCatalogDetail(item.id)).toMatchObject({ name: "Updated", version: "2.0.0", featured: false });
  });

  it("keeps unsupported execution declarations out of chat without hiding the installed package", async () => {
    const folder = path.join(root, "unsupported");
    await fs.mkdir(folder);
    const raw = "---\nname: unsupported\ndescription: Unsupported execution\nruntimeBindings: special\n---\nBody";
    await fs.writeFile(path.join(folder, "SKILL.md"), raw);
    expect(await getSkillCatalogDetail("unsupported")).toMatchObject({ invocation: "unavailable" });
    await expect(discoverNativeSkills("/skill:unsupported")).rejects.toThrow("unavailable");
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
    expect(manifest?.invocation).toBe("explicit");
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
