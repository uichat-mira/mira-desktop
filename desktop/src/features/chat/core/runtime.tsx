import type { ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import type { AgentExecutionStrength } from "@/shared/api/agentExecution";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChatRuntime } from "@/shared/uchat/core";
import { observeFirstTurnTitles } from "./thread-title-observation";
import {
  UChatApplicationStateProvider,
  useUChatRuntime,
  useUChatSelector,
} from "@/shared/uchat/ui";
import {
  AGENT_RUN_UPDATED_EVENT,
  type AgentRun,
  type AgentRunUpdatedEventDetail,
} from "@/shared/api/thread";
import {
  DesktopChatAttachmentDriver,
  DesktopChatRepository,
  DesktopChatRunDriver,
} from "./protocol";
import {
  createDesktopThreadCreationPolicy,
  createDesktopComposerActions,
  desktopMessagePresentationHints,
  desktopSendLifecyclePolicy,
  desktopThreadSelectionPolicy,
} from "./runtimePolicies";
import { createChatMediaLifecyclePolicy } from "../adapters/chatMediaOrchestration";

type ChatThreadDraftStateValue = {
  draftRoleId: string | null;
  draftAgentEnabled: boolean;
  draftAgentExecutionStrength: AgentExecutionStrength | null;
  draftToolApprovalThreshold: ToolApprovalThreshold | null;
  draftTtsEnabled: boolean;
  draftImageEnabled: boolean;
  draftWorkspaceId: string | null;
  setDraftRoleId: (roleId: string | null) => void;
  setDraftAgentEnabled: (enabled: boolean) => void;
  setDraftAgentExecutionStrength: (strength: AgentExecutionStrength | null) => void;
  setDraftToolApprovalThreshold: (threshold: ToolApprovalThreshold | null) => void;
  setDraftTtsEnabled: (enabled: boolean) => void;
  setDraftImageEnabled: (enabled: boolean) => void;
  setDraftWorkspaceId: (workspaceId: string | null) => void;
  resetDraft: () => void;
};

const ChatThreadDraftStateContext =
  createContext<ChatThreadDraftStateValue | null>(null);

const activeThreadStorageKey = (sessionKey: string | number) =>
  `rag-demo-chat-active-thread-id:${String(sessionKey)}`;

const desktopRuntimeBaseCapabilities = {
  renameThread: true,
  archiveThread: true,
  deleteThread: true,
  attachments: true,
  messagePresentation: desktopMessagePresentationHints,
} as const;

const syncRuntimeStatusFromAgentRun = (runtime: ChatRuntime, run: AgentRun) => {
  // The attached stream owns its local projection, including terminal status.
  // An out-of-band event for an older Run must not overwrite it.
  if (runtime.hasLocalRun(run.threadId)) return;
  const tail = runtime.getThread(run.threadId)?.messages.at(-1);
  const agent = tail?.metadata?.agent as { runId?: string } | undefined;
  if (agent?.runId && agent.runId !== run.id) return;
  if (run.status === "queued" || run.status === "running" || run.status === "waiting_approval") {
    runtime.store.getState().setRunStatus(run.threadId, { type: "running" });
  } else if (run.status === "failed") {
    runtime.store.getState().setRunStatus(run.threadId, { type: "error", message: run.blockedReason ?? "Agent run failed" });
  } else if (run.status === "cancelled") {
    runtime.store.getState().setRunStatus(run.threadId, { type: "cancelled" });
  } else {
    runtime.store.getState().setRunStatus(run.threadId, { type: "idle" });
  }
};

export const createStableAppChatRuntime = (
  getCreateThreadInput: () =>
        | {
          workspaceId?: string | null;
          roleId?: string | null;
          agentEnabled?: boolean | null;
          agentExecutionStrength?: AgentExecutionStrength | null;
          toolApprovalThreshold?: ToolApprovalThreshold | null;
          ttsEnabled?: boolean | null;
          imageEnabled?: boolean | null;
        }
    | undefined,
) =>
  new ChatRuntime({
    repository: new DesktopChatRepository(getCreateThreadInput),
    runDriver: new DesktopChatRunDriver(),
    attachmentDriver: new DesktopChatAttachmentDriver(),
    policies: {
      threadCreation: createDesktopThreadCreationPolicy(getCreateThreadInput),
      threadSelection: desktopThreadSelectionPolicy,
      sendLifecycle: createChatMediaLifecyclePolicy(desktopSendLifecyclePolicy),
      composerActions: createDesktopComposerActions(),
      messagePresentation: desktopMessagePresentationHints,
    },
  });

