// Agent Skills is a format contract, not an agent runtime. The host owns
// discovery and authorization; this module only parses and renders metadata.
import { isMap, isScalar, parseDocument } from "yaml";

export const MAX_SKILL_FRONTMATTER_BYTES = 16 * 1024;
export type SkillFrontmatter = Record<string, unknown>;

function isRecord(value: unknown): value is SkillFrontmatter {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseFrontmatter(raw: string): { frontmatter: SkillFrontmatter; body: string } {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!/^---[ \t]*(?:\n|$)/.test(normalized)) return {frontmatter: {}, body: normalized.trim()};
  const opening = normalized.indexOf("\n") + 1;
  if (!opening) throw new Error("Missing Skill frontmatter boundary");
  const rest = normalized.slice(opening);
  const closing = /^---[ \t]*(?:\n|$)/m.exec(rest);
  if (!closing || Buffer.byteLength(normalized.slice(0, opening + closing.index + closing[0].length), "utf8") > MAX_SKILL_FRONTMATTER_BYTES) {
    throw new Error("Missing or oversized Skill frontmatter boundary");
  }
  const document = parseDocument(rest.slice(0, closing.index), {uniqueKeys: true, strict: true});
  if (document.errors.length || document.warnings.length || !isMap(document.contents) ||
      document.contents.items.some(pair => !isScalar(pair.key) || typeof pair.key.value !== "string")) {
    throw new Error("Invalid Skill YAML mapping");
  }
  // Aliases are not needed by the standard and may amplify untrusted inputs.
  const frontmatter: unknown = document.toJS({maxAliasCount: 0});
  if (!isRecord(frontmatter)) throw new Error("Invalid Skill frontmatter");
  return {frontmatter, body: rest.slice(closing.index + closing[0].length).trim()};
}

export type SkillSummary = { name: string; description: string; disableModelInvocation: boolean };

export function validateSkillSummary(frontmatter: SkillFrontmatter, directoryName?: string, legacy = false): SkillSummary {
  const name = legacy ? frontmatter.name ?? directoryName : frontmatter.name;
  const description = frontmatter.description;
  if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
      (directoryName !== undefined && name !== directoryName)) {
    throw new Error("Invalid Skill name or directory identity");
  }
  if (typeof description !== "string" || !description.trim() || description.length > 1024) {
    throw new Error("Invalid Skill description");
  }
  if (frontmatter.metadata !== undefined && !isRecord(frontmatter.metadata)) throw new Error("Invalid Skill metadata");
  if (!legacy) {
    if (isRecord(frontmatter.metadata) && Object.values(frontmatter.metadata).some(value => typeof value !== "string")) {
      throw new Error("Invalid Skill metadata values");
    }
    const compatibility = frontmatter.compatibility;
    if (compatibility !== undefined && (typeof compatibility !== "string" || !compatibility.trim() || compatibility.length > 500)) {
      throw new Error("Invalid Skill compatibility");
    }
    for (const key of ["license", "allowed-tools"]) {
      if (frontmatter[key] !== undefined && typeof frontmatter[key] !== "string") {
        throw new Error("Invalid Skill " + key);
      }
    }
  }
  const explicitOnly = frontmatter["disable-model-invocation"];
  if (explicitOnly !== undefined && typeof explicitOnly !== "boolean") throw new Error("Invalid Skill invocation flag");
  // Preserve the existing management projection's explicit-only restriction
  // when a package stores it in metadata. A top-level boolean takes precedence.
  const metadataExplicitOnly = isRecord(frontmatter.metadata) && frontmatter.metadata["disable-model-invocation"] === "true";
  return {name, description, disableModelInvocation: explicitOnly === true || (explicitOnly === undefined && metadataExplicitOnly)};
}

// Existing explicit id-based Markdown packages are not standard manifests.
// Never treat a malformed standard declaration as a legacy import.
export const isStandardManifest = (frontmatter: SkillFrontmatter) =>
  frontmatter.id === undefined && (
    Object.hasOwn(frontmatter, "name") ||
    (!Object.hasOwn(frontmatter, "title") && !Object.hasOwn(frontmatter, "displayName") &&
      ["description", "metadata", "compatibility", "allowed-tools", "disable-model-invocation"]
        .some(key => Object.hasOwn(frontmatter, key)))
  );

// Preserve the existing management/legacy projection, not a second parser.
// Keep list values for package metadata and dependency display.
export function projectSkillMetadata(frontmatter: SkillFrontmatter): Record<string, string> {
  const metadata = isRecord(frontmatter.metadata) ? frontmatter.metadata : {};
  const values = {...metadata, ...frontmatter};
  // Only top-level identity fields can name a package, including during migration.
  if (!Object.hasOwn(frontmatter, "id")) delete values.id;
  if (!Object.hasOwn(frontmatter, "name")) delete values.name;
  return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => {
    if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") return [[key, String(value)]];
    if (Array.isArray(value) && value.every(item => typeof item === "string")) return [[key, JSON.stringify(value)]];
    return [];
  }));
}

const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function formatSkillCatalog(skills: readonly SkillSummary[]): string {
  const visible = skills.filter(skill => !skill.disableModelInvocation);
  if (!visible.length) return "";
  return [
    "The following skills provide specialized instructions for specific tasks.",
    "Use the read tool to load the selected Skill when its description matches the task.",
    "Resolve package resources relative to the Skill's skill:// location.",
    "",
    "<available_skills>",
    ...visible.flatMap(skill => [
      "  <skill>",
      "    <name>" + escapeXml(skill.name) + "</name>",
      "    <description>" + escapeXml(skill.description) + "</description>",
      "    <location>skill://" + escapeXml(skill.name) + "/SKILL.md</location>",
      "  </skill>",
    ]),
    "</available_skills>",
  ].join("\n");
}

// Management may still show an incompatible package for repair or removal.
// Only an eligible package may be offered to the composer or Durable.
export function skillInvocation(meta: SkillFrontmatter, name: string, userInstalled: boolean, summary: SkillSummary) {
  const visibility = meta.visibility ?? (meta.metadata as SkillFrontmatter | undefined)?.visibility;
  if ((visibility !== undefined && visibility !== "public") ||
      (meta.id !== undefined && meta.id !== name) ||
      (userInstalled && meta.name !== name) ||
      meta.runtimeBindings || meta["execution.runtimeBindings"] || meta.runtimeCapabilities || meta.privateRuntimes) {
    return "unavailable";
  }
  return summary.disableModelInvocation ? "explicit" : "automatic";
}
