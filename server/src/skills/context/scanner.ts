import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getBuiltInSkillPackage,
  MIRA_LAB_SKILL_SOURCE,
} from "../registry.js";
import type {
  SkillExecutionManifest,
  SkillManifest,
  SkillPackageOrigin,
} from "./types.js";

const FRONTMATTER_BOUNDARY = "---";
const MAX_MANIFEST_BYTES = 16 * 1024;
const PUBLIC_VISIBILITY = "public";
const BLOCKED_VISIBILITIES = new Set(["internal", "private", "hidden"]);
const OFFICIAL_SKILL_SOURCE_ALIASES = new Set([
  "Mira",
  "Mira WenShu",
  "Kimi / WenShu",
  MIRA_LAB_SKILL_SOURCE,
]);
const CATEGORY_DISPLAY_NAMES: Record<string, string> = {
  development: "工程研发",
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

const parseFrontmatter = (raw: string) => {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== FRONTMATTER_BOUNDARY) return {} as Record<string, string>;

  const result: Record<string, string> = {};
  let closed = false;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? "";
    if (line === FRONTMATTER_BOUNDARY) {
      closed = true;
      break;
    }
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key && value) result[key] = stripQuotes(value);
  }

  return closed ? result : {};
};

const readFrontmatterWindow = async (filePath: string) => {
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
  const entryDir = process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : null;

  // System/package roots are scanned before the user root so an installed user
  // package cannot shadow an official/external Skill identity merely by reusing
  // its id. User packages remain fully discoverable when their id is unique.
  return unique([
    configured ? path.resolve(configured) : null,
    entryDir ? path.join(entryDir, "skills") : null,
    path.join(process.cwd(), "src", "skills"),
    path.join(process.cwd(), "server", "src", "skills"),
    resolveUserSkillsRoot(),
  ]);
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
    return (await fs.stat(target)).isFile();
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

const resolveExecution = (input: {
  frontmatter: Record<string, string>;
  fallbackRuntimeCapabilities: string[];
  origin: SkillPackageOrigin;
}): SkillExecutionManifest => {
  const declaredTools = parseList(
    input.frontmatter["execution.allowedTools"] ||
      input.frontmatter.allowedTools ||
      input.frontmatter.allowedToolIds ||
      input.frontmatter.tools,
  );
  const declaredRuntimes = parseList(
    input.frontmatter["execution.runtimeBindings"] ||
      input.frontmatter.runtimeBindings ||
      input.frontmatter.runtimeCapabilities ||
      input.frontmatter.privateRuntimes,
  );
  const declaredAgent = String(
    input.frontmatter["execution.agent"] || input.frontmatter.agent || "",
  ).trim();
  const declaredWorkspaceBound =
    input.frontmatter["execution.workspaceBound"] || input.frontmatter.workspaceBound;

  // Imported user Skills are instructions, not capability grants. They always
  // receive a subAgent, but no Tool/Runtime is made visible merely because the
  // Markdown asked for it. A later governed binding flow may satisfy those
  // requirements explicitly.
  const allowedTools = input.origin === "user" ? [] : declaredTools;
  const runtimeBindings =
    input.origin === "user"
      ? []
      : unique([
          ...declaredRuntimes,
          ...(declaredRuntimes.length === 0 ? input.fallbackRuntimeCapabilities : []),
        ]);
  const workspaceBound =
    input.origin === "user"
      ? false
      : declaredWorkspaceBound
        ? parseBoolean(declaredWorkspaceBound, runtimeBindings.length > 0)
        : runtimeBindings.length > 0
          ? true
          : undefined;

  return {
    context: "fork",
    agent: input.origin === "user" ? "subAgent" : declaredAgent || "subAgent",
    allowedTools,
    runtimeBindings,
    ...(workspaceBound !== undefined ? { workspaceBound } : {}),
  };
};

const readCandidateManifest = async (candidate: SkillCandidate): Promise<SkillManifest | null> => {
  let manifestWindow: string;
  try {
    manifestWindow = await readFrontmatterWindow(candidate.skillFile);
  } catch {
    return null;
  }

  const frontmatter = parseFrontmatter(manifestWindow);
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
  if (!id) return null;

  const rawSource = String(frontmatter.source || fallback?.source || "").trim();
  const rawCategory = String(
    candidate.categoryFromDirectory || frontmatter.category || fallback?.category || "",
  ).trim();
  const origin = resolveOrigin({
    userInstalled: candidate.userInstalled,
    builtIn: Boolean(fallback),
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
    ...(rawSource ? { source: normalizeSkillSource(rawSource) } : {}),
    ...(rawCategory ? { category: normalizeCategoryLabel(rawCategory) } : {}),
    ...(frontmatter.license ? { license: String(frontmatter.license).trim() } : {}),
    ...(fallback?.runtimePack
      ? { runtimeRequirements: [`${fallback.runtimePack.id}@${fallback.runtimePack.version}`] }
      : {}),
    execution: resolveExecution({
      frontmatter,
      fallbackRuntimeCapabilities: fallback?.runtimeCapabilities ?? [],
      origin,
    }),
  };
};

export async function* installedSkillEntries(paths: string[]) {
  const userSkillsRoot = resolveUserSkillsRoot();

  for (const root of paths) {
    if (!(await isDirectory(root))) continue;
    const userInstalledRoot = samePath(root, userSkillsRoot);
    const entries = await fs.readdir(root, { withFileTypes: true });

    for (const entry of entries) {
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
  async scan(paths = resolveSkillRootCandidates()): Promise<SkillManifest[]> {
    const manifests: SkillManifest[] = [];
    const seen = new Set<string>();
    for await (const candidate of installedSkillEntries(paths)) {
      const manifest = await readCandidateManifest(candidate);
      if (manifest && !seen.has(manifest.id)) {
        seen.add(manifest.id);
        manifests.push(manifest);
      }
    }
    return manifests;
  }
}

export class SkillRegistry {
  private manifests = new Map<string, SkillManifest>();
  private loaded = false;

  constructor(private readonly scanner = new SkillScanner()) {}

  async ensureLoaded() {
    if (!this.loaded) await this.refresh();
  }

  async refresh() {
    const manifests = await this.scanner.scan();
    this.manifests.clear();
    for (const manifest of manifests) this.manifests.set(manifest.id, manifest);
    this.loaded = true;
    return this.listAvailable();
  }

  register(manifest: SkillManifest) {
    this.manifests.set(manifest.id, {
      ...manifest,
      execution: manifest.execution
        ? {
            ...manifest.execution,
            allowedTools: [...manifest.execution.allowedTools],
            runtimeBindings: [...manifest.execution.runtimeBindings],
          }
        : undefined,
    });
  }

  get(id: string, version?: string) {
    const manifest = this.manifests.get(id) ?? null;
    if (!manifest || (version && manifest.version !== version)) return null;
    return {
      ...manifest,
      runtimeRequirements: manifest.runtimeRequirements
        ? [...manifest.runtimeRequirements]
        : undefined,
      execution: manifest.execution
        ? {
            ...manifest.execution,
            allowedTools: [...manifest.execution.allowedTools],
            runtimeBindings: [...manifest.execution.runtimeBindings],
          }
        : undefined,
    };
  }

  listAvailable() {
    return [...this.manifests.values()].map((manifest) => ({
      ...manifest,
      runtimeRequirements: manifest.runtimeRequirements
        ? [...manifest.runtimeRequirements]
        : undefined,
      execution: manifest.execution
        ? {
            ...manifest.execution,
            allowedTools: [...manifest.execution.allowedTools],
            runtimeBindings: [...manifest.execution.runtimeBindings],
          }
        : undefined,
    }));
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
