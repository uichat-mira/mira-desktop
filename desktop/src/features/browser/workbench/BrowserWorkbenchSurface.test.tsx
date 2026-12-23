// @vitest-environment jsdom
import "@/shared/i18n";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useEffect } from "react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkbenchApplicationStateProvider, useWorkbenchRuntime } from "@/app/workbench/react";
import { WorkbenchSurfaceHost } from "@/app/workbench/WorkbenchSurfaceHost";
import { WorkbenchHomeSurface } from "@/app/workbench/WorkbenchHomeSurface";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { createLocalWorkbenchRecovery } from "@/app/workbench/recovery";
import type { DesktopBrowserBridge, DesktopBrowserState } from "@/shared/platform/desktopBrowser";
import { BrowserWorkbenchNativeProvider } from "./BrowserWorkbenchNativeProvider";
import { BrowserWorkbenchRegistration, registerBrowserWorkbench } from "./BrowserWorkbenchSurface";

const blank: DesktopBrowserState = {
  url: null, title: "", loading: false, crashed: false,
  canGoBack: false, canGoForward: false,
};

function createNative() {
  let sequence = 0;
  const states = new Map<string, (state: DesktopBrowserState) => void>();
  const popups = new Map<string, (url: string) => void>();
  const bridge: DesktopBrowserBridge = {
    acquire: vi.fn(async () => ({ lease: `lease:${++sequence}`, profileId: "default", state: blank })),
    revoke: vi.fn(async () => undefined),
    plugins: vi.fn(async () => ({ plugins: [] })),
    clearProfile: vi.fn(async () => true),
    release: vi.fn(async () => true),
    present: vi.fn(async () => true),
    hide: vi.fn(async () => true),
    navigate: vi.fn(async () => true),
    goBack: vi.fn(async () => true),
    goForward: vi.fn(async () => true),
    reload: vi.fn(async () => true),
    stop: vi.fn(async () => true),
    getState: vi.fn(async () => blank),
    subscribe: vi.fn((lease, listener) => { states.set(lease, listener); return () => { states.delete(lease); }; }),
    onOpenRequested: vi.fn((lease, listener) => { popups.set(lease, listener); return () => { popups.delete(lease); }; }),
  };
  vi.stubGlobal("desktopRuntime", { hostKind: "electron", platform: "darwin", isPackaged: false, backendUrl: "" });
  vi.stubGlobal("desktopBrowser", bridge);
  localStorage.setItem("rag-demo-auth-session", JSON.stringify({token: "local-token", user: {id: 1, username: "fixture", role: "user"}}));
  return { bridge, states, popups };
}

