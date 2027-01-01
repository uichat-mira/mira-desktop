import { describe, expect, it, vi } from "vitest";
import type { BrowserPageOptions } from "@/features/browser/core/page";
import type { BrowserPresentation } from "@/features/browser/core/presentation";
import type { BrowserTarget } from "@/features/browser/core/url";
import type {
  DesktopBrowserReservation,
  DesktopBrowserState,
} from "@/shared/platform/desktopBrowser";
import {
  createDesktopBrowserPageFactory,
  DesktopBrowserFrame,
} from "./DesktopBrowserPage";

const initialState: DesktopBrowserState = {
  url: null,
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  crashed: false,
};

const reservation: DesktopBrowserReservation = {
  lease: "lease:a",
  profileId: "default",
  state: initialState,
};

const target: BrowserTarget = {
  kind: "https",
  url: "https://example.com/",
  title: "example.com",
};

const createPlatform = () => {
  let stateListener: ((state: DesktopBrowserState) => void) | null = null;
  let openListener: ((url: string) => void) | null = null;
  const unsubscribeState = vi.fn();
  const unsubscribeOpen = vi.fn();

  return {
    platform: {
      navigate: vi.fn(async () => true),
      goBack: vi.fn(async () => true),
      goForward: vi.fn(async () => true),
      reload: vi.fn(async () => true),
      stop: vi.fn(async () => true),
      subscribe: vi.fn((_lease: string, listener: (state: DesktopBrowserState) => void) => {
        stateListener = listener;
        return unsubscribeState;
      }),
      onOpenRequested: vi.fn((_lease: string, listener: (url: string) => void) => {
        openListener = listener;
        return unsubscribeOpen;
      }),
    },
    emitState: (state: DesktopBrowserState) => stateListener?.(state),
    emitOpenRequested: (url: string) => openListener?.(url),
    unsubscribeState,
    unsubscribeOpen,
  };
};

const pageOptions = () => {
  const saves: unknown[] = [];
  const opens: string[] = [];
  const options: BrowserPageOptions = {
    persist: (state) => saves.push(state),
    openRequested: (url) => opens.push(url),
  };
  return { options, saves, opens };
};

const presentation: BrowserPresentation = {
  present: vi.fn(),
  hide: vi.fn(),
  dispose: vi.fn(),
};

