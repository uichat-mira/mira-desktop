import type { RemoteDeviceScope } from "@/shared/api/remoteAccess";

// Renderer projection only: mode names never enter a grant or credential.
// Keep groups disjoint so selecting one never silently enables the other.
export const MOBILE_ACCESS_MODES = [
  {
    id: "tools",
    scopes: ["tools:read", "tools:invoke", "tools:approve", "tools:control"],
    title: { zh: "工具模式", en: "Tool mode" },
    description: {
      zh: "使用手机自己的模型和 Agent，调用这台电脑的文件、终端、浏览器等工具。",
      en: "Use the phone's own model and agent with this computer's file, terminal and browser tools.",
    },
  },
  {
    id: "direct",
    scopes: ["threads:read", "messages:read", "messages:write", "agent:read", "agent:approve", "agent:control", "artifacts:read"],
    title: { zh: "直连模式", en: "Remote chat mode" },
    description: {
      zh: "使用这台电脑的模型、会话和 Agent，继续电脑上的对话、任务与产物。",
      en: "Use this computer's models, conversations and agents, including task results and artifacts.",
    },
  },
] as const satisfies readonly {
  id: string;
  scopes: readonly RemoteDeviceScope[];
  title: Record<"zh" | "en", string>;
  description: Record<"zh" | "en", string>;
}[];

export type MobileAccessMode = typeof MOBILE_ACCESS_MODES[number]["id"];
export const MOBILE_ACCESS_SCOPES: readonly RemoteDeviceScope[] =
  MOBILE_ACCESS_MODES.flatMap((mode) => [...mode.scopes]);

export const MOBILE_ACCESS_SCOPE_LABELS: Record<RemoteDeviceScope, { zh: string; en: string }> = {
  "threads:read": { zh: "读取会话", en: "Read threads" },
  "messages:read": { zh: "读取消息", en: "Read messages" },
  "messages:write": { zh: "发送消息", en: "Send messages" },
  "agent:read": { zh: "查看 Agent", en: "Read agent state" },
  "agent:approve": { zh: "Agent 审批", en: "Approve agent actions" },
  "agent:control": { zh: "控制 Agent", en: "Control agent runs" },
  "tools:read": { zh: "查看远程工具", en: "Discover remote tools" },
  "tools:invoke": { zh: "调用远程工具", en: "Invoke remote tools" },
  "tools:approve": { zh: "审批远程工具", en: "Approve remote tools" },
  "tools:control": { zh: "取消远程工具", en: "Cancel remote tools" },
  "artifacts:read": { zh: "读取产物", en: "Read artifacts" },
};

const modeScopes = (id: MobileAccessMode): readonly RemoteDeviceScope[] =>
  MOBILE_ACCESS_MODES.find((mode) => mode.id === id)!.scopes;

export function describeMobileAccessMode(
  id: MobileAccessMode,
  selected: readonly string[],
  available: readonly string[],
) {
  const group = modeScopes(id);
  const allowed = group.filter((scope) => available.includes(scope));
  const selectedCount = group.filter((scope) => selected.includes(scope)).length;
  const selectedAvailable = allowed.filter((scope) => selected.includes(scope)).length;
  return {
    total: group.length,
    available: allowed.length,
    selected: selectedCount,
    state: selectedCount === 0 ? "off" : selectedCount === group.length ? "full" : "partial",
    allAvailableSelected: allowed.length > 0 && selectedAvailable === allowed.length,
  } as const;
}

export function changeMobileAccessMode<T extends string>(
  id: MobileAccessMode,
  selected: readonly T[],
  available: readonly T[],
  enabled: boolean,
): T[] {
  const group = new Set<string>(modeScopes(id));
  // Preserve unrelated scopes and the original order. A partial request
  // can only grant the intersection of this mode and the requested scopes.
  if (!enabled) return selected.filter((scope) => !group.has(scope));
  return [...new Set([...selected, ...available.filter((scope) => group.has(scope))])];
}

export function changeMobileAccessScope<T extends string>(
  scope: T,
  selected: readonly T[],
  available: readonly T[],
  enabled: boolean,
): T[] {
  if (!enabled) return selected.filter((item) => item !== scope);
  return available.includes(scope) ? [...new Set([...selected, scope])] : [...selected];
}

export function mobileAccessScopeLabel(scope: string, language: "zh" | "en") {
  return Object.hasOwn(MOBILE_ACCESS_SCOPE_LABELS, scope)
    ? MOBILE_ACCESS_SCOPE_LABELS[scope as RemoteDeviceScope][language]
    : scope;
}
