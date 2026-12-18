import { isToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { isAgentExecutionStrength } from "@/shared/api/agentExecution";
import { createDurablePublicAdapter } from "./durable-public-adapter";
import type { ChatMessagePart, ChatRunEvent } from "@/shared/uchat/core";
import { getApiBaseUrl, getChatApiUrl } from "@/shared/platform/desktopRuntime";
import { getSession } from "@/shared/lib/sessionStorage";
import type {
  CreateThreadInput,
  Message as ThreadApiMessage,
  Thread as ThreadApiSummary,
  ThreadWithMessages,
} from "@/shared/api/thread";
import {
  archiveThread,
  createMessage as createThreadMessage,
  createThread,
  deleteThread,
  generateThreadContextSummary,
  getThreadById,
  getThreads,
  updateThread,
} from "@/shared/api/thread";
import { uploadChatAttachment } from "@/shared/api/attachments";
import type {
  ChatAttachmentDriver,
  ChatMessage,
  ChatRole,
  ChatMessagePart as CoreChatMessagePart,
  ChatRepository,
  ChatRunContext,
  ChatRunDriver,
  ChatToolTraceEntry,
  ChatThread,
  ChatThreadSummary,
} from "@/shared/uchat/core";

// The current backend chat endpoint accepts this canonical request shape.
type ProxyMessagePart =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "image";
      image: string;
      filename?: string;
      fileId?: string;
      mediaType?: string;
    }
  | {
      type: "file";
      data: string;
      filename: string;
      fileId?: string;
      mimeType: string;
    };

type ProxyMessagePartInput =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "image";
      image: string;
      filename?: string;
      fileId?: string;
      mediaType?: string;
    }
  | {
      type: "file";
      data: string;
      filename: string;
      fileId?: string;
      mimeType: string;
    };

// Thread list summaries are mapped into the protocol-agnostic uchat shape.
const normalizeThreadSummary = (thread: ThreadApiSummary): ChatThreadSummary => ({
  id: thread.id,
  title: thread.title,
  workspaceId: thread.workspaceId ?? null,
  createdAt: thread.createdAt,
  updatedAt: thread.updatedAt,
  metadata: {
    workspaceId: thread.workspaceId,
    modelName: thread.modelName,
    knowledgeBaseId: thread.knowledgeBaseId,
    roleId: thread.roleId,
    agentEnabled: thread.agentEnabled,
    agentExecutionStrength: thread.agentExecutionStrength ?? null,
    toolApprovalThreshold: thread.toolApprovalThreshold ?? null,
    ttsEnabled: thread.ttsEnabled,
    imageEnabled: thread.imageEnabled,
    contextSummary: thread.contextSummary,
    contextSummaryUpdatedAt: thread.contextSummaryUpdatedAt,
    status: thread.status,
    messageCount: thread.messageCount,
    lastMessage: thread.lastMessage,
  },
});

// Thread detail responses now expose canonical message parts directly. The
// desktop adapter only accepts that normalized contract.
export const normalizeMessageParts = (
  message: ThreadApiMessage,
): CoreChatMessagePart[] => {
  return message.parts.flatMap<CoreChatMessagePart>((part) => {
    if (part.type === "text") {
      return [{ type: "text" as const, text: part.text, ...(typeof part.id === "string" ? { id: part.id } : {}) }];
    }

    if (part.type === "image") {
      return [
        {
          type: "image" as const,
          source: part.image,
          ...(part.mediaType ? { mimeType: part.mediaType } : {}),
          ...(part.filename ? { name: part.filename } : {}),
          ...(part.fileId ? { assetId: part.fileId } : {}),
        },
      ];
    }

    if (part.type === "file") {
      return [
        {
          type: "file" as const,
          source: part.data,
          mimeType: part.mimeType,
          name: part.filename,
          ...(part.fileId ? { assetId: part.fileId } : {}),
        },
      ];
    }

    if (part.type === "data") {
      return [
        {
          type: "data" as const,
          name: part.name,
          value: part.value,
        },
      ];
    }

    return [];
  });
};