function AppChatRuntimeEffects({
  sessionKey,
}: {
  sessionKey: string | number;
}) {
  const runtime = useChatRuntime();
  const hasBootstrappedActiveThreadRef = useRef(false);
  const storageKey = activeThreadStorageKey(sessionKey);

  useEffect(() => observeFirstTurnTitles(runtime), [runtime]);

  useEffect(() => {
    return runtime.store.subscribe((state, previous) => {
      if (!hasBootstrappedActiveThreadRef.current || state.activeThreadId === previous.activeThreadId) {
        return;
      }

      if (state.activeThreadId) {
        globalThis.localStorage.setItem(storageKey, state.activeThreadId);
        return;
      }

      globalThis.localStorage.removeItem(storageKey);
    });
  }, [runtime, storageKey]);

  useEffect(() => {
    let cancelled = false;

    const bootstrap = async () => {
      const persistedActiveThreadId =
        globalThis.localStorage.getItem(storageKey);
      const threads = await runtime.loadThreads();
      if (cancelled) {
        return;
      }
      if (!persistedActiveThreadId) {
        hasBootstrappedActiveThreadRef.current = true;
        return;
      }

      if (!threads.some((thread) => thread.id === persistedActiveThreadId)) {
        globalThis.localStorage.removeItem(storageKey);
        hasBootstrappedActiveThreadRef.current = true;
        return;
      }

      await runtime.selectThread(persistedActiveThreadId);
      hasBootstrappedActiveThreadRef.current = true;
    };

    void bootstrap();

    return () => {
      cancelled = true;
    };
  }, [runtime, storageKey]);

  useEffect(() => {
    const handleThreadsCleaned = () => {
      void runtime.loadThreads().then(() => {
        if (!runtime.getState().activeThreadId) {
          runtime.enterWelcomeState();
        }
      });
    };

    window.addEventListener("uichat:threads-cleaned", handleThreadsCleaned);
    return () => {
      window.removeEventListener("uichat:threads-cleaned", handleThreadsCleaned);
    };
  }, [runtime]);

  useEffect(() => {
    const refreshChains = new Map<string, Promise<void>>();

    const handleAgentRunUpdated = (event: Event) => {
      const run = (event as CustomEvent<AgentRunUpdatedEventDetail>).detail?.run;
      if (!run?.threadId) {
        return;
      }

      syncRuntimeStatusFromAgentRun(runtime, run);
      const refresh = (refreshChains.get(run.threadId) ?? Promise.resolve())
        .then(async () => {
          await runtime.refreshThread(run.threadId);
          if (run.status !== "queued" && run.status !== "running") {
            await runtime.loadThreads();
          }
        })
        .catch(() => undefined);
      refreshChains.set(run.threadId, refresh);
      void refresh.finally(() => {
        if (refreshChains.get(run.threadId) === refresh) refreshChains.delete(run.threadId);
      });
    };

    window.addEventListener(AGENT_RUN_UPDATED_EVENT, handleAgentRunUpdated);
    return () => {
      window.removeEventListener(AGENT_RUN_UPDATED_EVENT, handleAgentRunUpdated);
    };
  }, [runtime]);

  return null;
}

// AppChatRuntimeProvider wires the protocol-agnostic runtime to the current
// desktop app adapters and exposes it through React context.
export function AppChatRuntimeProvider({
  sessionKey,
  children,
}: {
  sessionKey: string | number;
  children: ReactNode;
}) {
  const scopeKey = `${typeof sessionKey}:${String(sessionKey)}`;

  return (
    <AppChatRuntimeScope key={scopeKey} sessionKey={sessionKey}>
      {children}
    </AppChatRuntimeScope>
  );
}

