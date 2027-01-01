import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { getDefaultSkillRegistry } from "./scanner.js";
import type {
  LoadedSkillResource,
  SkillManifest,
  SkillResource,
  SkillResourceKind,
} from "./types.js";

const DISCLOSABLE_DIRECTORIES: Record<string, SkillResourceKind> = {
  reference: "reference",
  references: "reference",
  template: "template",
  templates: "template",
  example: "example",
  examples: "example",
  script: "script",
  scripts: "script",
};

const toUriPath = (value: string) => value.split(path.sep).join("/");

const inferResourceKind = (relativePath: string): SkillResourceKind | null => {
  const firstSegment = relativePath.split(/[\\/]/)[0]?.toLowerCase();
  return firstSegment ? DISCLOSABLE_DIRECTORIES[firstSegment] ?? null : null;
};

const isReservedName = (name: string) => name.startsWith(".") || name.startsWith("_");
const isNestedSkillManifest = (relativePath: string) =>
  path.basename(relativePath).toLowerCase() === "skill.md";

const walkFiles = async (root: string, current = ""): Promise<string[]> => {
  const directory = path.join(root, current);
  let entries: Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }

  const result: string[] = [];
  for (const entry of entries) {
    if (isReservedName(entry.name)) continue;
    const relative = path.join(current, entry.name);
    if (entry.isDirectory()) result.push(...(await walkFiles(root, relative)));
    else if (entry.isFile() && !isNestedSkillManifest(relative)) result.push(relative);
  }
  return result;
};

export class SkillLoader {
  async listResources(manifest: SkillManifest): Promise<SkillResource[]> {
    const skillRoot = path.dirname(manifest.entry);
    const files = await walkFiles(skillRoot);
    return files
      .map((relativePath): SkillResource | null => {
        const kind = inferResourceKind(relativePath);
        if (!kind) return null;
        const normalized = toUriPath(relativePath);
        return {
          uri: `skill://${manifest.id}/${normalized}`,
          skillId: manifest.id,
          name: path.basename(relativePath),
          kind,
        };
      })
      .filter((resource): resource is SkillResource => Boolean(resource));
  }

  async loadResource(input: {
    manifest: SkillManifest;
    resource: SkillResource;
  }): Promise<LoadedSkillResource> {
    if (input.resource.skillId !== input.manifest.id) {
      throw new Error(`Skill resource ${input.resource.uri} does not belong to ${input.manifest.id}`);
    }
    const prefix = `skill://${input.manifest.id}/`;
    if (!input.resource.uri.startsWith(prefix)) {
      throw new Error(`Invalid skill resource URI: ${input.resource.uri}`);
    }
    const relative = input.resource.uri.slice(prefix.length);
    const skillRoot = path.dirname(input.manifest.entry);
    const resolved = path.resolve(skillRoot, ...relative.split("/"));
    const relativeToRoot = path.relative(skillRoot, resolved);
    if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
      throw new Error(`Skill resource escapes package root: ${input.resource.uri}`);
    }

    return {
      ...input.resource,
      content: await fs.readFile(resolved, "utf8"),
    };
  }
}

// Non-Durable reads must still resolve an advertised resource in the registry.
export async function loadSkillResource({ skillId, uri }: { skillId: string; uri: string }) {
  const registry = getDefaultSkillRegistry();
  await registry.ensureLoaded();
  const manifest = registry.get(skillId);
  if (!manifest) throw new Error(`Unknown skill: ${skillId}`);
  const loader = new SkillLoader();
  const resource = (await loader.listResources(manifest)).find(item => item.uri === uri);
  if (!resource) throw new Error(`Unknown skill resource: ${uri}`);
  return loader.loadResource({ manifest, resource });
}
