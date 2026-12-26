export type BrowserViewportBounds = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export interface BrowserPresentation {
  /**
   * Present the live page at renderer-reported bounds. Presentation owns only
   * placement/visibility; it never owns the browser occurrence lifetime.
   */
  present(bounds: BrowserViewportBounds): void;
  hide(): void;
  dispose(): void;
}
