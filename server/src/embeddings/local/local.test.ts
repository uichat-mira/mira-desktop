import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { setTimeout as wait } from "node:timers/promises";
import { builtInProvider } from "./provider";
import { LocalInference } from "./inference";

it("loads the real CPU model once on demand, shares work, then exits and restarts", async () => {
  const runtime = new LocalInference(100);
  const memory = builtInProvider(runtime);
  const atlas = builtInProvider(runtime);
  expect(runtime.running).toBe(false);
  expect(memory.descriptor.fingerprint).toBe(
    "embedding/builtin/bge-small-zh-v1.5/d512/v1/endpoint-" +
      createHash("sha256").update("onnx-int8-15b717c3/cls-512-v1").digest("hex"),
  );
  const original = "演示首选深色投影主题";
  const a = atlas.embed(Array(9).fill(original));
  const b = memory.embed([original]);
  await wait(110);
  expect(runtime.running).toBe(true);
  const [many, [one]] = await Promise.all([a, b]);
  expect(many).toHaveLength(9);
  expect(many[0]).toEqual(one);
  expect(one.length).toBe(512);
  expect(Math.hypot(...one)).toBeCloseTo(1, 5);
  expect(memory.stats.textsSent).toBe(1);
  expect(atlas.stats.textsSent).toBe(9);
  await wait(160);
  expect(runtime.running).toBe(false);
  const controller = new AbortController();
  const pending = memory.embed([original], controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect((await atlas.embed([original]))[0]).toEqual(one);
  await wait(160);
  expect(runtime.running).toBe(false);
}, 20000);
