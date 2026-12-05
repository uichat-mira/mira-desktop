import { createStore, type StoreApi } from "zustand/vanilla";
import type { WorkbenchRecoveryStore, WorkbenchSavedTab } from "./recovery";
import type {
  OpenWorkbenchSurfaceOptions,
  WorkbenchLifecycleEvent,
  WorkbenchLifecycleListener,
  WorkbenchRuntimeState,
  WorkbenchSessionView,
  WorkbenchSurfaceDefinition,
  WorkbenchSurfaceInstance,
  WorkbenchSurfaceOwner,
  WorkbenchTabRecord,
} from "./types";

export const DEFAULT_AUXILIARY_WIDTH_PX = 420;
export const WORKBENCH_BOOTSTRAP_SESSION_ID = "__workbench_bootstrap__";

type WorkbenchSessionSnapshot = Pick<
  WorkbenchRuntimeState,
  "instances" | "auxiliaryGroup" | "auxiliaryVisible" | "auxiliaryWidthPx"
>;

const createInitialSessionState = (): WorkbenchSessionSnapshot => ({
  instances: {},
  auxiliaryGroup: {
    id: "auxiliary",
    instanceIds: [],
    activeSurfaceId: null,
  },
  auxiliaryVisible: false,
  auxiliaryWidthPx: DEFAULT_AUXILIARY_WIDTH_PX,
});

const cloneSessionState = (
  session: WorkbenchSessionSnapshot,
): WorkbenchSessionSnapshot => ({
  instances: { ...session.instances },
  auxiliaryGroup: {
    ...session.auxiliaryGroup,
    instanceIds: [...session.auxiliaryGroup.instanceIds],
  },
  auxiliaryVisible: session.auxiliaryVisible,
  auxiliaryWidthPx: session.auxiliaryWidthPx,
});

const captureSessionState = (
  state: WorkbenchRuntimeState,
): WorkbenchSessionSnapshot =>
  cloneSessionState({
    instances: state.instances,
    auxiliaryGroup: state.auxiliaryGroup,
    auxiliaryVisible: state.auxiliaryVisible,
    auxiliaryWidthPx: state.auxiliaryWidthPx,
  });

const createInitialState = (): WorkbenchRuntimeState => ({
  registeredDefinitionIds: [],
  activeSessionId: WORKBENCH_BOOTSTRAP_SESSION_ID,
  ...createInitialSessionState(),
});

const stripDefinitionFromSession = (
  session: WorkbenchSessionSnapshot,
  definitionId: string,
): WorkbenchSessionSnapshot => {
  const removedIds = new Set(
    session.auxiliaryGroup.instanceIds.filter(
      (instanceId) =>
        session.instances[instanceId]?.definitionId === definitionId,
    ),
  );
  if (removedIds.size === 0) {
    return session;
  }

  const remainingIds = session.auxiliaryGroup.instanceIds.filter(
    (instanceId) => !removedIds.has(instanceId),
  );
  const activeSurfaceId = removedIds.has(
    session.auxiliaryGroup.activeSurfaceId ?? "",
  )
    ? (remainingIds.at(-1) ?? null)
    : session.auxiliaryGroup.activeSurfaceId;
  const instances = { ...session.instances };
  for (const instanceId of removedIds) {
    delete instances[instanceId];
  }

  return {
    ...session,
    instances,
    auxiliaryGroup: {
      ...session.auxiliaryGroup,
      instanceIds: remainingIds,
      activeSurfaceId,
    },
  };
};

const resolveTitle = (
  definition: WorkbenchSurfaceDefinition,
  instanceId: string,
  options: OpenWorkbenchSurfaceOptions,
) =>
  options.title ??
  (typeof definition.title === "function"
    ? definition.title({ payload: options.payload, instanceId })
    : definition.title);

export type ActivateWorkbenchSessionOptions = {
  migrateCurrent?: boolean;
  discardCurrent?: boolean;
};

