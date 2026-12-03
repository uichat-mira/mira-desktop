// @vitest-environment jsdom
import "@/shared/i18n";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkbenchRuntime } from "./runtime";
import { WorkbenchRuntimeProvider } from "./react";
import { WorkbenchTabStrip } from "./WorkbenchTabStrip";

function renderStrip(runtime: WorkbenchRuntime) {
  return render(
    <WorkbenchRuntimeProvider runtime={runtime}>
      <WorkbenchTabStrip />
    </WorkbenchRuntimeProvider>,
  );
}

function registerHome(runtime: WorkbenchRuntime) {
  runtime.registerSurface({
    id: "workbench-home",
    kind: "workbench-home",
    title: "开始",
    closable: false,
    keepAlive: true,
    create: () => null,
  });
  runtime.openSurface("workbench-home", {
    instanceId: "workbench-home:root",
  });
}

describe("WorkbenchTabStrip", () => {
  it("keeps Start pinned and switches between open surface instances", () => {
    const runtime = new WorkbenchRuntime();
    registerHome(runtime);
    runtime.registerSurface({
      id: "file",
      kind: "file",
      title: ({ instanceId }) => instanceId,
      create: () => null,
    });
    runtime.openSurface("file", {
      instanceId: "README.md",
      title: "README.md",
    });
    runtime.openSurface("file", {
      instanceId: "CHANGELOG.md",
      title: "CHANGELOG.md",
    });

    renderStrip(runtime);

    const tablist = screen.getByRole("tablist");
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "开始",
      "README.md",
      "CHANGELOG.md",
    ]);
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");
    expect(
      screen.queryByRole("button", { name: /关闭 开始|close 开始/i }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "README.md" }));
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "README.md",
    );
  });

  it("uses plus as the stable route back to Start", () => {
    const runtime = new WorkbenchRuntime();
    registerHome(runtime);
    runtime.registerSurface({
      id: "git",
      kind: "git",
      title: "Git",
      create: () => null,
    });
    runtime.openSurface("git", { instanceId: "git:root" });

    renderStrip(runtime);
    fireEvent.click(
      screen.getByRole("button", {
        name: /新建工作面向|new workspace surface/i,
      }),
    );

    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "workbench-home:root",
    );
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  });

  it("closes a normal tab without closing the Workbench", () => {
    const runtime = new WorkbenchRuntime();
    registerHome(runtime);
    runtime.registerSurface({
      id: "browser",
      kind: "browser",
      title: "Example",
      create: () => null,
    });
    runtime.openSurface("browser", { instanceId: "browser:example" });

    renderStrip(runtime);
    fireEvent.click(
      screen.getByRole("button", {
        name: /关闭 Example|close Example/i,
      }),
    );

    expect(runtime.store.getState().instances["browser:example"]).toBeUndefined();
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "workbench-home:root",
    );
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  });
});
