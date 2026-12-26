import type { ChatRuntimeStoreApi } from "./store";
import { composerDraftKey, createChatRuntimeStore, getThreadRunStatus } from "./store";
import type {
  ChatAttachmentDriver,
  ChatComposerAction,
  ChatComposerState,
  ChatMessage,
  ChatMessagePresentationHints,
  ChatMessagePart,
  ChatRepository,
  ChatRunDriver,
  ChatRunContext,
  ChatRunStatus,
  ChatRuntimeCapabilities,
  ChatSendLifecyclePolicy,
  ChatToolTraceEntry,
  ChatThreadCreationPolicy,
  ChatThreadSelectionPolicy,
  ChatThread,
} from "./types";
import { mergeThreadMessagesPreservingRuntimeState } from "./reconcileThread";
import { buildOutgoingUserParts } from "./send-utils";

type ChatRuntimePolicies = {
  threadCreation?: ChatThreadCreationPolicy;
  threadSelection?: ChatThreadSelectionPolicy;
  sendLifecycle?: ChatSendLifecyclePolicy;
  composerActions?: ChatComposerAction[];
  messagePresentation?: ChatMessagePresentationHints;
};

// ChatRuntimeOptions wires the protocol-agnostic runtime to app-specific
// repository, run, and attachment implementations.
export type ChatRuntimeOptions = {
  repository: ChatRepository;
  runDriver: ChatRunDriver;
  attachmentDriver?: ChatAttachmentDriver;
  policies?: ChatRuntimePolicies;
  createId?: () => string;
  now?: () => string;
};

type RunOperation = {
  threadId: string | null;
  controller: AbortController;
  outcome?: ChatRunStatus;
  settling?: boolean;
};

const HISTORY_PAGE_SIZE = 60;

// A refresh of the tail may follow a prepend or a new turn. Only retain
// previously loaded rows when the persisted boundary still matches exactly.
function preserveLoadedPrefix(latest: ChatThread, current: ChatThread | null) {
  if (!current || !latest.history?.olderCount) return latest;
  const olderCount = current.history?.olderCount ?? 0;
  const count = latest.history.olderCount - olderCount;
  if (count <= 0 || current.messages[count - 1]?.id !== latest.messages[0]?.parentId) return latest;
  return { ...latest, history: { olderCount }, messages: [...current.messages.slice(0, count), ...latest.messages] };
}

type ThreadCreateInput = { title?: string; metadata?: Record<string, unknown> };

type SendOverrides = {
  history?: ChatMessage[];
  userMessageId?: string;
  assistantMessageId?: string;
  userParts?: ChatMessagePart[];
  assistantParts?: ChatMessagePart[];
  assistantParentId?: string | null;
  assistantMetadata?: Record<string, unknown>;
  skipUserAppend?: boolean;
  runOptions?: ChatRunContext["options"];
};

// Metadata merging is shallow by design. App integrations can still nest and
// replace richer metadata payloads in their own drivers if needed.
const mergeMetadata = (
  base: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
) => ({
  ...(base ?? {}),
  ...patch,
});

const mergeToolTraceEntry = (
  current: ChatToolTraceEntry | undefined,
  next: ChatToolTraceEntry,
): ChatToolTraceEntry => ({
  ...(current ?? {}),
  ...next,
});

const upsertToolTrace = (
  currentTrace: ChatToolTraceEntry[] | undefined,
  nextEntry: ChatToolTraceEntry,
) => {
  const trace = currentTrace ?? [];
  const nextKey = `${nextEntry.toolCallId ?? ""}:${nextEntry.toolName}`;
  const index = trace.findIndex(
    (entry) => `${entry.toolCallId ?? ""}:${entry.toolName}` === nextKey,
  );

  if (index < 0) {
    return [...trace, nextEntry];
  }

  const nextTrace = [...trace];
  nextTrace[index] = mergeToolTraceEntry(nextTrace[index], nextEntry);
  return nextTrace;
};

// Runtime capabilities are derived once from the configured drivers so UI code
// can stay declarative and avoid probing repository internals.
const deriveCapabilities = (options: ChatRuntimeOptions): ChatRuntimeCapabilities => ({
  renameThread: typeof options.repository.updateThread === "function",
  archiveThread: typeof options.repository.archiveThread === "function",
  deleteThread: typeof options.repository.deleteThread === "function",
  editMessage: typeof options.repository.createMessage === "function",
  attachments: typeof options.attachmentDriver === "function"
    ? true
    : Boolean(options.attachmentDriver),
  composerActions: options.policies?.composerActions ?? [],
  messagePresentation: options.policies?.messagePresentation ?? {},
});

