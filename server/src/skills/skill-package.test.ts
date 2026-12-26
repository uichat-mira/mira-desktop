import AdmZip from "adm-zip";
import fs from "node:fs/promises";
import { getTestArtifactDir } from "@/test-support/artifacts";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PackageInput, exportPackage, packageChoices, selectFiles } from "./skill-package.js";
import { importMarkdownSkill } from "./user-skills.js";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(getTestArtifactDir("skills"), "skill-package-"));
  vi.stubEnv("MIRA_USER_SKILLS_ROOT", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, {recursive: true, force: true});
});

const content = "\uFEFF---\r\nname: demo\r\ndescription: Test\r\n---\r\n# Demo\r\n";
const raw = Buffer.from(content);
const asset = Buffer.from([0, 255, 2]);
const input = {fileName: "SKILL.md", content, files: new Map([["SKILL.md", raw], ["assets/图.png", asset]])};

it("keeps only the selected declared Pi resource and round-trips exact bytes", async () => {
  const files = new Map([
    ["package/package.json", Buffer.from('{"pi":{"skills":["./skills"],"extensions":["./ext"]},"scripts":{"install":"exit 1"}}')],
    ["package/skills/demo/SKILL.md", raw], ["package/skills/demo/assets/图.png", asset],
    ["package/skills/other/SKILL.md", Buffer.from(content.replace("demo", "other"))],
    ["package/ext/SKILL.md", raw], ["package/ext/index.js", asset],
  ]);
  const choices = packageChoices(files);
  expect(choices.map(choice => choice.id)).toEqual(["demo", "other"]);
  const selected = selectFiles(files, choices[0].prefix);
  expect(selected).toEqual(input.files);
  const {entry} = await importMarkdownSkill({...input, files: selected});
  const zip = await exportPackage(root, path.dirname(entry));
  const copy = new PackageInput();
  copy.unzip(zip);
  expect(selectFiles(copy.files, packageChoices(copy.files)[0].prefix)).toEqual(input.files);
});

it("restores the entire previous package when discovery fails after publication", async () => {
  const {entry} = await importMarkdownSkill(input);
  await expect(importMarkdownSkill(input)).rejects.toThrow();
  await expect(importMarkdownSkill({...input, replace: "demo", files: new Map([["SKILL.md", Buffer.from(content + "updated")]]),
    verify: async () => {
      expect(await fs.readFile(entry, "utf8")).toContain("updated");
      throw new Error("rejected");
    },
  })).rejects.toThrow("rejected");
  expect(await fs.readFile(entry)).toEqual(raw);
  expect(await fs.readFile(path.join(path.dirname(entry), "assets/图.png"))).toEqual(asset);
});

it.each(["../evil", "/evil", "C:/evil", "a\\..\\evil", "a/./evil", "x:y", "a/../evil"])("rejects %s", name => {
  expect(() => new PackageInput().add(name, asset)).toThrow();
});

it("refuses traversal in raw ZIP entries and Unix links", () => {
  const zip = new AdmZip();
  zip.addFile("safe", asset);
  const bytes = zip.toBuffer();
  expect(() => new PackageInput().unzip(Buffer.from(bytes.toString("latin1").replaceAll("safe", "../x"), "latin1"))).toThrow();
  zip.getEntries()[0].attr = (0xa1ff << 16) >>> 0;
  expect(() => new PackageInput().unzip(zip.toBuffer())).toThrow(/链接/);
});

it.skipIf(process.platform === "win32")("rejects escaping category and attachment links", async () => {
  const external = path.join(root, ".external");
  await fs.mkdir(external);
  const category = path.join(root, "内容创作");
  await fs.symlink(external, category);
  await expect(importMarkdownSkill(input)).rejects.toThrow(/链接/);
  expect(await fs.readdir(external)).toEqual([]);
  await fs.unlink(category);
  const {entry} = await importMarkdownSkill(input);
  await fs.symlink(external, path.join(path.dirname(entry), "escape"));
  await expect(exportPackage(root, path.dirname(entry))).rejects.toThrow(/链接/);
});

it("refuses a Pi source outside the package", () => {
  const files = new Map([["package.json", Buffer.from('{"pi":{"skills":["../elsewhere"]}}')], ["SKILL.md", raw]]);
  expect(() => packageChoices(files)).toThrow(/路径/);
});
