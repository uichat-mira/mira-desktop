import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { builtinBinding, eligibleBuiltins } from "../mcp/builtin";
import { getToolImplementation } from "../harness/registry";
import { runWithWorkspaceRootOverride } from "../tools/workspace";
import { createTimestampedTestArtifactPath } from "../test-support/artifacts";
import type { ToolInvocationContext } from "../tools/core/definitions";
import { wenshuConnector } from "./builtin";

const session = () => ({ profileId: "local", threadId: "thread", userId: 1 });
const id = "mcp:builtin~wenshu:tool:docx_create";

test("missing interpreter fails closed without touching a workspace", async () => {
  const service = wenshuConnector(
    createTimestampedTestArtifactPath("wenshu", "missing"),
    session,
  );
  try {
    await service.setOwner("local");
    expect(service.status).toBe("python");
    expect(getToolImplementation(id)).toBeUndefined();
  } finally {
    await service.stop();
  }
});

test.runIf(process.env.WENSHU_PYTHON && process.env.WENSHU_SOFFICE)(
  "binds per invocation, rejects stale handles, cancels and publishes only completed artifacts",
  async () => {
    const service = wenshuConnector(process.env.WENSHU_PYTHON!, session);
    const root = createTimestampedTestArtifactPath("wenshu", "owner");
    const child = path.join(root, "child");
    fs.mkdirSync(child, { recursive: true });
    const addArtifact = vi.fn();
    const args = {
      title: "Summary",
      sections: [{ heading: "Income", body: "120" }],
      output: "a.docx",
    };
    const controller = new AbortController();
    const ctx = {
      ...session(),
      args,
      addArtifact,
      signal: controller.signal,
    } as unknown as ToolInvocationContext;
    try {
      await service.setOwner("local");
      expect(service.status).toBe("ready");
      const original = getToolImplementation(id)!;
      const binding = builtinBinding(id);
      await expect(
        original.execute({ ...ctx, threadId: "foreign" }),
      ).rejects.toThrow();
      await service.setOwner();
      expect(getToolImplementation(id)).toBeUndefined();
      await service.setOwner("local");
      expect(builtinBinding(id)).not.toBe(binding);
      expect(eligibleBuiltins().filter((t) => t.id === id)).toHaveLength(1);
      await expect(original.execute(ctx)).rejects.toThrow();
      const tool = getToolImplementation(id)!;
      await runWithWorkspaceRootOverride(child, async () => {
        expect(
          (
            await tool.execute({
              ...ctx,
              args: { ...args, output: "../escape.docx" },
            })
          ).isError,
        ).toBe(true);
        expect(fs.existsSync(path.join(root, "escape.docx"))).toBe(false);
        const pending = tool.execute({
          ...ctx,
          args: { ...args, sections: Array(2500).fill(args.sections[0]) },
        });
        const staged = () =>
          fs.readdirSync(child).some((n) => n.startsWith(".wenshu-"));
        await vi.waitFor(() => expect(staged()).toBe(true), { interval: 10 });
        controller.abort();
        await expect(pending).rejects.toThrow();
        await vi.waitFor(() => expect(staged()).toBe(false));
        expect(fs.existsSync(path.join(child, args.output))).toBe(false);
        expect(addArtifact).not.toHaveBeenCalled();
        const result = await tool.execute({
          ...ctx,
          signal: new AbortController().signal,
        });
        expect(result.isError).toBe(false);
        expect(addArtifact).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            kind: "document",
            metadata: expect.objectContaining({ path: args.output }),
          }),
        );
        const create = getToolImplementation("mcp:builtin~wenshu:tool:xlsx_create")!;
        const sheet = await create.execute({
          ...ctx,
          signal: new AbortController().signal,
          args: {
            sheets: { Sales: [[120, 80, "=A1-B1"]], Summary: [["=Sales!C1"]] },
            output: "profit.xlsx",
          },
        });
        expect(sheet.isError).toBe(false);
        expect(JSON.stringify(sheet.content)).toContain("IronCalc");
        expect(addArtifact).toHaveBeenLastCalledWith(
          expect.objectContaining({
            kind: "table",
            metadata: expect.objectContaining({ path: "profit.xlsx" }),
          }),
        );
      });
    } finally {
      await service.stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);
