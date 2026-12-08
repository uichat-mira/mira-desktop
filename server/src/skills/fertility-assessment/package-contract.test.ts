import path from "node:path";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SkillScanner } from "../context/scanner.js";
import { getSkillDirectiveHandoffRuntime } from "../flow/registry.js";
import { fertilityAssessmentRuntime } from "./runtime.js";

const skillsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("suspended fertility-assessment Skill package", () => {
  it("keeps the package and business resources without exposing it", async () => {
    const manifests = await new SkillScanner().scan([skillsRoot]);
    expect(manifests.filter(manifest => manifest.id.startsWith("fertility-"))).toEqual([]);
    const packageRoot = path.join(skillsRoot, "健康", "fertility-assessment");
    await expect(fs.readFile(path.join(packageRoot, "SKILL.md"), "utf8")).resolves.toContain("visibility: internal");
    await expect(fs.readFile(path.join(packageRoot, "references", "assessment-framework.md"), "utf8")).resolves.toBeTruthy();
    await expect(fs.readFile(path.join(packageRoot, "references", "report-contract.md"), "utf8")).resolves.toBeTruthy();
    expect(fertilityAssessmentRuntime.createInitialState()).toBeDefined();
    expect(getSkillDirectiveHandoffRuntime("fertility-report")).toBeNull();
  });
});
