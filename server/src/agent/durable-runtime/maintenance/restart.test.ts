import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, MemoryStorage, type RegistryReader } from "@earendil-works/pi-durable";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getTestArtifactDir } from "@/test-support/artifacts";
import { openMaintenance } from "./index.js";

const server = fileURLToPath(new URL("../../../../", import.meta.url));
const worker = path.resolve(server, "../scripts/memory-smoke/phase2/maintenance/worker.mts");

let storageRoot: string;
beforeEach(() => {
  storageRoot = mkdtempSync(path.join(getTestArtifactDir("maintenance"), "pi-"));
});
afterEach(() => rmSync(storageRoot, { recursive: true, force: true }));

const issue = (dueAt = Date.now()) => ({
  storageRoot, userId: 798, grant: randomUUID(), batchId: randomUUID(), dueAt,
});
type Batch = ReturnType<typeof issue>;

function drive(input: Batch, point: "plan" | "sleep" | "run" | "ack" | "finish" | "contend" | "foreign") {
  const result = spawnSync(process.execPath, ["--import", "tsx", worker, point, JSON.stringify(input)], {
    cwd: server, encoding: "utf8", timeout: 15_000, killSignal: "SIGKILL",
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_NO_WARNINGS: "1" },
  });
  if (result.error) throw result.error;
  const events = result.stdout.trim().split("\n");
  if (point === "finish" || point === "contend") {
    expect(result.status, result.stderr).toBe(0);
  } else {
    expect(events.at(-1), result.stderr).toBe("cut:" + point);
    expect(result.status).not.toBe(0);
    if (process.platform !== "win32") expect(result.signal).toBe("SIGKILL");
  }
  if (process.env.MIRA_PHASE2_TRACE === "1") {
    console.log("maintenance process", JSON.stringify({ point, events, signal: result.signal }));
  }
  return events;
}

// Read committed Pi data from another process, not the driver's in-memory view.
function receipt({ userId, batchId, grant, dueAt }: Batch) {
  const file = path.join(storageRoot, "memory-maintenance", userId + ".sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tasks = db.prepare("SELECT record FROM tasks").all();
    expect(tasks).toHaveLength(1);
    const task = JSON.parse(String(tasks[0].record));
    expect(task.kind).toBe("mira.memory.maintenance");
    expect(task.background).toBe(true);
    const records = db.prepare(
      "SELECT d.kind, r.content FROM documents d JOIN document_revisions r ON d.id=r.document_id",
    ).all();
    const documents = Object.fromEntries(records.map(r => [String(r.kind), JSON.parse(String(r.content))]));
    expect(documents["pi.agent"]).toEqual({});
    expect(documents["pi.usage"]).toEqual({ models: {}, tools: {} });
    expect(documents["mira.memory.batch"]).toEqual({ taskId: task.id });
    expect(task.input).toEqual({ batchId, grant, dueAt });
    expect(db.prepare("SELECT 1 FROM submissions UNION ALL SELECT 1 FROM entries").all()).toEqual([]);
    if (process.env.MIRA_PHASE2_TRACE === "1") {
      console.log("maintenance", JSON.stringify({ id: task.id, state: task.state }));
    }
    return task;
  } finally {
    db.close();
  }
}

// Pi 1.8 requires the three built-in *definitions*, even if no tools or
// generation are configured. Keep that distinction executable on upgrades.
it("reproduces the upstream rejection of a registry without core task definitions", async () => {
  const storage = new MemoryStorage();
  const registry: RegistryReader = {
    snapshot: () => ({
      installed: () => [], extension: () => undefined, sections: () => [],
      tools: () => [], tasks: () => [], task: () => undefined,
    }),
    subscribe: () => () => {},
  };
  try {
    await expect(Harness.open(storage, {
      registry,
      models: () => { throw Error("no model bound"); },
    }, BACKGROUND_CONTEXT)).rejects.toThrow(/Registry lacks built-in tasks pi.generation, pi.tool, pi.compaction/);
  } finally {
    await storage.close(BACKGROUND_CONTEXT);
  }
});

it("rejects an interrupted foreign task without even resetting its running checkpoint", async () => {
  const batch = issue();
  expect(drive(batch, "foreign")).toEqual(["cut:foreign"]);
  const file = path.join(batch.storageRoot, "memory-maintenance", batch.userId + ".sqlite");
  const records = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare("SELECT kind, status, record FROM tasks").all();
    } finally {
      db.close();
    }
  };
  const before = records();
  expect(before).toMatchObject([{ kind: "mira.preference", status: "running" }]);
  await expect(openMaintenance({
    ...batch, authorized: () => true, run: async () => { throw Error("maintenance ran"); },
  })).rejects.toThrow("Unexpected work in maintenance store");
  expect(records()).toEqual(before);
});

