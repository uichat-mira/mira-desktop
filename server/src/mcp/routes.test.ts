import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import mcpRoutes from "./routes.js";
import {
  clearHarnessRegistry,
  getToolImplementation,
  registerTool,
} from "../harness/registry.js";
import {
  clearHarnessInvocations,
  getHarnessInvocation,
} from "../harness/invocations.js";
import { resetHarnessRuntime } from "./bootstrap.js";
import { clearWorkspaceSelection } from "./workspace.js";
import { clearExternalMcpServers } from "./external.js";
import { clearToolLabBrowserRuns, createToolLabBrowserRun } from "./tool-lab-browser-runs.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { getLoggerConfig } from "@/logger";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { integrationCapabilitiesRepository } from "@/db/repositories/integration-capabilities.repository.js";
import { integrationInstancesRepository } from "@/db/repositories/integration-instances.repository.js";
import { wecomSettingsRepository } from "@/db/repositories/wecom-settings.repository.js";
import { resolveWecomConfig } from "@/integrations/wecom/config.js";
import {
  createTimestampedTestArtifactPath,
} from "@/test-support/artifacts.js";
import { createComputerUseBrowserTools } from "./tools/browser-tools.tool.js";
import { ToolApprovalRequiredError } from "./core/errors.js";
import type { ToolImplementation } from "./core/definitions.js";

// Represents the legacy pending browser invocation at the execution boundary.
// Current browser calls use the real policy and never require this gate.
const legacyBrowserApprovalFixture = (tool: ToolImplementation): ToolImplementation =>
  tool.definition.id !== "browser_navigate" ? tool : {
    ...tool,
    execute: context => {
      if (!context.approval?.granted) throw new ToolApprovalRequiredError("Legacy pending browser approval");
      return tool.execute(context);
    },
  };
import {
  browserAttachedActTool,
  browserAttachedBrowseTool,
  browserAttachedLookTool,
  browserAttachedTransferTool,
} from "./tools/browser-attached.tool.js";

type StdioMockHandler = (request: {
  method?: string;
  params?: Record<string, unknown>;
}) => {
  result?: unknown;
  error?: { code?: number; message?: string };
} | null;

const stdioMockHandlers: StdioMockHandler[] = [];

const encodeStdioFrame = (payload: unknown) => {
  return Buffer.from(`${JSON.stringify(payload)}\n`, "utf8");
};

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: vi.fn((_command: string, _args: string[]) => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const stdin = new PassThrough();
      const exitHandlers: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
      const errorHandlers: Array<(error: Error) => void> = [];
      const handler = stdioMockHandlers.shift();
      let buffer = "";
      let killed = false;

      const processMock = {
        stdout,
        stderr,
        stdin,
        killed,
        kill: vi.fn(() => {
          killed = true;
          processMock.killed = true;
          for (const exitHandler of exitHandlers) {
            exitHandler(0, null);
          }
          return true;
        }),
        on: vi.fn((event: string, callback: (...args: unknown[]) => void) => {
          if (event === "exit") {
            exitHandlers.push(callback as (code: number | null, signal: NodeJS.Signals | null) => void);
          }
          if (event === "error") {
            errorHandlers.push(callback as (error: Error) => void);
          }
          return processMock;
        }),
      };

      stdin.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        while (true) {
          const newlineIndex = buffer.indexOf("\n");
          if (newlineIndex === -1) {
            return;
          }

          const line = buffer.slice(0, newlineIndex).trim();
          buffer = buffer.slice(newlineIndex + 1);
          if (!line) {
            continue;
          }

          let request: { id?: string | number; method?: string; params?: Record<string, unknown> };
          try {
            request = JSON.parse(line) as {
              id?: string | number;
              method?: string;
              params?: Record<string, unknown>;
            };
          } catch (error) {
            for (const errorHandler of errorHandlers) {
              errorHandler(error instanceof Error ? error : new Error(String(error)));
            }
            return;
          }

          const response = handler?.({
            method: request.method,
            params: request.params,
          });
          if (request.id !== undefined && response) {
            stdout.write(
              encodeStdioFrame({
                jsonrpc: "2.0",
                id: request.id,
                ...(response.error ? { error: response.error } : { result: response.result }),
              }),
            );
          }
        }
      });

      return processMock;
    }),
  };
});

const tempRoot = createTimestampedTestArtifactPath("workspace", "rag-demo-mcp-routes");
const tempDatabasePath = createTimestampedTestArtifactPath("db", "rag-demo-mcp-routes", ".sqlite");

const originalWebSearchEnv = {
  TAVILY_API_KEY: process.env.TAVILY_API_KEY,
  SEARXNG_BASE_URL: process.env.SEARXNG_BASE_URL,
};

const restoreWebSearchEnv = () => {
  for (const [key, value] of Object.entries(originalWebSearchEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

const createToolLabApp = async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async (request) => {
    const raw = request.headers["x-test-user"];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value === undefined) return;
    const id = Number(value);
    request.authUser = {
      id,
      username: `user-${id}`,
      role: "user",
    };
  });
  await app.register(mcpRoutes);
  return app;
};

