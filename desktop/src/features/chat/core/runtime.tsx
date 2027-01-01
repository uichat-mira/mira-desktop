import type { PersonaChoice } from "@/shared/api/personaSelection";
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
import { observeTemporaryChats } from "./temporary";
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
  draftRoleId: string | null | undefined;
  draftPersona?: PersonaChoice;
  draftAgentExecutionStrength: AgentExecutionStrength | null;
  draftToolApprovalThreshold: ToolApprovalThreshold | null;
  draftImageEnabled: boolean;
  draftWorkspaceId: string | null;
  setDraftRoleId: (roleId: string | null, detail?: PersonaChoice) => void;
  setDraftAgentExecutionStrength: (strength: AgentExecutionStrength | null) => void;
  setDraftToolApprovalThreshold: (threshold: ToolApprovalThreshold | null) => void;
  setDraftImageEnabled: (enabled: boolean) => void;
  setDraftWorkspaceId: (workspaceId: string | null) => void;
  resetDraft: () => void;
};

const ChatThreadDraftStateContext =
  createContext<ChatThreadDraftStateValue | null>(null);

const activeThreadStorageKey = (sessionKey: string | number) =>
  `rag-demo-chat-active-thread-id:${String(sessionKey)}`;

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
          roleRevisionId?: string;
          agentExecutionStrength?: AgentExecutionStrength | null;
          toolApprovalThreshold?: ToolApprovalThreshold | null;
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
  useEffect(() => observeTemporaryChats(runtime), [runtime]);

  useEffect(() => {
    return runtime.store.subscribe((state, previous) => {
      if (!hasBootstrappedActiveThreadRef.current || state.activeThreadId === previous.activeThreadId) {
        return;
      }

      if (state.activeThreadId) {
        if (state.threads.find(t => t.id === state.activeThreadId)?.metadata?.temporary) return;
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
    const handleThreadsCleaned = (event: Event) => {
      const mediaChanged = (event as CustomEvent<{ mediaChanged?: boolean }>).detail?.mediaChanged;
      void runtime.loadThreads().then(async () => {
        if (!mediaChanged) return;
        // List reconciliation intentionally preserves loaded message windows.
        // Drop only stale media windows, leaving drafts and attached runs alone.
        const state = runtime.getState();
        const affected = new Set(state.threads.filter(thread =>
          !runtime.isThreadBusy(thread.id) && thread.messages.some(message => message.metadata?.media)
        ).map(thread => thread.id));
        if (!affected.size) return;
        runtime.store.setState({
          hydratedThreadIds: state.hydratedThreadIds.filter(id => !affected.has(id)),
          threads: state.threads.map(thread => affected.has(thread.id)
            ? { ...thread, history: undefined, messages: [] } : thread),
        });
        if (state.activeThreadId && affected.has(state.activeThreadId)) {
          await runtime.selectThread(state.activeThreadId);
        }
      }).catch(() => {
        // The runtime exposes the failed read through threadListStatus/threadStatus.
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
      if (!run?.threadId || runtime.hasLocalRun(run.threadId)) {
        return;
      }

      const refresh = (refreshChains.get(run.threadId) ?? Promise.resolve())
        .then(async () => {
          // A queued notification can outlive an archived thread. Discover
          // externally created threads via the active list before reading them.
          if (!runtime.getThread(run.threadId)) await runtime.loadThreads();
          if (!runtime.getThread(run.threadId) || runtime.hasLocalRun(run.threadId)) return;
          syncRuntimeStatusFromAgentRun(runtime, run);
          await runtime.refreshThread(run.threadId);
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
  // Undefined inherits the host default. Null explicitly chooses basic Mira.
  const [draftPersona, setDraftPersona] = useState<PersonaChoice>();
  const draftPersonaRef = useRef<PersonaChoice | undefined>(undefined);
  const chooseDraft = (choice?: PersonaChoice) => {
    draftPersonaRef.current = choice;
    setDraftPersona(choice);
  };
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
  const [draftImageEnabled, setDraftImageEnabled] = useState(false);
  const [draftWorkspaceId, setDraftWorkspaceId] = useState<string | null>(null);
  const draftWorkspaceIdRef = useRef<string | null>(draftWorkspaceId);
  const draftImageEnabledRef = useRef<boolean>(draftImageEnabled);
  draftWorkspaceIdRef.current = draftWorkspaceId;
  draftImageEnabledRef.current = draftImageEnabled;
  const draftState = useMemo<ChatThreadDraftStateValue>(
    () => ({
      draftPersona,
      draftRoleId: draftPersona?.roleId,
      draftAgentExecutionStrength,
      draftToolApprovalThreshold,
      draftImageEnabled,
      draftWorkspaceId,
      setDraftRoleId: (roleId, detail) => chooseDraft(
        detail ?? { roleId, revisionId: null, name: null, avatarId: null },
      ),
      setDraftAgentExecutionStrength,
      setDraftToolApprovalThreshold,
      setDraftImageEnabled,
      setDraftWorkspaceId,
      resetDraft: () => {
        setDraftWorkspaceId(null);
        chooseDraft();
        setDraftAgentExecutionStrength(null);
        setDraftToolApprovalThreshold(null);
        setDraftImageEnabled(false);
      },
    }),
    [
      draftAgentExecutionStrength,
      draftToolApprovalThreshold,
      draftImageEnabled,
      draftPersona,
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
            roleId: draftPersonaRef.current?.roleId,
            roleRevisionId: draftPersonaRef.current?.revisionId ?? undefined,
            agentExecutionStrength: draftStrengthRef.current,
            toolApprovalThreshold: draftApprovalRef.current,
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