// ChatRuntime is the main uchat orchestration entry point. It owns state,
// thread hydration, composer lifecycle, uploads, and generation flow.
export class ChatRuntime {
  readonly store: ChatRuntimeStoreApi;
  readonly repository: ChatRepository;
  readonly runDriver: ChatRunDriver;
  readonly attachmentDriver?: ChatAttachmentDriver;
  readonly policies: ChatRuntimePolicies;
  readonly createId: () => string;
  readonly now: () => string;
  private readonly operations = new Map<string | null, RunOperation>();
  private disposed = false;
  private listLoadRevision = 0;
  private readonly reads = new Map<string, Promise<ChatThread>>();
  private readonly olderReads = new Map<string, Promise<boolean>>();
  private readonly removing = new Set<string>();

  getRunStatus(threadId: string | null): ChatRunStatus {
    return getThreadRunStatus(this.getState(), threadId);
  }

  hasLocalRun(threadId: string | null) {
    return this.operations.has(threadId);
  }

  isThreadBusy(threadId: string | null) {
    return this.hasLocalRun(threadId) || this.getRunStatus(threadId).type === "running";
  }

  private beginOperation(threadId: string | null): RunOperation {
    if (this.disposed || this.operations.has(threadId) || (threadId && this.removing.has(threadId))) {
      throw new Error("A run is already in progress or the runtime is disposed");
    }
    const operation = { threadId, controller: new AbortController() };
    this.operations.set(threadId, operation);
    if (threadId !== null) this.reads.delete(threadId);
    this.store.getState().setRunStatus(threadId, { type: "running" });
    return operation;
  }

  private ownsOperation(operation: RunOperation) {
    return !this.disposed && this.operations.get(operation.threadId) === operation;
  }

  private setOperationStatus(operation: RunOperation, status: ChatRunStatus) {
    if (this.ownsOperation(operation) && status.type !== "running") {
      operation.outcome = status;
    }
  }

  private moveOperation(operation: RunOperation, threadId: string) {
    if (operation.threadId === threadId) return;
    if (!this.ownsOperation(operation) || this.operations.has(threadId)) {
      throw new Error("Run ownership changed during thread creation");
    }
    const previous = operation.threadId;
    this.operations.delete(previous);
    operation.threadId = threadId;
    this.operations.set(threadId, operation);
    this.reads.delete(threadId);
    this.store.getState().setRunStatus(threadId, { type: "running" });
    this.store.getState().setRunStatus(previous, { type: "idle" });
  }

  private endOperation(operation: RunOperation) {
    if (this.operations.get(operation.threadId) !== operation) return;
    this.operations.delete(operation.threadId);
    if (!this.disposed) {
      this.store.getState().setRunStatus(operation.threadId, operation.outcome ?? { type: "idle" });
      this.store.getState().trimHistory();
    }
  }

  private async executeOperation(operation: RunOperation, work: () => Promise<void>) {
    try {
      await work();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        this.setOperationStatus(operation, { type: "cancelled" });
        return;
      }
      this.setOperationStatus(operation, {
        type: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.endOperation(operation);
    }
  }

  constructor(options: ChatRuntimeOptions) {
    this.store = createChatRuntimeStore();
    this.repository = options.repository;
    this.runDriver = options.runDriver;
    this.attachmentDriver = options.attachmentDriver;
    this.policies = options.policies ?? {};
    this.createId = options.createId ?? (() => crypto.randomUUID());
    this.now = options.now ?? (() => new Date().toISOString());
    this.store.getState().setCapabilities(deriveCapabilities(options));
  }

  // Updates UI-facing capabilities without recreating the runtime instance or
  // replacing the underlying store. App providers use this when surrounding
  // config such as available knowledge bases changes over time.
  setCapabilities(capabilities: ChatRuntimeCapabilities) {
    this.store.getState().setCapabilities(capabilities);
  }

  // Returns the current immutable runtime snapshot.
  getState() {
    return this.store.getState();
  }

  // Returns the active hydrated thread when available.
  getActiveThread() {
    const state = this.getState();
    return state.threads.find((thread) => thread.id === state.activeThreadId) ?? null;
  }

  // After a send finishes, the in-memory optimistic state should converge back
  // to the persisted backend truth so titles, message metadata, and failed runs
  // do not drift from what a refresh would show.
  private async reconcileThreadAfterSend(threadId: string) {
    const refreshed = await this.refreshThread(threadId, true);
    // Desktop pages already carry the persisted sidebar summary.
    if (!refreshed.history) await this.loadThreads();
  }

  // Loads lightweight thread summaries for the sidebar or thread switcher.
  async loadThreads() {
    const revision = ++this.listLoadRevision;
    this.store.getState().setThreadListStatus("loading");
    try {
      const summaries = await this.repository.listThreads();
      if (this.disposed || revision !== this.listLoadRevision) return this.getState().threads;
      const byId = new Map<string, ChatThread>(summaries.map(thread => [
        thread.id, { ...thread, messages: [] },
      ]));
      // A list started before a welcome send must not drop its local projection.
      for (const thread of this.getState().threads) {
        if (this.operations.has(thread.id) || (thread.metadata?.temporary && this.getState().activeThreadId === thread.id)) byId.set(thread.id, thread);
      }
      for (const id of this.reads.keys()) if (!byId.has(id)) this.reads.delete(id);
      for (const id of this.olderReads.keys()) if (!byId.has(id)) this.olderReads.delete(id);
      const threads = [...byId.values()];
      this.store.getState().setThreads(threads);
      this.store.getState().setThreadListStatus("ready");

      const autoSelectAfterLoad =
        this.policies.threadSelection?.autoSelectAfterLoad ?? "first";
      if (
        autoSelectAfterLoad === "first" &&
        !this.getState().activeThreadId &&
        threads[0]
      ) {
        this.store.getState().setActiveThreadId(threads[0].id);
      }

      return threads;
    } catch (error) {
      if (!this.disposed && revision === this.listLoadRevision) this.store.getState().setThreadListStatus("error");
      throw error;
    }
  }

  // Capture welcome settings before asynchronous preparation. The view may
  // have changed by the time an attachment upload or create request settles.
  private getThreadCreateInput(overrides?: ThreadCreateInput): ThreadCreateInput {
    const input = this.policies.threadCreation?.buildCreateInput?.(this.getState());
    return {
      ...input,
      ...overrides,
      metadata: { ...input?.metadata, ...overrides?.metadata },
    };
  }

  private async createThreadFromInput(input: ThreadCreateInput) {
    return this.repository.createThread({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.metadata && Object.keys(input.metadata).length ? { metadata: input.metadata } : {}),
    });
  }

