import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  OpenWorkbenchSurfaceOptions,
  WorkbenchLifecycleEvent,
  WorkbenchLifecycleListener,
  WorkbenchRuntimeState,
  WorkbenchSessionView,
  WorkbenchSurfaceDefinition,
  WorkbenchSurfaceInstance,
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

  constructor() {
    this.store = createStore<WorkbenchRuntimeState>()(() => createInitialState());
  }

  // Internal integration seam for native/long-lived surface coordinators.
  // Consumers should initialize from runtime state, then follow edge events.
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

  private surfaceOwner(sessionId: string, instanceId: string) {
    return { sessionId, instanceId };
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
        owner: this.surfaceOwner(sessionId, instanceId),
        definitionId: instance.definitionId,
        cause,
      });
    }
  }

  private emitSelectionChange(
    sessionId: string,
    previousInstanceId: string | null,
    nextInstanceId: string | null,
  ) {
    if (previousInstanceId === nextInstanceId) {
      return;
    }
    if (previousInstanceId) {
      this.emitLifecycle({
        type: "surface-deactivated",
        owner: this.surfaceOwner(sessionId, previousInstanceId),
      });
    }
    if (nextInstanceId) {
      this.emitLifecycle({
        type: "surface-activated",
        owner: this.surfaceOwner(sessionId, nextInstanceId),
      });
    }
  }

  private emitDefinitionRemoval(
    sessionId: string,
    before: WorkbenchSessionSnapshot,
    after: WorkbenchSessionSnapshot,
    definitionId: string,
  ) {
    for (const instanceId of before.auxiliaryGroup.instanceIds) {
      const instance = before.instances[instanceId];
      if (instance?.definitionId !== definitionId) continue;
      this.emitLifecycle({
        type: "surface-disposed",
        owner: this.surfaceOwner(sessionId, instanceId),
        definitionId,
        cause: "definition-unregister",
      });
    }

    const previousActive = before.auxiliaryGroup.activeSurfaceId;
    if (
      previousActive &&
      before.instances[previousActive]?.definitionId === definitionId
    ) {
      const nextActive = after.auxiliaryGroup.activeSurfaceId;
      if (nextActive) {
        this.emitLifecycle({
          type: "surface-activated",
          owner: this.surfaceOwner(sessionId, nextActive),
        });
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
    this.store.setState((state) => ({
      registeredDefinitionIds: [...state.registeredDefinitionIds, definition.id],
    }));

    return () => {
      if (this.definitions.get(definition.id) === definition) {
        this.unregisterSurface(definition.id);
      }
    };
  }

  unregisterSurface(definitionId: string) {
    if (!this.definitions.delete(definitionId)) {
      return;
    }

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
      registeredDefinitionIds: state.registeredDefinitionIds.filter(
        (id) => id !== definitionId,
      ),
      ...activeAfter,
    });

    this.emitDefinitionRemoval(
      activeSessionId,
      activeBefore,
      activeAfter,
      definitionId,
    );
    for (const change of inactiveChanges) {
      this.emitDefinitionRemoval(
        change.sessionId,
        change.before,
        change.after,
        definitionId,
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
      this.inactiveSessions.has(sessionId)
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
    const targetExists = this.inactiveSessions.has(normalizedSessionId);
    if (options.migrateCurrent && !targetExists) {
      this.inactiveSessions.delete(previousSessionId);
      this.store.setState({ activeSessionId: normalizedSessionId });
      this.emitLifecycle({
        type: "session-migrated",
        fromSessionId: previousSessionId,
        toSessionId: normalizedSessionId,
      });
      return true;
    }

    if (options.discardCurrent) {
      this.inactiveSessions.delete(previousSessionId);
    } else {
      this.inactiveSessions.set(previousSessionId, previousSession);
    }

    const targetSession =
      this.inactiveSessions.get(normalizedSessionId) ??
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

  openSurface(
    definitionId: string,
    options: OpenWorkbenchSurfaceOptions = {},
  ) {
    const definition = this.definitions.get(definitionId);
    if (!definition) {
      throw new Error(
        `Workbench surface definition "${definitionId}" is not registered`,
      );
    }

    const state = this.store.getState();
    const sessionId = state.activeSessionId;
    const groupId = options.groupId ?? "auxiliary";
    const instanceId =
      options.instanceId ??
      `${definitionId}:${this.nextInstanceSequence++}`;
    const existing = state.instances[instanceId];

    if (existing) {
      if (existing.definitionId !== definitionId) {
        throw new Error(
          `Workbench surface instance "${instanceId}" already belongs to "${existing.definitionId}"`,
        );
      }
      this.focusSurface(instanceId);
      return instanceId;
    }

    const instance: WorkbenchSurfaceInstance = {
      id: instanceId,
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
    this.store.setState({
      instances: {
        ...state.instances,
        [instanceId]: instance,
      },
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        instanceIds: [...state.auxiliaryGroup.instanceIds, instanceId],
        activeSurfaceId: instanceId,
      },
      auxiliaryVisible: true,
    });

    this.emitLifecycle({
      type: "surface-opened",
      owner: this.surfaceOwner(sessionId, instanceId),
      definitionId,
      nativeSurface: instance.nativeSurface,
      resourceAddress: instance.resourceAddress ?? null,
    });
    this.emitSelectionChange(sessionId, previousActive, instanceId);
    if (!wasVisible) {
      this.emitLifecycle({
        type: "group-shown",
        sessionId,
        groupId,
      });
    }

    return instanceId;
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

    this.emitSelectionChange(sessionId, previousActive, instanceId);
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

    this.emitLifecycle({
      type: "surface-disposed",
      owner: this.surfaceOwner(sessionId, instanceId),
      definitionId: instance.definitionId,
      cause: "close",
    });
    if (wasActive && nextActiveSurfaceId) {
      this.emitLifecycle({
        type: "surface-activated",
        owner: this.surfaceOwner(sessionId, nextActiveSurfaceId),
      });
    }
    return true;
  }

  setAuxiliaryVisible(visible: boolean) {
    const state = this.store.getState();
    if (state.auxiliaryVisible === visible) {
      return;
    }
    this.store.setState({ auxiliaryVisible: visible });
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
