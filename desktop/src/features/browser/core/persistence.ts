import type { BrowserTarget } from "./url";

export type BrowserCheckpoint = {
  readonly revision: number;
  readonly target: BrowserTarget;
};

export type BrowserTabState = {
  readonly checkpoint?: BrowserCheckpoint;
};

export const currentBrowserTarget = (
  state: BrowserTabState | undefined,
): BrowserTarget | undefined => state?.checkpoint?.target;

export const browserAddressCheckpoint = (
  target: BrowserTarget,
  revision: number,
): BrowserTabState => ({
  checkpoint: {
    revision,
    target,
  },
});
