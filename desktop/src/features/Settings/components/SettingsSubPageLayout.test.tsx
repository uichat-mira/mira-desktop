// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import SettingsSubPageLayout from "./SettingsSubPageLayout";

describe("SettingsSubPageLayout", () => {
  it("renders the same header and body shell as the main settings layout", () => {
    const { container } = render(
      <SettingsSubPageLayout
        miniTitle="Settings"
        title="Notifications"
        description="Second-level workspace"
        slot={<button type="button">Action</button>}
      >
        <div>Body content</div>
      </SettingsSubPageLayout>,
    );

    expect(container.querySelector(".mira-window-chrome-region")).toBeInTheDocument();
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(screen.getByText("Notifications")).toBeInTheDocument();
    expect(screen.getByText("Second-level workspace")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Action" })).toBeInTheDocument();
    expect(screen.getByText("Body content")).toBeInTheDocument();
    expect(container.firstChild).toHaveClass("mx-auto");
    expect(container.firstChild).toHaveClass("flex");
    expect(container.firstChild).toHaveClass("overflow-hidden");
    expect(container.querySelector(".stable-scrollbar")).toBeInTheDocument();
  });
});
