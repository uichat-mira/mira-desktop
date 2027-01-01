import assert from "node:assert/strict";
import { open, rm } from "node:fs/promises";
import { test, vi } from "vitest";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { readLogTail, subscribeToLogLines, writeStructuredLog } from "@/logger";

test("writeStructuredLog notifies live subscribers with the written line", () => {
  const seen: string[] = [];
  const unsubscribe = subscribeToLogLines((line) => {
    seen.push(line);
  });

  writeStructuredLog("info", {
    msg: "logger subscriber test",
    event: "logger-test",
  });
  unsubscribe();

  assert.equal(seen.length, 1);
  assert.match(seen[0] ?? "", /logger subscriber test/);
});

test("log snapshots read a bounded tail and preserve long UTF-8 lines, CRLF and blank lines", async () => {
  const path = createTimestampedTestArtifactPath("logger", "tail", ".log");
  const file = await open(path, "wx+");
  try {
    assert.deepEqual(await readLogTail(file, 100), []);
    const long = "知屿📖".repeat(20_000);
    await file.writeFile("old\n".repeat(80_000) + long + "\r\n\r\n末行");
    const read = vi.spyOn(file, "read");
    assert.deepEqual(await readLogTail(file, 1), ["末行"]);
    assert.equal(read.mock.calls.length, 1);
    assert.ok(Number(read.mock.calls[0][3]) > 0);
    assert.deepEqual(await readLogTail(file, 2), [long, "末行"]);
    await file.writeFile("\n\n");
    assert.deepEqual(await readLogTail(file, 3), ["old", long, "末行"]);
  } finally {
    await file.close();
    await rm(path);
  }
});
