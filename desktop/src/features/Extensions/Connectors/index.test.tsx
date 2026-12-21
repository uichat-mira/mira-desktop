// @vitest-environment jsdom
import { fireEvent, within, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import McpSettings from "./index";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { resolveGithubMirrorUrl } from "@/shared/github";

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

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: tMock,
  }),
}));

vi.mock("@/shared/api/tools", () => ({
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
  return render(<MemoryRouter><McpSettings /></MemoryRouter>);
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

  it("repairs WenShu independently from granting access", async () => {
    const user = userEvent.setup();
    ws.installWenshu.mockResolvedValue({state:"ready",agentEnabled:false});
    ws.setWenshuAgent.mockResolvedValue({state:"ready",agentEnabled:true});
    renderPage();
    await user.click(await screen.findByText("app.connectors.wenshu"));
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
    const details = within(screen.getByRole("dialog"));
    expect(details.getByRole("link", { name: "app.connectors.openAtlas" })).toHaveAttribute("href", "/atlas");
    await user.click(screen.getByRole("checkbox"));
    expect(atlas.setAtlasAgent).toHaveBeenCalledWith(true);
    await user.click(screen.getByText("atlas.settings.agent.check"));
    expect(await details.findByText("atlas.settings.agent.model")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("opens the Atlas workbench from connector details without granting access", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/extensions/connectors"]}>
        <Routes>
          <Route path="/extensions/connectors" element={<McpSettings />} />
          <Route path="/atlas" element={<div>Atlas workbench</div>} />
        </Routes>
      </MemoryRouter>,
    );
    await user.click(await screen.findByText("app.connectors.atlas"));
    await user.click(screen.getByRole("link", { name: "app.connectors.openAtlas" }));
    expect(await screen.findByText("Atlas workbench")).toBeInTheDocument();
    expect(atlas.setAtlasAgent).not.toHaveBeenCalled();
  });

  it("keeps the Atlas workbench reachable after failed self-check and supports filtering", async () => {
    const user = userEvent.setup();
    atlas.getAtlasAgent.mockRejectedValueOnce(new Error("offline"));
    getExternalMcpServersMock.mockResolvedValue([installedServer]);
    renderPage();
    await user.click(await screen.findByText("app.connectors.builtin", { exact: true }));
    expect(screen.queryByText("Remote Docs")).not.toBeInTheDocument();
    await user.click(screen.getByText("app.connectors.atlas"));
    expect(await screen.findByText("offline")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "app.connectors.openAtlas" })).toHaveAttribute("href", "/atlas");
    expect(screen.getByRole("checkbox")).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(screen.getByText("app.connectors.all"));
    await user.click(screen.getByRole("button", { name: "app.connectors.search" }));
    await user.type(screen.getByRole("textbox"), "Remote");
    expect(screen.queryByText("app.connectors.atlas")).not.toBeInTheDocument();
    expect(screen.getByText("Remote Docs")).toBeInTheDocument();
  });

  it("can re-enable a disabled connection without implicitly granting access", async () => {
    const user = userEvent.setup();
    getExternalMcpServersMock.mockResolvedValueOnce([{ ...installedServer, enabled: false }])
      .mockResolvedValueOnce([installedServer]);
    renderPage();
    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));
    expect(screen.getByText("settings.mcp.installed.connect").closest("button")).toBeDisabled();
    await user.click(screen.getByText("app.connectors.enable"));
    expect(enabledMock).toHaveBeenCalledWith("remote-docs", true);
    expect(await screen.findByText("app.connectors.disable")).toBeInTheDocument();
    expect(updateExternalMcpAccessMock).not.toHaveBeenCalled();
  });

  it("persists manual servers before refreshing, without running them", async () => {
    const user = userEvent.setup();
    modalShowMock.mockImplementation(({ content }) => { render(content); return "dialog"; });
    importExternalMcpServersMock.mockResolvedValue(["remote-docs"]);
    getExternalMcpServersMock.mockResolvedValueOnce([]).mockResolvedValueOnce([installedServer]);
    renderPage();
    await user.click(await screen.findByText("app.connectors.custom.title"));
    await user.click(screen.getByRole("checkbox", { name: "app.connectors.custom.securityHint" }));
    await user.click(screen.getByText("app.connectors.custom.confirm"));
    expect(importExternalMcpServersMock).toHaveBeenCalledWith(expect.any(Array), true);
    expect(getExternalMcpServersMock).toHaveBeenCalledTimes(2);
    expect(connectExternalMcpServerMock).not.toHaveBeenCalled();
    expect(updateExternalMcpAccessMock).not.toHaveBeenCalled();
  });

  it("deletes an installed MCP server from the management modal", async () => {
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
    await user.click(screen.getByText("settings.mcp.installed.title"));

    await waitFor(() => {
      expect(deleteExternalMcpServerMock).toHaveBeenCalledWith("remote-docs");
    });

    await waitFor(() => {
      expect(screen.getByText("app.connectors.custom.emptyTitle")).toBeInTheDocument();
    });
  });

  it("renders and toggles Agent Access, then reports update failures", async () => {
    const user = userEvent.setup();
    const server = {
      id: "remote-docs",
      source: "registry" as const,
      displayName: "Remote Docs",
      transport: {
        kind: "streamable-http" as const,
        url: "https://remote.example/mcp",
      },
      status: "connected" as const,
      enabled: true,
      agentEnabled: false,
      createdAt: "2026-06-25T00:00:00.000Z",
      updatedAt: "2026-06-25T00:00:00.000Z",
      discoveredTools: [],
    };
    getExternalMcpServersMock.mockResolvedValueOnce([server]);
    getExternalMcpServersMock.mockResolvedValueOnce([{ ...server, agentEnabled: true }]);
    updateExternalMcpAccessMock.mockResolvedValueOnce({ ...server, agentEnabled: true });

    renderPage();
    await user.click(await screen.findByRole("button", { name: /Remote Docs/ }));

    const accessButton = await screen.findByRole("button", {
      name: "允许 Agent 使用",
    });
    expect(accessButton).toHaveAttribute("aria-pressed", "false");
    await user.click(accessButton);

    await waitFor(() => {
      expect(updateExternalMcpAccessMock).toHaveBeenCalledWith("remote-docs", true);
    });
    expect(await screen.findByRole("button", {
      name: "允许 Agent 使用",
    })).toHaveAttribute("aria-pressed", "true");

    updateExternalMcpAccessMock.mockRejectedValueOnce(new Error("access update failed"));
    await user.click(screen.getByRole("button", {
      name: "允许 Agent 使用",
    }));
    await waitFor(() => {
      expect(messageErrorMock).toHaveBeenCalledWith("access update failed");
    });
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

  it("renders discovered MCP tools inside a collapsible panel", async () => {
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
            description: "",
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

    expect(
      screen.getByRole("button", {
        name: /已发现 2 settings\.mcp\.installed\.tools/i,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Projected ID:/i)).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: /已发现 2 settings\.mcp\.installed\.tools/i,
      }),
    );

    expect(screen.getByText("discover_themes")).toBeInTheDocument();
    expect(
      screen.getByText(/mcp:io\.github\.06ketan-slideshot:tool:discover_themes/i),
    ).toBeInTheDocument();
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