export class WorkbenchRuntime {
  readonly store: StoreApi<WorkbenchRuntimeState>;
  private readonly definitions = new Map<string, WorkbenchSurfaceDefinition>();
  private readonly inactiveSessions = new Map<
    string,
    WorkbenchSessionSnapshot
  >();
  private readonly lifecycleListeners = new Set<WorkbenchLifecycleListener>();
  private nextInstanceSequence = 1;
  private nextOccurrenceSequence = 1;

  constructor(private readonly recovery?: WorkbenchRecoveryStore) {
    this.store = createStore<WorkbenchRuntimeState>()(() => createInitialState());
  }

  private savedTab(instance: WorkbenchSurfaceInstance): WorkbenchSavedTab | null {
    const codec = this.definitions.get(instance.definitionId)?.recovery;
    if (!instance.unavailableRecovery && !codec) return null;
    try {
      return {
        id: instance.id, definitionId: instance.definitionId,
        title: instance.title.slice(0, 1024),
        checkpoint: instance.unavailableRecovery
          ? instance.unavailableRecovery.checkpoint : codec!.capture(instance),
      };
    } catch (error) {
      console.error("[Workbench checkpoint capture]", error);
      return null;
    }
  }

  private persistSession(sessionId: string) {
    if (!this.recovery) return;
    const session = this.getSessionSnapshot(sessionId);
    if (!session) return;
    const tabs = session.auxiliaryGroup.instanceIds.flatMap((id) => {
      const instance = session.instances[id];
      const tab = instance && this.savedTab(instance);
      return tab ? [tab] : [];
    });
    this.recovery.write(sessionId, {
      version: 1, tabs,
      activeId: tabs.some((tab) => tab.id === session.auxiliaryGroup.activeSurfaceId)
        ? session.auxiliaryGroup.activeSurfaceId : tabs.at(-1)?.id ?? null,
      visible: session.auxiliaryVisible, width: session.auxiliaryWidthPx,
    });
  }

  private unavailableTab(tab: WorkbenchSavedTab): WorkbenchSurfaceInstance {
    return {
      id: tab.id, definitionId: tab.definitionId, kind: tab.definitionId,
      occurrenceId: `surface-occurrence:${this.nextOccurrenceSequence++}`,
      title: tab.title, groupId: "auxiliary", keepAlive: false,
      closable: true, nativeSurface: false, dormant: true,
      unavailableRecovery: { checkpoint: tab.checkpoint },
    };
  }

  private adoptTab(tab: WorkbenchSavedTab): WorkbenchSurfaceInstance {
    const definition = this.definitions.get(tab.definitionId);
    const codec = definition?.recovery;
    if (!definition || !codec) return this.unavailableTab(tab);
    try {
      const options = codec.restore(tab.checkpoint);
      if (!options) return this.unavailableTab(tab);
      return {
        id: tab.id, definitionId: definition.id, kind: definition.kind,
        occurrenceId: `surface-occurrence:${this.nextOccurrenceSequence++}`,
        title: tab.title, groupId: "auxiliary",
        keepAlive: definition.keepAlive ?? false, closable: definition.closable ?? true,
        nativeSurface: definition.nativeSurface ?? false,
        // Native carriers never materialize merely because metadata was read.
        dormant: (definition.nativeSurface ?? false) || (codec.manual ?? false),
        ...options,
      };
    } catch (error) {
      console.error("[Workbench checkpoint restore]", error);
      return this.unavailableTab(tab);
    }
  }

  private restoreSession(sessionId: string): WorkbenchSessionSnapshot | null {
    const saved = this.recovery?.read(sessionId);
    if (!saved) return null;
    const result = createInitialSessionState();
    for (const tab of saved.tabs) {
      result.instances[tab.id] = this.adoptTab(tab);
      result.auxiliaryGroup.instanceIds.push(tab.id);
    }
    result.auxiliaryGroup.activeSurfaceId = saved.activeId && result.instances[saved.activeId]
      ? saved.activeId : result.auxiliaryGroup.instanceIds.at(-1) ?? null;
    result.auxiliaryVisible = saved.visible;
    result.auxiliaryWidthPx = saved.width;
    return result;
  }

