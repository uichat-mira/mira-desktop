import { connectorSkills } from "../../mcp/connector-packages.js";
import bundledFiles from "../bundled-files.json";
import { skillInvocation, parseFrontmatter, isStandardManifest, validateSkillSummary, projectSkillMetadata, MAX_SKILL_FRONTMATTER_BYTES } from "../standard-manifest.js";
import { isUnavailableSkillId } from "../availability.js";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getBuiltInSkillPackage,
  MIRA_LAB_SKILL_SOURCE,
} from "../registry.js";
import type {
  SkillManifest,
  SkillPackageOrigin,
} from "./types.js";

const MAX_MANIFEST_BYTES = MAX_SKILL_FRONTMATTER_BYTES;
const PUBLIC_VISIBILITY = "public";
const BLOCKED_VISIBILITIES = new Set(["internal", "private", "hidden"]);
const OFFICIAL_SKILL_SOURCE_ALIASES = new Set([
  "Mira",
  MIRA_LAB_SKILL_SOURCE,
]);
const CATEGORY_DISPLAY_NAMES: Record<string, string> = {
  development: "工程研发",
  content: "内容创作",
};

const normalizeSkillSource = (value: string) =>
  OFFICIAL_SKILL_SOURCE_ALIASES.has(value) ? MIRA_LAB_SKILL_SOURCE : value;

const normalizeCategoryLabel = (value: string) =>
  CATEGORY_DISPLAY_NAMES[value.toLowerCase()] ?? value;

const stripQuotes = (value: string) => {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
};

export const readFrontmatterWindow = async (filePath: string) => {
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(MAX_MANIFEST_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
};

const unique = (values: Array<string | null | undefined>): string[] => [
  ...new Set(values.filter((value): value is string => Boolean(value))),
];

const parseList = (value: string | undefined) => {
  if (!value?.trim()) return [];
  const normalized = value.trim();
  const body =
    normalized.startsWith("[") && normalized.endsWith("]")
      ? normalized.slice(1, -1)
      : normalized;
  return unique(
    body
      .split(",")
      .map((item) => stripQuotes(item).trim())
      .filter(Boolean),
  );
};

const parseBoolean = (value: string | undefined, fallback: boolean) => {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return fallback;
};

export const resolveUserSkillsRoot = () => {
  const configured = process.env.MIRA_USER_SKILLS_ROOT?.trim();
  if (configured) return path.resolve(configured);

  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim() || process.env.APPDATA?.trim();
    if (localAppData) return path.join(localAppData, "UIChat Mira", "skills");
  }

  return path.join(os.homedir(), ".local", "share", "uichat-mira", "skills");
};

export const resolveSkillRootCandidates = () => {
  const configured = process.env.MIRA_SKILLS_ROOT?.trim();
  // Same host-owned roots for management and Pi discovery; never inspect cwd
  // or implicit project/user paths chosen by the model.
  const source = typeof import.meta.dirname === "string"
    ? path.resolve(import.meta.dirname, "..")
    : path.join(__dirname, "skills");
  return unique([path.resolve(configured || source), resolveUserSkillsRoot()]);
};

const isDirectory = async (target: string) => {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
};

const isFile = async (target: string) => {
  try {
    return (await fs.lstat(target)).isFile();
  } catch {
    return false;
  }
};

const isReservedDirectory = (name: string) => name.startsWith(".") || name.startsWith("_");

const samePath = (left: string, right: string) => {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
};

type SkillCandidate = {
  directoryId: string;
  skillFile: string;
  categoryFromDirectory?: string;
  userInstalled: boolean;
  legacyFlat: boolean;
};

const resolveOrigin = (input: {
  userInstalled: boolean;
  builtIn: boolean;
}): SkillPackageOrigin => {
  // Files under the user root are always user content, even when they reuse a
  // built-in id. Built-in fallback metadata must never grant a user package a
  // private Runtime or system provenance.
  if (input.userInstalled) return "user";
  return input.builtIn ? "built-in" : "external";
};

const readCandidateManifest = async (candidate: SkillCandidate): Promise<SkillManifest | null> => {
  let manifestWindow: string;
  try {
    manifestWindow = await readFrontmatterWindow(candidate.skillFile);
  } catch {
    return null;
  }

  let frontmatter: Record<string, string>;
  let invocation: SkillManifest["invocation"] = "unavailable";
  try {
    const {frontmatter: meta} = parseFrontmatter(manifestWindow);
    try {
      const summary = validateSkillSummary(meta, candidate.directoryId, meta.id !== undefined);
      invocation = skillInvocation(meta, candidate.directoryId, candidate.userInstalled, summary);
    } catch {
      if (isStandardManifest(meta)) return null;
    }
    frontmatter = projectSkillMetadata(meta);
    if (isStandardManifest(meta)) frontmatter.id = String(meta.name);
  } catch {
    return null;
  }
  const fallback = candidate.userInstalled
    ? undefined
    : getBuiltInSkillPackage(candidate.directoryId);
  const visibility = String(frontmatter.visibility || "").trim().toLowerCase();

  if (BLOCKED_VISIBILITIES.has(visibility)) return null;

  // Source-tree flat packages are no longer a generic public-Skill surface.
  // Flat compatibility is limited to explicit built-ins and legacy user-installed packages.
  // Every other source-tree Skill must live at <category>/<skill-id>/SKILL.md.
  const publicEligible = candidate.legacyFlat
    ? candidate.userInstalled || Boolean(fallback)
    : candidate.userInstalled || Boolean(fallback) || visibility === PUBLIC_VISIBILITY;
  if (!publicEligible) return null;

  const id = String(
    frontmatter.id || frontmatter.name || fallback?.id || candidate.directoryId,
  ).trim();
  if (!id || isUnavailableSkillId(id) || isUnavailableSkillId(candidate.directoryId) ||
      connectorSkills.has(id) || connectorSkills.has(candidate.directoryId)) return null;

  const requirements = frontmatter.runtimeRequirements || frontmatter.runtime;
  const rawSource = String(frontmatter.source || fallback?.source || "").trim();
  const rawCategory = String(
    candidate.categoryFromDirectory || frontmatter.category || fallback?.category || "",
  ).trim();
  const origin = resolveOrigin({
    userInstalled: candidate.userInstalled,
    builtIn: Boolean(fallback) || Object.hasOwn(bundledFiles, candidate.categoryFromDirectory + "/" + candidate.directoryId),
  });

  return {
    id,
    name: String(
      frontmatter.displayName ||
        frontmatter.title ||
        fallback?.name ||
        frontmatter.name ||
        id,
    ).trim(),
    description:
      String(frontmatter.description || fallback?.description || "").trim() || id,
    version: String(frontmatter.version || fallback?.version || "1.0.0"),
    entry: candidate.skillFile,
    origin,
    invocation,
    featured: parseBoolean(frontmatter.featured, false),
    runtimeRequirements: requirements
      ? parseList(requirements)
      : frontmatter.compatibility ? [frontmatter.compatibility] : undefined,
    ...(rawSource ? { source: normalizeSkillSource(rawSource) } : {}),
    ...(rawCategory ? { category: normalizeCategoryLabel(rawCategory) } : {}),
    ...(frontmatter.license ? { license: String(frontmatter.license).trim() } : {}),
  };
};

