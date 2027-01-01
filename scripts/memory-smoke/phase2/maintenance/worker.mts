// Run only under restart.test.ts. Crashes kill this short-lived process, never the host.
import assert from "node:assert/strict";
import { existsSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Socket } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { openDurableDriver } from "../../../../server/src/agent/durable-runtime/driver.ts";
import { openMaintenance } from "../../../../server/src/agent/durable-runtime/maintenance/index.ts";

const [mode, json] = process.argv.slice(2);
const input = JSON.parse(json);
const file = path.join(input.storageRoot, "memory-maintenance", input.userId + ".sqlite");
const trace = (event: string) => writeSync(1, event + "\n");

// Synchronous output survives an immediate SIGKILL. The parent also checks
// that the matching task state is durable, independently of this observation.
function crash(point: string): never {
  trace("cut:" + point);
  process.kill(process.pid, "SIGKILL");
  throw Error("SIGKILL did not terminate fixture");
}

Socket.prototype.connect = () => {
  trace("unexpected-network");
  throw Error("Network access in a maintenance session");
};

function phase() {
  if (!existsSync(file)) return;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const row = db.prepare(
      "SELECT record->>'$.state.checkpoint.phase' AS phase FROM tasks WHERE status='running'",
    ).get();
    return row?.phase;
  } finally {
    db.close();
  }
}

if (mode === "foreign") {
  // Use the server's Pi package. The workspace scripts do not own a Pi dependency.
  const server = createRequire(path.join(process.cwd(), "package.json"));
  const pi = await import(pathToFileURL(server.resolve("@earendil-works/pi-durable")).href);
  const registry = pi.createRegistry();
  const foreign = pi.defineTask({
    name: "mira.preference", version: 1, initial: () => ({ phase: "classify" }),
    phases: { classify: async () => crash("foreign") },
    abort: async () => { throw Error("unexpected abort"); },
  });
  registry.install(pi.defineExtension({ name: "mira.preference", tasks: [foreign] }));
  const { harness, context } = await openDurableDriver(
    path.dirname(file), path.basename(file), "create-or-open",
    { registry, models: () => { throw Error("no model"); } },
  );
  const root = await harness.root(context);
  const task = await root.commit(tx => tx.createTask(foreign, null, {
    ownership: { kind: "conversation" }, background: true,
  }), context);
  await harness.waitForTask(task, context);
  throw Error("foreign task did not hit its checkpoint");
}

const handle = await openMaintenance({
  ...input,
  authorized(grant) {
    if ((mode === "plan" || mode === "ack") && phase() === mode) crash(mode);
    return grant === input.grant;
  },
  async run(batchId, signal) {
    assert.equal(batchId, input.batchId);
    signal.throwIfAborted();
    assert(Date.now() >= input.dueAt);
    if (mode === "run") crash(mode);
    trace("effect");
  },
}).catch(error => {
  if (mode !== "contend" || !/database is locked/i.test(error.message)) throw error;
  trace("locked");
});

if (handle) {
  assert.equal(handle.file, file);
  handle.resume();
  handle.resume();
  if (mode === "sleep") {
    for (;;) {
      const task = await handle.inspect();
      assert(task);
      if (task.state.status === "sleeping") crash(mode);
      assert(Date.now() < input.dueAt);
      await setImmediate();
    }
  }
  trace(await handle.wait());
  await handle.close();
}