  // Registration/unregistration changes availability, not tab membership.
  // Keep the checkpoint in the same instance seat and mint a fresh occurrence
  // whenever the provider is reattached. Non-recoverable providers retain
  // their previous terminal unregister behavior.
  private remapRecoveryInstances(
    definitionId: string,
    transform: (instance: WorkbenchSurfaceInstance) => WorkbenchSurfaceInstance | null,
    registration: "register" | "unregister",
  ) {
    const state = this.store.getState();
    const changes: Array<{ sessionId: string; before: WorkbenchSurfaceInstance; after: WorkbenchSurfaceInstance }> = [];
    const remap = (sessionId: string, session: WorkbenchSessionSnapshot) => {
      const instances = { ...session.instances };
      for (const id of session.auxiliaryGroup.instanceIds) {
        const before = instances[id];
        if (before?.definitionId !== definitionId) continue;
        const after = transform(before);
        if (!after) continue;
        instances[id] = after;
        changes.push({ sessionId, before, after });
      }
      return { ...session, instances };
    };
    for (const [id, snapshot] of this.inactiveSessions) {
      this.inactiveSessions.set(id, remap(id, snapshot));
    }
    const active = remap(state.activeSessionId, captureSessionState(state));
    const registeredDefinitionIds = registration === "register"
      ? [...state.registeredDefinitionIds, definitionId]
      : state.registeredDefinitionIds.filter((id) => id !== definitionId);
    this.store.setState({ ...active, registeredDefinitionIds });
    for (const { sessionId, before, after } of changes) {
      this.emitLifecycle({
        type: "surface-disposed", owner: this.surfaceOwner(sessionId, before),
        definitionId, cause: "definition-unregister",
      });
      if (!after.dormant) {
        const owner = this.surfaceOwner(sessionId, after);
        this.emitLifecycle({ type: "surface-opened", owner, definitionId,
          nativeSurface: after.nativeSurface, resourceAddress: after.resourceAddress ?? null });
        if (this.getSessionSnapshot(sessionId)?.auxiliaryGroup.activeSurfaceId === after.id) {
          this.emitLifecycle({ type: "surface-activated", owner });
        }
      }
    }
  }

  resumeSurface(owner: WorkbenchSurfaceOwner) {
    const state = this.store.getState();
    const instance = state.instances[owner.instanceId];
    if (state.activeSessionId !== owner.sessionId || !state.auxiliaryVisible ||
        state.auxiliaryGroup.activeSurfaceId !== owner.instanceId ||
        instance?.occurrenceId !== owner.occurrenceId || !instance.dormant || instance.unavailableRecovery) return false;
    this.store.setState({ instances: { ...state.instances, [instance.id]: { ...instance, dormant: false } } });
    this.emitLifecycle({ type: "surface-opened", owner, definitionId: instance.definitionId,
      nativeSurface: instance.nativeSurface, resourceAddress: instance.resourceAddress ?? null });
    this.emitLifecycle({ type: "surface-activated", owner });
    return true;
  }

  // Internal integration seam for native/long-lived surface coordinators.
  // P2.3 is edge-only: the first native consumer must attach before native
  // surfaces can open. If late attachment becomes a requirement, P3 must add an
  // explicit bootstrap snapshot instead of reconstructing lifetime from UI state.
  subscribeLifecycle(listener: WorkbenchLifecycleListener) {
    this.lifecycleListeners.add(listener);
    return () => {
      this.lifecycleListeners.delete(listener);
    };
  }

  private emitLifecycle(event: WorkbenchLifecycleEvent) {
    for (const listener of [...this.lifecycleListeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error("[WorkbenchRuntime] lifecycle listener failed", error);
      }
    }
  }

  private surfaceOwner(
    sessionId: string,
    instance: Pick<WorkbenchSurfaceInstance, "id" | "occurrenceId">,
  ) {
    return {
      sessionId,
      instanceId: instance.id,
      occurrenceId: instance.occurrenceId,
    };
  }

