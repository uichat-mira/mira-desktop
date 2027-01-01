import { createRegistry, defineExtension, defineTask } from "@earendil-works/pi-durable";
import { getSqlite } from "@/db";
import { registerObservation } from "@/memory/learning/register";
import { learnPreference } from "@/memory/learn-preference";
import { openDurableCandidate } from "./session";

type Ticket = { runId: string; epoch: string };
type Checkpoint = { phase: "classify"; attempts: number };
type Verdict = "created" | "skipped" | "exhausted";

// Pi owns attempts and restart. Checkpoint the spend BEFORE a provider call,
// so repeated crashes cannot turn a single preference into unlimited work.
const Preference = defineTask<Ticket, Checkpoint, Verdict>({
  name: "mira.preference",
  version: 1,
  initial: () => ({ phase: "classify", attempts: 0 }),
  phases: {
    async classify(task, runtime, ctx) {
      const { runId, epoch } = task.input;
      const { attempts } = task.state.checkpoint;
      const finish = (result: Verdict) =>
        runtime.commit(
          () => ({ status: "terminal", outcome: { status: "completed", result } }),
          ctx,
        );
      if (attempts >= 2) return finish("exhausted");
      const checkpoint = { phase: "classify" as const, attempts: attempts + 1 };
      await runtime.commit(() => ({ status: "running", checkpoint }), ctx);
      let verdict: Verdict;
      try {
        verdict = await learnPreference(
          runId,
          epoch,
          AbortSignal.any([runtime.signal, AbortSignal.timeout(20000)]),
        );
      } catch {
        runtime.signal.throwIfAborted();
        if (attempts === 0) return runtime.commit(() => ({ status: "running", checkpoint }), ctx);
        verdict = "exhausted";
      }
      return finish(verdict);
    },
  },
  abort: (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

const active = new Map<string, Promise<void>>();

async function settle(runId: string, storageRoot: string) {
  const db = getSqlite();
  const row = db
    .prepare(
      "SELECT user_id AS userId,preference_grant AS epoch,status FROM agent_runs WHERE id=? AND preference_grant IS NOT NULL",
    )
    .get(runId) as { userId: number; epoch: string; status: string } | undefined;
  if (!row || !["completed", "failed", "cancelled", "blocked"].includes(row.status)) return;
  if (row.status === "completed" && row.epoch.startsWith("{")) {
    // A host-issued observation is local bookkeeping. Never reopen a chat
    // or start the single-statement classifier for this kind of marker.
    await registerObservation(row.userId, runId, JSON.parse(row.epoch));
  } else if (row.status === "completed") {
    const registry = createRegistry();
    registry.install(defineExtension({ name: "mira.preference", tasks: [Preference] }));
    // Never reopen the primary agent, its tools, or a generation on startup.
    // The sole allowed task calls the account's auxiliary model itself.
    const session = await openDurableCandidate({
      storageRoot,
      owner: { runId, userId: row.userId },
      model: null,
      registry,
      models: () => {
        throw Error("No generation in a completed preference session");
      },
    });
    try {
      const { harness, conversation, context } = session;
      const live = await harness.inspect(context);
      if (
        live.submissions.length ||
        live.tasks.some(({ record }) => record.kind !== Preference.definition.name)
      )
        throw Error("Durable conversation still has primary work");
      const task = await conversation.commit(async (tx) => {
        const input = await tx.submissionByRequest(conversation.id, runId);
        if (input?.status !== "done" || input.type !== "input") throw Error("No committed answer");
        const prior = (
          await tx.scanTasks(
            { conversationId: conversation.id, kind: Preference.definition.name },
            1,
          )
        ).items[0];
        return (
          prior?.id ??
          tx.createTask(
            Preference,
            { runId, epoch: row.epoch },
            { ownership: { kind: "conversation" }, background: true },
          )
        );
      }, context);
      const result = await harness.waitForTask(task, context);
      if (
        result.state.outcome.status !== "completed" ||
        result.state.outcome.result === "exhausted"
      )
        console.warn("Preference task ended without saving");
    } finally {
      await session.close();
    }
  }
  db.prepare("UPDATE agent_runs SET preference_grant=NULL WHERE id=? AND preference_grant=?").run(
    runId,
    row.epoch,
  );
}

export function finishPreference(runId: string, storageRoot: string) {
  const pending = active.get(runId);
  if (pending) return pending;
  const work = settle(runId, storageRoot).finally(() => active.delete(runId));
  active.set(runId, work);
  return work;
}

// Covers death after publishing the answer but before creating the Pi task,
// during a phase, or between committing the memory and acknowledging the task.
// Single-turn tasks retain their startup path. Observation recovery waits
// for Electron to restore the matching owner instead of spending a grant
// in the gap between opening SQLite and receiving the live login.
export async function recoverPreferences(storageRoot: string, owner?: number) {
  const filter = owner === undefined
    ? "preference_grant NOT LIKE '{%'"
    : "preference_grant LIKE '{%' AND user_id=?";
  const ids = getSqlite()
    .prepare(`SELECT id FROM agent_runs WHERE preference_grant IS NOT NULL
      AND status IN ('completed','failed','cancelled','blocked') AND ${filter}`)
    .all(...(owner === undefined ? [] : [owner])) as { id: string }[];
  for (const { id } of ids) {
    try {
      await finishPreference(id, storageRoot);
    } catch {
      console.warn("Could not reopen a completed preference task");
    }
  }
}
