import { ensureWorkbenchHome } from "@/app/workbench/builtins";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";

export const CHAT_WORKBENCH_WELCOME_SESSION_ID = "chat:welcome";

export const chatWorkbenchThreadSessionId = (threadId: string) =>
  `chat:thread:${threadId}`;

export function activateExistingChatWorkbenchSession(
  runtime: WorkbenchRuntime,
  threadId: string,
) {
  runtime.activateSession(chatWorkbenchThreadSessionId(threadId));
  ensureWorkbenchHome(runtime);
}

export function activateFreshChatWorkbenchWelcomeSession(
  runtime: WorkbenchRuntime,
) {
  runtime.resetSession(CHAT_WORKBENCH_WELCOME_SESSION_ID);
  runtime.activateSession(CHAT_WORKBENCH_WELCOME_SESSION_ID);
  ensureWorkbenchHome(runtime);
}

export function discardDeletedChatWorkbenchSession(
  runtime: WorkbenchRuntime,
  threadId: string,
) {
  const sessionId = chatWorkbenchThreadSessionId(threadId);
  if (runtime.getActiveSessionId() !== sessionId) {
    runtime.resetSession(sessionId);
    return;
  }

  runtime.resetSession(CHAT_WORKBENCH_WELCOME_SESSION_ID);
  runtime.activateSession(CHAT_WORKBENCH_WELCOME_SESSION_ID, {
    discardCurrent: true,
  });
  ensureWorkbenchHome(runtime);
}
