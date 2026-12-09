import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarnessEnvironmentSnapshot } from "../../harness/environment.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { clearWorkspaceSelection } from "../workspace.js";
import { grepTool } from "./grep.tool.js";
import { readTool } from "./read.tool.js";

const tempRoot = createTimestampedTestArtifactPath("workspace", "grep-tool");

const context = (args: Record<string, unknown>) => ({
  invocationId: "grep-test",
  args,
  signal: new AbortController().signal,
  environment: createHarnessEnvironmentSnapshot(),
  pushEvent() {},
  addArtifact(artifact: any) {
    return { id: "artifact-1", ...artifact };
  },
});

describe("grep tool", () => {
  beforeEach(() => {
    fs.mkdirSync(tempRoot, { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: tempRoot, windowsHide: true });
    fs.mkdirSync(path.join(tempRoot, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(tempRoot, "src", "planner.ts"),
      "before\nconst answerReadiness = true;\nafter\n",
    );
    fs.writeFileSync(path.join(tempRoot, "src", "notes.md"), "answerReadiness notes\n");
    process.env.UI_CHAT_WORKSPACE_ROOT = tempRoot;
    clearWorkspaceSelection();
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    delete process.env.UI_CHAT_WORKSPACE_ROOT;
    clearWorkspaceSelection();
  });

  it("searches content with include filtering and context", async () => {
    const result = await grepTool.execute(
      context({
        pattern: "answerReadiness",
        path: "src",
        include: "**/*.ts",
        literal: true,
        context: 1,
        limit: 10,
      }),
    );

    expect(result.structuredContent).toMatchObject({
      type: "grep",
      pattern: "answerReadiness",
      path: "src",
      returnedCount: 1,
      offset: 0,
      hasMore: false,
      matches: [
        {
          path: "src/planner.ts",
          line: 2,
          column: 7,
          before: ["before"],
          after: ["after"],
        },
      ],
    });
  });

  it("traces a cross-file call from search locations to original source evidence", async () => {
    fs.writeFileSync(path.join(tempRoot, "src", "entry.ts"), "import { resolvePolicy } from './policy';\nexport const run = () => resolvePolicy();\n");
    fs.writeFileSync(path.join(tempRoot, "src", "policy.ts"), "export const resolvePolicy = () => 'approved';\n");
    const hits = await grepTool.execute(context({ pattern: "resolvePolicy", literal: true, path: "src", include: "**/*.ts" }));
    expect(hits.structuredContent).toMatchObject({ type: "grep", matches: expect.arrayContaining([
      expect.objectContaining({ path: "src/entry.ts", line: 2 }),
      expect.objectContaining({ path: "src/policy.ts", line: 1 }),
    ]) });
    const caller = await readTool.execute(context({ path: "src/entry.ts", offset: 0, limit: 2 }));
    const callee = await readTool.execute(context({ path: "src/policy.ts", offset: 0, limit: 1 }));
    expect(caller.structuredContent).toMatchObject({ path: "src/entry.ts", startLine: 1, endLine: 2, source: { text: expect.stringContaining("run = () => resolvePolicy()") } });
    expect(callee.structuredContent).toMatchObject({ path: "src/policy.ts", startLine: 1, source: { text: expect.stringContaining("resolvePolicy = () => 'approved'") } });
  });

  it("uses a compact but capable search contract", () => {
    expect(grepTool.definition.description).toContain("regex by default");
    expect(grepTool.definition.description).toContain("literal=true");
    expect(Object.keys(grepTool.definition.inputSchema.properties ?? {})).toEqual([
      "pattern",
      "path",
      "include",
      "literal",
      "caseSensitive",
      "context",
      "offset",
      "limit",
      "includeIgnored",
    ]);
  });

  it("rejects a missing pattern", async () => {
    await expect(grepTool.execute(context({}))).rejects.toThrow("pattern is required");
  });
});