  async ensureThread(threadId?: string | null, createOverrides?: ThreadCreateInput) {
    if (threadId) return this.selectThread(threadId);
    if (this.isThreadBusy(null)) throw new Error("Welcome send is in progress");
    const selected = this.getState().activeThreadId;
    const reusable = createOverrides?.metadata?.temporary ? undefined : this.policies.threadCreation?.findReusableThread?.(this.getState());
    if (reusable) return this.selectThread(reusable);
    const operation = this.beginOperation(null);
    try {
      const created = await this.createThreadFromInput(this.getThreadCreateInput(createOverrides));
      if (!this.disposed) {
        this.store.getState().upsertThread(created);
        this.store.getState().markHydrated(created.id);
      }
      operation.controller.signal.throwIfAborted();
      if (!this.disposed && this.getState().activeThreadId === selected) {
        this.store.getState().setActiveThreadId(created.id);
      }
      return created;
    } finally {
      this.endOperation(operation);
    }
  }

  private async resolveThreadForSend(operation: RunOperation, creation?: ThreadCreateInput, reusable?: string | null) {
    const threadId = operation.threadId;
    if (threadId === null) {
      if (reusable && this.isThreadBusy(reusable)) throw new Error("A run is already in progress");
      const thread = reusable
        ? await this.repository.getThread(reusable)
        : await this.createThreadFromInput(creation ?? {});
      if (!this.disposed && !reusable && operation.controller.signal.aborted) {
        // Creation itself cannot be aborted. Preserve the resulting empty
        // thread rather than hiding an already committed server-side object.
        this.store.getState().upsertThread(thread);
        this.store.getState().markHydrated(thread.id);
      }
      operation.controller.signal.throwIfAborted();
      this.moveOperation(operation, thread.id);
      this.store.getState().upsertThread(thread);
      this.store.getState().markHydrated(thread.id);
      if (this.getState().activeThreadId === null) {
        this.store.getState().setActiveThreadId(thread.id);
        this.store.getState().setThreadStatus("ready");
      }
      return thread;
    }
    if (this.getState().hydratedThreadIds.includes(threadId)) {
      return this.getThread(threadId);
    }
    const thread = await this.repository.getThread(threadId);
    operation.controller.signal.throwIfAborted();
    this.store.getState().upsertThread(thread);
    this.store.getState().markHydrated(threadId);
    if (this.getState().activeThreadId === threadId) this.store.getState().setThreadStatus("ready");
    return thread;
  }