function AppChatRuntimeScope({
  sessionKey,
  children,
}: {
  sessionKey: string | number;
  children: ReactNode;
}) {
  const [draftRoleId, setDraftRoleId] = useState<string | null>(null);
  const [draftAgentEnabled, setDraftAgentEnabled] = useState(true);
  const [draftAgentExecutionStrength, setDraftStrengthState] = useState<AgentExecutionStrength | null>(null);
  const draftStrengthRef = useRef(draftAgentExecutionStrength);
  const setDraftAgentExecutionStrength = (strength: AgentExecutionStrength | null) => {
    draftStrengthRef.current = strength;
    setDraftStrengthState(strength);
  };
  const [draftToolApprovalThreshold, setDraftApprovalState] = useState<ToolApprovalThreshold | null>(null);
  const draftApprovalRef = useRef(draftToolApprovalThreshold);
  const setDraftToolApprovalThreshold = (threshold: ToolApprovalThreshold | null) => {
    draftApprovalRef.current = threshold;
    setDraftApprovalState(threshold);
  };
  const [draftTtsEnabled, setDraftTtsEnabled] = useState(false);
  const [draftImageEnabled, setDraftImageEnabled] = useState(false);
  const [draftWorkspaceId, setDraftWorkspaceId] = useState<string | null>(null);
  const draftWorkspaceIdRef = useRef<string | null>(draftWorkspaceId);
  const draftRoleIdRef = useRef<string | null>(draftRoleId);
  const draftAgentEnabledRef = useRef<boolean>(draftAgentEnabled);
  const draftTtsEnabledRef = useRef<boolean>(draftTtsEnabled);
  const draftImageEnabledRef = useRef<boolean>(draftImageEnabled);
  draftWorkspaceIdRef.current = draftWorkspaceId;
  draftRoleIdRef.current = draftRoleId;
  draftAgentEnabledRef.current = draftAgentEnabled;
  draftTtsEnabledRef.current = draftTtsEnabled;
  draftImageEnabledRef.current = draftImageEnabled;
  const draftState = useMemo<ChatThreadDraftStateValue>(
    () => ({
      draftRoleId,
      draftAgentEnabled,
      draftAgentExecutionStrength,
      draftToolApprovalThreshold,
      draftTtsEnabled,
      draftImageEnabled,
      draftWorkspaceId,
      setDraftRoleId,
      setDraftAgentEnabled,
      setDraftAgentExecutionStrength,
      setDraftToolApprovalThreshold,
      setDraftTtsEnabled,
      setDraftImageEnabled,
      setDraftWorkspaceId,
      resetDraft: () => {
        setDraftWorkspaceId(null);
        setDraftRoleId(null);
        setDraftAgentEnabled(true);
        setDraftAgentExecutionStrength(null);
        setDraftToolApprovalThreshold(null);
        setDraftTtsEnabled(false);
        setDraftImageEnabled(false);
      },
    }),
    [
      draftAgentEnabled,
      draftAgentExecutionStrength,
      draftToolApprovalThreshold,
      draftImageEnabled,
      draftRoleId,
      draftTtsEnabled,
      draftWorkspaceId,
    ],
  );

  return (
    <ChatThreadDraftStateContext.Provider value={draftState}>
      <UChatApplicationStateProvider
        sessionKey={sessionKey}
        createRuntime={() =>
          createStableAppChatRuntime(() => ({
            workspaceId: draftWorkspaceIdRef.current,
            roleId: draftRoleIdRef.current,
            agentEnabled: draftAgentEnabledRef.current,
            agentExecutionStrength: draftStrengthRef.current,
            toolApprovalThreshold: draftApprovalRef.current,
            ttsEnabled: draftTtsEnabledRef.current,
            imageEnabled: draftImageEnabledRef.current,
          }))
        }
        disposeRuntime={(runtime) => runtime.dispose()}
      >
        <AppChatRuntimeEffects sessionKey={sessionKey} />
        {children}
      </UChatApplicationStateProvider>
    </ChatThreadDraftStateContext.Provider>
  );
}

// useChatRuntime returns the bound app runtime instance.
export function useChatRuntime() {
  return useUChatRuntime();
}

// useChatRuntimeSelector re-exports the shared React selector helper with a
// feature-local name so existing chat code can migrate incrementally.
export function useChatRuntimeSelector<T>(
  selector: Parameters<typeof useUChatSelector<T>>[0],
) {
  return useUChatSelector(selector);
}

export function useChatThreadDraftState() {
  const context = useContext(ChatThreadDraftStateContext);
  if (!context) {
    throw new Error(
      "useChatThreadDraftState must be used within AppChatRuntimeProvider",
    );
  }

  return context;
}