// Normalizes one backend message into the uchat canonical model.
const normalizeMessage = (
  threadId: string,
  message: ThreadApiMessage,
  previousMessageId: string | null,
): ChatMessage => {
  const legacyTools = Array.isArray(message.metadata?.tools)
    ? message.metadata.tools
        .flatMap<ChatToolTraceEntry>((entry) => {
          if (!entry || typeof entry !== "object") {
            return [];
          }

          const candidate = entry as Record<string, unknown>;
          if (
            typeof candidate.toolName !== "string" ||
            typeof candidate.status !== "string"
          ) {
            return [];
          }

          return [
            {
              ...(typeof candidate.toolCallId === "string"
                ? { toolCallId: candidate.toolCallId }
                : {}),
              toolName: candidate.toolName,
              status: candidate.status as ChatToolTraceEntry["status"],
              ...(candidate.input && typeof candidate.input === "object"
                ? { input: candidate.input as Record<string, unknown> }
                : {}),
              ...(Object.prototype.hasOwnProperty.call(candidate, "output")
                ? { output: candidate.output }
                : {}),
              ...(typeof candidate.errorMessage === "string"
                ? { errorMessage: candidate.errorMessage }
                : {}),
            },
          ];
        })
    : [];

  const agent=message.metadata?.agent as {runtime?:string;status?:string}|undefined;
  const durableStatus=agent?.runtime==="durable"
    ?agent.status==="running"||agent.status==="waiting_approval"?"streaming":agent.status==="cancelled"?"cancelled":agent.status==="failed"||agent.status==="blocked"?"error":"complete"
    : "complete";
  return {
    id: message.id,
    threadId,
    role: message.role,
    parts: normalizeMessageParts(message),
    createdAt: message.createdAt,
    parentId: previousMessageId,
    status: durableStatus,
    ...(legacyTools.length > 0 ? { toolTrace: legacyTools } : {}),
    metadata: message.metadata,
  };
};

// Normalizes one backend thread detail payload into the uchat canonical model.
const normalizeThread = (thread: ThreadWithMessages): ChatThread => {
  let previousMessageId: string | null = null;
  const messages = thread.messages.map((message) => {
    const normalized = normalizeMessage(thread.id, message, previousMessageId);
    previousMessageId = normalized.id;
    return normalized;
  });

  return {
    ...normalizeThreadSummary(thread),
    messages,
  };
};

// Converts uchat canonical parts into the current backend request protocol.
const toProxyPart = (part: ChatMessagePart): ProxyMessagePart | null => {
  if (part.type === "text") {
    return part.text.trim() ? { type: "text", text: part.text } : null;
  }

  if (part.type === "image") {
    return {
      type: "image",
      image: part.source,
      ...(part.name ? { filename: part.name } : {}),
      ...(part.assetId ? { fileId: part.assetId } : {}),
      ...(part.mimeType ? { mediaType: part.mimeType } : {}),
    };
  }

  if (part.type === "file") {
    return {
      type: "file",
      data: part.source,
      filename: part.name,
      mimeType: part.mimeType,
      ...(part.assetId ? { fileId: part.assetId } : {}),
    };
  }

  return null;
};

// Converts hydrated history into the backend request message format.
const toProxyMessages = (messages: ChatMessage[]) =>
  messages
    .map((message) => ({
      id: message.id,
      role: message.role,
      parts: message.parts
        .map((part) => toProxyPart(part))
        .filter((part): part is ProxyMessagePart => part !== null),
    }))
    .filter((message) => message.parts.length > 0);

// Parses one raw SSE data frame from the current backend stream.
const parseEventPayload = (data: string) => {
  const trimmed = data.trim();
  if (!trimmed || trimmed === "[DONE]") {
    return null;
  }

  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return null;
  }
};

// The backend stream is plain SSE. This helper extracts one complete `data:`
// frame at a time so the adapter does not depend on any extra parser package.
const readSseFrames = (
  buffer: string,
): {
  frames: string[];
  rest: string;
} => {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const segments = normalized.split("\n\n");

  if (segments.length === 1) {
    return {
      frames: [],
      rest: normalized,
    };
  }

  const rest = segments.pop() ?? "";
  const frames = segments
    .map((segment) =>
      segment
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    )
    .filter(Boolean);

  return {
    frames,
    rest,
  };
};

