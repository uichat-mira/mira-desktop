import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  OpenWorkbenchSurfaceOptions,
  WorkbenchRuntimeState,
  WorkbenchSurfaceDefinition,
  WorkbenchSurfaceInstance,
} from "./types";

export const DEFAULT_AUXILIARY_WIDTH_PX = 420;

const createInitialState = (): WorkbenchRuntimeState => ({
  registeredDefinitionIds: [],
  instances: {},
  auxiliaryGroup: {
    id: "auxiliary",
    instanceIds: [],
    activeSurfaceId: null,
  },
  auxiliaryVisible: false,
  auxiliaryWidthPx: DEFAULT_AUXILIARY_WIDTH_PX,
});

const resolveTitle = (
  definition: WorkbenchSurfaceDefinition,
  instanceId: string,
  options: OpenWorkbenchSurfaceOptions,
) =>
  options.title ??
  (typeof definition.title === "function"
    ? definition.title({ payload: options.payload, instanceId })
    : definition.title);

export class WorkbenchRuntime {
  readonly store: StoreApi<WorkbenchRuntimeState>;
  private readonly definitions = new Map<string, WorkbenchSurfaceDefinition>();
  private nextInstanceSequence = 1;

  constructor() {
    this.store = createStore<WorkbenchRuntimeState>()(() => createInitialState());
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
    const removedIds = new Set(
      state.auxiliaryGroup.instanceIds.filter(
        (instanceId) => state.instances[instanceId]?.definitionId === definitionId,
      ),
    );
    const remainingIds = state.auxiliaryGroup.instanceIds.filter(
      (instanceId) => !removedIds.has(instanceId),
    );
    const activeSurfaceId = removedIds.has(
      state.auxiliaryGroup.activeSurfaceId ?? "",
    )
      ? (remainingIds.at(-1) ?? null)
      : state.auxiliaryGroup.activeSurfaceId;

    const nextInstances = { ...state.instances };
    for (const instanceId of removedIds) {
      delete nextInstances[instanceId];
    }

    this.store.setState({
      registeredDefinitionIds: state.registeredDefinitionIds.filter(
        (id) => id !== definitionId,
      ),
      instances: nextInstances,
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        instanceIds: remainingIds,
        activeSurfaceId,
      },
      auxiliaryVisible: state.auxiliaryVisible,
    });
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
      groupId,
      keepAlive: definition.keepAlive ?? false,
      closable: definition.closable ?? true,
      nativeSurface: definition.nativeSurface ?? false,
      payload: options.payload,
    };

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

    this.store.setState({
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        activeSurfaceId: instanceId,
      },
      auxiliaryVisible: true,
    });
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

    this.store.setState({
      instances: nextInstances,
      auxiliaryGroup: {
        ...state.auxiliaryGroup,
        instanceIds: remainingIds,
        activeSurfaceId: nextActiveSurfaceId,
      },
      auxiliaryVisible: state.auxiliaryVisible,
    });
    return true;
  }

  setAuxiliaryVisible(visible: boolean) {
    const state = this.store.getState();
    if (state.auxiliaryVisible === visible) {
      return;
    }
    this.store.setState({ auxiliaryVisible: visible });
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
    this.definitions.clear();
    this.store.setState(createInitialState());
  }
}
