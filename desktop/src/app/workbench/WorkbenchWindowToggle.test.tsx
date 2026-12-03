// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { WorkbenchRuntime } from "./runtime";
import { WorkbenchRuntimeProvider } from "./react";
import { WorkbenchWindowToggle } from "./WorkbenchWindowToggle";

function renderToggle(runtime: WorkbenchRuntime, route = "/chat") {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <WorkbenchRuntimeProvider runtime={runtime}>
        <WorkbenchWindowToggle />
      </WorkbenchRuntimeProvider>
    </MemoryRouter>,
  );
}

describe("WorkbenchWindowToggle", () => {
  it("opens an empty auxiliary workbench even without a surface instance", () => {
    const runtime = new WorkbenchRuntime();
    renderToggle(runtime);
    const button = screen.getByRole("button");

    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
    expect(button).toHaveAttribute("aria-pressed", "true");
  });

  it("hides and restores the auxiliary group without closing the instance", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: "Demo",
      create: () => null,
    });
    runtime.openSurface("demo", { instanceId: "demo:one" });

    renderToggle(runtime);
    const button = screen.getByRole("button");
    expect(button).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(button);
    expect(runtime.store.getState().auxiliaryVisible).toBe(false);
    expect(runtime.store.getState().instances["demo:one"]).toBeDefined();
    expect(button).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(button);
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
    expect(button).toHaveAttribute("aria-pressed", "true");
  });

  it("does not render on non-chat routes", () => {
    renderToggle(new WorkbenchRuntime(), "/settings/general");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
