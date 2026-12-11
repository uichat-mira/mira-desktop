import { describe, expect, it } from "vitest";
import { createInvocationInputHash } from "@/agent/approval-fingerprint.js";
import { evaluateInvocationApproval, hasExactApprovedInvocation } from "./permissions.js";

const terminalDefinition = {
  id: "terminal",
  title: "Terminal Session",
  description: "terminal",
  domain: "terminal" as const,
  source: "internal" as const,
  mode: "stream" as const,
  inputSchema: {
    type: "object",
    required: ["command"],
    properties: {
      command: { type: "string" },
      cwd: { type: "string" },
      env: { type: "object" },
      timeoutMs: { type: "number" },
      attachSessionId: { type: "string" },
    },
  },
  tags: ["terminal"],
  capabilities: {
    sideEffect: "process" as const,
    requiresApproval: true,
    workspaceBound: true,
    workspaceBoundary: {
      argKeys: ["cwd"],
    },
  },
};

describe("browser domain approval", () => {
  it("auto-allows browser actions without erasing metadata or workspace boundaries", () => {
    const definition = {...terminalDefinition,id:"browser_click",domain:"browser_action" as const};
    expect(evaluateInvocationApproval({definition,args:{}}).type).toBe("allow");
    expect(definition.capabilities.requiresApproval).toBe(true);
    expect(evaluateInvocationApproval({definition,args:{cwd:"../outside"},environment:{workspace:{rootPath:"/workspace"}} as Parameters<typeof evaluateInvocationApproval>[0]["environment"]})).toMatchObject({type:"require_approval",scope:"workspace"});
    expect(evaluateInvocationApproval({definition:terminalDefinition,args:{}}).type).toBe("require_approval");
  });
});

describe("tool-owned approval contract", () => {
  it.each(["github", "web_search", "custom_capability"])("does not infer approval from network/domain %s", domain => {
    const definition = {...terminalDefinition,id:"network_fixture",domain,capabilities:{sideEffect:"network" as const,requiresApproval:false}};
    expect(evaluateInvocationApproval({definition,args:{}}).type).toBe("allow");
    expect(evaluateInvocationApproval({definition:{...definition,capabilities:{...definition.capabilities,requiresApproval:true}},args:{}}).type).toBe("require_approval");
  });
  it("honors a declared approval for read and external MCP regardless of side effect", () => {
    for(const domain of ["read","external_mcp"]){
      const definition={...terminalDefinition,id:"declared_approval_fixture",domain,source:domain==="external_mcp"?"external" as const:"internal" as const,capabilities:{sideEffect:"none" as const,requiresApproval:true}};
      expect(evaluateInvocationApproval({definition,args:{}}).type).toBe("require_approval");
    }
  });
});

describe("permissions exact approval reuse", () => {
  it("matches only the same toolId and exact inputHash", () => {
    const approvedArgs = {
      command: "pwd",
      cwd: ".",
    };

    expect(
      hasExactApprovedInvocation({
        toolId: "terminal",
        inputHash: createInvocationInputHash(approvedArgs),
        approvedInvocations: [
          {
            toolId: "terminal",
            inputHash: createInvocationInputHash(approvedArgs),
          },
        ],
      }),
    ).toBe(true);

    expect(
      hasExactApprovedInvocation({
        toolId: "delete",
        inputHash: createInvocationInputHash(approvedArgs),
        approvedInvocations: [
          {
            toolId: "terminal",
            inputHash: createInvocationInputHash(approvedArgs),
          },
        ],
      }),
    ).toBe(false);
  });

  it.each([
    {
      label: "new command",
      approvedArgs: {
        command: "pwd",
        attachSessionId: "session-1",
      },
      nextArgs: {
        command: "git status",
        attachSessionId: "session-1",
      },
    },
    {
      label: "new cwd",
      approvedArgs: {
        command: "pwd",
        cwd: "server",
      },
      nextArgs: {
        command: "pwd",
        cwd: "desktop",
      },
    },
    {
      label: "new env",
      approvedArgs: {
        command: "echo hi",
        env: {
          FOO: "1",
        },
      },
      nextArgs: {
        command: "echo hi",
        env: {
          FOO: "2",
        },
      },
    },
    {
      label: "new timeout",
      approvedArgs: {
        command: "pnpm check",
        timeoutMs: 2000,
      },
      nextArgs: {
        command: "pnpm check",
        timeoutMs: 5000,
      },
    },
  ])("requires approval again when terminal receives $label", ({ approvedArgs, nextArgs }) => {
    const result = evaluateInvocationApproval({
      definition: terminalDefinition,
      args: nextArgs,
      approvedInvocations: [
        {
          toolId: "terminal",
          inputHash: createInvocationInputHash(approvedArgs),
        },
      ],
      inputHash: createInvocationInputHash(nextArgs),
    });

    expect(result).toEqual({
      type: "require_approval",
      reason: "terminal requires explicit approval before execution.",
      scope: "terminal",
    });
  });
});
