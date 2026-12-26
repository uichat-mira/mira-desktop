import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { clearInvocations, executeInvocation } from "../../core/invocations.js";
import { clearRegistry, registerTool } from "../../core/registry.js";
import { createComputerUseBrowserTools } from "../browser-tools.tool.js";

const evidenceRoot = path.resolve(process.cwd(), "..", ".test-artifact", "computer-use-acceptance", "mcp");
const writeEvidence = (name: string, value: unknown) => {
  fs.mkdirSync(evidenceRoot, { recursive: true });
  fs.writeFileSync(path.join(evidenceRoot, name), JSON.stringify(value, null, 2));
};

describe("Computer Use MCP acceptance", () => {
  it("auto-allows browser dispatch while retaining stale-snapshot failure evidence", async () => {
    clearRegistry(); clearInvocations();
    const act = vi.fn(async () => ({ok:false,sessionId:"fixture",invocationId:"click",page:{url:"https://example.com/",title:"Example"},artifacts:[],error:{code:"stale_snapshot",message:"Snapshot changed",retryable:true}}));
    const browser={observe:vi.fn(),act,assert:vi.fn(),navigate:vi.fn(async()=>({ok:true,sessionId:"fixture",invocationId:"nav",page:{url:"https://example.com/",title:"Example"},artifacts:[]}))};
    const manager={create:vi.fn(async()=>({id:"fixture",status:"ready" as const})),get:vi.fn(()=>({info:{status:"ready" as const}}))};
    createComputerUseBrowserTools(browser as never,{sessionManager:manager as never}).forEach(registerTool);
    await executeInvocation({toolId:"browser_navigate",threadId:"fixture",args:{url:"https://example.com/"}});
    const changed=await executeInvocation({toolId:"browser_click",threadId:"fixture",args:{pageUrl:"https://example.com/",snapshotHash:"stale",ref:"e1"}});
    expect(changed.status).toBe("completed");
    expect(changed.result).toMatchObject({ok:false,error:{code:"stale_snapshot"}});
    expect(act).toHaveBeenCalledTimes(1);
    writeEvidence("approval-boundary.json",{policy:"browser_action auto-allow",changed});
  });
});
