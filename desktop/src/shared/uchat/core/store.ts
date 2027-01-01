import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  ChatComposerState,
  ChatMessage,
  ChatMessagePart,
  ChatRuntimeCapabilities,
  ChatRuntimeState,
  ChatRunStatus,
  ChatThread,
  ComposerAttachmentDraft,
} from "./types";

// Store actions keep state mutations centralized so UI bindings and runtime
// commands both operate on the same predictable update surface.
type ChatRuntimeActions = {
  setThreads: (threads: ChatThread[]) => void;
  upsertThread: (thread: ChatThread) => void;
  setActiveThreadId: (threadId: string | null) => void;
  setThreadListStatus: (status: ChatRuntimeState["threadListStatus"]) => void;
  setThreadStatus: (status: ChatRuntimeState["threadStatus"]) => void;
  setRunStatus: (threadId: string | null, status: ChatRunStatus) => void;
  setComposerText: (text: string) => void;
  setComposerTextForThread: (threadId: string | null, text: string) => void;
  resetComposer: () => void;
  resetComposerForThread: (threadId: string | null) => void;
  setComposerAttachments: (attachments: ComposerAttachmentDraft[]) => void;
  setComposerAttachmentsForThread: (
    threadId: string | null,
    attachments: ComposerAttachmentDraft[],
  ) => void;
  appendComposerAttachments: (attachments: ComposerAttachmentDraft[]) => void;
  removeComposerAttachment: (attachmentId: string) => void;
  appendMessage: (threadId: string, message: ChatMessage) => void;
  removeMessage: (threadId: string, messageId: string) => void;
  replaceMessage: (threadId: string, messageId: string, next: ChatMessage) => void;
  patchMessage: (
    threadId: string,
    messageId: string,
    patch: Partial<ChatMessage>,
  ) => void;
  appendMessagePart: (
    threadId: string,
    messageId: string,
    part: ChatMessagePart,
  ) => void;
  trimHistory: () => void;
  markHydrated: (threadId: string) => void;
  setCapabilities: (capabilities: ChatRuntimeCapabilities) => void;
};

export type ChatRuntimeStore = ChatRuntimeState & ChatRuntimeActions;

// The composer resets to a clean draft after a successful send.
const initialComposerState: ChatComposerState = {
  text: "",
  attachments: [],
};

// This is the protocol-agnostic initial runtime snapshot used by uchat.
const initialState: ChatRuntimeState = {
  threads: [],
  activeThreadId: null,
  composer: initialComposerState,
  composerDrafts: {},
  threadListStatus: "idle",
  threadStatus: "idle",
  runStatuses: {},
  hydratedThreadIds: [],
  capabilities: {
    attachments: true,
    composerActions: [],
    messagePresentation: {},
  },
};

export const composerDraftKey = (threadId: string | null) => threadId ?? "__welcome__";
const idleRunStatus: ChatRunStatus = { type: "idle" };
export const getThreadRunStatus = (state: ChatRuntimeState, threadId: string | null): ChatRunStatus =>
  state.runStatuses[composerDraftKey(threadId)] ?? idleRunStatus;

const cloneComposerState = (composer: ChatComposerState): ChatComposerState => ({
  text: composer.text,
  attachments: [...composer.attachments],
});

const getComposerDraft = (
  state: ChatRuntimeState,
  threadId: string | null,
): ChatComposerState =>
  state.composerDrafts[composerDraftKey(threadId)] ?? initialComposerState;

const projectActiveComposer = (
  state: ChatRuntimeState,
  threadId: string | null,
) => cloneComposerState(getComposerDraft(state, threadId));

const setScopedComposerDraft = (
  state: ChatRuntimeState,
  threadId: string | null,
  draft: ChatComposerState,
) => {
  const key = composerDraftKey(threadId);
  const nextDraft = cloneComposerState(draft);
  const composerDrafts = { ...state.composerDrafts };
  if (nextDraft.text || nextDraft.attachments.length) composerDrafts[key] = nextDraft;
  else delete composerDrafts[key];
  return {
    composerDrafts,
    ...(state.activeThreadId === threadId
      ? { composer: cloneComposerState(nextDraft) }
      : {}),
  };
};

// Evict only reusable snapshots. Drafts belong to the thread, not the cache.
const IDLE_HISTORY_LIMIT = 8;
function trimHistory(state: ChatRuntimeState, ids = state.hydratedThreadIds) {
  if (ids.length <= IDLE_HISTORY_LIMIT) return { hydratedThreadIds: ids };
  const threads = new Map(state.threads.map(thread => [thread.id, thread]));
  const idle = ids.filter(id => {
    if (id === state.activeThreadId || getThreadRunStatus(state, id).type === "running") return false;
    const last = threads.get(id)?.messages.at(-1);
    const agent = last?.metadata?.agent as {status?: string} | undefined;
    return last?.status !== "streaming" && agent?.status !== "running" && agent?.status !== "waiting_approval";
  });
  if (idle.length <= IDLE_HISTORY_LIMIT) return { hydratedThreadIds: ids };
  const evict = new Set(idle.slice(0, -IDLE_HISTORY_LIMIT));
  return {
    hydratedThreadIds: ids.filter(id => !evict.has(id)),
    threads: state.threads.map(thread =>
      evict.has(thread.id) ? { ...thread, messages: [], history: undefined } : thread),
  };
}

