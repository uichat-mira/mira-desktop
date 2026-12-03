import type { BrowserTarget } from "./url";

export type BrowserLoadError = {
  readonly code?: number;
  readonly description?: string;
};

export type BrowserFrameState = {
  readonly target?: BrowserTarget;
  readonly address: "empty" | "requested" | "observed" | "unknown";
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error?: BrowserLoadError;
};

export type BrowserObservable<T> = {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
};

export interface BrowserFrame extends BrowserObservable<BrowserFrameState> {
  loadUrl(target: BrowserTarget): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  dispose(): Promise<void>;
}

export const emptyBrowserFrameState = (): BrowserFrameState => ({
  target: undefined,
  address: "empty",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: undefined,
});
