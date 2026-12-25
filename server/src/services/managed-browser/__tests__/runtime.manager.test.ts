import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ComputerUseRuntimeManager, createDefaultSystemBrowserPaths } from "../runtime/manager.js";

const root = path.resolve(process.cwd(), "..", ".test-artifact", "computer-use", "runtime-tests");
const cases: string[] = [];
function fixture() {
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "case-"));
  cases.push(dir);
  return dir;
}
afterEach(() => { for (const dir of cases.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe("system browser runtime discovery", () => {
  it("detects Chrome and Edge using existing platform paths", () => {
    expect(createDefaultSystemBrowserPaths("darwin").map(item => item.channel)).toEqual(["chrome", "edge"]);
    expect(createDefaultSystemBrowserPaths("win32").map(item => item.channel)).toContain("edge");
  });
  it("uses only an existing executable and re-evaluates availability", () => {
    const dir = fixture();
    const chrome = path.join(dir, "chrome");
    const edge = path.join(dir, "edge");
    fs.mkdirSync(chrome);
    const manager = new ComputerUseRuntimeManager({ platform: "win32", systemBrowserPaths: [
      { channel: "chrome", executablePath: chrome },
      { channel: "edge", executablePath: edge },
    ] });
    expect(manager.resolveRuntime()).toMatchObject({ status: "not_installed", strategy: "unavailable", inspectedCandidates: [] });
    fs.writeFileSync(edge, "browser");
    expect(manager.resolveRuntime()).toMatchObject({ status: "ready", strategy: "system", runtime: { channel: "edge", executablePath: edge } });
    fs.rmSync(edge);
    expect(manager.resolveRuntime()).toMatchObject({ status: "not_installed", strategy: "unavailable" });
  });
  it("does not use previously downloaded managed files or create installation directories", () => {
    const dir = fixture();
    const managed = path.join(dir, "managed-chromium.json");
    fs.writeFileSync(managed, "{}");
    const manager = new ComputerUseRuntimeManager({ systemBrowserPaths: [] });
    expect(manager.resolveRuntime()).toMatchObject({ status: "not_installed", strategy: "unavailable", reason: expect.stringContaining("Chujie") });
    expect(fs.readdirSync(dir)).toEqual(["managed-chromium.json"]);
  });
});