// Maps the current backend SSE protocol into transport-agnostic uchat events.
const toRunEvent = (payload: Record<string, unknown>): ChatRunEvent | null => {
  if (payload.type === "text-delta" && typeof payload.delta === "string") {
    return {
      type: "message:part",
      part: { type: "text", text: payload.delta },
      ...(typeof payload.id === "string" ? { messageId: payload.id } : {}),
    };
  }

  if (payload.type === "data-rag-sources") {
    return {
      type: "message:metadata",
      metadata: {
        rag: {
          sources: payload.data,
        },
      },
    };
  }

  if (payload.type === "data-rag-node") {
    return {
      type: "message:part",
      part: {
        type: "data",
        name: "execution-node",
        value: payload.data,
      },
    };
  }

  if (payload.type === "data-execution-node") {
    return {
      type: "message:part",
      part: {
        type: "data",
        name: "execution-node",
        value: payload.data,
      },
    };
  }

  if (payload.type === "data-tool-event" && payload.data && typeof payload.data === "object") {
    const data = payload.data as Record<string, unknown>;
    if (typeof data.toolName === "string" && typeof data.status === "string") {
      return {
        type: "message:tool",
        ...(typeof data.callId === "string" ? { toolCallId: data.callId } : {}),
        toolName: data.toolName,
        status: data.status as "requested" | "running" | "succeeded" | "failed",
        ...(data.input && typeof data.input === "object" ? { input: data.input as Record<string, unknown> } : {}),
        ...(Object.prototype.hasOwnProperty.call(data, "output") ? { output: data.output } : {}),
        ...(typeof data.errorMessage === "string" ? { errorMessage: data.errorMessage } : {}),
      };
    }
  }

  if (payload.type === "error" && typeof payload.errorText === "string") {
    return {
      type: "run:error",
      errorMessage: payload.errorText,
    };
  }

  if (
    payload.type === "finish" &&
    (payload.finishReason === undefined || payload.finishReason === "stop")
  ) {
    return { type: "message:finish" };
  }

  return null;
};

export const __protocolTestUtils = {
  normalizeMessage,
  parseEventPayload,
  readSseFrames,
  toRunEvent,
};

// DesktopChatRepository adapts the current thread REST API to the uchat
// repository interface. This is app glue, not part of core.
export class DesktopChatRepository implements ChatRepository {
  constructor(
    private readonly getCreateThreadInput: () => CreateThreadInput | undefined,
  ) {}

  // Loads sidebar thread summaries.
  async listThreads() {
    const threads = await getThreads({
      sortBy: "updatedAt",
      sortOrder: "desc",
    });

    return threads.map(normalizeThreadSummary);
  }

  // Loads one hydrated thread with its full history.
  async getThread(threadId: string) {
    const thread = await getThreadById(threadId);
    return normalizeThread(thread);
  }

