import { resolveHarnessCapabilityProfiles } from "@/harness/profiles";
import { listToolDefinitions } from "@/harness/registry";
import type { AgentToolExposureState } from "../types";

/** Product profiles own the initial native workspace baseline, not authority.
 * The existing eligible envelope is preserved; Pi owns later disclosure.
 * Never carry Planner-disclosed schemas for tools that Pi has not offered.
 */
export function projectDurableInitialExposure(view: AgentToolExposureState): AgentToolExposureState {
  const definitions = listToolDefinitions();
  const byId = new Map(definitions.map(definition => [definition.id, definition]));
  const initialIds = new Set(resolveHarnessCapabilityProfiles(definitions)
    .flatMap(profile => profile.nativeInitialToolIds ?? []));
  const initial = (view.eligibleTools ?? []).filter(id => initialIds.has(id));
  const offered = new Set(initial);
  return {
    ...view,
    exposedTools: initial,
    toolMeta: view.toolMeta.map(({ inputSchema: _plannerSchema, ...meta }) =>
      offered.has(meta.toolId) ? {
        ...meta, inputSchema: byId.get(meta.toolId)?.inputSchema,
      } : meta),
  };
}
