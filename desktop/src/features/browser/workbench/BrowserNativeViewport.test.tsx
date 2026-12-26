// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserPresentation } from "@/features/browser/core/presentation";
import {
  BrowserNativeViewport,
  browserViewportBoundsFromRect,
} from "./BrowserNativeViewport";

let resizeCallback: (() => void) | null = null;

class FakeResizeObserver {
  constructor(callback: () => void) {
    resizeCallback = callback;
  }

  observe() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  resizeCallback = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BrowserNativeViewport", () => {
  it("rounds renderer viewport coordinates into native content bounds", () => {
    expect(
      browserViewportBoundsFromRect({
        left: 420.4,
        top: 68.6,
        width: 511.7,
        height: 640.2,
      } as DOMRect),
    ).toEqual({
      x: 420,
      y: 69,
      width: 512,
      height: 640,
    });

    expect(
      browserViewportBoundsFromRect({
        left: -1,
        top: 0,
        width: 100,
        height: 100,
      } as DOMRect),
    ).toBeNull();
  });

  it("presents current bounds, follows ResizeObserver, and hides on unmount", () => {
    let rect = {
      left: 400,
      top: 70,
      width: 500,
      height: 600,
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => rect as DOMRect,
    );

    const presentation: BrowserPresentation = {
      present: vi.fn(),
      hide: vi.fn(),
      dispose: vi.fn(),
    };

    const view = render(
      <BrowserNativeViewport presentation={presentation} />,
    );

    expect(presentation.present).toHaveBeenCalledWith({
      x: 400,
      y: 70,
      width: 500,
      height: 600,
    });

    rect = {
      left: 360,
      top: 70,
      width: 540,
      height: 600,
    };
    resizeCallback?.();

    expect(presentation.present).toHaveBeenLastCalledWith({
      x: 360,
      y: 70,
      width: 540,
      height: 600,
    });

    view.unmount();
    expect(presentation.hide).toHaveBeenCalled();
    expect(presentation.dispose).not.toHaveBeenCalled();
  });
});