  private emitDisposedSession(
    sessionId: string,
    session: WorkbenchSessionSnapshot,
    cause:
      | "session-reset"
      | "session-discard"
      | "runtime-dispose",
  ) {
    for (const instanceId of session.auxiliaryGroup.instanceIds) {
      const instance = session.instances[instanceId];
      if (!instance) continue;
      this.emitLifecycle({
        type: "surface-disposed",
        owner: this.surfaceOwner(sessionId, instance),
        definitionId: instance.definitionId,
        cause,
      });
    }
  }

  private emitSelectionChange(
    sessionId: string,
    instances: Record<string, WorkbenchSurfaceInstance>,
    previousInstanceId: string | null,
    nextInstanceId: string | null,
  ) {
    if (previousInstanceId === nextInstanceId) {
      return;
    }
    const previousInstance = previousInstanceId
      ? instances[previousInstanceId]
      : undefined;
    if (previousInstance) {
      this.emitLifecycle({
        type: "surface-deactivated",
        owner: this.surfaceOwner(sessionId, previousInstance),
      });
    }
    const nextInstance = nextInstanceId ? instances[nextInstanceId] : undefined;
    if (nextInstance) {
      this.emitLifecycle({
        type: "surface-activated",
        owner: this.surfaceOwner(sessionId, nextInstance),
      });
    }
  }

  private emitDefinitionRemoval(
    sessionId: string,
    before: WorkbenchSessionSnapshot,
    after: WorkbenchSessionSnapshot,
    definitionId: string,
    cause: "definition-unregister" | "close",
  ) {
    for (const instanceId of before.auxiliaryGroup.instanceIds) {
      const instance = before.instances[instanceId];
      if (instance?.definitionId !== definitionId) continue;
      this.emitLifecycle({
        type: "surface-disposed",
        owner: this.surfaceOwner(sessionId, instance),
        definitionId,
        cause,
      });
    }

    const previousActive = before.auxiliaryGroup.activeSurfaceId;
    if (
      previousActive &&
      before.instances[previousActive]?.definitionId === definitionId
    ) {
      const nextActive = after.auxiliaryGroup.activeSurfaceId;
      if (nextActive) {
        const nextInstance = after.instances[nextActive];
        if (nextInstance) {
          this.emitLifecycle({
            type: "surface-activated",
            owner: this.surfaceOwner(sessionId, nextInstance),
          });
        }
      }
    }
  }

  registerSurface(definition: WorkbenchSurfaceDefinition) {
    if (this.definitions.has(definition.id)) {
      throw new Error(
        `Workbench surface definition "${definition.id}" is already registered`,
      );
    }

    this.definitions.set(definition.id, definition);
    this.remapRecoveryInstances(definition.id, (instance) => {
      if (!instance.unavailableRecovery || !definition.recovery) return null;
      return this.adoptTab({
        id: instance.id, definitionId: instance.definitionId, title: instance.title,
        checkpoint: instance.unavailableRecovery.checkpoint,
      });
    }, "register");

    return () => {
      if (this.definitions.get(definition.id) === definition) {
        this.unregisterSurface(definition.id);
      }
    };
  }

  unregisterSurface(definitionId: string) {
    const definition = this.definitions.get(definitionId);
    if (!definition) return;
    if (this.recovery && definition.recovery) {
      this.remapRecoveryInstances(definitionId, (instance) => {
        const saved = this.savedTab(instance);
        return saved ? this.unavailableTab(saved) : null;
      }, "unregister");
      this.definitions.delete(definitionId);
      return;
    }
    this.definitions.delete(definitionId);
    this.removeDefinitionInstances(definitionId, true);
  }

  closeDefinitionInstances(definitionId: string) {
    if (this.definitions.has(definitionId)) {
      this.removeDefinitionInstances(definitionId, false);
      this.recovery?.removeDefinition(definitionId);
    }
  }

