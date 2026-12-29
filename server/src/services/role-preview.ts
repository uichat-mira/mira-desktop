import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { resolveModelEffort } from "@ui-chat-mira/core/agent-effort";
import { personaBudget } from "@/agent/configured-context-window";
import { readNativeAnswer } from "@/agent/durable-runtime/native-answer";
import { compilePersona, renderPersonaSection, type PersonaSource } from "@/agent/persona-expression";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { resolveMainModel } from "@/language-models/main-model";
import { badRequest, createRouteError, notFound } from "@/utils/route-errors";
import { rolePreferencesService } from "./role-preferences.service";

type Preview = Pick<PersonaSource, "name" | "prompt"> & {
  question: string;
  preferencesRoleId?: string;
};

function resolvePreview(userId: number) {
  try {
    const binding = resolveMainModel(userId);
    const effort = resolveModelEffort(binding.effort, null, agentExecutionSettingsRepository.get(userId));
    return { binding, display: { modelId: binding.model.modelId, effort } };
  } catch {
    throw createRouteError({
      statusCode: 503, code: "ROLE_PREVIEW_UNAVAILABLE", message: "Check the main model in Settings.",
    });
  }
}

export function previewModel(userId: number) {
  return resolvePreview(userId).display;
}

// No host extensions, durable run admission, thread lookup or shared session.
// A new click owns exactly one model turn, including retries of the same question.
async function generate(
  { binding, display }: ReturnType<typeof resolvePreview>,
  instructions: string, question: string, signal: AbortSignal,
) {
  const storage = new MemoryStorage();
  const harness = await Harness.open(storage, {
    registry: createRegistry(),
    models: binding.models,
    settings: {
      extensions: [], stream: { maxRetries: 0 }, retry: { enabled: false }, compaction: { enabled: false },
    },
  }, ctx);
  try {
    const conversation = await harness.root(ctx, { agent: { model: binding.model } });
    await conversation.configure({ instructions, maxTurns: 1, thinkingLevel: display.effort }, ctx);
    signal.throwIfAborted();
    const submission = await conversation.submit({ type: "input", content: question }, ctx);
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
      const entry = (await storage.entry(result.answer, ctx))?.entry;
      const message = entry?.model?.find(m => m.role === "assistant");
      const { text } = readNativeAnswer(entry);
      if (!message || message.stopReason !== "stop" || !text.trim()) throw Error("Incomplete answer");
      const { input, output, totalTokens } = message.usage;
      return { ...display, text, usage: { input, output, totalTokens } };
    } finally {
      signal.removeEventListener("abort", stop);
      await stopping;
    }
  } finally {
    await harness.close(ctx);
  }
}

export async function previewRole(userId: number, draft: Preview, signal: AbortSignal) {
  const selected = resolvePreview(userId);
  const preferences = draft.preferencesRoleId
    ? rolePreferencesService.get(draft.preferencesRoleId, userId) : undefined;
  if (preferences === null) throw notFound("Persona preferences not found");
  const messages = [{ role: "user" as const, content: draft.question }];
  const budget = personaBudget({ messages }, selected.binding.sourceModel);
  let compiled: ReturnType<typeof compilePersona>;
  try {
    compiled = compilePersona({ name: draft.name, prompt: draft.prompt, preferences }, budget);
  } catch {
    throw badRequest("当前模型窗口无法容纳人格设定和本次问题，请缩短内容或切换模型。");
  }

  const timeout = AbortSignal.timeout(120_000);
  const stop = AbortSignal.any([signal, timeout]);
  try {
    const reply = await generate(selected, renderPersonaSection(compiled.snapshot.text), draft.question, stop);
    stop.throwIfAborted();
    return { ...reply, coverage: compiled.coverage };
  } catch {
    // Provider errors can contain the submitted draft. Never echo or log their bodies.
    if (timeout.aborted) throw createRouteError({
      statusCode: 504, code: "ROLE_PREVIEW_TIMEOUT", message: "Preview timed out.",
    });
    if (signal.aborted) throw createRouteError({
      statusCode: 499, code: "ROLE_PREVIEW_CANCELLED", message: "Preview cancelled.",
    });
    throw createRouteError({
      statusCode: 502, code: "ROLE_PREVIEW_FAILED", message: "The model could not complete this preview.",
    });
  }
}