it("continues one Pi task across four process deaths without repeating an acknowledged step", async () => {
  const batch = issue(Date.now() + 5000);
  expect(drive(batch, "plan")).toEqual(["cut:plan"]);
  const first = receipt(batch);
  expect(first.state.status).toBe("running");
  expect(first.state.checkpoint).toEqual({ phase: "plan" });

  expect(drive(batch, "sleep")).toEqual(["cut:sleep"]);
  const sleeping = receipt(batch);
  expect(sleeping.id).toBe(first.id);
  expect(sleeping.state.status).toBe("sleeping");
  expect(sleeping.state.until).toBe(batch.dueAt);
  expect(sleeping.state.checkpoint).toEqual({ phase: "run" });

  expect(Date.now()).toBeLessThan(batch.dueAt);
  expect(drive(batch, "run")).toEqual(["cut:run"]);
  const awake = receipt(batch);
  expect(awake.id).toBe(first.id);
  expect(awake.state.status).toBe("running");
  expect(awake.state.wake).toEqual({ reason: "time" });
  expect(awake.state.checkpoint).toEqual({ phase: "run" });
  for (const changed of [{ grant: randomUUID() }, { batchId: randomUUID() }, { dueAt: batch.dueAt + 1 }]) {
    await expect(openMaintenance({
      ...batch, ...changed, authorized: () => true,
      run: async () => { throw Error("unrelated ticket took ownership"); },
    })).rejects.toThrow(/Maintenance ticket changed|Another maintenance batch/);
    expect(receipt(batch)).toEqual(awake);
  }
  expect(Date.now()).toBeGreaterThanOrEqual(batch.dueAt);

  expect(drive(batch, "ack")).toEqual(["effect", "cut:ack"]);
  const confirming = receipt(batch);
  expect(confirming.id).toBe(first.id);
  expect(confirming.state.status).toBe("running");
  expect(confirming.state.checkpoint).toEqual({ phase: "ack" });

  expect(drive(batch, "finish")).toEqual(["completed"]);
  const done = receipt(batch);
  expect(done.id).toBe(first.id);
  expect(done.state).toMatchObject({ status: "terminal", outcome: { status: "completed" } });
  expect(drive(batch, "finish")).toEqual(["completed"]);
  expect(receipt(batch)).toEqual(done);
}, 35_000);

it("runs an overdue sleeper once after a cold start", async () => {
  const batch = issue(Date.now() + 2000);
  expect(drive(batch, "sleep")).toEqual(["cut:sleep"]);
  expect(receipt(batch).state.status).toBe("sleeping");
  await delay(Math.max(1, batch.dueAt - Date.now() + 5));
  expect(drive(batch, "finish")).toEqual(["effect", "completed"]);
  expect(drive(batch, "finish")).toEqual(["completed"]);
}, 20_000);

it("locks one owner across processes, allows another owner and persists cancellation", async () => {
  const batch = issue(Date.now() + 60_000);
  const effects: string[] = [];
  const callbacks = {
    authorized: (grant: string) => grant === batch.grant,
    run: async (id: string) => { effects.push(id); },
  };
  const handle = await openMaintenance({ ...batch, ...callbacks });
  try {
    expect(drive(batch, "contend")).toEqual(["locked"]);
    const other = await openMaintenance({ ...batch, ...callbacks, userId: 799, dueAt: Date.now() });
    try {
      expect(other.file).not.toBe(handle.file);
      expect(await other.wait()).toBe("completed");
    } finally {
      await other.close();
    }
    await handle.cancel();
    expect(await handle.wait()).toBe("aborted");
  } finally {
    await handle.close();
  }
  expect(effects).toEqual([batch.batchId]);
  expect(drive(batch, "finish")).toEqual(["aborted"]);
  expect(receipt(batch).state.outcome.status).toBe("aborted");
}, 20_000);

it("retires a parked grant after logout even when the owner signs back in", async () => {
  const batch = issue(Date.now() + 60_000);
  expect(drive(batch, "sleep")).toEqual(["cut:sleep"]);
  const sleeping = receipt(batch);
  await expect(openMaintenance({
    ...batch, grant: randomUUID(), authorized: () => true,
    run: async () => { throw Error("different grant took ownership"); },
  })).rejects.toThrow("Maintenance ticket changed");
  expect(receipt(batch)).toEqual(sleeping);
  const handle = await openMaintenance({
    ...batch, authorized: () => false,
    run: async () => { throw Error("retired batch ran"); },
  });
  try {
    expect(await handle.wait()).toBe("aborted");
  } finally {
    await handle.close();
  }
  expect(drive(batch, "finish")).toEqual(["aborted"]);
}, 20_000);

it("passes logout to the active phase and never replays its aborted receipt", async () => {
  const batch = issue();
  const logout = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  let cancelled = 0;
  const handle = await openMaintenance({
    ...batch, signal: logout.signal, authorized: () => true,
    async run(_, signal) {
      entered();
      await new Promise<void>(resolve => signal.addEventListener("abort", () => {
        cancelled++;
        resolve();
      }, { once: true }));
    },
  });
  try {
    const settled = handle.wait();
    await started;
    logout.abort();
    expect(await settled).toBe("aborted");
  } finally {
    await handle.close();
  }
  expect(cancelled).toBe(1);
  expect(drive(batch, "finish")).toEqual(["aborted"]);
}, 20_000);
