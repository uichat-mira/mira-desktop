import fs from "node:fs";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { resolveHarnessToolExposure } from "./exposure.js";
import { resolveCoreCapabilityToolIds } from "./core-capability-scope.js";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resolveWenshuOfficePackRoot,
  resolveWenshuOfficeSitePackages,
} from "@/microapps/office-suite/runtime-pack-paths.js";
import { clearHarnessRegistry, listToolDefinitions } from "./registry.js";
import {
  reconcileWenshuOfficeHarnessCapabilities,
  WENSHU_OPTIONAL_CAPABILITY_IDS,
} from "./wenshu-office-capability.js";

const previousRuntimePacksDir = process.env.MIRA_RUNTIME_PACKS_DIR;
let tempRoot = "";

beforeEach(() => {
  tempRoot = createTimestampedTestArtifactPath("harness", "wenshu");
  fs.mkdirSync(tempRoot, { recursive: true });
  process.env.MIRA_RUNTIME_PACKS_DIR = tempRoot;
  clearHarnessRegistry();
});

afterEach(() => {
  clearHarnessRegistry();
  fs.rmSync(tempRoot, { recursive: true, force: true });
  if (previousRuntimePacksDir === undefined) {
    delete process.env.MIRA_RUNTIME_PACKS_DIR;
  } else {
    process.env.MIRA_RUNTIME_PACKS_DIR = previousRuntimePacksDir;
  }
});

describe("WenShu Office Harness capability reconciliation", () => {
  const native = () => resolveHarnessToolExposure({ source: "agent_intent", nativeAgent: true });
  const ordinary = () => resolveHarnessToolExposure({ source: "agent_intent" });
  it("admits only DOCX while the managed runtime pack is unavailable", () => {
    const state = reconcileWenshuOfficeHarnessCapabilities();
    expect(state.runtimePackAvailable).toBe(false);
    expect(state.registeredCapabilityIds).toEqual(["office_document", "office_pdf", "office_spreadsheet", "office_presentation"]);
    expect(native().exposedToolIds).toEqual(["office_document"]);
    expect(ordinary().exposedToolIds).toEqual([]);
    expect(resolveCoreCapabilityToolIds(listToolDefinitions()).size).toBe(0);
  });
  it("admits PDF after provisioning and revokes it when readiness is lost", () => {
    const packRoot = resolveWenshuOfficePackRoot();
    fs.mkdirSync(resolveWenshuOfficeSitePackages(), { recursive: true });
    fs.writeFileSync(path.join(packRoot, "manifest.json"), JSON.stringify({ id: "wenshu-office", version: "1.1.0" }));
    const ready = reconcileWenshuOfficeHarnessCapabilities();
    expect(ready.runtimePackAvailable).toBe(true);
    expect(native().exposedToolIds).toEqual(["office_document", "office_pdf", "office_spreadsheet", "office_presentation"]);
    expect(ordinary().exposedToolIds).toEqual([]);
    expect(resolveHarnessToolExposure({ source: "tools_list" }).exposedToolIds).toEqual([]);
    expect(listToolDefinitions().map(d=>d.id)).toEqual(["office_document","office_pdf","office_spreadsheet","office_presentation"]);
    expect(WENSHU_OPTIONAL_CAPABILITY_IDS).toContain("office_presentation");
    fs.rmSync(packRoot, { recursive: true, force: true });
    expect(native().exposedToolIds).toEqual(["office_document"]);
  });
});