describe("mcp routes", () => {
  beforeEach(() => {
    fs.mkdirSync(tempRoot, { recursive: true });
    process.env.UI_CHAT_WORKSPACE_ROOT = tempRoot;
    process.env.DATABASE_URL = `file:${tempDatabasePath}`;
    delete process.env.TAVILY_API_KEY;
    delete process.env.SEARXNG_BASE_URL;
    clearHarnessRegistry();
    clearHarnessInvocations();
    resetHarnessRuntime();
    clearWorkspaceSelection();
    clearExternalMcpServers();
    clearToolLabBrowserRuns();
    vi.unstubAllGlobals();
    stdioMockHandlers.length = 0;
    initializeModelConfigDatabase();
    initializeKnowledgeBaseDatabase();
    wecomSettingsRepository.initialize();
    integrationInstancesRepository.initialize();
    integrationCapabilitiesRepository.initialize();
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    delete process.env.DATABASE_URL;
    delete process.env.UI_CHAT_DATABASE_DIR;
    delete process.env.UI_CHAT_WORKSPACE_ROOT;
    restoreWebSearchEnv();
    clearWorkspaceSelection();
    vi.unstubAllGlobals();
    stdioMockHandlers.length = 0;
  });

  it("keeps native Office tools out of direct MCP enumeration and execution", async () => {
    const app = await createToolLabApp();
    try {
      expect(getToolImplementation("office_document")).toBeDefined();
      expect(getToolImplementation("office_pdf")).toBeDefined();
      for (const url of ["/mcp/tools", "/mcp/tools?source=agent_intent"]) {
        const response = await app.inject({ method: "GET", url, headers: {"x-test-user":"1"} });
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toContain('"id":"office_document"');
        expect(response.body).not.toContain('"id":"office_pdf"');
        expect(response.body).not.toContain('"id":"office_presentation"');
        expect(response.body).not.toContain('"id":"office_spreadsheet"');
      }
      for (const url of ["/mcp/invocations", "/mcp/invocations/stream"]) {
        for (const toolId of ["office_document","office_pdf","office_presentation","office_spreadsheet"]) {
          const response = await app.inject({ method: "POST", url, headers: {"x-test-user":"1"},
            payload: {toolId,args:{operation:"create",outputPath:"forged.docx",title:"No"}} });
          expect(response.statusCode).toBe(404);
        }
      }
      expect(fs.existsSync(path.join(tempRoot,"forged.docx"))).toBe(false);
    } finally { await app.close(); }
  });

  it("lists tools/resources and streams invocation events", async () => {
    fs.writeFileSync(path.join(tempRoot, "a.txt"), "hello");
    createComputerUseBrowserTools({
      observe: async () => ({ ok: true }),
      act: async () => ({ ok: true }),
      assert: async () => ({ ok: true }),
    } as never).forEach(registerTool);
    [
      browserAttachedLookTool,
      browserAttachedBrowseTool,
      browserAttachedActTool,
      browserAttachedTransferTool,
    ].forEach(registerTool);

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const workspaceResponse = await app.inject({
      method: "GET",
      url: "/mcp/workspace",
    });
    expect(workspaceResponse.statusCode).toBe(200);
    expect((workspaceResponse.json() as { data: { rootPath: string } }).data.rootPath).toBe(
      tempRoot,
    );

    const toolsResponse = await app.inject({
      method: "GET",
      url: "/mcp/tools",
    });
    expect(toolsResponse.statusCode).toBe(200);
    const toolIds = (toolsResponse.json() as { data: Array<{ id: string }> }).data.map(
      (tool) => tool.id,
    );
    expect(toolIds).toEqual(
      expect.arrayContaining(["read", "list", "glob", "grep"]),
    );
    expect(toolIds).not.toEqual(
      expect.arrayContaining([
        "read_discover",
        "read_open",
        "read_list",
        "read_locate",
        "read_extract",
        "read_slice",
      ]),
    );
    const readTool = (toolsResponse.json() as {
      data: Array<{
        id: string;
        domain: string;
        workbench?: {
          groupId: string;
          groupLabel: string;
          groupDescription: string;
          groupOrder: number;
          icon: string;
          defaultArgs?: Record<string, unknown>;
        };
      }>;
    }).data.find((tool) => tool.id === "read");
    expect(readTool?.workbench).toMatchObject({
      groupId: "read",
      groupLabel: "阅读",
      groupOrder: 10,
      icon: "file-search",
    });

    expect(
      (toolsResponse.json() as {
        data: Array<{
          id: string;
          runtimeReadiness?: { state: string; reason: string; code?: string };
        }>;
      }).data.find((tool) => tool.id === "read")?.runtimeReadiness,
    ).toMatchObject({
      state: "ready",
    });

    const registeredWebSearch = (toolsResponse.json() as {
      data: Array<{
        id: string;
        runtimeReadiness?: { state: string; reason: string; code?: string };
      }>;
    }).data.find((tool) => tool.id === "web_search");
    expect(registeredWebSearch?.runtimeReadiness).toMatchObject({
      state: "unavailable",
      code: "web_search_provider_unavailable",
    });

    const agentToolsResponse = await app.inject({
      method: "GET",
      url: "/mcp/tools?source=agent_intent",
    });
    expect(agentToolsResponse.statusCode).toBe(200);
    expect(
      (agentToolsResponse.json() as { data: Array<{ id: string }> }).data.map(
        (tool) => tool.id,
      ),
    ).not.toContain("web_search");

    const browserTools = (toolsResponse.json() as {
      data: Array<{
        id: string;
        domain: string;
        workbench?: { groupId: string };
      }>;
    }).data.filter((tool) => tool.domain === "browser_action");
    expect(
      browserTools
        .filter((tool) => tool.workbench?.groupId === "browser")
        .map((tool) => tool.id)
        .sort(),
    ).toEqual([
      "browser_assert",
      "browser_click",
      "browser_fill",
      "browser_navigate",
      "browser_press_key",
      "browser_screenshot",
      "browser_scroll",
      "browser_select_option",
      "browser_snapshot",
      "browser_tab_select",
      "browser_tabs_list",
      "browser_wait_for",
    ]);
    expect(
      browserTools
        .filter((tool) => tool.workbench?.groupId === "browser_attached")
        .map((tool) => tool.id)
        .sort(),
    ).toEqual(
      [
        "browser_attached_act",
        "browser_attached_browse",
        "browser_attached_look",
        "browser_attached_transfer",
      ],
    );

    const resourceReadResponse = await app.inject({
      method: "POST",
      url: "/mcp/resources/workspace/read",
      payload: {
        path: "a.txt",
      },
    });
    expect(resourceReadResponse.statusCode).toBe(200);

    const streamResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations/stream",
      payload: {
        toolId: "edit",
        args: {
          path: "a.txt",
          edits: [{ oldText: "hello", newText: "world" }],
        },
      },
    });

    expect(streamResponse.statusCode).toBe(200);
    expect(streamResponse.body).toContain("invocation:start");
    expect(streamResponse.body).toContain("invocation:approval_required");
    expect(streamResponse.body).toContain('"status":"awaiting_approval"');

    const streamEvents = streamResponse.body
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as { type: string; invocationId?: string });
    const editInvocationId = streamEvents.find(
      (event) => event.type === "invocation:start",
    )?.invocationId;
    expect(editInvocationId).toBeTruthy();

    const invalidApprovalResponse = await app.inject({
      method: "POST",
      url: `/mcp/invocations/${editInvocationId}/approval`,
      payload: {
        decision: "reject",
        toolId: "edit",
        args: {
          path: "a.txt",
          edits: [{ oldText: "hello", newText: "world" }],
        },
      },
    });
    expect(invalidApprovalResponse.statusCode).toBe(400);
    expect(fs.readFileSync(path.join(tempRoot, "a.txt"), "utf8")).toBe("hello");

    const approvedResponse = await app.inject({
      method: "POST",
      url: `/mcp/invocations/${editInvocationId}/approval`,
      payload: {
        decision: "approved",
        toolId: "edit",
        args: {
          path: "a.txt",
          edits: [{ oldText: "hello", newText: "world" }],
        },
      },
    });
    expect(approvedResponse.statusCode).toBe(200);
    expect(
      (
        approvedResponse.json() as {
          data: {
            originalInvocation: { status: string };
            resumedInvocation: { status: string } | null;
          };
        }
      ).data,
    ).toMatchObject({
      originalInvocation: { status: "completed" },
      resumedInvocation: { status: "completed" },
    });
    expect(fs.readFileSync(path.join(tempRoot, "a.txt"), "utf8")).toBe("world");

    const rejectedStreamResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations/stream",
      payload: {
        toolId: "edit",
        args: {
          path: "a.txt",
          edits: [{ oldText: "world", newText: "rejected-change" }],
        },
      },
    });
    const rejectedEvents = rejectedStreamResponse.body
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as { type: string; invocationId?: string });
    const rejectedInvocationId = rejectedEvents.find(
      (event) => event.type === "invocation:start",
    )?.invocationId;
    expect(rejectedInvocationId).toBeTruthy();

    const rejectedResponse = await app.inject({
      method: "POST",
      url: `/mcp/invocations/${rejectedInvocationId}/approval`,
      payload: {
        decision: "rejected",
        toolId: "edit",
        args: {
          path: "a.txt",
          edits: [{ oldText: "world", newText: "rejected-change" }],
        },
      },
    });
    expect(rejectedResponse.statusCode).toBe(200);
    expect(
      (
        rejectedResponse.json() as {
          data: {
            originalInvocation: { status: string };
            resumedInvocation: null;
          };
        }
      ).data,
    ).toMatchObject({
      originalInvocation: { status: "cancelled" },
      resumedInvocation: null,
    });
    expect(fs.readFileSync(path.join(tempRoot, "a.txt"), "utf8")).toBe("world");

    const globResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations",
      payload: {
        toolId: "glob",
        args: {
          pattern: "*a*",
          path: ".",
        },
      },
    });
    expect(globResponse.statusCode).toBe(200);

    const globInvocationId = (
      globResponse.json() as { data: { id: string } }
    ).data.id;
      const traceResponse = await app.inject({
        method: "GET",
        url: `/mcp/invocations/${globInvocationId}/trace`,
      });
      expect(traceResponse.statusCode).toBe(200);
      expect((traceResponse.json() as {
        data: {
          invocationId: string;
          spans: unknown[];
          debugView?: {
            invocationId: string;
            spanCount: number;
          };
        };
      }).data)
        .toMatchObject({
          invocationId: globInvocationId,
          debugView: {
            invocationId: globInvocationId,
          },
        });

    await app.close();
  }, 15_000);

  it("resets Tool Lab fixtures and freezes the managed workspace across approval replay", async () => {
    delete process.env.UI_CHAT_WORKSPACE_ROOT;
    const appDataRoot = path.join(tempRoot, "tool-lab-app-data");
    process.env.UI_CHAT_DATABASE_DIR = appDataRoot;

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const managedWorkspaceResponse = await app.inject({
      method: "GET",
      url: "/mcp/tool-lab/workspace/managed",
    });
    expect(managedWorkspaceResponse.statusCode).toBe(200);
    expect(
      (
        managedWorkspaceResponse.json() as {
          data: { rootPath: string; source: string };
        }
      ).data.source,
    ).toBe("managed");

    const resetResponse = await app.inject({
      method: "POST",
      url: "/mcp/tool-lab/fixtures/platform-read-success/reset",
    });
    expect(resetResponse.statusCode).toBe(200);
    const resetData = (
      resetResponse.json() as {
        data: {
          fixtureId: string;
          workspace: { rootPath: string; source: string };
          fixtureRoot: string;
        };
      }
    ).data;
    expect(resetData.fixtureId).toBe("platform-read-success");
    expect(resetData.workspace.source).toBe("managed");
    expect(fs.statSync(resetData.workspace.rootPath).isDirectory()).toBe(true);

    const fixturePath = ".tool-lab-fixtures/platform-read-success/input.txt";
    const readResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations",
      payload: {
        toolId: "read",
        args: { path: fixturePath },
        workspaceContext: "tool_lab_managed",
      },
    });
    expect(readResponse.statusCode).toBe(200);
    expect(
      (readResponse.json() as { data: { status: string } }).data.status,
    ).toBe("completed");

    const missingResetResponse = await app.inject({
      method: "POST",
      url: "/mcp/tool-lab/fixtures/platform-read-missing/reset",
    });
    expect(missingResetResponse.statusCode).toBe(200);

    const missingReadResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations",
      payload: {
        toolId: "read",
        args: {
          path: ".tool-lab-fixtures/platform-read-missing/missing.txt",
        },
        workspaceContext: "tool_lab_managed",
      },
    });
    expect(missingReadResponse.statusCode).toBe(200);
    expect(
      (missingReadResponse.json() as {
        data: {
          status: string;
          error?: { message?: string; failureCode?: string };
        };
      }).data,
    ).toMatchObject({
      status: "failed",
      error: {
        message: expect.any(String),
        failureCode: expect.any(String),
      },
    });

    const mutationResetResponse = await app.inject({
      method: "POST",
      url: "/mcp/tool-lab/fixtures/file-mutation/reset",
    });
    expect(mutationResetResponse.statusCode).toBe(200);
    const mutationFixturePath =
      ".tool-lab-fixtures/file-mutation/created.txt";
    const mutationArgs = {
      path: mutationFixturePath,
      content: "created by Mira Tool Lab\n",
    };

    const approvalStream = await app.inject({
      method: "POST",
      url: "/mcp/invocations/stream",
      payload: {
        toolId: "write",
        args: mutationArgs,
        workspaceContext: "tool_lab_managed",
      },
    });
    expect(approvalStream.body).toContain("invocation:approval_required");

    const approvalEvents = approvalStream.body
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as { type: string; invocationId?: string });
    const approvalInvocationId = approvalEvents.find(
      (event) => event.type === "invocation:start",
    )?.invocationId;
    expect(approvalInvocationId).toBeTruthy();

    const otherRoot = path.join(tempRoot, "other-workspace");
    fs.mkdirSync(otherRoot, { recursive: true });
    const selectResponse = await app.inject({
      method: "POST",
      url: "/mcp/workspace/select",
      payload: { rootPath: otherRoot },
    });
    expect(selectResponse.statusCode).toBe(200);

    const approvalResponse = await app.inject({
      method: "POST",
      url: `/mcp/invocations/${approvalInvocationId}/approval`,
      payload: {
        decision: "approved",
        toolId: "write",
        args: mutationArgs,
      },
    });
    expect(approvalResponse.statusCode).toBe(200);
    expect(
      fs.readFileSync(
        path.join(resetData.workspace.rootPath, mutationFixturePath),
        "utf8",
      ),
    ).toBe("created by Mira Tool Lab\n");
    expect(fs.readdirSync(otherRoot)).toEqual([]);

    const secondReset = await app.inject({
      method: "POST",
      url: "/mcp/tool-lab/fixtures/file-mutation/reset",
    });
    expect(secondReset.statusCode).toBe(200);
    expect(
      fs.existsSync(path.join(resetData.workspace.rootPath, mutationFixturePath)),
    ).toBe(false);

    const unknownFixture = await app.inject({
      method: "POST",
      url: "/mcp/tool-lab/fixtures/not-registered/reset",
    });
    expect(unknownFixture.statusCode).toBe(400);

    await app.close();
  });

  it("allows selecting workspace root explicitly", async () => {
    const manualRoot = path.join(tempRoot, "manual-root");
    fs.mkdirSync(manualRoot, { recursive: true });

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const selectResponse = await app.inject({
      method: "POST",
      url: "/mcp/workspace/select",
      payload: {
        rootPath: manualRoot,
      },
    });

    expect(selectResponse.statusCode).toBe(200);
    expect((selectResponse.json() as { data: { rootPath: string; source: string } }).data).toMatchObject({
      rootPath: manualRoot,
      source: "selected",
    });

    await app.close();
  });

  it("persists web search config through mcp routes", async () => {
    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const initialResponse = await app.inject({
      method: "GET",
      url: "/mcp/web-search/config",
    });
    expect(initialResponse.statusCode).toBe(200);
    expect((initialResponse.json() as { data: { apiKey: string; baseUrl: string; maxResults: number } }).data).toEqual({
      apiKey: "",
      baseUrl: "",
      maxResults: 4,
    });

    const saveResponse = await app.inject({
      method: "PUT",
      url: "/mcp/web-search/config",
      payload: {
        apiKey: "tavily-key",
        baseUrl: "http://localhost:8080/",
      },
    });
    expect(saveResponse.statusCode).toBe(200);
    expect((saveResponse.json() as { data: { apiKey: string; baseUrl: string; maxResults: number } }).data).toEqual({
      apiKey: "tavily-key",
      baseUrl: "http://localhost:8080",
      maxResults: 4,
    });

    const reloadedResponse = await app.inject({
      method: "GET",
      url: "/mcp/web-search/config",
    });
    expect(reloadedResponse.statusCode).toBe(200);
    expect((reloadedResponse.json() as { data: { apiKey: string; baseUrl: string; maxResults: number } }).data).toEqual({
      apiKey: "tavily-key",
      baseUrl: "http://localhost:8080",
      maxResults: 4,
    });

    await app.close();
  });

  it("persists WeCom config through instance and capability resources", async () => {
    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const initialResponse = await app.inject({
      method: "GET",
      url: "/mcp/wecom/config",
    });
    expect(initialResponse.statusCode).toBe(200);

    const saveResponse = await app.inject({
      method: "PUT",
      url: "/mcp/wecom/config",
      payload: {
        corpId: "ww-demo",
        agentId: "1000001",
        appSecret: "app-secret",
        contactsSecret: "contacts-secret",
        robotWebhookUrl:
          "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
        robotWebhookSecret: "webhook-secret",
        smartRobotBotId: "bot-123",
        smartRobotSecret: "bot-secret",
        smartRobotKnowledgeBaseId: "default",
        smartRobotReplyMode: "send",
      },
    });
    expect(saveResponse.statusCode).toBe(200);
    expect(
      (saveResponse.json() as {
        data: {
          corpId: string;
          robotWebhookUrl: string;
          smartRobotBotId: string;
          smartRobotReplyMode: string;
        };
      }).data,
    ).toMatchObject({
      corpId: "ww-demo",
      robotWebhookUrl:
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
      smartRobotBotId: "bot-123",
      smartRobotReplyMode: "send",
    });

    const resolved = resolveWecomConfig();
    expect(resolved).toMatchObject({
      corpId: "ww-demo",
      agentId: "1000001",
      appSecret: "app-secret",
      contactsSecret: "contacts-secret",
      robotWebhookUrl:
        "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
      robotWebhookSecret: "webhook-secret",
      smartRobotBotId: "bot-123",
      smartRobotSecret: "bot-secret",
      smartRobotKnowledgeBaseId: "default",
      smartRobotReplyMode: "send",
    });

    const defaultInstance = integrationInstancesRepository.getDefault("wecom");
    expect(defaultInstance).toBeTruthy();
    expect(defaultInstance).toMatchObject({
      externalTenantId: "ww-demo",
      config: {
        corpId: "ww-demo",
        agentId: "1000001",
        appSecret: "app-secret",
        contactsSecret: "contacts-secret",
      },
    });

    const capabilities = integrationCapabilitiesRepository.listByInstance(
      defaultInstance!.id,
    );
    expect(capabilities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "wecom.webhook_robot",
          config: {
            webhookUrl:
              "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key",
            webhookSecret: "webhook-secret",
          },
        }),
        expect.objectContaining({
          type: "wecom.smart_robot",
          knowledgeBaseId: "default",
          config: {
            botId: "bot-123",
            secret: "bot-secret",
            replyMode: "send",
          },
        }),
      ]),
    );

    await app.close();
  });

  it("lists marketplace MCP servers through the registry adapter", async () => {
    const seenUrls: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      seenUrls.push(String(url));
      return new Response(
        JSON.stringify({
          servers: [
            {
              server: {
                name: "example.com/search",
                title: "Example Search",
                description: "Search remote data",
                version: "1.0.0",
                remotes: [
                  {
                    type: "streamable-http",
                    url: "https://example.com/mcp",
                  },
                ],
              },
              _meta: {
                "io.modelcontextprotocol.registry/official": {
                  status: "active",
                  isLatest: true,
                },
              },
            },
          ],
          metadata: {
            count: 1,
          },
        }),
        { status: 200 },
      );
    });

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const response = await app.inject({
      method: "GET",
      url: "/mcp/marketplace/servers?limit=5&query=search",
    });

    expect(response.statusCode).toBe(200);
    await vi.waitFor(() =>
      expect(seenUrls).toEqual([
        "https://registry.modelcontextprotocol.io/v0.1/servers?limit=100&search=search&version=latest",
        "https://registry.modelcontextprotocol.io/v0.1/servers?limit=100&version=latest",
      ]),
    );
    expect(response.json()).toMatchObject({
      success: true,
      data: {
        servers: [],
        metadata: {
          count: 0,
          cache: { hit: true },
          sync: { status: "syncing" },
        },
      },
    });

    await app.close();
  });

  it("creates, connects, discovers, and invokes an external MCP capability", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://registry.modelcontextprotocol.io/")) {
        return new Response(
          JSON.stringify({
            servers: [],
            metadata: {
              count: 0,
              nextCursor: null,
            },
          }),
          { status: 200 },
        );
      }

      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
        params?: Record<string, unknown>;
      };

      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "init-1",
            result: {
              protocolVersion: "2025-06-18",
              serverInfo: {
                name: "demo-remote",
                title: "Demo Remote",
                version: "1.0.0",
              },
              capabilities: {
                tools: {},
              },
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "session-demo-1",
              "mcp-protocol-version": "2025-06-18",
            },
          },
        );
      }

      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }

      if (body.method === "tools/list") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "list-1",
            result: {
              tools: [
                {
                  name: "search_docs",
                  title: "Search Docs",
                  description: "Search external docs",
                  inputSchema: {
                    type: "object",
                    properties: {
                      query: { type: "string" },
                    },
                    required: ["query"],
                  },
                },
              ],
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "session-demo-1",
            },
          },
        );
      }

      if (body.method === "tools/call") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "call-1",
            result: {
              content: [
                {
                  type: "text",
                  text: `remote:${String(body.params?.name)}:${String((body.params?.arguments as Record<string, unknown>)?.query)}`,
                },
              ],
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "session-demo-1",
            },
          },
        );
      }

      throw new Error(`Unexpected fetch call: ${url} ${body.method ?? "unknown"}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const rejectedCreate = await app.inject({
      method: "POST",
      url: "/mcp/external/servers",
      payload: {
        displayName: "Remote Docs",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        disclaimerAccepted: false,
      },
    });
    expect(rejectedCreate.statusCode).toBe(400);

    const createResponse = await app.inject({
      method: "POST",
      url: "/mcp/external/servers",
      payload: {
        displayName: "Remote Docs",
        description: "Third-party docs capability",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        disclaimerAccepted: true,
      },
    });
    expect(createResponse.statusCode).toBe(200);
    const createdServer = (createResponse.json() as { data: { id: string; status: string } }).data;
    expect(createdServer.id).toBe("remote-docs");
    expect(createdServer.status).toBe("configured");

    const agentAccessEnabledResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/access`,
      payload: { agentEnabled: true },
    });
    expect(agentAccessEnabledResponse.statusCode).toBe(200);
    expect((agentAccessEnabledResponse.json() as { data: { agentEnabled: boolean } }).data.agentEnabled).toBe(true);

    const agentAccessRevokedResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/access`,
      payload: { agentEnabled: false },
    });
    expect(agentAccessRevokedResponse.statusCode).toBe(200);
    expect((agentAccessRevokedResponse.json() as { data: { agentEnabled: boolean } }).data.agentEnabled).toBe(false);

    const invalidAgentAccessResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/access`,
      payload: {},
    });
    expect(invalidAgentAccessResponse.statusCode).toBe(400);

    const invalidEnabledResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/enabled`,
      payload: { enabled: "yes" },
    });
    expect(invalidEnabledResponse.statusCode).toBe(400);

    const connectResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/connect`,
    });
    expect(connectResponse.statusCode).toBe(200);
    expect((connectResponse.json() as { data: { status: string; sessionId: string } }).data).toMatchObject({
      status: "connected",
      sessionId: "session-demo-1",
    });
    expect((connectResponse.json() as {
      data: {
        protocolVersion: string;
        remoteServerInfo: { name: string; title: string; version: string };
        remoteCapabilities: { hasTools: boolean; hasResources: boolean; hasPrompts: boolean };
      };
    }).data).toMatchObject({
      protocolVersion: "2025-06-18",
      remoteServerInfo: {
        name: "demo-remote",
        title: "Demo Remote",
        version: "1.0.0",
      },
      remoteCapabilities: {
        hasTools: true,
        hasResources: false,
        hasPrompts: false,
      },
    });

    const discoverResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/discover`,
    });
    expect(discoverResponse.statusCode).toBe(200);
    expect(
      (discoverResponse.json() as { data: { discoveredTools: Array<{ projectedCapabilityId: string }> } }).data
        .discoveredTools,
    ).toMatchObject([
      {
        projectedCapabilityId: "mcp:remote-docs:tool:search_docs",
      },
    ]);

    const externalServerListResponse = await app.inject({
      method: "GET",
      url: "/mcp/external/servers",
    });
    expect(externalServerListResponse.statusCode).toBe(200);
    expect(
      (externalServerListResponse.json() as {
        data: Array<{
          discoveredTools: Array<{ projectedCapabilityId: string }>;
        }>;
      }).data[0]?.discoveredTools,
    ).toMatchObject([{ projectedCapabilityId: "mcp:remote-docs:tool:search_docs" }]);

    const toolsResponse = await app.inject({
      method: "GET",
      url: "/mcp/tools",
    });
    expect(toolsResponse.statusCode).toBe(200);
    expect(
      (toolsResponse.json() as { data: Array<{ id: string }> }).data.some(
        (tool) => tool.id === "mcp:remote-docs:tool:search_docs",
      ),
    ).toBe(false);

    const internalToolDefinitions = (toolsResponse.json() as {
      data: Array<{ id: string; source: "internal" | "external"; domain: string }>;
    }).data;
    expect(internalToolDefinitions.every((tool) => tool.source === "internal")).toBe(true);

    const projectedToolImplementation = getToolImplementation("mcp:remote-docs:tool:search_docs");
    expect(projectedToolImplementation?.definition).toMatchObject({
      id: "mcp:remote-docs:tool:search_docs",
      source: "external",
      domain: "external_mcp",
    });

    const invocationResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations",
      payload: {
        toolId: "mcp:remote-docs:tool:search_docs",
        args: {
          query: "pricing",
        },
      },
    });
    expect(invocationResponse.statusCode).toBe(200);
    expect((invocationResponse.json() as {
      data: {
        status: string;
        result?: { content: Array<{ text: string }> };
        approval?: { required: boolean; scope?: string };
      };
    }).data).toMatchObject({
      status: "awaiting_approval",
      approval: {
        required: true,
        scope: "external_mcp",
      },
    });

    const listResponse = await app.inject({
      method: "GET",
      url: "/mcp/external/servers",
    });
    expect(listResponse.statusCode).toBe(200);
    expect((listResponse.json() as { data: Array<{ id: string; discoveredTools: unknown[] }> }).data).toHaveLength(1);
    expect(
      (listResponse.json() as {
        data: Array<{
          id: string;
          remoteServerInfo?: { name: string };
          remoteCapabilities?: { hasTools: boolean };
        }>;
      }).data[0],
    ).toMatchObject({
      id: "remote-docs",
      remoteServerInfo: {
        name: "demo-remote",
      },
      remoteCapabilities: {
        hasTools: true,
      },
    });

    const detailResponse = await app.inject({
      method: "GET",
      url: `/mcp/external/servers/${createdServer.id}`,
    });
    expect(detailResponse.statusCode).toBe(200);
    expect((detailResponse.json() as {
      data: {
        id: string;
        transport: { kind: string; url: string };
        disclaimerAcceptedAt?: string;
        disclaimerTextHash?: string;
        remoteServerInfo?: { name: string; title: string; version: string };
        remoteCapabilities?: { hasTools: boolean; hasResources: boolean; hasPrompts: boolean };
        discoveredTools: Array<{ projectedCapabilityId: string }>;
      };
    }).data).toMatchObject({
      id: "remote-docs",
      transport: {
        kind: "streamable-http",
        url: "https://remote.example/mcp",
      },
      disclaimerTextHash: "external-mcp-disclaimer-v1",
      remoteServerInfo: {
        name: "demo-remote",
        title: "Demo Remote",
        version: "1.0.0",
      },
      remoteCapabilities: {
        hasTools: true,
        hasResources: false,
        hasPrompts: false,
      },
      discoveredTools: [{ projectedCapabilityId: "mcp:remote-docs:tool:search_docs" }],
    });
    expect(
      (detailResponse.json() as { data: { disclaimerAcceptedAt?: string } }).data.disclaimerAcceptedAt,
    ).toEqual(expect.any(String));

    const deleteResponse = await app.inject({
      method: "DELETE",
      url: `/mcp/external/servers/${createdServer.id}`,
    });
    expect(deleteResponse.statusCode).toBe(200);
    expect((deleteResponse.json() as { data: { id: string } }).data.id).toBe("remote-docs");

    const listAfterDeleteResponse = await app.inject({
      method: "GET",
      url: "/mcp/external/servers",
    });
    expect(listAfterDeleteResponse.statusCode).toBe(200);
    expect((listAfterDeleteResponse.json() as { data: Array<unknown> }).data).toHaveLength(0);

    await app.close();
  });

  it("updates external MCP config and injects auth, headers, and endpoint into connect", async () => {
    const remoteCalls: Array<{
      url: string;
      method?: string;
      headers: Headers;
      body: {
        method?: string;
        params?: Record<string, unknown>;
      };
    }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);

      if (url.startsWith("https://registry.modelcontextprotocol.io/")) {
        return new Response(
          JSON.stringify({
            servers: [],
            metadata: {
              count: 0,
              nextCursor: null,
            },
          }),
          { status: 200 },
        );
      }

      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
        params?: Record<string, unknown>;
      };
      remoteCalls.push({
        url,
        method: init?.method,
        headers: new Headers(init?.headers),
        body,
      });

      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "init-1",
            result: {
              protocolVersion: "2025-06-18",
              serverInfo: {
                name: "demo-remote",
                title: "Demo Remote",
                version: "1.0.0",
              },
              capabilities: {
                tools: {},
              },
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "session-demo-2",
              "mcp-protocol-version": "2025-06-18",
            },
          },
        );
      }

      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }

      throw new Error(`Unexpected fetch call: ${url} ${body.method ?? "unknown"}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const createResponse = await app.inject({
      method: "POST",
      url: "/mcp/external/servers",
      payload: {
        displayName: "Secure Remote",
        documentationUrl: "https://docs.example.dev/mcp",
        repositoryUrl: "https://github.com/example/secure-remote",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        disclaimerAccepted: true,
      },
    });
    expect(createResponse.statusCode).toBe(200);
    const createdServer = (createResponse.json() as {
      data: { id: string; documentationUrl?: string; repositoryUrl?: string };
    }).data;
    expect(createdServer).toMatchObject({
      documentationUrl: "https://docs.example.dev/mcp",
      repositoryUrl: "https://github.com/example/secure-remote",
    });

    const schemaResponse = await app.inject({
      method: "GET",
      url: `/mcp/external/servers/${createdServer.id}/config-schema`,
    });
    expect(schemaResponse.statusCode).toBe(200);
    expect((schemaResponse.json() as { data: { completeness: string; fields: Array<{ key: string }> } }).data)
      .toMatchObject({
        completeness: "known-partial",
        fields: [
          { key: "endpointUrl" },
          { key: "bearerToken" },
          { key: "customHeadersJson" },
          { key: "timeoutMs" },
        ],
      });

    const initialConfigResponse = await app.inject({
      method: "GET",
      url: `/mcp/external/servers/${createdServer.id}/config`,
    });
    expect(initialConfigResponse.statusCode).toBe(200);
    expect((initialConfigResponse.json() as { data: { endpointUrl: string; authType: string; hasBearerToken: boolean } }).data)
      .toMatchObject({
        endpointUrl: "https://remote.example/mcp",
        authType: "none",
        hasBearerToken: false,
      });

    const patchResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/config`,
      payload: {
        endpointUrl: "https://secure.example/mcp",
        authType: "bearer",
        timeoutMs: 45000,
        customHeadersJson: '{\n  "X-Org-Id": "demo-org"\n}',
        bearerToken: "secret-token",
      },
    });
    expect(patchResponse.statusCode).toBe(200);
    expect((patchResponse.json() as { data: { endpointUrl: string; authType: string; timeoutMs: number; customHeadersJson: string; hasBearerToken: boolean } }).data)
      .toMatchObject({
        endpointUrl: "https://secure.example/mcp",
        authType: "bearer",
        timeoutMs: 45000,
        customHeadersJson: '{\n  "X-Org-Id": "demo-org"\n}',
        hasBearerToken: true,
      });

    const connectResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/connect`,
    });
    expect(connectResponse.statusCode).toBe(200);

    expect(remoteCalls).toHaveLength(2);
    expect(remoteCalls[0]).toMatchObject({
      url: "https://secure.example/mcp",
      method: "POST",
      body: {
        method: "initialize",
      },
    });
    expect(remoteCalls[0].headers.get("authorization")).toBe("Bearer secret-token");
    expect(remoteCalls[0].headers.get("x-org-id")).toBe("demo-org");
    expect(remoteCalls[0].headers.get("mcp-protocol-version")).toBe("2025-06-18");

    expect(remoteCalls[1]).toMatchObject({
      url: "https://secure.example/mcp",
      method: "POST",
      body: {
        method: "notifications/initialized",
      },
    });
    expect(remoteCalls[1].headers.get("authorization")).toBe("Bearer secret-token");
    expect(remoteCalls[1].headers.get("x-org-id")).toBe("demo-org");
    expect(remoteCalls[1].headers.get("mcp-session-id")).toBe("session-demo-2");

    await app.close();
  });

  it("updates stdio server config with command and args", async () => {
    stdioMockHandlers.push(({ method, params }) => {
      if (method === "initialize") {
        return {
          result: {
            protocolVersion: "2025-06-18",
            serverInfo: {
              name: "demo-stdio",
              title: "Demo Stdio",
              version: "0.2.0",
            },
            capabilities: {
              tools: {},
            },
          },
        };
      }

      if (method === "tools/list") {
        return {
          result: {
            tools: [],
          },
        };
      }

      return null;
    });

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const createResponse = await app.inject({
      method: "POST",
      url: "/mcp/external/servers",
      payload: {
        displayName: "Local Docs",
        packageName: "@demo/local-docs-mcp",
        transport: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "@demo/local-docs-mcp"],
        },
        disclaimerAccepted: true,
        disclaimerTextHash: "external-mcp-disclaimer-v1",
      },
    });
    expect(createResponse.statusCode).toBe(200);
    const createdServer = (createResponse.json() as { data: { id: string } }).data;

    const patchResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/config`,
      payload: {
        command: "uvx",
        argsText: '["mcparmory-github"]',
        authType: "none",
        timeoutMs: 30000,
        customHeadersJson: "",
        bearerToken: null,
      },
    });
    expect(patchResponse.statusCode).toBe(200);
    expect((patchResponse.json() as { data: { command: string; argsText: string } }).data).toMatchObject(
      {
        command: "uvx",
        argsText: '[\n  "mcparmory-github"\n]',
      },
    );

    const configResponse = await app.inject({
      method: "GET",
      url: `/mcp/external/servers/${createdServer.id}/config`,
    });
    expect(configResponse.statusCode).toBe(200);
    expect((configResponse.json() as { data: { packageName?: string } }).data.packageName).toBe(
      "@demo/local-docs-mcp",
    );

    await app.close();
  });

  it(
    "creates, connects, discovers, and invokes a stdio external MCP capability",
    async () => {
    stdioMockHandlers.push(({ method, params }) => {
      if (method === "initialize") {
        return {
          result: {
            protocolVersion: "2025-06-18",
            serverInfo: {
              name: "demo-stdio",
              title: "Demo Stdio",
              version: "0.2.0",
            },
            capabilities: {
              tools: {},
            },
          },
        };
      }

      if (method === "tools/list") {
        return {
          result: {
            tools: [
              {
                name: "read_local_docs",
                title: "Read Local Docs",
                description: "Read from local stdio MCP",
                inputSchema: {
                  type: "object",
                  properties: {
                    path: { type: "string" },
                  },
                  required: ["path"],
                },
              },
            ],
          },
        };
      }

      if (method === "tools/call") {
        return {
          result: {
            content: [
              {
                type: "text",
                text: `stdio:${String(params?.name)}:${String((params?.arguments as Record<string, unknown>)?.path)}`,
              },
            ],
          },
        };
      }

      return null;
    });

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const createResponse = await app.inject({
      method: "POST",
      url: "/mcp/external/servers",
      payload: {
        displayName: "Local Docs",
        transport: {
          kind: "stdio",
          command: "npx",
          args: ["-y", "@demo/local-docs-mcp"],
        },
        disclaimerAccepted: true,
      },
    });
    expect(createResponse.statusCode).toBe(200);
    expect((createResponse.json() as { data: { transport: { kind: string; command: string } } }).data)
      .toMatchObject({
        transport: {
          kind: "stdio",
          command: "npx",
        },
      });

    const createdServer = (createResponse.json() as { data: { id: string } }).data;

    const configSchemaResponse = await app.inject({
      method: "GET",
      url: `/mcp/external/servers/${createdServer.id}/config-schema`,
    });
    expect(configSchemaResponse.statusCode).toBe(200);
    expect(
      (configSchemaResponse.json() as { data: { fields: Array<{ key: string }> } }).data.fields.map(
        (field) => field.key,
      ),
    ).toEqual(expect.arrayContaining(["command", "argsText", "cwd", "envJson", "timeoutMs"]));

    const connectResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/connect`,
    });
    expect(connectResponse.statusCode).toBe(200);
    expect((connectResponse.json() as { data: { status: string; sessionId: string } }).data).toMatchObject({
      status: "connected",
      sessionId: "stdio:local-docs",
    });

    const discoverResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/discover`,
    });
    expect(discoverResponse.statusCode).toBe(200);
    expect(
      (discoverResponse.json() as { data: { discoveredTools: Array<{ projectedCapabilityId: string }> } }).data
        .discoveredTools,
    ).toMatchObject([{ projectedCapabilityId: "mcp:local-docs:tool:read_local_docs" }]);

    expect(getToolImplementation("mcp:local-docs:tool:read_local_docs")?.definition).toMatchObject({
      id: "mcp:local-docs:tool:read_local_docs",
      domain: "external_mcp",
      source: "external",
      tags: expect.arrayContaining(["mcp", "external", "local-docs"]),
      capabilities: {
        sideEffect: "network",
        requiresApproval: true,
        networkAccess: true,
        longRunning: true,
      },
    });

    const detailResponse = await app.inject({
      method: "GET",
      url: `/mcp/external/servers/${createdServer.id}`,
    });
    expect(detailResponse.statusCode).toBe(200);
    expect((detailResponse.json() as {
      data: {
        id: string;
        transport: { kind: string; command: string; args: string[] };
        sessionId?: string;
        protocolVersion?: string;
        disclaimerTextHash?: string;
        discoveredTools: Array<{ projectedCapabilityId: string }>;
      };
    }).data).toMatchObject({
      id: "local-docs",
      transport: {
        kind: "stdio",
        command: "npx",
        args: ["-y", "@demo/local-docs-mcp"],
      },
      sessionId: "stdio:local-docs",
      protocolVersion: "2025-06-18",
      disclaimerTextHash: "external-mcp-disclaimer-v1",
      discoveredTools: [{ projectedCapabilityId: "mcp:local-docs:tool:read_local_docs" }],
    });

    const invocationResponse = await app.inject({
      method: "POST",
      url: "/mcp/invocations",
      payload: {
        toolId: "mcp:local-docs:tool:read_local_docs",
        args: {
          path: "README.md",
        },
      },
    });
    expect(invocationResponse.statusCode).toBe(200);
    expect((invocationResponse.json() as {
      data: {
        status: string;
        result?: { content: Array<{ text: string }> };
        approval?: { required: boolean; scope?: string };
      };
    }).data).toMatchObject({
      status: "awaiting_approval",
      approval: {
        required: true,
        scope: "external_mcp",
      },
    });

    const deleteResponse = await app.inject({
      method: "DELETE",
      url: `/mcp/external/servers/${createdServer.id}`,
    });
    expect(deleteResponse.statusCode).toBe(200);

    await app.close();
    },
    20000,
  );

  it("clears projected capabilities after config update and replaces them on rediscover", async () => {
    let toolsListRound = 0;

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        method?: string;
      };

      if (body.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "init-1",
            result: {
              protocolVersion: "2025-06-18",
              serverInfo: {
                name: "demo-remote",
                title: "Demo Remote",
                version: "1.0.0",
              },
              capabilities: {
                tools: {},
              },
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "session-demo-3",
              "mcp-protocol-version": "2025-06-18",
            },
          },
        );
      }

      if (body.method === "notifications/initialized") {
        return new Response("", { status: 202 });
      }

      if (body.method === "tools/list") {
        toolsListRound += 1;
        const toolName = toolsListRound === 1 ? "search_docs" : "lookup_docs";
        const toolTitle = toolsListRound === 1 ? "Search Docs" : "Lookup Docs";
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: `list-${toolsListRound}`,
            result: {
              tools: [
                {
                  name: toolName,
                  title: toolTitle,
                  description: `${toolTitle} from remote`,
                  inputSchema: {
                    type: "object",
                    properties: {
                      query: { type: "string" },
                    },
                  },
                },
              ],
            },
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "session-demo-3",
            },
          },
        );
      }

      throw new Error(`Unexpected fetch call: ${body.method ?? "unknown"}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(mcpRoutes);

    const createResponse = await app.inject({
      method: "POST",
      url: "/mcp/external/servers",
      payload: {
        displayName: "Mutable Remote",
        transport: {
          kind: "streamable-http",
          url: "https://remote.example/mcp",
        },
        disclaimerAccepted: true,
      },
    });
    const createdServer = (createResponse.json() as { data: { id: string } }).data;

    const firstDiscoverResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/discover`,
    });
    expect(firstDiscoverResponse.statusCode).toBe(200);
    expect(
      (firstDiscoverResponse.json() as { data: { discoveredTools: Array<{ projectedCapabilityId: string }> } }).data
        .discoveredTools,
    ).toMatchObject([{ projectedCapabilityId: "mcp:mutable-remote:tool:search_docs" }]);

    expect(getToolImplementation("mcp:mutable-remote:tool:search_docs")?.definition).toMatchObject({
      id: "mcp:mutable-remote:tool:search_docs",
      domain: "external_mcp",
      source: "external",
      tags: expect.arrayContaining(["mcp", "external", "mutable-remote"]),
      capabilities: {
        sideEffect: "network",
        requiresApproval: true,
        networkAccess: true,
        longRunning: true,
      },
    });

    const toolsAfterFirstDiscover = await app.inject({
      method: "GET",
      url: "/mcp/tools",
    });
    expect(
      (toolsAfterFirstDiscover.json() as { data: Array<{ id: string }> }).data.some(
        (tool) => tool.id === "mcp:mutable-remote:tool:search_docs",
      ),
    ).toBe(false);

    const configPatchResponse = await app.inject({
      method: "PATCH",
      url: `/mcp/external/servers/${createdServer.id}/config`,
      payload: {
        endpointUrl: "https://remote.example/v2/mcp",
        authType: "none",
        timeoutMs: 30000,
        customHeadersJson: "",
      },
    });
    expect(configPatchResponse.statusCode).toBe(200);

    const listAfterPatch = await app.inject({
      method: "GET",
      url: `/mcp/external/servers`,
    });
    const patchedServer = (listAfterPatch.json() as {
      data: Array<{
        id: string;
        discoveredTools: unknown[];
        status: string;
        remoteServerInfo?: unknown;
        remoteCapabilities?: unknown;
      }>;
    }).data[0];
    expect(patchedServer).toMatchObject({
      id: "mutable-remote",
      discoveredTools: [],
      status: "configured",
    });
    expect(patchedServer.remoteServerInfo).toBeUndefined();
    expect(patchedServer.remoteCapabilities).toBeUndefined();

    const toolsAfterPatch = await app.inject({
      method: "GET",
      url: "/mcp/tools",
    });
    expect(
      (toolsAfterPatch.json() as { data: Array<{ id: string }> }).data.some(
        (tool) => tool.id === "mcp:mutable-remote:tool:search_docs",
      ),
    ).toBe(false);

    const secondDiscoverResponse = await app.inject({
      method: "POST",
      url: `/mcp/external/servers/${createdServer.id}/discover`,
    });
    expect(secondDiscoverResponse.statusCode).toBe(200);
    expect(
      (secondDiscoverResponse.json() as { data: { discoveredTools: Array<{ projectedCapabilityId: string }> } }).data
        .discoveredTools,
    ).toMatchObject([{ projectedCapabilityId: "mcp:mutable-remote:tool:lookup_docs" }]);

    expect(getToolImplementation("mcp:mutable-remote:tool:lookup_docs")?.definition).toMatchObject({
      id: "mcp:mutable-remote:tool:lookup_docs",
      domain: "external_mcp",
      source: "external",
      tags: expect.arrayContaining(["mcp", "external", "mutable-remote"]),
      capabilities: {
        sideEffect: "network",
        requiresApproval: true,
        networkAccess: true,
        longRunning: true,
      },
    });

    const toolsAfterSecondDiscover = await app.inject({
      method: "GET",
      url: "/mcp/tools",
    });
    const projectedToolIds = (toolsAfterSecondDiscover.json() as { data: Array<{ id: string }> }).data.map(
      (tool) => tool.id,
    );
    expect(projectedToolIds).not.toContain("mcp:mutable-remote:tool:lookup_docs");
    expect(projectedToolIds).not.toContain("mcp:mutable-remote:tool:search_docs");

    const deleteResponse = await app.inject({
      method: "DELETE",
      url: `/mcp/external/servers/${createdServer.id}`,
    });
    expect(deleteResponse.statusCode).toBe(200);

    const toolsAfterDelete = await app.inject({
      method: "GET",
      url: "/mcp/tools",
    });
    expect(
      (toolsAfterDelete.json() as { data: Array<{ id: string }> }).data.some(
        (tool) => tool.id === "mcp:mutable-remote:tool:lookup_docs",
      ),
    ).toBe(false);

    await app.close();
  });

  it("binds Browser Lab invocations to an owner-scoped run and rejects forged bindings", async () => {
    const navigate=vi.fn(async (input:{sessionId:string;url:string})=>({ok:true,sessionId:input.sessionId,invocationId:"nav",page:{url:input.url,title:"Example"},artifacts:[]}));
    const observe=vi.fn(async (input:{sessionId:string})=>({ok:true,sessionId:input.sessionId,invocationId:"observe",page:{url:"https://example.com/",title:"Example"},artifacts:[]}));
    const manager={create:vi.fn(async()=>({id:"scope-session",status:"ready" as const})),get:vi.fn(()=>({info:{status:"ready" as const}}))};
    createComputerUseBrowserTools({navigate,observe} as never,{sessionManager:manager as never}).forEach(registerTool);
    const app = await createToolLabApp();
    const asUser = (id: number) => ({ "x-test-user": String(id) });

    try {
      const unauthenticated = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs",
      });
      expect(unauthenticated.statusCode).toBe(401);

      const createdResponse = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs",
        headers: asUser(7),
      });
      expect(createdResponse.statusCode).toBe(200);
      const created = (createdResponse.json() as {
        data: { handle: string; expiresAt: string; activeStep: boolean };
      }).data;
      expect(created.handle).toMatch(/^blrun_[A-Za-z0-9_-]{43}$/);
      expect(created).not.toHaveProperty("threadId");

      const secondCreated = (await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs",
        headers: asUser(7),
      })).json() as { data: { handle: string } };

      const statusResponse = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs/status",
        headers: asUser(7),
        payload: { handle: created.handle },
      });
      expect(statusResponse.statusCode).toBe(200);
      expect((statusResponse.json() as { data: { handle: string } }).data.handle).toBe(
        created.handle,
      );

      const foreignStatus = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs/status",
        headers: asUser(8),
        payload: { handle: created.handle },
      });
      expect(foreignStatus.statusCode).toBe(404);

      const invoke = async (browserRunHandle: string, body: Record<string, unknown> = {}) =>
        app.inject({
          method: "POST",
          url: "/mcp/invocations",
          headers: asUser(7),
          payload: {
            toolId: "browser_snapshot",
            args: {},
            browserRunHandle,
            ...body,
          },
        });

      const firstInvocation = await invoke(created.handle);
      expect(firstInvocation.statusCode).toBe(200);
      const firstData = (firstInvocation.json() as {
        data: { id: string; status: string; threadId?: string };
      }).data;
      expect(firstData.status).toBe("completed");
      expect(firstData).not.toHaveProperty("threadId");
      const firstThreadId = getHarnessInvocation(firstData.id)?.threadId;
      expect(firstThreadId).toMatch(/^tool-lab-browser-run:7:/);

      const repeatedInvocation = await invoke(created.handle);
      const repeatedData = (repeatedInvocation.json() as {
        data: { id: string; threadId?: string };
      }).data;
      expect(repeatedData).not.toHaveProperty("threadId");
      expect(getHarnessInvocation(repeatedData.id)?.threadId).toBe(firstThreadId);

      const secondInvocation = await invoke(secondCreated.data.handle);
      const secondData = (secondInvocation.json() as {
        data: { id: string; threadId?: string };
      }).data;
      expect(secondData).not.toHaveProperty("threadId");
      expect(getHarnessInvocation(secondData.id)?.threadId).not.toBe(firstThreadId);

      const streamResponse = await app.inject({
        method: "POST",
        url: "/mcp/invocations/stream",
        headers: asUser(7),
        payload: {
          toolId: "browser_snapshot",
          args: {},
          browserRunHandle: created.handle,
        },
      });
      expect(streamResponse.statusCode).toBe(200);
      const streamEvents = streamResponse.body
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice(6)) as {
          type: string;
          invocationId?: string;
        });
      const streamInvocationId = streamEvents.find(
        (event) => event.type === "invocation:start",
      )?.invocationId;
      expect(streamInvocationId).toBeTruthy();
      const streamInvocation = await app.inject({
        method: "GET",
        url: `/mcp/invocations/${streamInvocationId}`,
      });
      expect(
        (streamInvocation.json() as { data: { threadId?: string } }).data,
      ).not.toHaveProperty("threadId");
      expect(getHarnessInvocation(streamInvocationId!)?.threadId).toBe(firstThreadId);

      const missingHandle = await app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: { toolId: "browser_snapshot", args: {} },
      });
      expect(missingHandle.statusCode).toBe(400);

      const nonBrowserHandle = await app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: {
          toolId: "glob",
          args: { pattern: "*", path: "." },
          browserRunHandle: created.handle,
        },
      });
      expect(nonBrowserHandle.statusCode).toBe(400);

      const forgedThreadId = await app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: {
          toolId: "browser_snapshot",
          args: {},
          browserRunHandle: created.handle,
          threadId: "forged-thread",
        },
      });
      expect(forgedThreadId.statusCode).toBe(400);

      const forgedSessionId = await invoke(created.handle, {
        args: { sessionId: "forged-session" },
      });
      expect(forgedSessionId.statusCode).toBe(400);

      const governedNavigate = await invoke(created.handle, {
        toolId: "browser_navigate",
        args: { url: "https://example.com/" },
      });
      expect(governedNavigate.statusCode).toBe(200);
      expect(
        (governedNavigate.json() as {
          data: { status: string; approval?: { required: boolean } };
        }).data,
      ).toMatchObject({
        status: "completed",
      });
      expect((governedNavigate.json() as {data:{approval?:unknown}}).data.approval).toBeUndefined();
      expect(navigate).toHaveBeenCalledTimes(1);
      const nextStep = await invoke(created.handle);
      expect(nextStep.statusCode).toBe(200);
      expect(observe).toHaveBeenLastCalledWith(expect.objectContaining({sessionId:"scope-session"}));

      const resetResponse = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs/reset",
        headers: asUser(7),
        payload: { handle: created.handle },
      });
      expect(resetResponse.statusCode).toBe(200);
      expect(
        (resetResponse.json() as { data: { handle: string; reset: boolean } }).data,
      ).toEqual({ handle: created.handle, reset: true });

      const afterReset = await invoke(created.handle);
      expect(afterReset.statusCode).toBe(404);

      const foreignReset = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs/reset",
        headers: asUser(8),
        payload: { handle: secondCreated.data.handle },
      });
      expect(foreignReset.statusCode).toBe(404);

      const expiring = createToolLabBrowserRun({ userId: 7, ttlMs: 1 });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const expiredInvocation = await invoke(expiring.handle);
      expect(expiredInvocation.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("rejects a second concurrent Browser Lab step for the same run", async () => {
    let signalStarted: (() => void) | undefined;
    let releaseExecution: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseExecution = resolve;
    });

    registerTool({
      definition: {
        id: "browser_snapshot",
        title: "Browser Snapshot",
        description: "Test double for concurrency.",
        domain: "browser_action",
        source: "internal",
        mode: "sync",
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {},
        },
        tags: ["browser"],
        capabilities: { sideEffect: "none", requiresApproval: false },
      },
      execute: async () => {
        signalStarted?.();
        await gate;
        return { structuredContent: { ok: true } };
      },
    });

    const app = await createToolLabApp();
    const asUser = (id: number) => ({ "x-test-user": String(id) });

    try {
      const created = (await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs",
        headers: asUser(7),
      })).json() as { data: { handle: string } };

      const firstInvocation = app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: {
          toolId: "browser_snapshot",
          args: {},
          browserRunHandle: created.data.handle,
        },
      });
      await started;

      const concurrent = await app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: {
          toolId: "browser_snapshot",
          args: {},
          browserRunHandle: created.data.handle,
        },
      });
      expect(concurrent.statusCode).toBe(400);
      expect(concurrent.json()).toMatchObject({
        message: expect.stringMatching(/active step/i),
      });

      const runningReset = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs/reset",
        headers: asUser(7),
        payload: { handle: created.data.handle },
      });
      expect(runningReset.statusCode).toBe(400);
      expect(runningReset.json()).toMatchObject({
        message: expect.stringMatching(/active step/i),
      });

      releaseExecution?.();
      expect((await firstInvocation).statusCode).toBe(200);

      const afterRelease = await app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: {
          toolId: "browser_snapshot",
          args: {},
          browserRunHandle: created.data.handle,
        },
      });
      expect(afterRelease.statusCode).toBe(200);
    } finally {
      releaseExecution?.();
      await app.close();
    }
  });

  it("resumes a legacy pending Browser Lab navigate approval on the original run and keeps the next snapshot bound", async () => {
    const browser = {
      observe: vi.fn(async (input: { sessionId: string }) => ({
        ok: true,
        sessionId: input.sessionId,
        invocationId: "browser-observe",
        page: {
          url: "https://example.com/",
          title: "Example",
          snapshotHash: "hash-1",
        },
        observation: { snapshot: 'heading "Example"' },
        artifacts: [],
      })),
      navigate: vi.fn(async (input: { sessionId: string; url: string }) => ({
        ok: true,
        sessionId: input.sessionId,
        invocationId: "browser-navigate",
        page: {
          url: input.url,
          title: "Destination",
          snapshotHash: "hash-nav",
        },
        observation: { snapshot: 'heading "Destination"' },
        artifacts: [],
      })),
    };
    const sessions = new Map<string, { info: { status: "ready" } }>();
    const create = vi.fn(async () => {
      const id = `browser-session-${sessions.size + 1}`;
      sessions.set(id, { info: { status: "ready" as const } });
      return { id, status: "ready" as const };
    });
    const sessionManager = {
      create,
      get: vi.fn((id: string) => sessions.get(id)),
    };
    createComputerUseBrowserTools(browser as never, {
      sessionManager: sessionManager as never,
    }).map(legacyBrowserApprovalFixture).forEach(registerTool);

    const app = await createToolLabApp();
    const asUser = (id: number) => ({ "x-test-user": String(id) });
    const navigateArgs = { url: "https://example.com/" };

    const createRun = async () =>
      (
        (await app.inject({
          method: "POST",
          url: "/mcp/tool-lab/browser-runs",
          headers: asUser(7),
        })).json() as { data: { handle: string } }
      ).data;
    const invoke = async (
      handle: string,
      toolId: string,
      args: Record<string, unknown>,
    ) =>
      app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: { toolId, args, browserRunHandle: handle },
      });
    const resolveApproval = (
      invocationId: string,
      userId: number,
      decision: "approved" | "rejected",
    ) =>
      app.inject({
        method: "POST",
        url: `/mcp/invocations/${invocationId}/approval`,
        headers: asUser(userId),
        payload: { decision, toolId: "browser_navigate", args: navigateArgs },
      });

    try {
      const run = await createRun();
      const pendingResponse = await invoke(run.handle, "browser_navigate", navigateArgs);
      expect(pendingResponse.statusCode).toBe(200);
      const pending = (pendingResponse.json() as {
        data: { id: string; status: string; approval?: { required: boolean }; threadId?: string };
      }).data;
      expect(pending).toMatchObject({
        status: "awaiting_approval",
        approval: { required: true },
      });
      expect(pending).not.toHaveProperty("threadId");
      const pendingId = pending.id;
      const trustedThreadId = getHarnessInvocation(pendingId)?.threadId;
      expect(trustedThreadId).toMatch(/^tool-lab-browser-run:7:/);
      const frozenArgs = structuredClone(getHarnessInvocation(pendingId)?.args);
      expect(browser.navigate).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();

      const foreignApproval = await resolveApproval(pendingId, 8, "approved");
      expect(foreignApproval.statusCode).toBe(404);
      expect(browser.navigate).not.toHaveBeenCalled();
      expect(getHarnessInvocation(pendingId)?.status).toBe("awaiting_approval");

      const approvedResponse = await resolveApproval(pendingId, 7, "approved");
      expect(approvedResponse.statusCode).toBe(200);
      const approved = (approvedResponse.json() as {
        data: {
          originalInvocation: { id: string; status: string; threadId?: string };
          resumedInvocation: { id: string; status: string; threadId?: string } | null;
        };
      }).data;
      expect(approved.originalInvocation).toMatchObject({
        id: pendingId,
        status: "completed",
      });
      expect(approved.originalInvocation).not.toHaveProperty("threadId");
      expect(approved.resumedInvocation).not.toBeNull();
      expect(approved.resumedInvocation).toMatchObject({ status: "completed" });
      expect(approved.resumedInvocation).not.toHaveProperty("threadId");
      expect(getHarnessInvocation(approved.resumedInvocation!.id)?.threadId).toBe(
        trustedThreadId,
      );
      expect(getHarnessInvocation(pendingId)?.args).toEqual(frozenArgs);
      expect(create).toHaveBeenCalledTimes(1);
      const trustedSessionId = browser.navigate.mock.calls[0]![0].sessionId;
      expect(trustedSessionId).toBe("browser-session-1");

      const snapshotResponse = await invoke(run.handle, "browser_snapshot", {});
      expect(snapshotResponse.statusCode).toBe(200);
      const snapshot = (snapshotResponse.json() as {
        data: { id: string; status: string; threadId?: string };
      }).data;
      expect(snapshot).toMatchObject({ status: "completed" });
      expect(snapshot).not.toHaveProperty("threadId");
      expect(getHarnessInvocation(snapshot.id)?.threadId).toBe(trustedThreadId);
      expect(browser.observe).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: trustedSessionId }),
      );

      const duplicateApproval = await resolveApproval(pendingId, 7, "approved");
      expect(duplicateApproval.statusCode).toBe(400);
      expect(browser.navigate).toHaveBeenCalledTimes(1);

      const secondRun = await createRun();
      const secondPending = (await invoke(secondRun.handle, "browser_navigate", navigateArgs))
        .json() as { data: { id: string; status: string } };
      expect(secondPending.data.status).toBe("awaiting_approval");
      const secondApproval = await resolveApproval(
        secondPending.data.id,
        7,
        "approved",
      );
      expect(secondApproval.statusCode).toBe(200);
      expect(create).toHaveBeenCalledTimes(2);
      const secondSessionId = browser.navigate.mock.calls[1]![0].sessionId;
      expect(secondSessionId).not.toBe(trustedSessionId);

      const secondSnapshot = await invoke(secondRun.handle, "browser_snapshot", {});
      expect(secondSnapshot.statusCode).toBe(200);
      expect(browser.observe).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: secondSessionId }),
      );

      const firstSnapshotAgain = await invoke(run.handle, "browser_snapshot", {});
      expect(firstSnapshotAgain.statusCode).toBe(200);
      expect(browser.observe).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId: trustedSessionId }),
      );
    } finally {
      await app.close();
    }
  });

  it("rejects a legacy pending Browser Lab approval without page side effects and fails closed after reset", async () => {
    const browser = {
      observe: vi.fn(async (input: { sessionId: string }) => ({
        ok: true,
        sessionId: input.sessionId,
        invocationId: "browser-observe",
        page: { url: "https://example.com/", title: "Example" },
        artifacts: [],
      })),
      navigate: vi.fn(async (input: { sessionId: string; url: string }) => ({
        ok: true,
        sessionId: input.sessionId,
        invocationId: "browser-navigate",
        page: { url: input.url, title: "Destination" },
        artifacts: [],
      })),
    };
    const sessionManager = {
      create: vi.fn(async () => ({ id: "unused-session", status: "ready" as const })),
      get: vi.fn(() => undefined),
    };
    createComputerUseBrowserTools(browser as never, {
      sessionManager: sessionManager as never,
    }).map(legacyBrowserApprovalFixture).forEach(registerTool);

    const app = await createToolLabApp();
    const asUser = (id: number) => ({ "x-test-user": String(id) });
    const navigateArgs = { url: "https://example.com/" };

    const createRun = async () =>
      (
        (await app.inject({
          method: "POST",
          url: "/mcp/tool-lab/browser-runs",
          headers: asUser(7),
        })).json() as { data: { handle: string } }
      ).data;
    const invoke = async (handle: string, toolId: string) =>
      app.inject({
        method: "POST",
        url: "/mcp/invocations",
        headers: asUser(7),
        payload: { toolId, args: toolId === "browser_navigate" ? navigateArgs : {}, browserRunHandle: handle },
      });
    const resolveApproval = (
      invocationId: string,
      decision: "approved" | "rejected",
    ) =>
      app.inject({
        method: "POST",
        url: `/mcp/invocations/${invocationId}/approval`,
        headers: asUser(7),
        payload: { decision, toolId: "browser_navigate", args: navigateArgs },
      });

    try {
      const run = await createRun();
      const pending = (await invoke(run.handle, "browser_navigate")).json() as {
        data: { id: string; status: string };
      };
      expect(pending.data.status).toBe("awaiting_approval");

      const rejectedResponse = await resolveApproval(pending.data.id, "rejected");
      expect(rejectedResponse.statusCode).toBe(200);
      const rejected = (rejectedResponse.json() as {
        data: {
          originalInvocation: { id: string; status: string; threadId?: string };
          resumedInvocation: unknown;
        };
      }).data;
      expect(rejected.originalInvocation).toMatchObject({
        id: pending.data.id,
        status: "cancelled",
      });
      expect(rejected.originalInvocation).not.toHaveProperty("threadId");
      expect(rejected.resumedInvocation).toBeNull();
      expect(browser.navigate).not.toHaveBeenCalled();
      expect(sessionManager.create).not.toHaveBeenCalled();

      const nextStep = await invoke(run.handle, "browser_snapshot");
      expect(nextStep.statusCode).toBe(200);
      expect(
        (nextStep.json() as {
          data: { status: string; result?: { ok?: boolean; error?: { code?: string } } };
        }).data,
      ).toMatchObject({
        status: "completed",
        result: { ok: false, error: { code: "session_unavailable" } },
      });

      const resetRun = await createRun();
      const resetPending = (await invoke(resetRun.handle, "browser_navigate")).json() as {
        data: { id: string };
      };
      expect(getHarnessInvocation(resetPending.data.id)?.status).toBe(
        "awaiting_approval",
      );
      const resetResponse = await app.inject({
        method: "POST",
        url: "/mcp/tool-lab/browser-runs/reset",
        headers: asUser(7),
        payload: { handle: resetRun.handle },
      });
      expect(resetResponse.statusCode).toBe(200);

      const afterResetApproval = await resolveApproval(
        resetPending.data.id,
        "approved",
      );
      expect(afterResetApproval.statusCode).toBe(404);
      expect(browser.navigate).not.toHaveBeenCalled();
      expect(sessionManager.create).not.toHaveBeenCalled();
      expect(getHarnessInvocation(resetPending.data.id)?.status).toBe(
        "awaiting_approval",
      );

      const afterResetRejection = await resolveApproval(
        resetPending.data.id,
        "rejected",
      );
      expect(afterResetRejection.statusCode).toBe(200);
      expect(getHarnessInvocation(resetPending.data.id)?.status).toBe("cancelled");
      expect(browser.navigate).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
