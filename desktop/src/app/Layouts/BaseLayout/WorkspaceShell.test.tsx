// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceShell } from "./WorkspaceShell";

describe("WorkspaceShell", () => {
  it("renders the supplied context and primary content without a router or settings provider", () => {
    render(
      <WorkspaceShell
        sidebarContent={<button>Context action</button>}
        mainContent={<button>Primary action</button>}
      />,
    );

    const sidebar = screen.getByRole("complementary");
    const main = screen.getByRole("main");
    expect(within(sidebar).getByRole("button", { name: "Context action" })).toBeInTheDocument();
    expect(within(main).getByRole("button", { name: "Primary action" })).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("keeps the chat divider on the shell across a route remount without primary content", () => {
    const chat = <WorkspaceShell sidebarContent={<span>Threads</span>} mainContent={null} />;
    const { rerender } = render(chat);
    rerender(null);
    rerender(chat);
    expect(screen.getByRole("main")).toHaveClass("border-l", "border-border/70");
  });

  it("keeps the layout default and the existing custom surface presentation distinct", () => {
    const { rerender } = render(
      <WorkspaceShell sidebarContent={null} mainContent={<span>Content</span>} />,
    );
    expect(screen.getByRole("main")).toHaveClass("bg-surface-primary");
    rerender(
      <WorkspaceShell
        sidebarContent={null}
        mainContent={<span>Content</span>}
        shellClassName="bg-surface-secondary"
        contentClassName="px-3"
      />,
    );
    expect(screen.getByRole("main")).toHaveClass("bg-surface-secondary");
    expect(screen.getByRole("main")).not.toHaveClass("bg-surface-primary");
    expect(screen.getByText("Content").parentElement).toHaveClass("px-3");
  });
});
