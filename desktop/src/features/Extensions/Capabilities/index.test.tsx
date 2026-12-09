// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCapabilityGroups,
  filterCapabilityGroups,
} from "./components/CapabilitiesSidebar";
import CapabilitiesPage from "./index";

const runCase = vi.fn();
const runSelectedCase = vi.fn();
const selectTool = vi.fn();
const selectCase = vi.fn();
const resolveApproval = vi.fn();
const runTerminalContinuation = vi.fn();
const runTerminalStatus = vi.fn();
const runTerminalStop = vi.fn();
const resetBrowserJourneyRun = vi.fn();
const webSearchConfigState = {
  config: { apiKey: "saved-key", baseUrl: "", maxResults: 4 },
  isLoading: false,
  isSaving: false,
  save: vi.fn(),
  setConfig: vi.fn(),
};

const capabilities = {
  browserJourney: {
    status: "idle" as
      | "idle"
      | "running"
      | "awaiting_approval"
      | "completed"
      | "failed"
      | "rejected",
    handle: null as string | null,
    spec: null as null | {
      startUrl: string;
      clickTarget: { role: "button" | "link"; name: string };
      assertion: { kind: "title" | "url" | "text"; expected: string };
    },
    steps: [] as Array<{
      id: string;
      toolId: string;
      status: string;
      invocationId: string | null;
      approvalInvocationId: string | null;
      approvalDecision: string | null;
      resultOk: boolean | null;
      sessionId: string | null;
      page: { url: string; title: string; snapshotHash?: string } | null;
      ref: string | null;
      assertion: { kind: string; passed: boolean } | null;
      error: { code: string; message: string } | null;
    }>,
    error: null as null | { code: string; message: string },
  },
  canOpenManual: true,
  cases: [
    {
      id: "core-approval-boundary",
      toolId: "write",
      title: "写入审批边界",
      purpose: "确认真实 Policy 边界。",
      expectedObservation: "Awaiting Approval",
      args: {
        path: ".test-artifact/capabilities/approval-probe.txt",
      },
      group: "Native",
    },
  ],
  isLoading: false,
  isResolvingApproval: false,
  isSelectionLocked: false,
  loadError: null,
  readiness: {
    state: "ready" as const,
    reason: "前置条件已满足，可以运行。",
  },
  terminalContinuation: null as null | {
    continuationId: string;
    nextOutputOffset: number;
    outputLimitBytes?: number;
  },
  terminalSessionId: null as string | null,
  terminalSummary: null as null | {
    command?: string;
    cwd?: string;
    sessionId?: string;
    state?: "running" | "completed" | "failed" | "cancelled";
    continuationId?: string;
    continuationAvailable?: boolean;
    nextOutputOffset?: number;
    outputLimitBytes?: number;
  },
  runState: {
    isRunning: false,
    invocationId: "inv-approval",
    invocation: {
      id: "inv-approval",
      toolId: "write",
      status: "awaiting_approval" as const,
      args: {},
      approval: {
        required: true as const,
        reason: "Approval required",
        scope: "workspace.write",
      },
      artifacts: [],
    },
    resolutionInvocation: null,
    events: [],
    trace: {
      traceId: "trace-1",
      invocationId: "inv-approval",
      toolId: "write",
      startedAt: "2026-10-05T00:00:00.000Z",
      spans: [],
    },
    transportError: null,
  },
  selectedCase: {
    id: "core-approval-boundary",
    toolId: "write",
    title: "写入审批边界",
    purpose: "确认真实 Policy 边界。",
    expectedObservation: "Awaiting Approval",
    args: {
      path: ".test-artifact/capabilities/approval-probe.txt",
      dryRun: true,
    },
    group: "Native",
  },
  selectedTool: {
    id: "write",
    title: "Write",
    description: "Write workspace files.",
    domain: "edit",
    source: "internal" as const,
    sourceInfo: {
      kind: "native" as const,
      label: "Native",
      settingsPath: "/extensions/capabilities",
    },
    inputSchema: {},
    tags: [],
    capabilities: {
      sideEffect: "local-write" as const,
      requiresApproval: true,
      workspaceBound: true,
    },
  },
  toolCases: [] as unknown[],
  tools: [] as unknown[],
  workspaceSelection: {
    rootPath: "/workspace",
    source: "selected" as const,
  },
  refresh: vi.fn(),
  resetBrowserJourneyRun,
  resolveApproval,
  runCase,
  runSelectedCase,
  runTerminalContinuation,
  runTerminalStatus,
  runTerminalStop,
  selectCase,
  selectTool,
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => ({
      "settings.development.capabilities.groups.read.label": "Read",
      "settings.development.capabilities.groups.read.description": "Read and inspect workspace content.",
      "settings.development.capabilities.groups.mutation.label": "Mutation",
      "settings.development.capabilities.groups.mutation.description": "Create and modify workspace content.",
      "settings.development.capabilities.groups.terminal.label": "Terminal",
      "settings.development.capabilities.groups.terminal.description": "Run governed terminal operations.",
      "settings.development.capabilities.groups.web.label": "Web",
      "settings.development.capabilities.groups.web.description": "Access public web information.",
      "settings.development.capabilities.groups.browser.label": "Browser",
      "settings.development.capabilities.groups.browser.description": "Inspect and operate an isolated Playwright session managed by Mira.",
      "settings.development.capabilities.console.toolRun": "tool run",
      "settings.development.capabilities.console.status": "status",
      "settings.development.capabilities.console.scope": "scope",
      "settings.development.capabilities.consoleTabs.trace": "Trace",
      "settings.development.capabilities.consoleTabs.source": "Source",
      "settings.development.capabilities.actions.toolDetails": "工具详情",
      "settings.development.capabilities.catalogKind.core": "Core",
      "settings.development.capabilities.catalogKind.native": "Native",
      "settings.development.capabilities.catalogKind.extension": "Extension",
      "settings.development.capabilities.caseGroups.extension": "External MCP",
    } as Record<string, string>)[key] ?? key,
  }),
}));

