import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getTestArtifactDir } from "@/test-support/artifacts";
import { openMaintenance } from "./index";

let storageRoot: string;
beforeEach(() => {
  storageRoot = mkdtempSync(path.join(getTestArtifactDir("durable"), "maintenance-"));
});
afterEach(() => rmSync(storageRoot, { recursive: true, force: true }));

const ticket = () => ({
  storageRoot, userId: 7, grant: randomUUID(), batchId: randomUUID(), dueAt: Date.now(),
  authorized: () => true,
  run: async () => {},
});

it("does not allow a caller to select storage by path, owner alias or free-text ticket", async () => {
  for (const value of [
    { storageRoot: "." }, { userId: -1 }, { userId: 1.5 }, { batchId: "not-an-id" },
    { grant: "private body" }, { dueAt: NaN },
  ]) {
    await expect(openMaintenance({ ...ticket(), ...value })).rejects.toThrow("Invalid maintenance");
  }
});

it("only drives one batch per account and deduplicates an earlier terminal receipt", async () => {
  const seen: string[] = [];
  const run = async (batch: string) => { seen.push(batch); };
  const a = { ...ticket(), run };
  const b = { ...ticket(), run };
  const parked = { ...ticket(), dueAt: Date.now() + 60_000, run };
  const first = await openMaintenance(parked);
  try {
    await expect(openMaintenance(b)).rejects.toThrow("already open");
    await expect(first.inspect()).resolves.toMatchObject({ input: { batchId: parked.batchId } });
  } finally {
    await first.close();
  }
  await expect(openMaintenance(b)).rejects.toThrow("Another maintenance batch");
  const reopened = await openMaintenance(parked);
  try {
    await reopened.cancel();
  } finally {
    await reopened.close();
  }
  for (const input of [a, b, a]) {
    const handle = await openMaintenance(input);
    try {
      expect(await handle.wait()).toBe("completed");
    } finally {
      await handle.close();
    }
  }
  expect(seen).toEqual([a.batchId, b.batchId]);
});

it.each(["authorization", "work"])("does not persist a private %s exception on failure", async stage => {
  const marker = "synthetic-private-text";
  const fail = () => { throw Error(marker); };
  let active = false;
  const handle = await openMaintenance({
    ...ticket(),
    authorized: () => stage === "authorization" && active ? fail() : true,
    async run() {
      active = true;
      if (stage === "work") fail();
    },
  });
  try {
    await expect(handle.wait()).rejects.toThrow("Maintenance failed");
    const record = await handle.inspect();
    expect(record?.state.status).toBe("terminal");
    expect(JSON.stringify(record)).not.toContain(marker);
  } finally {
    await handle.close();
  }
});
