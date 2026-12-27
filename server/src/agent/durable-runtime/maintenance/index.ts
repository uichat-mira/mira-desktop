import path from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry, defineDocFamily, defineExtension, ROOT_CONVERSATION_ID, type Storage, type TaskId,
} from "@earendil-works/pi-durable";
import { openDurableDriver } from "../driver";
import { allowed, maintenanceTask, type Ticket, type Work } from "./task";

type Maintenance = Ticket & Work & { storageRoot: string; userId: number };
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Native batch-to-task reference, created atomically with the Pi task. Reopening
// any earlier batch finds its terminal receipt without scanning previous runs.
const batch = defineDocFamily<{ taskId: TaskId | null }, null>({
  scope: "session", family: true, kind: "mira.memory.batch", version: 1,
  initial: () => ({ taskId: null }),
  checkpointWhen: () => true,
});

function verifyTicket(saved: unknown, ticket: Ticket) {
  if (!saved || typeof saved !== "object" || !("batchId" in saved) || saved.batchId !== ticket.batchId) {
    throw Error("Another maintenance batch is pending");
  }
  if (!("grant" in saved) || saved.grant !== ticket.grant ||
      !("dueAt" in saved) || saved.dueAt !== ticket.dueAt) {
    throw Error("Maintenance ticket changed");
  }
}

// Harness.open itself demotes running tasks to pending. Inspect the locked
// store before that reconciliation, not just before enabling the scheduler.
async function verifyStore(storage: Storage, kind: string, ticket: Ticket) {
  const ctx = BACKGROUND_CONTEXT;
  const roots = await storage.scanConversations({}, 2, undefined, ctx);
  if (roots.items.some(r => r.id !== ROOT_CONVERSATION_ID) ||
      (await storage.scanSubmissions({}, 1, undefined, ctx)).items.length) {
    throw Error("Unexpected work in maintenance store");
  }
  for (const status of ["pending", "running", "waiting", "sleeping", "completing"] as const) {
    const { items } = await storage.scanTasks({ status }, 2, undefined, ctx);
    if (items.length > 1 || items.some(r => r.kind !== kind || !r.background)) {
      throw Error("Unexpected work in maintenance store");
    }
    if (items[0]) verifyTicket(items[0].input, ticket);
  }
}

/** Host-only. The driver owns one account's maintenance store until close. */
export async function openMaintenance(input: Maintenance) {
  const { storageRoot, userId, batchId, dueAt, grant, signal } = input;
  if (!path.isAbsolute(storageRoot) || !Number.isSafeInteger(userId) || userId <= 0 ||
      !Number.isSafeInteger(dueAt) || dueAt < 0 || !uuid.test(batchId) || !uuid.test(grant)) {
    throw Error("Invalid maintenance owner or ticket");
  }

  // Pi 1.8 requires its built-in task definitions even without any model or
  // tools. Install only this extension and validate the store BEFORE resume.
  const ticket = { batchId, dueAt, grant };
  const task = maintenanceTask(input);
  const registry = createRegistry();
  registry.install(defineExtension({ name: task.definition.name, tasks: [task] }));
  const driver = await openDurableDriver(
    path.join(storageRoot, "memory-maintenance"), userId + ".sqlite", "create-or-open",
    { registry, models: () => { throw Error("No generation in maintenance"); } },
    storage => verifyStore(storage, task.definition.name, ticket),
  );
  const { harness, context } = driver;
  try {
    const root = await harness.root(context);
    const active = await harness.inspect(context);
    const agent = await root.agent(context);
    if (agent.model || agent.tools.length) {
      throw Error("Unexpected work in maintenance store");
    }
    const id = await root.commit(async tx => {
      if (await tx.latestEntryId(root.id) !== undefined) throw Error("Unexpected chat history");
      const ref = await tx.doc(batch, batchId, null);
      if (active.tasks.some(({ record }) => record.id !== ref.taskId)) {
        throw Error("Another maintenance batch is pending");
      }
      if (ref.taskId !== null) {
        const prior = await tx.task(ref.taskId);
        if (prior?.kind !== task.definition.name) throw Error("Unexpected work in maintenance store");
        verifyTicket(prior.input, ticket);
        return prior.id;
      }
      const created = await tx.createTask(task, ticket, {
        ownership: { kind: "conversation" }, background: true,
      });
      ref.taskId = created;
      return created;
    }, context);

    const wait = async () => {
      const { state } = await harness.waitForTask(id, context);
      const status = state.outcome.status;
      if (status !== "completed" && status !== "aborted") throw Error("Maintenance failed: " + status);
      return status;
    };
    const cancel = async () => {
      await harness.abortTask(id, context);
      await wait();
    };
    let revocation: Promise<void> | undefined;
    const onLogout = () => {
      revocation = cancel();
      // The handle's close joins this operation and surfaces any error.
      void revocation.catch(() => driver.close());
    };
    if (!allowed(input, grant)) await cancel();
    else {
      signal?.addEventListener("abort", onLogout, { once: true });
      harness.resume();
    }
    return {
      file: driver.file,
      wait, cancel,
      resume: () => harness.resume(),
      inspect: () => harness.getTask(id, context),
      async close() {
        signal?.removeEventListener("abort", onLogout);
        try { await revocation; }
        finally { await driver.close(); }
      },
    };
  } catch (error) {
    await driver.close();
    throw error;
  }
}
