import { withGenericTaskDelegationTool } from "@/agent/delegation/contract";
import { handoffProperties, parseHandoff } from "@/agent/team-context";
import { AsyncLocalStorage } from "node:async_hooks";
import { FORGE_CLI, FORGE_INSPECT } from "@ui-chat-mira/core";
import type {
  ToolImplementation,
  ToolInvocationContext,
} from "@/tools/core/definitions";
import type { DurableHostContext } from "@/agent/durable-runtime/host-context";
import { currentLocalChatSession } from "@/services/chujie-observation.service";
import {
  MAIN_THREAD_ADAPTERS,
  type MainThreadAdapterId,
} from "@/forge/main-thread/domain";
import { dispatchForge, inspectForge } from "@/forge/chat";

export type QueueOpenCode = (
  args: Record<string, unknown>,
  callId: string,
) => string;
type Identity = {
  userId: number;
  threadId: string;
  queueOpenCode?: (args: Record<string, unknown>) => string;
};
export const forgeCall = new AsyncLocalStorage<Identity>();
export { isForgeTool } from "@ui-chat-mira/core";

export function forgeAllowed(
  state: Pick<
    DurableHostContext,
    "userId" | "threadId" | "memoryScope" | "channelAccess" | "scheduleSource"
  >,
) {
  const local = currentLocalChatSession();
  return (
    !state.memoryScope?.temporary &&
    !state.channelAccess &&
    !state.scheduleSource &&
    local?.userId === state.userId &&
    local.threadId === state.threadId
  );
}
async function context({ userId, threadId, signal }: ToolInvocationContext) {
  const call = forgeCall.getStore();
  if (!call || call.userId !== userId || call.threadId !== threadId)
    throw Error("Requires a local Mira main conversation.");
  function check() {
    signal.throwIfAborted();
    if (!call || !forgeAllowed(call))
      throw Error("Local Forge session expired.");
  }
  check();
  const { getDefaultForgeRouteService } = await import(
    "@/forge/routes/service"
  );
  const service = await getDefaultForgeRouteService();
  return { service, owner: { ...call, check } };
}
const threadId = {
  type: "string",
  minLength: 1,
  description:
    "Existing Forge threadId from this chat. Omit to start an independent review.",
};
const base = {
  domain: "forge",
  source: "internal" as const,
  mode: "sync" as const,
  tags: ["forge", "agent", "cli", "codex", "opencode", "智能体", "专家"],
};
export const forgeInspectTool: ToolImplementation = {
  definition: {
    ...base,
    id: FORGE_INSPECT,
    title: "Inspect Forge agents",
    description:
      "List local CLI adapter names and this chat's CLI sessions. With threadId read its latest reply or status without sending anything. Use nextOffset for continuation. An adapter name is not proof of installation.",
    capabilities: {
      sideEffect: "none",
      requiresApproval: false,
      networkAccess: false,
    },
    behavior: {
      readOnly: true,
      openWorld: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        threadId: {
          ...threadId,
          description: "Omit to list adapters and chat sessions.",
        },
        offset: { type: "integer", minimum: 0 },
      },
    },
  },
  async execute(input) {
    const { service, owner } = await context(input);
    const { threadId, offset } = input.args;
    if (
      offset !== undefined &&
      (!Number.isSafeInteger(offset) || Number(offset) < 0)
    )
      throw Error("Invalid Forge offset.");
    const text = await inspectForge(service, owner, {
      threadId: threadId as string | undefined,
      offset: offset as number | undefined,
    });
    return { content: [{ type: "text", text }] };
  },
};

export const forgeCliTool: ToolImplementation = {
  definition: {
    ...base,
    id: FORGE_CLI,
    title: "Consult a local Forge CLI agent",
    description:
      "Ask a local CLI expert to read, analyze or design. No project required. CLI may use an external model. Use mode and sourceIds for new requests. For follow-up pass threadId and omit mode and sourceIds. Check status with forge_inspect before retrying an interrupted call. Only if the user explicitly names OpenCode, use adapter opencode and background=true with additional native goals in parallel for a new mixed team. Acknowledge acceptance without waiting.",
    capabilities: {
      sideEffect: "process",
      requiresApproval: true,
      networkAccess: true,
      longRunning: true,
    },
    behavior: {
      readOnly: false,
      destructive: false,
      idempotent: false,
      openWorld: true,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["adapter", "message"],
      properties: {
        ...handoffProperties,
        background: {
          type: "boolean",
          description:
            "Queue a new OpenCode assignment with a later report, without waiting. Omit for direct CLI chat.",
        },
        parallel: {
          type: "array",
          minItems: 1,
          maxItems: 2,
          description:
            "Additional native Mira teammates sharing this handoff. Requires background=true.",
          items: withGenericTaskDelegationTool({
            exposedTools: [],
            toolMeta: [],
          }).toolMeta[0].inputSchema,
        },
        adapter: { type: "string", enum: [...MAIN_THREAD_ADAPTERS] },
        threadId,
        message: {
          type: "string",
          minLength: 1,
          maxLength: 16384,
          description:
            "Self-contained brief: goal, relevant context and desired output. For blind review do not reveal prior answers. Never include credentials or hidden prompts.",
        },
      },
    },
  },
  async execute(input) {
    const { adapter, threadId, message, background, parallel } = input.args;
    if (background === true || parallel !== undefined) {
      const call = forgeCall.getStore();
      input.signal.throwIfAborted();
      if (
        !call?.queueOpenCode ||
        call.userId !== input.userId ||
        call.threadId !== input.threadId ||
        !forgeAllowed(call) ||
        adapter !== "opencode" ||
        threadId !== undefined ||
        background !== true
      ) {
        throw Error("A background team requires a new local OpenCode request.");
      }
      const text = call.queueOpenCode(input.args);
      return { content: [{ type: "text", text }] };
    }
    const { service, owner } = await context(input);
    const text = await dispatchForge(service, owner, {
      ...parseHandoff(input.args),
      adapter: adapter as MainThreadAdapterId,
      threadId: threadId as string | undefined,
      message: message as string,
    });
    return { content: [{ type: "text", text }] };
  },
};
