import { isAppError } from "@/utils/errors.js";
import { readGeneralInstructions, instructionsStillAllowed } from "@/db/repositories/general-instructions";
import { captureRole } from "@/services/role-admission";
import type { PersonaSource } from "@/agent/persona-expression";
import { threadModel } from "@/language-models/thread-model";
import type { ScheduleSource } from "@/schedules/authority";
import type { ConfiguredContextInput } from "@/agent/configured-context-window";
import { createHash } from "node:crypto";
import { getHarnessEnvironmentSnapshot } from "@/harness/environment.js";
import { channelAccessCurrent, currentConversationRoot, ensureConversationRoot, privateMemoryAudience, type Binding } from "@/integrations/pi-channel/bindings.js";
import { privateMemoryScope, type MemoryScope } from "@/memory/memory-access.js";
import { issueLearningTicket } from "@/memory/learning/admission";
import { memoryService } from "@/memory/runtime.js";
import { threadService } from "@/services/thread.service.js";
import { resolveThreadRoleLlmParams, applyReplyLimit } from "@/services/context-intent";
import { readContextPreferences } from "@/db/repositories/context-preferences";
import { ContextWindowRequiredError } from "@ui-chat-mira/core/context-preferences";
import { ContextSpaceError } from "@/agent/configured-context-window";
import { threadRequestContextNode } from "@/services/shared-nodes/thread-request-context.node.js";
import {
  normalizeProxyChatMessages,
  getNormalizedMessageText,
  type NormalizedChatMessage,
  type ProxyChatMessageInput,
} from "@/services/provider-proxy.message-protocol.js";
import { hasActiveDurableChat, startDurableChat } from "@/agent/durable-runtime/chat-transport";
import { withTeamHistory } from "@/agent/durable-runtime/team/history";
import { assertDurableHostRuntime } from "@/agent/runtime-selection";
import { persistVisibleUserMessage } from "./message-persistence.js";
import { resolveChatToolSurface } from "./chat-tool-surface.js";
import { badRequest, createRouteError } from "@/utils/route-errors.js";
import type { ProviderChatBody, ProviderChatParams } from "./types.js";

function admitMemory(scope: MemoryScope): MemoryScope & { learningEpoch?: string } {
  if (privateMemoryScope(scope)) {
    try {
      const settings = memoryService.accessState(scope.userId);
      if (settings.enabled && settings.access) return {
        ...scope, access: settings.access, writeBarrier: settings.writeBarrier,
        learningEpoch: settings.learningEpoch,
      };
    } catch {
      // A settings read failure must not authorize memory or block the chat itself.
      return { ...scope, disabled: true };
    }
  }
  return { ...scope, disabled: true };
}

const collectThreadRequestContext = (
  thread: NonNullable<ReturnType<typeof threadService.getThreadSummaryById>>,
  userId: number,
  workspaceRoot: string,
  privateContext: boolean,
  memoryScope: MemoryScope,
  memoryQuestion: string,
) => {
  const { terminal } = getHarnessEnvironmentSnapshot();
  return threadRequestContextNode.createRequestContext(
    {
      ...thread,
      ...(privateContext ? {} : { roleId: null, contextSummary: null }),
      memoryScope,
      memoryQuestion,
      memoryContext: memoryScope.disabled ? null : undefined,
      executionEnvironment: {
        platform: process.platform,
        shellFamily: terminal.shellProfile.shellFamily,
        shellExecutable: terminal.shellProfile.shell,
        workspaceRoot: privateContext ? workspaceRoot : "/workspace",
        cwd: privateContext ? workspaceRoot : "/workspace",
        availableTools: resolveChatToolSurface(!privateContext).map((tool) => tool.id),
      },
    },
    userId,
  ).messages;
};

/**
 * Build model context from the Host's persisted canonical conversation.
 * Cloud/Mobile must never be the authority for an existing Host transcript.
 */
const hostHistoryForProvider = (
  messages: ReturnType<typeof threadService.getMessages>,
): NormalizedChatMessage[] => normalizeProxyChatMessages(
  messages.flatMap((message): ProxyChatMessageInput[] => {
    if (message.role !== "system" && message.role !== "user" &&
        message.role !== "assistant") return [];
    const parts = message.parts.filter(
      (part): part is Extract<ProxyChatMessageInput["parts"][number],
        { type: "text" | "image" | "file" }> => part.type !== "data",
    );
    if (!parts.length && message.content.trim()) {
      parts.push({ type: "text", text: message.content });
    }
    if (!parts.length) return [];
    return [{
      id: message.id, role: message.role, parts,
    }];
  }),
);

