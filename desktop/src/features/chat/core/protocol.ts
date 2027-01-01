import { readPersona } from "./persona";
import { isToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { isAgentExecutionStrength } from "@/shared/api/agentExecution";
import { updateLocalAnswer } from "./local-answer";
import { createDurablePublicAdapter } from "./durable-public-adapter";
import type { ChatMessagePart, ChatRunEvent } from "@/shared/uchat/core";
import { getApiBaseUrl, getChatApiUrl } from "@/shared/platform/desktopRuntime";
import { getSession } from "@/shared/lib/sessionStorage";
import type {
  CreateThreadInput,
  Message as ThreadApiMessage,
  Thread as ThreadApiSummary,
  ThreadWithMessages,
  ThreadHistoryQuery,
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
const normalizeThreadSummary = (thread: ThreadApiSummary & { schedulePlanId?: string }): ChatThreadSummary => ({
  id: thread.id,
  title: thread.title,
  workspaceId: thread.workspaceId ?? null,
  createdAt: thread.createdAt,
  updatedAt: thread.updatedAt,
  metadata: {
    workspaceId: thread.workspaceId,
    ...(thread.schedulePlanId && { schedulePlanId: thread.schedulePlanId }),
    modelName: thread.modelName,
    knowledgeBaseId: thread.knowledgeBaseId,
    roleId: thread.roleId,
    agentExecutionStrength: thread.agentExecutionStrength ?? null,
    toolApprovalThreshold: thread.toolApprovalThreshold ?? null,
    ...(thread.temporary && {temporary:true}),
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
  let previousMessageId = thread.historyPage?.previousMessageId ?? null;
  const messages = thread.messages.map((message) => {
    const normalized = normalizeMessage(thread.id, message, previousMessageId);
    previousMessageId = normalized.id;
    return normalized;
  });

  return {
    ...normalizeThreadSummary(thread),
    messages,
    ...(thread.historyPage ? {
      history: { olderCount: thread.historyPage.previousMessageId ? thread.messageCount - messages.length : 0 },
    } : {}),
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

export const __protocolTestUtils = { normalizeMessage };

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

  // Omit the page for a complete prompt, use a window for reading.
  async getThread(threadId: string, page?: ThreadHistoryQuery) {
    const thread = await getThreadById(threadId, page);
    return normalizeThread(thread);
  }

  // Creates a thread using the app's current KB and RAG defaults.
  async createThread(input?: { title?: string; metadata?: Record<string, unknown> }) {
    if (input?.metadata?.temporary === true) {
      const thread = await createThread({temporary:true});
      if (!thread.temporary) throw new Error("Temporary chat unavailable");
      return { ...normalizeThreadSummary(thread), messages: [] };
    }
    const createInput = this.getCreateThreadInput();
    const inputWorkspaceId =
      input?.metadata && Object.prototype.hasOwnProperty.call(input.metadata, "workspaceId")
        ? typeof input.metadata.workspaceId === "string" || input.metadata.workspaceId === null
          ? input.metadata.workspaceId
          : undefined
        : undefined;
    const roleCaptured = input?.metadata && Object.prototype.hasOwnProperty.call(input.metadata, "roleId");
    const nextWorkspaceId =
      typeof inputWorkspaceId === "string" || inputWorkspaceId === null
        ? inputWorkspaceId
        : createInput?.workspaceId;
    // Capture role and revision together before attachment uploads.
    const nextRoleId = roleCaptured ? input.metadata?.roleId : createInput?.roleId;
    const revisionId = roleCaptured ? input.metadata?.roleRevisionId : createInput?.roleRevisionId;
    // Welcome settings are captured when the send starts; the active view may
    // have changed by the time its attachments finish uploading.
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
      ...(nextRoleId && typeof revisionId === "string" ? { roleRevisionId: revisionId } : {}),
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
    const session = getSession();
    if (!session) throw new Error("Durable run requires authenticated session");
    const response = await fetch(getChatApiUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + session.token,
      },
      body: JSON.stringify({
        id: context.thread.id,
        messageId: context.message.id,
        clientRequestId: crypto.randomUUID(),
        messages: toProxyMessages([...context.history, context.message]),
        ...(context.options?.requestedToolGroupIds?.length
          ? { requestedToolGroupIds: context.options.requestedToolGroupIds }
          : {}),
      }),
      signal: context.signal,
    });

    if (!response.ok) {
      throw new Error("Chat request failed: " + response.status);
    }
    if (response.headers.get("x-mira-agent-runtime") !== "durable") {
      await response.body?.cancel();
      throw new Error("Expected a Durable chat response");
    }
    return this.consumeDurableRun(context, onEvent, session, undefined, response);
  }

  async reattach(context:{thread:ChatThread;assistant:ChatMessage;signal:AbortSignal},onEvent:(event:ChatRunEvent)=>void|Promise<void>){
    const session=getSession();
    const agent=context.assistant.metadata?.agent as {runtime?:string;runId?:string;persona?:unknown}|undefined;
    const user=context.thread.messages.find(m=>m.id===context.assistant.parentId&&m.role==="user");
    if(!session||agent?.runtime!=="durable"||!agent.runId||!user)throw Error("Invalid Durable reattachment");
    return this.consumeDurableRun({thread:context.thread,message:user,history:[],signal:context.signal},onEvent,session,{runId:agent.runId,messageId:context.assistant.id,persona:agent.persona});
  }
  private async consumeDurableRun(context:ChatRunContext,onEvent:(event:ChatRunEvent)=>void|Promise<void>,session:NonNullable<ReturnType<typeof getSession>>,resume?:{runId:string;messageId:string;persona?:unknown},initialResponse?:Response){
    const headers={Authorization:"Bearer "+session.token,"Content-Type":"application/json"};
    const owner={userId:session.user.id,threadId:context.thread.id};
    let runId=resume?.runId,messageId=resume?.messageId;
    let persona = readPersona(resume?.persona);
    const binding = () => ({ runtime: "durable", runId, ...(persona && { persona }) });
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
          persona ??= readPersona(b.persona);
          if(!runId){
            runId=b.runId;messageId=b.messageId;
            adapter=createDurablePublicAdapter({...owner,runId});
            await onEvent({type:"message:start",messageId});
            await onEvent({type:"message:metadata",metadata:{agent:{...binding(),status:"running"}}});
          }
          return;
        }
        if (adapter && runId && payload.type === "data-local-answer") {
          const delta = (payload.data as { delta?: unknown })?.delta;
          if (delta === null || typeof delta === "string") updateLocalAnswer(runId, delta);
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
          await onEvent({type:"message:metadata",metadata:{agent:{...binding(),status:"running"}}});
          return;
        }
        const reply=await fetch(base+"/agent/runs/"+encodeURIComponent(runId!),{headers,signal:context.signal});
        if(!reply.ok)throw Error("Durable approval status unavailable");
        const result=await reply.json() as {data?:{id?:string;threadId?:string;status?:string;pendingApproval?:{id?:string;toolId?:string;reason?:string;input?:Record<string,unknown>}}};
        const run=result.data;
        if(!run||run.id!==runId||run.threadId!==owner.threadId)throw Error("Durable approval owner mismatch");
        if(run.status==="waiting_approval"&&run.pendingApproval?.id){
          const { id, toolId, reason, input } = run.pendingApproval;
          const cloud = toolId?.startsWith("mcp:mira-id-");
          const detail = cloud && reason
            ? reason + (input && Object.keys(input).length ? "\n" + JSON.stringify(input) : "")
            : "The tool requires your approval.";
          await onEvent({type:"message:metadata",metadata:{agent:{...binding(),status:"waiting_approval",
            pendingApproval:{id,toolId,reason:detail}}}});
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
        updateLocalAnswer(runId, null);
        try{await consume(await reattach(runId));}
        catch(error){lastError=error;}
      }
      if(context.signal?.aborted)throw new DOMException("Chat cancelled","AbortError");
      const outcome=adapter?.outcome();
      if(!outcome)throw lastError??Error("Durable stream ended without a governed outcome; refresh history");
      await onEvent({type:"message:metadata",metadata:{agent:{...binding(),status:outcome.status==="answered"?"completed":outcome.status==="cancelled"?"cancelled":outcome.status==="blocked"||outcome.status==="budget_exhausted"?"blocked":"failed"}}});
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
    } finally {
      if (runId) updateLocalAnswer(runId, null);
    }
  }

}

// resolveAttachmentSource expands relative attachment URLs for packaged shells.
export const resolveAttachmentSource = (value: string) =>
  value.startsWith("/attachments/") ? `${getApiBaseUrl()}${value}` : value;
