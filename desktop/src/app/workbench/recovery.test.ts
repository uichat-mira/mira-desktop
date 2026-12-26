// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalWorkbenchRecovery, decodeWorkbenchSession, localWorkbenchAccountKey } from "./recovery";
import { WorkbenchRuntime } from "./runtime";
import type { WorkbenchLifecycleEvent, WorkbenchSurfaceDefinition } from "./types";

const thread = (n: number) => `chat:thread:${n}`;
const scope = (account = "a", onError = vi.fn()) =>
  createLocalWorkbenchRecovery(localStorage, account, (id) => id.startsWith("chat:thread:"), onError);
const definition: WorkbenchSurfaceDefinition = {
  id: "browser", kind: "browser", title: "Browser", nativeSurface: true,
  recovery: {
    manual: true,
    capture: (instance) => ({ url: instance.resourceAddress ?? null }),
    restore: (checkpoint) => {
      if (!checkpoint || typeof checkpoint !== "object" || !("url" in checkpoint)) return null;
      return { resourceAddress: typeof checkpoint.url === "string" ? checkpoint.url : undefined };
    },
  },
  create: () => null,
};
function runtime(account = "a") {
  const result = new WorkbenchRuntime(scope(account));
  result.registerSurface(definition);
  return result;
}

describe("device-local Workbench recovery", () => {
  beforeEach(() => localStorage.clear());

  it("persists 100 tabs across 20 independent threads, without opening any live resource during recovery", () => {
    const first = runtime();
    for (let i = 0; i < 20; i++) {
      first.activateSession(thread(i));
      for (let j = 0; j < 5; j++) first.openSurface("browser", {
        title: `Page ${i}/${j}`, resourceAddress: `https://example.org/${i}/${j}`,
        payload: { lease: "never-persist", transient: true },
      });
      first.setAuxiliaryWidth(480 + i);
      first.setAuxiliaryVisible(i % 2 === 0);
    }
    expect(localStorage.length).toBe(20);
    expect(Object.values(localStorage).join("")).not.toContain("never-persist");
    first.dispose();
    const second = runtime();
    const events: WorkbenchLifecycleEvent[] = [];
    second.subscribeLifecycle((e) => events.push(e));
    for (let i = 0; i < 20; i++) {
      second.activateSession(thread(i));
      expect(second.tabs()).toHaveLength(5);
      expect(second.active()?.title).toBe(`Page ${i}/4`);
      expect(second.store.getState().auxiliaryWidthPx).toBe(480 + i);
      expect(second.store.getState().auxiliaryVisible).toBe(i % 2 === 0);
      expect(Object.values(second.store.getState().instances).every((tab) => tab.dormant)).toBe(true);
    }
    expect(events.filter((e) => e.type === "surface-opened")).toHaveLength(0);
    second.setAuxiliaryVisible(true);
    const selected = second.store.getState().instances[second.active()!.id];
    const owner = { sessionId: thread(19), instanceId: selected.id, occurrenceId: selected.occurrenceId };
    expect(second.resumeSurface(owner)).toBe(true);
    expect(second.resumeSurface(owner)).toBe(false);
    expect(events.filter((e) => e.type === "surface-opened")).toHaveLength(1);
    const newId = second.openSurface("browser");
    expect(newId).not.toBe(selected.id);
    expect(second.tabs()).toHaveLength(6);
  });

  it("commits close, dormant-thread deletion and profile clear without resurrecting a tab", () => {
    const first = runtime();
    first.activateSession(thread(1));
    first.openSurface("browser", { instanceId: "closed" });
    first.openSurface("browser", { instanceId: "kept" });
    first.closeSurface("closed");
    first.activateSession(thread(2));
    first.openSurface("browser");
    first.activateSession(thread(3));
    first.openSurface("browser");
    first.dispose();
    const next = runtime();
    next.activateSession(thread(1));
    expect(next.tabs().map((t) => t.id)).toEqual(["kept"]);
    next.resetSession(thread(2));
    expect(scope().read(thread(2))).toBeNull();
    next.closeDefinitionInstances("browser");
    expect(scope().read(thread(3))?.tabs).toEqual([]);
    expect(scope().read(thread(1))?.tabs).toEqual([]);
    expect(next.getSurfaceDefinition("browser")).toBeDefined();
  });

  it("keeps welcome transient, persists migration, and never shares accounts", () => {
    const first = runtime();
    first.activateSession("chat:welcome");
    const id = first.openSurface("browser", { resourceAddress: "https://example.org" });
    expect(localStorage.length).toBe(0);
    first.activateSession(thread(1), { migrateCurrent: true });
    expect(scope().read(thread(1))?.tabs[0].id).toBe(id);
    expect(scope("b").read(thread(1))).toBeNull();
    const second = runtime("b");
    second.activateSession(thread(1));
    expect(second.tabs()).toHaveLength(0);
  });

  it("persists background metadata and rejects a stale occurrence after close", () => {
    const first = runtime();
    first.activateSession(thread(1));
    const id = first.openSurface("browser");
    const tab = first.store.getState().instances[id];
    const owner = { sessionId: thread(1), instanceId: id, occurrenceId: tab.occurrenceId };
    first.activateSession(thread(2));
    first.updateSurfaceMetadata(owner, { title: "Background", resourceAddress: "https://example.org" });
    expect(scope().read(thread(1))?.tabs[0]).toMatchObject({ title: "Background", checkpoint: { url: "https://example.org" } });
    first.activateSession(thread(1));
    first.closeSurface(id);
    expect(first.updateSurfaceMetadata(owner, { title: "Stale" })).toBe(false);
    expect(scope().read(thread(1))?.tabs).toEqual([]);
  });

  it("isolates malformed or oversized records and avoids retaining stale membership after write failure", () => {
    const onError = vi.fn();
    const store = scope("a", onError);
    const good = { version: 1 as const, tabs: [], activeId: null, visible: false, width: 420 };
    store.write(thread(1), good);
    store.write(thread(2), good);
    const key = Array.from({length: localStorage.length}, (_, i) => localStorage.key(i)!).find((k) => k.endsWith(encodeURIComponent(thread(1))))!;
    localStorage.setItem(key, "{bad");
    expect(store.read(thread(1))).toBeNull();
    expect(store.read(thread(2))).toEqual(good);
    expect(onError).toHaveBeenCalledTimes(1);
    store.write(thread(2), { ...good, tabs: [{ id: "a", definitionId: "browser", title: "x", checkpoint: "x".repeat(300000) }] });
    expect(store.read(thread(2))).toBeNull();
    expect(decodeWorkbenchSession(JSON.stringify({ ...good, activeId: "missing" }))).toBeNull();
    expect(decodeWorkbenchSession(JSON.stringify({ ...good, tabs: [{ id: "__proto__", definitionId: "browser", title: "x", checkpoint: null }] }))).toBeNull();
  });


  it("retains unavailable provider records across unrelated edits and reattaches with a fresh dormant occurrence", () => {
    const first = runtime();
    first.activateSession(thread(1));
    first.openSurface("browser", { instanceId: "saved", resourceAddress: "https://example.org" });
    first.dispose();
    const second = new WorkbenchRuntime(scope());
    second.activateSession(thread(1));
    const unavailable = second.store.getState().instances.saved;
    expect(unavailable.unavailableRecovery).toBeDefined();
    second.setAuxiliaryWidth(500);
    expect(scope().read(thread(1))?.tabs[0].checkpoint).toEqual({ url: "https://example.org" });
    second.registerSurface(definition);
    const adopted = second.store.getState().instances.saved;
    expect(adopted.unavailableRecovery).toBeUndefined();
    expect(adopted.dormant).toBe(true);
    expect(adopted.occurrenceId).not.toBe(unavailable.occurrenceId);
    second.unregisterSurface("browser");
    expect(second.tabs()).toHaveLength(1);
    expect(second.store.getState().instances.saved.unavailableRecovery).toBeDefined();
    second.setAuxiliaryWidth(530);
    second.registerSurface(definition);
    expect(second.store.getState().instances.saved.resourceAddress).toBe("https://example.org");
    second.closeSurface("saved");
    expect(scope().read(thread(1))?.tabs).toEqual([]);
  });

  it("uses the P4.1 account instance as a namespace, not the JWT itself", () => {
    const id = "10000000-0000-4000-8000-000000000001";
    expect(localWorkbenchAccountKey("x." + btoa(JSON.stringify({ browserProfileId: id })) + ".y")).toBe(id);
    expect(localWorkbenchAccountKey("old-token")).toBeNull();
  });
});
