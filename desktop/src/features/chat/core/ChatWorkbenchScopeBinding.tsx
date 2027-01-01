"use client";

import { useEffect, useRef } from "react";
import { ensureWorkbenchHome } from "@/app/workbench/builtins";
import {
  WORKBENCH_BOOTSTRAP_SESSION_ID,
} from "@/app/workbench/runtime";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { useChatRuntimeSelector } from "./runtime";
import {
  CHAT_WORKBENCH_WELCOME_SESSION_ID,
  chatWorkbenchThreadSessionId,
} from "./workbenchScope";

export function ChatWorkbenchScopeBinding() {
  const workbench = useWorkbenchRuntime();
  const activeThreadId = useChatRuntimeSelector((state) => state.activeThreadId);
  const temporary = useChatRuntimeSelector(state =>
    state.threads.some(item => item.id === state.activeThreadId && item.metadata?.temporary));
  const temporarySessionRef = useRef<string>();
  const previousThreadIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const previousThreadId = previousThreadIdRef.current;
    const targetSessionId = activeThreadId
      ? temporary ? "chat:temporary:" + activeThreadId : chatWorkbenchThreadSessionId(activeThreadId)
      : CHAT_WORKBENCH_WELCOME_SESSION_ID;
    const currentSessionId = workbench.getActiveSessionId();

    const leaving = temporarySessionRef.current;
    temporarySessionRef.current = temporary ? targetSessionId : undefined;
    if (leaving && leaving !== targetSessionId) {
      // Preserve the original tabs even when the return address is Welcome.
      workbench.activateSession(targetSessionId, { discardCurrent: currentSessionId === leaving });
      if (currentSessionId !== leaving) workbench.resetSession(leaving);
      ensureWorkbenchHome(workbench);
      previousThreadIdRef.current = activeThreadId;
      return;
    }

    if (previousThreadId === undefined) {
      workbench.activateSession(targetSessionId, {
        discardCurrent:
          currentSessionId === WORKBENCH_BOOTSTRAP_SESSION_ID,
      });
      ensureWorkbenchHome(workbench);
      previousThreadIdRef.current = activeThreadId;
      return;
    }

    if (previousThreadId !== null && activeThreadId === null) {
      workbench.resetSession(CHAT_WORKBENCH_WELCOME_SESSION_ID);
      workbench.activateSession(CHAT_WORKBENCH_WELCOME_SESSION_ID);
      ensureWorkbenchHome(workbench);
      previousThreadIdRef.current = activeThreadId;
      return;
    }

    if (
      !temporary && previousThreadId === null &&
      activeThreadId !== null &&
      currentSessionId === CHAT_WORKBENCH_WELCOME_SESSION_ID &&
      !workbench.hasSession(targetSessionId)
    ) {
      workbench.activateSession(targetSessionId, {
        migrateCurrent: true,
      });
      ensureWorkbenchHome(workbench);
      previousThreadIdRef.current = activeThreadId;
      return;
    }

    workbench.activateSession(targetSessionId);
    ensureWorkbenchHome(workbench);
    previousThreadIdRef.current = activeThreadId;
  }, [activeThreadId, temporary, workbench]);

  return null;
}
