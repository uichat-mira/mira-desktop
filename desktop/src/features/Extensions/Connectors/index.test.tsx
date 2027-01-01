// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WenshuPage from "./components/wenshu/WenshuPage";
import AtlasPage from "./components/AtlasPage";
import McpSettings from "./index";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { resolveGithubMirrorUrl } from "@/shared/github";

const draft = vi.hoisted(()=>({
  isThreadBusy:vi.fn(()=>false), enterWelcomeState:vi.fn(), setComposerText:vi.fn(),
  getState:()=>({composer:{text:"Draft"}}),
}));
vi.mock("@/features/chat/core/runtime",()=>({useChatRuntime:()=>draft,useChatThreadDraftState:()=>draft}));

const startOAuth = vi.fn();
const updateOAuth = vi.fn();
const openBrowser = vi.fn();
vi.mock("@/shared/platform/desktopRuntime", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/platform/desktopRuntime")>(),
  openExternalUrl: (url: string) => openBrowser(url),
}));
const getExternalMcpServersMock = vi.fn();
const importExternalMcpServersMock = vi.fn();
const connectExternalMcpServerMock = vi.fn();
const discoverExternalMcpServerMock = vi.fn();
const deleteExternalMcpServerMock = vi.fn();
const getExternalMcpServerConfigSchemaMock = vi.fn();
const getExternalMcpServerConfigMock = vi.fn();
const updateExternalMcpServerConfigMock = vi.fn();
const updateExternalMcpAccessMock = vi.fn();
const modalConfirmMock = vi.fn();
const modalShowMock = vi.fn();
const modalCloseMock = vi.fn();
const messageSuccessMock = vi.fn();
const messageErrorMock = vi.fn();
const actionLabels: Record<string, string> = { "app.connectors.agentAccess": "允许 Agent 使用", "app.connectors.discovered": "已发现" };
const enabledMock = vi.fn();
const tMock = (key: string) => actionLabels[key] ?? key;

const auth = vi.hoisted(() => ({ token: "local-test", user: { id: 7 } }));
vi.mock("@/app/providers/AuthProvider", () => ({
  useAuth: () => ({ session: auth, isCheckingSession: false }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: tMock,
  }),
}));

vi.mock("@/shared/api/tools", () => ({
  startMcpOAuth: (...args: unknown[]) => startOAuth(...args),
  updateMcpOAuth: (...args: unknown[]) => updateOAuth(...args),
  getExternalMcpServers: (...args: unknown[]) => getExternalMcpServersMock(...args),
  importExternalMcpServers: (...args: unknown[]) => importExternalMcpServersMock(...args),
  connectExternalMcpServer: (...args: unknown[]) => connectExternalMcpServerMock(...args),
  discoverExternalMcpServer: (...args: unknown[]) => discoverExternalMcpServerMock(...args),
  deleteExternalMcpServer: (...args: unknown[]) => deleteExternalMcpServerMock(...args),
  getExternalMcpServerConfigSchema: (...args: unknown[]) => getExternalMcpServerConfigSchemaMock(...args),
  getExternalMcpServerConfig: (...args: unknown[]) => getExternalMcpServerConfigMock(...args),
  updateExternalMcpServerConfig: (...args: unknown[]) => updateExternalMcpServerConfigMock(...args),
  updateExternalMcpEnabled: (...args: unknown[]) => enabledMock(...args),
  updateExternalMcpAccess: (...args: unknown[]) => updateExternalMcpAccessMock(...args),
}));

vi.mock("@/shared/ui/Modal", async (original) => ({
  ...await original<typeof import("@/shared/ui/Modal")>(),
  Modal: {
    confirm: (...args: unknown[]) => modalConfirmMock(...args),
    show: (...args: unknown[]) => modalShowMock(...args),
    close: (...args: unknown[]) => modalCloseMock(...args),
  },
}));

vi.mock("@/shared/ui/Message", () => ({
  message: {
    success: (...args: unknown[]) => messageSuccessMock(...args),
    error: (...args: unknown[]) => messageErrorMock(...args),
  },
}));


const ws = vi.hoisted(() => ({ getWenshuAgent: vi.fn(), setWenshuAgent: vi.fn(), checkWenshuAgent: vi.fn(), installWenshu:vi.fn() }));
vi.mock("@/shared/api/wenshu", () => ws);

const atlas = vi.hoisted(() => ({ getAtlasAgent: vi.fn(), setAtlasAgent: vi.fn(), checkAtlasAgent: vi.fn() }));
vi.mock("@/shared/api/atlas", () => atlas);

function renderPage() {
  return render(<MemoryRouter initialEntries={["/extensions/connectors"]}><Routes>
    <Route path="/extensions/connectors" element={<McpSettings/>}/>
    <Route path="/extensions/connectors/wenshu/:format?" element={<WenshuPage/>}/>
    <Route path="/extensions/connectors/atlas" element={<AtlasPage/>}/>
    <Route path="/atlas" element={<div>Atlas workbench</div>}/>
    <Route path="/chat" element={<div>Chat destination</div>}/>
  </Routes></MemoryRouter>);
}

const installedServer = {
  id: "remote-docs", source: "registry" as const, displayName: "Remote Docs",
  description: "Third-party docs MCP", transport: { kind: "streamable-http" as const, url: "https://remote.example/mcp" },
  status: "connected" as const, enabled: true, agentEnabled: false,
  createdAt: "2026-06-25T00:00:00.000Z", updatedAt: "2026-06-25T00:00:00.000Z", discoveredTools: [],
};

