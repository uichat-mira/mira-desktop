import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import type { DesktopBrowserObservationTargets } from "@/shared/platform/desktopBrowser";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type {
  WorkbenchLifecycleEvent,
  WorkbenchSurfaceOwner,
} from "@/app/workbench/types";
import {
  BrowserController,
  type BrowserControllerBinding,
  type BrowserControllerState,
} from "@/features/browser/core/controller";
import type { BrowserTabState } from "@/features/browser/core/persistence";
import type {
  BrowserPresentation,
  BrowserViewportBounds,
} from "@/features/browser/core/presentation";
import { createDesktopBrowserPageFactory } from "@/features/browser/native/DesktopBrowserPage";
import {
  acquireDesktopBrowser,
  hideDesktopBrowser,
  presentDesktopBrowser,
  releaseDesktopBrowser,
  type DesktopBrowserReservation,
} from "@/shared/platform/desktopBrowser";

export const BROWSER_WORKBENCH_DEFINITION_ID = "browser";

export type BrowserNativeTargetSnapshot =
  | { status: "missing" }
  | { status: "acquiring" }
  | {
      status: "ready";
      reservation: DesktopBrowserReservation;
    }
  | {
      status: "failed";
      error: string;
    };

type BrowserNativePlatform = {
  acquire: typeof acquireDesktopBrowser;
  release: typeof releaseDesktopBrowser;
  present: typeof presentDesktopBrowser;
  hide: typeof hideDesktopBrowser;
};

export type BrowserOccurrenceController = Pick<
  BrowserController,
  | "occurrenceId"
  | "getSnapshot"
  | "subscribe"
  | "present"
  | "hide"
  | "start"
  | "restore"
  | "loadUrl"
  | "goBack"
  | "goForward"
  | "reload"
  | "stop"
  | "setControl"
  | "rebind"
  | "dispose"
>;

export type BrowserOccurrenceControllerConfig = {
  initial?: BrowserTabState;
  initialUrl?: string;
  createBinding: (owner: WorkbenchSurfaceOwner) => BrowserControllerBinding;
  onState?: (owner: WorkbenchSurfaceOwner, state: BrowserControllerState) => void;
};

type BrowserControllerFactory = (input: {
  owner: WorkbenchSurfaceOwner;
  reservation: DesktopBrowserReservation;
  presentation: BrowserPresentation;
  signal: AbortSignal;
  config: BrowserOccurrenceControllerConfig;
}) => BrowserOccurrenceController;


type BrowserNativeRecord = {
  observationId: string;
  owner: WorkbenchSurfaceOwner;
  snapshot: BrowserNativeTargetSnapshot;
  lease: string | null;
  reservation: DesktopBrowserReservation | null;
  controllerConfig: BrowserOccurrenceControllerConfig | null;
  // Explicit recovery intent survives config rebinding and acquisition failure,
  // but is not a successful checkpoint or a persisted resource address.
  recoveryUrl?: string;
  controller: BrowserOccurrenceController | null;
  unsubscribeController: (() => void) | null;
  controllerAbort: AbortController;
  sessionActive: boolean;
  groupVisible: boolean;
  selected: boolean;
  requestedVisible: boolean;
  bounds: BrowserViewportBounds | null;
  appliedVisible: boolean;
  appliedBoundsKey: string | null;
  disposed: boolean;
  queue: Promise<void>;
};

const MISSING_TARGET: BrowserNativeTargetSnapshot = Object.freeze({
  status: "missing",
});

const defaultPlatform: BrowserNativePlatform = {
  acquire: acquireDesktopBrowser,
  release: releaseDesktopBrowser,
  present: presentDesktopBrowser,
  hide: hideDesktopBrowser,
};

const defaultControllerFactory: BrowserControllerFactory = ({
  owner,
  reservation,
  presentation,
  signal,
  config,
}) =>
  new BrowserController({
    occurrenceId: owner.occurrenceId,
    signal,
    initial: config.initial,
    binding: config.createBinding(owner),
    createPage: createDesktopBrowserPageFactory({
      reservation,
      presentation,
    }),
  });


