import { createStore, type StoreApi } from "zustand/vanilla";
import { describe, expect, it, vi } from "vitest";
import {
  BrowserController,
  type BrowserControllerBinding,
} from "./controller";
import {
  emptyBrowserFrameState,
  type BrowserFrame,
  type BrowserFrameState,
} from "./frame";
import type { BrowserPageOptions } from "./page";
import {
  browserAddressCheckpoint,
  type BrowserTabState,
} from "./persistence";
import type {
  BrowserPresentation,
  BrowserViewportBounds,
} from "./presentation";
import type { BrowserTarget } from "./url";

class FakeFrame implements BrowserFrame {
  private readonly store: StoreApi<BrowserFrameState> = createStore(() =>
    emptyBrowserFrameState(),
  );

  readonly loads: BrowserTarget[] = [];
  backCalls = 0;
  forwardCalls = 0;
  reloadCalls = 0;
  stopCalls = 0;
  disposeCalls = 0;

  getSnapshot = () => this.store.getState();

  subscribe = (listener: () => void) => this.store.subscribe(listener);

  publish(state: BrowserFrameState) {
    this.store.setState(state, true);
  }

  loadUrl(target: BrowserTarget) {
    this.loads.push(target);
  }

  goBack() {
    this.backCalls += 1;
  }

  goForward() {
    this.forwardCalls += 1;
  }

  reload() {
    this.reloadCalls += 1;
  }

  stop() {
    this.stopCalls += 1;
  }

  async dispose() {
    this.disposeCalls += 1;
  }
}

class FakePresentation implements BrowserPresentation {
  readonly presentations: BrowserViewportBounds[] = [];
  hideCalls = 0;
  disposeCalls = 0;

  present(bounds: BrowserViewportBounds) {
    this.presentations.push(bounds);
  }

  hide() {
    this.hideCalls += 1;
  }

  dispose() {
    this.disposeCalls += 1;
  }
}

const target = (url: string): BrowserTarget => ({
  kind: url.startsWith("https:") ? "https" : "http",
  url,
  title: new URL(url).hostname,
});

const createBinding = () => {
  const saves: BrowserTabState[] = [];
  const opens: string[] = [];
  const binding: BrowserControllerBinding = {
    save: (state) => saves.push(state),
    openRequested: (url) => opens.push(url),
  };
  return { binding, saves, opens };
};

const createHarness = (options?: {
  initial?: BrowserTabState;
  applicationOrigin?: string;
}) => {
  const frame = new FakeFrame();
  const presentation = new FakePresentation();
  const abort = new AbortController();
  const first = createBinding();
  let pageOptions: BrowserPageOptions | undefined;

  const controller = new BrowserController({
    occurrenceId: "surface-occurrence:17",
    signal: abort.signal,
    applicationOrigin: options?.applicationOrigin,
    initial: options?.initial,
    binding: first.binding,
    createPage: (createdOptions) => {
      pageOptions = createdOptions;
      return { frame, presentation };
    },
  });

  return {
    controller,
    frame,
    presentation,
    abort,
    first,
    pageOptions: () => {
      if (!pageOptions) throw new Error("Browser page was not created");
      return pageOptions;
    },
  };
};