  // Creates a thread using the app's current KB and RAG defaults.
  async createThread(input?: { title?: string; metadata?: Record<string, unknown> }) {
    const createInput = this.getCreateThreadInput();
    const inputWorkspaceId =
      input?.metadata && Object.prototype.hasOwnProperty.call(input.metadata, "workspaceId")
        ? typeof input.metadata.workspaceId === "string" || input.metadata.workspaceId === null
          ? input.metadata.workspaceId
          : undefined
        : undefined;
    const inputRoleId =
      input?.metadata && Object.prototype.hasOwnProperty.call(input.metadata, "roleId")
        ? typeof input.metadata.roleId === "string" || input.metadata.roleId === null
          ? input.metadata.roleId
          : undefined
        : undefined;
    const nextWorkspaceId =
      typeof inputWorkspaceId === "string" || inputWorkspaceId === null
        ? inputWorkspaceId
        : createInput?.workspaceId;
    const nextRoleId =
      typeof inputRoleId === "string" || inputRoleId === null
        ? inputRoleId
        : createInput?.roleId;
    // Welcome settings are captured when the send starts; the active view may
    // have changed by the time its attachments finish uploading.
    const agentEnabled = typeof input?.metadata?.agentEnabled === "boolean" || input?.metadata?.agentEnabled === null ? input.metadata.agentEnabled : createInput?.agentEnabled;
    const ttsEnabled = typeof input?.metadata?.ttsEnabled === "boolean" || input?.metadata?.ttsEnabled === null ? input.metadata.ttsEnabled : createInput?.ttsEnabled;
    const imageEnabled = typeof input?.metadata?.imageEnabled === "boolean" || input?.metadata?.imageEnabled === null ? input.metadata.imageEnabled : createInput?.imageEnabled;
    const strength = input?.metadata?.agentExecutionStrength;
    const nextStrength = strength === null || isAgentExecutionStrength(strength) ? strength : createInput?.agentExecutionStrength;
    const approval = input?.metadata?.toolApprovalThreshold;
    const nextApproval = approval === null || isToolApprovalThreshold(approval) ? approval : createInput?.toolApprovalThreshold;
    const thread = await createThread({
      ...(nextApproval !== undefined ? { toolApprovalThreshold: nextApproval } : {}),
      ...(nextStrength !== undefined ? { agentExecutionStrength: nextStrength } : {}),
      ...(typeof nextWorkspaceId === "string" ||
      nextWorkspaceId === null
        ? { workspaceId: nextWorkspaceId }
        : {}),
      ...(typeof nextRoleId === "string" || nextRoleId === null
        ? { roleId: nextRoleId }
        : {}),
      ...(typeof agentEnabled === "boolean" || agentEnabled === null
        ? { agentEnabled }
        : {}),
      ...(typeof ttsEnabled === "boolean" || ttsEnabled === null
        ? { ttsEnabled }
        : {}),
      ...(typeof imageEnabled === "boolean" || imageEnabled === null
        ? { imageEnabled }
        : {}),
      ...(typeof createInput?.modelName === "string"
        ? { modelName: createInput.modelName }
        : {}),
      ...(typeof createInput?.contextSummary === "string" ||
      createInput?.contextSummary === null
        ? { contextSummary: createInput.contextSummary }
        : {}),
      ...(input?.title ? { title: input.title } : {}),
    });

    return {
      ...normalizeThreadSummary(thread),
      messages: [],
    };
  }

  // Writes one thread message through the existing message persistence API.
  async createMessage(
    threadId: string,
    input: {
      id?: string;
      role: ChatRole;
      content: string;
      parentId?: string | null;
      parts?: CoreChatMessagePart[];
      metadata?: Record<string, unknown>;
    },
  ) {
    const metadata = input.metadata ?? undefined;
    const normalizedParts = input.parts?.map<ProxyMessagePartInput | null>((part) => {
      if (part.type === "text") {
        return { type: "text" as const, text: part.text };
      }

      if (part.type === "image") {
        return {
          type: "image" as const,
          image: part.source,
          ...(part.name ? { filename: part.name } : {}),
          ...(part.assetId ? { fileId: part.assetId } : {}),
          ...(part.mimeType ? { mediaType: part.mimeType } : {}),
        };
      }

      if (part.type === "file") {
        return {
          type: "file" as const,
          data: part.source,
          filename: part.name,
          ...(part.assetId ? { fileId: part.assetId } : {}),
          mimeType: part.mimeType,
        };
      }

      return null;
    }).filter((part): part is NonNullable<typeof part> => part !== null);
    const message = await createThreadMessage(threadId, {
      id: input.id,
      role: input.role,
      content:
        normalizedParts?.some((part) => part.type === "text")
          ? normalizedParts
              .filter((part): part is Extract<typeof part, { type: "text" }> =>
                part.type === "text",
              )
              .map((part) => part.text)
              .join("\n")
          : input.content,
      parentId: input.parentId ?? undefined,
      parts: normalizedParts ?? undefined,
      metadata,
    });

    return {
      id: message.id,
      threadId: message.threadId,
      role: message.role,
      parts: normalizeMessageParts(message),
      createdAt: message.createdAt,
      parentId: input.parentId ?? null,
      status: "complete" as const,
      metadata: message.metadata,
    };
  }

