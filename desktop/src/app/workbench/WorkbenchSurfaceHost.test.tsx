// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  let notifyResize: (() => void) | undefined;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 1200, height: 600, top: 0, left: 0, right: 1200, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    });
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { notifyResize = callback; }
      observe() {}
      disconnect() { notifyResize = undefined; }
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses the same width constraint for window resize and pointer/keyboard sizing without rewriting the stored width", () => {
    const runtime = new WorkbenchRuntime();
    runtime.setAuxiliaryVisible(true);
    runtime.setAuxiliaryWidth(800);
    const view = renderHost(runtime);
    const host = view.container.querySelector("[data-workbench-layout]")!;
    const aside = screen.getByRole("complementary");
    expect(aside.style.width).toBe("800px");
    let width = 500;
    Object.defineProperty(host, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width }),
    });
    act(() => notifyResize?.());
    expect(aside.style.width).toBe("248px");
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(800);
    width = 1200;
    act(() => notifyResize?.());
    expect(aside.style.width).toBe("800px");
  });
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

  it("maximizes only the workbench region, retains chat and tabs, and restores the previous split width", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "demo", kind: "demo", title: "Demo", keepAlive: true,
      create: () => <div>Demo surface</div>,
    });
    runtime.openSurface("demo", { instanceId: "demo:one" });
    runtime.setAuxiliaryWidth(480);
    const view = renderHost(runtime);
    const host = view.container.querySelector("[data-workbench-layout]")!;
    const chat = screen.getByText("Primary chat");
    const surface = screen.getByText("Demo surface");
    const aside = screen.getByRole("complementary");
    const originalWidth = aside.style.width;
    expect(chat).toBeVisible();
    expect(originalWidth).toContain("480px");

    fireEvent.click(screen.getByRole("button", { name: /最大化工作台|maximize workspace/i }));
    expect(host).toHaveAttribute("data-workbench-layout", "maximized");
    expect(aside.style.width).toBe("100%");
    expect(chat).not.toBeVisible();
    expect(screen.getByText("Primary chat")).toBe(chat);
    expect(screen.getByText("Demo surface")).toBe(surface);
    expect(surface).toBeVisible();
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(480);
    expect(screen.getByRole("button", { name: /还原工作台|restore workspace/i })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: /还原工作台|restore workspace/i }));
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");
    expect(aside.style.width).toBe(originalWidth);
    expect(chat).toBeVisible();
    expect(screen.getByText("Demo surface")).toBe(surface);
    expect(screen.getByRole("separator")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /最大化工作台|maximize workspace/i }));
    fireEvent.click(screen.getByRole("button", { name: /隐藏辅助工作区|hide auxiliary workspace/i }));
    expect(host).toHaveAttribute("data-workbench-layout", "single");
    expect(chat).toBeVisible();
    act(() => runtime.setAuxiliaryVisible(true));
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");

    fireEvent.click(screen.getByRole("button", { name: /最大化工作台|maximize workspace/i }));
    act(() => {
      runtime.activateSession("chat:other");
      runtime.openSurface("demo", { instanceId: "demo:other" });
    });
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");
    expect(chat).toBeVisible();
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

  it("preserves minimum pane widths when space permits and balances a narrow workspace", () => {
    expect(clampAuxiliaryWidth(900, 1200)).toBe(876);
    expect(clampAuxiliaryWidth(200, 1200)).toBe(320);
    expect(clampAuxiliaryWidth(320, 500)).toBe(248);
  });

  it("drags beyond half width, snaps only after the threshold, and restores the last legal width", () => {
    const runtime = new WorkbenchRuntime();
    runtime.setAuxiliaryVisible(true);
    const view = renderHost(runtime);
    const host = view.container.querySelector("[data-workbench-layout]")!;
    Object.defineProperty(host, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 1000, right: 1000, left: 0 }),
    });
    const pointer = (target: EventTarget, type: string, clientX: number) =>
      fireEvent(target, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    const separator = screen.getByRole("separator");
    const line = separator.querySelector("span")!;
    expect(line).toHaveClass("w-px", "bg-border");
    expect(separator).toHaveAttribute("data-resizing", "false");
    pointer(separator, "pointerdown", 578);
    expect(separator).toHaveAttribute("data-resizing", "true");
    expect(line).toHaveClass("w-px", "bg-text-tertiary");
    pointer(window, "pointermove", 400);
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(598);
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");

    pointer(window, "pointermove", 322);
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(676);
    pointer(window, "pointermove", 300);
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(676);

    pointer(window, "pointermove", 298);
    expect(host).toHaveAttribute("data-workbench-layout", "maximized");
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
    expect(separator).toHaveAttribute("data-resizing", "false");
    pointer(window, "pointermove", 800);
    pointer(window, "pointerup", 800);
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(676);

    fireEvent.click(screen.getByRole("button", { name: /还原工作台|restore workspace/i }));
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");
    expect(screen.getByText("Primary chat")).toBeVisible();
    expect(screen.getByRole("complementary").style.width).toContain("676px");
  });

  it("ends the resize gesture on pointer cancellation", () => {
    const runtime = new WorkbenchRuntime();
    runtime.setAuxiliaryVisible(true);
    const view = renderHost(runtime);
    const host = view.container.querySelector("[data-workbench-layout]")!;
    Object.defineProperty(host, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 1000, right: 1000, left: 0 }),
    });
    const pointer = (target: EventTarget, type: string, clientX: number) =>
      fireEvent(target, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    pointer(screen.getByRole("separator"), "pointerdown", 578);
    pointer(window, "pointermove", 500);
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(498);
    pointer(window, "pointercancel", 500);
    pointer(window, "pointermove", 200);
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(498);
    expect(host).toHaveAttribute("data-workbench-layout", "split-right");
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
      runtime.setAuxiliaryWidth(670);
    });
    fireEvent.keyDown(screen.getByRole("separator"), { key: "ArrowLeft" });
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(676);
  });
});
