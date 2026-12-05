// @vitest-environment jsdom
import { act, render, waitFor } from "@testing-library/react";
import { StrictMode, useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WorkbenchApplicationStateProvider,
  useWorkbenchRuntime,
} from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { DesktopBrowserBridge } from "@/shared/platform/desktopBrowser";
import {
  BrowserWorkbenchNativeProvider,
  useBrowserWorkbenchNativeCoordinator,
} from "./BrowserWorkbenchNativeProvider";
import type { BrowserWorkbenchNativeCoordinator } from "./BrowserWorkbenchNativeCoordinator";

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

describe("BrowserWorkbenchNativeProvider", () => {
  it("survives StrictMode replay and releases the old application scope on identity change", async () => {
    const state = {
      url: null,
      title: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      crashed: false,
    };
    let sequence = 0;
    const bridge: DesktopBrowserBridge = {
      acquire: vi.fn(async () => ({
        lease: `lease:${++sequence}`,
        profileId: "default" as const,
        state,
      })),
      revoke: vi.fn(async () => undefined),
      clearProfile: vi.fn(async () => true),
      release: vi.fn(async () => true),
      present: vi.fn(async () => true),
      hide: vi.fn(async () => true),
      navigate: vi.fn(async () => true),
      goBack: vi.fn(async () => true),
      goForward: vi.fn(async () => true),
      reload: vi.fn(async () => true),
      stop: vi.fn(async () => true),
      getState: vi.fn(async () => state),
      subscribe: vi.fn(() => () => {}),
      onOpenRequested: vi.fn(() => () => {}),
    };
    vi.stubGlobal("desktopRuntime", {
      hostKind: "electron",
      platform: "darwin",
      isPackaged: false,
      backendUrl: "",
    });
    vi.stubGlobal("desktopBrowser", bridge);
  localStorage.setItem("rag-demo-auth-session", JSON.stringify({token: "local-token", user: {id: 1, username: "fixture", role: "user"}}));

    const scopes: Array<{
      runtime: WorkbenchRuntime;
      coordinator: BrowserWorkbenchNativeCoordinator;
    }> = [];
    function Probe() {
      const runtime = useWorkbenchRuntime();
      const coordinator = useBrowserWorkbenchNativeCoordinator();
      useEffect(() => {
        scopes.push({ runtime, coordinator });
      }, [runtime, coordinator]);
      return null;
    }
    const tree = (sessionKey: number, showProbe = true) => (
      <StrictMode>
        <WorkbenchApplicationStateProvider sessionKey={sessionKey}>
          <BrowserWorkbenchNativeProvider>
            {showProbe ? <Probe /> : null}
          </BrowserWorkbenchNativeProvider>
        </WorkbenchApplicationStateProvider>
      </StrictMode>
    );
    const view = render(tree(1));
    const first = scopes.at(-1)!;
    const open = (scope: typeof first) => {
      act(() => {
        scope.runtime.registerSurface({
          id: "browser",
          kind: "browser",
          title: "Browser",
          nativeSurface: true,
          create: () => null,
        });
        scope.runtime.openSurface("browser", { instanceId: "tab" });
      });
      return scope.runtime.store.getState().instances.tab.occurrenceId;
    };
    const occurrence = open(first);
    await waitFor(() => expect(first.coordinator.getTarget(occurrence)).toMatchObject({
      status: "ready",
      reservation: { lease: "lease:1" },
    }));
    view.rerender(tree(1, false));
    view.rerender(tree(1));
    expect(scopes.at(-1)?.coordinator).toBe(first.coordinator);
    expect(bridge.acquire).toHaveBeenCalledTimes(1);
    expect(bridge.release).not.toHaveBeenCalled();

    view.rerender(tree(2));
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:1"));
    expect(bridge.release).toHaveBeenCalledTimes(1);
    const second = scopes.at(-1)!;
    expect(second.coordinator).not.toBe(first.coordinator);
    const secondOccurrence = open(second);
    await waitFor(() => expect(second.coordinator.getTarget(secondOccurrence)).toMatchObject({
      status: "ready",
      reservation: { lease: "lease:2" },
    }));
    view.unmount();
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:2"));
    expect(bridge.acquire).toHaveBeenCalledTimes(2);
    expect(bridge.release).toHaveBeenCalledTimes(2);
  });
});
