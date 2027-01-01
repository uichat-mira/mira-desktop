export type MemoryAudience = "desktop" | "owner" | "shared" | "unknown";

// Issued by the host. Neither the model nor a client-supplied field establishes identity.
export type MemoryScope = {
  userId: number;
  audience: MemoryAudience;
  temporary?: boolean;
  knowledgeBaseId?: string | null;
  child?: boolean;
  scheduled?: boolean;
  disabled?: boolean;
  access?: string;
  // Only a new or edited original can authorize a new chat proposal.
  writeBarrier?: string;
};

type Settings = { enabled: boolean; autoRemember?: boolean; access?: string };
export type MemoryAction = "read" | "write" | "learn" | "manage";

export function privateMemoryScope(scope: MemoryScope | undefined): scope is MemoryScope {
  return (
    !!scope &&
    Number.isSafeInteger(scope.userId) &&
    scope.userId > 0 &&
    (scope.audience === "desktop" || scope.audience === "owner") &&
    !scope.temporary &&
    !scope.knowledgeBaseId &&
    !scope.child &&
    !scope.scheduled &&
    !scope.disabled
  );
}

export function memoryAllowed(
  scope: MemoryScope | undefined,
  action: MemoryAction,
  settings?: Settings,
): boolean {
  if (!privateMemoryScope(scope)) return false;
  if (action === "manage") return scope.audience === "desktop";
  if (!settings?.enabled || (scope.access !== undefined && scope.access !== settings.access)) {
    return false;
  }
  return (
    action === "read" ||
    action === "write" ||
    (action === "learn" && settings.autoRemember === true)
  );
}
