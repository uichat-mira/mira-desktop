import { randomUUID } from "node:crypto";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { isAppError } from "@/utils/errors";
import { createRouteError } from "@/utils/route-errors";
import { PreviewRuntime, type PreviewHead } from "./role-preview-runtime";

const IDLE_MS = 15 * 60_000;
const MAX_TURNS = 20;
// MemoryStorage also owns abandoned branches. Count failed attempts and
// regenerations, not just visible turns, until the Harness is released.
const MAX_ATTEMPTS = 40;
const MAX_PER_USER = 4;
const MAX_SESSIONS = 16;

export type PreviewCommand = { id: string; revision: number; retry?: true };
type Session = {
  owner: number;
  identity: string;
  runtime: PreviewRuntime;
  revision: number;
  turns: number;
  attempts: number;
  lastQuestion?: string;
  previous?: PreviewHead;
  current?: PreviewHead;
  running?: { cancel: AbortController; done: Promise<void> };
  timer?: NodeJS.Timeout;
  expires: number;
};

export const expiredPreview = () => createRouteError({
  statusCode: 409, code: "ROLE_PREVIEW_EXPIRED", message: "The preview has expired or its settings changed.",
});
export const previewLimit = () => createRouteError({
  statusCode: 409, code: "ROLE_PREVIEW_LIMIT", message: "Preview limit reached. Clear the preview and start again.",
});
const conflict = () => createRouteError({
  statusCode: 409, code: "ROLE_PREVIEW_CONFLICT", message: "This turn is in progress or has already changed.",
});

type Generate<T> = (runtime: PreviewRuntime, identity: string, signal: AbortSignal, parent?: PreviewHead) =>
  Promise<{ head: PreviewHead; reply: T }>;

// Owned by one Fastify instance. Only the server can choose a Pi parent.
export class PreviewSessions {
  private readonly sessions = new Map<string, Session>();

  private idle(id: string, state: Session) {
    state.expires = Date.now() + IDLE_MS;
    state.timer = setTimeout(() => void this.close(state.owner, id), IDLE_MS);
    state.timer.unref();
  }

  open(owner: number, identity: string) {
    if (this.sessions.size >= MAX_SESSIONS ||
      [...this.sessions.values()].filter(s => s.owner === owner).length >= MAX_PER_USER) throw previewLimit();
    const id = randomUUID();
    const state: Session = {
      owner, identity, runtime: new PreviewRuntime(), revision: 0, turns: 0, attempts: 0, expires: 0,
    };
    this.sessions.set(id, state);
    this.idle(id, state);
    return { id, revision: 0, turns: 0 };
  }

  private current(owner: number, id: string, revision: number) {
    const state = this.sessions.get(id);
    if (!state || state.owner !== owner || (!state.running && Date.now() >= state.expires)) throw expiredPreview();
    if (state.revision !== revision) throw conflict();
    return state;
  }

  async stop(owner: number, id: string, revision: number) {
    const state = this.current(owner, id, revision);
    // Fence off a chat request even if Stop reaches the host first.
    state.revision++;
    const running = state.running;
    running?.cancel.abort();
    await running?.done;
    if (!this.sessions.has(id)) throw expiredPreview();
    return { id, revision: state.revision, turns: state.turns };
  }

  async close(owner: number, id: string) {
    const state = this.sessions.get(id);
    if (!state || state.owner !== owner) return;
    this.sessions.delete(id);
    clearTimeout(state.timer);
    state.running?.cancel.abort();
    await state.running?.done;
    await state.runtime.close();
  }

  async shutdown() {
    await Promise.all([...this.sessions].map(([id, state]) => this.close(state.owner, id)));
  }

  async run<T>(owner: number, command: PreviewCommand, question: string, signal: AbortSignal, generate: Generate<T>) {
    const { id, revision, retry } = command;
    const state = this.current(owner, id, revision);
    if (state.running) throw conflict();
    const questionKey = createInvocationInputHash({ question });
    if (retry && state.lastQuestion !== questionKey) throw conflict();
    if (state.attempts >= MAX_ATTEMPTS || (!retry && state.turns >= MAX_TURNS)) throw previewLimit();

    // Claim the revision synchronously, before opening Pi or reading any history.
    const cancel = new AbortController();
    let finish!: () => void;
    state.running = { cancel, done: new Promise<void>(resolve => { finish = resolve; }) };
    clearTimeout(state.timer);
    const stop = AbortSignal.any([signal, cancel.signal]);
    const parent = retry ? state.previous : state.current;
    let invalidated = false;
    try {
      state.attempts++;
      const { head, reply } = await generate(state.runtime, state.identity, stop, parent);
      stop.throwIfAborted();
      state.previous = parent;
      state.current = head;
      state.lastQuestion = questionKey;
      state.revision++;
      if (!retry) state.turns++;
      return { ...reply, session: { id, revision: state.revision, turns: state.turns } };
    } catch (error) {
      invalidated = isAppError(error) && error.code === "ROLE_PREVIEW_EXPIRED";
      throw error;
    } finally {
      state.running = undefined;
      finish();
      // Stop is an explicit server command. A broken transport cannot
      // confirm delivery and forfeits the session, including earlier turns.
      if (invalidated || signal.aborted) await this.close(owner, id);
      else if (this.sessions.has(id)) this.idle(id, state);
    }
  }
}
