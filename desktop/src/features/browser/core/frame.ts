import type { BrowserTarget } from "./url";

export type BrowserLoadError = {
  readonly code?: number | string;
  readonly description?: string;
};

export type BrowserFrameState = {
  readonly target?: BrowserTarget;
  readonly title: string;
  readonly address: "empty" | "requested" | "observed" | "unknown";
  readonly loading: boolean;
  readonly crashed: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error?: BrowserLoadError;
  readonly control?: "ai" | "human" | "handoff";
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
  stop(): void;
  setControl?(next:"ai"|"human"):Promise<boolean>;
  dispose(): Promise<void>;
}

export const emptyBrowserFrameState = (): BrowserFrameState => ({
  target: undefined,
  title: "",
  address: "empty",
  loading: false,
  crashed: false,
  canGoBack: false,
  canGoForward: false,
  error: undefined,
});
