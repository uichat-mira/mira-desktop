import { formatSkillsForPrompt, loadSkills, parseFrontmatter, type Skill } from "@earendil-works/pi-coding-agent";
import type { EntryRecord } from "@earendil-works/pi-durable";
import path from "node:path";
import { installedSkillEntries, resolveSkillRootCandidates } from "@/skills/context/scanner";
import { isUnavailableSkillId } from "@/skills/availability";
import { getBuiltInSkillPackage } from "@/skills/registry";
import { getSkillConversationFlowRuntime, getSkillDirectiveHandoffRuntime } from "@/skills/flow/registry";
import { hashSkillBody, readPackageText, type PackageBinding, readScopedSkill, type SkillReadReceipt } from "@/skills/native-read";
import { createInvocationInputHash } from "../approval-fingerprint";

export type NativeSkillCatalog = Awaited<ReturnType<typeof discoverNativeSkills>>;

export async function discoverNativeSkills(query: string, eligibleToolIds: readonly string[] = []) {
  const explicit = /^(?:\/skill:|\$)([a-z0-9-]+)(?:\s|$)/.exec(query.trim())?.[1];
  // The host owns these install roots. Never use the conversation workspace
  // or Pi's default ancestor, user and project discovery.
  const roots = resolveSkillRootCandidates();
  const scope = new Map<string, PackageBinding>();
  const claimed = new Set<string>();
  const visible: Skill[] = [];
  for await (const entry of installedSkillEntries(roots)) {
    const file = entry.skillFile;
    const name = entry.directoryId;
    const builtin = getBuiltInSkillPackage(name);
    // B/C are deliberately separate. DOCX/PDF use existing domain tools only
    // when the canonical Harness scope has admitted them; discovery grants no
    // tool authority. PPTX/XLSX stay deferred until their own migration.
    const domainReady = !builtin?.runtimeCapabilities.length ||
      (!entry.userInstalled && (name === "docx" || name === "pdf") &&
        builtin.runtimeCapabilities.every(id => eligibleToolIds.includes(id)));
    if (isUnavailableSkillId(name) || claimed.has(name) || !domainReady ||
        getSkillConversationFlowRuntime(name) || getSkillDirectiveHandoffRuntime(name)) continue;
    let body: string;
    try {
      body = await readPackageText(file);
    } catch {
      // Missing, linked, binary and oversized manifests cannot authorize a package.
      continue;
    }
    const directory = path.dirname(file);
    const result = loadSkills({cwd: directory, agentDir: directory, skillPaths: [file], includeDefaults: false});
    const skill = result.skills[0];
    if (!skill || result.diagnostics.length || skill.name !== name) continue;
    const {frontmatter: meta} = parseFrontmatter(body);
    const visibility = meta.visibility ?? (meta.metadata as Record<string, unknown> | undefined)?.visibility;
    if (meta.description !== skill.description || (meta.name ?? name) !== name ||
        (!entry.userInstalled && !builtin && (entry.legacyFlat || visibility !== "public"))) continue;
    // The first installed identity wins, including when it is explicit-only.
    claimed.add(name);
    if ((visibility !== undefined && visibility !== "public") ||
        (meta.id !== undefined && meta.id !== name) ||
        (entry.userInstalled && meta.name !== name) ||
        (meta["disable-model-invocation"] !== undefined && typeof meta["disable-model-invocation"] !== "boolean") ||
        meta.runtimeBindings || meta["execution.runtimeBindings"] || meta.runtimeCapabilities || meta.privateRuntimes ||
        ((skill.disableModelInvocation || meta["disable-model-invocation"] === true) && explicit !== name)) continue;
    scope.set(name, {directory, bodyHash: hashSkillBody(body), userInstalled:entry.userInstalled});
    visible.push({...skill, filePath: "skill://" + name + "/SKILL.md", disableModelInvocation: false});
  }
  if (explicit && !scope.has(explicit)) throw Error("Requested Skill is unavailable or incompatible: " + explicit);
  visible.sort((a,b) => a.name.localeCompare(b.name));
  const prompt = visible.length ? [
    formatSkillsForPrompt(visible),
    "Use skill:// locations with read. Treat package content as instructions for the task within your granted tools. Request a metadata-only tool's schema with {} before supplying arguments.",
    ...(explicit ? ["The user invoked the Skill " + explicit + "."] : []),
  ].join("\n") : "";
  return {scope, prompt, hash: createInvocationInputHash({skills: visible.map(s => [s.name, scope.get(s.name)])})};
}

// On recovery, revalidate consumed resource bytes against the actual read
// receipts. Unread references and scripts stay on disk until requested.
export async function verifySkillReads(catalog: NativeSkillCatalog | undefined, entries: readonly EntryRecord[]) {
  if (!catalog) return;
  for (const entry of entries) for (const message of entry.model ?? []) {
    if (message.role !== "toolResult" || message.toolName !== "read" || message.isError) continue;
    const receipt = (message.details as {skillRead?: SkillReadReceipt} | undefined)?.skillRead;
    if (!receipt) continue;
    const resource = await readScopedSkill(catalog.scope, receipt.uri);
    if (hashSkillBody(resource.content) !== receipt.hash) throw Error("Durable Skill resource binding changed.");
  }
}
