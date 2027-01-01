import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { memoryAllowed, privateMemoryScope } from "@/memory/memory-access";
import { memoryService } from "@/memory/runtime";
import type { DurableHostContext } from "./host-context";
import type { AgentToolExposureState } from "../types";

type Owner = Pick<DurableHostContext, "userId" | "threadId" | "memoryScope" | "channelAccess" | "scheduleSource">;

export function currentMemoryScope(state: Owner, action: "read" | "write" = "read") {
  const scope = state.memoryScope;
  if (!privateMemoryScope(scope) || !scope.access || state.scheduleSource || scope.userId !== state.userId) return;
  if (scope.audience !== privateMemoryAudience(state.userId, state.threadId, state.channelAccess)) return;
  if (memoryAllowed(scope, action, memoryService.accessState(state.userId))) return scope;
}

// Chat mutations require an actual versioned store. V1 also rotates opaque
// access credentials, so the credential format cannot identify storage.
export function memoryToolAllowed(state: Owner) {
  try {
    return Boolean(currentMemoryScope(state, "write")) && memoryService.hasVersionedStore(state.userId);
  } catch {
    // A bad or unavailable optional store cannot grant a tool.
    return false;
  }
}

// These reserved host capabilities receive no blanket grant from a tool group,
// deferred search, a delegated parent or an old approval.
export const isMemoryTool = (id: string) => id === "memory" || id === "session_search";

export function restrictMemoryTools(state: Owner, exposure: AgentToolExposureState) {
  if (!exposure.toolMeta.some(tool => isMemoryTool(tool.toolId)) || memoryToolAllowed(state)) return exposure;
  return {
    ...exposure,
    toolMeta: exposure.toolMeta.filter(tool => !isMemoryTool(tool.toolId)),
    eligibleTools: exposure.eligibleTools?.filter(id => !isMemoryTool(id)),
    exposedTools: exposure.exposedTools.filter(id => !isMemoryTool(id)),
  };
}