describe("DesktopBrowserPage", () => {
  it("projects native state, persists observed URLs, and forwards popup requests", async () => {
    const native = createPlatform();
    const binding = pageOptions();
    const page = createDesktopBrowserPageFactory({
      reservation,
      presentation,
      platform: native.platform,
    })(binding.options);

    expect(page.frame.getSnapshot()).toMatchObject({
      title: "",
      address: "empty",
      loading: false,
      crashed: false,
    });

    page.frame.loadUrl(target);
    expect(native.platform.navigate).toHaveBeenCalledWith(
      "lease:a",
      "https://example.com/",
    );
    expect(page.frame.getSnapshot()).toMatchObject({
      target,
      address: "requested",
      loading: true,
      crashed: false,
    });

    native.emitState({
      url: "https://example.com/",
      title: "Example",
      loading: false,
      canGoBack: true,
      canGoForward: false,
      crashed: false,
    });

    expect(page.frame.getSnapshot()).toMatchObject({
      target,
      title: "Example",
      address: "observed",
      loading: false,
      crashed: false,
      canGoBack: true,
    });
    expect(binding.saves).toEqual([
      {
        checkpoint: {
          revision: 1,
          target,
        },
      },
    ]);

    native.emitState({
      url: "https://example.com/",
      title: "Example Updated",
      loading: false,
      canGoBack: true,
      canGoForward: true,
      crashed: false,
    });
    expect(binding.saves).toHaveLength(1);

    native.emitOpenRequested("https://example.org/new");
    expect(binding.opens).toEqual(["https://example.org/new"]);

    await page.frame.dispose();
    expect(native.unsubscribeState).toHaveBeenCalledTimes(1);
    expect(native.unsubscribeOpen).toHaveBeenCalledTimes(1);
  });

  it("projects native crash/load errors without exposing native objects", () => {
    const native = createPlatform();
    const binding = pageOptions();
    const frame = new DesktopBrowserFrame(
      reservation,
      binding.options,
      native.platform,
    );

    native.emitState({
      url: "https://example.com/",
      title: "Example",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      crashed: true,
      error: {
        code: "renderer-gone",
        description: "Browser renderer stopped",
      },
    });

    expect(frame.getSnapshot()).toMatchObject({
      title: "Example",
      address: "observed",
      crashed: true,
      error: {
        code: "renderer-gone",
        description: "Browser renderer stopped",
      },
    });
  });

  it("keeps a validated failed destination distinct from the previous committed page", () => {
    const native = createPlatform();
    const binding = pageOptions();
    const frame = new DesktopBrowserFrame(reservation, binding.options, native.platform);
    native.emitState({ ...initialState, url: "https://example.com/", title: "Old page" });
    frame.loadUrl({ kind: "https", url: "https://example.org/failed", title: "example.org" });
    native.emitState({ ...initialState, url: "https://example.com/", title: "Old page",
      error: { code: -105, description: "NAME_NOT_RESOLVED", url: "https://example.org/failed" } });
    expect(frame.getSnapshot()).toMatchObject({ target: { url: "https://example.org/failed" }, address: "requested", loading: false });
    expect(binding.saves).toHaveLength(1);
    native.emitState({ ...initialState, url: "https://example.org/failed", title: "Recovered" });
    expect(frame.getSnapshot()).toMatchObject({ address: "observed", error: undefined });
    expect(binding.saves).toHaveLength(2);
  });

  it("never overwrites terminal destruction with a late command error or state", async () => {
    const native = createPlatform();
    const binding = pageOptions();
    const frame = new DesktopBrowserFrame(reservation, binding.options, native.platform);
    let reject!: (error: Error) => void;
    native.platform.navigate.mockImplementationOnce(() => new Promise<boolean>((_, fail) => { reject = fail; }));
    frame.loadUrl(target);
    native.emitState({ ...initialState, crashed: true, error: { code: "destroyed", description: "Page destroyed" } });
    reject(new Error("Invalid browser lease"));
    await Promise.resolve();
    frame.loadUrl(target);
    frame.reload();
    native.emitState({ ...initialState, url: "https://example.com/" });
    expect(frame.getSnapshot()).toMatchObject({ crashed: true, error: { code: "destroyed" } });
    expect(native.platform.navigate).toHaveBeenCalledTimes(1);
    expect(native.platform.reload).not.toHaveBeenCalled();
    expect(binding.saves).toHaveLength(0);
  });

  it("keeps native lease ownership outside BrowserFrame disposal", async () => {
    const native = createPlatform();
    const binding = pageOptions();
    const frame = new DesktopBrowserFrame(
      reservation,
      binding.options,
      native.platform,
    );

    await frame.dispose();

    expect(native.unsubscribeState).toHaveBeenCalledTimes(1);
    expect(native.unsubscribeOpen).toHaveBeenCalledTimes(1);
    expect(Object.keys(native.platform)).not.toContain("release");
  });

  it("projects rejected native commands into frame error state", async () => {
    const native = createPlatform();
    native.platform.navigate.mockRejectedValueOnce(new Error("lease expired"));
    const binding = pageOptions();
    const frame = new DesktopBrowserFrame(
      reservation,
      binding.options,
      native.platform,
    );

    frame.loadUrl(target);
    await Promise.resolve();
    await Promise.resolve();

    expect(frame.getSnapshot().error).toEqual({
      code: "native-command",
      description: "lease expired",
    });
    expect(frame.getSnapshot().loading).toBe(false);
  });
});
