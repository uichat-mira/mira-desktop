// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import SettingsLayoutFrame from "./SettingsLayoutFrame";

describe("SettingsLayoutFrame", () => {
  it("keeps fill mode by default and supports padded document flow", () => {
    const { rerender } = render(
      <SettingsLayoutFrame miniTitle="Settings" title="General">
        <div data-testid="page-content">Content</div>
      </SettingsLayoutFrame>,
    );

    const miniTitle = screen.getByText("Settings");
    expect(miniTitle.closest(".mira-window-chrome-region")).toBeNull();
    expect(
      miniTitle
        .closest(".shrink-0")
        ?.querySelector(".mira-window-chrome-region"),
    ).not.toBeNull();

    const contentLayer = screen.getByTestId("page-content").parentElement;
    const scrollLayer = contentLayer?.parentElement;
    const headerLayer = scrollLayer?.previousElementSibling;
    expect(headerLayer).toContainElement(miniTitle);
    for (const layer of [headerLayer, contentLayer]) {
      expect(layer).toHaveClass("w-full", "max-w-none", "px-5", "sm:px-6", "xl:px-8");
      expect(layer).not.toHaveClass("max-w-[1180px]");
    }
    expect(scrollLayer).toHaveClass("overflow-y-auto");
    expect(scrollLayer).not.toHaveClass("pb-6");
    expect(contentLayer).toHaveClass("h-full", "min-h-0", "pb-6");
    expect(contentLayer).not.toHaveClass("min-h-full");

    rerender(
      <SettingsLayoutFrame
        miniTitle="Settings"
        title="General"
        contentMode="flow"
      >
        <div data-testid="page-content">Content</div>
      </SettingsLayoutFrame>,
    );

    const flowContentLayer = screen.getByTestId("page-content").parentElement;
    expect(flowContentLayer).toHaveClass("min-h-full", "pb-6");
    expect(flowContentLayer).not.toHaveClass("h-full", "min-h-0");
  });
});
