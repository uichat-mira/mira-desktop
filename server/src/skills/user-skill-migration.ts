import { checkDirectory, checkSkillId } from "./skill-package.js";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { parseFrontmatter, projectSkillMetadata } from "./standard-manifest.js";
import { readFrontmatterWindow, resolveUserSkillsRoot } from "./context/scanner.js";

const DEFAULT_CATEGORY = "内容创作";

const normalizeCategory = (value: string) => {
  const normalized = value
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim()
    .replace(/^[._]+/, "")
    .trim();
  return normalized && normalized !== "." && normalized !== ".." ? normalized : DEFAULT_CATEGORY;
};

const isFile = async (target: string) => {
  try {
    return (await fs.lstat(target)).isFile();
  } catch {
    return false;
  }
};

export type UserSkillMigrationResult = {
  migrated: Array<{ id: string; from: string; to: string }>;
  skipped: Array<{ id: string; path: string; reason: string }>;
};

/**
 * One-way compatibility migration for user packages created before the canonical
 * <category>/<skill-id>/SKILL.md layout. Only direct children of the managed user
 * Skill root are considered. The whole package directory is renamed atomically so
 * references/templates/scripts travel with the manifest.
 */
export const migrateLegacyUserSkillPackages = async (): Promise<UserSkillMigrationResult> => {
  const root = resolveUserSkillsRoot();
  const result: UserSkillMigrationResult = { migrated: [], skipped: [] };

  let entries: Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.startsWith("_")) continue;

    const legacyDir = path.join(root, entry.name);
    const skillFile = path.join(legacyDir, "SKILL.md");
    if (!(await isFile(skillFile))) continue;

    let metadata: Record<string, string>;
    try {
      const { frontmatter } = parseFrontmatter(await readFrontmatterWindow(skillFile));
      metadata = projectSkillMetadata(frontmatter);
    } catch (error) {
      result.skipped.push({
        id: entry.name,
        path: legacyDir,
        reason: error instanceof Error ? error.message : "Failed to read SKILL.md",
      });
      continue;
    }

    const id = String(metadata.id || metadata.name || entry.name).trim() || entry.name;
    const category = normalizeCategory(String(metadata.category || DEFAULT_CATEGORY));
    try {
      checkSkillId(id);
    } catch {
      result.skipped.push({id, path: legacyDir, reason: "Invalid Skill id"});
      continue;
    }
    const targetDir = path.join(root, category, id);
    const targetSkillFile = path.join(targetDir, "SKILL.md");

    if (await isFile(targetSkillFile)) {
      result.skipped.push({ id, path: legacyDir, reason: `Target already exists: ${targetDir}` });
      continue;
    }

    try {
      await fs.mkdir(path.dirname(targetDir), { recursive: true });
      await checkDirectory(root, path.dirname(targetDir));
      await fs.rename(legacyDir, targetDir);
      result.migrated.push({ id, from: legacyDir, to: targetDir });
    } catch (error) {
      result.skipped.push({
        id,
        path: legacyDir,
        reason: error instanceof Error ? error.message : "Failed to migrate Skill package",
      });
    }
  }

  return result;
};
