import { describe, expect, test } from "vitest";
import { createInvocationInputHash } from "@/agent/approval-fingerprint.js";
import {
  claimInvocationApproval,
  clearInvocations,
  executeInvocation,
  finalizeClaimedInvocationApproval,
  getInvocation,
  resolveInvocationApproval,
} from "../invocations.js";
import { clearRegistry, registerTool } from "../registry.js";
import type { ToolImplementation } from "../definitions.js";

const args = { path: "fixture.txt", value: "fixture" };
const registerClick = () => registerTool({
  definition: {
    id:"fixture_edit", title:"Fixture edit", description:"Test-only approval-bound edit.",
    domain:"edit", source:"internal", mode:"sync",
    inputSchema:{type:"object",additionalProperties:false,required:["path","value"],properties:{path:{type:"string"},value:{type:"string"}}},
    capabilities:{sideEffect:"local-write",requiresApproval:true},
    behavior:{readOnly:false,destructive:true,idempotent:false,openWorld:false},
  },
  execute:async()=>({structuredContent:{ok:true}}),
} as ToolImplementation);

describe("MCP approval resolution", () => {
  test("persists a rejected original invocation as cancelled", async () => {
    clearRegistry(); clearInvocations();
    registerClick();
    const pending = await executeInvocation({ toolId: "fixture_edit", args });
    expect(pending.status).toBe("awaiting_approval");
    const resolved = resolveInvocationApproval({ invocationId: pending.id, decision: "rejected", reason: "Unsafe action" });
    expect(resolved.status).toBe("cancelled");
    expect(getInvocation(pending.id)?.approval?.resolution?.decision).toBe("rejected");
    expect(getInvocation(pending.id)?.error?.failureCode).toBe("cancelled");
  });

  test("claims an approval exactly once before resumed execution", async () => {
    clearRegistry(); clearInvocations();
    registerClick();
    const pending = await executeInvocation({ toolId: "fixture_edit", args, userId: 7 });
    expect(pending.status).toBe("awaiting_approval");

    const claimed = claimInvocationApproval({
      invocationId: pending.id,
      userId: 7,
      reason: "Approved from Mira Mobile",
    });
    expect(claimed.status).toBe("running");
    expect(claimed.approval?.resolution?.decision).toBe("approved");

    expect(() =>
      claimInvocationApproval({
        invocationId: pending.id,
        userId: 7,
      }),
    ).toThrow("approval is no longer available");

    const finalized = finalizeClaimedInvocationApproval({
      invocationId: pending.id,
      resolutionInvocationId: "resumed-1",
      status: "completed",
    });
    expect(finalized.status).toBe("completed");
    expect(finalized.approval?.resolution?.resolutionInvocationId).toBe("resumed-1");
  });

  test("hides claimed approvals from a different user", async () => {
    clearRegistry(); clearInvocations();
    registerClick();
    const pending = await executeInvocation({ toolId: "fixture_edit", args, userId: 7 });

    expect(() =>
      claimInvocationApproval({
        invocationId: pending.id,
        userId: 99,
      }),
    ).toThrow("Invocation was not found");
    expect(getInvocation(pending.id)?.status).toBe("awaiting_approval");
  });

  test("links an approved original invocation to its resumed invocation", async () => {
    clearRegistry(); clearInvocations();
    registerClick();
    const pending = await executeInvocation({ toolId: "fixture_edit", args });
    const resumed = await executeInvocation({ toolId: "fixture_edit", args, approvedInvocations: [{ toolId: "fixture_edit", inputHash: createInvocationInputHash(args) }] });
    const resolved = resolveInvocationApproval({ invocationId: pending.id, decision: "approved", resolutionInvocationId: resumed.id });
    expect(resolved.status).toBe("completed");
    expect(getInvocation(pending.id)?.approval?.resolution?.resolutionInvocationId).toBe(resumed.id);
  });
});