describe("BrowserController", () => {
  it("keeps a saved checkpoint dormant until explicit restore", () => {
    const saved = browserAddressCheckpoint(target("https://example.com/"), 7);
    const { controller, frame } = createHarness({ initial: saved });

    expect(controller.occurrenceId).toBe("surface-occurrence:17");
    expect(controller.getSnapshot().restoreTarget).toEqual(
      target("https://example.com/"),
    );
    expect(frame.loads).toEqual([]);

    controller.start();
    expect(frame.loads).toEqual([]);

    controller.restore();
    expect(frame.loads).toEqual([target("https://example.com/")]);
  });

  it("consumes initial navigation once and validates before touching the frame", () => {
    const { controller, frame } = createHarness({
      applicationOrigin: "https://mira.local",
    });

    controller.start("example.com");
    controller.start("https://ignored.example");
    expect(frame.loads).toEqual([target("https://example.com/")]);

    controller.loadUrl("file:///tmp/demo");
    expect(frame.loads).toHaveLength(1);
    expect(controller.getSnapshot().addressFailure).toBe("protocol");

    controller.loadUrl("https://mira.local/settings");
    expect(frame.loads).toHaveLength(1);
    expect(controller.getSnapshot().addressFailure).toBe("application-origin");
  });

  it("projects frame state without exposing the carrier", () => {
    const { controller, frame } = createHarness();
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);

    controller.loadUrl("https://example.com");
    frame.publish({
      target: target("https://example.com/"),
      title: "Example",
      address: "observed",
      loading: false,
      crashed: false,
      canGoBack: true,
      canGoForward: false,
      error: undefined,
    });

    expect(controller.getSnapshot()).toMatchObject({
      frame: {
        target: target("https://example.com/"),
        address: "observed",
        loading: false,
        canGoBack: true,
      },
      restoreTarget: undefined,
      addressFailure: undefined,
    });
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  it("separates presentation visibility from controller disposal", async () => {
    const saved = browserAddressCheckpoint(target("https://example.com/"), 3);
    const { controller, frame, presentation, first } = createHarness({
      initial: saved,
    });

    controller.present({ x: 10, y: 20, width: 640, height: 480 });
    expect(presentation.presentations).toEqual([
      { x: 10, y: 20, width: 640, height: 480 },
    ]);
    expect(first.saves).toEqual([saved]);

    controller.hide();
    expect(presentation.hideCalls).toBe(1);
    expect(frame.disposeCalls).toBe(0);

    await controller.dispose();
    expect(frame.disposeCalls).toBe(1);
    expect(presentation.disposeCalls).toBe(1);
  });

  it("rebinds both checkpoint writes and source-tab open requests", () => {
    const { controller, pageOptions, first } = createHarness();
    const second = createBinding();

    const existing = browserAddressCheckpoint(
      target("https://before-migration.example/"),
      10,
    );
    pageOptions().persist(existing);
    first.saves.length = 0;

    controller.rebind(second.binding);
    const checkpoint = browserAddressCheckpoint(
      target("https://example.com/next"),
      11,
    );
    pageOptions().persist(checkpoint);
    pageOptions().openRequested("example.org/path");

    expect(first.saves).toEqual([]);
    expect(first.opens).toEqual([]);
    expect(second.saves).toEqual([existing, checkpoint]);
    expect(second.opens).toEqual(["https://example.org/path"]);
  });

  it("rejects invalid source-tab open requests before they reach the binding", () => {
    const { controller, pageOptions, first } = createHarness();

    pageOptions().openRequested("file:///tmp/demo");

    expect(first.opens).toEqual([]);
    expect(controller.getSnapshot().addressFailure).toBe("protocol");
  });

  it("delegates navigation commands and uses restore instead of reload when dormant", () => {
    const saved = browserAddressCheckpoint(target("https://saved.example/"), 1);
    const dormant = createHarness({ initial: saved });

    dormant.controller.reload();
    expect(dormant.frame.loads).toEqual([target("https://saved.example/")]);
    expect(dormant.frame.reloadCalls).toBe(0);

    const live = createHarness();
    live.frame.publish({
      target: target("https://live.example/"),
      title: "Example",
      address: "observed",
      loading: false,
      crashed: false,
      canGoBack: true,
      canGoForward: true,
      error: undefined,
    });
    live.controller.goBack();
    live.controller.goForward();
    live.controller.reload();
    live.controller.stop();

    expect(live.frame.backCalls).toBe(1);
    expect(live.frame.forwardCalls).toBe(1);
    expect(live.frame.reloadCalls).toBe(1);
    expect(live.frame.stopCalls).toBe(1);
  });

  it("disposes on occurrence abort and makes disposal idempotent", async () => {
    const { controller, frame, presentation, abort, pageOptions, first } =
      createHarness();

    abort.abort();
    await controller.dispose();
    await controller.dispose();

    expect(frame.disposeCalls).toBe(1);
    expect(presentation.disposeCalls).toBe(1);

    const second = createBinding();
    pageOptions().persist(
      browserAddressCheckpoint(target("https://late.example/"), 9),
    );
    pageOptions().openRequested("https://late.example");
    controller.loadUrl("https://ignored.example");
    controller.present({ x: 0, y: 0, width: 100, height: 100 });
    controller.hide();
    controller.rebind(second.binding);

    expect(first.saves).toEqual([]);
    expect(first.opens).toEqual([]);
    expect(second.saves).toEqual([]);
    expect(frame.loads).toEqual([]);
    expect(presentation.presentations).toEqual([]);
    expect(presentation.hideCalls).toBe(0);
  });
});