  // Updates mutable thread fields exposed by the current backend.
  async updateThread(
    threadId: string,
    input: { title?: string; workspaceId?: string | null; metadata?: Record<string, unknown> },
  ) {
    const metadata = input.metadata;
    const nextWorkspaceId =
      typeof input.workspaceId === "string" || input.workspaceId === null
        ? input.workspaceId
        : undefined;
    const nextRoleId =
      metadata && Object.prototype.hasOwnProperty.call(metadata, "roleId")
        ? typeof metadata.roleId === "string" || metadata.roleId === null
          ? metadata.roleId
          : undefined
        : undefined;
    const nextAgentEnabled =
      metadata && Object.prototype.hasOwnProperty.call(metadata, "agentEnabled")
        ? typeof metadata.agentEnabled === "boolean" ||
          metadata.agentEnabled === null
          ? metadata.agentEnabled
          : undefined
        : undefined;
    const nextTtsEnabled =
      metadata && Object.prototype.hasOwnProperty.call(metadata, "ttsEnabled")
        ? typeof metadata.ttsEnabled === "boolean" || metadata.ttsEnabled === null
          ? metadata.ttsEnabled
          : undefined
        : undefined;
    const nextImageEnabled =
      metadata && Object.prototype.hasOwnProperty.call(metadata, "imageEnabled")
        ? typeof metadata.imageEnabled === "boolean" || metadata.imageEnabled === null
          ? metadata.imageEnabled
          : undefined
        : undefined;
    const nextContextSummary =
      metadata && Object.prototype.hasOwnProperty.call(metadata, "contextSummary")
        ? typeof metadata.contextSummary === "string" ||
          metadata.contextSummary === null
          ? metadata.contextSummary
          : undefined
        : undefined;
    const strength = metadata?.agentExecutionStrength;
    const approval = metadata?.toolApprovalThreshold;
    const thread = await updateThread(threadId, {
      ...(approval === null || isToolApprovalThreshold(approval) ? { toolApprovalThreshold: approval } : {}),
      ...(strength === null || isAgentExecutionStrength(strength) ? { agentExecutionStrength: strength } : {}),
      ...(typeof input.title === "string" ? { title: input.title } : {}),
      ...(typeof nextWorkspaceId === "string" || nextWorkspaceId === null
        ? { workspaceId: nextWorkspaceId }
        : {}),
      ...(typeof nextRoleId === "string" || nextRoleId === null
        ? { roleId: nextRoleId }
        : {}),
      ...(typeof nextAgentEnabled === "boolean" || nextAgentEnabled === null
        ? { agentEnabled: nextAgentEnabled }
        : {}),
      ...(typeof nextTtsEnabled === "boolean" || nextTtsEnabled === null
        ? { ttsEnabled: nextTtsEnabled }
        : {}),
      ...(typeof nextImageEnabled === "boolean" || nextImageEnabled === null
        ? { imageEnabled: nextImageEnabled }
        : {}),
      ...(typeof nextContextSummary === "string" || nextContextSummary === null
        ? { contextSummary: nextContextSummary }
        : {}),
    });

    return {
      ...normalizeThreadSummary(thread),
      messages: [],
    };
  }

  // Archives a thread through the current backend API.
  async archiveThread(threadId: string) {
    await archiveThread(threadId);
  }

  // Permanently deletes a thread through the current backend API.
  async deleteThread(threadId: string) {
    await deleteThread(threadId);
  }

  async generateContextSummary(threadId: string) {
    return generateThreadContextSummary(threadId);
  }
}

// DesktopChatAttachmentDriver adapts the current attachment upload endpoint to
// the uchat attachment driver contract.
export class DesktopChatAttachmentDriver implements ChatAttachmentDriver {
  async upload(file: File) {
    const uploaded = await uploadChatAttachment(file);
    if (uploaded.contentType.startsWith("image/")) {
      return {
        type: "image" as const,
        source: uploaded.url,
        mimeType: uploaded.contentType,
        name: uploaded.fileName,
        assetId: uploaded.id,
      };
    }

    return {
      type: "file" as const,
      source: uploaded.url,
      mimeType: uploaded.contentType,
      name: uploaded.fileName,
      assetId: uploaded.id,
    };
  }
}