// createChatRuntimeStore exposes a framework-neutral Zustand vanilla store so
// React is optional at the core layer.
export const createChatRuntimeStore = () =>
  createStore<ChatRuntimeStore>()((set) => ({
    ...initialState,
    setThreads: (threads) =>
      set((state) => {
        const previous = new Map(state.threads.map(thread => [thread.id, thread]));
        const ids = new Set(threads.map(thread => thread.id));
        const hydrated = new Set(state.hydratedThreadIds.filter(id => ids.has(id)));
        const retain = <T>(record: Record<string, T>) => Object.fromEntries(
          Object.entries(record).filter(([id]) => id === composerDraftKey(null) || ids.has(id)),
        );
        const lostSelection = state.activeThreadId !== null && !ids.has(state.activeThreadId);
        return {
          threads: threads.map(thread => {
            const existing = hydrated.has(thread.id) && previous.get(thread.id);
            return existing ? { ...thread, messages: existing.messages, history: existing.history } : thread;
          }),
          hydratedThreadIds: [...hydrated],
          composerDrafts: retain(state.composerDrafts),
          runStatuses: retain(state.runStatuses),
          ...(lostSelection ? {
            activeThreadId: null,
            threadStatus: "idle" as const,
            composer: projectActiveComposer(state, null),
          } : {}),
        };
      }),
    upsertThread: (thread) =>
      set((state) => {
        const index = state.threads.findIndex((item) => item.id === thread.id);
        if (index < 0) {
          return { threads: [thread, ...state.threads] };
        }

        const nextThreads = [...state.threads];
        nextThreads[index] = thread;
        return { threads: nextThreads };
      }),
    setActiveThreadId: (activeThreadId) =>
      set((state) => ({
        activeThreadId,
        composer: projectActiveComposer(state, activeThreadId),
      })),
    setThreadListStatus: (threadListStatus) => set({ threadListStatus }),
    setThreadStatus: (threadStatus) => set({ threadStatus }),
    setRunStatus: (threadId, status) =>
      set((state) => {
        const key = composerDraftKey(threadId);
        const runStatuses = { ...state.runStatuses };
        if (status.type === "idle") delete runStatuses[key];
        else runStatuses[key] = status;
        return { runStatuses };
      }),
    setComposerText: (text) =>
      set((state) => ({
        ...setScopedComposerDraft(state, state.activeThreadId, {
          ...getComposerDraft(state, state.activeThreadId),
          text,
        }),
      })),
    setComposerTextForThread: (threadId, text) =>
      set((state) => ({
        ...setScopedComposerDraft(state, threadId, {
          ...getComposerDraft(state, threadId),
          text,
        }),
      })),
    resetComposer: () =>
      set((state) => ({
        ...setScopedComposerDraft(
          state,
          state.activeThreadId,
          initialComposerState,
        ),
      })),
    resetComposerForThread: (threadId) =>
      set((state) => ({
        ...setScopedComposerDraft(state, threadId, initialComposerState),
      })),
    setComposerAttachments: (attachments) =>
      set((state) => ({
        ...setScopedComposerDraft(state, state.activeThreadId, {
          ...getComposerDraft(state, state.activeThreadId),
          attachments,
        }),
      })),
    setComposerAttachmentsForThread: (threadId, attachments) =>
      set((state) => ({
        ...setScopedComposerDraft(state, threadId, {
          ...getComposerDraft(state, threadId),
          attachments,
        }),
      })),
    appendComposerAttachments: (attachments) =>
      set((state) => {
        const current = getComposerDraft(state, state.activeThreadId);
        return {
          ...setScopedComposerDraft(state, state.activeThreadId, {
            ...current,
            attachments: [...current.attachments, ...attachments],
          }),
        };
      }),
    removeComposerAttachment: (attachmentId) =>
      set((state) => {
        const current = getComposerDraft(state, state.activeThreadId);
        return {
          ...setScopedComposerDraft(state, state.activeThreadId, {
            ...current,
            attachments: current.attachments.filter(
              (attachment) => attachment.id !== attachmentId,
            ),
          }),
        };
      }),
    appendMessage: (threadId, message) =>
      set((state) => ({
        threads: state.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                updatedAt: message.createdAt,
                messages: [...thread.messages, message],
              }
            : thread,
        ),
      })),
    removeMessage: (threadId, messageId) =>
      set((state) => ({
        threads: state.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                messages: thread.messages.filter(
                  (message) => message.id !== messageId,
                ),
              }
            : thread,
        ),
      })),
    replaceMessage: (threadId, messageId, next) =>
      set((state) => ({
        threads: state.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                messages: thread.messages.map((message) =>
                  message.id === messageId ? next : message,
                ),
              }
            : thread,
        ),
      })),
    patchMessage: (threadId, messageId, patch) =>
      set((state) => ({
        threads: state.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                messages: thread.messages.map((message) =>
                  message.id === messageId ? { ...message, ...patch } : message,
                ),
              }
            : thread,
        ),
      })),
    appendMessagePart: (threadId, messageId, part) =>
      set((state) => ({
        threads: state.threads.map((thread) =>
          thread.id === threadId
            ? {
                ...thread,
                messages: thread.messages.map((message) =>
                  message.id === messageId
                    ? { ...message, parts: [...message.parts, part] }
                    : message,
                ),
              }
            : thread,
        ),
      })),
    trimHistory: () => set(state => {
      const next = trimHistory(state);
      return next.hydratedThreadIds === state.hydratedThreadIds ? state : next;
    }),
    markHydrated: (threadId) =>
      set(state => trimHistory(state, [
        ...state.hydratedThreadIds.filter(id => id !== threadId), threadId,
      ])),
    setCapabilities: (capabilities) => set({ capabilities }),
  }));

export type ChatRuntimeStoreApi = StoreApi<ChatRuntimeStore>;