  private removeDefinitionInstances(definitionId: string, unregister: boolean) {
    const state = this.store.getState();
    const activeSessionId = state.activeSessionId;
    const activeBefore = captureSessionState(state);
    const activeAfter = stripDefinitionFromSession(
      activeBefore,
      definitionId,
    );

    const inactiveChanges: Array<{
      sessionId: string;
      before: WorkbenchSessionSnapshot;
      after: WorkbenchSessionSnapshot;
    }> = [];

    for (const [sessionId, session] of this.inactiveSessions) {
      const after = stripDefinitionFromSession(session, definitionId);
      this.inactiveSessions.set(sessionId, after);
      inactiveChanges.push({ sessionId, before: session, after });
    }

    this.store.setState({
      registeredDefinitionIds: unregister
        ? state.registeredDefinitionIds.filter((id) => id !== definitionId)
        : state.registeredDefinitionIds,
      ...activeAfter,
    });

    this.emitDefinitionRemoval(
      activeSessionId,
      activeBefore,
      activeAfter,
      definitionId,
      unregister ? "definition-unregister" : "close",
    );
    for (const change of inactiveChanges) {
      this.emitDefinitionRemoval(
        change.sessionId,
        change.before,
        change.after,
        definitionId,
        unregister ? "definition-unregister" : "close",
      );
    }
  }

  getSurfaceDefinition(definitionId: string) {
    return this.definitions.get(definitionId) ?? null;
  }

  getLauncherDefinitions() {
    return [...this.definitions.values()]
      .filter((definition) => Boolean(definition.entry))
      .sort((left, right) => {
        const leftOrder = left.entry?.order ?? Number.MAX_SAFE_INTEGER;
        const rightOrder = right.entry?.order ?? Number.MAX_SAFE_INTEGER;
        if (leftOrder !== rightOrder) return leftOrder - rightOrder;
        return (left.entry?.title ?? left.id).localeCompare(
          right.entry?.title ?? right.id,
        );
      });
  }

  getActiveSessionId() {
    return this.store.getState().activeSessionId;
  }

  hasSession(sessionId: string) {
    return (
      this.store.getState().activeSessionId === sessionId ||
      this.inactiveSessions.has(sessionId) || Boolean(this.recovery?.read(sessionId))
    );
  }

  private getSessionSnapshot(sessionId: string) {
    const state = this.store.getState();
    if (state.activeSessionId === sessionId) {
      return captureSessionState(state);
    }
    const snapshot = this.inactiveSessions.get(sessionId);
    return snapshot ? cloneSessionState(snapshot) : null;
  }

  view(sessionId = this.getActiveSessionId()): WorkbenchSessionView | undefined {
    const session = this.getSessionSnapshot(sessionId);
    if (!session) {
      return undefined;
    }

    const activeTabId = session.auxiliaryGroup.activeSurfaceId;
    const tabs = session.auxiliaryGroup.instanceIds
      .map((instanceId) => session.instances[instanceId])
      .filter(
        (instance): instance is WorkbenchSurfaceInstance => Boolean(instance),
      )
      .map<WorkbenchTabRecord>((instance) => ({
        id: instance.id,
        kind: instance.kind,
        title: instance.title,
        resourceAddress: instance.resourceAddress ?? null,
      }));

    return {
      sessionId,
      activeTabId,
      tabs,
    };
  }

  // Read one provider's membership without activating the Session or adopting
  // a saved checkpoint. Native carriers and occurrence identities remain runtime-owned.
  readSurfaceTargets(sessionId: string, definitionId: string) {
    const session = this.getSessionSnapshot(sessionId);
    if (session) return {
      activeId: session.auxiliaryGroup.activeSurfaceId,
      tabs: session.auxiliaryGroup.instanceIds.flatMap(id => {
        const tab = session.instances[id];
        return tab?.definitionId === definitionId ? [{
          id, occurrenceId: tab.occurrenceId, title: tab.title,
          url: tab.resourceAddress ?? null, dormant: !!tab.dormant,
        }] : [];
      }),
    };
    const saved = this.recovery?.read(sessionId);
    return {
      activeId: saved?.activeId ?? null,
      tabs: (saved?.tabs ?? []).filter(tab => tab.definitionId === definitionId).map(tab => ({
        id: tab.id, occurrenceId: null, title: tab.title,
        url: this.definitions.get(definitionId)?.recovery?.restore(tab.checkpoint)?.resourceAddress ?? null,
        dormant: true,
      })),
    };
  }

