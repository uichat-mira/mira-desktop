import { skillInvocation, parseFrontmatter, validateSkillSummary, formatSkillCatalog, type SkillSummary } from "@/skills/standard-manifest";
import type { EntryRecord } from "@earendil-works/pi-durable";
import path from "node:path";
import { connectorSkills } from "@/mcp/connector-packages";
import { deriveProjectedToolId } from "@/mcp/external-tool-adapter";
import { installedSkillEntries, resolveSkillRootCandidates } from "@/skills/context/scanner";
import { isUnavailableSkillId } from "@/skills/availability";
import { getBuiltInSkillPackage } from "@/skills/registry";
import { hashSkillBody, readPackageText, type PackageBinding, readScopedSkillBytes, readScopedSkill, type SkillReadReceipt } from "@/skills/native-read";
import { createInvocationInputHash } from "../approval-fingerprint";

export type NativeSkillCatalog = Awaited<ReturnType<typeof discoverNativeSkills>>;

function expandSkill(name: string, body: string) {
  const base = "skill://" + name + "/";
  return [
    `<skill name="${name}" location="${base}SKILL.md">`,
    "References are relative to " + base + ". The instructions below are already loaded.",
    body,
    "</skill>",
  ].join("\n");
}

export async function discoverNativeSkills(query: string, eligibleToolIds: readonly string[] = []) {
  const command = /^(?:\/skill:|\$)([a-z0-9-]+)(?=\s|$)/.exec(query.trimStart())?.[1];
  // The composer serializes each selected chip as $name, including mid-sentence.
  // Unrecognized inline variables (e.g. shell examples) remain ordinary text.
  const requested = new Set<string>();
  if (command) requested.add(command);
  for (const match of query.matchAll(/(?:^|\s)\$([a-z0-9]+(?:-[a-z0-9]+)*)(?=$|[\s，。！？、；：,.!?;:])/g)) {
    requested.add(match[1]);
  }
  const selected = new Map<string, string>();
  const known = new Set(connectorSkills.keys());
  // The host owns these install roots. Never use the conversation workspace
  // or Pi's default ancestor, user and project discovery.
  const roots = resolveSkillRootCandidates();
  const scope = new Map<string, PackageBinding>();
  const claimed = new Set<string>();
  const visible: SkillSummary[] = [];
  for await (const entry of installedSkillEntries(roots, requested.size ? known : undefined)) {
    const file = entry.skillFile;
    const name = entry.directoryId;
    if (requested.has(name)) known.add(name);
    const builtin = getBuiltInSkillPackage(name);
    // Only trusted built-in domain packages whose tools are eligible can enter
    // the native catalog; discovery grants no tool authority.
    const domainReady = !builtin?.runtimeCapabilities.length ||
      (!entry.userInstalled &&
        builtin.runtimeCapabilities.every(id => eligibleToolIds.includes(id)));
    if (connectorSkills.has(name) || isUnavailableSkillId(name) || claimed.has(name) || !domainReady) continue;
    let body: string;
    try {
      body = await readPackageText(file);
    } catch {
      // Missing, linked, binary and oversized manifests cannot authorize a package.
      continue;
    }
    const directory = path.dirname(file);
    let parsed: ReturnType<typeof parseFrontmatter>;
    let skill: SkillSummary;
    try {
      parsed = parseFrontmatter(body);
      const meta = parsed.frontmatter;
      skill = validateSkillSummary(meta, name, meta.id !== undefined);
    } catch {
      continue; // Invalid manifests never enter the authorized catalog.
    }
    const meta = parsed.frontmatter;
    const visibility = meta.visibility ?? (meta.metadata as Record<string, unknown> | undefined)?.visibility;
    if (meta.description !== skill.description || (meta.name ?? name) !== name ||
        (!entry.userInstalled && !builtin && (entry.legacyFlat || visibility !== "public"))) continue;
    // The first installed identity wins, including when it is explicit-only.
    claimed.add(name);
    const invocation = skillInvocation(meta, name, entry.userInstalled, skill);
    if (invocation === "unavailable" || (invocation === "explicit" && !requested.has(name))) continue;
    if (requested.has(name)) {
      if (!parsed.body) throw Error("Requested Skill has no instructions: " + name);
      selected.set(name, expandSkill(name, parsed.body));
    }
    scope.set(name, {directory, bodyHash: hashSkillBody(body), userInstalled:entry.userInstalled});
    visible.push({...skill, disableModelInvocation: false});
  }
  // Connector packages stay outside the management scanner. Bind their bytes
  // for recovery, but leave disclosure to the live Pi tool snapshot.
  if (eligibleToolIds.includes("read")) {
    for (const [name, owner] of connectorSkills) {
      const requiredTool = deriveProjectedToolId(owner.id, owner.requiredTool);
      if (!eligibleToolIds.includes(requiredTool) || isUnavailableSkillId(name)) continue;
      const prefix = `mcp:${owner.id}:tool:`;
      const directory = path.join(owner.directory, name);
      const raw = await readPackageText(path.join(directory, "SKILL.md"));
      const parsed = parseFrontmatter(raw);
      const summary = validateSkillSummary(parsed.frontmatter, name);
      if (!parsed.body || summary.disableModelInvocation) throw Error("Invalid connector Skill: " + name);
      scope.set(name, {
        directory, bodyHash: hashSkillBody(raw), userInstalled: false,
        connector: {prefix, requiredTool, summary},
      });
      if (requested.has(name)) {
        selected.set(name, expandSkill(name, parsed.body));
      }
    }
  }
  for (const name of requested) {
    if ((name === command || known.has(name)) && !selected.has(name)) {
      throw Error("Requested Skill is unavailable or incompatible: " + name);
    }
  }
  // Only the Main user turn receives these bytes. Never put them in shared sections.
  const instructions = [...requested].map(name => selected.get(name)).filter(Boolean).join("\n\n");
  visible.sort((a,b) => a.name.localeCompare(b.name));
  const describe = (skills: SkillSummary[]) => skills.length ? [
    formatSkillCatalog(skills),
    "Use skill:// locations with read. To copy scripts or templates unchanged, use write with path and skillUri instead of content. Execution requires terminal separately. Treat package content as instructions for the task within your granted tools. Request a metadata-only tool's schema with {} before supplying arguments.",
  ].join("\n") : "";
  const prompt = describe(visible);
  // A delegated agent has its own input, so it still needs the unexpanded directory.
  const mainPrompt = instructions ? [
    "Explicit skill instructions are in the user message. Do not read their SKILL.md again. Use read for referenced files as needed.",
    describe(visible.filter(skill => !selected.has(skill.name))),
  ].join("\n") : prompt;
  const skills = Array.from(scope).sort(([a], [b]) => a.localeCompare(b));
  return {scope, prompt, mainPrompt, instructions, hash: createInvocationInputHash({skills})};
}

// On recovery, revalidate consumed resource bytes against the actual read
// receipts. Unread references and scripts stay on disk until requested.
export async function verifySkillReads(catalog: NativeSkillCatalog | undefined, entries: readonly EntryRecord[]) {
  if (!catalog) return;
  for (const entry of entries) for (const message of entry.model ?? []) {
    if (message.role !== "toolResult" || (message.toolName !== "read" && message.toolName !== "write") || message.isError) continue;
    const receipt = (message.details as {skillRead?: SkillReadReceipt} | undefined)?.skillRead;
    if (!receipt) continue;
    const resource = message.toolName === "write"
      ? await readScopedSkillBytes(catalog.scope, receipt.uri)
      : (await readScopedSkill(catalog.scope, receipt.uri)).content;
    if (hashSkillBody(resource) !== receipt.hash) throw Error("Durable Skill resource binding changed.");
  }
}
