import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarnessEnvironmentSnapshot } from "../../harness/environment.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { runWithWorkspaceRootOverride } from "../workspace.js";
import { resolveTerminalRuntimeExecutable } from "../terminal/dev-runtime.js";
import { executeList } from "./list.js";
import { executeGlob } from "./glob.js";
import { executeGrep } from "./grep.js";

const host = createTimestampedTestArtifactPath("workspace", "g05-visibility");
const workspace = path.join(host, "data", "workspace");
const rg = resolveTerminalRuntimeExecutable("ripgrep").executablePath;
const write = (name: string, text = "g05-needle\n") => {
  const file = path.join(workspace, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const initGit = (cwd: string) => {
  const result = spawnSync("git", ["init", "-q"], { cwd, windowsHide: true });
  expect(result.status).toBe(0);
};
const inWorkspace = <T>(fn: () => T) => runWithWorkspaceRootOverride(workspace, fn);
const context = (args: Record<string, unknown>) => ({
  args, environment: createHarnessEnvironmentSnapshot({ workspace: { rootPath: workspace, source: "selected" } }),
  signal: new AbortController().signal,
});
const list = (args: Record<string, unknown> = {}) => inWorkspace(async () =>
  (await executeList(context(args))).contents.entries.map((entry) => entry.path));
const glob = (args: Record<string, unknown> = {}) => inWorkspace(async () =>
  (await executeGlob(context({ pattern: "**/*.txt", ...args }))).contents.matches);
const grep = (native: boolean, args: Record<string, unknown> = {}) => inWorkspace(async () =>
  (await executeGrep(context({ pattern: "g05-needle", literal: true, include: "**/*.txt", ...args }), {
    resolveExecutable: () => native && rg ? { source: "system", executablePath: rg } : { source: "unavailable" },
  })).contents);

beforeEach(() => {
  fs.mkdirSync(workspace, { recursive: true });
  initGit(host);
  fs.writeFileSync(path.join(host, ".gitignore"), "data/\n");
  write(".gitignore", "drop.txt\nsub/hidden.txt\nblocked/\n");
  write("keep.txt");
  write("drop.txt");
  write("sub/keep.txt");
  write("sub/hidden.txt");
  write("sub/.gitignore", "*.log\n!keep.log\n");
  write("sub/drop.log");
  write("sub/keep.log");
  write("blocked/hidden.txt");
});
afterEach(() => fs.rmSync(host, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("G05 logical workspace visibility", () => {
  it("does not import host ignores and applies local rules in a non-Git workspace", async () => {
    expect(await list()).toContain("keep.txt");
    expect(await list()).not.toContain("drop.txt");
    expect(await list({ path: "sub" })).not.toContain("sub/hidden.txt");
    expect(await glob()).toEqual(["keep.txt", "sub/keep.txt"]);
    expect(await glob({ pattern: "**/*.log" })).toEqual(["sub/keep.log"]);
    expect(await glob({ path: "sub" })).toEqual(["sub/keep.txt"]);
    expect(await glob({ path: "blocked" })).toEqual([]);
  });
  it.each([false, true])("keeps include and subdirectory filtering inside workspace rules (native=%s)", async (native) => {
    if (native && !rg) return;
    const result = await grep(native);
    expect(result.provider).toBe(native ? "system-ripgrep" : "node-content-scan");
    expect(result.matches.map((match) => match.path)).toEqual(["keep.txt", "sub/keep.txt"]);
    expect((await grep(native, { path: "sub" })).matches.map((match) => match.path)).toEqual(["sub/keep.txt"]);
    expect((await grep(native, { includeIgnored: true })).matches.map((match) => match.path)).toContain("drop.txt");
    expect((await grep(native, { limit: 1 })).nextOffset).toBe(1);
    expect((await grep(native, { limit: 1, offset: 1 })).matches.map((match) => match.path)).toEqual(["sub/keep.txt"]);
  });
  it("respects a real repository's local exclude and nested gitignore", async () => {
    initGit(workspace);
    fs.appendFileSync(path.join(workspace, ".git/info/exclude"), "\nlocal-only.txt\n");
    write("local-only.txt");
    expect(await glob()).toEqual(["keep.txt", "sub/keep.txt"]);
    expect((await grep(false)).matches.map((match) => match.path)).toEqual(["keep.txt", "sub/keep.txt"]);
  });
  it("honors cancellation before starting file discovery", async () => {
    const controller = new AbortController();
    controller.abort(new Error("fixture cancelled"));
    await expect(inWorkspace(() => executeList({ ...context({}), signal: controller.signal }))).rejects.toThrow("fixture cancelled");
    await expect(inWorkspace(() => executeGlob({ ...context({ pattern: "**/*.txt" }), signal: controller.signal }))).rejects.toThrow("fixture cancelled");
    await expect(inWorkspace(() => executeGrep({ ...context({ pattern: "needle" }), signal: controller.signal }))).rejects.toThrow("fixture cancelled");
  });
  it("prunes ignored directory traversal, rather than opening and discarding its contents", async () => {
    const reads = vi.spyOn(fs.promises, "readdir");
    try {
      expect(await glob()).toEqual(["keep.txt", "sub/keep.txt"]);
      const opened = (name: string) => reads.mock.calls.some(([directory]) =>
        path.relative(path.resolve(String(directory)), path.join(workspace, name)) === "",
      );
      expect(opened("blocked")).toBe(false);
      expect(opened("sub")).toBe(true);
    } finally {
      reads.mockRestore();
    }
  });
  it("recognizes a nested real repository without importing its outer repository rules", async () => {
    initGit(workspace);
    fs.appendFileSync(path.join(workspace, ".gitignore"), "inner/*.txt\n");
    write("inner/keep.txt");
    write("inner/drop.txt");
    initGit(path.join(workspace, "inner"));
    write("inner/.gitignore", "drop.txt\n");
    const expected = ["inner/keep.txt", "keep.txt", "sub/keep.txt"];
    expect(await glob()).toEqual(expected);
    expect((await grep(false)).matches.map((match) => match.path)).toEqual(expected);
    if (rg) expect((await grep(true)).matches.map((match) => match.path)).toEqual(expected);
  });
  it("uses workspace-owned .ignore and .rgignore rules with consistent precedence", async () => {
    write("rules/keep.txt");
    write("rules/drop.txt");
    write("rules/reopened.txt");
    fs.appendFileSync(path.join(workspace, ".gitignore"), "rules/*.txt\n");
    write(".ignore", "!rules/*.txt\n");
    write("rules/.rgignore", "drop.txt\n");
    const expected = ["rules/keep.txt", "rules/reopened.txt"];
    expect(await glob({ path: "rules" })).toEqual(expected);
    expect((await grep(false, { path: "rules" })).matches.map((match) => match.path)).toEqual(expected);
    if (rg) expect((await grep(true, { path: "rules" })).matches.map((match) => match.path)).toEqual(expected);
  });
  it.skipIf(!rg)("keeps native result pagination consistent across argv batches", async () => {
    for (let index = 0; index < 1100; index++) write(`batch/f${String(index).padStart(4, "0")}.txt`);
    const args = { path: "batch", offset: 1022, limit: 5 };
    const node = await grep(false, args);
    const native = await grep(true, args);
    expect(native.provider).toBe("system-ripgrep");
    expect(native.matches).toEqual(node.matches);
    expect(native.matches.map((match) => match.path)).toEqual(
      Array.from({ length: 5 }, (_, index) => `batch/f${1022 + index}.txt`),
    );
    expect(native.nextOffset).toBe(1027);
  });
  it.skipIf(!rg)("isolates ripgrep from ambient configuration", async () => {
    const previous = process.env.RIPGREP_CONFIG_PATH;
    const config = path.join(host, "rg-config");
    fs.writeFileSync(config, "--glob=!*.txt\n");
    process.env.RIPGREP_CONFIG_PATH = config;
    try {
      expect((await grep(true)).matches.map((match) => match.path)).toEqual(["keep.txt", "sub/keep.txt"]);
    } finally {
      if (previous === undefined) delete process.env.RIPGREP_CONFIG_PATH;
      else process.env.RIPGREP_CONFIG_PATH = previous;
    }
  });
  it("does not traverse explicit symlink paths, even with includeIgnored", async () => {
    const outside = path.join(host, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "g05-needle\n");
    fs.symlinkSync(outside, path.join(workspace, "alias"), process.platform === "win32" ? "junction" : "dir");
    expect(await glob({ pattern: "alias/*.txt", includeIgnored: true })).toEqual([]);
    expect((await grep(false, { include: "alias/*.txt", includeIgnored: true })).matches).toEqual([]);
    if (rg) expect((await grep(true, { include: "alias/*.txt", includeIgnored: true })).matches).toEqual([]);
  });
});