  tabs(sessionId = this.getActiveSessionId()) {
    return this.view(sessionId)?.tabs ?? [];
  }

  active(sessionId = this.getActiveSessionId()) {
    const view = this.view(sessionId);
    if (!view?.activeTabId) {
      return undefined;
    }
    return view.tabs.find((tab) => tab.id === view.activeTabId);
  }

  activateSession(
    sessionId: string,
    options: ActivateWorkbenchSessionOptions = {},
  ) {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      throw new Error("Workbench session id must not be empty");
    }

    const state = this.store.getState();
    const previousSessionId = state.activeSessionId;
    if (previousSessionId === normalizedSessionId) {
      return false;
    }

    const previousSession = captureSessionState(state);
    const restored = this.inactiveSessions.has(normalizedSessionId) ? null : this.restoreSession(normalizedSessionId);
    const targetExists = this.inactiveSessions.has(normalizedSessionId) || restored !== null;
    if (options.migrateCurrent && !targetExists) {
      this.inactiveSessions.delete(previousSessionId);
      this.store.setState({ activeSessionId: normalizedSessionId });
      this.recovery?.remove(previousSessionId);
      this.persistSession(normalizedSessionId);
      this.emitLifecycle({
        type: "session-migrated",
        fromSessionId: previousSessionId,
        toSessionId: normalizedSessionId,
      });
      return true;
    }

    if (options.discardCurrent) {
      this.inactiveSessions.delete(previousSessionId);
      this.recovery?.remove(previousSessionId);
    } else {
      this.inactiveSessions.set(previousSessionId, previousSession);
    }

    const targetSession =
      this.inactiveSessions.get(normalizedSessionId) ?? restored ??
      createInitialSessionState();
    this.inactiveSessions.delete(normalizedSessionId);

    this.store.setState({
      activeSessionId: normalizedSessionId,
      ...cloneSessionState(targetSession),
    });

