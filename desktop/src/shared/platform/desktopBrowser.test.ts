import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireDesktopBrowser,
  getDesktopBrowserState,
  goBackDesktopBrowser,
  goForwardDesktopBrowser,
  isDesktopBrowserAvailable,
  navigateDesktopBrowser,
  onDesktopBrowserOpenRequested,
  releaseDesktopBrowser,
  reloadDesktopBrowser,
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
    await expect(acquireDesktopBrowser()).rejects.toThrow(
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
    await expect(acquireDesktopBrowser()).rejects.toThrow(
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
      release: vi.fn(async () => true),
      navigate: vi.fn(async () => true),
      goBack: vi.fn(async () => true),
      goForward: vi.fn(async () => false),
      reload: vi.fn(async () => true),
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

    expect(isDesktopBrowserAvailable()).toBe(true);
    await expect(acquireDesktopBrowser()).resolves.toEqual({
      lease: "lease-a",
      profileId: "default",
      state,
    });
    await navigateDesktopBrowser("lease-a", "https://example.com/");
    await goBackDesktopBrowser("lease-a");
    await goForwardDesktopBrowser("lease-a");
    await reloadDesktopBrowser("lease-a");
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
    expect(bridge.subscribe).toHaveBeenCalledWith("lease-a", stateListener);
    expect(bridge.onOpenRequested).toHaveBeenCalledWith(
      "lease-a",
      openListener,
    );
    expect(bridge.release).toHaveBeenCalledWith("lease-a");
  });
});
