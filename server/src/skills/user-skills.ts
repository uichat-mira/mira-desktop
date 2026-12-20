import { wenshuSkills } from "@ui-chat-mira/wenshu";
import { checkDirectory, checkPath, checkSkillId, type PackageFiles } from "./skill-package.js";
import { parseFrontmatter, isStandardManifest, validateSkillSummary, projectSkillMetadata } from "./standard-manifest.js";
import { isUnavailableSkillId } from "./availability.js";
import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveUserSkillsRoot } from "./context/scanner.js";

const MAX_IMPORTED_SKILL_BYTES = 512 * 1024;
const RESERVED_SKILL_IDS = new Set(["docx", "xlsx", "pdf", "pptx", ...wenshuSkills.map(skill => skill.name)]);
const DEFAULT_CATEGORY = "内容创作";
const BLOCKED_VISIBILITIES = new Set(["internal", "private", "hidden"]);
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

type SkillVisibility = "public" | "internal" | "private" | "hidden";

const parseMarkdown = (raw: string) => {
  const {frontmatter, body} = parseFrontmatter(raw);
  const standard = isStandardManifest(frontmatter);
  if (standard) validateSkillSummary(frontmatter);
  const metadata = projectSkillMetadata(frontmatter);
  return {metadata, body, standard, frontmatter};
};