  private attachPersistedRun(thread: ChatThread) {
    if (this.disposed || this.removing.has(thread.id) || this.hasLocalRun(thread.id) || !this.runDriver.reattach) return;
    const assistant = thread.messages.at(-1);
    const agent = assistant?.metadata?.agent as { runtime?: string; runId?: string; status?: string } | undefined;
    if (!assistant || assistant.role !== "assistant" || agent?.runtime !== "durable" || !agent.runId ||
        !["running", "waiting_approval"].includes(agent.status ?? "")) return;
    const operation = this.beginOperation(thread.id);
    const controller = operation.controller;
    void this.executeOperation(operation, async () => {
      try {
        await this.runDriver.reattach!({ thread, assistant, signal: controller.signal }, event => {
          if (!this.ownsOperation(operation)) return;
          const current = this.getMessage(thread.id, assistant.id);
          if (!current) return;
          if (event.type === "message:replace") this.store.getState().replaceMessage(thread.id, assistant.id, { ...current, parts: event.parts });
          else if (event.type === "message:metadata") this.store.getState().patchMessage(thread.id, assistant.id, { metadata: mergeMetadata(current.metadata, event.metadata) });
          else if (event.type === "message:finish") this.store.getState().patchMessage(thread.id, assistant.id, { status: "complete" });
          else if (event.type === "run:error") {
            this.setOperationStatus(operation, { type: "error", message: event.errorMessage });
            this.store.getState().patchMessage(thread.id, assistant.id, { status: "error", errorMessage: event.errorMessage });
          } else if (event.type === "run:cancelled") {
            this.setOperationStatus(operation, { type: "cancelled" });
            this.store.getState().patchMessage(thread.id, assistant.id, { status: "cancelled" });
          }
        });
      } finally {
        operation.settling = true;
        // Reconcile while retaining ownership: no recursive reattachment or
        // replacement of a newer controller by the old stream's finally.
        if (this.ownsOperation(operation)) await this.refreshThread(thread.id, true).catch(() => {});
      }
    }).catch(() => {});
  }

  // Hydrates a thread on first entry and reuses cached history afterwards.
  async selectThread(threadId: string) {
    this.store.getState().setActiveThreadId(threadId);

    const hydrateOnSelect = this.policies.threadSelection?.hydrateOnSelect ?? true;
    if (!hydrateOnSelect) {
      return this.getThread(threadId);
    }

    if (this.getState().hydratedThreadIds.includes(threadId)) {
      const thread = this.getThread(threadId);
      this.store.getState().setThreadStatus("ready");
      if (thread) {
        this.store.getState().markHydrated(threadId);
        this.attachPersistedRun(thread);
      }
      return thread;
    }

    this.store.getState().setThreadStatus("loading");
    await (this.reads.get(threadId) ?? this.refreshThread(threadId));
    return this.disposed ? null : this.getThread(threadId);
  }

  // Prompt construction and edits require the complete persisted prefix, even
  // when the visible thread only has a window of recent messages.
  private async completeHistory(thread: ChatThread, operation: RunOperation) {
    const full = await this.repository.getThread(thread.id);
    operation.controller.signal.throwIfAborted();
    if (full.history?.olderCount || full.id !== thread.id) throw new Error("Incomplete thread history");
    return mergeThreadMessagesPreservingRuntimeState(full, thread);
  }

  loadOlderMessages(threadId: string): Promise<boolean> {
    const thread = this.getThread(threadId);
    const first = thread?.messages[0];
    if (this.disposed || !thread?.history?.olderCount || !first) return Promise.resolve(false);
    const inflight = this.olderReads.get(threadId);
    if (inflight) return inflight;

    const pending = { olderCount: thread.history.olderCount, status: "loading" as const };
    const load = async () => {
      try {
        const page = await this.repository.getThread(threadId, { limit: HISTORY_PAGE_SIZE, beforeMessageId: first.id });
        const current = this.getThread(threadId);
        if (this.disposed || current?.history !== pending) return false;
        if (page.id !== threadId || !page.messages.length || page.messages.at(-1)?.id !== first.parentId ||
            page.messages.length > pending.olderCount) throw new Error("Invalid thread history page");
        this.store.getState().upsertThread({
          ...current,
          messages: [...page.messages, ...current.messages],
          history: { olderCount: pending.olderCount - page.messages.length },
        });
        return true;
      } catch {
        const current = this.getThread(threadId);
        if (!this.disposed && current?.history === pending) {
          this.store.getState().upsertThread({ ...current, history: { ...pending, status: "error" } });
        }
        return false;
      }
    };
    this.store.getState().upsertThread({ ...thread, history: pending });
    const request = load().finally(() => {
      if (this.olderReads.get(threadId) === request) this.olderReads.delete(threadId);
    });
    this.olderReads.set(threadId, request);
    return request;
  }

  async renameThread(threadId: string, title: string) {
    if (!this.repository.updateThread) {
      return;
    }

    await this.updateThread(threadId, { title });
  }