describe("Connectors", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    modalConfirmMock.mockImplementation(async (options: { onConfirm: () => Promise<void> | void }) => {
      await options.onConfirm();
    });
    modalShowMock.mockReturnValue("modal_1");
    getExternalMcpServerConfigSchemaMock.mockResolvedValue({
      fields: [
        { key: "endpointUrl", label: "Endpoint URL", type: "url", required: true },
        { key: "bearerToken", label: "Bearer Token", type: "password", required: false, secret: true },
        { key: "customHeadersJson", label: "Custom Headers JSON", type: "json", required: false },
        { key: "timeoutMs", label: "Timeout (ms)", type: "number", required: true },
      ],
      completeness: "known-partial",
      sources: ["manual"],
      notes: [],
    });
    getExternalMcpServerConfigMock.mockResolvedValue({
      endpointUrl: "https://remote.example/mcp",
      authType: "none",
      timeoutMs: 30000,
      customHeadersJson: "",
      hasBearerToken: false,
    });
    updateExternalMcpServerConfigMock.mockResolvedValue({
      endpointUrl: "https://remote.example/mcp",
      authType: "bearer",
      timeoutMs: 45000,
      customHeadersJson: '{\n  "X-Org-Id": "demo"\n}',
      hasBearerToken: true,
    });

    ws.getWenshuAgent.mockResolvedValue({state:"python",agentEnabled:false});
    atlas.getAtlasAgent.mockResolvedValue({ state: "ready", agentEnabled: false });
    getExternalMcpServersMock.mockResolvedValue([]);
  });

  afterEach(() => {
    delete window.cloudServices;
    auth.token = "local-test";
    auth.user.id = 7;
  });

  it("replaces a broken cloud icon with a placeholder and retries on catalog reload", async () => {
    const user = userEvent.setup();
    let notify = () => {};
    let revision = 0;
    const brand = vi.fn().mockResolvedValueOnce("data:image/png;base64,YmFk")
      .mockResolvedValue("data:image/png;base64,b2s=");
    window.cloudServices = {
      status: async () => ({ phase: "ready", conflicts: 0, apps: [{
        appId: "app-docs", name: "Cloud Docs", origin: "https://docs.example", iconKey: String(revision),
        services: [{ key: "one", serviceId: "docs", name: "Docs", enabled: false,
          allowAgent: false, state: "idle", scopes: [], tools: [] }],
      }] }),
      subscribe(listener) { notify = listener; return () => {}; },
      refresh: async () => { revision++; notify(); },
      change: vi.fn(), brand,
    };
    renderPage();
    const row = await screen.findByRole("button", { name: /Cloud Docs/ });
    await waitFor(() => expect(row.querySelector("img")).not.toBeNull());
    fireEvent.error(row.querySelector("img")!);
    expect(row.querySelector("img")).toBeNull();
    await user.click(screen.getByRole("button", { name: "app.connectors.refresh" }));
    await waitFor(() => expect(row.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,b2s="));
    expect(brand).toHaveBeenCalledTimes(2);
    expect(window.cloudServices.change).not.toHaveBeenCalled();
  });

  it("shares the grid and detail shell but isolates same-name manual and Mira ID services", async () => {
    const user = userEvent.setup();
    getExternalMcpServersMock.mockResolvedValue([{ ...installedServer, agentEnabled: true }]);
    let notify = () => {};
    const service = { key: installedServer.id, serviceId: "docs", name: "Remote Docs", enabled: false,
      allowAgent: false, state: "idle", scopes: ["docs.read"], tools: [] as string[] };
    const change = vi.fn(async (_token, _key, action) => {
      service.enabled = action !== "disable";
      service.allowAgent = action === "allow";
      service.state = service.enabled ? "ready" : "idle";
      service.tools = service.enabled ? ["search_docs", "open_file"] : [];
      notify();
    });
    window.cloudServices = {
      status: vi.fn().mockImplementation(async () => ({ phase: "ready", conflicts: 0,
        apps: [{ appId: "app-docs", name: "Remote Docs", origin: "https://remote.example", services: [{ ...service }] }] })),
      subscribe(listener) { notify = listener; return () => {}; },
      change, refresh: vi.fn(), brand: vi.fn(),
    };
    renderPage();
    const mine = await screen.findByRole("button", { name: "settings.mcp.installed.title" });
    await user.click(mine);
    const cloud = await screen.findByRole("button", { name: /app.connectors.cloud.source/ });
    const manual = screen.getByRole("button", { name: /Third-party docs MCP/ });
    expect(cloud.closest(".grid")).toContainElement(manual);
    expect(screen.getAllByRole("heading", { name: "Remote Docs" })).toHaveLength(2);
    await user.click(cloud);
    expect(screen.getByText(/docs.read/)).toBeVisible();
    expect(screen.getByText("app.connectors.detail.connection")).toBeVisible();
    expect(screen.queryByText("settings.mcp.installed.remove")).toBeNull();
    expect(screen.queryByText("settings.mcp.installed.configure")).toBeNull();
    expect(change).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "app.connectors.enable" }));
    expect(change).toHaveBeenCalledWith("local-test", installedServer.id, "enable");
    expect(await screen.findByText("search_docs")).toBeInTheDocument();
    const search = screen.getByRole("searchbox");
    await user.type(search, "open");
    expect(screen.queryByText("search_docs")).toBeNull();
    expect(screen.getByText("open_file")).toBeVisible();
    await user.clear(search);
    const agent = screen.getByRole("switch", { name: /Remote Docs/ });
    expect(agent).not.toBeChecked();
    await user.click(agent);
    expect(change).toHaveBeenCalledWith("local-test", installedServer.id, "allow");
    await user.click(screen.getByRole("button", { name: "app.connectors.disable" }));
    expect(screen.queryByText("search_docs")).toBeNull();
    expect(enabledMock).not.toHaveBeenCalled();
    expect(discoverExternalMcpServerMock).not.toHaveBeenCalled();
    expect(startOAuth).not.toHaveBeenCalled();
    await user.click(screen.getByRole("link", { name: "app.connectors.detail.back" }));
    expect(screen.getByText("settings.mcp.installed.title")).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: /Third-party docs MCP/ }));
    expect(screen.getByText("app.connectors.detail.connection")).toBeVisible();
    expect(screen.getByText("settings.mcp.installed.remove")).toBeVisible();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(change).toHaveBeenCalledTimes(3);
  });

  it("splits a grant into individual service cards and drops a revoked detail without selecting a sibling", async () => {
    const user = userEvent.setup();
    let notify = () => {};
    let phase: "ready" | "unavailable" = "ready";
    const base = { enabled: true, allowAgent: false, scopes: [], state: "ready" as const };
    const services = [
      { ...base, key: "one", name: "Cloud Mail", serviceId: "mail", tools: ["list_mail"] },
      { ...base, key: "two", name: "Cloud Agenda", serviceId: "agenda", tools: ["read_agenda"] },
    ];
    window.cloudServices = {
      status: async () => ({ phase, conflicts: 0, apps: [{
        appId: "app-office", name: "Office", origin: "https://office.example", iconKey: null, services: [...services],
      }] }),
      subscribe(listener) { notify = listener; return () => {}; },
      refresh: vi.fn(), change: vi.fn(), brand: vi.fn(),
    };
    renderPage();
    await user.click(screen.getByText("settings.mcp.installed.title"));
    expect(await screen.findByRole("heading", { name: "Cloud Mail" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Cloud Agenda" })).toBeVisible();
    await user.click(screen.getByText("app.connectors.catalog.discover"));
    expect(screen.queryByText("Cloud Agenda")).toBeNull();
    await user.click(screen.getByText("settings.mcp.installed.title"));
    await user.click(screen.getByRole("button", { name: "app.connectors.search" }));
    await user.type(screen.getByPlaceholderText("app.connectors.search"), "agenda");
    expect(screen.queryByText("Cloud Mail")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Cloud Agenda/ }));
    expect(screen.getByText("read_agenda")).toBeVisible();
    expect(screen.queryByText("list_mail")).toBeNull();
    phase = "unavailable";
    await act(async () => notify());
    expect(screen.queryByText("read_agenda")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    phase = "ready";
    services.pop();
    await act(async () => notify());
    expect(screen.getByText("app.connectors.detail.missing")).toBeVisible();
    expect(screen.queryByText("list_mail")).toBeNull();
    expect(screen.queryByText("app.connectors.disable")).toBeNull();
    expect(window.cloudServices.change).not.toHaveBeenCalled();
  });

  it("ignores late catalog updates and failed action after switching owners", async () => {
    let notify = () => {};
    let finishStatus!: (value: unknown) => void;
    let failRefresh!: () => void;
    const previous = { phase: "ready", conflicts: 0, apps: [{ name: "Private", origin: "https://example.test",
      appId: "app-one", iconKey: null, services: [{ key: "a", serviceId: "mail", name: "Earlier mail",
        state: "idle", enabled: false, allowAgent: false, scopes: [], tools: [] }] }] };
    window.cloudServices = {
      status: vi.fn().mockResolvedValueOnce(previous)
        .mockImplementationOnce(() => new Promise(resolve => { finishStatus = resolve; }))
        .mockResolvedValue({ phase: "ready", apps: [], conflicts: 0 }),
      subscribe(listener) { notify = listener; return () => {}; },
      refresh: () => new Promise((_, reject) => { failRefresh = () => reject(new Error("old session")); }),
      brand: vi.fn(), change: vi.fn(),
    };
    const page = <MemoryRouter initialEntries={["/extensions/connectors"]}><McpSettings /></MemoryRouter>;
    const { rerender } = render(page);
    await screen.findByText("Earlier mail");
    fireEvent.click(screen.getByRole("button", { name: "app.connectors.refresh" }));
    notify();
    auth.token = "another-local-test";
    auth.user.id = 8;
    rerender(<MemoryRouter initialEntries={["/extensions/connectors"]}><McpSettings /></MemoryRouter>);
    expect(screen.queryByText("Earlier mail")).toBeNull();
    await act(async () => { finishStatus(previous); failRefresh(); });
    expect(screen.queryByText("Earlier mail")).toBeNull();
    expect(screen.queryByText("app.connectors.cloud.failed")).toBeNull();
    expect(window.cloudServices.status).toHaveBeenLastCalledWith("another-local-test");
  });

  it("keeps discovery offline and imports only confirmed, edited MCP JSON", async () => {
    const user = userEvent.setup();
    modalShowMock.mockImplementation(({ content }) => { render(content); return "dialog"; });
    importExternalMcpServersMock.mockResolvedValue(["added"]);
    renderPage();
    await user.click(await screen.findByText("app.connectors.catalog.discover"));
    expect(screen.queryByText("app.connectors.wenshu")).toBeNull();
    await user.click(screen.getByText("Wikipedia"));
    const editor = screen.getByRole("textbox", { name: "app.connectors.custom.jsonLabel" });
    expect(JSON.parse((editor as HTMLTextAreaElement).value)).toEqual({
      mcpServers: { Wikipedia: { url: "https://wikipedia.caseyjhand.com/mcp" } },
    });
    expect(importExternalMcpServersMock).not.toHaveBeenCalled();
    expect(discoverExternalMcpServerMock).not.toHaveBeenCalled();
    expect(startOAuth).not.toHaveBeenCalled();
    expect(openBrowser).not.toHaveBeenCalled();
    const submit = screen.getByText("app.connectors.custom.confirm");
    expect(submit).toBeDisabled();
    const trust = screen.getByRole("checkbox", { name: "app.connectors.custom.securityHint" });
    await user.click(trust);
    const config = { url: "https://example.org/mcp", auth: "oauth" };
    fireEvent.change(editor, { target: { value: JSON.stringify({ mcpServers: { Edited: config } }) } });
    expect(submit).toBeDisabled();
    expect(screen.getByText("app.connectors.catalog.edited")).toBeVisible();
    await user.click(trust);
    await user.click(submit);
    expect(importExternalMcpServersMock).toHaveBeenCalledExactlyOnceWith([{ name: "Edited", config }], true);
    expect(startOAuth).not.toHaveBeenCalled();
    expect(discoverExternalMcpServerMock).not.toHaveBeenCalled();
  });

  it("opens an existing endpoint without duplicating or overwriting it", async () => {
    const user = userEvent.setup();
    getExternalMcpServersMock.mockResolvedValue([{
      ...installedServer, transport: { kind: "streamable-http", url: "https://mcp.notion.com/mcp" },
    }]);
    renderPage();
    const installed = await screen.findByRole("button", { name: /Remote Docs/ });
    expect(installed.querySelector("img")).toHaveAttribute("src", expect.stringContaining("notion.png"));
    expect(screen.queryByText("Notion")).toBeNull();
    await user.click(screen.getByText("app.connectors.catalog.discover"));
    await user.click(screen.getByText("Notion"));
    expect(await screen.findByRole("button", { name: "settings.mcp.installed.remove" })).toBeVisible();
    expect(modalShowMock).not.toHaveBeenCalled();
    expect(importExternalMcpServersMock).not.toHaveBeenCalled();
  });

  it("recognizes an installed connector whose URL fills a catalog placeholder", async () => {
    const user = userEvent.setup();
    getExternalMcpServersMock.mockResolvedValue([{
      ...installedServer, id: "supabase-project", displayName: "Supabase",
      transport: {
        kind: "streamable-http",
        url: "https://mcp.supabase.com/mcp?project_ref=abc123&read_only=true&features=database,docs",
      },
      oauth: "authorized" as const,
    }]);
    renderPage();
    await user.click(await screen.findByText("app.connectors.catalog.discover"));
    const card = screen.getByRole("button", { name: /Supabase/ });
    expect(card.querySelector("img")).toHaveAttribute("src", expect.stringContaining("supabase.svg"));
    await user.click(card);
    expect(await screen.findByRole("button", { name: "settings.mcp.installed.remove" })).toBeVisible();
    expect(modalShowMock).not.toHaveBeenCalled();
    expect(importExternalMcpServersMock).not.toHaveBeenCalled();
  });

  it("groups bundled skills with their tools and scopes the list to the selected format", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByText("app.connectors.wenshu"));
    await user.click(screen.getByText(/app.connectors.wenshuSkills/));
    for (const id of ["docx", "xlsx", "pptx", "pdf"]) {
      expect(screen.getByText("wenshu-" + id)).toBeVisible();
      expect(screen.getByText(id + "_create")).toBeVisible();
    }
    await user.click(screen.getByRole("link", {name: /Excel/}));
    await user.click(screen.getByText(/app.connectors.wenshuSkills/));
    expect(screen.getByText("wenshu-xlsx")).toBeVisible();
    expect(screen.getByText("wenshu_guide")).toBeVisible();
    expect(screen.queryByText("wenshu-pdf")).toBeNull();
    expect(screen.queryByText("pdf_create")).toBeNull();
  });

  it("opens a WenShu example in a draft without sending or losing existing text", async () => {
    const user = userEvent.setup();
    ws.getWenshuAgent.mockResolvedValue({state:"ready",agentEnabled:true});
    renderPage();
    await user.click(await screen.findByText("app.connectors.wenshu"));
    await user.click(screen.getByRole("link",{name:/Excel/}));
    await user.click(screen.getAllByRole("radio")[1]);
    await user.click(screen.getByText("app.connectors.gallery.use"));
    expect(await screen.findByText("Chat destination")).toBeVisible();
    expect(draft.setComposerText).toHaveBeenCalledWith("Draft\n@(wenshu-xlsx) app.connectors.gallery.xlsx.p1");
  });

  it("repairs WenShu independently from granting access", async () => {
    const user = userEvent.setup();
    ws.installWenshu.mockResolvedValue({state:"ready",agentEnabled:false});
    ws.setWenshuAgent.mockResolvedValue({state:"ready",agentEnabled:true});
    renderPage();
    await user.click(await screen.findByText("app.connectors.wenshu"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("link", {name:/Word/}));
    await user.click(screen.getByRole("link", {name:"app.connectors.gallery.back"}));
    for (const format of ["Word", "Excel", "PowerPoint", "PDF"]) {
      expect(screen.getByText("app.connectors.wenshuSkill" + format)).toBeTruthy();
    }
    await user.click(await screen.findByText("app.connectors.wenshuInstall"));
    expect(ws.installWenshu).toHaveBeenCalledOnce();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    await user.click(screen.getByRole("checkbox"));
    expect(ws.setWenshuAgent).toHaveBeenCalledWith(true);
    expect(atlas.setAtlasAgent).not.toHaveBeenCalled();
  });

  it("shows real Atlas status independently from external loading and grant", async () => {
    const user = userEvent.setup();
    getExternalMcpServersMock.mockRejectedValueOnce(new Error("offline"));
    atlas.setAtlasAgent.mockResolvedValue({ state: "ready", agentEnabled: true });
    atlas.checkAtlasAgent.mockResolvedValue({ state: "model", agentEnabled: true });
    renderPage();
    expect(await screen.findByText("offline")).toBeInTheDocument();
    expect(await screen.findByText(/atlas\.settings\.agent\.ready/)).toBeInTheDocument();
    await user.click(screen.getByText("app.connectors.atlas"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: "app.connectors.openAtlas" })).toHaveAttribute("href", "/atlas");
    await user.click(screen.getByRole("checkbox"));
    expect(atlas.setAtlasAgent).toHaveBeenCalledWith(true);
    await user.click(screen.getByText("atlas.settings.agent.check"));
    expect(await screen.findByText("atlas.settings.agent.model")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("opens the Atlas workbench from connector details without granting access", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByText("app.connectors.atlas"));
    for (const tool of ["atlas_list", "atlas_search", "atlas_read"]) {
      expect(screen.getByText(tool)).toBeVisible();
    }
    expect(screen.queryByText("Atlas workbench")).toBeNull();
    await user.click(screen.getByRole("link", { name: "app.connectors.openAtlas" }));
    expect(await screen.findByText("Atlas workbench")).toBeInTheDocument();
    expect(atlas.setAtlasAgent).not.toHaveBeenCalled();
  });

  it("keeps the Atlas workbench reachable after failed self-check and supports filtering", async () => {
    const user = userEvent.setup();
    atlas.getAtlasAgent.mockRejectedValueOnce(new Error("offline")).mockRejectedValueOnce(new Error("offline"));
    getExternalMcpServersMock.mockResolvedValue([installedServer]);
    renderPage();
    await user.click(await screen.findByText("app.connectors.builtin", { exact: true }));
    expect(screen.queryByText("Remote Docs")).not.toBeInTheDocument();
    await user.click(screen.getByText("app.connectors.atlas"));
    expect(await screen.findByText("offline")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "app.connectors.openAtlas" })).toHaveAttribute("href", "/atlas");
    expect(screen.getByRole("checkbox")).toBeDisabled();
    await user.click(screen.getByRole("link", { name: "atlas.page.backToConnectors" }));
    await user.click(screen.getByText("app.connectors.all"));
    await user.click(screen.getByRole("button", { name: "app.connectors.search" }));
    await user.type(screen.getByRole("textbox"), "Remote");
    expect(screen.queryByText("app.connectors.atlas")).not.toBeInTheDocument();
    expect(screen.getByText("Remote Docs")).toBeInTheDocument();
  });

  it("enables a stopped connector only after fresh discovery", async () => {
    const user = userEvent.setup();
    const stopped = { ...installedServer, enabled: false, agentEnabled: true };
    getExternalMcpServersMock.mockResolvedValueOnce([stopped])
      .mockResolvedValueOnce([{...stopped,enabled:true}]);
    discoverExternalMcpServerMock.mockResolvedValue(stopped);
    renderPage();
    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));
    expect(screen.queryByText("settings.mcp.installed.connect")).toBeNull();
    await user.click(screen.getByText("app.connectors.enable"));
    expect(await screen.findByText("app.connectors.disable")).toBeVisible();
    expect(discoverExternalMcpServerMock).toHaveBeenCalledBefore(enabledMock);
    expect(enabledMock).toHaveBeenCalledWith("remote-docs", true);
    expect(updateExternalMcpAccessMock).not.toHaveBeenCalled();
  });

  it("waits for an explicit OAuth action before opening the browser and discovering tools", async () => {
    const user = userEvent.setup();
    modalShowMock.mockImplementation(({ content }) => { render(content); return "dialog"; });
    importExternalMcpServersMock.mockResolvedValue(["remote-docs"]);
    const pending = { ...installedServer, enabled: false, oauth: "required" };
    getExternalMcpServersMock.mockResolvedValueOnce([]).mockResolvedValue([pending]);
    startOAuth.mockResolvedValue({ ticket: "fixture", authorizationUrl: "https://example.com/authorize" });
    discoverExternalMcpServerMock.mockResolvedValue(pending);
    renderPage();
    await user.click(await screen.findByText("app.connectors.custom.title"));
    await user.click(screen.getByText("app.connectors.custom.modes.cloud"));
    await user.click(screen.getByRole("textbox", { name: "app.connectors.custom.jsonLabel" }));
    await user.paste(JSON.stringify({ mcpServers: {
      Notion: { url: "https://mcp.notion.com/mcp", auth: "oauth" },
    } }));
    await user.click(screen.getByRole("checkbox", { name: "app.connectors.custom.securityHint" }));
    await user.click(screen.getByText("app.connectors.custom.confirm"));
    const authorize = await screen.findByText("app.connectors.authorize");
    expect(importExternalMcpServersMock).toHaveBeenCalledWith([
      { name: "Notion", config: { url: "https://mcp.notion.com/mcp", auth: "oauth" } },
    ], true);
    expect(openBrowser).not.toHaveBeenCalled();
    expect(discoverExternalMcpServerMock).not.toHaveBeenCalled();
    await user.click(authorize);
    await waitFor(() => expect(discoverExternalMcpServerMock).toHaveBeenCalledTimes(1));
    expect(openBrowser).toHaveBeenCalledWith("https://example.com/authorize");
    expect(updateOAuth).toHaveBeenCalledWith("remote-docs", "finish", "fixture");
    expect(updateOAuth).toHaveBeenCalledBefore(discoverExternalMcpServerMock);
  });

  it("shows the device code and waits for GitHub authorization before discovery", async () => {
    const user = userEvent.setup();
    modalShowMock.mockImplementation(({ content }) => { render(content); return "dialog"; });
    importExternalMcpServersMock.mockResolvedValue(["remote-docs"]);
    const pending = { ...installedServer, enabled: false, oauth: "required" };
    getExternalMcpServersMock.mockResolvedValueOnce([]).mockResolvedValue([pending]);
    startOAuth.mockResolvedValue({ ticket: "fixture", userCode: "ABCD-EFGH", expiresIn: 900, authorizationUrl: "https://example.com/authorize" });
    discoverExternalMcpServerMock.mockResolvedValue(pending);
    renderPage();
    await user.click(await screen.findByText("app.connectors.custom.title"));
    await user.click(screen.getByText("app.connectors.custom.modes.cloud"));
    const config = {
      url: "https://api.githubcopilot.com/mcp/",
      oauth: { flow: "device", clientId: "desktop", issuer: "https://github.com/login/oauth" },
      headers: { "X-MCP-Toolsets": "default,actions" },
    };
    await user.click(screen.getByRole("textbox", { name: "app.connectors.custom.jsonLabel" }));
    await user.paste(JSON.stringify({ mcpServers: { GitHub: config } }));
    await user.click(screen.getByRole("checkbox", { name: "app.connectors.custom.securityHint" }));
    await user.click(screen.getByText("app.connectors.custom.confirm"));
    const authorize = await screen.findByText("app.connectors.authorize");
    expect(importExternalMcpServersMock).toHaveBeenCalledWith([
      { name: "GitHub", config: { ...config, auth: "oauth" } },
    ], true);
    expect(openBrowser).not.toHaveBeenCalled();
    expect(discoverExternalMcpServerMock).not.toHaveBeenCalled();
    await user.click(authorize);
    await waitFor(() => expect(discoverExternalMcpServerMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();
    expect(openBrowser).toHaveBeenCalledWith("https://example.com/authorize");
    expect(updateOAuth).toHaveBeenCalledWith("remote-docs", "finish", "fixture", 900);
    expect(updateOAuth).toHaveBeenCalledBefore(discoverExternalMcpServerMock);
  });

  it("cancels the matching device ticket when the user closes the dialog", async () => {
    const user = userEvent.setup();
    const pending = { ...installedServer, enabled: false, oauth: "required" };
    getExternalMcpServersMock.mockResolvedValue([pending]);
    startOAuth.mockResolvedValue({ ticket: "cancel-this", userCode: "ABCD", expiresIn: 900, authorizationUrl: "https://example.com/device" });
    let stop!: () => void;
    const waiting = new Promise<void>(resolve => { stop = resolve; });
    updateOAuth.mockImplementation((_id, action) => action === "finish" ? waiting : Promise.resolve());
    modalShowMock.mockImplementation(({ content, onClose }) => {
      render(<div>{content}<button onClick={onClose}>Cancel device sign-in</button></div>);
      return "device";
    });
    renderPage();
    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));
    await user.click(await screen.findByText("app.connectors.authorize"));
    await user.click(await screen.findByText("Cancel device sign-in"));
    expect(updateOAuth).toHaveBeenCalledWith("remote-docs", "cancel", "cancel-this");
    stop();
    await waitFor(() => expect(modalCloseMock).toHaveBeenCalledWith("device"));
    expect(discoverExternalMcpServerMock).not.toHaveBeenCalled();
  });

  it("discovers and grants only the confirmed import, isolating failed servers", async () => {
    const user = userEvent.setup();
    modalShowMock.mockImplementation(({ content }) => { render(content); return "dialog"; });
    importExternalMcpServersMock.mockResolvedValue(["remote-docs", "broken"]);
    discoverExternalMcpServerMock.mockResolvedValueOnce(installedServer).mockRejectedValueOnce(new Error("offline"));
    getExternalMcpServersMock.mockResolvedValueOnce([]).mockResolvedValueOnce([installedServer]);
    renderPage();
    await user.click(await screen.findByText("app.connectors.custom.title"));
    fireEvent.change(screen.getByRole("textbox", { name: "app.connectors.custom.jsonLabel" }), {
      target: { value: JSON.stringify({ mcpServers: { "remote-docs": { command: "docs" }, broken: { command: "broken" } } }) },
    });
    await user.click(screen.getByRole("checkbox", { name: "app.connectors.custom.securityHint" }));
    await user.click(screen.getByText("app.connectors.custom.confirm"));
    expect(importExternalMcpServersMock).toHaveBeenCalledWith(expect.any(Array), true);
    await waitFor(() => expect(getExternalMcpServersMock).toHaveBeenCalledTimes(2));
    expect(discoverExternalMcpServerMock).toHaveBeenCalledTimes(2);
    expect(updateExternalMcpAccessMock).toHaveBeenCalledExactlyOnceWith("remote-docs", true);
    expect(messageErrorMock).toHaveBeenCalled();
    expect(connectExternalMcpServerMock).not.toHaveBeenCalled();
  });

  it("deletes an installed MCP server from the details page", async () => {
    const user = userEvent.setup();

    getExternalMcpServersMock.mockResolvedValueOnce([
      {
        id: "remote-docs",
        source: "registry",
        displayName: "Remote Docs",
        description: "Third-party docs MCP",
        documentationUrl: "https://docs.example.dev/mcp",
        repositoryUrl: "https://github.com/example/remote-docs",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        status: "configured",
        enabled: true,
        createdAt: "2026-06-25T00:00:00.000Z",
        updatedAt: "2026-06-25T00:00:00.000Z",
        discoveredTools: [],
      },
    ]);
    getExternalMcpServersMock.mockResolvedValueOnce([]);
    deleteExternalMcpServerMock.mockResolvedValue({
      id: "remote-docs",
    });

    renderPage();

    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));

    expect(screen.getByRole("link", { name: "Docs" })).toHaveAttribute(
      "href",
      "https://docs.example.dev/mcp",
    );
    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "href",
      resolveGithubMirrorUrl("https://github.com/example/remote-docs"),
    );

    await user.click(
      screen.getByRole("button", {
        name: "settings.mcp.installed.remove",
      }),
    );

    expect(modalConfirmMock).toHaveBeenCalledTimes(1);
    await user.click(await screen.findByText("settings.mcp.installed.title"));

    await waitFor(() => {
      expect(deleteExternalMcpServerMock).toHaveBeenCalledWith("remote-docs");
    });

    await waitFor(() => {
      expect(screen.getByText("app.connectors.custom.emptyTitle")).toBeInTheDocument();
    });
  });

  it("keeps old ungranted installs off until a single enable action and never grants on refresh", async () => {
    const user = userEvent.setup();
    const active = { ...installedServer, agentEnabled: true };
    getExternalMcpServersMock.mockResolvedValueOnce([installedServer]).mockResolvedValue([active]);
    discoverExternalMcpServerMock.mockResolvedValueOnce(installedServer).mockResolvedValue(active);
    renderPage();
    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));
    expect(screen.queryByRole("button", {name:"允许 Agent 使用"})).toBeNull();
    expect(updateExternalMcpAccessMock).not.toHaveBeenCalled();
    await user.click(screen.getByText("app.connectors.enable"));
    await user.click(await screen.findByText("settings.mcp.installed.discover"));
    expect(discoverExternalMcpServerMock).toHaveBeenCalledTimes(2);
    expect(updateExternalMcpAccessMock).toHaveBeenCalledExactlyOnceWith("remote-docs", true);
    await user.click(screen.getByText("app.connectors.disable"));
    expect(enabledMock).toHaveBeenCalledWith("remote-docs", false);
  });

  it("does not grant after failed discovery and allows retry", async () => {
    const user = userEvent.setup();
    getExternalMcpServersMock.mockResolvedValue([installedServer]);
    discoverExternalMcpServerMock.mockRejectedValueOnce(new Error("offline"));
    renderPage();
    await user.click(await screen.findByRole("button", {name:/Remote Docs/}));
    await user.click(screen.getByText("app.connectors.enable"));
    await waitFor(() => expect(messageErrorMock).toHaveBeenCalledWith("offline"));
    expect(updateExternalMcpAccessMock).not.toHaveBeenCalled();
    expect(screen.getByText("app.connectors.enable").closest("button")).toBeEnabled();
  });

  it("opens config modal and saves MCP server config", async () => {
    const user = userEvent.setup();

    getExternalMcpServersMock.mockResolvedValueOnce([
      {
        id: "remote-docs",
        source: "registry",
        displayName: "Remote Docs",
        description: "Third-party docs MCP",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        status: "configured",
        enabled: true,
        createdAt: "2026-06-25T00:00:00.000Z",
        updatedAt: "2026-06-25T00:00:00.000Z",
        discoveredTools: [],
      },
    ]);
    getExternalMcpServersMock.mockResolvedValueOnce([
      {
        id: "remote-docs",
        source: "registry",
        displayName: "Remote Docs",
        description: "Third-party docs MCP",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        status: "configured",
        enabled: true,
        createdAt: "2026-06-25T00:00:00.000Z",
        updatedAt: "2026-06-25T00:00:00.000Z",
        discoveredTools: [],
      },
    ]);

    modalShowMock.mockImplementation((options: { content: JSX.Element }) => {
      render(options.content);
      return "modal_1";
    });

    renderPage();

    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));


    await user.click(
      screen.getByRole("button", {
        name: "settings.mcp.installed.configure",
      }),
    );

    await waitFor(() => {
      expect(getExternalMcpServerConfigSchemaMock).toHaveBeenCalledWith("remote-docs");
      expect(getExternalMcpServerConfigMock).toHaveBeenCalledWith("remote-docs");
    });

    await user.click(
      screen.getByRole("button", {
        name: "settings.mcp.config.authTypeBearer",
      }),
    );
    await user.type(screen.getByLabelText("settings.mcp.config.bearerToken"), "secret-token");
    await user.clear(screen.getByLabelText("settings.mcp.config.timeoutMs"));
    await user.type(screen.getByLabelText("settings.mcp.config.timeoutMs"), "45000");
    fireEvent.change(screen.getByLabelText("settings.mcp.config.customHeadersJson"), {
      target: {
        value: '{\n  "X-Org-Id": "demo"\n}',
      },
    });

    await user.click(
      screen.getByRole("button", {
        name: "settings.mcp.config.save",
      }),
    );

    await waitFor(() => {
      expect(updateExternalMcpServerConfigMock).toHaveBeenCalledWith("remote-docs", {
        endpointUrl: "https://remote.example/mcp",
        authType: "bearer",
        timeoutMs: 45000,
        customHeadersJson: '{\n  "X-Org-Id": "demo"\n}',
        bearerToken: "secret-token",
      });
    });
    expect(modalCloseMock).toHaveBeenCalledWith("modal_1");
  });

  it("shows tool descriptions, searches and expands individual schemas", async () => {
    const user = userEvent.setup();

    getExternalMcpServersMock.mockResolvedValueOnce([
      {
        id: "slideshot",
        source: "registry",
        displayName: "Slideshot",
        description: "PowerPoint MCP",
        transport: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "slideshot-mcp"],
        },
        status: "connected",
        enabled: true,
        createdAt: "2026-06-25T00:00:00.000Z",
        updatedAt: "2026-06-25T00:00:00.000Z",
        discoveredTools: [
          {
            name: "discover_themes",
            title: "discover_themes",
            description: "Find a slide theme",
            outputSchema: {type: "array"},
            inputSchema: { type: "object" },
            projectedCapabilityId: "mcp:io.github.06ketan-slideshot:tool:discover_themes",
          },
          {
            name: "create_slides",
            title: "create_slides",
            description: "",
            inputSchema: { type: "object" },
            projectedCapabilityId: "mcp:io.github.06ketan-slideshot:tool:create_slides",
          },
        ],
      },
    ]);

    renderPage();

    await user.click(await screen.findByRole("button", { name: /Slideshot/ }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("app.connectors.detail.noSkills")).toBeVisible();
    expect(screen.getByText("Find a slide theme")).toBeVisible();
    await user.type(screen.getByRole("searchbox"), "slide theme");
    expect(screen.queryByText("create_slides")).toBeNull();
    expect(screen.queryByText("app.connectors.detail.inputSchema")).toBeNull();
    await user.click(screen.getByText("discover_themes"));
    expect(await screen.findByText("app.connectors.detail.inputSchema")).toBeVisible();
    expect(screen.getByText("app.connectors.detail.outputSchema")).toBeVisible();
    expect(screen.getByText(/mcp:io\.github\.06ketan-slideshot:tool:discover_themes/i)).toBeVisible();
    await user.click(screen.getByRole("link",{name:"app.connectors.detail.back"}));
    expect(await screen.findByRole("button",{name:/Slideshot/})).toBeVisible();
  });

  it("renders stdio config fields for installed stdio servers", async () => {
    const user = userEvent.setup();

    getExternalMcpServersMock.mockResolvedValueOnce([
      {
        id: "local-docs",
        source: "manual",
        displayName: "Local Docs",
        description: "stdio server",
        transport: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "@demo/local-docs-mcp"],
        },
        status: "configured",
        enabled: true,
        createdAt: "2026-06-25T00:00:00.000Z",
        updatedAt: "2026-06-25T00:00:00.000Z",
        discoveredTools: [],
      },
    ]);
    getExternalMcpServersMock.mockResolvedValueOnce([
      {
        id: "local-docs",
        source: "manual",
        displayName: "Local Docs",
        description: "stdio server",
        transport: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "@demo/local-docs-mcp"],
        },
        status: "configured",
        enabled: true,
        createdAt: "2026-06-25T00:00:00.000Z",
        updatedAt: "2026-06-25T00:00:00.000Z",
        discoveredTools: [],
      },
    ]);
    getExternalMcpServerConfigSchemaMock.mockResolvedValueOnce({
      fields: [
        { key: "command", label: "Command", type: "text", required: true },
        { key: "argsText", label: "Args JSON", type: "json", required: false },
        { key: "cwd", label: "Working Directory", type: "text", required: false },
        { key: "envJson", label: "Env JSON", type: "json", required: false },
        { key: "timeoutMs", label: "Timeout (ms)", type: "number", required: true },
      ],
      completeness: "known-partial",
      sources: ["manual"],
      notes: [],
    });
    getExternalMcpServerConfigMock.mockResolvedValueOnce({
      command: "npx",
      argsText: '[\n  "-y",\n  "@demo/local-docs-mcp"\n]',
      packageName: "@demo/local-docs-mcp",
      cwd: "D:\\workspace\\rag-demo",
      envJson: '{\n  "HTTP_PROXY": "http://127.0.0.1:7890"\n}',
      authType: "none",
      timeoutMs: 30000,
      customHeadersJson: "",
      hasBearerToken: false,
    });
    updateExternalMcpServerConfigMock.mockResolvedValueOnce({
      command: "uvx",
      argsText: '["mcparmory-github"]',
      cwd: "D:\\workspace\\rag-demo",
      envJson: '{\n  "HTTP_PROXY": "http://127.0.0.1:7890"\n}',
      authType: "none",
      timeoutMs: 30000,
      customHeadersJson: "",
      hasBearerToken: false,
    });

    modalShowMock.mockImplementation((options: { content: JSX.Element }) => {
      render(options.content);
      return "modal_1";
    });

    renderPage();

    await user.click(await screen.findByRole("button", { name: /Local Docs/ }));

    await user.click(
      screen.getByRole("button", {
        name: "settings.mcp.installed.configure",
      }),
    );

    await waitFor(() => {
      expect(screen.getByLabelText("Command")).toBeInTheDocument();
      expect(screen.getByLabelText("Args JSON")).toBeInTheDocument();
      expect(screen.getByLabelText("Working Directory")).toBeInTheDocument();
      expect(screen.getByLabelText("Env JSON")).toBeInTheDocument();
      expect(screen.queryByLabelText("Endpoint URL")).not.toBeInTheDocument();
      expect(screen.getByText("@demo/local-docs-mcp")).toBeInTheDocument();
      expect(screen.getByText("settings.mcp.config.launcher")).toBeInTheDocument();
      expect(screen.getByText("settings.mcp.config.packageLauncher")).toBeInTheDocument();
    });

    await user.clear(screen.getByLabelText("Command"));
    await user.type(screen.getByLabelText("Command"), "uvx");
    await user.clear(screen.getByLabelText("Args JSON"));
    fireEvent.change(screen.getByLabelText("Args JSON"), {
      target: {
        value: '["mcparmory-github"]',
      },
    });
    fireEvent.change(screen.getByLabelText("Working Directory"), {
      target: {
        value: "D:\\workspace\\rag-demo",
      },
    });
    fireEvent.change(screen.getByLabelText("Env JSON"), {
      target: {
        value: '{\n  "HTTP_PROXY": "http://127.0.0.1:7890"\n}',
      },
    });

    await user.click(screen.getByRole("button", { name: "settings.mcp.config.save" }));

    await waitFor(() => {
      expect(updateExternalMcpServerConfigMock).toHaveBeenCalledWith("local-docs", {
        command: "uvx",
        argsText: '["mcparmory-github"]',
        cwd: "D:\\workspace\\rag-demo",
        envJson: '{\n  "HTTP_PROXY": "http://127.0.0.1:7890"\n}',
        authType: "none",
        timeoutMs: 30000,
        customHeadersJson: "",
        bearerToken: null,
      });
    });
  });

});