const deriveTitle = (body: string, fileName: string) => {
  const heading = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^#\s+\S/.test(line));
  if (heading) return heading.replace(/^#\s+/, "").trim();
  return path.basename(fileName, path.extname(fileName)).replace(/[-_]+/g, " ").trim() || "Imported Skill";
};

const deriveDescription = (body: string, title: string) => {
  const paragraph = body
    .split(/\n\s*\n/)
    .map((value) => value.replace(/^#+\s+/gm, "").trim())
    .find((value) => value && value !== title && !value.startsWith("```"));
  const compact = paragraph?.replace(/\s+/g, " ").trim();
  return compact ? compact.slice(0, 240) : `${title} 的可复用任务方法与执行说明。`;
};

const slugify = (value: string) => {
  const normalized = value.normalize("NFKC").toLowerCase();
  const compact = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-/, "");
  const slug = compact.slice(0, 64).replace(/-$/, "");
  if (slug) return slug;
  const digest = createHash("sha1").update(normalized).digest("hex").slice(0, 8);
  return `skill-${digest}`;
};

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

const normalizeVisibility = (value: unknown): SkillVisibility => {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return BLOCKED_VISIBILITIES.has(normalized)
    ? (normalized as Exclude<SkillVisibility, "public">)
    : "public";
};

const normalizeVersion = (value: string) => {
  const version = value.trim() || "1.0.0";
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error(`Skill version must use semantic versioning (for example 1.0.0): ${version}`);
  }
  return version;
};

const yamlValue = (value: string) => JSON.stringify(value);

const booleanValue = (value: unknown) => {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return false;
  return ["true", "1", "yes", "on"].includes(value.trim().toLowerCase());
};

const fileExists = async (target: string) => {
  try {
    return (await fs.stat(target)).isFile();
  } catch {
    return false;
  }
};

const directoryExists = async (target: string) => {
  try {
    return (await fs.stat(target)).isDirectory();
  } catch {
    return false;
  }
};

const userSkillIdExists = async (root: string, id: string) => {
  if (await fileExists(path.join(root, ".disabled-" + id, "SKILL.md"))) return true;
  if (await fileExists(path.join(root, id, "SKILL.md"))) return true;
  let categories: Dirent[];
  try {
    categories = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const category of categories) {
    if (!category.isDirectory()) continue;
    if (await fileExists(path.join(root, category.name, id, "SKILL.md"))) return true;
    if (await fileExists(path.join(root, category.name, `.disabled-${id}`, "SKILL.md"))) return true;
  }
  return false;
};

const resolveAvailableSkillId = async (requested: string) => {
  const root = resolveUserSkillsRoot();
  const base = RESERVED_SKILL_IDS.has(requested) ? `user-${requested}` : requested;
  let candidate = base;
  let suffix = 2;
  while (await userSkillIdExists(root, candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
};

const isPathWithin = (root: string, target: string) => {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

const requireUserSkillEntry = (entry: string) => {
  const root = resolveUserSkillsRoot();
  const resolvedEntry = path.resolve(entry);
  if (path.basename(resolvedEntry).toLowerCase() !== "skill.md" || !isPathWithin(root, resolvedEntry)) {
    throw new Error("Only user-installed Skill packages can be modified");
  }
  return resolvedEntry;
};

const EXECUTION_METADATA_KEYS = new Set([
  "executionContext", "agent", "workspaceBound", "allowedTools", "allowedToolIds",
  "tools", "runtimeBindings", "runtimeCapabilities", "privateRuntimes", "primary", "fork",
]);

const buildSkillMarkdown = (input: {
  id: string;
  name: string;
  version: string;
  source: string;
  category: string;
  description: string;
  visibility: SkillVisibility;
  featured: boolean;
  body: string;
  preservedMetadata?: Array<[string, string]>;
}) => {
  const frontmatter = [
    "---",
    `id: ${yamlValue(input.id)}`,
    `name: ${yamlValue(input.id)}`,
    `displayName: ${yamlValue(input.name)}`,
    `description: ${yamlValue(input.description)}`,
    `version: ${yamlValue(input.version)}`,
    `source: ${yamlValue(input.source)}`,
    `category: ${yamlValue(input.category)}`,
    `visibility: ${input.visibility}`,
    ...(input.featured ? ["featured: true"] : []),
    ...(input.preservedMetadata ?? [])
      .filter(([key]) => !EXECUTION_METADATA_KEYS.has(key) && !key.startsWith("execution."))
      .map(([key, value]) => `${key}: ${yamlValue(value)}`),
    "---",
  ].join("\n");
  const body = input.body.trim() || `# ${input.name}\n\n${input.description}`;
  return `${frontmatter}\n\n${body}`;
};

export type ImportedMarkdownSkill = {
  id: string;
  name: string;
  version: string;
  source: string;
  category: string;
  description: string;
  visibility: SkillVisibility;
  entry: string;
  content: string;
  featured?: boolean;
};

export type UpdateUserSkillInput = {
  name?: string;
  version?: string;
  source?: string;
  category?: string;
  description?: string;
  featured?: boolean;
};

export const importMarkdownSkill = async (input: {
  files?: PackageFiles;
  replace?: string;
  protectedIds?: Set<string>;
  verify?: (id: string, entry: string) => Promise<void>;
  fileName: string;
  content: string;
}): Promise<ImportedMarkdownSkill> => {
  if (!input.fileName.toLowerCase().endsWith(".md")) {
    throw new Error("Only Markdown (.md) files can be imported as a Skill");
  }
  const bytes = Buffer.byteLength(input.content, "utf8");
  if (bytes === 0) throw new Error("Markdown file is empty");
  if (bytes > MAX_IMPORTED_SKILL_BYTES) {
    throw new Error(`Markdown Skill exceeds ${MAX_IMPORTED_SKILL_BYTES / 1024} KB limit`);
  }

  const parsed = parseMarkdown(input.content);
  const standard = parsed.standard;
  const fallbackTitle = deriveTitle(parsed.body, input.fileName);
  const name = String(parsed.metadata.displayName || parsed.metadata.title || (standard ? parsed.metadata.name : fallbackTitle)).trim();
  if (!name) throw new Error("Skill display name is required");
  const requestedId = slugify(parsed.metadata.id || parsed.metadata.name || name);
  if (isUnavailableSkillId(requestedId)) throw new Error("Skill identity is unavailable");
  const root = resolveUserSkillsRoot();
  const previous = input.replace ? await findUserSkillDirectory(requestedId, true) : null;
  if (input.replace && (input.replace !== requestedId || !previous || RESERVED_SKILL_IDS.has(requestedId))) {
    throw new Error("原技能已变更，请重新选择");
  }
  const id = previous ? requestedId : await resolveAvailableSkillId(requestedId);
  if (input.protectedIds?.has(id) || (input.files && id !== requestedId)) throw new Error("技能名称已被占用");
  checkSkillId(id);
  if (standard && id !== requestedId) throw new Error("Standard Skill identity already exists or is reserved");
  const version = standard ? String(parsed.metadata.version || "1.0.0") : normalizeVersion(String(parsed.metadata.version || "1.0.0"));
  const source = String(parsed.metadata.source || "用户导入").trim();
  const category = normalizeCategory(String(parsed.metadata.category || DEFAULT_CATEGORY));
  const description = String(
    parsed.metadata.description || deriveDescription(parsed.body, name),
  ).trim();
  const visibility = normalizeVisibility(parsed.metadata.visibility);
  if (input.files && visibility !== "public") throw new Error("仅支持公开技能");
  const featured = booleanValue(parsed.metadata.featured);

  const preservedMetadata = Object.entries(parsed.metadata).filter(
    ([key]) =>
      ![
        "id",
        "name",
        "displayName",
        "title",
        "version",
        "source",
        "category",
        "description",
        "visibility",
        "featured",
      ].includes(key),
  );
  const content = standard ? input.content : buildSkillMarkdown({
    id,
    name,
    version,
    source,
    category,
    description,
    visibility,
    featured,
    body: parsed.body,
    preservedMetadata,
  });

  const skillDir = previous ?? path.join(root, category, id);
  const categoryDir = path.dirname(skillDir);
  const stagingRoot = path.join(root, ".staging");
  await fs.mkdir(stagingRoot, {recursive: true});
  await checkDirectory(root, stagingRoot);
  const stagingDir = path.join(stagingRoot, randomUUID());
  const backup = stagingDir + "-previous";
  await fs.mkdir(stagingDir);
  try {
    for (const [name, data] of input.files ?? []) {
      checkPath(name);
      if (name === "SKILL.md") continue;
      const target = path.join(stagingDir, name);
      await fs.mkdir(path.dirname(target), {recursive: true});
      await fs.writeFile(target, data, {flag: "wx"});
    }
    await fs.writeFile(path.join(stagingDir, "SKILL.md"), input.files?.get("SKILL.md") ?? content, {flag: "wx"});
    await fs.mkdir(categoryDir, {recursive: true});
    if (categoryDir !== root) await checkDirectory(root, categoryDir);
    if (previous) {
      await checkDirectory(root, previous);
      await fs.rename(previous, backup);
    }
    let published = false;
    try {
      await fs.rename(stagingDir, skillDir);
      published = true;
      await input.verify?.(id, path.join(skillDir, "SKILL.md"));
    } catch (error) {
      if (published) await fs.rename(skillDir, stagingDir);
      if (previous) await fs.rename(backup, previous);
      throw error;
    }
    if (previous) await fs.rm(backup, {recursive: true, force: true}).catch(() => undefined);
  } finally {
    await fs.rm(stagingDir, {recursive: true, force: true});
    await fs.rmdir(stagingRoot).catch(() => undefined);
  }

  const entry = path.join(skillDir, "SKILL.md");
  return { id, name, version, source, category, description, visibility, entry, content, featured };
};

export const updateUserSkill = async (
  entry: string,
  input: UpdateUserSkillInput,
): Promise<ImportedMarkdownSkill> => {
  const resolvedEntry = requireUserSkillEntry(entry);
  await checkDirectory(resolveUserSkillsRoot(), path.dirname(resolvedEntry));
  if (!(await fs.lstat(resolvedEntry)).isFile()) throw new Error("技能清单不支持链接");
  const raw = await fs.readFile(resolvedEntry, "utf8");
  const parsed = parseMarkdown(raw);
  const native = parsed.standard ? parsed.frontmatter : undefined;
  if (native) validateSkillSummary(native, path.basename(path.dirname(resolvedEntry)));
  const id = String(parsed.metadata.id || parsed.metadata.name || path.basename(path.dirname(resolvedEntry))).trim();
  if (isUnavailableSkillId(id)) throw new Error("Skill identity is unavailable");
  checkSkillId(id);
  const currentName = String(parsed.metadata.displayName || parsed.metadata.title || (native ? id : deriveTitle(parsed.body, "SKILL.md"))).trim();
  const name = input.name?.trim() || currentName;
  const versionText = input.version?.trim() || parsed.metadata.version || "1.0.0";
  const version = native ? versionText : normalizeVersion(versionText);
  const source = input.source?.trim() || String(parsed.metadata.source || "用户导入").trim();
  const category = normalizeCategory(
    input.category?.trim() || String(parsed.metadata.category || DEFAULT_CATEGORY),
  );
  const description = input.description?.trim() || String(
    parsed.metadata.description || deriveDescription(parsed.body, name),
  ).trim();
  const visibility = normalizeVisibility(parsed.metadata.visibility);
  const featured = input.featured ?? booleanValue(parsed.metadata.featured);
  const preservedMetadata = Object.entries(parsed.metadata).filter(
    ([key]) =>
      ![
        "id",
        "name",
        "displayName",
        "title",
        "version",
        "source",
        "category",
        "description",
        "visibility",
        "featured",
      ].includes(key),
  );
  // Keep one editable value per field. Top-level fields otherwise shadow metadata on reload.
  const fields = { displayName: name, version, source, category, visibility, featured: String(featured) };
  if (native) {
    for (const key of Object.keys(fields)) delete native[key];
  }
  const content = native
    ? ["---", ...Object.entries({
        ...native, name: id, description,
        metadata: { ...(native.metadata as Record<string, unknown> | undefined),
          ...fields },
      }).map(([key, value]) => `${key}: ${JSON.stringify(value)}`), "---", "", parsed.body, ""].join("\n")
    : buildSkillMarkdown({ id, name, version, source, category, description, visibility, featured,
        body: parsed.body, preservedMetadata });
  if (native) {
    if (Buffer.byteLength(content) > MAX_IMPORTED_SKILL_BYTES) throw new Error("技能正文超过 512 KiB");
    validateSkillSummary(parseFrontmatter(content).frontmatter, id);
  }
  const root = resolveUserSkillsRoot();
  const currentSkillDir = path.dirname(resolvedEntry);
  const targetSkillDir = path.join(root, category, id);
  let targetEntry = resolvedEntry;

  if (path.resolve(currentSkillDir) !== path.resolve(targetSkillDir)) {
    if (await fileExists(path.join(targetSkillDir, "SKILL.md"))) {
      throw new Error(`A Skill package already exists at category ${category}: ${id}`);
    }
    await fs.mkdir(path.dirname(targetSkillDir), { recursive: true });
    await checkDirectory(root, path.dirname(targetSkillDir));
    await fs.rename(currentSkillDir, targetSkillDir);
    targetEntry = path.join(targetSkillDir, "SKILL.md");
  }

  await fs.writeFile(targetEntry, content, "utf8");
  return {
    id,
    name,
    version,
    source,
    category,
    description,
    visibility,
    entry: targetEntry,
    content,
    featured,
  };
};

const findUserSkillDirectory = async (id: string, enabled: boolean) => {
  const root = resolveUserSkillsRoot();
  const targetName = enabled ? id : `.disabled-${id}`;
  const flat = path.join(root, targetName);
  if (await fileExists(path.join(flat, "SKILL.md"))) return flat;

  let categories: Dirent[] = [];
  try {
    categories = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const category of categories) {
    if (!category.isDirectory() || category.name.startsWith(".")) continue;
    const candidate = path.join(root, category.name, targetName);
    if (await fileExists(path.join(candidate, "SKILL.md"))) return candidate;
  }
  return null;
};

export const setUserSkillEnabled = async (id: string, enabled: boolean) => {
  if (enabled && isUnavailableSkillId(id)) throw new Error("Skill identity is unavailable");
  checkSkillId(id);
  const source = await findUserSkillDirectory(id, !enabled);
  if (!source) {
    const already = await findUserSkillDirectory(id, enabled);
    if (already) return { id, enabled, entry: path.join(already, "SKILL.md") };
    throw new Error(`User Skill not found: ${id}`);
  }
  await checkDirectory(resolveUserSkillsRoot(), source);
  const parent = path.dirname(source);
  const target = path.join(parent, enabled ? id : `.disabled-${id}`);
  if (await directoryExists(target)) {
    throw new Error(`Cannot change Skill enabled state because target already exists: ${target}`);
  }
  await fs.rename(source, target);
  return { id, enabled, entry: path.join(target, "SKILL.md") };
};

export const deleteUserSkill = async (entry: string) => {
  const resolvedEntry = requireUserSkillEntry(entry);
  const root = path.resolve(resolveUserSkillsRoot());
  const skillDir = path.dirname(resolvedEntry);
  const categoryDir = path.dirname(skillDir);

  await checkDirectory(root, skillDir);
  await fs.rm(skillDir, { recursive: true, force: true });

  // Canonical user packages live at <root>/<category>/<skill-id>. When the deleted
  // Skill was the last package in its category, remove that now-empty category folder too.
  // Legacy flat packages have categoryDir === root and therefore never remove the root.
  if (path.resolve(categoryDir) !== root && isPathWithin(root, categoryDir)) {
    try {
      const remaining = await fs.readdir(categoryDir);
      if (remaining.length === 0) await fs.rmdir(categoryDir);
    } catch {
      // Package deletion is the primary operation. A concurrently reused/non-empty
      // category directory must never turn a successful Skill deletion into a failure.
    }
  }
};
