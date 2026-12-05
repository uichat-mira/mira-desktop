// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WindowChromeRegion } from "./WindowChromeRegion";

describe("WindowChromeRegion", () => {
  it("uses the surface chrome class by default", () => {
    const { container } = render(<WindowChromeRegion className="w-full" />);
    const region = container.firstElementChild;

    expect(region).toHaveClass("mira-window-drag-region");
    expect(region).toHaveClass("mira-window-chrome-region");
    expect(region).not.toHaveClass("mira-window-global-chrome-region");
  });

  it("uses the global chrome class for the App-level Windows drag band", () => {
    const { container } = render(<WindowChromeRegion variant="global" />);
    const region = container.firstElementChild;

    expect(region).toHaveClass("mira-window-drag-region");
    expect(region).toHaveClass("mira-window-global-chrome-region");
    expect(region).not.toHaveClass("mira-window-chrome-region");
  });
});
