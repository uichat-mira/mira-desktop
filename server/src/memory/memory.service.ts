import type { Observation } from "./learning/observations.js";
import type { ConsolidationState, StoredSettings } from "./consolidation/storage.js";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import type { ChannelAccess } from "@/integrations/pi-channel/bindings";
import { memoryAllowed, privateMemoryScope, type MemoryScope, type MemoryAudience } from "./memory-access.js";
import { FileMemoryRepository } from "./file-memory.repository.js";
import { validateMemoryPatchProposals } from "./memory-policy.js";
import { VersionedMemoryRepository, type MemoryActionStore } from "./versioned-memory.repository.js";
import { LegacyMemoryProjection } from "./legacy-memory-projection.js";
import { selectMemoryContext } from "./memory-selection.js";
import { MemoryChangeError } from "./types.js";
import type {
  MemoryChange,
  MemoryAccessState,
  MemoryConversationChange,
  MemoryProjectionState,
  MemoryTarget,
  ConversationMemorySource,
  MemoryApplyResult,
  MemoryConsolidator,
  MemoryContextSnapshot,
  MemoryKind,
  MemoryOverview,
  MemoryOverviewRecord,
  MemoryRecord,
  MemorySource,
  MemoryTurnLedger,
} from "./types.js";

const EMPTY_APPLY_RESULT: MemoryApplyResult = {
  created: 0,
  replaced: 0,
  deleted: 0,
};
const EMPTY_CONTEXT: MemoryContextSnapshot = {
  content: "",
  updatedAt: null,
  recordCount: 0,
};

const toOverviewRecord = (record: MemoryRecord): MemoryOverviewRecord => ({
  id: record.id,
  kind: record.kind,
  content: record.content,
  version: record.version,
  origin: !record.sources.length
    ? "unknown"
    : record.sources.some((source) => source.type === "manual")
      ? "manual"
      : "conversation",
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
});

const createManualSource = (): MemorySource => ({
  type: "manual",
  operationId: `manual_${crypto.randomUUID()}`,
});

type Repository = FileMemoryRepository | VersionedMemoryRepository;

export type AudienceResolver = (userId: number, threadId: string, channel?: ChannelAccess) => MemoryAudience;
type ConversationGrant = { scope: MemoryScope; channelAccess?: ChannelAccess; action: "write" | "learn" };

export class MemoryService {
  private readonly cancellations = new Map<number, number>();
  private readonly legacyProjection = new LegacyMemoryProjection();
  private readonly commitQueues = new Map<number, Promise<void>>();

  constructor(
    private readonly storage: Repository | ((userId: number) => Repository),
    private readonly consolidator: MemoryConsolidator,
    private readonly turnLedger: MemoryTurnLedger,
    private readonly audience?: AudienceResolver,
    private readonly upgrade?: (userId: number) => void,
  ) {}

  private repositoryFor(userId: number) {
    return typeof this.storage === "function" ? this.storage(userId) : this.storage;
  }

  hasVersionedStore(userId: number) {
    return this.repositoryFor(userId) instanceof VersionedMemoryRepository;
  }

  private versioned(userId: number) {
    const repository = this.repositoryFor(userId);
    if (!(repository instanceof VersionedMemoryRepository)) {
      throw new MemoryChangeError("unavailable");
    }
    return repository;
  }

  async preview(userId: number, target: MemoryTarget) {
    return this.versioned(userId).preview(userId, target);
  }

  change(userId: number, change: MemoryChange) {
    return this.runCommitSerialized(userId, async () =>
      this.versioned(userId).change(userId, change),
    );
  }

  private permitted(userId: number, source: ConversationMemorySource, grant?: ConversationGrant) {
    // Standalone repositories have no host route. Hosted services always
    // require a live binding, including after waiting for a serialized write.
    if (!this.audience && !grant) return true;
    if (!grant || !privateMemoryScope(grant.scope) || !grant.scope.access ||
        grant.scope.userId !== userId ||
        (this.audience && this.audience(userId, source.threadId, grant.channelAccess) !== grant.scope.audience)) return false;
    return memoryAllowed(grant.scope, grant.action, this.accessState(userId));
  }

  // Resolve the caller and original message *after* any prior turn or
  // settings change has drained. No async work inside the SQLite transaction.
  chatAction<T>(
    userId: number, key: string,
    authorize: () => { source: ConversationMemorySource; grant: ConversationGrant },
    operation: (store: MemoryActionStore) => T,
  ): Promise<T> {
    return this.runCommitSerialized(userId, async () => {
      const { source, grant } = authorize();
      if (!grant.scope.access || !this.permitted(userId,source,grant))
        throw new MemoryChangeError("unavailable");
      return this.versioned(userId).chatAction(userId,source,grant.scope.access,key,operation);
    });
  }