vi.mock("./hooks/useCapabilities", () => ({
  useCapabilities: () => capabilities,
}));

vi.mock("@/features/Settings/hooks/useWebSearchConfig", () => ({
  useWebSearchConfig: () => webSearchConfigState,
  normalizeWebSearchMaxResults: (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(10, Math.max(1, Math.trunc(value))) : 4,
}));

describe("CapabilitiesPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    webSearchConfigState.save.mockResolvedValue(true);
    capabilities.cases = [
      {
        id: "core-approval-boundary",
        toolId: "write",
        title: "写入审批边界",
        purpose: "确认真实 Policy 边界。",
        expectedObservation: "Awaiting Approval",
        args: {
          path: ".test-artifact/capabilities/approval-probe.txt",
        },
        group: "Native",
      },
    ];
    capabilities.selectedTool = {
      id: "write",
      title: "Write",
      description: "Write workspace files.",
      domain: "edit",
      source: "internal" as const,
      coreCapability: true,
      sourceInfo: {
        kind: "native" as const,
        label: "Native",
        settingsPath: "/extensions/capabilities",
      },
      inputSchema: {},
      tags: [],
      capabilities: {
        sideEffect: "local-write" as const,
        requiresApproval: true,
        workspaceBound: true,
      },
    };
    capabilities.selectedCase = {
      ...capabilities.cases[0],
      args: {
        path: ".test-artifact/capabilities/approval-probe.txt",
        dryRun: true,
      },
    };
    capabilities.toolCases = [capabilities.selectedCase];
    capabilities.tools = [capabilities.selectedTool];
    selectTool.mockImplementation((toolId: string) => {
      const nextTool = capabilities.tools.find((tool) => tool.id === toolId) ?? null;
      capabilities.selectedTool = nextTool;
      capabilities.toolCases = capabilities.cases.filter((item) => item.toolId === toolId);
      capabilities.selectedCase = capabilities.toolCases[0] ?? null;
    });
    capabilities.readiness = {
      state: "ready" as const,
      reason: "前置条件已满足，可以运行。",
    };
    capabilities.terminalContinuation = null;
    capabilities.terminalSessionId = null;
    capabilities.terminalSummary = null;
    delete (
      capabilities.runState.invocation.approval as {
        resolution?: unknown;
      }
    ).resolution;
  });

  it("builds one catalog with native capability groups and extension sources", () => {
    const externalTool = {
      ...capabilities.selectedTool,
      id: "mcp:github:list_issues",
      title: "List Issues",
      domain: "external_mcp",
      source: "external" as const,
      sourceLabel: "GitHub",
      sourceInfo: {
        kind: "external_mcp" as const,
        label: "External MCP · GitHub",
        settingsPath: "/extensions/connectors",
      },
      externalServerId: "github",
    };

    const groups = buildCapabilityGroups([
      capabilities.selectedTool,
      externalTool,
    ]);

    expect(groups.map((group) => [group.label, group.kind])).toEqual([
      ["Mutation", "native"],
      ["GitHub", "extension"],
    ]);
    expect(filterCapabilityGroups(groups, "native")).toHaveLength(1);
    expect(filterCapabilityGroups(groups, "extension")).toHaveLength(1);
  });

  it("marks a capability group from the backend core admission flag", () => {
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("Core")).toBeInTheDocument();
  });

  it("localizes native group metadata instead of rendering runtime locale text", () => {
    const groups = buildCapabilityGroups(
      [{
        ...capabilities.selectedTool,
        workbench: {
          groupId: "read",
          groupLabel: "阅读",
          groupDescription: "读取工具。",
          groupOrder: 10,
          icon: "file-search",
        },
      }],
      (key) => ({
        "settings.development.capabilities.groups.read.label": "Read",
        "settings.development.capabilities.groups.read.description": "Read and inspect workspace content.",
      }[key] ?? key),
    );

    expect(groups[0]).toMatchObject({
      label: "Read",
      description: "Read and inspect workspace content.",
    });
  });

  it("keeps Browser Tool navigation and details usable without a preset acceptance case", async () => {
    const browserTool = {
      ...capabilities.selectedTool,
      id: "browser_navigate",
      title: "Browser Navigate",
      description: "Navigate within a managed browser session.",
      domain: "browser_action",
      workbench: {
        groupId: "browser",
        groupLabel: "Playwright",
        groupDescription: "Managed Browser tools.",
        groupOrder: 50,
        icon: "mouse-pointer",
      },
    };
    capabilities.tools = [browserTool];
    capabilities.selectedTool = browserTool;
    capabilities.cases = [];
    capabilities.toolCases = [];
    capabilities.selectedCase = null as never;

    const user = userEvent.setup();
    render(<MemoryRouter><CapabilitiesPage /></MemoryRouter>);

    expect(screen.getByText("Browser")).toBeInTheDocument();
    expect(screen.getAllByText("Browser Navigate").length).toBeGreaterThan(0);
    expect(screen.getByText("settings.development.capabilities.noCases")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "工具详情" }));
    expect(screen.getByText("Navigate within a managed browser session.")).toBeInTheDocument();
  });

  it("groups Managed Browser from backend Workbench ownership, separate from Web and 触界", () => {
    const translate = (key: string) =>
      ({
        "settings.development.capabilities.groups.web.label": "Web",
        "settings.development.capabilities.groups.web.description":
          "Access public web information.",
        "settings.development.capabilities.groups.browser.label": "Browser",
        "settings.development.capabilities.groups.browser.description":
          "Inspect and operate an isolated Playwright session managed by Mira.",
      })[key] ?? key;
    const browserTool = {
      ...capabilities.selectedTool,
      id: "browser_snapshot",
      title: "Browser Snapshot",
      domain: "browser_action",
      workbench: {
        groupId: "browser",
        groupLabel: "Playwright",
        groupDescription: "使用系统 Chrome / Edge 的独立 Playwright 浏览器自动化工具。",
        groupOrder: 50,
        icon: "mouse-pointer",
      },
    };
    const webTool = {
      ...capabilities.selectedTool,
      id: "web_search",
      title: "Web Search",
      domain: "web_search",
      workbench: {
        groupId: "web_search",
        groupLabel: "网络搜索",
        groupDescription: "公网实时搜索。",
        groupOrder: 30,
        icon: "globe",
      },
    };
    const attachedTool = {
      ...capabilities.selectedTool,
      id: "browser_attached_look",
      title: "Attached Browser Look",
      domain: "browser_action",
      workbench: {
        groupId: "browser_attached",
        groupLabel: "触界",
        groupDescription: "通过 Chrome Extension 操作用户已连接的真实浏览器。",
        groupOrder: 60,
        icon: "globe",
      },
    };

    const groups = buildCapabilityGroups(
      [browserTool, webTool, attachedTool],
      translate,
    );
    const browserGroup = groups.find((group) => group.id === "native:browser");
    const webGroup = groups.find((group) => group.id === "native:web_search");
    const attachedGroup = groups.find(
      (group) => group.id === "native:browser_attached",
    );

    expect(browserGroup).toMatchObject({
      label: "Browser",
      icon: "mouse-pointer",
      kind: "native",
    });
    expect(browserGroup?.tools.map((tool) => tool.id)).toEqual([
      "browser_snapshot",
    ]);
    expect(webGroup).toMatchObject({ label: "Web" });
    expect(attachedGroup).toMatchObject({ label: "触界" });
    expect(new Set(groups.map((group) => group.id)).size).toBe(groups.length);
  });

  it("renders the real Browser journey steps with invocation ids, approvals and page facts", async () => {
    const navigateTool = {
      ...capabilities.selectedTool,
      id: "browser_navigate",
      title: "Browser Navigate",
      domain: "browser_action",
      workbench: {
        groupId: "browser",
        groupLabel: "Playwright",
        groupDescription: "Managed Browser tools.",
        groupOrder: 50,
        icon: "mouse-pointer",
      },
    };
    const journeyCase = {
      ...capabilities.selectedCase,
      id: "browser-approval-journey",
      toolId: "browser_navigate",
      title: "Browser 连续验收",
      group: "Browser",
      args: {
        url: "https://www.selenium.dev/selenium/web/web-form.html",
      },
      browserJourney: {
        startUrl: "https://www.selenium.dev/selenium/web/web-form.html",
        clickTarget: { role: "button" as const, name: "Submit" },
        assertion: { kind: "title" as const, expected: "Web form - target page" },
      },
    };
    capabilities.tools = [navigateTool];
    capabilities.selectedTool = navigateTool;
    capabilities.cases = [journeyCase];
    capabilities.toolCases = [journeyCase];
    capabilities.selectedCase = journeyCase;
    capabilities.browserJourney = {
      status: "failed",
      handle: null,
      spec: journeyCase.browserJourney,
      steps: [
        {
          id: "navigate",
          toolId: "browser_navigate",
          status: "completed",
          invocationId: "inv-navigate",
          approvalInvocationId: "inv-navigate-pending",
          approvalDecision: "approved",
          resultOk: true,
          sessionId: "session-1",
          page: {
            url: "https://www.selenium.dev/selenium/web/web-form.html",
            title: "Web form",
            snapshotHash: "snapshot-hash",
          },
          ref: null,
          assertion: null,
          error: null,
        },
        {
          id: "snapshot",
          toolId: "browser_snapshot",
          status: "completed",
          invocationId: "inv-snapshot",
          approvalInvocationId: null,
          approvalDecision: null,
          resultOk: true,
          sessionId: "session-1",
          page: {
            url: "https://www.selenium.dev/selenium/web/web-form.html",
            title: "Web form",
            snapshotHash: "snapshot-hash",
          },
          ref: "e40",
          assertion: null,
          error: null,
        },
        {
          id: "click",
          toolId: "browser_click",
          status: "failed",
          invocationId: null,
          approvalInvocationId: "inv-click-pending",
          approvalDecision: "rejected",
          resultOk: false,
          sessionId: null,
          page: null,
          ref: null,
          assertion: null,
          error: {
            code: "navigation_blocked",
            message: "Navigation domain is not allowed",
          },
        },
      ],
      error: {
        code: "navigation_blocked",
        message: "Navigation domain is not allowed",
      },
    };

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    const panel = screen.getByTestId("browser-journey-panel");
    expect(panel).toHaveTextContent("browser_navigate");
    expect(panel).toHaveTextContent("invocation :: inv-snapshot");
    expect(panel).toHaveTextContent("approval_invocation :: inv-navigate-pending");
    expect(panel).toHaveTextContent("result.ok :: true");
    expect(panel).toHaveTextContent("page.title :: Web form");
    expect(panel).toHaveTextContent("snapshot.ref :: e40");
    expect(panel).toHaveTextContent("navigation_blocked");
    expect(panel).toHaveTextContent("Navigation domain is not allowed");

    await user.click(
      screen.getByRole("button", {
        name: "settings.development.capabilities.browserJourney.actions.retry",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "settings.development.capabilities.browserJourney.actions.reset",
      }),
    );
    expect(runSelectedCase).toHaveBeenCalledOnce();
    expect(resetBrowserJourneyRun).toHaveBeenCalledOnce();
  });

  it("shows Managed Browser readiness reason and disables an unavailable case", () => {
    const browserTool = {
      ...capabilities.selectedTool,
      id: "browser_snapshot",
      title: "Browser Snapshot",
      description: "Read a bounded snapshot from the Managed Browser session.",
      domain: "browser_action",
      workbench: {
        groupId: "browser",
        groupLabel: "Playwright",
        groupDescription: "使用系统 Chrome / Edge 的独立 Playwright 浏览器自动化工具。",
        groupOrder: 50,
        icon: "mouse-pointer",
      },
      runtimeReadiness: {
        state: "unavailable" as const,
        reason: "No supported system browser (Chrome or Edge) was found. Playwright is unavailable; use the native Chujie browser when available.",
        code: "browser_runtime_unavailable",
      },
    };
    const browserCase = {
      ...capabilities.selectedCase,
      id: "browser-snapshot-observe",
      toolId: "browser_snapshot",
      title: "读取当前页面快照",
      group: "Browser",
    };
    capabilities.tools = [browserTool];
    capabilities.cases = [browserCase];
    capabilities.toolCases = [browserCase];
    capabilities.selectedTool = browserTool;
    capabilities.selectedCase = browserCase;
    capabilities.readiness = {
      state: "unavailable" as const,
      reason: "No supported system browser (Chrome or Edge) was found. Playwright is unavailable; use the native Chujie browser when available.",
    };

    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getAllByText("Browser").length).toBeGreaterThan(0);
    expect(screen.getByText("No supported system browser (Chrome or Edge) was found. Playwright is unavailable; use the native Chujie browser when available.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "settings.development.capabilities.actions.run",
      }),
    ).toBeDisabled();
  });

  it("exposes source filters for all, native, and extensions", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    const filter = screen.getByRole("combobox");
    await user.click(filter);

    expect(
      screen.getByRole("option", {
        name: "settings.development.capabilities.catalogFilter.all",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", {
        name: "settings.development.capabilities.catalogFilter.native",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", {
        name: "settings.development.capabilities.catalogFilter.extension",
      }),
    ).toBeInTheDocument();
  });


  it("updates rendered tools and cases when switching between native and extension sources", async () => {
    const nativeTool = capabilities.selectedTool;
    const extensionTool = {
      ...nativeTool,
      id: "mcp:github:list_issues",
      title: "List Issues",
      domain: "external_mcp",
      source: "external" as const,
      sourceLabel: "GitHub",
      sourceInfo: {
        kind: "external_mcp" as const,
        label: "External MCP · GitHub",
        settingsPath: "/extensions/connectors",
      },
      externalServerId: "github",
    };
    const extensionCase = {
      ...capabilities.selectedCase,
      id: "external-mcp-github-list_issues",
      toolId: extensionTool.id,
      title: "列出 GitHub Issue",
      group: "External MCP",
    };
    capabilities.tools = [nativeTool, extensionTool];
    capabilities.cases = [capabilities.selectedCase, extensionCase];
    capabilities.toolCases = [capabilities.selectedCase];

    const user = userEvent.setup();
    const { rerender } = render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("写入审批边界")).toBeInTheDocument();
    expect(screen.queryByText("列出 GitHub Issue")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", {
      name: "settings.development.capabilities.catalogFilter.extension",
    }));
    rerender(<MemoryRouter><CapabilitiesPage /></MemoryRouter>);

    expect(screen.getByText("列出 GitHub Issue")).toBeInTheDocument();
    expect(screen.queryByText("写入审批边界")).not.toBeInTheDocument();

    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", {
      name: "settings.development.capabilities.catalogFilter.native",
    }));
    rerender(<MemoryRouter><CapabilitiesPage /></MemoryRouter>);

    expect(screen.getByText("写入审批边界")).toBeInTheDocument();
    expect(screen.queryByText("列出 GitHub Issue")).not.toBeInTheDocument();
  });

  it("hides a stale native selection when the active source filter has no tools", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("写入审批边界")).toBeInTheDocument();

    await user.click(screen.getByRole("combobox"));
    await user.click(
      screen.getByRole("option", {
        name: "settings.development.capabilities.catalogFilter.extension",
      }),
    );

    expect(screen.queryByText("写入审批边界")).not.toBeInTheDocument();
    expect(
      screen.getByText("settings.development.capabilities.noMatchingTools"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("settings.development.capabilities.noCases"),
    ).toBeInTheDocument();
    const emptyMain = screen.getByText("settings.development.capabilities.noCases").closest("main");
    expect(emptyMain).not.toBeNull();
    expect(emptyMain?.querySelector('[class*="rounded"], [class*="border"], [class*="shadow"]')).toBeNull();

    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", {
      name: "settings.development.capabilities.catalogFilter.all",
    }));

    expect(screen.getByText("写入审批边界")).toBeInTheDocument();
    expect(screen.queryByText("settings.development.capabilities.noCases")).not.toBeInTheDocument();
  });

  it("keeps the canonical case input read-only in a detail drawer and exposes the real approval state", async () => {
    const requestAnimationFrameSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => {
        callback(0);
        return 1;
      });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("写入审批边界")).toBeInTheDocument();
    expect(screen.queryByText(/approval-probe\.txt/)).not.toBeInTheDocument();

    const approveButton = screen.getByRole("button", {
      name: "[Y] settings.development.capabilities.approvalTui.approve",
    });
    await waitFor(() => expect(approveButton).toHaveFocus());

    await user.click(
      screen.getByRole("button", {
        name: "settings.development.capabilities.actions.viewCase",
      }),
    );

    expect(screen.getAllByText("写入审批边界")).toHaveLength(2);
    expect(screen.getByText(/approval-probe\.txt/)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getAllByText("Approval required")).toHaveLength(2);
    expect(screen.getByText("scope :: workspace.write")).toBeInTheDocument();
    expect(
      screen.getAllByText(
        "settings.development.capabilities.invocation.awaiting_approval",
      ),
    ).toHaveLength(2);
    expect(screen.queryByText("inv-approval")).not.toBeInTheDocument();
    expect(
      screen.getByText("settings.development.capabilities.consoleTabs.interaction"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Native")).not.toBeInTheDocument();
    expect(
      screen.queryByText("settings.development.capabilities.catalogKind.native"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("settings.development.capabilities.catalogFilter.native"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Trace")).toBeInTheDocument();
    expect(screen.getByText("Source")).toBeInTheDocument();

    const rejectButton = screen.getByRole("button", {
      name: "[N] settings.development.capabilities.approvalTui.reject",
    });

    fireEvent.keyDown(approveButton, { key: "y" });
    expect(resolveApproval).toHaveBeenCalledWith("approved");

    fireEvent.keyDown(rejectButton, { key: "n" });
    expect(resolveApproval).toHaveBeenCalledWith("rejected");
    requestAnimationFrameSpy.mockRestore();
  });

  it("keeps the Tool summary compact and opens raw details only on demand", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(
      screen
        .getAllByLabelText("settings.development.capabilities.readiness.ready")
        .some((element) => !element.closest('[aria-hidden="true"]')),
    ).toBe(true);
    expect(screen.queryByText("Write workspace files.", { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    expect(
      document.querySelector(
        '[data-tooltip-content="Create and modify workspace content."]',
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "工具详情",
      }),
    );

    expect(screen.getByText("Write workspace files.", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("Native")).toBeInTheDocument();
  });

  it("shows web search configuration in the tool details tab", async () => {
    const webSearchTool = {
      ...capabilities.selectedTool,
      id: "web_search",
      title: "Web Search",
      description: "Search the public web.",
      domain: "web_search",
      capabilities: {
        sideEffect: "network" as const,
        requiresApproval: false,
        networkAccess: true,
      },
    };
    const webSearchCase = {
      ...capabilities.selectedCase,
      id: "web-search-basic",
      toolId: "web_search",
      title: "基础搜索",
      group: "Native",
    };
    capabilities.selectedTool = webSearchTool;
    capabilities.selectedCase = webSearchCase;
    capabilities.tools = [webSearchTool];
    capabilities.cases = [webSearchCase];
    capabilities.toolCases = [webSearchCase];

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole("button", { name: "工具详情" }));
    const configTab = screen.getByRole("tab", {
      name: "settings.development.capabilities.detailTabs.config",
    });
    expect(configTab).toBeInTheDocument();
    await user.click(configTab);
    expect(screen.getByDisplayValue("saved-key")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: "settings.development.capabilities.config.save",
      }),
    );
    expect(webSearchConfigState.save).toHaveBeenCalledOnce();
    await waitFor(() => expect(capabilities.refresh).toHaveBeenCalledOnce());
  });

  it("shows persistent Terminal controls on the sidebar Capability surface", async () => {
    const user = userEvent.setup();
    const terminalTool = {
      ...capabilities.selectedTool,
      id: "terminal",
      title: "Terminal",
      domain: "terminal",
      capabilities: {
        sideEffect: "process" as const,
        requiresApproval: true,
        workspaceBound: true,
        longRunning: true,
      },
    };
    const terminalCase = {
      ...capabilities.selectedCase,
      id: "terminal-persistent-start",
      toolId: "terminal",
      title: "持久任务",
      group: "Terminal",
    };
    capabilities.tools = [terminalTool];
    capabilities.cases = [terminalCase];
    capabilities.toolCases = [terminalCase];
    capabilities.selectedTool = terminalTool;
    capabilities.selectedCase = terminalCase;
    capabilities.terminalContinuation = {
      continuationId: "continuation-1",
      nextOutputOffset: 12,
      outputLimitBytes: 4096,
    };
    capabilities.terminalSessionId = "session-1";
    capabilities.terminalSummary = {
      command: "node persistent.js",
      cwd: "/workspace",
      sessionId: "session-1",
      state: "running",
      continuationId: "continuation-1",
      continuationAvailable: true,
      nextOutputOffset: 12,
      outputLimitBytes: 4096,
    };

    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getByText("session :: session-1")).toBeInTheDocument();
    expect(screen.getByText("state :: running")).toBeInTheDocument();

    await user.click(screen.getByRole("button", {
      name: "settings.development.capabilities.actions.continueOutput",
    }));
    await user.click(screen.getByRole("button", {
      name: "settings.development.capabilities.actions.inspectStatus",
    }));
    await user.click(screen.getByRole("button", {
      name: "settings.development.capabilities.actions.stopTerminal",
    }));

    expect(runTerminalContinuation).toHaveBeenCalledOnce();
    expect(runTerminalStatus).toHaveBeenCalledOnce();
    expect(runTerminalStop).toHaveBeenCalledOnce();
  });

  it("keeps persistent Terminal controls renderable when the latest status has no summary", () => {
    const terminalTool = {
      ...capabilities.selectedTool,
      id: "terminal",
      title: "Terminal",
      domain: "terminal",
      capabilities: {
        sideEffect: "process" as const,
        requiresApproval: true,
        workspaceBound: true,
        longRunning: true,
      },
    };
    const terminalCase = {
      ...capabilities.selectedCase,
      id: "terminal-persistent-start",
      toolId: "terminal",
      title: "持久任务",
      group: "Terminal",
    };
    capabilities.tools = [terminalTool];
    capabilities.cases = [terminalCase];
    capabilities.toolCases = [terminalCase];
    capabilities.selectedTool = terminalTool;
    capabilities.selectedCase = terminalCase;
    capabilities.terminalSessionId = "session-1";
    capabilities.terminalContinuation = {
      continuationId: "continuation-1",
      nextOutputOffset: 24,
      outputLimitBytes: 4096,
    };
    capabilities.terminalSummary = null;

    expect(() =>
      render(
        <MemoryRouter>
          <CapabilitiesPage />
        </MemoryRouter>,
      ),
    ).not.toThrow();

    expect(screen.getByText("session :: session-1")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "settings.development.capabilities.actions.continueOutput",
      }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", {
        name: "settings.development.capabilities.actions.inspectStatus",
      }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", {
        name: "settings.development.capabilities.actions.stopTerminal",
      }),
    ).toBeEnabled();
  });

  it("does not render navigation buttons in the Tool surface", () => {
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("button", {
        name: "settings.development.capabilities.actions.settings",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "settings.development.capabilities.actions.manual",
      }),
    ).not.toBeInTheDocument();
  });

  it("keeps Unavailable informational without a settings jump button", () => {
    capabilities.readiness = {
      state: "unavailable" as const,
      reason: "未选择 Workspace",
      settingsPath: "/extensions/capabilities",
    };

    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(
      screen.queryByRole("button", {
        name: "settings.development.capabilities.actions.settings",
      }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("未选择 Workspace").length).toBeGreaterThan(0);
  });

  it("resizes the result pane by drag and caps it at half the viewport", () => {
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    const resizeSlider = screen.getByRole("slider", {
      name: "settings.development.capabilities.actions.resizeResult",
    });
    const maxBodyHeight = Math.max(140, Math.floor(window.innerHeight * 0.5 - 44));

    expect(resizeSlider).toHaveAttribute("aria-valuenow", "260");
    expect(resizeSlider).toHaveAttribute(
      "aria-valuemax",
      String(maxBodyHeight),
    );

    fireEvent.keyDown(resizeSlider, { key: "ArrowUp" });
    expect(resizeSlider).toHaveAttribute("aria-valuenow", "276");

    fireEvent.pointerDown(resizeSlider);
    fireEvent(
      window,
      new MouseEvent("pointermove", { clientY: -1000, bubbles: true }),
    );
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true }));

    expect(resizeSlider).toHaveAttribute(
      "aria-valuenow",
      String(maxBodyHeight),
    );
  });

  it("runs the case directly from its compact card", async () => {
    Object.assign(capabilities.runState.invocation.approval, {
      resolution: {
        decision: "rejected",
        resolvedAt: "2026-10-05T00:00:01.000Z",
      },
    });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole("button", {
        name: "settings.development.capabilities.actions.run",
      }),
    );

    expect(runCase).toHaveBeenCalledOnce();
    expect(runCase).toHaveBeenCalledWith("core-approval-boundary");
    expect(runSelectedCase).not.toHaveBeenCalled();
  });

  it("removes row separators from the main TUI output", () => {
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    const interactionRegion = screen.getByRole("region", {
      name: "settings.development.capabilities.consoleTabs.interaction",
    });
    expect(interactionRegion.querySelectorAll('[class*="border-b"]').length).toBe(0);
  });

  it("does not render the acceptance cases heading", () => {
    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(
      screen.queryByText("settings.development.capabilities.cases"),
    ).not.toBeInTheDocument();
    const casesSection = screen.getByText("写入审批边界").closest("section");
    expect(casesSection?.firstElementChild).not.toHaveClass("items-center");
  });

  it("keeps the tool tabs visible while scrolling and uses three case columns from medium widths", () => {
    const additionalCases = [
      {
        ...capabilities.selectedCase,
        id: "case-two",
        title: "第二个验收用例",
      },
      {
        ...capabilities.selectedCase,
        id: "case-three",
        title: "第三个验收用例",
      },
    ];
    capabilities.toolCases = [capabilities.selectedCase, ...additionalCases];

    render(
      <MemoryRouter>
        <CapabilitiesPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole("tablist").parentElement?.parentElement?.parentElement).toHaveClass(
      "sticky",
      "top-0",
    );
    expect(screen.getByText("写入审批边界").closest('[class*="grid"]')).toHaveClass(
      "md:grid-cols-3",
    );
  });
});
