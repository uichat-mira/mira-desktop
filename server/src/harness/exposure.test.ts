import { afterEach, describe, expect, it } from "vitest";
import {
  clearHarnessRegistry,
  listToolDefinitions,
  registerTool,
} from "./registry.js";
import { resolveHarnessToolExposure } from "./exposure.js";
import { terminalSessionCompatibilityTool, terminalTool } from "../tools/native/terminal-session.tool.js";
import { readTool } from "../tools/native/read.tool.js";
import { listTool } from "../tools/native/list.tool.js";
import { webSearchTool } from "../tools/native/web-search.tool.js";

const terminalSchemaKeys = [
  "command",
  "cwd",
  "env",
  "timeoutMs",
  "attachSessionId",
  "sessionMode",
  "continuationId",
  "outputOffset",
  "outputLimitBytes",
  "operation",
  "sessionId",
];

const externalFakeTool = {
  definition: {
    id: "external_fake_tool",
    title: "External Fake Tool",
    description: "external fake",
    domain: "external_mcp" as const,
    source: "external" as const,
    mode: "sync" as const,
    inputSchema: {},
    tags: ["external", "mcp"],
    capabilities: {
      sideEffect: "network" as const,
      requiresApproval: true,
    },
  },
  execute() {
    return {};
  },
};

describe("resolveHarnessToolExposure", () => {
  afterEach(() => {
    clearHarnessRegistry();
  });

  it("keeps the full terminal runtime schema", () => {
    registerTool(terminalTool);

    const [definition] = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "anything",
    }).visibleDefinitions;
    const properties = (definition?.inputSchema.properties ?? {}) as Record<string, unknown>;

    expect(Object.keys(properties)).toEqual(terminalSchemaKeys);
    expect(definition?.capabilities.requiresApproval).toBe(true);
  });

  it("keeps unavailable tools registered while excluding them from Agent exposure until readiness recovers", () => {
    let ready = false;
    registerTool(webSearchTool, {
      resolveReadiness: () =>
        ready
          ? {
              state: "ready",
              reason: "Runtime prerequisites are satisfied.",
            }
          : {
              state: "unavailable",
              reason: "Runtime prerequisite is missing.",
              code: "test_runtime_unavailable",
            },
    });

    expect(listToolDefinitions().map((definition) => definition.id)).toContain(
      "web_search",
    );

    const blocked = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "find current information",
    });
    expect(blocked.exposedToolIds).not.toContain("web_search");
    expect(blocked.blockedCapabilityReasons.web_search).toBe(
      "Runtime prerequisite is missing.",
    );

    ready = true;
    const recovered = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "find current information",
    });
    expect(recovered.exposedToolIds).toContain("web_search");
  });

  it("clears stale readiness when an existing Tool is replaced without a resolver", () => {
    registerTool(webSearchTool, {
      resolveReadiness: () => ({
        state: "unavailable",
        reason: "Old runtime is unavailable.",
        code: "old_runtime_unavailable",
      }),
    });

    expect(
      resolveHarnessToolExposure({
        source: "agent_intent",
        query: "search the web",
      }).exposedToolIds,
    ).not.toContain("web_search");

    registerTool(webSearchTool);

    const replaced = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "search the web",
    });
    expect(replaced.exposedToolIds).toContain("web_search");
    expect(replaced.blockedCapabilityReasons.web_search).toBeUndefined();
  });

  it("hides the legacy terminal_session alias from new Agent exposure", () => {
    registerTool(terminalTool);
    registerTool(terminalSessionCompatibilityTool);

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "run pnpm check",
    });

    expect(decision.exposedToolIds).toContain("terminal");
    expect(decision.exposedToolIds).not.toContain("terminal_session");
  });

  it.each([
    "README.md 里写了什么",
    "你好",
    "打开网页然后保存文件",
    "run pnpm check",
  ])("does not use user wording to hide terminal: %s", (query) => {
    registerTool(terminalTool);
    registerTool(readTool);

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query,
    });

    expect(decision.exposedToolIds).toContain("terminal");
    expect(decision.exposedToolIds).toContain("read");
  });

  it("does not use sandbox profile state to hide registered public tools", () => {
    registerTool(terminalTool);

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "run pnpm check",
      sandboxProfiles: {
        command: false,
      },
    });

    expect(decision.exposedToolIds).toContain("terminal");
    expect(decision.reasons).toEqual([]);
  });

  it("does not use chat_surface domain heuristics to hide registered public tools", () => {
    registerTool(terminalTool);
    registerTool(readTool);
    registerTool(webSearchTool);

    const decision = resolveHarnessToolExposure({
      source: "chat_surface",
      query: "整理网页并保存到本地",
    });

    expect(decision.exposedToolIds).toEqual(
      expect.arrayContaining(["terminal", "read", "web_search"]),
    );
  });

  it("preserves approval metadata but does not use it as an exposure heuristic", () => {
    registerTool({
      ...terminalTool,
      definition: {
        ...terminalTool.definition,
        capabilities: {
          ...terminalTool.definition.capabilities,
          requiresApproval: false,
        },
      },
    });

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "run pnpm check",
    });
    const terminalDefinition = decision.visibleDefinitions.find(
      (definition) => definition.id === "terminal",
    );

    expect(terminalDefinition).toBeDefined();
    expect(terminalDefinition?.capabilities.requiresApproval).toBe(false);
  });

  it("does not apply hidden legacy-read semantics to canonical built-in tools", () => {
    registerTool(readTool);
    registerTool(listTool);

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "open README.md",
    });

    expect(decision.exposedToolIds).toEqual(
      expect.arrayContaining(["read", "list"]),
    );
    expect(decision.blockedCapabilityIds).toEqual([]);
  });

  it("uses only explicit Agent Access to determine whether an external MCP tool is public", () => {
    registerTool(externalFakeTool);

    const hidden = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "use external system",
    });
    expect(hidden.exposedToolIds).not.toContain("external_fake_tool");

    const visible = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "use external system",
      allowExternal: true,
      allowedExternalToolIds: ["external_fake_tool"],
    });
    expect(visible.exposedToolIds).toContain("external_fake_tool");
  });

  it("reports an apply_patch downgrade when the requested facade is unavailable", () => {
    registerTool({
      definition: {
        id: "write",
        title: "Write",
        description: "write",
        domain: "edit",
        source: "internal",
        mode: "sync",
        inputSchema: { type: "object", properties: {} },
        tags: ["edit"],
        capabilities: {
          sideEffect: "local-write",
          requiresApproval: true,
        },
      },
      execute() {
        return {};
      },
    });

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "apply this patch",
      editFacade: "apply_patch",
    });

    expect(decision.exposedToolIds).toContain("write");
    expect(decision.exposedToolIds).not.toContain("apply_patch");
    expect(decision.reasons).toContain(
      "Workspace Edit requested apply_patch, but apply_patch is not available; materialized as write/edit/move/delete.",
    );
  });

  it("does not create semantic or runtime policy reasons for public built-in tools", () => {
    registerTool(readTool);
    registerTool(webSearchTool);
    registerTool(terminalTool);

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "公众号文章抓取后写入 HTML，需要时使用终端",
      sandboxProfiles: { command: false },
    });

    expect(decision.exposedToolIds).toEqual(
      expect.arrayContaining(["read", "web_search", "terminal"]),
    );
    expect(decision.reasons).toEqual([]);
  });
});
