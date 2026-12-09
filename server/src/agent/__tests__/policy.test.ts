import assert from "node:assert/strict";
import { test } from "vitest";
import * as policy from "../policy";
import type { ToolDefinition } from "@/tools/core/definitions";

const createTool = (
  overrides: Partial<ToolDefinition>,
): ToolDefinition => ({
  id: overrides.id ?? "tool",
  title: overrides.title ?? "tool",
  description: overrides.description ?? "tool",
  domain: overrides.domain ?? "read",
  source: overrides.source ?? "internal",
  mode: overrides.mode ?? "sync",
  inputSchema: overrides.inputSchema ?? {},
  tags: overrides.tags ?? [],
  capabilities: overrides.capabilities ?? {
    sideEffect: "none",
    requiresApproval: false,
  },
});

test("evaluateAgentToolPolicy allows read and web_search tools in MVP", () => {
  assert.deepEqual(policy.evaluateAgentToolPolicy(createTool({ id: "read_open" })).type, "allow");
  assert.deepEqual(
    policy.evaluateAgentToolPolicy(
      createTool({
        id: "web_search",
        domain: "web_search",
        capabilities: {
          sideEffect: "network",
          requiresApproval: false,
        },
      }),
    ).type,
    "allow",
  );
});

test("browser_action allows even an explicitly approval-marked network tool", () => {
  const definition = createTool({id:"browser_click", domain:"browser_action", capabilities:{sideEffect:"network",requiresApproval:true}});
  assert.equal(policy.evaluateAgentToolPolicy(definition).type,"allow");
  assert.equal(policy.evaluateAgentToolPolicy({...definition,domain:"edit"}).type,"require_approval");
});

test("evaluateAgentToolPolicy requires approval for risky tools", () => {
  assert.deepEqual(
    policy.evaluateAgentToolPolicy(
      createTool({
        id: "write",
        domain: "edit",
        capabilities: {
          sideEffect: "local-write",
          requiresApproval: false,
        },
      }),
    ).type,
    "require_approval",
  );
  assert.deepEqual(
    policy.evaluateAgentToolPolicy(
      createTool({
        id: "delete",
        domain: "edit",
        capabilities: {
          sideEffect: "local-write",
          requiresApproval: true,
        },
      }),
    ).type,
    "require_approval",
  );
});

test("evaluateAgentToolPolicy requires approval for external MCP tools", () => {
  assert.deepEqual(
    policy.evaluateAgentToolPolicy(
      createTool({
        id: "external_search",
        domain: "external_mcp",
        capabilities: {
          sideEffect: "network",
          requiresApproval: false,
        },
      }),
    ).type,
    "require_approval",
  );
});
