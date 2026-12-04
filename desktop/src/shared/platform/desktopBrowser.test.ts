import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireDesktopBrowser,
  getDesktopBrowserState,
  goBackDesktopBrowser,
  goForwardDesktopBrowser,
  isDesktopBrowserAvailable,
  navigateDesktopBrowser,
  onDesktopBrowserOpenRequested,
  presentDesktopBrowser,
  hideDesktopBrowser,
  releaseDesktopBrowser,
  reloadDesktopBrowser,
  stopDesktopBrowser,
  subscribeDesktopBrowser,
  type DesktopBrowserState,
} from "./desktopBrowser";

const state: DesktopBrowserState = {
  url: "https://example.com/",
  title: "Example",
  loading: false,
  canGoBack: true,
  canGoForward: false,
  crashed: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("desktopBrowser platform adapter", () => {
  it("fails explicitly in Browser Preview instead of faking a native target", async () => {
    vi.stubGlobal("window", undefined);

    expect(isDesktopBrowserAvailable()).toBe(false);
    expect(() => acquireDesktopBrowser()).toThrow(
      "Mira 内置浏览器仅支持 Electron 桌面端",
    );
  });

  it("fails explicitly when Electron runtime lacks its named browser bridge", async () => {
    vi.stubGlobal("window", {
      desktopRuntime: {
        hostKind: "electron",
        platform: "darwin",
        isPackaged: false,
        backendUrl: "http://127.0.0.1:8888",
      },
    });

    expect(isDesktopBrowserAvailable()).toBe(false);
    expect(() => acquireDesktopBrowser()).toThrow(
      "Electron Browser native bridge 不可用",
    );
  });

  it("routes only through the capability-specific desktopBrowser bridge", async () => {
    const unsubscribeState = vi.fn();
    const unsubscribeOpen = vi.fn();
    const bridge = {
      acquire: vi.fn(async () => ({
        lease: "lease-a",
        profileId: "default" as const,
        state,
      })),
      revoke: vi.fn(async () => undefined),
      clearProfile: vi.fn(async () => true),
      release: vi.fn(async () => true),
      navigate: vi.fn(async () => true),
      goBack: vi.fn(async () => true),
      goForward: vi.fn(async () => false),
      reload: vi.fn(async () => true),
      stop: vi.fn(async () => true),
      present: vi.fn(async () => true),
      hide: vi.fn(async () => true),
      getState: vi.fn(async () => state),
      subscribe: vi.fn(() => unsubscribeState),
      onOpenRequested: vi.fn(() => unsubscribeOpen),
    };

    vi.stubGlobal("window", {
      desktopRuntime: {
        hostKind: "electron",
        platform: "darwin",
        isPackaged: false,
        backendUrl: "http://127.0.0.1:8888",
      },
      desktopBrowser: bridge,
    });

    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({token: "local-token", user: {username: "fixture", role: "user"}}) });
    expect(isDesktopBrowserAvailable()).toBe(true);
    await expect(acquireDesktopBrowser()).resolves.toEqual({
      lease: "lease-a",
      profileId: "default",
      state,
    });
    expect(bridge.acquire).toHaveBeenCalledWith("local-token");
    await navigateDesktopBrowser("lease-a", "https://example.com/");
    await goBackDesktopBrowser("lease-a");
    await goForwardDesktopBrowser("lease-a");
    await reloadDesktopBrowser("lease-a");
    await stopDesktopBrowser("lease-a");
    expect(bridge.stop).toHaveBeenCalledWith("lease-a");
    await presentDesktopBrowser("lease-a", {
      x: 10,
      y: 20,
      width: 640,
      height: 480,
    });
    await hideDesktopBrowser("lease-a");
    await expect(getDesktopBrowserState("lease-a")).resolves.toEqual(state);

    const stateListener = vi.fn();
    const openListener = vi.fn();
    expect(subscribeDesktopBrowser("lease-a", stateListener)).toBe(
      unsubscribeState,
    );
    expect(onDesktopBrowserOpenRequested("lease-a", openListener)).toBe(
      unsubscribeOpen,
    );
    await releaseDesktopBrowser("lease-a");

    expect(bridge.navigate).toHaveBeenCalledWith(
      "lease-a",
      "https://example.com/",
    );
    expect(bridge.present).toHaveBeenCalledWith("lease-a", {
      x: 10,
      y: 20,
      width: 640,
      height: 480,
    });
    expect(bridge.hide).toHaveBeenCalledWith("lease-a");
    expect(bridge.subscribe).toHaveBeenCalledWith("lease-a", stateListener);
    expect(bridge.onOpenRequested).toHaveBeenCalledWith(
      "lease-a",
      openListener,
    );
    expect(bridge.release).toHaveBeenCalledWith("lease-a");
  });
});
