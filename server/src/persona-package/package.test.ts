import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import AdmZip from "adm-zip";
import sharp from "sharp";
import { expect, it } from "vitest";
import { limits } from "./archive.js";
import {
  exportPersonaPackage, inspectPersonaPackage, readPersonaFile, readSoulDraft,
  type PersonaManifest, type PersonaPackage,
} from "./index.js";

const minimal: PersonaManifest = {
  schemaVersion: 1,
  packageId: "io.example.sylvie",
  version: "1.0.0",
  name: "希尔薇",
  files: { soul: "SOUL.md" },
};
const sample: PersonaPackage = {
  manifest: {
    ...minimal, author: "Example Studio", locale: "zh-CN",
    files: { ...minimal.files, identity: "IDENTITY.md", style: "STYLE.md", examples: ["examples/review.md"] },
  },
  soul: "\uFEFF# 设定\r\n\r\n平等讨论。  \r\n",
  identity: "我叫希尔薇。",
  style: "  提醒我时先讲风险。\n",
  examples: [{ path: "examples/review.md", text: "问：有风险吗？\n答：先看证据。\n" }],
};

function makeZip(manifest: unknown = minimal, soul: Buffer | string = "正文", extras: Record<string, Buffer | string> = {}) {
  const zip = new AdmZip();
  zip.addFile("manifest.json", Buffer.from(typeof manifest === "string" ? manifest : JSON.stringify(manifest)));
  zip.addFile("SOUL.md", Buffer.from(soul));
  for (const [name, data] of Object.entries(extras)) zip.addFile(name, Buffer.from(data));
  return zip.toBuffer();
}

it("preserves text including BOM, CRLF and spaces and identifies only changed entries", async () => {
  const preview = await inspectPersonaPackage(await exportPersonaPackage(sample));
  expect(preview).toMatchObject(sample);
  expect(await inspectPersonaPackage(await exportPersonaPackage(preview))).toMatchObject(sample);
  const changed = await inspectPersonaPackage(await exportPersonaPackage({ ...preview, style: "改版" }));
  expect(changed.sha256).not.toBe(preview.sha256);
  expect(changed.entries.filter((e, i) => e.sha256 !== preview.entries[i].sha256).map(e => e.path))
    .toEqual(["STYLE.md"]);
  expect(preview).not.toHaveProperty("personaId");
  const draft = readSoulDraft(Buffer.from(sample.soul));
  expect(draft).toMatchObject({ kind: "draft", soul: sample.soul });
  expect(draft).not.toHaveProperty("manifest");
  expect((await inspectPersonaPackage(await exportPersonaPackage({ manifest: minimal, soul: draft.soul }))).soul)
    .toBe(sample.soul);
});

it("exports only the declared public fields and files, retaining deliberate author text", async () => {
  const privateFields = Object.fromEntries([
    "personaId", "revisionId", "interactionPreferences", "memory", "utterances", "chat",
    "model", "apiKey", "grants", "runSnapshot", "tools",
  ].map(name => [name, "PRIVATE_SENTINEL_" + name]));
  const input = {
    ...sample, ...privateFields, soul: "手写的私人信息会原样保留",
    manifest: { ...sample.manifest, ...privateFields, files: { ...sample.manifest.files, ...privateFields } },
    examples: [...sample.examples!, { path: "examples/private.md", text: "PRIVATE_SENTINEL" }],
    avatar: Buffer.from("PRIVATE_SENTINEL"),
  };
  const zip = new AdmZip(await exportPersonaPackage(input));
  const entries = zip.getEntries();
  expect(entries.map(e => e.entryName).sort()).toEqual(
    ["IDENTITY.md", "SOUL.md", "STYLE.md", "examples/review.md", "manifest.json"],
  );
  for (const entry of entries) expect(entry.getData().toString()).not.toContain("PRIVATE_SENTINEL");
  expect(JSON.parse(zip.readAsText("manifest.json"))).toEqual(sample.manifest);
  expect(zip.readAsText("SOUL.md")).toBe(input.soul);
});

