import { section } from "@earendil-works/pi-durable";
import { getHarnessEnvironmentSnapshot } from "@/harness/environment";
import { resolveHarnessToolExposure } from "@/harness/exposure-core";
import { resolveWorkspaceEditFacadeForModel } from "@/harness/edit-facade";
import { resolveHarnessCapabilityProfiles } from "@/harness/profiles";
import { listToolDefinitions } from "@/harness/registry";
import { resolveToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { reconcileWenshuOfficeHarnessCapabilities } from "@/harness/wenshu-office-capability";
import { resolveAgentEligibleExternalMcpCapabilities } from "@/mcp/external";
import type { DurableHostContext } from "./host-context";
import { resolveRequestedToolGroupHints } from "../nodes/requested-tool-groups";
import type { AgentToolExposureState } from "../types";

/** Project the existing authority/readiness envelope, not a second disclosure
 * state. Main uses the authored baseline; Child and recovery retain their
 * existing initial scope. Pi owns subsequent tool loading. */
export function projectDurableExposure(eligibleIds: readonly string[], initiallyOffered?: readonly string[], visibleIds?: readonly string[]): AgentToolExposureState {
  const definitions = listToolDefinitions();
  const eligible = new Set(eligibleIds);
  const ready = definitions.filter(d => eligible.has(d.id) && resolveToolRuntimeReadiness(d.id).state !== "unavailable");
  const initial = new Set(initiallyOffered ?? resolveHarnessCapabilityProfiles(definitions).flatMap(profile => profile.nativeInitialToolIds ?? []));
  const visible = ready.filter(d => !visibleIds || visibleIds.includes(d.id));
  return {
    eligibleTools: ready.map(d => d.id),
    exposedTools: visible.filter(d => initial.has(d.id)).map(d => d.id),
    toolMeta: visible.map(d => ({
      toolId: d.id, title: d.title, description: d.description, domain: d.domain,
      source: d.source, tags: [...d.tags], capabilities: { ...d.capabilities },
      ...(initial.has(d.id) ? { inputSchema: d.inputSchemaByExposure?.agent_intent ?? d.inputSchema } : {}),
    })),
  };
}

/** The native admission path uses the same Harness exposure policy as the
 * legacy resolver, without asking that resolver to rank or promote schemas. */
export async function prepareDurableContext(state: DurableHostContext): Promise<Partial<DurableHostContext>> {
  reconcileWenshuOfficeHarnessCapabilities();
  const exposure = resolveHarnessToolExposure({
    source: "agent_intent",
    nativeAgent: true,
    allowExternal: true,
    allowedExternalToolIds: resolveAgentEligibleExternalMcpCapabilities().map(d => d.id),
    editFacade: resolveWorkspaceEditFacadeForModel(state.mainModelHint),
  });
  return { toolExposure: projectDurableExposure(exposure.exposedToolIds) };
}

/** Describe only the governed scope. Partial groups cannot advertise the
 * unavailable members of a broader authored capability (e.g. search vs fetch).
 * MCP connectors are summarized once; tool search owns their detailed catalog.
 * The model gets the capability overview here and exact schemas from Pi. */
export function createDurableCapabilitySections(state: DurableHostContext, allowed: (id: string) => boolean) {
  return [
    section("environment", () => {
      const shell = getHarnessEnvironmentSnapshot().terminal.shellProfile;
      return [
        `Platform: ${process.platform}`,
        `Host shell: ${shell.shellFamily} (${shell.shell})`,
        state.workspaceRoot ? `Workspace root: ${state.workspaceRoot}` : "No workspace root assigned.",
        ...(state.workspaceRoot ? ["Workspace directory arguments use paths relative to the workspace root (\".\" for the root), not the absolute host path. Follow each tool schema."] : []),
        "Use tools within the current governed scope; operations may require user approval.",
      ].join("\n");
    }),
    section("capabilities", ({ agent }) => {
      const definitions = listToolDefinitions();
      const scope = new Set(state.toolExposure?.eligibleTools ?? []);
      const available = new Map(definitions.filter(d => scope.has(d.id) && allowed(d.id)).map(d => [d.id, d]));
      const entries: string[] = [];
      const externalGroups = new Set<string>();
      const ungrouped: string[] = [];
      for (const profile of resolveHarnessCapabilityProfiles(definitions)) {
        const members = profile.supportingToolIds.flatMap(id => available.has(id) ? [available.get(id)!] : []);
        if (!members.length) continue;
        if (profile.source === "external") {
          externalGroups.add(profile.sourceLabel ?? profile.title);
        } else if (profile.fallback) {
          ungrouped.push(...members.map(d => d.title));
        } else {
          entries.push(`- ${profile.title}: ${members.length === profile.supportingToolIds.length ? profile.description : members.map(d => d.title).join(", ")}`);
        }
      }
      if (ungrouped.length) entries.push(`- Other native tools: ${ungrouped.join(", ")}`);
      for (const label of externalGroups) entries.push(`- MCP connector: ${label}`);
      const requested = resolveRequestedToolGroupHints(definitions, state.requestedToolGroupIds);
      const preferences = requested.filter(group => group.toolIds.some(id => available.has(id))).map(group => group.groupLabel);
      const search = agent.tools.some(tool => tool.name === "tool_search");
      return [
        "Capabilities currently available in this scope (tool details are disclosed on demand):",
        ...entries,
        ...(preferences.length ? [`User-selected tool group preferences for this turn: ${preferences.join(", ")}. These are preferences, not an exclusive scope or authority grant.`] : []),
        ...(requested.length > preferences.length ? ["Some explicitly selected tool groups are not available in this scope."] : []),
        ...(search ? ["Use tool_search to discover relevant deferred tools; call an already available tool directly. Search before concluding that a needed tool is unavailable."] : []),
        "Tool availability is not permission to bypass approval. Use actual tool results as evidence; report real limitations or failures.",
      ].join("\n");
    }),
  ];
}
