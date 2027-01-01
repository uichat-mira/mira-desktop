// The harness LLM content projection caps each string value at 20,000
// characters (HARNESS_LLM_MAX_STRING_CHARS). Office tool results are JSON
// documents, so they must stay below that string cap: the host slicing a JSON
// string would leave invalid JSON and drop trailing control fields.
export const OFFICE_RESULT_TEXT_LIMIT = 19_000;

// One-level projection: keep top-level control fields and short scalars, cap
// long strings, and replace nested collections with their size. Bounded work:
// one traversal, no repeated serialization.
function summarize(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) + "…[truncated]" : value;
  if (Array.isArray(value)) return { omitted: true, count: value.length };
  if (value && typeof value === "object") {
    if (depth >= 2) return { omitted: true };
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) out[key] = summarize(child, depth + 1);
    return out;
  }
  return value;
}

/**
 * Keeps a JSON-serializable office result within the host string budget. If
 * the whole result does not fit, it returns a compact summary that preserves
 * the top-level control fields (link, status, nextOffset, ...), sets
 * `truncated: true`, and states that detail was omitted.
 */
export function boundOfficeResult<T>(value: T, limit = OFFICE_RESULT_TEXT_LIMIT): T {
  if (JSON.stringify(value).length <= limit) return value;
  // Only object results have a summary shape; primitives/arrays are returned as-is.
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const nested = record.data;
  const dataLink = nested && typeof nested === "object" && !Array.isArray(nested)
    ? (nested as Record<string, unknown>).link : undefined;
  const summary = summarize(value, 0) as Record<string, unknown>;
  summary.truncated = true;
  if (summary.data && typeof summary.data === "object" && !Array.isArray(summary.data))
    (summary.data as Record<string, unknown>).truncated = true;
  if (JSON.stringify(summary).length <= limit) return summary as T;
  // Even the summary is too large (many top-level fields): keep only short
  // top-level scalars and the message.
  const minimal: Record<string, unknown> = {
    truncated: true,
    summary: "结果超出宿主预算，已省略详情；请缩小查询范围（分页或更精确条件）后重试。",
  };
  for (const [key, child] of Object.entries(record)) {
    if (key === "truncated" || key === "summary") continue;
    if (typeof child === "string" && child.length <= 2000 || typeof child === "number" || typeof child === "boolean")
      minimal[key] = child;
  }
  // Bot envelopes carry the link inside `data`; keep it through the minimal path.
  if (typeof minimal.link !== "string" && typeof dataLink === "string") minimal.link = dataLink;
  if (JSON.stringify(minimal).length <= limit) return minimal as T;
  const link = typeof record.link === "string" ? record.link : dataLink;
  return { truncated: true, summary: minimal.summary, ...(typeof link === "string" ? { link } : {}) } as T;
}
