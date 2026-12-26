import { describe, expect, it } from "vitest";
import { WorkbenchRuntime } from "./runtime";
import type { WorkbenchSurfaceDefinition } from "./types";

const definition = (
  id: string,
  options: Partial<WorkbenchSurfaceDefinition> = {},
): WorkbenchSurfaceDefinition => ({
  id,
  kind: id,
  title: id.toUpperCase(),
  create: () => null,
  ...options,
});

describe("WorkbenchRuntime", () => {
  it("updates metadata for the exact occurrence even in an inactive session, rejecting stale owners", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("browser"));
    runtime.activateSession("a");
    const id = runtime.openSurface("browser", { instanceId: "tab" });
    const owner = { sessionId: "a", instanceId: id, occurrenceId: runtime.store.getState().instances[id].occurrenceId };
    runtime.activateSession("b");
    expect(runtime.updateSurfaceMetadata(owner, { title: "Updated", resourceAddress: "https://example.com/" })).toBe(true);
    expect(runtime.tabs("a")[0]).toMatchObject({ title: "Updated", resourceAddress: "https://example.com/" });
    runtime.activateSession("a");
    runtime.closeSurface(id);
    runtime.openSurface("browser", { instanceId: id });
    expect(runtime.updateSurfaceMetadata(owner, { title: "Stale" })).toBe(false);
    expect(runtime.active()?.title).toBe("BROWSER");
  });

  it("registers two providers and keeps multiple auxiliary instances with one active surface", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("alpha", { keepAlive: true }));
    runtime.registerSurface(definition("beta"));

    const alpha = runtime.openSurface("alpha", { instanceId: "alpha:one" });
    const beta = runtime.openSurface("beta", { instanceId: "beta:one" });

    expect(runtime.store.getState()).toMatchObject({
      registeredDefinitionIds: ["alpha", "beta"],
      auxiliaryGroup: {
        instanceIds: [alpha, beta],
        activeSurfaceId: beta,
      },
    });

    expect(runtime.focusSurface(alpha)).toBe(true);
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(alpha);

    expect(runtime.closeSurface(alpha)).toBe(true);
    expect(runtime.store.getState().auxiliaryGroup).toEqual({
      id: "auxiliary",
      instanceIds: [beta],
      activeSurfaceId: beta,
    });
  });

  it("unregisters a provider without disturbing instances owned by another provider", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("alpha"));
    runtime.registerSurface(definition("beta"));

    runtime.openSurface("alpha", { instanceId: "alpha:one" });
    runtime.openSurface("alpha", { instanceId: "alpha:two" });
    runtime.openSurface("beta", { instanceId: "beta:one" });
    runtime.focusSurface("alpha:two");

    runtime.unregisterSurface("alpha");

    expect(runtime.store.getState()).toMatchObject({
      registeredDefinitionIds: ["beta"],
      instances: {
        "beta:one": {
          definitionId: "beta",
        },
      },
      auxiliaryGroup: {
        instanceIds: ["beta:one"],
        activeSurfaceId: "beta:one",
      },
    });
    expect(runtime.store.getState().instances["alpha:one"]).toBeUndefined();
    expect(runtime.store.getState().instances["alpha:two"]).toBeUndefined();
  });

  it("treats instance id as tab identity independently from resource identity", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("file"));

    const first = runtime.openSurface("file", {
      instanceId: "file:tab-1",
      title: "README.md",
      resourceAddress: "workspace-file://README.md",
      payload: { path: "/README.md" },
    });
    const second = runtime.openSurface("file", {
      instanceId: "file:tab-1",
      title: "ignored replacement",
      resourceAddress: "workspace-file://OTHER.md",
    });

    expect(second).toBe(first);
    expect(runtime.store.getState().auxiliaryGroup.instanceIds).toEqual([first]);
    expect(runtime.store.getState().instances[first]).toMatchObject({
      occurrenceId: "surface-occurrence:1",
      title: "README.md",
      resourceAddress: "workspace-file://README.md",
      payload: { path: "/README.md" },
    });

    runtime.openSurface("file", { instanceId: "file:tab-2" });
    expect(
      runtime.store.getState().instances["file:tab-2"]?.occurrenceId,
    ).toBe("surface-occurrence:2");
  });

  it("allows separate tabs to reference the same semantic resource", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("file"));

    runtime.openSurface("file", {
      instanceId: "file:tab-1",
      resourceAddress: "workspace-file://README.md",
    });
    runtime.openSurface("file", {
      instanceId: "file:tab-2",
      resourceAddress: "workspace-file://README.md",
    });

    expect(runtime.tabs()).toEqual([
      expect.objectContaining({
        id: "file:tab-1",
        resourceAddress: "workspace-file://README.md",
      }),
      expect.objectContaining({
        id: "file:tab-2",
        resourceAddress: "workspace-file://README.md",
      }),
    ]);
  });

  it("exposes a semantic session view for active or background threads without payload internals", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("file"));
    runtime.registerSurface(definition("browser"));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("file", {
      instanceId: "file:tab-1",
      title: "README.md",
      resourceAddress: "workspace-file://README.md",
      payload: { privateInternalState: "not-for-session-view" },
    });
    runtime.openSurface("browser", {
      instanceId: "browser:tab-1",
      title: "GitHub",
      resourceAddress: "browser-target://17",
    });
    runtime.focusSurface("file:tab-1");
    runtime.setAuxiliaryVisible(false);

    runtime.activateSession("chat:thread:b");

    expect(runtime.view("chat:thread:a")).toEqual({
      sessionId: "chat:thread:a",
      activeTabId: "file:tab-1",
      tabs: [
        {
          id: "file:tab-1",
          kind: "file",
          title: "README.md",
          resourceAddress: "workspace-file://README.md",
        },
        {
          id: "browser:tab-1",
          kind: "browser",
          title: "GitHub",
          resourceAddress: "browser-target://17",
        },
      ],
    });
    expect(runtime.tabs("chat:thread:a")[0]).not.toHaveProperty("payload");
    expect(runtime.active("chat:thread:a")).toMatchObject({
      id: "file:tab-1",
      resourceAddress: "workspace-file://README.md",
    });
    expect(runtime.view("chat:thread:missing")).toBeUndefined();
    expect(runtime.tabs("chat:thread:missing")).toEqual([]);
    expect(runtime.active("chat:thread:missing")).toBeUndefined();
  });

  it("hides the auxiliary group without closing instances and focus reveals it again", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo", { keepAlive: true }));
    const instanceId = runtime.openSurface("demo", { instanceId: "demo:one" });

    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
    runtime.toggleAuxiliary();
    expect(runtime.store.getState().auxiliaryVisible).toBe(false);
    expect(runtime.store.getState().instances[instanceId]).toBeDefined();

    runtime.focusSurface(instanceId);
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(instanceId);
  });

  it("selects the right neighbor when closing the active tab, then falls back left", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo"));

    runtime.openSurface("demo", { instanceId: "tab:a" });
    runtime.openSurface("demo", { instanceId: "tab:b" });
    runtime.openSurface("demo", { instanceId: "tab:c" });
    runtime.focusSurface("tab:b");

    expect(runtime.closeSurface("tab:b")).toBe(true);
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "tab:c",
    );

    expect(runtime.closeSurface("tab:c")).toBe(true);
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "tab:a",
    );
  });

  it("keeps an explicitly opened empty workbench visible after the last surface closes", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo"));
    const instanceId = runtime.openSurface("demo", { instanceId: "demo:one" });

    runtime.closeSurface(instanceId);

    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBeNull();
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  });

  it("keeps non-closable surfaces alive and sorts launcher definitions", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(
      definition("home", {
        closable: false,
      }),
    );
    runtime.registerSurface(
      definition("later", {
        entry: { title: "Later", order: 20 },
      }),
    );
    runtime.registerSurface(
      definition("first", {
        entry: { title: "First", order: 10 },
      }),
    );

    const homeId = runtime.openSurface("home", { instanceId: "home:root" });
    expect(runtime.closeSurface(homeId)).toBe(false);
    expect(runtime.store.getState().instances[homeId]).toBeDefined();
    expect(runtime.getLauncherDefinitions().map((item) => item.id)).toEqual([
      "first",
      "later",
    ]);
  });

  it("restores tabs, active surface, visibility, and width per session", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo", { keepAlive: true }));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("demo", { instanceId: "tab:a1" });
    runtime.openSurface("demo", { instanceId: "tab:a2" });
    runtime.focusSurface("tab:a1");
    runtime.setAuxiliaryWidth(512);
    runtime.setAuxiliaryVisible(false);

    runtime.activateSession("chat:thread:b");
    expect(runtime.store.getState()).toMatchObject({
      activeSessionId: "chat:thread:b",
      instances: {},
      auxiliaryGroup: {
        instanceIds: [],
        activeSurfaceId: null,
      },
      auxiliaryVisible: false,
      auxiliaryWidthPx: 420,
    });

    runtime.openSurface("demo", { instanceId: "tab:b1" });
    runtime.setAuxiliaryWidth(360);

    runtime.activateSession("chat:thread:a");
    expect(runtime.store.getState()).toMatchObject({
      activeSessionId: "chat:thread:a",
      auxiliaryGroup: {
        instanceIds: ["tab:a1", "tab:a2"],
        activeSurfaceId: "tab:a1",
      },
      auxiliaryVisible: false,
      auxiliaryWidthPx: 512,
    });
    expect(runtime.store.getState().instances["tab:a1"]).toBeDefined();
    expect(runtime.store.getState().instances["tab:b1"]).toBeUndefined();

    runtime.activateSession("chat:thread:b");
    expect(runtime.store.getState()).toMatchObject({
      activeSessionId: "chat:thread:b",
      auxiliaryGroup: {
        instanceIds: ["tab:b1"],
        activeSurfaceId: "tab:b1",
      },
      auxiliaryVisible: true,
      auxiliaryWidthPx: 360,
    });
  });

  it("migrates the current welcome session into a newly created thread", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("browser", { keepAlive: true }));

    runtime.activateSession("chat:welcome", { discardCurrent: true });
    runtime.openSurface("browser", { instanceId: "browser:draft" });
    runtime.setAuxiliaryWidth(488);

    expect(
      runtime.activateSession("chat:thread:new", { migrateCurrent: true }),
    ).toBe(true);

    expect(runtime.getActiveSessionId()).toBe("chat:thread:new");
    expect(runtime.hasSession("chat:welcome")).toBe(false);
    expect(runtime.store.getState()).toMatchObject({
      auxiliaryGroup: {
        instanceIds: ["browser:draft"],
        activeSurfaceId: "browser:draft",
      },
      auxiliaryVisible: true,
      auxiliaryWidthPx: 488,
    });
  });

  it("allows the same stable instance id in different conversation sessions", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("home", { closable: false }));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("home", { instanceId: "home:root" });

    const threadAOccurrence =
      runtime.store.getState().instances["home:root"]?.occurrenceId;

    runtime.activateSession("chat:thread:b");
    expect(runtime.store.getState().instances["home:root"]).toBeUndefined();
    runtime.openSurface("home", { instanceId: "home:root" });
    const threadBOccurrence =
      runtime.store.getState().instances["home:root"]?.occurrenceId;

    expect(
      runtime.tabs("chat:thread:a").some((tab) => tab.id === "home:root"),
    ).toBe(true);
    expect(runtime.store.getState().instances["home:root"]).toBeDefined();
    expect(threadAOccurrence).toBe("surface-occurrence:1");
    expect(threadBOccurrence).toBe("surface-occurrence:2");
    expect(threadBOccurrence).not.toBe(threadAOccurrence);
  });

  it("removes an unregistered provider from active and inactive sessions", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("alpha"));
    runtime.registerSurface(definition("beta"));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("alpha", { instanceId: "alpha:a" });

    runtime.activateSession("chat:thread:b");
    runtime.openSurface("alpha", { instanceId: "alpha:b" });
    runtime.openSurface("beta", { instanceId: "beta:b" });

    runtime.unregisterSurface("alpha");

    expect(runtime.store.getState().instances["alpha:b"]).toBeUndefined();
    expect(runtime.store.getState().instances["beta:b"]).toBeDefined();
    expect(
      runtime.tabs("chat:thread:a").find((tab) => tab.id === "alpha:a"),
    ).toBeUndefined();
  });

  it("rejects duplicate definitions and unknown providers", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo"));

    expect(() => runtime.registerSurface(definition("demo"))).toThrow(
      /already registered/,
    );
    expect(() => runtime.openSurface("missing")).toThrow(/not registered/);
  });

  it("does not let a stale registration cleanup remove a replacement provider", () => {
    const runtime = new WorkbenchRuntime();
    const first = definition("demo", { title: "First" });
    const cleanupFirst = runtime.registerSurface(first);
    runtime.unregisterSurface("demo");

    const replacement = definition("demo", { title: "Replacement" });
    runtime.registerSurface(replacement);
    cleanupFirst();

    expect(runtime.getSurfaceDefinition("demo")).toBe(replacement);
    expect(runtime.store.getState().registeredDefinitionIds).toEqual(["demo"]);
  });

});
