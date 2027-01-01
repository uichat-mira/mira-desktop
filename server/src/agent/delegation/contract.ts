import type { AgentToolExposureState } from "../types.js";

export const GENERIC_TASK_DELEGATE_TOOL_ID = "delegate_task";

export type GenericTaskSpec = {
  goal: string;
  acceptanceCriteria: string[];
};

export type GenericTaskSpecParseResult =
  | { ok: true; task: GenericTaskSpec }
  | { ok: false; error: string };

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const uniqueNonEmptyStrings = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) return null;
    const normalized = item.trim();
    if (!items.includes(normalized)) items.push(normalized);
  }
  return items;
};

/**
 * Parse the runtime protocol object by shape only. This deliberately contains
 * no keyword routing or natural-language classification.
 */
export const parseGenericTaskDelegationArgs = (
  value: unknown,
): GenericTaskSpecParseResult => {
  if (!isPlainObject(value)) {
    return { ok: false, error: "delegate_task args must be a JSON object." };
  }

  const nestedTask = isPlainObject(value.task) ? value.task : undefined;
  const payload = nestedTask ?? value;
  const goal = typeof payload.goal === "string" ? payload.goal.trim() : "";
  if (!goal) {
    return {
      ok: false,
      error: "delegate_task requires a non-empty string goal.",
    };
  }

  const acceptanceCriteria = uniqueNonEmptyStrings(payload.acceptanceCriteria);
  if (!acceptanceCriteria || acceptanceCriteria.length === 0) {
    return {
      ok: false,
      error:
        "delegate_task requires a non-empty acceptanceCriteria string array.",
    };
  }
  if (acceptanceCriteria.length > 8) {
    return {
      ok: false,
      error: "delegate_task accepts at most 8 acceptance criteria.",
    };
  }

  return {
    ok: true,
    task: {
      goal,
      acceptanceCriteria,
    },
  };
};

const DELEGATE_TASK_TOOL_META: AgentToolExposureState["toolMeta"][number] = {
  toolId: GENERIC_TASK_DELEGATE_TOOL_ID,
  title: "Delegate Task",
  description:
    "Delegate one bounded, independently verifiable task to an isolated subAgent that may plan and use the currently governed tools until it completes, needs input, or fails. Prefer this for a coherent multi-step work package; use a normal tool directly for a simple one-shot action.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["goal", "acceptanceCriteria"],
    properties: {
      goal: {
        type: "string",
        minLength: 1,
        description: "The complete task-local goal delegated to the subAgent.",
      },
      acceptanceCriteria: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        items: { type: "string", minLength: 1 },
        description:
          "Observable conditions the subAgent must cover before returning completed.",
      },
    },
  },
  domain: "agent_runtime",
  source: "internal",
  tags: ["subagent", "delegation", "runtime-protocol"],
};

/**
 * Native delegation protocol metadata. A new exposure object is returned rather than
 * mutating Harness state. Child construction and resume explicitly remove the
 * protocol tool, so recursive delegation stays impossible in V1.
 */
export const withGenericTaskDelegationTool = (
  exposure: AgentToolExposureState,
): AgentToolExposureState => {
  if (exposure.exposedTools.includes(GENERIC_TASK_DELEGATE_TOOL_ID)) {
    return exposure;
  }
  return {
    ...exposure,
    exposedTools: [GENERIC_TASK_DELEGATE_TOOL_ID, ...exposure.exposedTools],
    toolMeta: [DELEGATE_TASK_TOOL_META, ...exposure.toolMeta],
  };
};
