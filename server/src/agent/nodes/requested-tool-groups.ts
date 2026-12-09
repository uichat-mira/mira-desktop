import { listToolDefinitions } from "@/harness/registry";
import { createHarnessCapabilityProfileKeyIndex, resolveHarnessCapabilityProfiles } from "@/harness/profiles";
import { withWorkbenchMetadata } from "@/tools/workbench-metadata.js";
import type { AgentRequestedToolGroupHint } from "../types";

export const resolveRequestedToolGroupHints = (
  definitions: ReturnType<typeof listToolDefinitions>,
  requestedGroupIds: string[] | undefined,
): AgentRequestedToolGroupHint[] => {
  // Declared Profile aliases are compatibility identities, not separate
  // toolkits: resolve them to the canonical profile before grouping so an older
  // `requestedToolGroupIds` entry maps to the same workbench group and never
  // creates a duplicate group.
  if (!requestedGroupIds?.length) return [];
  const profileKeyIndex = createHarnessCapabilityProfileKeyIndex(
    resolveHarnessCapabilityProfiles(definitions),
  );
  const requested = [
    ...new Set(
      (requestedGroupIds ?? [])
        .map((groupId) => groupId.trim())
        .filter(Boolean)
        .map((groupId) => profileKeyIndex.get(groupId)?.id ?? groupId),
    ),
  ];
  if (requested.length === 0) return [];

  const definitionsByGroup = new Map<
    string,
    ReturnType<typeof withWorkbenchMetadata>
  >();
  for (const definition of withWorkbenchMetadata(definitions)) {
    const groupId = definition.workbench?.groupId;
    if (!groupId) continue;
    const groupDefinitions = definitionsByGroup.get(groupId) ?? [];
    groupDefinitions.push(definition);
    definitionsByGroup.set(groupId, groupDefinitions);
  }

  return requested.map((groupId) => {
    const groupDefinitions = definitionsByGroup.get(groupId) ?? [];
    const workbench = groupDefinitions[0]?.workbench;
    return {
      groupId,
      groupLabel: workbench?.groupLabel ?? groupId,
      groupDescription: workbench?.groupDescription ?? "",
      toolIds: groupDefinitions.map((definition) => definition.id),
      exposedToolIds: [],
      status: groupDefinitions.length > 0 ? "unavailable" : "unknown",
    };
  });
};
