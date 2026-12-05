import { describe, expect, it, vi } from "vitest";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { WorkbenchSurfaceDefinition } from "@/app/workbench/types";
import type { DesktopBrowserReservation } from "@/shared/platform/desktopBrowser";
import {
  BrowserWorkbenchNativeCoordinator,
  BROWSER_WORKBENCH_DEFINITION_ID,
  type BrowserOccurrenceController,
} from "./BrowserWorkbenchNativeCoordinator";

const browserDefinition: WorkbenchSurfaceDefinition = {
  id: BROWSER_WORKBENCH_DEFINITION_ID,
  kind: "browser",
  title: "Browser",
  keepAlive: true,
  nativeSurface: true,
  create: () => null,
};

const reservation = (lease: string): DesktopBrowserReservation => ({
  lease,
  profileId: "default",
  state: {
    url: null,
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    crashed: false,
  },
});

const flush = async () => {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const createPlatform = () => {
  let sequence = 0;
  const present = vi.fn(async () => true);
  const hide = vi.fn(async () => true);
  const release = vi.fn(async () => true);
  const acquire = vi.fn(async () => reservation(`lease:${++sequence}`));

  return {
    platform: { acquire, present, hide, release },
    acquire,
    present,
    hide,
    release,
  };
};

const setup = () => {
  const runtime = new WorkbenchRuntime();
  runtime.activateSession("chat:thread:a", { discardCurrent: true });
  runtime.registerSurface(browserDefinition);
  const native = createPlatform();
  const errors: unknown[] = [];
  const coordinator = new BrowserWorkbenchNativeCoordinator(
    runtime,
    native.platform,
    (error) => errors.push(error),
  );
  coordinator.start();
  return { runtime, coordinator, native, errors };
};

const openBrowser = (runtime: WorkbenchRuntime, instanceId = "browser:a") => {
  runtime.openSurface(BROWSER_WORKBENCH_DEFINITION_ID, { instanceId });
  const instance = runtime.store.getState().instances[instanceId];
  if (!instance) throw new Error("Browser instance did not open");
  return instance;
};

describe("BrowserWorkbenchNativeCoordinator", () => {
  it("projects only the requested Thread without activating it or exposing a closed occurrence", async () => {
    const { runtime, coordinator, native } = setup();
    const a = openBrowser(runtime, "browser:shared");
    await flush();
    runtime.activateSession("chat:thread:b");
    const b = openBrowser(runtime, "browser:shared");
    await flush();
    expect(coordinator.observationTargets("a")?.tabs).toEqual([
      expect.objectContaining({ id: expect.any(String), status: "live", lease: "lease:1" }),
    ]);
    expect(coordinator.observationTargets("b")?.tabs).toEqual([
      expect.objectContaining({ id: expect.any(String), status: "live", lease: "lease:2" }),
    ]);
    expect(coordinator.observationTargets("a")?.tabs[0]?.id).not.toBe(coordinator.observationTargets("b")?.tabs[0]?.id);
    expect(runtime.getActiveSessionId()).toBe("chat:thread:b");
    expect(coordinator.observationTargets("unrelated")?.tabs).toEqual([]);
    runtime.closeSurface("browser:shared");
    expect(coordinator.observationTargets("b")?.tabs).toEqual([]);
    expect(native.acquire).toHaveBeenCalledTimes(2);
    coordinator.dispose();
  });

  it("opens background occurrences in a live inactive Thread without selecting or revealing them",async()=>{
    const runtime=new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a",{discardCurrent:true});
    runtime.registerSurface(browserDefinition);
    const native=createPlatform();
    const controllerFactory=vi.fn(({owner}:{owner:{occurrenceId:string}})=>({
      occurrenceId:owner.occurrenceId,getSnapshot:()=>({frame:{title:"",address:"empty",loading:false,crashed:false,canGoBack:false,canGoForward:false},addressRevision:0}),
      subscribe:()=>()=>{},start:vi.fn(),rebind:vi.fn(),dispose:vi.fn(async()=>{}),
    } as unknown as BrowserOccurrenceController));
    const coordinator=new BrowserWorkbenchNativeCoordinator(runtime,native.platform,vi.fn(),controllerFactory);
    coordinator.start();
    const original=openBrowser(runtime,"browser:original");
    runtime.setAuxiliaryVisible(false);
    runtime.activateSession("chat:thread:b");
    const other=openBrowser(runtime,"browser:other");
    const state=runtime.store.getState();
    expect(coordinator.openBackgroundTab("unknown")).toBeNull();
    const result=coordinator.openBackgroundTab("a");
    expect(result?.createdTabId).toBeTruthy();
    await flush();
    expect(runtime.getActiveSessionId()).toBe("chat:thread:b");
    expect(runtime.store.getState().auxiliaryGroup).toEqual(state.auxiliaryGroup);
    expect(runtime.view("chat:thread:a")?.activeTabId).toBe(original.id);
    expect(coordinator.observationTargets("a")?.tabs.find(t=>t.id===result?.createdTabId)?.status).toBe("live");
    expect(coordinator.observationTargets("b")?.tabs).toHaveLength(1);
    expect(runtime.store.getState().instances[other.id]).toBe(other);
    expect(controllerFactory).toHaveBeenCalledTimes(1);
    expect(native.present).not.toHaveBeenCalled();
    runtime.activateSession("chat:thread:a");
    expect(runtime.store.getState().auxiliaryVisible).toBe(false);
    coordinator.dispose();
  });
  it("retains controller config that arrives before coordinator start", async () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.registerSurface(browserDefinition);
    const instance = openBrowser(runtime);

    const native = createPlatform();
    const start = vi.fn();
    const controller: BrowserOccurrenceController = {
      occurrenceId: instance.occurrenceId,
      getSnapshot: vi.fn(() => ({
        frame: {
          title: "",
          address: "empty",
          loading: false,
          crashed: false,
          canGoBack: false,
          canGoForward: false,
        },
        restoreTarget: undefined,
        addressFailure: undefined,
        addressRevision: 0,
      })),
      subscribe: vi.fn(() => () => {}),
      present: vi.fn(),
      hide: vi.fn(),
      start,
      restore: vi.fn(),
      loadUrl: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      stop: vi.fn(),
      rebind: vi.fn(),
      dispose: vi.fn(async () => {}),
    };
    const createController = vi.fn(() => controller);
    const coordinator = new BrowserWorkbenchNativeCoordinator(
      runtime,
      native.platform,
      vi.fn(),
      createController,
    );

    const createBinding = vi.fn(() => ({
      save: vi.fn(),
      openRequested: vi.fn(),
    }));
    expect(
      coordinator.configureController(instance.occurrenceId, {
        initialUrl: "https://example.com/",
        createBinding,
      }),
    ).toBeNull();

    coordinator.start();
    await flush();

    expect(native.acquire).toHaveBeenCalledTimes(1);
    expect(createController).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("https://example.com/");
    expect(coordinator.getController(instance.occurrenceId)).toBe(controller);
  });

  it("bootstraps an already-open Browser occurrence before following edge events", async () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.registerSurface(browserDefinition);
    const instance = openBrowser(runtime);

    const native = createPlatform();
    const coordinator = new BrowserWorkbenchNativeCoordinator(
      runtime,
      native.platform,
    );
    coordinator.start();
    await flush();

    expect(native.acquire).toHaveBeenCalledTimes(1);
    expect(coordinator.getTarget(instance.occurrenceId)).toMatchObject({
      status: "ready",
      reservation: { lease: "lease:1" },
    });

    coordinator
      .createPresentation(instance.occurrenceId)
      .present({ x: 500, y: 80, width: 420, height: 700 });
    await flush();

    expect(native.present).toHaveBeenCalledWith("lease:1", {
      x: 500,
      y: 80,
      width: 420,
      height: 700,
    });
  });

  it("owns BrowserController by occurrence instead of React mount lifetime", async () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:welcome", { discardCurrent: true });
    runtime.registerSurface(browserDefinition);
    const native = createPlatform();

    const start = vi.fn();
    const rebind = vi.fn();
    const dispose = vi.fn(async () => {});
    const controller: BrowserOccurrenceController = {
      occurrenceId: "surface-occurrence:1",
      getSnapshot: vi.fn(() => ({
        frame: {
          title: "",
          address: "empty",
          loading: false,
          crashed: false,
          canGoBack: false,
          canGoForward: false,
        },
        restoreTarget: undefined,
        addressFailure: undefined,
        addressRevision: 0,
      })),
      subscribe: vi.fn(() => () => {}),
      present: vi.fn(),
      hide: vi.fn(),
      start,
      restore: vi.fn(),
      loadUrl: vi.fn(),
      goBack: vi.fn(),
      goForward: vi.fn(),
      reload: vi.fn(),
      stop: vi.fn(),
      rebind,
      dispose,
    };
    const createController = vi.fn((input) => {
      input.config.createBinding(input.owner);
      return controller;
    });

    const coordinator = new BrowserWorkbenchNativeCoordinator(
      runtime,
      native.platform,
      vi.fn(),
      createController,
    );
    coordinator.start();

    const instance = openBrowser(runtime, "browser:draft");
    await flush();

    const createBinding = vi.fn(() => ({
      save: vi.fn(),
      openRequested: vi.fn(),
    }));
    const created = coordinator.configureController(instance.occurrenceId, {
      initialUrl: "https://example.com/",
      createBinding,
    });
    expect(created).toBe(controller);
    expect(createController).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith("https://example.com/");
    expect(createBinding).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "chat:welcome" }),
    );

    runtime.activateSession("chat:thread:new", { migrateCurrent: true });
    await flush();

    expect(createController).toHaveBeenCalledTimes(1);
    expect(rebind).toHaveBeenCalledTimes(1);
    expect(createBinding).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: "chat:thread:new" }),
    );
    expect(dispose).not.toHaveBeenCalled();

    coordinator.configureController(instance.occurrenceId, {
      createBinding: () => ({
        save: vi.fn(),
        openRequested: vi.fn(),
      }),
    });
    expect(createController).toHaveBeenCalledTimes(1);
    expect(rebind).toHaveBeenCalledTimes(2);

    runtime.activateSession("chat:thread:other");
    await flush();
    expect(dispose).not.toHaveBeenCalled();

    runtime.activateSession("chat:thread:new");
    runtime.closeSurface("browser:draft");
    await flush();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(coordinator.getController(instance.occurrenceId)).toBeNull();
  });

  it("hides on collapse or Thread switch and releases only on terminal dispose", async () => {
    const { runtime, coordinator, native } = setup();
    const instance = openBrowser(runtime);
    await flush();

    const presentation = coordinator.createPresentation(instance.occurrenceId);
    presentation.present({ x: 500, y: 80, width: 420, height: 700 });
    await flush();

    expect(native.present).toHaveBeenLastCalledWith("lease:1", {
      x: 500,
      y: 80,
      width: 420,
      height: 700,
    });
    expect(native.release).not.toHaveBeenCalled();

    runtime.setAuxiliaryVisible(false);
    await flush();
    expect(native.hide).toHaveBeenCalledWith("lease:1");
    expect(native.release).not.toHaveBeenCalled();

    runtime.setAuxiliaryVisible(true);
    await flush();
    expect(native.present).toHaveBeenCalledTimes(2);

    runtime.activateSession("chat:thread:b");
    await flush();
    expect(native.hide).toHaveBeenCalledTimes(2);
    expect(native.release).not.toHaveBeenCalled();

    runtime.activateSession("chat:thread:a");
    await flush();
    expect(native.present).toHaveBeenCalledTimes(3);
    expect(native.release).not.toHaveBeenCalled();

    runtime.closeSurface(instance.id);
    await flush();
    expect(native.release).toHaveBeenCalledTimes(1);
    expect(native.release).toHaveBeenCalledWith("lease:1");
    expect(coordinator.getTarget(instance.occurrenceId)).toEqual({
      status: "missing",
    });
  });

  it("keeps the same native lease across Welcome to persisted Thread migration", async () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:welcome", { discardCurrent: true });
    runtime.registerSurface(browserDefinition);
    const native = createPlatform();
    const coordinator = new BrowserWorkbenchNativeCoordinator(
      runtime,
      native.platform,
    );
    coordinator.start();

    const instance = openBrowser(runtime, "browser:draft");
    await flush();

    coordinator
      .createPresentation(instance.occurrenceId)
      .present({ x: 400, y: 70, width: 500, height: 640 });
    await flush();

    expect(coordinator.getTarget(instance.occurrenceId)).toMatchObject({
      status: "ready",
      reservation: { lease: "lease:1" },
    });

    runtime.activateSession("chat:thread:new", { migrateCurrent: true });
    await flush();

    expect(native.acquire).toHaveBeenCalledTimes(1);
    expect(native.release).not.toHaveBeenCalled();
    expect(native.hide).not.toHaveBeenCalled();
    expect(coordinator.getTarget(instance.occurrenceId)).toMatchObject({
      status: "ready",
      reservation: { lease: "lease:1" },
    });

    runtime.closeSurface("browser:draft");
    await flush();
    expect(native.release).toHaveBeenCalledWith("lease:1");
  });

  it("switches active Browser tabs by hide/show without destroying either lease", async () => {
    const { runtime, coordinator, native } = setup();
    const first = openBrowser(runtime, "browser:first");
    await flush();

    coordinator
      .createPresentation(first.occurrenceId)
      .present({ x: 500, y: 80, width: 420, height: 700 });
    await flush();
    expect(native.present).toHaveBeenLastCalledWith("lease:1", {
      x: 500,
      y: 80,
      width: 420,
      height: 700,
    });

    const second = openBrowser(runtime, "browser:second");
    await flush();
    coordinator
      .createPresentation(second.occurrenceId)
      .present({ x: 500, y: 80, width: 420, height: 700 });
    await flush();

    expect(native.hide).toHaveBeenCalledWith("lease:1");
    expect(native.present).toHaveBeenLastCalledWith("lease:2", {
      x: 500,
      y: 80,
      width: 420,
      height: 700,
    });
    expect(native.release).not.toHaveBeenCalled();

    runtime.focusSurface("browser:first");
    await flush();
    expect(native.hide).toHaveBeenCalledWith("lease:2");
    expect(native.present).toHaveBeenLastCalledWith("lease:1", {
      x: 500,
      y: 80,
      width: 420,
      height: 700,
    });
    expect(native.release).not.toHaveBeenCalled();
  });

  it("occludes and restores the active native surface without changing its lease", async () => {
    const { runtime, coordinator, native } = setup();
    const instance = openBrowser(runtime);
    await flush();

    coordinator
      .createPresentation(instance.occurrenceId)
      .present({ x: 500, y: 80, width: 420, height: 700 });
    await flush();

    coordinator.setOccluded(true);
    await flush();
    expect(native.hide).toHaveBeenLastCalledWith("lease:1");
    expect(native.release).not.toHaveBeenCalled();

    coordinator.setOccluded(false);
    await flush();
    expect(native.present).toHaveBeenCalledTimes(2);
    expect(native.acquire).toHaveBeenCalledTimes(1);
  });

  it("releases a late acquire result after the occurrence already died", async () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.registerSurface(browserDefinition);

    let resolveAcquire:
      | ((value: DesktopBrowserReservation) => void)
      | undefined;
    const acquire = vi.fn(
      () =>
        new Promise<DesktopBrowserReservation>((resolve) => {
          resolveAcquire = resolve;
        }),
    );
    const release = vi.fn(async () => true);
    const coordinator = new BrowserWorkbenchNativeCoordinator(runtime, {
      acquire,
      release,
      present: vi.fn(async () => true),
      hide: vi.fn(async () => true),
    });
    coordinator.start();

    const instance = openBrowser(runtime);
    await flush();
    expect(acquire).toHaveBeenCalledTimes(1);

    runtime.closeSurface(instance.id);
    expect(coordinator.getTarget(instance.occurrenceId)).toEqual({
      status: "missing",
    });

    resolveAcquire?.(reservation("lease:late"));
    await flush();

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith("lease:late");
  });

  it("does not acquire leases for non-browser native surface definitions", async () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.registerSurface({
      id: "native-demo",
      kind: "native-demo",
      title: "Native demo",
      nativeSurface: true,
      create: () => null,
    });
    const native = createPlatform();
    const coordinator = new BrowserWorkbenchNativeCoordinator(
      runtime,
      native.platform,
    );
    coordinator.start();

    runtime.openSurface("native-demo", { instanceId: "native:one" });
    await flush();

    expect(native.acquire).not.toHaveBeenCalled();
  });
});