afterEach(async () => {
  // Let the coordinator finish queued lease releases while the native bridge is still installed.
  await act(async () => { cleanup(); });
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Browser Workbench product integration", () => {
  it("exposes plugins on the toolbar and settings in the overflow menu", async () => {
    const { bridge, states } = createNative();
    let runtime!: WorkbenchRuntime;
    function Probe() {
      runtime = useWorkbenchRuntime();
      const location = useLocation();
      return <><output data-testid="route">{location.pathname}</output><WorkbenchSurfaceHost primary={<div>Chat</div>} /></>;
    }
    render(<MemoryRouter><WorkbenchApplicationStateProvider sessionKey={1}>
      <BrowserWorkbenchNativeProvider><BrowserWorkbenchRegistration /><Probe /></BrowserWorkbenchNativeProvider>
    </WorkbenchApplicationStateProvider></MemoryRouter>);
    act(() => runtime.openSurface("browser", { instanceId: "browser:overflow" }));
    await screen.findByRole("textbox", { name: "网址" });
    expect(screen.queryByRole("link", { name: "触界" })).not.toBeInTheDocument();
    const openPlugins = () => userEvent.click(screen.getByRole("button", { name: "触界插件" }));
    await openPlugins();
    expect(screen.getByRole("dialog")).toHaveTextContent("输入网址");
    await userEvent.keyboard("{Escape}");
    const page = { ...blank, url: "https://example.org/" };
    act(() => states.get("lease:1")?.({ ...page, loading: true }));
    await openPlugins();
    expect(screen.getByRole("dialog")).toHaveTextContent("页面加载中");
    expect(bridge.plugins).not.toHaveBeenCalled();
    act(() => states.get("lease:1")?.({ ...page, url: "https://example.org/redirected" }));
    await screen.findByText(/页面目录/);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menuitem", { name: "浏览器设置" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "更多浏览器操作" }));
    const settings = await screen.findByRole("menuitem", { name: "浏览器设置" });
    await userEvent.click(settings);
    expect(screen.getByTestId("route")).toHaveTextContent("/settings/browser");
  });

  it("opens from Start, navigates, projects metadata, routes foreground popup, retains on thread switch and hides for an overlay", async () => {
    const { bridge, states, popups } = createNative();
    const openExternal = vi.fn(async () => undefined);
    vi.stubGlobal("desktopShell", { openExternal });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 400, y: 100, left: 400, top: 100, right: 800, bottom: 600, width: 400, height: 500,
    } as DOMRect);
    let runtime!: WorkbenchRuntime;
    function Probe() {
      const value = useWorkbenchRuntime();
      useEffect(() => { runtime = value; }, [value]);
      return <WorkbenchSurfaceHost primary={<div>Chat</div>} />;
    }
    const view = render(
      <StrictMode>
        <WorkbenchApplicationStateProvider sessionKey={1}>
          <BrowserWorkbenchNativeProvider>
            <BrowserWorkbenchRegistration />
            <Probe />
          </BrowserWorkbenchNativeProvider>
        </WorkbenchApplicationStateProvider>
      </StrictMode>,
    );
    act(() => runtime.setAuxiliaryVisible(true));
    fireEvent.click(screen.getByRole("button", { name: "打开 触界" }));
    const firstId = runtime.active()!.id;
    const firstSession = runtime.getActiveSessionId();
    const address = await screen.findByRole("textbox", { name: "网址" });
    fireEvent.change(address, { target: { value: "example.com" } });
    fireEvent.submit(address.closest("form")!);
    expect(bridge.navigate).toHaveBeenCalledWith("lease:1", "https://example.com/");
    act(() => states.get("lease:1")?.({ ...blank, url: "https://example.com/", title: "Example", canGoBack: true, canGoForward: true }));
    await waitFor(() => expect(runtime.active()).toMatchObject({ title: "Example", resourceAddress: "https://example.com/" }));
    await waitFor(() => expect(bridge.present).toHaveBeenCalledWith("lease:1", expect.any(Object)));
    fireEvent.click(screen.getByRole("button", { name: "后退" }));
    fireEvent.click(screen.getByRole("button", { name: "前进" }));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(bridge.goBack).toHaveBeenCalledWith("lease:1");
    expect(bridge.goForward).toHaveBeenCalledWith("lease:1");
    expect(bridge.reload).toHaveBeenCalledWith("lease:1");
    fireEvent.change(address, { target: { value: "javascript:alert(1)" } });
    fireEvent.submit(address.closest("form")!);
    expect(screen.getByText("请输入有效的 HTTP(S) 网址。")).toBeInTheDocument();
    expect(bridge.navigate).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(address, { key: "Escape" });
    expect(address).toHaveValue("example.com");
    fireEvent.focus(address);
    expect(address).toHaveValue("https://example.com/");
    expect(screen.queryByText("请输入有效的 HTTP(S) 网址。")).not.toBeInTheDocument();
    expect(address).toHaveAttribute("aria-invalid", "false");
    fireEvent.change(address, { target: { value: "discard.example" } });
    fireEvent.blur(address);
    expect(address).toHaveValue("example.com");
    expect(bridge.navigate).toHaveBeenCalledTimes(1);

    const overlay = document.createElement("div");
    overlay.setAttribute("data-native-surface-occluder", "");
    document.body.append(overlay);
    await waitFor(() => expect(bridge.hide).toHaveBeenCalledWith("lease:1"));
    const shown = vi.mocked(bridge.present).mock.calls.length;
    overlay.remove();
    await waitFor(() => expect(vi.mocked(bridge.present).mock.calls.length).toBeGreaterThan(shown));
    expect(bridge.release).not.toHaveBeenCalled();

    act(() => popups.get("lease:1")?.("https://example.org/new"));
    const popupId = runtime.active()!.id;
    expect(popupId).not.toBe(firstId);
    await waitFor(() => expect(bridge.navigate).toHaveBeenCalledWith("lease:2", "https://example.org/new"));
    const count = runtime.tabs().length;
    act(() => popups.get("lease:1")?.("https://example.org/background"));
    expect(runtime.tabs()).toHaveLength(count);
    act(() => runtime.focusSurface(firstId));
    act(() => runtime.activateSession("chat:other"));
    act(() => states.get("lease:1")?.({ ...blank, url: "https://example.com/updated", title: "Updated" }));
    expect(runtime.tabs(firstSession).find((tab) => tab.id === firstId)).toMatchObject({
      title: "Updated", resourceAddress: "https://example.com/updated",
    });
    expect(bridge.release).not.toHaveBeenCalled();
    act(() => runtime.activateSession(firstSession));
    expect(runtime.active()).toMatchObject({ id: firstId, title: "Updated" });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "网址" })).toHaveValue("example.com"));
    // The address abbreviation must never leak into navigation or external open.
    await userEvent.click(screen.getByRole("button", { name: "更多浏览器操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "在系统浏览器打开" }));
    expect(openExternal).toHaveBeenCalledWith("https://example.com/updated");
    expect(bridge.acquire).toHaveBeenCalledTimes(2);
    act(() => runtime.closeSurface(firstId));
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:1"));
    view.unmount();
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:2"));
  });


  it("retries a failed acquisition or destroyed carrier in the same tab and retries the actual failed URL", async () => {
    const { bridge, states } = createNative();
    vi.mocked(bridge.acquire).mockRejectedValueOnce(new Error("temporary backend outage"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let runtime!: WorkbenchRuntime;
    function Probe() {
      runtime = useWorkbenchRuntime();
      return <WorkbenchSurfaceHost primary={<div>Chat</div>} />;
    }
    const view = render(<WorkbenchApplicationStateProvider sessionKey={1}>
      <BrowserWorkbenchNativeProvider><BrowserWorkbenchRegistration /><Probe /></BrowserWorkbenchNativeProvider>
    </WorkbenchApplicationStateProvider>);
    act(() => runtime.openSurface("browser", { instanceId: "retry", payload: { initialUrl: "https://example.com/" } }));
    await screen.findByRole("button", { name: "重试" });
    const owner = runtime.store.getState().instances.retry.occurrenceId;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("textbox", { name: "网址" });
    await waitFor(() => expect(bridge.navigate).toHaveBeenCalledWith("lease:1", "https://example.com/"));
    act(() => states.get("lease:1")?.({ ...blank, url: "https://example.com/", title: "Old" }));
    act(() => states.get("lease:1")?.({ ...blank, url: "https://example.com/", title: "Old",
      error: { code: -105, description: "NAME_NOT_RESOLVED", url: "https://example.org/retry" } }));
    expect(screen.getByRole("textbox", { name: "网址" })).toHaveValue("example.org");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(bridge.navigate).toHaveBeenLastCalledWith("lease:1", "https://example.org/retry");
    act(() => states.get("lease:1")?.({ ...blank, url: "https://example.org/retry", title: "Recovered" }));
    act(() => states.get("lease:1")?.({ ...blank, crashed: true, error: { code: "destroyed", description: "Page destroyed" } }));
    const address = screen.getByRole("textbox", { name: "网址" });
    fireEvent.change(address, { target: { value: "javascript:alert(1)" } });
    fireEvent.submit(address.closest("form")!);
    expect(address).toHaveAttribute("aria-invalid", "true");
    expect(bridge.acquire).toHaveBeenCalledTimes(2);
    expect(bridge.navigate).toHaveBeenCalledTimes(2);
    fireEvent.change(address, { target: { value: "https://example.net/new" } });
    // A failed reacquisition must retain this new destination for the next retry.
    vi.mocked(bridge.acquire).mockRejectedValueOnce(new Error("temporary backend outage"));
    fireEvent.submit(address.closest("form")!);
    await waitFor(() => expect(bridge.acquire).toHaveBeenCalledTimes(3));
    expect(bridge.navigate).toHaveBeenCalledTimes(2);
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    await waitFor(() => expect(bridge.navigate).toHaveBeenCalledWith("lease:2", "https://example.net/new"));
    expect(runtime.store.getState().instances.retry.occurrenceId).toBe(owner);
    expect(runtime.tabs().filter((tab) => tab.kind === "browser")).toHaveLength(1);
    expect(bridge.acquire).toHaveBeenCalledTimes(4);
    expect(bridge.navigate).not.toHaveBeenCalledWith("lease:1", "https://example.net/new");
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:1"));
    view.unmount();
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:2"));
    consoleError.mockRestore();
  });

  it("closes browser tabs across threads only after confirmed profile clear", async () => {
    const { bridge } = createNative();
    let runtime!: WorkbenchRuntime;
    function Probe() {
      runtime = useWorkbenchRuntime();
      return <WorkbenchSurfaceHost primary={<div>Chat</div>} />;
    }
    render(<WorkbenchApplicationStateProvider sessionKey={1}>
      <BrowserWorkbenchNativeProvider><BrowserWorkbenchRegistration /><Probe /></BrowserWorkbenchNativeProvider>
    </WorkbenchApplicationStateProvider>);
    const first = runtime.getActiveSessionId();
    act(() => runtime.openSurface("browser", { instanceId: "browser:a" }));
    await screen.findByRole("textbox", { name: "网址" });
    act(() => {
      runtime.activateSession("chat:other");
      runtime.openSurface("browser", { instanceId: "browser:b" });
    });
    await screen.findByRole("textbox", { name: "网址" });
    vi.mocked(bridge.clearProfile).mockResolvedValueOnce(false);
    await userEvent.click(screen.getByRole("button", { name: "更多浏览器操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "清除浏览器数据" }));
    await waitFor(() => expect(bridge.clearProfile).toHaveBeenCalledTimes(1));
    expect(runtime.tabs(first).some((tab) => tab.kind === "browser")).toBe(true);
    expect(runtime.tabs().some((tab) => tab.kind === "browser")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "更多浏览器操作" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "清除浏览器数据" }));
    await waitFor(() => {
      expect(runtime.tabs(first).some((tab) => tab.kind === "browser")).toBe(false);
      expect(runtime.tabs().some((tab) => tab.kind === "browser")).toBe(false);
    });
    expect(runtime.getSurfaceDefinition("browser")).not.toBeNull();
  });


  it("resumes only the visible saved page once and keeps other pages dormant", async () => {
    const { bridge } = createNative();
    const recovery = createLocalWorkbenchRecovery(localStorage, "test", (id) => id.startsWith("chat:thread:"));
    const sessionId = "chat:thread:recovery";
    const seed = new WorkbenchRuntime(recovery);
    registerBrowserWorkbench(seed, true);
    seed.activateSession(sessionId);
    seed.openSurface("browser", { instanceId: "other", resourceAddress: "https://example.org/other" });
    seed.openSurface("browser", { instanceId: "saved", title: "Saved page", resourceAddress: "https://example.org/recovered" });
    seed.openSurface("browser", { instanceId: "closed", title: "Closed page" });
    seed.closeSurface("closed");
    seed.setAuxiliaryVisible(false);
    seed.dispose();
    let runtime!: WorkbenchRuntime;
    function Probe() {
      runtime = useWorkbenchRuntime();
      useEffect(() => { runtime.activateSession(sessionId); }, [runtime]);
      return <WorkbenchSurfaceHost primary={<div>Chat</div>} />;
    }
    const view = render(<WorkbenchApplicationStateProvider sessionKey={1} recovery={recovery}>
      <BrowserWorkbenchNativeProvider><BrowserWorkbenchRegistration /><Probe /></BrowserWorkbenchNativeProvider>
    </WorkbenchApplicationStateProvider>);
    await waitFor(() => expect(runtime.active()?.id).toBe("saved"));
    expect(runtime.tabs().some((tab) => tab.title === "Closed page")).toBe(false);
    expect(bridge.acquire).not.toHaveBeenCalled();
    act(() => runtime.setAuxiliaryVisible(true));
    await waitFor(() => expect(bridge.navigate).toHaveBeenCalledWith("lease:1", "https://example.org/recovered"));
    act(() => runtime.setAuxiliaryVisible(false));
    act(() => runtime.setAuxiliaryVisible(true));
    expect(bridge.acquire).toHaveBeenCalledTimes(1);
    expect(bridge.navigate).toHaveBeenCalledTimes(1);
    expect(runtime.store.getState().instances.other.dormant).toBe(true);
    act(() => runtime.focusSurface("other"));
    await waitFor(() => expect(bridge.navigate).toHaveBeenCalledWith("lease:2", "https://example.org/other"));
    view.unmount();
    await waitFor(() => expect(bridge.release).toHaveBeenCalledWith("lease:1"));
    expect(recovery.read(sessionId)?.tabs.some((tab) => tab.id === "saved")).toBe(true);
  });

  it("offers an explicit unavailable surface in Browser Preview without native acquisition", () => {
    const runtime = new WorkbenchRuntime();
    registerBrowserWorkbench(runtime, false);
    render(<WorkbenchHomeSurface runtime={runtime} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 触界" }));
    const state = runtime.store.getState();
    const instance = state.instances[state.auxiliaryGroup.activeSurfaceId!];
    expect(instance.nativeSurface).toBe(false);
    const definition = runtime.getSurfaceDefinition(instance.definitionId)!;
    render(definition.create({
      owner: { sessionId: state.activeSessionId, instanceId: instance.id, occurrenceId: instance.occurrenceId },
      instance, active: true, close: () => {}, focus: () => {},
    }));
    expect(screen.getByText("仅 Electron 桌面端支持触界。")).toBeInTheDocument();
  });
});