async function preflightHostChat(input: ConfiguredContextInput & { userId: number; params?: Record<string, unknown>; personaSource?: PersonaSource }) {
  // Preflight the same resolver and context projection used by the
  // native execution path. A failure must precede message persistence.
  const { preflightConfiguredDurableChat } = await import("@/agent/durable-runtime/configured-model");
  try {
    return await preflightConfiguredDurableChat(input);
  } catch (error) {
    if (isAppError(error) && error.code === "PERSONA_BUDGET_EXCEEDED") throw error;
    if (error instanceof ContextSpaceError) throw badRequest(error.message);
    if (error instanceof ContextWindowRequiredError) throw badRequest("模型窗口未知。请填写上下文窗口，或将比例限制改为自动或 token 数。");
    const detail=error instanceof Error&&/^(Main model is not configured|The configured Pi AI protocol requires an API key|Configured Main model does not declare image input support|Durable images require|Invalid (?:or oversized )?Durable image|Durable document attachments)/.test(error.message)?": "+error.message:"";
    throw badRequest("The configured main model or conversation context are not supported by the Durable candidate"+detail);
  }
}

/** Shared admission for the Desktop editor and authenticated append-only callers.
 * The callback is internal and runs synchronously inside the Host transaction. */
export async function submitHostChat({
  userId, provider, body, isRemoteCaller, localBrowserToken, channelBinding, onAdmitted, temporary,
}: {
  userId: number | undefined;
  provider: ProviderChatParams["provider"];
  body: ProviderChatBody;
  isRemoteCaller: boolean;
  localBrowserToken?: string;
  /** Trusted server-side binding only. Never sourced from the chat request body. */
  channelBinding?: Binding;
  /** Host-selected session mode. Client hints can only narrow access. */
  temporary?: boolean;
  onAdmitted?: (runId: string) => void;
}) {
  let messages = normalizeProxyChatMessages(body.messages);

  if (messages.length === 0) {
    throw badRequest("No valid chat messages provided");
  }
  const appendRequest = body.appendAtTail;
  // Paired devices and Cloud Mobile both enter this same business route.
  // Neither may use Desktop branch-edit persistence by omitting the
  // canonical append cursor: that could truncate Host history the Mobile
  // client has not seen yet.
  if (isRemoteCaller && !appendRequest) {
    throw badRequest(
      "Remote chat sends require appendAtTail with the canonical Host tail",
    );
  }
  if (appendRequest && (provider !== "default" ||
      typeof body.id !== "string" || !userId ||
      typeof body.messageId !== "string" ||
      !body.messageId.trim() ||
      messages.length !== 1 || messages[0]?.role !== "user")) {
    throw badRequest("Canonical append requires a single user turn, thread, message id and authenticated owner");
  }

  if (provider !== "default") {
    throw badRequest("Explicit legacy chat providers are retired; configure the main language model");
  }
  const { id: threadId } = body;
  if (!threadId || !userId) throw badRequest("Durable Agent chat requires an authenticated owned thread");
  const thread = threadService.getThreadSummaryById(threadId, userId);
  if (!thread) throw createRouteError({ statusCode: 404, code: "THREAD_NOT_FOUND", message: "Thread not found" });
  if (thread.temporary && (isRemoteCaller || channelBinding)) throw badRequest("Temporary chat is local");
  if (thread.knowledgeBaseId) throw badRequest("Legacy knowledge-base chat has been retired; start a new conversation with Atlas");
  assertDurableHostRuntime();
  if (hasActiveDurableChat(threadId, userId))
    throw badRequest("An unsettled Durable run owns this thread; resolve the existing run before sending a new turn");
  if (!appendRequest && !body.clientRequestId?.trim())
    throw badRequest("Durable Desktop chat requires a stable clientRequestId for this send");

  const before = threadService.getMessages(threadId, userId);
  const appendMessage = appendRequest ? messages[0] : undefined;
  const tailConflict = () => createRouteError({statusCode:409,code:"THREAD_TAIL_CONFLICT",message:"Desktop conversation changed; reload history before sending"});
  if (appendRequest) {
    if ((before.at(-1)?.id ?? null) !== appendRequest.expectedTailMessageId) throw tailConflict();
    messages = [...hostHistoryForProvider(before), {...appendMessage!, id: body.messageId}];
  }
  const channelAccess = channelBinding && { id: channelBinding.id, audience: channelBinding.audience };
  if (channelAccess && !channelAccessCurrent(userId, threadId, channelAccess)) throw badRequest("Channel binding changed");
  const root = ensureConversationRoot(userId, threadId, channelAccess);
  if (!root) throw badRequest("Agent workspace is unavailable");
  const audience = privateMemoryAudience(userId, threadId, channelAccess);
  const privateContext = audience === "desktop" || audience === "owner";
  const suppressMemory = "memoryContext" in body && body.memoryContext !== undefined;
  const scope: MemoryScope = {
    userId, audience, knowledgeBaseId: thread.knowledgeBaseId,
    temporary: thread.temporary === true || temporary === true || ("temporary" in body && body.temporary === true),
    disabled: suppressMemory,
  };
  const desktopPersona = audience === "desktop" && !channelBinding && !isRemoteCaller && !appendRequest;
  const roleId = privateContext && !scope.temporary ? thread.roleId : null;
  const role = roleId ? captureRole(userId, threadId, roleId, desktopPersona) : undefined;
  const instructions = desktopPersona && !scope.temporary ? readGeneralInstructions(userId) : undefined;
  const personaSource = instructions?.text
    ? { ...(role?.source ?? { prompt: {} }), instructions }
    : role?.source;
  const { learningEpoch, writeBarrier, ...admitted } = admitMemory(scope);
  let memoryScope: MemoryScope = admitted;
  // The desktop expression belongs to the immutable Run, never to a
  // second legacy role message in the shared summary/memory preface.
  const contextThread = role?.source || !roleId ? { ...thread, roleId: null } : thread;
  const latest = messages.at(-1);
  if (latest?.role !== "user") throw badRequest("Durable chat requires a final user turn");
  // Capture the permitted path before asynchronous preflight. A grant
  // issued during that wait must not reach a message already submitted.
  const parentId=appendRequest?body.messageId!:(latest.id?.trim()?latest.id:body.messageId?.trim()?body.messageId:crypto.randomUUID());
  const previous = before.find(m => m.id === parentId);
  const original = !previous || (previous.role === "user" && previous.content !== latest.content);
  if (original && writeBarrier) memoryScope = { ...memoryScope, writeBarrier };
  const ticket = original && learningEpoch && memoryScope.access && latest.parts?.every(p => p.type === "text")
    ? issueLearningTicket({
        owner: userId, learningEpoch, id: parentId, text: latest.content, roleName: role?.binding.name,
        desktopToken: desktopPersona ? localBrowserToken : undefined,
        fresh: !previous && (messages.at(-2)?.id ?? null) === (before.at(-1)?.id ?? null),
      })
    : undefined;
  let requestContextMessages = collectThreadRequestContext(
    contextThread, userId, root, privateContext, memoryScope, getNormalizedMessageText(latest) || latest.content,
  );
  const contextPreferences = readContextPreferences(userId, threadId);
  const roleParams = applyReplyLimit(contextPreferences, resolveThreadRoleLlmParams(roleId, userId));
  const selected = threadModel(threadId);
  const roleLlmParams = selected ? { ...roleParams, threadModel: selected } : roleParams;
  if (desktopPersona && localBrowserToken && !scope.temporary) {
    messages = withTeamHistory(userId, threadId, messages);
  }
  const prepared = await preflightHostChat({
    userId, messages, requestContextMessages, params: roleLlmParams, personaSource, contextPreferences,
  });
  // The lazy module load yields. Recheck ownership immediately before
  // the synchronous persistence/admission boundary.
  if(hasActiveDurableChat(threadId,userId))
    throw badRequest("An unsettled Durable run owns this thread; resolve the existing run before sending a new turn");
  const liveModel = threadModel(threadId);
  if (liveModel?.providerId !== selected?.providerId || liveModel?.modelId !== selected?.modelId) throw tailConflict();
  const workspaceRoot = currentConversationRoot(userId, threadId, channelAccess);
  if (!workspaceRoot || workspaceRoot !== root) throw tailConflict();
  if (channelAccess && !channelAccessCurrent(userId, threadId, channelAccess)) throw badRequest("Channel binding changed");
  if (privateMemoryAudience(userId, threadId, channelAccess) !== audience) throw tailConflict();
  role?.assertCurrent();
  if (instructions?.text && !instructionsStillAllowed(userId, instructions.revision)) {
    throw badRequest("通用指令已清除，请重新发送。");
  }
  if (memoryScope.access && admitMemory(scope).access !== memoryScope.access) {
    memoryScope = { ...scope, disabled: true };
    requestContextMessages = requestContextMessages.filter(m => m.memoryProjection !== "memory");
  }
  const assistantMessageId=body.clientRequestId&&!appendRequest
    ?"durable-"+createHash("sha256").update(JSON.stringify([userId,threadId,body.clientRequestId])).digest("hex")
    :crypto.randomUUID();
  const preferenceGrant = memoryScope.access ? ticket : undefined;
  return startDurableChat({preferenceGrant,localReader:!isRemoteCaller,onAdmitted,threadId,userId,assistantMessageId,parentId,
    goalText:getNormalizedMessageText(latest).trim()||"回答用户当前问题",
    effortModels:prepared.effortModels,
    runtimeInput:{...(!appendRequest && !channelBinding && !isRemoteCaller && localBrowserToken ? {desktopOrigin:true as const} : {}),
      ...(role && { roleBinding: role.binding }),
      ...(prepared.persona && { persona: { ...prepared.persona, ...role?.snapshot } }),
      contextPreferences, memoryScope,messages:prepared.messages,durableChildEnabled:prepared.durableChildEnabled,nativeModelProvider:prepared.nativeModelProvider,requestContextMessages,params:roleLlmParams,
      workspaceRoot,requestedToolGroupIds:body.requestedToolGroupIds, ...(channelAccess && { channelAccess })},
    persistParent:()=>{
      // The append implementation checks tail, duplicate and pending
      // user turn itself. Desktop also rejects changes during async
      // preflight, without converting a deliberate edit into append.
      if(JSON.stringify(threadService.getMessages(threadId,userId))!==JSON.stringify(before))throw tailConflict();
      if(appendRequest)threadService.appendMessageAtTail(threadId,userId,appendRequest.expectedTailMessageId,{
        id:parentId,role:"user",content:getNormalizedMessageText(appendMessage!),parts:appendMessage!.parts,
      });
      else persistVisibleUserMessage({threadId,userId,userMessageId:parentId,messages});
    },
  },undefined,isRemoteCaller ? undefined : localBrowserToken);
}