  // Refreshes one thread from the repository and replaces the hydrated copy in
  // the runtime store. UI code should prefer this over calling app APIs.
  async refreshThread(threadId: string, reconcile = false) {
    // The attached stream is the current UI projection. A separate refresh
    // must not overwrite its committed parts with an older persisted snapshot.
    if (!reconcile && this.hasLocalRun(threadId)) {
      const current = this.getThread(threadId);
      if (current) return current;
    }
    const owner = this.operations.get(threadId);
    const request = this.repository.getThread(threadId, { limit: HISTORY_PAGE_SIZE });
    this.reads.set(threadId, request);
    try {
      const refreshed = await request;
      const current = this.getThread(threadId);
      if (this.disposed || this.reads.get(threadId) !== request ||
          this.operations.get(threadId) !== owner) return current ?? refreshed;
      this.olderReads.delete(threadId);
      const merged = mergeThreadMessagesPreservingRuntimeState(preserveLoadedPrefix(refreshed, current), current);
      this.store.getState().upsertThread(merged);
      this.store.getState().markHydrated(threadId);
      if (this.getState().activeThreadId === threadId) this.store.getState().setThreadStatus("ready");
      if (!reconcile) this.attachPersistedRun(merged);
      return merged;
    } catch (error) {
      if (this.reads.get(threadId) === request && this.getState().activeThreadId === threadId &&
          !this.getState().hydratedThreadIds.includes(threadId)) this.store.getState().setThreadStatus("error");
      throw error;
    } finally {
      if (this.reads.get(threadId) === request) this.reads.delete(threadId);
    }
  }

  // Updates mutable thread fields through the repository boundary and keeps the
  // store in sync with the persisted result.
  async updateThread(
    threadId: string,
    input: {
      title?: string;
      workspaceId?: string | null;
      metadata?: Record<string, unknown>;
    },
  ) {
    if (!this.repository.updateThread) {
      throw new Error("Thread updates are not supported by this repository");
    }

    const updated = await this.repository.updateThread(threadId, input);
    const current = this.getThread(threadId);
    if (this.disposed || !current) return updated;
    const merged = {
      ...current,
      title: updated.title,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
      metadata: updated.metadata,
    };
    this.store.getState().upsertThread(merged);
    return merged;
  }

  private async removeThread(threadId: string, remove: () => Promise<void>) {
    if (this.removing.has(threadId)) throw new Error("Thread removal already in progress");
    this.removing.add(threadId);
    try {
      await remove();
      if (this.disposed) return;
      this.reads.delete(threadId);
      this.olderReads.delete(threadId);
      this.store.getState().setThreads(this.getState().threads.filter(thread => thread.id !== threadId));
      await this.loadThreads();
    } finally {
      this.removing.delete(threadId);
    }
  }

  // Archives a thread and removes it from the active in-memory list when the
  // repository exposes archival support.
  async archiveThread(threadId: string) {
    if (this.isThreadBusy(threadId)) throw new Error("A run is already in progress");
    if (!this.repository.archiveThread) {
      throw new Error("Thread archive is not supported by this repository");
    }

    await this.removeThread(threadId, () => this.repository.archiveThread!(threadId));
  }

  // Deletes a thread and refreshes the thread list so selection can move to a
  // surviving thread.
  async deleteThread(threadId: string) {
    if (this.isThreadBusy(threadId)) throw new Error("A run is already in progress");
    if (!this.repository.deleteThread) {
      throw new Error("Thread deletion is not supported by this repository");
    }

    await this.removeThread(threadId, () => this.repository.deleteThread!(threadId));
  }

  // Returns the UI to the pure welcome draft state without persisting any new
  // thread. The first subsequent send remains the only thread-creation point.
  enterWelcomeState() {
    this.store.getState().setActiveThreadId(null);
    this.store.getState().trimHistory();
    this.store.getState().setThreadStatus("idle");
  }

  // Cancels the in-flight assistant run if the current transport supports AbortSignal.
  cancelSend(threadId: string | null = this.getState().activeThreadId) {
    const operation = this.operations.get(threadId);
    if (operation && !operation.settling) operation.controller.abort();
  }

  dispose() {
    this.disposed = true;
    this.reads.clear();
    this.olderReads.clear();
    for (const operation of this.operations.values()) operation.controller.abort();
  }

  // Removes one message from the in-memory thread snapshot. This is used to
  // retract optimistic assistant placeholders when a send fails before any
  // persisted assistant content exists.
  removeMessage(threadId: string, messageId: string) {
    this.store.getState().removeMessage(threadId, messageId);
  }

  // Updates the local draft text without involving any external protocol.
  setComposerText(text: string) {
    this.store.getState().setComposerText(text);
  }

  // Replaces the local attachment draft list from a UI file selection.
  setComposerAttachments(attachments: File[]) {
    this.store.getState().setComposerAttachments(
      attachments.map((file) => ({
        id: this.createId(),
        kind: file.type.startsWith("image/") ? "image" : "file",
        file,
        status: "idle",
      })),
    );
  }

  // Appends new local attachment drafts without replacing the current list.
  appendComposerAttachments(attachments: File[]) {
    this.store.getState().appendComposerAttachments(
      attachments.map((file) => ({
        id: this.createId(),
        kind: file.type.startsWith("image/") ? "image" : "file",
        file,
        status: "idle",
      })),
    );
  }

