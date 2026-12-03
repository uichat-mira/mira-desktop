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
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a" },
        definitionId: "demo",
        nativeSurface: true,
        resourceAddress: "browser-target://a",
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a" },
      },
      {
        type: "group-shown",
        sessionId: "chat:thread:a",
        groupId: "auxiliary",
      },
      {
        type: "surface-opened",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b" },
        definitionId: "demo",
        nativeSurface: true,
        resourceAddress: "browser-target://b",
      },
      {
        type: "surface-deactivated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a" },
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b" },
      },
      {
        type: "group-hidden",
        sessionId: "chat:thread:a",
        groupId: "auxiliary",
      },
      {
        type: "surface-deactivated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b" },
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a" },
      },
      {
        type: "group-shown",
        sessionId: "chat:thread:a",
        groupId: "auxiliary",
      },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a" },
        definitionId: "demo",
        cause: "close",
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:b" },
      },
    ]);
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
        owner: { sessionId: "chat:thread:a", instanceId: "alpha:a" },
        definitionId: "alpha",
        cause: "session-reset",
      },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "beta:a" },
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
        owner: { sessionId: "chat:thread:b", instanceId: "alpha:b" },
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
        owner: { sessionId: "chat:thread:c", instanceId: "beta:c" },
        definitionId: "beta",
        cause: "definition-unregister",
      },
      {
        type: "surface-activated",
        owner: { sessionId: "chat:thread:c", instanceId: "alpha:c" },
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
        owner: { sessionId: "chat:thread:b", instanceId: "tab:b" },
        definitionId: "demo",
        cause: "runtime-dispose",
      },
      {
        type: "surface-disposed",
        owner: { sessionId: "chat:thread:a", instanceId: "tab:a" },
        definitionId: "demo",
        cause: "runtime-dispose",
      },
    ]);
  });
});
