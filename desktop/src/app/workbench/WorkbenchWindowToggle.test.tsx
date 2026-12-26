// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@/shared/i18n";
import { WorkbenchRuntime } from "./runtime";
import { WorkbenchRuntimeProvider } from "./react";
import { WorkbenchWindowToggle } from "./WorkbenchWindowToggle";

function renderToggle(runtime: WorkbenchRuntime) {
  return render(
    <WorkbenchRuntimeProvider runtime={runtime}>
      <WorkbenchWindowToggle />
    </WorkbenchRuntimeProvider>,
  );
}

describe("WorkbenchWindowToggle", () => {
  it("renders only while the auxiliary workbench is collapsed", () => {
    const runtime = new WorkbenchRuntime();
    renderToggle(runtime);

    const button = screen.getByRole("button", {
      name: /显示辅助工作区|show auxiliary workspace/i,
    });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).not.toHaveClass("fixed");

    fireEvent.click(button);
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
    expect(
      screen.queryByRole("button", {
        name: /显示辅助工作区|show auxiliary workspace/i,
      }),
    ).not.toBeInTheDocument();
  });

  it("stays out of the chat header while the auxiliary workbench is visible", () => {
    const runtime = new WorkbenchRuntime();
    runtime.setAuxiliaryVisible(true);

    renderToggle(runtime);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
