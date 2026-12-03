import type { BrowserFrame } from "./frame";
import type { BrowserTabState } from "./persistence";
import type { BrowserPresentation } from "./presentation";

export type BrowserPageOptions = {
  readonly initial?: BrowserTabState;
  readonly persist: (state: BrowserTabState) => void;
  readonly openRequested: (url: string) => void;
};

export type BrowserPage = {
  readonly frame: BrowserFrame;
  readonly presentation: BrowserPresentation;
};

export type BrowserPageFactory = (options: BrowserPageOptions) => BrowserPage;
