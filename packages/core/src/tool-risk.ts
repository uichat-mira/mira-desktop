export const TOOL_APPROVAL_THRESHOLDS = ["off", "low", "medium", "high"] as const;
export type ToolApprovalThreshold = typeof TOOL_APPROVAL_THRESHOLDS[number];
export type ToolRisk = Exclude<ToolApprovalThreshold, "off"> | "unknown";
export const isToolApprovalThreshold = (value: unknown): value is ToolApprovalThreshold =>
  TOOL_APPROVAL_THRESHOLDS.some(level => level === value);

const fields = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
export type ToolAnnotations = Partial<Record<typeof fields[number], boolean>>;
export function parseToolAnnotations(raw: unknown): ToolAnnotations | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const object = raw as Record<string, unknown>;
  const hints: ToolAnnotations = {};
  for (const field of fields) {
    if (!Object.hasOwn(object, field)) continue;
    if (typeof object[field] !== "boolean") return undefined;
    hints[field] = object[field];
  }
  return hints;
}

/** Only declared effects, never authorization, data sensitivity or execution success. */
export function assessToolRisk(raw: unknown): ToolRisk {
  const hints = parseToolAnnotations(raw);
  if (!hints) return "unknown";
  if (hints.readOnlyHint === true) return "low";
  if (hints.readOnlyHint !== false) return "unknown";
  if (hints.destructiveHint === true || hints.openWorldHint === true) return "high";
  if (hints.destructiveHint === false && hints.openWorldHint === false) return "medium";
  return "unknown";
}

export function coversToolRisk(threshold: ToolApprovalThreshold, risk: ToolRisk): boolean {
  const rank = TOOL_APPROVAL_THRESHOLDS.findIndex(level => level === risk);
  return rank > 0 && rank <= TOOL_APPROVAL_THRESHOLDS.indexOf(threshold);
}
