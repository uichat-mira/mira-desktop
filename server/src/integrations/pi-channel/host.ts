import type { queueReturn } from "./delivery";
import { offerApproval } from "./approval";
import { interact } from "./interactions";
import { createChannelManager, type ChannelMenu, type ChannelHost, type ChannelScope, type InboundMessage } from "@ui-chat-mira/pi-channel";
import { isPublicActivity } from "@ui-chat-mira/core/durable-events";
import {
  activeTrajectorySource, cancelDurableChat, hasActiveDurableChat, isDurableChatRun, readDurableChatRun, recoverDurableChat, steerDurableChat,
} from "@/agent/durable-runtime/chat-transport.js";
import type { AgentRun, AgentRunStatus } from "@/agent/types.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import { submitHostChat } from "@/routes/proxy-provider/host-chat.js";
import { threadService } from "@/services/thread.service.js";
import { isAppError } from "@/utils/errors.js";
import { addressSchema, openGroupThread, ownerNavigation, resolveBinding, type Binding } from "./bindings.js";
import { stageFile } from "./attachment.js";
import { inboundEvent, onlyChannelHistory, submittedBy, type Outcome } from "./inbox.js";

export interface ReplyGuard {
  current(): boolean;
  offerApproval?(run: AgentRun): ChannelResult["interaction"];
  signal: AbortSignal;
  threadId: string;
}

export interface ChannelResult {
  outcome: Outcome;
  runId?: string;
  runStatus?: AgentRunStatus;
  activity?: string;
  replayed?: boolean;
  interaction?: {text: string; menu?: ChannelMenu};
  replyBindingId?: string;
}

function progress(run: AgentRun, outcome: Outcome): ChannelResult {
  const result: ChannelResult = { outcome, runId: run.id, runStatus: run.status };
  if (outcome === "progress" && run.status === "running" && activeTrajectorySource(run) === undefined) {
    return { ...result, outcome: "interrupted" };
  }
  if (run.status === "waiting_approval") return { ...result, outcome: "desktop_approval" };
  if (run.status !== "running" || !run.assistantMessageId) return result;
  const message = threadService.getMessageById(run.assistantMessageId, run.userId);
  if (message?.threadId !== run.threadId) return result;
  for (const part of message.parts.slice().reverse()) {
    if (part.type !== "data" || part.name !== "durable-activity" || !isPublicActivity(part.value)) continue;
    const item = part.value;
    if (item.kind === "tool" || item.kind === "child" || item.kind === "generation") {
      result.activity = item.kind + ":" + item.status;
      break;
    }
  }
  return result;
}

function matches(run: AgentRun | undefined, userId: number, binding: Binding): run is AgentRun {
  return !!run && run.userId === userId && run.threadId === binding.threadId && isDurableChatRun(run) &&
    (binding.audience === "owner" || submittedBy(userId, binding, run.id));
}

const ignored: ChannelResult = { outcome: "ignored" };

export type RunControl = {runId: string | undefined; menuId?: string} & (
  | {type: "status" | "stop" | "resume"}
  | {type: "steer"; content: string}
);

// Commands and menu callbacks target the run the user saw. Plain text never
// supplies an ID and still follows the normal optimistic tail admission path.
export async function channelRunAction(userId: number, receipt: Binding, eventId: string,
  command: RunControl & {runId:string}, signal = new AbortController().signal): Promise<ChannelResult> {
  const binding = resolveBinding(userId, receipt);
  if (!binding || binding.id !== receipt.id || binding.threadId !== receipt.threadId ||
      !eventId.trim() || signal.aborted) return ignored;
  const event = inboundEvent(userId, {...binding,accountId:String(userId)}, eventId);
  const current = () => !signal.aborted && resolveBinding(userId, binding)?.id === binding.id;
  return dispatch(userId, binding, { control:command }, event, current, signal);
}

