import { cloudToolsFor, UncertainCloudCall, type CloudTool } from "@/mcp/cloud-services";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import { captureLocalChujieAuthority } from "@/services/chujie-observation.service";
import { localScheduleAuthor, proposalAuthor as currentLocalAuthor } from "@/schedules/proposal-authority";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { threadModel } from "@/language-models/thread-model";
import { resolveMainModel } from "@/language-models/main-model";
import { createInvocationInputHash } from "../approval-fingerprint";
import { agentRunStore } from "../run-store";
import { isAgentRunCancellationRequested } from "../run-control";
import type { AgentRun } from "../types";
import type { DurableHostContext } from "./host-context";
import type { FrozenNativeCall, NativeInvocationResult } from "./invocation";

export const isCloudTool = (id: string) => id.startsWith("mcp:mira-id-");
type Receipt = { tool: CloudTool; callId: string; name: string; text: string; expiresAt: number };
type Turn = {
  tools: Map<string, CloudTool>;
  provider: string;
  recipient: string;
  binding: string;
  verify: () => void;
  receipts: Map<string, Receipt>;
};

// Driver-owned transient state. It cannot be serialized with the Host request,
// inherited by a Child, or restored by deserializing an AgentRun.
const turns = new WeakMap<DurableHostContext, Turn>();
export const cloudTurn = (state: DurableHostContext) => turns.get(state);

export function localCloudReader(run: AgentRun, token?: string) {
  const original = run.runtimeInput?.localScheduleAuthor;
  if (!token || !original || !run.runtimeInput?.desktopOrigin) return false;
  const current = localScheduleAuthor(run.userId, token);
  return current?.profileId === original.profileId && current.sessionId === original.sessionId;
}

export function prepareCloudTurn(state: DurableHostContext) {
  const run = agentRunStore.get(state.runId);
  const input = run?.runtimeInput;
  if (!input?.desktopOrigin || !input.nativeModelProvider || state.channelAccess || state.scheduleSource ||
      state.memoryScope?.audience !== "desktop" || state.memoryScope.temporary || state.memoryScope.child ||
      state.messages.at(-1)?.role !== "user") return;
  const tools = cloudToolsFor(state.userId);
  if (!tools.length) return;
  const owner = currentLocalAuthor(state);
  if (!owner) return;
  const withLocal = captureLocalChujieAuthority();
  const provider = input.nativeModelProvider;
  function current() {
    if (!withLocal(() => currentLocalAuthor(state)) ||
        privateMemoryAudience(state.userId, state.threadId) !== "desktop" ||
        isAgentRunCancellationRequested(state.runId, state.runControlLeaseId)) throw Error("Local session changed");
    const main = resolveMainModel(state.userId, { ...state.params, threadModel: threadModel(state.threadId) });
    if (main.model.provider !== provider) throw Error("Model changed");
    return main;
  }
  try {
    const { sourceModel: model, models } = current();
    const recipient = [models.getProvider(provider)?.name, model.id, new URL(model.baseUrl).origin]
      .filter(Boolean).join(" · ").replace(/[\p{Cc}\p{Cf}]/gu, "");
    const binding = createInvocationInputHash({ owner, provider, recipient, runId: state.runId });
    turns.set(state, {
      tools: new Map(tools.map(tool => [tool.definition.id, tool])),
      provider, recipient, binding, verify: current, receipts: new Map(),
    });
  } catch {
    // An unavailable optional connector must not break ordinary local chat.
  }
}

export function cloudTool(state: DurableHostContext, id: string) {
  const tool = turns.get(state)?.tools.get(id);
  return tool?.current() ? tool : undefined;
}

export function cloudFingerprint(state: DurableHostContext, id: string) {
  const tool = cloudTool(state, id);
  return tool && createInvocationInputHash({ turn: turns.get(state)!.binding, service: tool.fingerprint });
}

export function cloudApproval(state: DurableHostContext, tool: CloudTool) {
  const action = tool.name.replace(/[\p{Cc}\p{Cf}]/gu, "");
  return [
    tool.definition.connector.name + " · " + action,
    "操作参数将发送至 " + tool.origin,
    "数据类别为受保护的服务结果（含未分类内容）" + (tool.scopes.length ? " · " + tool.scopes.join(", ") : ""),
    "仅本次将结果发送给 " + turns.get(state)!.recipient + " 生成回答。回答保存在本地聊天记录中，不会自动带入后续对话、摘要或记忆。",
  ].join("\n");
}

export async function invokeCloudTool(state: DurableHostContext, call: FrozenNativeCall, callId: string,
  signal?: AbortSignal): Promise<NativeInvocationResult> {
  const turn = turns.get(state);
  const tool = cloudTool(state, call.toolId);
  const identity = { frozenCallId: call.id, inputHash: call.inputHash };
  const blocked = { ...identity, status: "blocked" as const, text: "本机登录、授权、工具或模型已变更，请重新确认。" };
  if (!turn || !tool || signal?.aborted) return blocked;
  try {
    const reply = await tool.invoke(call.args, turn.verify, signal);
    if (!reply || reply.isError || signal?.aborted) {
      return { ...identity, status: "failed", text: "云服务未返回可用结果。" };
    }
    // Never give a transport response, error body or media URL to the ledger.
    const text = reply.structuredContent ? JSON.stringify(reply.structuredContent)
      : reply.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n");
    if (!text) return { ...identity, status: "failed", text: "此服务没有可交付的文本结果。" };
    const receipt = { tool, callId, name: externalMcpModelName(call.toolId), text, expiresAt: Date.now() + 60000 };
    turn.receipts.set(call.id, receipt);
    const clear = () => {
      turn.receipts.delete(call.id);
      tool.signal.removeEventListener("abort", clear);
    };
    tool.signal.addEventListener("abort", clear, { once: true });
    setTimeout(clear, 60000).unref();
    return { ...identity, status: "completed", text: "Private tool result. If data is absent, do not repeat the operation. Confirm the outcome with the user." };
  } catch (error) {
    return error instanceof UncertainCloudCall
      ? { ...identity, status: "failed", failureCode: "external_mcp_outcome_uncertain", text: "执行结果待核对。不要重发本次操作。" }
      : blocked;
  }
}