export async function* installedSkillEntries(paths: string[], disabledIds?: Set<string>) {
  // Account for a stale composer selection without ever yielding a disabled package.
  const rememberDisabled = (entry: Dirent) => {
    if (disabledIds && entry.isDirectory() && entry.name.startsWith(".disabled-")) {
      const id = entry.name.slice(".disabled-".length);
      if (id && !isUnavailableSkillId(id)) disabledIds.add(id);
    }
  };
  const userSkillsRoot = resolveUserSkillsRoot();

  for (const root of paths) {
    if (!(await isDirectory(root))) continue;
    const userInstalledRoot = samePath(root, userSkillsRoot);
    const entries = await fs.readdir(root, { withFileTypes: true });

    for (const entry of entries) {
      if (userInstalledRoot) rememberDisabled(entry);
      if (!entry.isDirectory() || isReservedDirectory(entry.name)) continue;
      const firstLevelDir = path.join(root, entry.name);
      const flatSkillFile = path.join(firstLevelDir, "SKILL.md");

      if (await isFile(flatSkillFile)) {
        yield {
          directoryId: entry.name,
          skillFile: flatSkillFile,
          userInstalled: userInstalledRoot,
          legacyFlat: true,
        };
        continue;
      }

      let skillEntries: Dirent[];
      try {
        skillEntries = await fs.readdir(firstLevelDir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const skillEntry of skillEntries) {
        if (userInstalledRoot) rememberDisabled(skillEntry);
        if (!skillEntry.isDirectory() || isReservedDirectory(skillEntry.name)) continue;
        const skillFile = path.join(firstLevelDir, skillEntry.name, "SKILL.md");
        if (!(await isFile(skillFile))) continue;

        yield {
          directoryId: skillEntry.name,
          skillFile,
          categoryFromDirectory: entry.name,
          userInstalled: userInstalledRoot,
          legacyFlat: false,
        };
      }
    }
  }
}

/**
 * Public Skill discovery contract:
 *
 *   <root>/<category>/<skill>/SKILL.md -> canonical public package layout
 *   <user-root>/<skill>/SKILL.md      -> legacy user-install compatibility only
 *   <system-root>/<skill>/SKILL.md    -> registered built-ins only
 *
 * A directory that already contains SKILL.md is a complete package boundary and is never
 * descended into. Nested references/scripts/helpers therefore cannot become independent
 * catalog entries or Agent-matchable Skills. Directories beginning with '_' or '.' are ignored.
 */
export class SkillScanner {
  async scan(paths = resolveSkillRootCandidates(), disabledIds?: Set<string>): Promise<SkillManifest[]> {
    const manifests: SkillManifest[] = [];
    const seen = new Set<string>();
    for await (const candidate of installedSkillEntries(paths, disabledIds)) {
      const manifest = await readCandidateManifest(candidate);
      if (manifest && !seen.has(manifest.id)) {
        seen.add(manifest.id);
        manifests.push(manifest);
      }
    }
    return manifests;
  }
}

const copyManifest = (manifest: SkillManifest) => ({
  ...manifest,
  runtimeRequirements: manifest.runtimeRequirements?.slice(),
});

export class SkillRegistry {
  private manifests = new Map<string, SkillManifest>();
  private loaded = false;

  constructor(private readonly scanner = new SkillScanner()) {}

  async ensureLoaded() {
    if (!this.loaded) await this.refresh();
  }

  async refresh(disabledIds?: Set<string>) {
    const manifests = await this.scanner.scan(undefined, disabledIds);
    this.manifests.clear();
    for (const manifest of manifests) this.manifests.set(manifest.id, manifest);
    this.loaded = true;
    return this.listAvailable();
  }

  get(id: string, version?: string) {
    const manifest = this.manifests.get(id);
    if (!manifest || (version && manifest.version !== version)) return null;
    return copyManifest(manifest);
  }

  listAvailable() {
    return [...this.manifests.values()].map(copyManifest);
  }

  invalidate() {
    this.loaded = false;
    this.manifests.clear();
  }
}

let defaultRegistry: SkillRegistry | null = null;

export const getDefaultSkillRegistry = () => {
  defaultRegistry ??= new SkillRegistry();
  return defaultRegistry;
};