  // Removes one local attachment draft before send. Uploaded-but-unsent
  // attachments currently stay server-side; explicit remote cleanup can be
  // added once the backend exposes attachment deletion.
  removeComposerAttachment(attachmentId: string) {
    this.store.getState().removeComposerAttachment(attachmentId);
  }

  private getComposerDraft(threadId: string | null): ChatComposerState {
    const state = this.getState();
    if (state.activeThreadId === threadId) {
      return state.composer;
    }

    return state.composerDrafts[composerDraftKey(threadId)] ?? {
      text: "",
      attachments: [],
    };
  }

  // Uploads pending composer attachments through the attachment driver and
  // stores the resulting canonical message parts on the draft entries.
  private async uploadComposerAttachments(threadId: string | null, signal: AbortSignal) {
    if (!this.attachmentDriver) {
      return;
    }

    const attachments = this.getComposerDraft(threadId).attachments;
    const next = [...attachments];

    for (let index = 0; index < next.length; index += 1) {
      signal.throwIfAborted();
      const attachment = next[index];
      if (!attachment || attachment.status === "uploaded") {
        continue;
      }

      next[index] = {
        ...attachment,
        status: "uploading",
      };
      this.store.getState().setComposerAttachmentsForThread(threadId, next);

      try {
        const uploadedPart = await this.attachmentDriver.upload(attachment.file);
        next[index] = {
          ...attachment,
          status: "uploaded",
          uploadedPart,
        };
        this.store.getState().setComposerAttachmentsForThread(threadId, next);
      } catch (error) {
        next[index] = {
          ...attachment,
          status: "error",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
        this.store.getState().setComposerAttachmentsForThread(threadId, next);
        throw error;
      }
    }
  }

  // Sends the current composer draft through the configured run driver.
  private async sendInternal(
    operation: RunOperation,
    overrides: SendOverrides = {},
  ) {
    const sourceThreadId = operation.threadId;
    const creation = sourceThreadId === null ? this.getThreadCreateInput() : undefined;
    const reusable = sourceThreadId === null ? this.policies.threadCreation?.findReusableThread?.(this.getState()) : undefined;
    const controller = operation.controller;
    if (!overrides.userParts) await this.uploadComposerAttachments(sourceThreadId, controller.signal);
    controller.signal.throwIfAborted();
    const parts =
      overrides.userParts ?? buildOutgoingUserParts(this.getComposerDraft(sourceThreadId));
    if (parts.length === 0) {
      return;
    }

    const selected = await this.resolveThreadForSend(operation, creation, reusable);
    if (!selected) throw new Error("No active thread");
    const thread = !overrides.history && selected.history?.olderCount
      ? await this.completeHistory(selected, operation) : selected;

    const pending = thread.messages.at(-1)?.metadata?.agent as { runtime?: string; status?: string } | undefined;
    if (pending?.runtime === "durable" && ["running", "waiting_approval"].includes(pending.status ?? "")) {
      throw new Error("A persisted run already owns this thread; reopen the thread to resume it");
    }
    controller.signal.throwIfAborted();
    await this.policies.sendLifecycle?.beforeSend?.({
      state: this.getState(),
      activeThread: thread,
    });

    controller.signal.throwIfAborted();
    const history = overrides.history ?? thread.messages;
    const currentUserMessageId = overrides.userMessageId ?? null;
    const historyAlreadyContainsCurrentUser =
      currentUserMessageId !== null &&
      history.at(-1)?.id === currentUserMessageId;
    const runHistory = historyAlreadyContainsCurrentUser
      ? history.slice(0, -1)
      : history;

    const createdAt = this.now();
    const userMessage: ChatMessage = {
      id: overrides.userMessageId ?? this.createId(),
      threadId: thread.id,
      role: "user",
      parts,
      createdAt,
      parentId: runHistory.at(-1)?.id ?? null,
      status: "complete",
    };

    let assistantMessageId = overrides.assistantMessageId ?? this.createId();
    const assistantMessage: ChatMessage = {
      id: assistantMessageId,
      threadId: thread.id,
      role: "assistant",
      parts: overrides.assistantParts ?? [],
      createdAt,
      parentId:
        overrides.assistantParentId !== undefined
          ? overrides.assistantParentId
          : userMessage.id,
      status: "streaming",
      ...(overrides.assistantMetadata
        ? { metadata: overrides.assistantMetadata }
        : {}),
    };

    const activeThread = {
      ...thread,
      messages: runHistory,
    };

    if (!overrides.skipUserAppend) {
      this.store.getState().appendMessage(thread.id, userMessage);
    }
    this.store.getState().appendMessage(thread.id, assistantMessage);
    this.store.getState().resetComposerForThread(sourceThreadId);
    if (sourceThreadId !== thread.id) {
      this.store.getState().resetComposerForThread(thread.id);
    }
    this.setOperationStatus(operation, { type: "running" });
    try {
      let streamErrorMessage: string | null = null;
      let runCancelled=false;
      await this.runDriver.run(
        {
          thread: activeThread,
          message: userMessage,
          history: activeThread.messages,
          signal: controller.signal,
          options: overrides.runOptions,
        },
        async (event) => {
          if (!this.ownsOperation(operation)) return;
          if(event.type==="message:start"&&event.messageId&&event.messageId!==assistantMessageId){
            const current=this.getMessage(thread.id,assistantMessageId);
            const persisted=this.getMessage(thread.id,event.messageId);
            if(current&&persisted?.parentId===current.parentId&&persisted.role==="assistant"){
              this.store.getState().removeMessage(thread.id,assistantMessageId);
              assistantMessageId=event.messageId;
            }else if(current&&!persisted){
              this.store.getState().replaceMessage(thread.id,assistantMessageId,{...current,id:event.messageId});
              assistantMessageId=event.messageId;
            }
            return;
          }
          if(event.type==="run:cancelled"){
            runCancelled=true;
            this.store.getState().patchMessage(thread.id,assistantMessageId,{status:"cancelled"});
            this.setOperationStatus(operation, { type: "cancelled" });
            return;
          }
          if (event.type === "message:part") {
            this.store
              .getState()
              .appendMessagePart(thread.id, assistantMessageId, event.part);
            return;
          }

          if (event.type === "message:replace") {
            const current = this.getMessage(thread.id, assistantMessageId);
            if (!current) {
              return;
            }

            this.store.getState().replaceMessage(thread.id, assistantMessageId, {
              ...current,
              parts: event.parts,
            });
            return;
          }

          if (event.type === "message:metadata") {
            const current = this.getMessage(thread.id, assistantMessageId);
            if (!current) {
              return;
            }

            this.store.getState().patchMessage(thread.id, assistantMessageId, {
              metadata: mergeMetadata(current.metadata, event.metadata),
            });
            return;
          }

          if (event.type === "message:tool") {
            const current = this.getMessage(thread.id, assistantMessageId);
            if (!current) {
              return;
            }
            this.store.getState().patchMessage(thread.id, assistantMessageId, {
              toolTrace: upsertToolTrace(current.toolTrace, {
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                status: event.status,
                ...(event.input ? { input: event.input } : {}),
                ...(Object.prototype.hasOwnProperty.call(event, "output")
                  ? { output: event.output }
                  : {}),
                ...(event.errorMessage ? { errorMessage: event.errorMessage } : {}),
              }),
            });
            return;
          }

          if (event.type === "message:error") {
            streamErrorMessage = event.errorMessage;
            this.store.getState().patchMessage(thread.id, assistantMessageId, {
              status: "error",
              errorMessage: event.errorMessage,
            });
            return;
          }

          if (event.type === "message:finish") {
            if (streamErrorMessage) {
              return;
            }
            this.store.getState().patchMessage(thread.id, assistantMessageId, {
              status: "complete",
            });
            return;
          }

          if (event.type === "run:error") {
            streamErrorMessage = event.errorMessage;
            this.setOperationStatus(operation, {
              type: "error",
              message: event.errorMessage,
            });
            this.store.getState().patchMessage(thread.id, assistantMessageId, {
              status: "error",
              errorMessage: event.errorMessage,
            });
            return;
          }

          // Keep ownership through reconciliation and post-send media work.
          // A terminal event alone does not release the local operation.
        },
      );
      if (!this.ownsOperation(operation)) return;
      operation.settling = true;
      if (runCancelled) { await this.reconcileThreadAfterSend(thread.id); return; }
      controller.signal.throwIfAborted();
      if (streamErrorMessage) {
        const streamError = new Error(streamErrorMessage);
        await this.policies.sendLifecycle?.afterSendError?.({
          thread,
          userMessage,
          error: streamError,
        });
        try {
          await this.reconcileThreadAfterSend(thread.id);
        } catch {
          // Keep the streamed assistant error visible if backend refresh fails.
        }
        return;
      }
      const completedAssistantMessage = this.getMessage(thread.id, assistantMessageId);
      const completedThread = this.getThread(thread.id);
      if (completedAssistantMessage && completedThread) {
        await this.policies.sendLifecycle?.afterSendSuccess?.({
          thread: completedThread,
          userMessage,
          assistantMessage: completedAssistantMessage,
        });
      }

      await this.reconcileThreadAfterSend(thread.id);
    } catch (error) {
      const normalizedError =
        error instanceof Error ? error : new Error("Failed to run chat");
      if (!this.ownsOperation(operation)) return;
      operation.settling = true;
      const isCancelled = normalizedError.name === "AbortError";
      if (isCancelled) {
        this.store.getState().removeMessage(thread.id, assistantMessageId);
        this.setOperationStatus(operation, { type: "cancelled" });
        try {
          await this.reconcileThreadAfterSend(thread.id);
        } catch {
          // keep local cancelled state if refresh fails
        }
        return;
      }
      const errorMessage = normalizedError.message;
      this.setOperationStatus(operation, {
        type: "error",
        message: errorMessage,
      });
      await this.policies.sendLifecycle?.afterSendError?.({
        thread,
        userMessage,
        error: normalizedError,
      });

      this.store.getState().removeMessage(thread.id, assistantMessageId);
      this.store.getState().patchMessage(thread.id, userMessage.id, {
        status: "complete",
      });

      try {
        await this.reconcileThreadAfterSend(thread.id);
      } catch {
        // Keep the original send failure as the surfaced error. Reconciliation
        // is best-effort and must not hide the transport error that triggered it.
      }
      throw error;
    }
  }

  async send(options?: SendOverrides["runOptions"]) {
    const threadId = this.getState().activeThreadId;
    if (this.disposed || this.isThreadBusy(threadId)) return;
    const operation = this.beginOperation(threadId);
    await this.executeOperation(operation, () => this.sendInternal(operation, { runOptions: options }));
  }

  // Edits can cross the page boundary (the parent of the first visible
  // assistant). Keep that parent visible without mounting the entire prompt.
  private showEditedHistory(selected: ChatThread, history: ChatMessage[]) {
    const olderCount = Math.min(selected.history?.olderCount ?? 0, history.length - 1);
    this.store.getState().upsertThread({
      ...selected,
      messages: olderCount ? history.slice(olderCount) : history,
      history: selected.history && { olderCount },
    });
  }

  async regenerate(messageId: string) {
    if (this.isThreadBusy(this.getState().activeThreadId)) {
      throw new Error("A run is already in progress");
    }

    const selected = this.getActiveThread();
    if (!selected) throw new Error("No active thread");
    const operation = this.beginOperation(selected.id);
    await this.executeOperation(operation, async () => {
      const thread = selected.history?.olderCount ? await this.completeHistory(selected, operation) : selected;
      const index = thread.messages.findIndex((message) => message.id === messageId);
      if (index < 0) {
        throw new Error("Message not found");
      }

      const targetMessage = thread.messages[index];
      if (!targetMessage || targetMessage.role !== "assistant") {
        throw new Error("Regenerate target must be an assistant message");
      }

      let userIndex = index - 1;
      while (userIndex >= 0 && thread.messages[userIndex].role !== "user") userIndex--;
      if (userIndex < 0) throw new Error("Unable to locate the parent user message");
      const userMessage = thread.messages[userIndex];

      const nextHistory = thread.messages.slice(0, userIndex + 1);
      this.showEditedHistory(selected, nextHistory);

      const userParts = userMessage.parts;
      await this.sendInternal(operation, {
        history: nextHistory,
        userMessageId: userMessage.id,
        userParts,
        skipUserAppend: true,
      });
    });
  }

  async editUserMessage(
    messageId: string,
    text: string,
    parts?: ChatMessagePart[],
  ) {
    if (this.isThreadBusy(this.getState().activeThreadId)) {
      throw new Error("A run is already in progress");
    }

    const selected = this.getActiveThread();
    if (!selected) throw new Error("No active thread");
    const operation = this.beginOperation(selected.id);
    await this.executeOperation(operation, async () => {
      const thread = selected.history?.olderCount ? await this.completeHistory(selected, operation) : selected;
      const index = thread.messages.findIndex((message) => message.id === messageId);
      if (index < 0) {
        throw new Error("Message not found");
      }

      const targetMessage = thread.messages[index];
      if (!targetMessage || targetMessage.role !== "user") {
        throw new Error("Edit target must be a user message");
      }

      const nextUserParts =
        parts && parts.length > 0
          ? parts
          : [{ type: "text", text } satisfies ChatMessagePart];
      const nextContent =
        nextUserParts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
          .trim() || text;
      const updatedTargetMessage: ChatMessage = {
        ...targetMessage,
        parts: nextUserParts,
      };
      const nextLocalHistory = [
        ...thread.messages.slice(0, index),
        updatedTargetMessage,
      ];

      this.showEditedHistory(selected, nextLocalHistory);

      await this.repository.createMessage(thread.id, {
        id: targetMessage.id,
        role: "user",
        content: nextContent,
        parentId: targetMessage.parentId,
        parts: nextUserParts,
        metadata: targetMessage.metadata,
      });

      await this.sendInternal(operation, {
        history: nextLocalHistory,
        userMessageId: targetMessage.id,
        userParts: nextUserParts,
        skipUserAppend: true,
      });
    });
  }

  // Reads a thread from the current store snapshot.
  getThread(threadId: string) {
    return this.getState().threads.find((thread) => thread.id === threadId) ?? null;
  }

  // Reads a message from the current store snapshot.
  getMessage(threadId: string, messageId: string) {
    return (
      this.getThread(threadId)?.messages.find((message) => message.id === messageId) ??
      null
    );
  }
}