    this.emitLifecycle({
      type: "session-deactivated",
      sessionId: previousSessionId,
    });
    if (options.discardCurrent) {
      this.emitDisposedSession(
        previousSessionId,
        previousSession,
        "session-discard",
      );
    }
    // Restored records have no live native occurrence yet. Non-manual
    // providers may establish their own runtime on adoption.
    if (restored) for (const instance of Object.values(restored.instances)) {
      if (instance.dormant) continue;
      this.emitLifecycle({ type: "surface-opened", owner: this.surfaceOwner(normalizedSessionId, instance),
        definitionId: instance.definitionId, nativeSurface: instance.nativeSurface,
        resourceAddress: instance.resourceAddress ?? null });
    }
    this.emitLifecycle({
      type: "session-activated",
      sessionId: normalizedSessionId,
    });
    return true;
  }

  resetSession(sessionId: string) {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return false;
    }

    this.recovery?.remove(normalizedSessionId);
    const state = this.store.getState();
    if (state.activeSessionId === normalizedSessionId) {
      const previousSession = captureSessionState(state);
      this.store.setState(createInitialSessionState());
      this.emitDisposedSession(
        normalizedSessionId,
        previousSession,
        "session-reset",
      );
      return true;
    }

    const previousSession = this.inactiveSessions.get(normalizedSessionId);
    if (!previousSession) {
      return false;
    }
    this.inactiveSessions.delete(normalizedSessionId);
    this.emitDisposedSession(
      normalizedSessionId,
      previousSession,
      "session-reset",
    );
    return true;
  }

  openSurface(definitionId: string, options: OpenWorkbenchSurfaceOptions = {}) {
    return this.createSurface(definitionId, options);
  }

  // An Agent-created surface belongs to an already-live session, never a
  // restored checkpoint. Do not activate the session or reveal its group.
  openBackgroundSurface(sessionId: string, definitionId: string) {
    return this.createSurface(definitionId, {}, sessionId);
  }

  hasLiveSession(sessionId: string) {
    return this.getSessionSnapshot(sessionId) !== null;
  }

  private createSurface(
    definitionId: string,
    options: OpenWorkbenchSurfaceOptions,
    backgroundSessionId?: string,
  ) {
    const definition = this.definitions.get(definitionId);
    if (!definition) {
      throw new Error(
        `Workbench surface definition "${definitionId}" is not registered`,
      );
    }

    const activeState = this.store.getState();
    const background = backgroundSessionId !== undefined;
    const sessionId = backgroundSessionId ?? activeState.activeSessionId;
    const active = sessionId === activeState.activeSessionId;
    const state = active ? activeState : this.inactiveSessions.get(sessionId);
    if (!state || (background && !definition.nativeSurface)) throw new Error("Background surface session unavailable");
    const groupId = options.groupId ?? "auxiliary";
    let instanceId = options.instanceId;
    if (!instanceId) {
      do { instanceId = `${definitionId}:${this.nextInstanceSequence++}`; }
      while (state.instances[instanceId]);
    }
    const existing = state.instances[instanceId];

    if (existing) {
      if (existing.definitionId !== definitionId) {
        throw new Error(
          `Workbench surface instance "${instanceId}" already belongs to "${existing.definitionId}"`,
        );
      }
      if (background) throw new Error("Background surface must be new");
      this.focusSurface(instanceId);
      return instanceId;
    }

    const instance: WorkbenchSurfaceInstance = {
      id: instanceId,
      occurrenceId: `surface-occurrence:${this.nextOccurrenceSequence++}`,
      definitionId,
      kind: definition.kind,
      title: resolveTitle(definition, instanceId, options),
      resourceAddress: options.resourceAddress,
      groupId,
      keepAlive: definition.keepAlive ?? false,
      closable: definition.closable ?? true,
      nativeSurface: definition.nativeSurface ?? false,
      payload: options.payload,
    };

    const previousActive = state.auxiliaryGroup.activeSurfaceId;
    const wasVisible = state.auxiliaryVisible;
    const nextInstances = {
      ...state.instances,
      [instanceId]: instance,
    };
    const nextSession = {
      instances: nextInstances,
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        instanceIds: [...state.auxiliaryGroup.instanceIds, instanceId],
        activeSurfaceId: background ? previousActive : instanceId,
      },
      auxiliaryVisible: background ? wasVisible : true,
    };
    if (active) this.store.setState(nextSession);
    else this.inactiveSessions.set(sessionId, { ...state, ...nextSession });

    this.persistSession(sessionId);
    this.emitLifecycle({
      type: "surface-opened",
      owner: this.surfaceOwner(sessionId, instance),
      definitionId,
      nativeSurface: instance.nativeSurface,
      resourceAddress: instance.resourceAddress ?? null,
    });
    if (background) return instanceId;
    this.emitSelectionChange(
      sessionId,
      nextInstances,
      previousActive,
      instanceId,
    );
    if (!wasVisible) {
      this.emitLifecycle({
        type: "group-shown",
        sessionId,
        groupId,
      });
    }

    return instanceId;
  }

  // Provider-owned semantic metadata. A stale owner cannot modify a newer
  // occurrence with the same tab identity, including in inactive sessions.
  updateSurfaceMetadata(
    owner: WorkbenchSurfaceOwner,
    patch: Pick<Partial<WorkbenchSurfaceInstance>, "title" | "resourceAddress">,
  ) {
    const state = this.store.getState();
    const active = state.activeSessionId === owner.sessionId;
    const session = active ? state : this.inactiveSessions.get(owner.sessionId);
    const instance = session?.instances[owner.instanceId];
    if (!session || !instance || instance.occurrenceId !== owner.occurrenceId) {
      return false;
    }
    const next = { ...instance, ...patch };
    if (next.title === instance.title && next.resourceAddress === instance.resourceAddress) {
      return true;
    }
    const instances = { ...session.instances, [owner.instanceId]: next };
    if (active) this.store.setState({ instances });
    else this.inactiveSessions.set(owner.sessionId, { ...session, instances });
    this.persistSession(owner.sessionId);
    return true;
  }

  focusSurface(instanceId: string) {
    const state = this.store.getState();
    if (!state.instances[instanceId]) {
      return false;
    }

    if (!state.auxiliaryGroup.instanceIds.includes(instanceId)) {
      return false;
    }

    if (
      state.auxiliaryGroup.activeSurfaceId === instanceId &&
      state.auxiliaryVisible
    ) {
      return true;
    }

    const sessionId = state.activeSessionId;
    const previousActive = state.auxiliaryGroup.activeSurfaceId;
    const wasVisible = state.auxiliaryVisible;
    this.store.setState({
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        activeSurfaceId: instanceId,
      },
      auxiliaryVisible: true,
    });

    this.persistSession(sessionId);
    this.emitSelectionChange(
      sessionId,
      state.instances,
      previousActive,
      instanceId,
    );
    if (!wasVisible) {
      this.emitLifecycle({
        type: "group-shown",
        sessionId,
        groupId: state.auxiliaryGroup.id,
      });
    }
    return true;
  }

  closeSurface(instanceId: string) {
    const state = this.store.getState();
    const instance = state.instances[instanceId];
    if (!instance || !instance.closable) {
      return false;
    }

    const previousIds = state.auxiliaryGroup.instanceIds;
    const closingIndex = previousIds.indexOf(instanceId);
    const remainingIds = previousIds.filter((id) => id !== instanceId);
    const nextInstances = { ...state.instances };
    delete nextInstances[instanceId];

    const nextActiveSurfaceId =
      state.auxiliaryGroup.activeSurfaceId === instanceId
        ? (previousIds[closingIndex + 1] ??
          previousIds[closingIndex - 1] ??
          null)
        : state.auxiliaryGroup.activeSurfaceId;

    const sessionId = state.activeSessionId;
    const wasActive = state.auxiliaryGroup.activeSurfaceId === instanceId;
    this.store.setState({
      instances: nextInstances,
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        instanceIds: remainingIds,
        activeSurfaceId: nextActiveSurfaceId,
      },
      auxiliaryVisible: state.auxiliaryVisible,
    });

    this.persistSession(sessionId);
    this.emitLifecycle({
      type: "surface-disposed",
      owner: this.surfaceOwner(sessionId, instance),
      definitionId: instance.definitionId,
      cause: "close",
    });
    if (wasActive && nextActiveSurfaceId) {
      const nextActiveInstance = nextInstances[nextActiveSurfaceId];
      if (nextActiveInstance) {
        this.emitLifecycle({
          type: "surface-activated",
          owner: this.surfaceOwner(sessionId, nextActiveInstance),
        });
      }
    }
    return true;
  }

  setAuxiliaryVisible(visible: boolean) {
    const state = this.store.getState();
    if (state.auxiliaryVisible === visible) {
      return;
    }
    this.store.setState({ auxiliaryVisible: visible });
    this.persistSession(state.activeSessionId);
    this.emitLifecycle({
      type: visible ? "group-shown" : "group-hidden",
      sessionId: state.activeSessionId,
      groupId: state.auxiliaryGroup.id,
    });
  }

  toggleAuxiliary() {
    this.setAuxiliaryVisible(!this.store.getState().auxiliaryVisible);
  }

  setAuxiliaryWidth(widthPx: number) {
    if (!Number.isFinite(widthPx) || widthPx <= 0) {
      return;
    }
    this.store.setState({ auxiliaryWidthPx: Math.round(widthPx) });
    this.persistSession(this.getActiveSessionId());
  }

  dispose() {
    const state = this.store.getState();
    const activeSessionId = state.activeSessionId;
    const activeSession = captureSessionState(state);
    const inactiveSessions = [...this.inactiveSessions.entries()];

    this.definitions.clear();
    this.inactiveSessions.clear();
    this.store.setState(createInitialState());

    this.emitLifecycle({
      type: "session-deactivated",
      sessionId: activeSessionId,
    });
    this.emitDisposedSession(
      activeSessionId,
      activeSession,
      "runtime-dispose",
    );
    for (const [sessionId, session] of inactiveSessions) {
      this.emitDisposedSession(sessionId, session, "runtime-dispose");
    }
    this.lifecycleListeners.clear();
  }
}