async function dispatch(
  userId: number, binding: Binding,
  input: {message: InboundMessage; control?: never} | {control: RunControl; message?: never},
  event: ReturnType<typeof inboundEvent>, current: () => boolean, signal: AbortSignal, returnResult?: typeof queueReturn,
): Promise<ChannelResult> {
  const { threadId } = binding;
  const replay = (): ChannelResult => {
    const old = event.read();
    if (!old || old.bindingId !== binding.id || old.threadId !== threadId || !current()) return ignored;
    const run = old.runId ? agentRunRepository.get(old.runId) : undefined;
    if (old.runId && !matches(run, userId, binding)) return ignored;
    return { outcome: old.outcome, replayed: true, runId: run?.id, runStatus: run?.status };
  };
  if (event.read()) return replay();
  const record = (result: ChannelResult) => {
    if (!current()) return ignored;
    return event.record(binding, result.outcome, result.runId) ? result : replay();
  };

  const {message, control} = input;
  const files = message?.attachments ?? [];
  const file = files[0];
  const text = message?.text?.trim() ?? "";
  if ((!control && !text && !file) || (binding.channel === "weixin" && files.length > 1)) {
    return record({ outcome: "unsupported" });
  }
  const status = control?.type === "status";
  const stop = control?.type === "stop";
  const resume = control?.type === "resume";

  function report(live: AgentRun, outcome: Outcome): ChannelResult {
    if (live.status === "waiting_approval") {
      const interaction = offerApproval(userId,binding,live,signal,control?.menuId);
      if (interaction) return {outcome:"approval",runId:live.id,runStatus:live.status,interaction};
    }
    return progress(live,outcome);
  }

  const active = agentRunRepository.findUnsettledDurableRun(threadId, userId);
  if (control?.runId !== undefined && active?.id !== control.runId) return record({outcome:"stale"});
  if (active) {
    if (!matches(active, userId, binding)) return record(ignored);
    if (control?.type === "steer") {
      const content = control.content.trim();
      if (!content) return record({outcome:"unsupported"});
      if (!event.record(binding,"steering",active.id)) return replay();
      try {
        const outcome = await steerDurableChat(active,userId,"channel-" + event.key,content,current);
        event.finish(outcome);
        return current() ? {outcome,runId:active.id} : ignored;
      } catch {
        event.finish("unavailable");
        return current() ? {outcome:"unavailable",runId:active.id} : ignored;
      }
    }
    if (stop || resume) {
      // Capture the exact run before control can yield. A replay must not target a later run.
      if (!event.record(binding, stop ? "stopping" : "recovering", active.id)) return replay();
      try {
        if (stop) {
          const settled = await cancelDurableChat(active, userId);
          event.finish("settled");
          return current() ? progress(settled, "settled") : ignored;
        }
        const reader = await recoverDurableChat(active, userId);
        reader.destroy();
        if (!current()) return ignored;
        const restored = agentRunRepository.get(active.id);
        if (!matches(restored, userId, binding)) throw new Error("Missing original run");
        const result = report(await readDurableChatRun(restored, userId), "recovered");
        event.finish(result.outcome);
        return current() ? result : ignored;
      } catch {
        event.finish("unavailable");
        return current() ? { outcome: "unavailable", runId: active.id } : ignored;
      }
    }
    const live = await readDurableChatRun(active, userId);
    if (!current()) return ignored;
    return record(report(live, status ? "progress" : "busy"));
  }

  if (control?.type === "steer") return record({outcome:"idle"});
  const history = threadService.getMessages(threadId, userId);
  if (binding.audience !== "owner" && !onlyChannelHistory(userId, threadId, history)) return record(ignored);
  const tail = history.at(-1);
  if (status || stop || resume) {
    const last = tail?.role === "assistant" && agentRunRepository.findRunByAssistantMessage(threadId, userId, tail.id);
    if (last && !matches(last, userId, binding)) return record(ignored);
    return record(last ? progress(last, "progress") : { outcome: "idle" });
  }
  if (hasActiveDurableChat(threadId, userId)) return record({ outcome: "busy" });
  const staged: Awaited<ReturnType<typeof stageFile>>[] = [];
  let admitted = false;
  try {
    const messageId = "channel-" + event.key;
    // An event is one turn. A failed part invalidates the entire bundle, including its caption.
    for (const part of files) {
      if (!current()) return ignored;
      const attachment = "download" in part ? await part.download(signal) : part;
      if (!current()) return ignored;
      if (typeof attachment === "string") return record({ outcome: attachment });
      try {
        staged.push(await stageFile(userId, binding, attachment, current));
      } catch {
        return record({ outcome: "attachment_failed" });
      }
      if (!current()) return ignored;
    }
    const content = [text, ...staged.map(item => item.reference)].filter(Boolean).join("\n");
    const started = await submitHostChat({
      userId, provider: "default", isRemoteCaller: true, channelBinding: binding,
      body: {
        id: threadId, messageId, appendAtTail: { expectedTailMessageId: tail?.id ?? null },
        messages: [{ id: messageId, role: "user", parts: [{ type: "text", text: content }] }],
      },
      onAdmitted(runId) {
        // In the same SQLite transaction as the parent, assistant and AgentRun.
        if (!current() || !event.record(binding, "submitted", runId)) throw new Error("Channel admission revoked");
        returnResult?.(userId,binding,runId);
      },
    });
    admitted = true;
    started.stream.destroy();
    return current() ? progress(started.run, "submitted") : ignored;
  } catch (error) {
    if (!current()) return ignored;
    if (event.read()) return replay();
    if (hasActiveDurableChat(threadId, userId)) return record({ outcome: "busy" });
    if (!isAppError(error)) throw error;
    return record({ outcome: error.statusCode === 409 ? "conflict" : "unavailable" });
  } finally {
    if (!admitted) await Promise.all(staged.map(item => item.discard()));
  }
}

