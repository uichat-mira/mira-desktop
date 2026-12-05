import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  BrowserFrame,
  BrowserFrameState,
} from "@/features/browser/core/frame";
import type {
  BrowserPageFactory,
  BrowserPageOptions,
} from "@/features/browser/core/page";
import {
  browserAddressCheckpoint,
  type BrowserTabState,
} from "@/features/browser/core/persistence";
import type { BrowserPresentation } from "@/features/browser/core/presentation";
import {
  parseBrowserAddress,
  type BrowserTarget,
} from "@/features/browser/core/url";
import {
  goBackDesktopBrowser,
  goForwardDesktopBrowser,
  navigateDesktopBrowser,
  onDesktopBrowserOpenRequested,
  reloadDesktopBrowser,
  stopDesktopBrowser,
  subscribeDesktopBrowser,
  setDesktopBrowserControl,
  type DesktopBrowserReservation,
  type DesktopBrowserState,
} from "@/shared/platform/desktopBrowser";

type DesktopBrowserFramePlatform = {
  navigate: typeof navigateDesktopBrowser;
  goBack: typeof goBackDesktopBrowser;
  goForward: typeof goForwardDesktopBrowser;
  reload: typeof reloadDesktopBrowser;
  stop: typeof stopDesktopBrowser;
  subscribe: typeof subscribeDesktopBrowser;
  onOpenRequested: typeof onDesktopBrowserOpenRequested;
  setControl?: typeof setDesktopBrowserControl;
};

const defaultPlatform: DesktopBrowserFramePlatform = {
  navigate: navigateDesktopBrowser,
  goBack: goBackDesktopBrowser,
  goForward: goForwardDesktopBrowser,
  reload: reloadDesktopBrowser,
  stop: stopDesktopBrowser,
  subscribe: subscribeDesktopBrowser,
  onOpenRequested: onDesktopBrowserOpenRequested,
  setControl: setDesktopBrowserControl,
};

const errorDescription = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const targetFromUrl = (url: string | null): BrowserTarget | undefined => {
  if (!url) return undefined;
  const parsed = parseBrowserAddress(url);
  return parsed.ok ? parsed.target : undefined;
};

const frameStateFromNative = (
  state: DesktopBrowserState,
  fallbackTarget?: BrowserTarget,
): BrowserFrameState => {
  // Chromium getURL may still be the previous committed page after a
  // failed provisional navigation. Retry must target the failed URL,
  // not silently load that previous page.
  const failed = targetFromUrl(state.error?.url ?? null);
  const observed = targetFromUrl(state.url);
  const target = failed ?? observed ?? fallbackTarget;
  return {
    target,
    title: failed ? failed.title : state.title,
    address: failed ? "requested" : observed ? "observed" : target ? "requested" : "empty",
    loading: !state.crashed && state.loading,
    crashed: state.crashed,
    canGoBack: state.canGoBack,
    canGoForward: state.canGoForward,
    error: state.error,
    control: state.control,
  };
};

export class DesktopBrowserFrame implements BrowserFrame {
  private readonly store: StoreApi<BrowserFrameState>;
  private readonly unsubscribeState: () => void;
  private readonly unsubscribeOpenRequested: () => void;
  private disposed = false;
  private revision: number;
  private lastPersistedUrl: string | null;

  constructor(
    private readonly reservation: DesktopBrowserReservation,
    private readonly options: BrowserPageOptions,
    private readonly platform: DesktopBrowserFramePlatform = defaultPlatform,
  ) {
    this.revision = options.initial?.checkpoint?.revision ?? 0;
    this.lastPersistedUrl = options.initial?.checkpoint?.target.url ?? null;
    this.store = createStore<BrowserFrameState>()(() =>
      frameStateFromNative(reservation.state),
    );

    this.unsubscribeState = platform.subscribe(
      reservation.lease,
      (state) => this.acceptNativeState(state),
    );
    this.unsubscribeOpenRequested = platform.onOpenRequested(
      reservation.lease,
      options.openRequested,
    );
  }

  getSnapshot = () => this.store.getState();

  subscribe = (listener: () => void) => this.store.subscribe(listener);

  loadUrl(target: BrowserTarget) {
    if (this.disposed || this.store.getState().error?.code === "destroyed") return;

    const current = this.store.getState();
    this.store.setState(
      {
        ...current,
        target,
        title: current.title || target.title,
        address: "requested",
        loading: true,
        crashed: false,
        error: undefined,
      },
      true,
    );
    this.runCommand(() =>
      this.platform.navigate(this.reservation.lease, target.url),
    );
  }

  goBack() {
    this.runCommand(() => this.platform.goBack(this.reservation.lease));
  }

  goForward() {
    this.runCommand(() => this.platform.goForward(this.reservation.lease));
  }

  reload() {
    this.runCommand(() => this.platform.reload(this.reservation.lease));
  }

  stop() {
    this.runCommand(() => this.platform.stop(this.reservation.lease));
  }

  setControl(next:"ai"|"human") {
    if(this.disposed || !this.platform.setControl) return Promise.reject(new Error("Browser control unavailable"));
    return this.platform.setControl(this.reservation.lease,next);
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeState();
    this.unsubscribeOpenRequested();
  }

  private acceptNativeState(state: DesktopBrowserState) {
    if (this.disposed || this.store.getState().error?.code === "destroyed") return;

    const previous = this.store.getState();
    const next = frameStateFromNative(state, previous.target);
    this.store.setState(next, true);

    // Failed/crashed states are diagnostics, not successful checkpoints.
    if (state.error || state.crashed) return;
    const target = targetFromUrl(state.url);
    if (!target || target.url === this.lastPersistedUrl) return;

    this.lastPersistedUrl = target.url;
    this.revision += 1;
    this.options.persist(browserAddressCheckpoint(target, this.revision));
  }

  private runCommand(command: () => Promise<boolean>) {
    // A destroyed carrier is terminal. Only the occurrence coordinator can
    // replace its lease; no late command failure may erase this distinction.
    if (this.disposed || this.store.getState().error?.code === "destroyed") return;
    void command().catch((error) => {
      if (this.disposed || this.store.getState().error?.code === "destroyed") return;
      const current = this.store.getState();
      this.store.setState(
        {
          ...current,
          loading: false,
          error: {
            code: "native-command",
            description: errorDescription(error),
          },
        },
        true,
      );
    });
  }
}

export function createDesktopBrowserPageFactory({
  reservation,
  presentation,
  platform = defaultPlatform,
}: {
  reservation: DesktopBrowserReservation;
  presentation: BrowserPresentation;
  platform?: DesktopBrowserFramePlatform;
}): BrowserPageFactory {
  return (options) => ({
    frame: new DesktopBrowserFrame(reservation, options, platform),
    presentation,
  });
}
