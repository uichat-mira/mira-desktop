import { describe, expect, it } from "vitest";
import { WorkbenchRuntime } from "./runtime";
import type {
  WorkbenchLifecycleEvent,
  WorkbenchSurfaceDefinition,
} from "./types";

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

const collectLifecycle = (runtime: WorkbenchRuntime) => {
  const events: WorkbenchLifecycleEvent[] = [];
  const unsubscribe = runtime.subscribeLifecycle((event) => {
    events.push(event);
  });
  return { events, unsubscribe };
};

describe("WorkbenchRuntime lifecycle contract", () => {
  it("separates tab activation, group visibility, and terminal disposal", () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.registerSurface(definition("demo", { nativeSurface: true }));
    const { events } = collectLifecycle(runtime);

    runtime.openSurface("demo", {
      instanceId: "tab:a",
      resourceAddress: "browser-target://a",
    });
    runtime.openSurface("demo", {
      instanceId: "tab:b",
      resourceAddress: "browser-target://b",
    });
    runtime.setAuxiliaryVisible(false);
    runtime.focusSurface("tab:a");
    runtime.closeSurface("tab:a");

    expect(events).toEqual([
      {
        type: "surface-opened",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a", occurrenceId: "surface-occurrence:1" },
        definitionId: "demo",
        nativeSurface: true,
        resourceAddress: "browser-target://a",
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a", occurrenceId: "surface-occurrence:1" },
      },
      {
        type: "group-shown",
        sessionId: "chat:thread:a",
        groupId: "auxiliary",
      },
      {
        type: "surface-opened",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b", occurrenceId: "surface-occurrence:2" },
        definitionId: "demo",
        nativeSurface: true,
        resourceAddress: "browser-target://b",
      },
      {
        type: "surface-deactivated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a", occurrenceId: "surface-occurrence:1" },
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b", occurrenceId: "surface-occurrence:2" },
      },
      {
        type: "group-hidden",
        sessionId: "chat:thread:a",
        groupId: "auxiliary",
      },
      {
        type: "surface-deactivated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b", occurrenceId: "surface-occurrence:2" },
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a", occurrenceId: "surface-occurrence:1" },
      },
      {
        type: "group-shown",
        sessionId: "chat:thread:a",
        groupId: "auxiliary",
      },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a", occurrenceId: "surface-occurrence:1" },
        definitionId: "demo",
        cause: "close",
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b", occurrenceId: "surface-occurrence:2" },
      },
    ]);
  });

  it("gives a reopened tab identity a fresh occurrence lifetime", () => {
    const runtime = new WorkbenchRuntime();
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.registerSurface(definition("demo"));
    const { events } = collectLifecycle(runtime);

    runtime.openSurface("demo", { instanceId: "demo:stable" });
    const firstOccurrence =
      runtime.store.getState().instances["demo:stable"]?.occurrenceId;
    events.length = 0;

    runtime.closeSurface("demo:stable");
    runtime.openSurface("demo", { instanceId: "demo:stable" });

    const secondOccurrence =
      runtime.store.getState().instances["demo:stable"]?.occurrenceId;
    expect(firstOccurrence).toBe("surface-occurrence:1");
    expect(secondOccurrence).toBe("surface-occurrence:2");
    expect(secondOccurrence).not.toBe(firstOccurrence);
    expect(events[0]).toEqual({
      type: "surface-disposed",
      owner: {
        sessionId: "chat:thread:a",
        instanceId: "demo:stable",
        occurrenceId: "surface-occurrence:1",
      },
      definitionId: "demo",
      cause: "close",
    });
    expect(events[1]).toMatchObject({
      type: "surface-opened",
      owner: {
        sessionId: "chat:thread:a",
        instanceId: "demo:stable",
        occurrenceId: "surface-occurrence:2",
      },
    });
  });

  it("deactivates and reactivates sessions without disposing their surfaces", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo"));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("demo", { instanceId: "tab:a" });
    runtime.activateSession("chat:thread:b");
    runtime.openSurface("demo", { instanceId: "tab:b" });

    const { events } = collectLifecycle(runtime);

    runtime.activateSession("chat:thread:a");
    runtime.activateSession("chat:thread:b");

    expect(events).toEqual([
      { type: "session-deactivated", sessionId: "chat:thread:b" },
      { type: "session-activated", sessionId: "chat:thread:a" },
      { type: "session-deactivated", sessionId: "chat:thread:a" },
      { type: "session-activated", sessionId: "chat:thread:b" },
    ]);
    expect(events.some((event) => event.type === "surface-disposed")).toBe(
      false,
    );
    expect(runtime.tabs("chat:thread:a").map((tab) => tab.id)).toEqual([
      "tab:a",
    ]);
    expect(runtime.tabs("chat:thread:b").map((tab) => tab.id)).toEqual([
      "tab:b",
    ]);
  });

  it("migrates Welcome ownership without a deactivate or dispose cycle", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("browser", { nativeSurface: true }));
    runtime.activateSession("chat:welcome", { discardCurrent: true });
    runtime.openSurface("browser", {
      instanceId: "browser:draft",
      resourceAddress: "browser-target://draft",
    });

    const { events } = collectLifecycle(runtime);

    runtime.activateSession("chat:thread:new", { migrateCurrent: true });

    expect(events).toEqual([
      {
        type: "session-migrated",
        fromSessionId: "chat:welcome",
        toSessionId: "chat:thread:new",
      },
    ]);

    events.length = 0;
    runtime.closeSurface("browser:draft");
    expect(events[0]).toEqual({
      type: "surface-disposed",
      owner: {
        sessionId: "chat:thread:new",
        instanceId: "browser:draft",
        occurrenceId: "surface-occurrence:1",
      },
      definitionId: "browser",
      cause: "close",
    });
  });

  it("emits terminal disposal for reset, discard, and provider unregister", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("alpha"));
    runtime.registerSurface(definition("beta"));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("alpha", { instanceId: "alpha:a" });
    runtime.openSurface("beta", { instanceId: "beta:a" });
    runtime.activateSession("chat:thread:b");
    runtime.openSurface("alpha", { instanceId: "alpha:b" });

    const { events } = collectLifecycle(runtime);

    runtime.resetSession("chat:thread:a");
    expect(events).toEqual([
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "alpha:a", occurrenceId: "surface-occurrence:1" },
        definitionId: "alpha",
        cause: "session-reset",
      },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "beta:a", occurrenceId: "surface-occurrence:2" },
        definitionId: "beta",
        cause: "session-reset",
      },
    ]);

    events.length = 0;
    runtime.activateSession("chat:thread:c", { discardCurrent: true });
    expect(events).toEqual([
      { type: "session-deactivated", sessionId: "chat:thread:b" },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:b", instanceId: "alpha:b", occurrenceId: "surface-occurrence:3" },
        definitionId: "alpha",
        cause: "session-discard",
      },
      { type: "session-activated", sessionId: "chat:thread:c" },
    ]);

    runtime.openSurface("alpha", { instanceId: "alpha:c" });
    runtime.openSurface("beta", { instanceId: "beta:c" });
    events.length = 0;
    runtime.unregisterSurface("beta");

    expect(events).toEqual([
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:c", instanceId: "beta:c", occurrenceId: "surface-occurrence:5" },
        definitionId: "beta",
        cause: "definition-unregister",
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:c", instanceId: "alpha:c", occurrenceId: "surface-occurrence:4" },
      },
    ]);
  });

  it("disposes active and retained background sessions when the runtime dies", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("demo"));

    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("demo", { instanceId: "tab:a" });
    runtime.activateSession("chat:thread:b");
    runtime.openSurface("demo", { instanceId: "tab:b" });

    const { events } = collectLifecycle(runtime);
    runtime.dispose();

    expect(events).toEqual([
      { type: "session-deactivated", sessionId: "chat:thread:b" },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:b", instanceId: "tab:b", occurrenceId: "surface-occurrence:2" },
        definitionId: "demo",
        cause: "runtime-dispose",
      },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a", occurrenceId: "surface-occurrence:1" },
        definitionId: "demo",
        cause: "runtime-dispose",
      },
    ]);
  });
  it("closes all Browser occurrences without unregistering the provider or touching unrelated surfaces", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface(definition("browser"));
    runtime.registerSurface(definition("files"));
    runtime.activateSession("chat:thread:a", { discardCurrent: true });
    runtime.openSurface("browser", { instanceId: "browser:a" });
    runtime.openSurface("files", { instanceId: "files:a" });
    runtime.activateSession("chat:thread:b");
    runtime.openSurface("browser", { instanceId: "browser:b" });
    const { events } = collectLifecycle(runtime);
    runtime.closeDefinitionInstances("browser");
    expect(runtime.tabs("chat:thread:a").map((tab) => tab.id)).toEqual(["files:a"]);
    expect(runtime.tabs("chat:thread:b")).toEqual([]);
    expect(runtime.getSurfaceDefinition("browser")).not.toBeNull();
    expect(events.filter((event) => event.type === "surface-disposed")).toMatchObject([
      { owner: { instanceId: "browser:b" }, cause: "close" },
      { owner: { instanceId: "browser:a" }, cause: "close" },
    ]);
    runtime.openSurface("browser", { instanceId: "browser:new" });
    expect(runtime.active()?.id).toBe("browser:new");
  });

});
