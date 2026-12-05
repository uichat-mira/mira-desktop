import { createStore, type StoreApi } from "zustand/vanilla";
import type { BrowserFrameState, BrowserObservable } from "./frame";
import type { BrowserPage, BrowserPageFactory } from "./page";
import type { BrowserViewportBounds } from "./presentation";
import {
  currentBrowserTarget,
  type BrowserTabState,
} from "./persistence";
import {
  parseBrowserAddress,
  type BrowserAddressFailure,
  type BrowserTarget,
} from "./url";

// Rebindable Session-facing callbacks. This is not a native/security bridge.
export type BrowserControllerBinding = {
  save(state: BrowserTabState): void;
  openRequested(url: string): void;
};

export type BrowserControllerState = {
  readonly frame: BrowserFrameState;
  readonly restoreTarget?: BrowserTarget;
  readonly addressFailure?: BrowserAddressFailure;
  readonly addressRevision: number;
};

export type BrowserControllerOptions = {
  readonly occurrenceId: string;
  readonly signal: AbortSignal;
  readonly applicationOrigin?: string;
  readonly initial?: BrowserTabState;
  readonly binding: BrowserControllerBinding;
  readonly createPage: BrowserPageFactory;
};

export class BrowserController
  implements BrowserObservable<BrowserControllerState>
{
  private readonly page: BrowserPage;
  private readonly store: StoreApi<BrowserControllerState>;
  private readonly unsubscribeFrame: () => void;
  private binding: BrowserControllerBinding;
  private checkpoint?: BrowserTabState;
  private started = false;
  private disposed = false;
  private disposal?: Promise<void>;
  private readonly abort = () => {
    void this.dispose();
  };

  readonly occurrenceId: string;

  constructor(private readonly options: BrowserControllerOptions) {
    this.occurrenceId = options.occurrenceId;
    this.binding = options.binding;
    this.checkpoint = options.initial;
    this.page = options.createPage({
      initial: options.initial,
      persist: (state) => {
        if (this.disposed) return;
        this.checkpoint = state;
        this.binding.save(state);
      },
      openRequested: (value) => {
        if (this.disposed) return;
        const result = parseBrowserAddress(value, options.applicationOrigin);
        if (!result.ok) {
          this.addressFailed(result.reason);
          return;
        }
        this.binding.openRequested(result.target.url);
      },
    });

    this.store = createStore<BrowserControllerState>()(() => ({
      frame: this.page.frame.getSnapshot(),
      restoreTarget: currentBrowserTarget(this.checkpoint),
      addressFailure: undefined,
      addressRevision: 0,
    }));

    this.unsubscribeFrame = this.page.frame.subscribe(() => {
      if (this.disposed) return;
      const current = this.store.getState();
      const frame = this.page.frame.getSnapshot();
      const changed = frame.target?.url !== current.frame.target?.url;
      this.store.setState({
        frame,
        restoreTarget:
          frame.target === undefined
            ? currentBrowserTarget(this.checkpoint)
            : undefined,
        addressFailure: changed ? undefined : current.addressFailure,
        addressRevision: current.addressRevision + Number(changed),
      });
    });

    options.signal.addEventListener("abort", this.abort, { once: true });
  }

  getSnapshot = () => this.store.getState();

  subscribe = (listener: () => void) => this.store.subscribe(listener);

  present(bounds: BrowserViewportBounds) {
    if (this.disposed) return;
    this.publishSaved();
    this.page.presentation.present(bounds);
  }

  hide() {
    if (this.disposed) return;
    this.page.presentation.hide();
  }

  start(initialUrl?: string) {
    if (this.started || this.disposed) return;
    this.started = true;
    if (initialUrl !== undefined) {
      this.loadUrl(initialUrl);
    }
  }

  restore() {
    const target = this.store.getState().restoreTarget;
    if (target) {
      this.loadUrl(target.url);
    }
  }

  loadUrl(value: string) {
    if (this.disposed) return;
    const result = parseBrowserAddress(value, this.options.applicationOrigin);
    if (!result.ok) {
      this.addressFailed(result.reason);
      return;
    }
    this.command(() => {
      this.page.frame.loadUrl(result.target);
    });
  }

  goBack() {
    this.command(() => {
      this.page.frame.goBack();
    });
  }

  goForward() {
    this.command(() => {
      this.page.frame.goForward();
    });
  }

  reload() {
    if (this.store.getState().restoreTarget) {
      this.restore();
      return;
    }
    this.command(() => {
      this.page.frame.reload();
    });
  }

  setControl(next:"ai"|"human") {
    if(this.disposed || !this.page.frame.setControl) return Promise.reject(new Error("Browser control unavailable"));
    return this.page.frame.setControl(next);
  }

  rebind(binding: BrowserControllerBinding) {
    if (this.disposed) return;
    this.binding = binding;
    this.publishSaved();
  }

  stop() {
    this.command(() => this.page.frame.stop());
  }

  dispose(): Promise<void> {
    if (this.disposal) {
      return this.disposal;
    }

    this.disposed = true;
    this.options.signal.removeEventListener("abort", this.abort);
    this.unsubscribeFrame();
    this.page.presentation.dispose();
    this.disposal = this.page.frame.dispose();
    return this.disposal;
  }

  private publishSaved() {
    if (this.checkpoint) {
      this.binding.save(this.checkpoint);
    }
  }

  private addressFailed(reason: BrowserAddressFailure) {
    this.store.setState({
      ...this.store.getState(),
      addressFailure: reason,
    });
  }

  private command(run: () => void) {
    if (this.disposed) return;
    const current = this.store.getState();
    this.store.setState({
      ...current,
      addressFailure: undefined,
      addressRevision: current.addressRevision + 1,
    });
    run();
  }
}