/** Internal scheduler entry only. No caller-provided transcript, role, tools,
 * channel identity or browser authority crosses this boundary. */
export async function submitScheduledChat({
  userId, title, prompt, model, workspaceRoot, source, onAdmitted,
}: {
  userId: number;
  title: string;
  prompt: string;
  model?: string;
  workspaceRoot?: string;
  source: ScheduleSource;
  onAdmitted: (runId: string, threadId: string) => void;
}) {
  assertDurableHostRuntime();
  if (!userId || !title.trim() || !prompt.trim() || source?.owner !== userId)
    throw badRequest("Scheduled chat requires an owner, title, prompt and scope");
  const parentId = crypto.randomUUID();
  const messages = normalizeProxyChatMessages([{
    id: parentId, role: "user", parts: [{type: "text", text: prompt}],
  }]);
  const parent = messages[0];
  if (!parent) throw badRequest("Scheduled chat requires a user turn");
  const { resolveDurableMainModel } = await import("@/agent/durable-runtime/configured-model");
  const contextPreferences = readContextPreferences(userId);
  const params = applyReplyLimit(contextPreferences);
  const prepared = await preflightHostChat({ userId, messages, requestContextMessages: [], contextPreferences, params });
  return startDurableChat({
    userId, title: title.trim(), scheduleSource: source, onAdmitted,
    parentId, assistantMessageId: crypto.randomUUID(), goalText: getNormalizedMessageText(parent),
    effortModels: { main: prepared.effortModels.main },
    runtimeInput: {
      messages: prepared.messages, requestContextMessages: [], workspaceRoot, contextPreferences, params,
      nativeModelProvider: prepared.nativeModelProvider, durableChildEnabled: false,
    },
    persistParent: threadId => {
      // Resolve the live account binding under the same write lock. A plan's
      // model ID is a constraint on Main, never permission to switch models.
      const live = resolveDurableMainModel(userId, false, params).model;
      if (live.provider !== prepared.nativeModelProvider || (model !== undefined && model !== live.modelId))
        throw badRequest("Scheduled chat requires the configured main model");
      threadService.appendMessageAtTail(threadId, userId, null, {
        id: parentId, role: "user", content: getNormalizedMessageText(parent), parts: parent.parts,
      });
    },
  });
}
