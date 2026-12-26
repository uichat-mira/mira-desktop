import path from "node:path";
import { wecomOfficePackage } from "../integrations/wecom-office/package.ts";
import { feishuOfficePackage, feishuBotPackage, feishuOfficialSkillsPackage } from "../integrations/feishu-office/package.ts";
import { wenshuPackage } from "../wenshu/skill-package.ts";

// Trusted local packages only. MCP responses never supply host paths.
// Build, staged verification and the live registry consume the same declarations.
export type ConnectorPackage = {
  id: `builtin~${string}`;
  directory: string;
  requiredTool: string;
  // Optional any-of eligibility across identities (full projected tool ids).
  // Used when one skill set is shared by the bot and personal tool families.
  requiredTools?: readonly string[];
  skills: readonly { name: string; file: string; requiredTool?: string }[];
};

export const connectorPackages: readonly ConnectorPackage[] = [wenshuPackage, wecomOfficePackage, feishuOfficePackage, feishuBotPackage, feishuOfficialSkillsPackage];

export function stagedSkillDirectory(root: string, pkg: ConnectorPackage) {
  return path.join(root, pkg.id.slice("builtin~".length), "skills");
}

export function indexConnectorSkills(packages: readonly ConnectorPackage[]): ReadonlyMap<string, ConnectorPackage> {
  const owners = new Map<string, ConnectorPackage>();
  const ids = new Set<string>();
  for (const owner of packages) {
    if (!/^builtin~[a-z0-9_-]+$/.test(owner.id) || ids.has(owner.id)) {
      throw Error("Invalid or duplicate connector package: " + owner.id);
    }
    ids.add(owner.id);
    if (!owner.requiredTool.trim()) throw Error("Missing connector Skill tool: " + owner.id);
    for (const {name, file, requiredTool} of owner.skills) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64 ||
          file !== path.join(owner.directory, name, "SKILL.md")) {
        throw Error("Invalid connector Skill identity or path: " + name);
      }
      if (owners.has(name)) throw Error("Duplicate connector Skill: " + name);
      owners.set(name, requiredTool ? {...owner, requiredTool} : owner);
    }
  }
  return owners;
}

// Reserve identities even when a connector is disabled or unavailable.
export const connectorSkills = indexConnectorSkills(connectorPackages);