it.each([
  { ...minimal, schemaVersion: 2 },
  { ...minimal, author: "https://example.invalid" },
  { ...minimal, tools: ["terminal"] },
  { ...minimal, files: { ...minimal.files, action: "hook.js" } },
  { ...minimal, files: { ...minimal.files, identity: "IDENTITY.md" } },
  { ...minimal, files: { ...minimal.files, avatar: "https://example.invalid/a.png" } },
  { ...minimal, files: { ...minimal.files, examples: ["examples/nul.md"] } },
  { ...minimal, files: { ...minimal.files, examples: ["examples/A.md", "examples/a.md"] } },
  JSON.stringify(minimal).replace('"schemaVersion":1', '"schemaVersion":2,"schema\\u0056ersion":1'),
  "{",
])("rejects invalid manifest %#", async manifest => {
  await expect(inspectPersonaPackage(makeZip(manifest))).rejects.toThrow();
});

it.each(["<script>alert(0)</script>", "![x](//bad)", "https://example.invalid", "[link](javascript:void)",
  "<img src=x>", " \r\n ", "\0", Buffer.from([0xff, 0xfe])])("rejects invalid draft and package text %#", async text => {
  expect(() => readSoulDraft(Buffer.from(text))).toThrow();
  await expect(inspectPersonaPackage(makeZip(minimal, text))).rejects.toThrow();
});

it("rejects unlisted scripts, raw path confusion, links, aliases and damaged data", async () => {
  await expect(inspectPersonaPackage(makeZip(minimal, "正文", { "hook.js": "alert()" }))).rejects.toThrow();
  const base = makeZip();
  const local = new AdmZip(base).getEntry("SOUL.md")!.header.offset;
  const central = base.lastIndexOf("SOUL.md") - 46;
  for (const replacement of ["../a.md", "..\\a.md", "/tmp.md", "C:\\x.md", "SOUL.MD"]) {
    const zip = Buffer.from(base);
    zip.write(replacement, local + 30);
    zip.write(replacement, central + 46);
    await expect(inspectPersonaPackage(zip)).rejects.toThrow();
  }
  const duplicate = makeZip(minimal, "正文", { "FAKE.md": "附件" });
  duplicate.write("SOUL.md", duplicate.indexOf("FAKE.md"));
  duplicate.write("SOUL.md", duplicate.lastIndexOf("FAKE.md"));
  await expect(inspectPersonaPackage(duplicate)).rejects.toThrow(/重复/);
  const link = Buffer.from(base);
  link.writeUInt16LE(0xa1ff, central + 40);
  await expect(inspectPersonaPackage(link)).rejects.toThrow(/链接/);
  const localAlias = Buffer.from(base);
  localAlias.write("../a.md", local + 30);
  await expect(inspectPersonaPackage(localAlias)).rejects.toThrow(/不一致/);
  const corrupted = Buffer.from(base);
  corrupted[local + 30 + 7] ^= 0x20;
  await expect(inspectPersonaPackage(corrupted)).rejects.toThrow();
  await expect(inspectPersonaPackage(base.subarray(0, -1))).rejects.toThrow();
});

