import { describe, expect, it } from "vitest";
import {
  getSkillCatalogDetail,
  getSkillCatalogFileContent,
  listSkillCatalogSummaries,
} from "./catalog.js";

describe("Skill presentation catalog", () => {
  it("keeps list payload lightweight and separates Skill origin from runtime requirements", async () => {
    const skills = await listSkillCatalogSummaries();
    const example = skills.find((skill) => skill.id === "github-collaboration");

    const builtIns = skills.filter((skill) => skill.origin === "built-in");
    for (const id of ["docx", "xlsx", "pptx", "pdf"]) {
      expect(builtIns.some((skill) => skill.id === id)).toBe(false);
    }
    expect(example).toMatchObject({
      id: "github-collaboration",
      origin: "built-in",
    });
    expect(example).not.toHaveProperty("packageStatus");
    expect(example?.runtimeRequirements).toEqual([]);
    expect(example).not.toHaveProperty("files");
    expect(example).not.toHaveProperty("content");
    expect(example).not.toHaveProperty("fileContents");
  });

  it("loads file descriptors only for detail and reads text content on demand", async () => {
    const detail = await getSkillCatalogDetail("github-collaboration");
    expect(detail?.files.some((file) => file.path === "SKILL.md" && file.contentAvailable)).toBe(true);

    const content = await getSkillCatalogFileContent("github-collaboration", "SKILL.md");
    expect(content?.content).toContain("description:");
    expect(content?.truncated).toBe(false);
  });

  it("rejects path traversal and missing package files", async () => {
    await expect(getSkillCatalogFileContent("github-collaboration", "../registry.ts")).resolves.toBeNull();
    await expect(getSkillCatalogFileContent("missing", "SKILL.md")).resolves.toBeNull();
  });
});