  admitConversation(userId: number, source: ConversationMemorySource, grant?: ConversationGrant) {
    if (!this.permitted(userId, source, grant)) throw new MemoryChangeError("unavailable");
    const admission = this.versioned(userId).admitConversation(userId, source);
    return { ...admission, grant: grant && structuredClone(grant) };
  }

  recordConversation(
    userId: number,
    admission: ReturnType<MemoryService["admitConversation"]>,
    changes: MemoryConversationChange[],
  ) {
    return this.runCommitSerialized(userId, async () => {
      if (!this.permitted(userId, admission.source, admission.grant)) throw new MemoryChangeError("unavailable");
      return this.versioned(userId).recordConversation(userId, admission, changes);
    });
  }

  private runCommitSerialized<T>(userId: number, operation: () => Promise<T>): Promise<T> {
    const previous = this.commitQueues.get(userId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.commitQueues.set(
      userId,
      current.then(
        () => undefined,
        () => undefined,
      ),
    );
    return current;
  }

  private async readOverview(userId: number): Promise<MemoryOverview> {
    const repository = this.repositoryFor(userId);
    if (repository instanceof VersionedMemoryRepository) {
      const { enabled, autoRemember, records } = repository.snapshot(userId);
      return { enabled, autoRemember, records: records.map(toOverviewRecord) };
    }
    const [settings, records] = await Promise.all([
      repository.getSettings(userId),
      repository.list(userId),
    ]);
    return {
      enabled: settings.enabled,
      records: records
        .map(toOverviewRecord)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    };
  }

  getOverview(userId: number): Promise<MemoryOverview> {
    return this.readOverview(userId);
  }

  upgradeProfile(userId: number) {
    return this.runCommitSerialized(userId, async () => {
      if (!this.hasVersionedStore(userId)) {
        if (!this.upgrade) throw new MemoryChangeError("unavailable");
        this.upgrade(userId);
      }
      return this.readOverview(userId);
    });
  }

  sourceRecord(userId: number, target: MemoryTarget) {
    const record = this.versioned(userId).snapshot(userId).records.find(r => r.id === target.id);
    if (!record || record.version !== target.expectedVersion) throw new MemoryChangeError("missing");
    return record;
  }

  registerObservation(userId: number, resolve: () => Observation | undefined) {
    return this.runCommitSerialized(userId, async () =>
      this.versioned(userId).registerObservation(userId, resolve),
    );
  }

  observations(userId: number, epoch: string, ids?: string[]) {
    return this.versioned(userId).observations(userId, epoch, ids);
  }

  consolidationState(userId: number) {
    return this.versioned(userId).consolidationState(userId);
  }

  updateConsolidation(userId: number, update: (current: ConsolidationState) => StoredSettings) {
    return this.runCommitSerialized(userId, async () =>
      this.versioned(userId).updateConsolidation(userId, update),
    );
  }

  setAutoRemember(userId: number, enabled: boolean) {
    return this.runCommitSerialized(userId, async () => {
      this.versioned(userId).setAutoRemember(userId, enabled);
      return this.readOverview(userId);
    });
  }

  setEnabled(userId: number, enabled: boolean): Promise<MemoryOverview> {
    if (!enabled) this.cancellations.set(userId, (this.cancellations.get(userId) ?? 0) + 1);
    return this.runCommitSerialized(userId, async () => {
      const repository = this.repositoryFor(userId);
      if (repository instanceof VersionedMemoryRepository) {
        repository.setEnabled(userId, enabled);
      } else {
        await repository.updateSettings(userId, { enabled });
      }
      return this.readOverview(userId);
    });
  }

  processedTurns(userId: number, threadId: string, channel?: ChannelAccess) {
    const audience = this.audience?.(userId, threadId, channel);
    if (this.audience && audience !== "desktop" && audience !== "owner") {
      throw new MemoryChangeError("unavailable");
    }
    const repo = this.repositoryFor(userId);
    if (repo instanceof VersionedMemoryRepository) return repo.processedTurns(userId, threadId);
    if (this.turnLedger instanceof FileMemoryTurnLedger) return this.turnLedger.processedTurns(userId, threadId);
    throw new MemoryChangeError("unavailable");
  }

  accessState(userId: number): MemoryAccessState {
    return this.repositoryFor(userId).accessState(userId);
  }

  projectionState(userId: number): MemoryProjectionState {
    const repository = this.repositoryFor(userId);
    if (repository instanceof VersionedMemoryRepository)
      return repository.projectionState(userId);
    return this.legacyProjection.read(
      repository.userDir(userId),
      repository.accessState(userId),
    );
  }

  buildContextSync(userId: number, question?: string): MemoryContextSnapshot {
    const repository = this.repositoryFor(userId);
    if (repository instanceof VersionedMemoryRepository) {
      const { enabled, records, updatedAt } = repository.snapshot(userId, true);
      return enabled ? selectMemoryContext(records, updatedAt, [], question) : { ...EMPTY_CONTEXT };
    }
    const state = this.projectionState(userId);
    if (!state.enabled) {
      return { ...EMPTY_CONTEXT };
    }
    return selectMemoryContext(state.current, repository.updatedAtSync(userId), [], question);
  }

  async buildContext(userId: number): Promise<MemoryContextSnapshot> {
    return this.buildContextSync(userId);
  }

  async commitTurn(input: {
    grant?: ConversationGrant;
    userId: number;
    source: ConversationMemorySource;
    userText: string;
    assistantText: string;
  }): Promise<MemoryApplyResult> {
    const generation = this.cancellations.get(input.userId);
    const allowed = () => this.cancellations.get(input.userId) === generation &&
      (!input.grant || input.grant.action === "learn") &&
      this.permitted(input.userId, input.source, input.grant);
    if (!allowed()) return { ...EMPTY_APPLY_RESULT };
    const userText = input.userText.trim();
    const assistantText = input.assistantText.trim();
    if (!userText || !assistantText) {
      return { ...EMPTY_APPLY_RESULT };
    }

    return this.runCommitSerialized(input.userId, async () => {
      if (!allowed()) return { ...EMPTY_APPLY_RESULT };
      // V1's unversioned consolidator cannot write through a V2 cutover.
      const repository = this.repositoryFor(input.userId);
      if (repository instanceof VersionedMemoryRepository) {
        return { ...EMPTY_APPLY_RESULT };
      }
      if (await this.turnLedger.has(input.userId, input.source)) {
        return { ...EMPTY_APPLY_RESULT };
      }

      if (!(await repository.getSettings(input.userId)).enabled) {
        await this.turnLedger.mark(input.userId, input.source);
        return { ...EMPTY_APPLY_RESULT };
      }

      const existing = await repository.list(input.userId);
      if (!allowed()) return { ...EMPTY_APPLY_RESULT };
      const proposals = await this.consolidator.propose({
        userId: input.userId,
        source: input.source,
        userText,
        assistantText,
        existing,
      });
      if (!allowed()) return { ...EMPTY_APPLY_RESULT };
      const patches = validateMemoryPatchProposals({
        proposals,
        automatic: true,
        existing,
        source: input.source,
      });
      const result =
        patches.length > 0
          ? await repository.apply(input.userId, patches)
          : { ...EMPTY_APPLY_RESULT };

      await this.turnLedger.mark(input.userId, input.source);
      return result;
    });
  }

  async createManual(
    userId: number,
    input: { kind: MemoryKind; content: string },
  ): Promise<MemoryOverview> {
    return this.runCommitSerialized(userId, async () => {
      const repository = this.repositoryFor(userId);
      if (repository instanceof VersionedMemoryRepository)
        throw new MemoryChangeError("unavailable");
      const existing = await repository.list(userId);
      const patches = validateMemoryPatchProposals({
        existing,
        source: createManualSource(),
        proposals: [
          {
            operation: "create",
            kind: input.kind,
            content: input.content,
            confidence: 1,
            reason: "用户通过个性化设置明确新增记忆",
          },
        ],
      });
      if (patches.length > 0) {
        await repository.apply(userId, patches);
      }
      return this.readOverview(userId);
    });
  }

  async updateManual(
    userId: number,
    id: string,
    input: { kind: MemoryKind; content: string },
  ): Promise<MemoryOverview | null> {
    return this.runCommitSerialized(userId, async () => {
      const repository = this.repositoryFor(userId);
      if (repository instanceof VersionedMemoryRepository)
        throw new MemoryChangeError("unavailable");
      const existing = await repository.list(userId);
      if (!existing.some((record) => record.id === id)) return null;

      const patches = validateMemoryPatchProposals({
        existing,
        source: createManualSource(),
        proposals: [
          {
            operation: "replace",
            targetId: id,
            kind: input.kind,
            content: input.content,
            confidence: 1,
            reason: "用户通过个性化设置明确修改记忆",
          },
        ],
      });
      if (patches.length > 0) {
        await repository.apply(userId, patches);
      }
      return this.readOverview(userId);
    });
  }

  async deleteManual(userId: number, id: string): Promise<MemoryOverview | null> {
    return this.runCommitSerialized(userId, async () => {
      const repository = this.repositoryFor(userId);
      if (repository instanceof VersionedMemoryRepository)
        throw new MemoryChangeError("unavailable");
      const existing = await repository.list(userId);
      if (!existing.some((record) => record.id === id)) return null;

      const patches = validateMemoryPatchProposals({
        existing,
        source: createManualSource(),
        proposals: [
          {
            operation: "delete",
            targetId: id,
            confidence: 1,
            reason: "用户通过个性化设置明确删除记忆",
          },
        ],
      });
      if (patches.length > 0) {
        await repository.apply(userId, patches);
      }
      return this.readOverview(userId);
    });
  }
}
