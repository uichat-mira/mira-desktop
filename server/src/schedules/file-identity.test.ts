import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { expect, it } from "vitest";
import { boundedPreview, workspaceResourceKey } from "@/services/workspace-files.service";

const target = { source: { threadId: "source" }, scopeKey: "scope", relativePath: "note.txt" };
const real = "/workspace/note.txt";
const stat = statSync(import.meta.filename);
const snapshot = (ino: number) => Object.assign(statSync(import.meta.filename), { dev: 1, ino });

it("distinguishes adjacent 64-bit file IDs even with the same path and creation time", () => {
  const ino = 0x0051_0000_0001_1230n;
  expect(Number(ino)).toBe(Number(ino + 1n));
  const key = (id: bigint) => workspaceResourceKey({
    target, real, stat: snapshot(Number(id)), identity: { dev: 1n, ino: id },
  });
  expect(key(ino)).not.toBe(key(ino + 1n));
});

it("keeps existing authorization keys for exactly representable file IDs", () => {
  const identity = { dev: 1n, ino: 42n };
  const previous = JSON.stringify([target.scopeKey, real, 1, 42, stat.birthtimeMs]);
  expect(workspaceResourceKey({ target, real, stat: snapshot(42), identity }))
    .toBe(createHash("sha256").update(previous).digest("hex"));
});

it("refuses an opened descriptor when only the old numeric snapshot matches", async () => {
  const { dev, ino } = statSync(import.meta.filename, { bigint: true });
  await expect(boundedPreview({
    real: import.meta.filename,
    realRoot: import.meta.dirname,
    rootStat: statSync(import.meta.dirname),
    target,
    node: { kind: "file", relativePath: target.relativePath },
    stat,
    identity: { dev, ino: ino + 1n },
  })).rejects.toMatchObject({ statusCode: 403 });
});
