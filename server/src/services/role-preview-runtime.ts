import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createRegistry, Harness, MemoryStorage, type AgentChange, type Conversation, type EntryId } from "@earendil-works/pi-durable";
import type { Models } from "pi-ai-durable";
import { readNativeAnswer } from "@/agent/durable-runtime/native-answer";
import { assertModelSend, beforeModelSend } from "@/language-models/request-guard";
import { estimateMessagesTokens } from "./context-budget";

export type PreviewHead = {
  conversation: Conversation;
  answer: EntryId;
  historyTokens: number;
};

// Use the host's last transport check, including on a fork. No extension,
// host tools or official thread state participate in a preview.
function guardedModels(models: Models, verify: () => void) {
  const scoped: Models = Object.create(models);
  const guard = (options: unknown) => ({
    [beforeModelSend]() {
      assertModelSend(options);
      verify();
    },
  });
  scoped.stream = (model, context, options) =>
    models.stream(model, context, Object.assign({}, options, guard(options)));
  scoped.streamSimple = (model, context, options) =>
    models.streamSimple(model, context, Object.assign({}, options, guard(options)));
  return scoped;
}

async function submit(conversation: Conversation, question: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const submission = await conversation.submit({ type: "input", content: question, whenBusy: "reject" }, ctx);
  let stopping: Promise<unknown> | undefined;
  const stop = () => {
    stopping = conversation.abort(ctx);
    void stopping.catch(() => { /* awaited below */ });
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) stop();
    const result = await submission.wait(ctx);
    if (result.status !== "done" || result.type !== "input" || !result.answer) throw Error("No answer");
    return result.answer;
  } finally {
    signal.removeEventListener("abort", stop);
    await stopping;
  }
}

export class PreviewRuntime {
  private readonly storage = new MemoryStorage();
  private harness?: Harness;
  private activeModels?: Models;

  async generate(models: Models, agent: AgentChange, question: string, signal: AbortSignal,
    verify: () => void, parent?: PreviewHead) {
    // Resolve the current credentials per turn. Never pin the first provider
    // or its network settings in a long-lived Harness.
    this.activeModels = guardedModels(models, verify);
    try {
      this.harness ??= await Harness.open(this.storage, {
        registry: createRegistry(),
        models: () => {
          if (!this.activeModels) throw Error("No active preview");
          return this.activeModels;
        },
        settings: {
          extensions: [], stream: { maxRetries: 0 }, retry: { enabled: false }, compaction: { enabled: false },
        },
      }, ctx);
      const options = { ownership: { kind: "ownerless" as const }, agent: { ...agent, maxTurns: 1 } };
      // Even an aborted submission can have committed a user entry. Always
      // branch from an accepted answer, never from a failed or superseded tail.
      const conversation = parent
        ? await parent.conversation.fork(parent.answer, options, ctx)
        : await this.harness.createConversation(options, ctx);
      const answer = await submit(conversation, question, signal);
      const entry = (await this.storage.entry(answer, ctx))?.entry;
      const message = entry?.model?.find(m => m.role === "assistant");
      const { text } = readNativeAnswer(entry);
      if (!message || message.stopReason !== "stop" || !text.trim()) throw Error("Incomplete answer");
      const { input, output, totalTokens } = message.usage;
      // Match formal history. Provider usage may include non-replayed reasoning.
      const historyTokens = (parent?.historyTokens ?? 0) + estimateMessagesTokens([
        { role: "user", content: question }, { role: "assistant", content: text },
      ]);
      return { head: { conversation, answer, historyTokens }, reply: { text, usage: { input, output, totalTokens } } };
    } finally {
      this.activeModels = undefined;
    }
  }

  async close() {
    await this.harness?.close(ctx);
  }
}
