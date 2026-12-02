// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UChatThreadHeader } from "../UChatThreadHeader";

describe("UChatThreadHeader", () => {
  it("renders title in the platform-aware thread header region", () => {
    render(<UChatThreadHeader title="Thread A" />);
    const title = screen.getByText("Thread A");
    expect(title).toBeInTheDocument();
    expect(title.closest(".mira-window-workspace-header-region")).not.toBeNull();
  });

  it("truncates long title", () => {
    render(
      <UChatThreadHeader title="A very long thread title that should be truncated" />,
    );
    const title = screen.getByText(
      "A very long thread title that should be truncated",
    );
    expect(title).toHaveClass("truncate");
  });
});
