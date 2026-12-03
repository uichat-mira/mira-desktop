// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkbenchRuntime } from "./runtime";
import { WorkbenchRuntimeProvider } from "./react";
import {
  clampAuxiliaryWidth,
  WorkbenchSurfaceHost,
} from "./WorkbenchSurfaceHost";

const renderHost = (runtime: WorkbenchRuntime) =>
  render(
    <WorkbenchRuntimeProvider runtime={runtime}>
      <WorkbenchSurfaceHost primary={<div>Primary chat</div>} />
    </WorkbenchRuntimeProvider>,
  );

describe("WorkbenchSurfaceHost", () => {
  it("keeps the normal workspace single until an auxiliary surface opens", () => {
    const runtime = new WorkbenchRuntime();
    const view = renderHost(runtime);

    expect(screen.getByText("Primary chat")).toBeInTheDocument();
    expect(
      view.container.querySelector("[data-workbench-layout='single']"),
    ).not.toBeNull();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("opens an empty auxiliary workbench before any provider surface exists", () => {
    const runtime = new WorkbenchRuntime();
    act(() => runtime.setAuxiliaryVisible(true));
    const view = renderHost(runtime);

    expect(
      view.container.querySelector("[data-workbench-layout='split-right']"),
    ).not.toBeNull();
    expect(screen.getByText(/没有打开的辅助内容/)).toBeVisible();
  });

  it("shows only the active surface while retaining keep-alive instances for future tab switching", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "alpha",
      kind: "demo",
      title: "Alpha",
      keepAlive: true,
      create: () => <div>Alpha surface</div>,
    });
    runtime.registerSurface({
      id: "beta",
      kind: "demo",
      title: "Beta",
      create: () => <div>Beta surface</div>,
    });
    runtime.openSurface("alpha", { instanceId: "alpha:one" });
    runtime.openSurface("beta", { instanceId: "beta:one" });

    const view = renderHost(runtime);
    expect(
      view.container.querySelector("[data-workbench-layout='split-right']"),
    ).not.toBeNull();
    expect(screen.getByText("Beta surface")).toBeVisible();

    const alpha = view.container.querySelector(
      "[data-workbench-surface-id='alpha:one']",
    );
    expect(alpha).not.toBeNull();
    expect(alpha).toHaveAttribute("hidden");

    act(() => {
      runtime.focusSurface("alpha:one");
    });
    expect(screen.getByText("Alpha surface")).toBeVisible();
    expect(
      view.container.querySelector("[data-workbench-surface-id='beta:one']"),
    ).toBeNull();
  });

  it("updates the provider owner when a Welcome session migrates to a real thread", () => {
    const runtime = new WorkbenchRuntime();
    const owners: string[] = [];
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: "Demo",
      keepAlive: true,
      create: ({ owner }) => {
        owners.push(
          `${owner.sessionId}/${owner.instanceId}/${owner.occurrenceId}`,
        );
        return <div>Owned surface</div>;
      },
    });
    runtime.activateSession("chat:welcome", { discardCurrent: true });
    runtime.openSurface("demo", { instanceId: "demo:one" });

    renderHost(runtime);
    expect(owners.at(-1)).toBe(
      "chat:welcome/demo:one/surface-occurrence:1",
    );

    act(() => {
      runtime.activateSession("chat:thread:new", { migrateCurrent: true });
    });

    expect(owners.at(-1)).toBe(
      "chat:thread:new/demo:one/surface-occurrence:1",
    );
    expect(screen.getByText("Owned surface")).toBeVisible();
  });

  it("collapses from the panel chrome without closing a keep-alive surface", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: "Demo",
      keepAlive: true,
      create: () => <div>Demo surface</div>,
    });
    runtime.openSurface("demo", { instanceId: "demo:one" });

    const view = renderHost(runtime);
    const collapse = screen.getByRole("button", {
      name: /隐藏辅助工作区|hide auxiliary workspace/i,
    });
    expect(collapse).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(collapse);

    expect(
      view.container.querySelector("[data-workbench-layout='single']"),
    ).not.toBeNull();
    expect(
      view.container.querySelector("[data-workbench-auxiliary='hidden']"),
    ).not.toBeNull();
    expect(
      view.container.querySelector("[data-workbench-surface-id='demo:one']"),
    ).not.toBeNull();
    expect(runtime.store.getState().instances["demo:one"]).toBeDefined();
  });

  it("closes the active surface and falls back to the previous instance", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: ({ instanceId }) => instanceId,
      create: ({ instance }) => <div>{instance.id} content</div>,
    });
    runtime.openSurface("demo", { instanceId: "demo:first" });
    runtime.openSurface("demo", { instanceId: "demo:second" });

    renderHost(runtime);
    fireEvent.click(
      screen.getByRole("button", { name: /demo:second/i }),
    );

    expect(screen.getByText("demo:first content")).toBeVisible();
    expect(runtime.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "demo:first",
    );
  });

  it("clamps the split width to half of the available workbench", () => {
    expect(clampAuxiliaryWidth(900, 1200)).toBe(600);
    expect(clampAuxiliaryWidth(200, 1200)).toBe(320);
    expect(clampAuxiliaryWidth(320, 500)).toBe(250);
  });

  it("updates the auxiliary width from the keyboard separator without exceeding layout bounds", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: "Demo",
      create: () => <div>Demo surface</div>,
    });
    runtime.openSurface("demo", { instanceId: "demo:one" });

    const view = renderHost(runtime);
    const container = view.container.querySelector(
      "[data-workbench-layout='split-right']",
    );
    expect(container).not.toBeNull();
    Object.defineProperty(container, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        width: 1000,
        height: 600,
        top: 0,
        left: 0,
        right: 1000,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(444);

    act(() => {
      runtime.setAuxiliaryWidth(490);
    });
    fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(500);
  });
});
