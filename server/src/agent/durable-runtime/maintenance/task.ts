import { defineTask } from "@earendil-works/pi-durable";

export type Ticket = { batchId: string; grant: string; dueAt: number };
export type Work = {
  authorized(grant: string): boolean;
  // A crash before "ack" can replay a call. Effects must be idempotent by batchId.
  run(batchId: string, signal: AbortSignal): Promise<void>;
  signal?: AbortSignal;
};

type Checkpoint = { phase: "plan" } | { phase: "run" } | { phase: "ack" };
const abort = () => ({ status: "terminal", outcome: { status: "aborted" } }) as const;

export function allowed(work: Work, grant: string) {
  try {
    return !work.signal?.aborted && work.authorized(grant);
  } catch {
    // Pi persists the message of an unhandled phase error.
    throw Error("Maintenance authorization unavailable");
  }
}

export function maintenanceTask(work: Work) {
  return defineTask<Ticket, Checkpoint, null>({
    name: "mira.memory.maintenance",
    version: 1,
    initial: () => ({ phase: "plan" }),
    phases: {
      plan({ input }, runtime, ctx) {
        if (!allowed(work, input.grant)) return runtime.commit(abort, ctx);
        return runtime.sleepUntil(input.dueAt, { phase: "run" }, ctx);
      },
      async run({ input }, runtime, ctx) {
        if (!allowed(work, input.grant)) return runtime.commit(abort, ctx);
        try {
          await work.run(input.batchId, runtime.signal);
        } catch {
          // Never serialize host error details or provider data in a Pi receipt.
          runtime.signal.throwIfAborted();
          return runtime.commit(() => ({
            status: "terminal",
            outcome: { status: "failed", error: { message: "Maintenance operation failed" } },
          }), ctx);
        }
        await runtime.commit(() => ({ status: "running", checkpoint: { phase: "ack" } }), ctx);
      },
      ack({ input }, runtime, ctx) {
        return runtime.commit(() => allowed(work, input.grant)
          ? { status: "terminal", outcome: { status: "completed", result: null } }
          : abort(), ctx);
      },
    },
    abort: (_, runtime, ctx) => runtime.commit(abort, ctx),
  });
}
