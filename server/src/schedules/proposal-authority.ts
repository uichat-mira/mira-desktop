import type { DurableHostContext } from "@/agent/durable-runtime/host-context";
import { agentRunStore } from "@/agent/run-store";
import { getSqlite } from "@/db";
import { verifyScheduleLogin } from "@/db/auth.db";
import { currentLocalChatSession } from "@/services/chujie-observation.service";
import { isAppError } from "@/utils/errors";
import { currentScheduleSession } from "./session";

// An unbound Desktop login may still chat. Only omit the optional capability
// on an authorization failure, not on an unrelated database failure.
function sessionId(owner: number, login?: ReturnType<typeof verifyScheduleLogin>) {
  try {
    return currentScheduleSession(getSqlite(), owner, login);
  } catch (error) {
    if (!isAppError(error) || error.statusCode !== 403) throw error;
  }
}

export function localScheduleAuthor(owner: number, token: string) {
  const login = verifyScheduleLogin(token);
  if (!login || login.owner !== owner) return;
  const id = sessionId(owner, login);
  return id ? { profileId: login.profileId, sessionId: id } : undefined;
}

// The frozen identity is a restriction, never proof of a live session.
export function proposalAuthor(state: Pick<DurableHostContext, "runId" | "userId" | "threadId">) {
  const current = currentLocalChatSession();
  if (!current || current.userId !== state.userId || current.threadId !== state.threadId) return;
  const run = agentRunStore.get(state.runId);
  const input = run?.runtimeInput;
  const author = input?.localScheduleAuthor;
  if (run?.status !== "running" || run.threadId !== current.threadId || run.userId !== current.userId ||
      !input?.durableCandidate || input.memoryScope?.temporary || input.channelAccess || input.scheduleSource ||
      !author || current.profileId !== author.profileId || author.sessionId !== sessionId(current.userId)) return;
  return author;
}