// DesktopChatRunDriver adapts the current backend SSE protocol to uchat run
// events. This keeps protocol coupling outside the core package.
export class DesktopChatRunDriver implements ChatRunDriver {
  async run(context: ChatRunContext, onEvent: (event: ChatRunEvent) => void | Promise<void>) {
    const session=getSession();
    const token=session?.token??"";
    const response = await fetch(getChatApiUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        id: context.thread.id,
        messageId: context.message.id,
        clientRequestId: crypto.randomUUID(),
        messages: toProxyMessages([...context.history, context.message]),
        ...(typeof context.options?.agentEnabled === "boolean"
          ? { agentEnabled: context.options.agentEnabled }
          : {}),
        ...(context.options?.requestedToolGroupIds?.length
          ? { requestedToolGroupIds: context.options.requestedToolGroupIds }
          : {}),
      }),
      signal: context.signal,
    });

    if(response.ok&&response.headers?.get("x-mira-agent-runtime")==="durable"){
      if(!session)throw Error("Durable run requires authenticated session");
      return this.consumeDurableRun(context,onEvent,session,undefined,response);
    }

    if (!response.ok) {
      throw new Error(`Chat request failed: ${response.status}`);
    }

    if (!response.body) {
      throw new Error("Chat stream body is empty");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const { frames, rest } = readSseFrames(buffer);
      buffer = rest;

      for (const frame of frames) {
        const payload = parseEventPayload(frame);
        if (!payload) {
          continue;
        }

        const runEvent = toRunEvent(payload);
        if (runEvent) {
          await onEvent(runEvent);
        }
      }
    }

    buffer += decoder.decode();
    const { frames } = readSseFrames(`${buffer}\n\n`);
    for (const frame of frames) {
      const payload = parseEventPayload(frame);
      if (!payload) {
        continue;
      }

      const runEvent = toRunEvent(payload);
      if (runEvent) {
        await onEvent(runEvent);
      }
    }

    await onEvent({ type: "run:finish" });
  }
  async reattach(context:{thread:ChatThread;assistant:ChatMessage;signal:AbortSignal},onEvent:(event:ChatRunEvent)=>void|Promise<void>){
    const session=getSession();
    const agent=context.assistant.metadata?.agent as {runtime?:string;runId?:string}|undefined;
    const user=context.thread.messages.find(m=>m.id===context.assistant.parentId&&m.role==="user");
    if(!session||agent?.runtime!=="durable"||!agent.runId||!user)throw Error("Invalid Durable reattachment");
    return this.consumeDurableRun({thread:context.thread,message:user,history:[],signal:context.signal},onEvent,session,{runId:agent.runId,messageId:context.assistant.id});
  }
  private async consumeDurableRun(context:ChatRunContext,onEvent:(event:ChatRunEvent)=>void|Promise<void>,session:NonNullable<ReturnType<typeof getSession>>,resume?:{runId:string;messageId:string},initialResponse?:Response){
    const headers={Authorization:"Bearer "+session.token,"Content-Type":"application/json"};
    const owner={userId:session.user.id,threadId:context.thread.id};
    let runId=resume?.runId,messageId=resume?.messageId;
    let adapter=runId?createDurablePublicAdapter({...owner,runId}):undefined;
    let lastApprovalState="";
    const base=getApiBaseUrl();
    const assertSession=()=>{
      if(getSession()?.token!==session.token)throw Error("Chat login changed");
    };
    const consume=async(response:Response)=>{
      if(!response.ok||!response.body)throw Error("Durable chat transport unavailable: "+response.status);
      const reader=response.body.getReader(),decoder=new TextDecoder();
      let buffer="";
      const process=async(raw:string)=>{
        const payload=parseEventPayload(raw);
        if(!payload)return;
        assertSession();
        if(payload.type==="data-durable-binding"){
          const b=payload.data as Record<string,unknown>|undefined;
          if(!b||b.userId!==owner.userId||b.threadId!==owner.threadId||typeof b.runId!=="string"||typeof b.messageId!=="string"||
            (runId!==undefined&&(runId!==b.runId||messageId!==b.messageId)))throw Error("Durable run binding mismatch");
          if(!runId){
            runId=b.runId;messageId=b.messageId;
            adapter=createDurablePublicAdapter({...owner,runId});
            await onEvent({type:"message:start",messageId});
            await onEvent({type:"message:metadata",metadata:{agent:{runtime:"durable",runId,status:"running"}}});
          }
          return;
        }
        if (adapter && payload.type === "data-chat-image") {
          const id = (payload.data as {mediaId?: unknown})?.mediaId;
          if (typeof id !== "string" || !id) throw Error("Invalid image reference");
          await onEvent({type:"message:metadata",metadata:{media:{image:{status:"succeeded",mediaId:id}}}});
          return;
        }
        if(!adapter||payload.type!=="data-durable-public")return;
        for(const event of adapter.accept(payload))await onEvent(event);
        const outcome=adapter.outcome();
        if(outcome)return;
        const waiting=adapter.committedParts().find(p=>p.type==="data"&&p.value.kind==="tool"&&p.value.status==="approval_wait");
        const state=waiting&&waiting.type==="data"?waiting.value.id:"running";
        if(state===lastApprovalState)return;
        lastApprovalState=state;
        if(!waiting){
          await onEvent({type:"message:metadata",metadata:{agent:{runtime:"durable",runId,status:"running"}}});
          return;
        }
        const reply=await fetch(base+"/agent/runs/"+encodeURIComponent(runId!),{headers,signal:context.signal});
        if(!reply.ok)throw Error("Durable approval status unavailable");
        const result=await reply.json() as {data?:{id?:string;threadId?:string;status?:string;pendingApproval?:{id?:string;toolId?:string}}};
        const run=result.data;
        if(!run||run.id!==runId||run.threadId!==owner.threadId)throw Error("Durable approval owner mismatch");
        if(run.status==="waiting_approval"&&run.pendingApproval?.id){
          await onEvent({type:"message:metadata",metadata:{agent:{runtime:"durable",runId,status:"waiting_approval",
            pendingApproval:{id:run.pendingApproval.id,toolId:run.pendingApproval.toolId,reason:"The tool requires your approval."}}}});
        }else lastApprovalState="";
      };
      try{
        for(;;){
          const {value,done}=await reader.read();
          if(done)break;
          buffer+=decoder.decode(value,{stream:true});
          const parsed=readSseFrames(buffer);buffer=parsed.rest;
          for(const raw of parsed.frames)await process(raw);
        }
        buffer+=decoder.decode();
        for(const raw of readSseFrames(buffer+"\n\n").frames)await process(raw);
      }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    };
    const reattach=async(id:string)=>{
      assertSession();
      const url=base+"/agent/runs/"+encodeURIComponent(id);
      const response=await fetch(url+"/events",{headers,signal:context.signal});
      if(response.status!==404)return response;
      // A missing live subscription after backend restart is distinct from
      // admission. Recover only the already bound run; never POST chat again.
      await response.body?.cancel();
      assertSession();
      return fetch(url+"/recover",{method:"POST",headers,signal:context.signal,body:"{}"});
    };
    try{
      // POST is never retried: a disconnected transport does not authorize a
      // second run. GET subscribes; explicit recovery reopens the bound native run.
      let lastError:unknown;
      try{
        const response=resume?await reattach(resume.runId):initialResponse;
        if(!response)throw Error("Durable run was not admitted by Host");
        await consume(response);
      }catch(error){lastError=error;}
      for(let attempt=0;!adapter?.outcome()&&runId&&!context.signal?.aborted&&attempt<3;attempt++){
        assertSession();adapter?.detach();lastApprovalState="";
        try{await consume(await reattach(runId));}
        catch(error){lastError=error;}
      }
      if(context.signal?.aborted)throw new DOMException("Chat cancelled","AbortError");
      const outcome=adapter?.outcome();
      if(!outcome)throw lastError??Error("Durable stream ended without a governed outcome; refresh history");
      await onEvent({type:"message:metadata",metadata:{agent:{runtime:"durable",runId,status:outcome.status==="answered"?"completed":outcome.status==="cancelled"?"cancelled":outcome.status==="blocked"||outcome.status==="budget_exhausted"?"blocked":"failed"}}});
      if(outcome.status==="answered"){await onEvent({type:"message:finish"});await onEvent({type:"run:finish"});}
      else if(outcome.status==="cancelled")await onEvent({type:"run:cancelled"});
      else await onEvent({type:"run:error",errorMessage:outcome.status});
    }catch(error){
      if(context.signal?.aborted&&runId){
        // Explicit UI Stop is not a transport disconnect. Use the existing
        // authenticated native cancellation route, outside the aborted fetch.
        const response=await fetch(base+"/agent/runs/"+encodeURIComponent(runId)+"/cancel",{method:"POST",headers,body:"{}"});
        if(!response.ok)throw Error("Native cancellation was not confirmed");
      }
      throw error;
    }
  }

}

// resolveAttachmentSource expands relative attachment URLs for packaged shells.
export const resolveAttachmentSource = (value: string) =>
  value.startsWith("/attachments/") ? `${getApiBaseUrl()}${value}` : value;
