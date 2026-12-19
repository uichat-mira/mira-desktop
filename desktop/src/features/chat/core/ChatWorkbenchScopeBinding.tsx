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
  const previousThreadIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const previousThreadId = previousThreadIdRef.current;
    const targetSessionId = activeThreadId
      ? chatWorkbenchThreadSessionId(activeThreadId)
      : CHAT_WORKBENCH_WELCOME_SESSION_ID;
    const currentSessionId = workbench.getActiveSessionId();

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
      previousThreadId === null &&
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
  }, [activeThreadId, workbench]);

  return null;
}