const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const boundsKey = (bounds: BrowserViewportBounds) =>
  [bounds.x, bounds.y, bounds.width, bounds.height].join(":");

export class BrowserWorkbenchNativeCoordinator {
  private readonly records = new Map<string, BrowserNativeRecord>();
  private readonly pendingControllerConfigs = new Map<
    string,
    BrowserOccurrenceControllerConfig
  >();
  private readonly listeners = new Set<() => void>();
  private unsubscribeLifecycle: (() => void) | null = null;
  private occluded = false;
  private disposed = false;

  constructor(
    private readonly runtime: WorkbenchRuntime,
    private readonly platform: BrowserNativePlatform = defaultPlatform,
    private readonly onError: (error: unknown) => void = (error) => {
      console.error("[BrowserWorkbenchNativeCoordinator]", error);
    },
    private readonly createController: BrowserControllerFactory =
      defaultControllerFactory,
  ) {}

  start() {
    if (this.disposed) {
      throw new Error("Browser native coordinator is disposed");
    }
    if (this.unsubscribeLifecycle) return;

    this.unsubscribeLifecycle = this.runtime.subscribeLifecycle((event) => {
      this.handleLifecycle(event);
    });

    // React child effects are not an ownership ordering guarantee. Bootstrap
    // any Browser occurrences that already exist in the active Workbench
    // Session so a provider registered during the same commit cannot outrun
    // this edge-only lifecycle subscription.
    const state = this.runtime.store.getState();
    for (const instanceId of state.auxiliaryGroup.instanceIds) {
      const instance = state.instances[instanceId];
      if (
        !instance ||
        instance.definitionId !== BROWSER_WORKBENCH_DEFINITION_ID ||
        !instance.nativeSurface || instance.dormant
      ) {
        continue;
      }

      this.openRecord(
        {
          sessionId: state.activeSessionId,
          instanceId: instance.id,
          occurrenceId: instance.occurrenceId,
        },
        {
          selected: instance.id === state.auxiliaryGroup.activeSurfaceId,
          groupVisible: state.auxiliaryVisible,
        },
      );
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getTarget(occurrenceId: string): BrowserNativeTargetSnapshot {
    return this.records.get(occurrenceId)?.snapshot ?? MISSING_TARGET;
  }

  observationTargets(threadId: string): DesktopBrowserObservationTargets | null {
    if (this.disposed) return null;
    const sessionId = chatWorkbenchThreadSessionId(threadId);
    const membership = this.runtime.readSurfaceTargets(sessionId, BROWSER_WORKBENCH_DEFINITION_ID);
    const tabs = membership.tabs.slice(0, 200).map(tab => {
      const record = tab.occurrenceId ? this.records.get(tab.occurrenceId) : undefined;
      const lease = !tab.dormant && record && !record.disposed &&
        record.owner.sessionId === sessionId && record.owner.instanceId === tab.id &&
        record.snapshot.status === "ready" ? record.lease : null;
      return {
        id: record?.observationId ?? (tab.dormant ? "checkpoint:" + tab.id : "unavailable:" + tab.id),
        title: tab.title.slice(0, 512),
        url: tab.url?.slice(0, 16384) ?? null,
        status: lease ? "live" as const : tab.dormant ? "checkpoint" as const : "unavailable" as const,
        lease,
        instanceId: tab.id,
      };
    });
    const selected = tabs.find(tab => tab.instanceId === membership.activeId);
    return { openable: this.runtime.hasLiveSession(sessionId) && membership.tabs.length < 200, activeTabId: selected?.id ?? (tabs.length === 1 ? tabs[0].id : null),
      tabs: tabs.map(({ instanceId: _instanceId, ...tab }) => tab) };
  }

  openBackgroundTab(threadId: string): DesktopBrowserObservationTargets | null {
    const sessionId = chatWorkbenchThreadSessionId(threadId);
    if (this.disposed || !this.observationTargets(threadId)?.openable) return null;
    const instanceId = this.runtime.openBackgroundSurface(sessionId,BROWSER_WORKBENCH_DEFINITION_ID);
    const tab = this.runtime.readSurfaceTargets(sessionId,BROWSER_WORKBENCH_DEFINITION_ID).tabs.find(t=>t.id===instanceId);
    if (!tab?.occurrenceId) return null;
    const record = this.records.get(tab.occurrenceId);
    if (!record) return null;
    // Controller must exist even before a React Surface is mounted. On
    // later presentation the same controller is rebound, never replaced.
    this.configureController(tab.occurrenceId, {
      createBinding: owner => ({
        save: state => {
          const address = state.checkpoint?.target.url;
          if (address) this.runtime.updateSurfaceMetadata(owner,{resourceAddress:address});
        },
        openRequested: () => {}, // hidden popups do not create or select tabs
      }),
      onState: (owner,state) => {
        const frame = state.frame;
        if (frame.address === "observed" && frame.target) {
          this.runtime.updateSurfaceMetadata(owner,{title:frame.title || frame.target.title});
        }
      },
    });
    const projection = this.observationTargets(threadId);
    return projection && {...projection,createdTabId:record.observationId};
  }

  getController(occurrenceId: string): BrowserOccurrenceController | null {
    return this.records.get(occurrenceId)?.controller ?? null;
  }

  configureController(
    occurrenceId: string,
    config: BrowserOccurrenceControllerConfig,
  ) {
    if (this.disposed) return null;

    const record = this.records.get(occurrenceId);
    if (!record) {
      this.pendingControllerConfigs.set(occurrenceId, config);
      return null;
    }
    if (record.disposed) return null;

    record.controllerConfig = config;
    if (record.controller) {
      record.controller.rebind(config.createBinding(record.owner));
      return record.controller;
    }

    this.ensureController(record);
    return record.controller;
  }

  retryTarget(owner: WorkbenchSurfaceOwner, submittedUrl?: string) {
    const record = this.records.get(owner.occurrenceId);
    const state = this.runtime.store.getState();
    const instance = state.instances[owner.instanceId];
    if (!record || record.disposed || this.disposed ||
        state.activeSessionId !== owner.sessionId || !state.auxiliaryVisible ||
        state.auxiliaryGroup.activeSurfaceId !== owner.instanceId ||
        instance?.occurrenceId !== owner.occurrenceId || this.occluded ||
        record.owner.sessionId !== owner.sessionId ||
        record.owner.instanceId !== owner.instanceId) return false;
    const frame = record.controller?.getSnapshot().frame;
    if (record.snapshot.status !== "failed" && frame?.error?.code !== "destroyed") return false;
    const config = record.controllerConfig;
    const recoveryUrl = submittedUrl ?? (record.snapshot.status === "failed"
      ? record.recoveryUrl : frame?.target?.url) ?? instance.resourceAddress ?? config?.initialUrl;
    this.disposeRecord(record);
    if (config) this.pendingControllerConfigs.set(owner.occurrenceId, config);
    // Same tab/occurrence, but a new native reservation validated by Main.
    this.openRecord(owner, { selected: true, groupVisible: true, recoveryUrl });
    return true;
  }

  createPresentation(occurrenceId: string): BrowserPresentation {
    return {
      present: (bounds) => {
        this.setPresentation(occurrenceId, bounds);
      },
      hide: () => {
        this.setPresentation(occurrenceId, null);
      },
      dispose: () => {
        this.setPresentation(occurrenceId, null);
      },
    };
  }

  setPresentation(
    occurrenceId: string,
    bounds: BrowserViewportBounds | null,
  ) {
    const record = this.records.get(occurrenceId);
    if (!record || record.disposed) return;

    record.requestedVisible = bounds !== null;
    record.bounds = bounds;
    this.scheduleSync(record);
  }

  isPresentable(occurrenceId: string) {
    const record = this.records.get(occurrenceId);
    return Boolean(record && this.shouldPresent(record));
  }

  setOccluded(occluded: boolean) {
    if (this.occluded === occluded) return;
    this.occluded = occluded;
    for (const record of this.records.values()) {
      this.scheduleSync(record);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeLifecycle?.();
    this.unsubscribeLifecycle = null;

    for (const record of [...this.records.values()]) {
      this.disposeRecord(record);
    }
    this.pendingControllerConfigs.clear();
    this.listeners.clear();
  }

  private notify() {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  private setSnapshot(
    record: BrowserNativeRecord,
    snapshot: BrowserNativeTargetSnapshot,
  ) {
    record.snapshot = snapshot;
    this.notify();
  }

  private handleLifecycle(event: WorkbenchLifecycleEvent) {
    switch (event.type) {
      case "surface-opened":
        if (
          event.definitionId === BROWSER_WORKBENCH_DEFINITION_ID &&
          event.nativeSurface
        ) {
          this.openRecord(event.owner);
        }
        return;

      case "surface-activated":
      case "surface-deactivated": {
        const record = this.records.get(event.owner.occurrenceId);
        if (!record) return;
        record.selected = event.type === "surface-activated";
        this.scheduleSync(record);
        return;
      }

      case "group-shown":
      case "group-hidden": {
        const visible = event.type === "group-shown";
        for (const record of this.records.values()) {
          if (record.owner.sessionId !== event.sessionId) continue;
          record.groupVisible = visible;
          this.scheduleSync(record);
        }
        return;
      }

      case "session-deactivated":
        for (const record of this.records.values()) {
          if (record.owner.sessionId !== event.sessionId) continue;
          record.sessionActive = false;
          this.scheduleSync(record);
        }
        return;

      case "session-activated": {
        const visible = this.runtime.store.getState().auxiliaryVisible;
        for (const record of this.records.values()) {
          const active = record.owner.sessionId === event.sessionId;
          record.sessionActive = active;
          if (active) record.groupVisible = visible;
          this.scheduleSync(record);
        }
        return;
      }

      case "session-migrated": {
        const visible = this.runtime.store.getState().auxiliaryVisible;
        for (const record of this.records.values()) {
          if (record.owner.sessionId !== event.fromSessionId) continue;
          record.owner = {
            ...record.owner,
            sessionId: event.toSessionId,
          };
          if (record.controller && record.controllerConfig) {
            record.controller.rebind(
              record.controllerConfig.createBinding(record.owner),
            );
          }
          record.sessionActive = true;
          record.groupVisible = visible;
          this.scheduleSync(record);
        }
        return;
      }

      case "surface-disposed": {
        this.pendingControllerConfigs.delete(event.owner.occurrenceId);
        const record = this.records.get(event.owner.occurrenceId);
        if (record) this.disposeRecord(record);
        return;
      }
    }
  }

  private openRecord(
    owner: WorkbenchSurfaceOwner,
    initial: {
      selected?: boolean;
      groupVisible?: boolean;
      recoveryUrl?: string;
    } = {},
  ) {
    if (this.records.has(owner.occurrenceId) || this.disposed) return;

    const state = this.runtime.store.getState();
    const sessionActive = owner.sessionId === state.activeSessionId;
    const record: BrowserNativeRecord = {
      observationId: globalThis.crypto.randomUUID(),
      owner,
      snapshot: { status: "acquiring" },
      lease: null,
      reservation: null,
      controllerConfig:
        this.pendingControllerConfigs.get(owner.occurrenceId) ?? null,
      recoveryUrl: initial.recoveryUrl,
      controller: null,
      unsubscribeController: null,
      controllerAbort: new AbortController(),
      sessionActive,
      groupVisible:
        initial.groupVisible ??
        (sessionActive ? state.auxiliaryVisible : false),
      selected: initial.selected ?? false,
      requestedVisible: false,
      bounds: null,
      appliedVisible: false,
      appliedBoundsKey: null,
      disposed: false,
      queue: Promise.resolve(),
    };

    this.records.set(owner.occurrenceId, record);
    this.pendingControllerConfigs.delete(owner.occurrenceId);
    this.notify();

    Promise.resolve()
      .then(() => this.platform.acquire())
      .then((reservation) => {
        if (
          this.disposed ||
          record.disposed ||
          this.records.get(owner.occurrenceId) !== record
        ) {
          void this.platform.release(reservation.lease).catch(this.onError);
          return;
        }

        record.lease = reservation.lease;
        record.reservation = reservation;
        this.setSnapshot(record, {
          status: "ready",
          reservation,
        });
        this.ensureController(record);
        this.scheduleSync(record);
      })
      .catch((error) => {
        if (record.disposed || this.disposed) return;
        this.setSnapshot(record, {
          status: "failed",
          error: errorMessage(error),
        });
        this.onError(error);
      });
  }

  private ensureController(record: BrowserNativeRecord) {
    if (
      record.disposed ||
      record.controller ||
      !record.reservation ||
      !record.controllerConfig
    ) {
      return;
    }

    const controller = this.createController({
      owner: record.owner,
      reservation: record.reservation,
      presentation: this.createPresentation(record.owner.occurrenceId),
      signal: record.controllerAbort.signal,
      config: record.controllerConfig,
    });
    record.controller = controller;
    const publish = () => {
      if (!record.disposed) record.controllerConfig?.onState?.(record.owner, controller.getSnapshot());
    };
    record.unsubscribeController = controller.subscribe(publish);
    controller.start(record.recoveryUrl ?? record.controllerConfig.initialUrl);
    publish();
    this.notify();
  }

  private shouldPresent(record: BrowserNativeRecord) {
    return (
      !record.disposed &&
      record.sessionActive &&
      record.groupVisible &&
      record.selected &&
      record.requestedVisible &&
      !this.occluded &&
      record.bounds !== null
    );
  }

  private scheduleSync(record: BrowserNativeRecord) {
    if (record.disposed || !record.lease) return;

    record.queue = record.queue
      .catch(() => undefined)
      .then(async () => {
        if (record.disposed || !record.lease) return;

        const lease = record.lease;
        if (this.shouldPresent(record) && record.bounds) {
          const key = boundsKey(record.bounds);
          if (record.appliedVisible && record.appliedBoundsKey === key) {
            return;
          }

          await this.platform.present(lease, {
            x: record.bounds.x,
            y: record.bounds.y,
            width: record.bounds.width,
            height: record.bounds.height,
          });

          if (record.disposed || record.lease !== lease) return;
          record.appliedVisible = true;
          record.appliedBoundsKey = key;
          return;
        }

        if (!record.appliedVisible) return;
        await this.platform.hide(lease);
        if (record.disposed || record.lease !== lease) return;
        record.appliedVisible = false;
        record.appliedBoundsKey = null;
      })
      .catch(this.onError);
  }

  private disposeRecord(record: BrowserNativeRecord) {
    if (record.disposed) return;
    record.disposed = true;
    this.records.delete(record.owner.occurrenceId);
    this.notify();

    const controller = record.controller;
    record.unsubscribeController?.();
    record.unsubscribeController = null;
    record.controllerAbort.abort();
    record.controller = null;
    record.controllerConfig = null;
    if (controller) {
      void controller.dispose().catch(this.onError);
    }

    const lease = record.lease;
    record.lease = null;
    record.reservation = null;
    if (!lease) return;

    record.queue = record.queue
      .catch(() => undefined)
      .then(() => this.platform.release(lease))
      .then(() => undefined)
      .catch(this.onError);
  }
}