it("bounds declared entry count, per-file size, aggregate bytes and actual inflation", async () => {
  const full = "x".repeat(limits.markdown);
  expect(readSoulDraft(Buffer.from(full)).bytes).toBe(limits.markdown);
  await expect(inspectPersonaPackage(makeZip(minimal, full + "!"))).rejects.toThrow(/过大/);
  const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => ["examples/" + i + ".md", "x"]));
  await expect(inspectPersonaPackage(makeZip(minimal, full, many))).rejects.toThrow(/条目数/);
  const large = Object.fromEntries(Array.from({ length: 7 }, (_, i) => ["examples/" + i + ".md", full]));
  const manifest = { ...minimal, files: { ...minimal.files, examples: Object.keys(large) } };
  await expect(inspectPersonaPackage(makeZip(manifest, full, large))).rejects.toThrow(/总量/);
  const understated = makeZip(minimal, full);
  const offset = new AdmZip(understated).getEntry("SOUL.md")!.header.offset;
  understated.writeUInt32LE(8, offset + 22);
  understated.writeUInt32LE(8, understated.lastIndexOf("SOUL.md") - 46 + 24);
  await expect(inspectPersonaPackage(understated)).rejects.toMatchObject({ code: "ERR_BUFFER_TOO_LARGE" });
  await expect(inspectPersonaPackage(Buffer.alloc(limits.archive + 1))).rejects.toThrow();
});

it.each(["png", "webp"] as const)("checks static %s, dimensions and strips private image metadata", async format => {
  const avatar = ("avatar." + format) as "avatar.png" | "avatar.webp";
  const manifest = { ...minimal, files: { ...minimal.files, avatar } };
  const image = sharp({ create: { width: 16, height: 16, channels: 3, background: "blue" } });
  const source = await image.toFormat(format).withExif({ IFD0: { Artist: "PRIVATE_SENTINEL" } }).toBuffer();
  expect(source.includes("PRIVATE_SENTINEL")).toBe(true);
  const zip = await exportPersonaPackage({ manifest, soul: "原文", avatar: source });
  expect(new AdmZip(zip).readFile(avatar)!.includes("PRIVATE_SENTINEL")).toBe(false);
  const preview = await inspectPersonaPackage(zip);
  expect((await sharp(preview.avatar).metadata()).format).toBe(format);
  await expect(inspectPersonaPackage(makeZip(manifest, "正文", { [avatar]: "<svg/>" }))).rejects.toThrow();
  const large = await sharp({ create: { width: 1025, height: 1024, channels: 3, background: "blue" } })
    .toFormat(format).toBuffer();
  await expect(inspectPersonaPackage(makeZip(manifest, "正文", { [avatar]: large }))).rejects.toThrow();
});

it("rejects an animated WebP even when its name and media type match", async () => {
  const frames = Buffer.from([255, 0, 0, 0, 0, 255]);
  const animation = await sharp(frames, { raw: { width: 1, height: 2, channels: 3, pageHeight: 1 } })
    .webp().toBuffer();
  const manifest = { ...minimal, files: { ...minimal.files, avatar: "avatar.webp" } };
  await expect(inspectPersonaPackage(makeZip(manifest, "正文", { "avatar.webp": animation })))
    .rejects.toThrow(/动画/);
});

it("reopens only explicit local files and never extracts even a rejected archive", async () => {
  const root = resolve(import.meta.dirname, "../../../.test-artifact");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "persona-785-"));
  try {
    const path = join(dir, "demo.mira-persona");
    const soul = join(dir, "SOUL.md");
    await writeFile(path, await exportPersonaPackage(sample));
    await writeFile(soul, sample.soul);
    const first = await readPersonaFile(path);
    expect(await readPersonaFile(path)).toEqual(first);
    expect(await readPersonaFile(soul)).toEqual(readSoulDraft(Buffer.from(sample.soul)));
    if (process.platform !== "win32") {
      const link = join(dir, "link.mira-persona");
      await symlink(path, link);
      await expect(readPersonaFile(link)).rejects.toThrow(/常规文件/);
    }
    const before = await readdir(dir);
    await writeFile(path, makeZip(minimal, "正文", { "unknown.md": "不允许" }));
    await expect(readPersonaFile(path)).rejects.toThrow();
    expect(await readdir(dir)).toEqual(before);
    await writeFile(path, await exportPersonaPackage({ ...sample, soul: "修改过" }));
    expect((await readPersonaFile(path)).sha256).not.toEqual(first.sha256);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