// Only the authenticated host creates this manager. No HTTP route accepts inbound events.
export function createPiChannelHost(
  userId: number,
  adapters: Omit<ChannelHost, "onMessage"> & { queueReturn?: typeof queueReturn },
  onResult: (scope: ChannelScope, message: InboundMessage, result: ChannelResult,
    guard: ReplyGuard) => Promise<void>,
) {
  // Discovery only. The account host owns this list, and each connection
  // releases its senders on stop, logout, reconfiguration or disconnect.
  type Peer = Pick<Binding, "channel" | "instanceId" | "senderId"> & { receivedAt: number };
  const pending = new Map<AbortSignal, Map<string, Peer>>();
  function rememberPeer(scope: ChannelScope, senderId: string, signal: AbortSignal) {
    let peers = pending.get(signal);
    if (!peers) {
      peers = new Map();
      pending.set(signal, peers);
      signal.addEventListener("abort", () => pending.delete(signal), { once: true });
    }
    peers.delete(senderId);
    peers.set(senderId, { channel: scope.channel, instanceId: scope.instanceId, senderId, receivedAt: Date.now() });
    if (peers.size > 100) peers.delete(peers.keys().next().value!);
  }
  const manager = createChannelManager({
    onConnected: adapters.onConnected,
    loadAdapter: channel => adapters.loadAdapter(channel),
    getCredential: (...args) => adapters.getCredential(...args),
    readState: (...args) => adapters.readState(...args),
    writeState: (...args) => adapters.writeState(...args),
    async onMessage(scope, message, signal) {
      if (scope.accountId !== String(userId) || !message.eventId?.trim()) return;
      const address = addressSchema.safeParse({
        channel: scope.channel, instanceId: scope.instanceId, senderId: message.senderId,
        kind: message.target.kind, chatId: message.target.chatId, topicId: message.target.topicId,
      });
      if (!address.success) return;
      const event = inboundEvent(userId, scope, message.eventId);
      if (signal.aborted) return;
      if (address.data.kind === "group" && message.mentioned !== true) {
        event.record(undefined, "ignored");
        return;
      }
      const active = resolveBinding(userId, address.data) ??
        (address.data.kind === "group" && !message.action && !event.read() ? openGroupThread(userId, address.data) : undefined);
      const binding = active ?? ownerNavigation(userId, address.data);
      if (!binding) {
        const first = event.record(undefined, "ignored");
        if (first && !message.action && address.data.kind === "direct" &&
            address.data.senderId === address.data.chatId && scope.channel !== "weixin") {
          rememberPeer(scope, address.data.senderId, signal);
        }
        return;
      }
      const current = () => !signal.aborted && resolveBinding(userId, address.data)?.id === binding.id;
      // Decide synchronously whether this is chat. A plain turn must capture
      // its original tail before a concurrent Desktop append can run.
      const command = interact(userId, binding, message, event, signal,
        control => dispatch(userId, binding, {control:{...control,menuId:message.action?.menuId}}, event, current, signal));
      const result = command ? await command : active
        ? await dispatch(userId, binding, {message}, event, current, signal, adapters.queueReturn) : ignored;
      const destination = result.replyBindingId ?? binding.id;
      const resolveDestination = () => resolveBinding(userId, address.data) ??
        (result.interaction && ownerNavigation(userId, address.data));
      const replyBinding = resolveDestination();
      if (signal.aborted || !replyBinding || replyBinding.id !== destination || result.outcome === "ignored") {
        if (!signal.aborted && !event.read()) event.record(undefined,"ignored");
        return;
      }
      const validReply = () => !signal.aborted && resolveDestination()?.id === destination && (!result.runId ||
        matches(agentRunRepository.get(result.runId), userId, replyBinding));
      if (validReply()) await onResult(scope, message, result, {
        current: validReply, signal, threadId: replyBinding.threadId,
        offerApproval: run => offerApproval(userId,replyBinding,run,signal,message.action?.menuId),
      });
    },
  });
  return {
    ...manager,
    pendingPeers() {
      return [...pending.values()].flatMap(peers => [...peers.values()]).sort((a, b) => b.receivedAt - a.receivedAt);
    },
    forgetPeer(binding: Binding) {
      if (binding.kind !== "direct") return;
      for (const peers of pending.values()) {
        const peer = peers.get(binding.senderId);
        if (peer?.channel === binding.channel && peer.instanceId === binding.instanceId) peers.delete(binding.senderId);
      }
    },
    async start(config: Parameters<typeof manager.start>[0]) {
      if (config.accountId !== String(userId)) throw new Error("Channel owner mismatch");
      return manager.start(config);
    },
  };
}
