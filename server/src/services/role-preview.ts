import type { AgentLanguageModelBinding } from "@ui-chat-mira/core/language-models";
import { resolveModelEffort } from "@ui-chat-mira/core/agent-effort";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { compileTurnPersona } from "./turn-persona";
import { renderPersonaSection, type PersonaSource } from "@/agent/persona-expression";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { roleRepository } from "@/db/repositories/role.repository";
import { readRoleGrant } from "@/db/role-lifecycle";
import { OutputBudgetError } from "@/language-models/output-budget";
import { resolveMainModel } from "@/language-models/main-model";
import { createRouteError, notFound } from "@/utils/route-errors";
import { ContextWindowRequiredError } from "@ui-chat-mira/core/context-preferences";
import { readContextPreferences } from "@/db/repositories/context-preferences";
import { planInputRoom } from "@/language-models/input-room";
import { messageCost } from "./context-budget/allocation";
import { applyReplyLimit, resolveThreadRoleLlmParams } from "./context-intent";
import { rolePreferencesService } from "./role-preferences.service";
import { PreviewRuntime, type PreviewHead } from "./role-preview-runtime";
import { expiredPreview } from "./role-preview-sessions";

type Draft = Pick<PersonaSource, "name" | "prompt"> & { binding?: AgentLanguageModelBinding; profileRoleId?: string; preferencesRoleId?: string; revisionId?: string };
type Preview = Draft & { question: string };

function resolvePreview(userId: number, profileRoleId?: string, choice?: AgentLanguageModelBinding) {
  const role = profileRoleId ? roleRepository.findById(profileRoleId, userId) : undefined;
  const profileGrant = profileRoleId ? readRoleGrant(userId, profileRoleId) : undefined;
  if (profileRoleId && (!role || !profileGrant)) throw notFound("Persona profile not found");
  const contextPreferences = readContextPreferences(userId);
  const params = applyReplyLimit(contextPreferences, resolveThreadRoleLlmParams(profileRoleId ?? null, userId));
  try {
    const binding = resolveMainModel(userId, choice ? { ...params, threadModel: choice } : params);
    const effort = resolveModelEffort(binding.effort, null, agentExecutionSettingsRepository.get(userId));
    return { binding, contextPreferences, profileGrant, display: { modelId: binding.model.modelId, effort } };
  } catch {
    throw createRouteError({
      statusCode: 503, code: "ROLE_PREVIEW_UNAVAILABLE", message: "Check the preview model in Settings.",
    });
  }
}

export function previewModel(userId: number, choice?: AgentLanguageModelBinding) {
  return resolvePreview(userId, undefined, choice).display;
}

function select(userId: number, { binding: choice, name, prompt, preferencesRoleId, revisionId, profileRoleId }: Draft) {
  const { binding, display, contextPreferences, profileGrant } = resolvePreview(userId, profileRoleId, choice);
  const preferences = preferencesRoleId ? rolePreferencesService.get(preferencesRoleId, userId) : undefined;
  const grant = preferencesRoleId ? readRoleGrant(userId, preferencesRoleId) : undefined;
  if (preferences === null || grant === null) throw notFound("Persona preferences not found");
  const current = preferencesRoleId ? roleRepository.findById(preferencesRoleId, userId)?.revisionId : undefined;
  const identity = createInvocationInputHash({
    name, prompt, revisionId, current, grant, preferencesRoleId, profileRoleId, profileGrant, preferenceRevision: preferences?.revision,
    model: binding.model, effort: display.effort,
  });
  return { binding, display, preferences, identity, contextPreferences };
}

export function previewIdentity(userId: number, draft: Draft) {
  return select(userId, draft).identity;
}

function selectedTurn(userId: number, draft: Draft, identity?: string) {
  if (!identity) return select(userId, draft);
  let selected: ReturnType<typeof select>;
  try {
    selected = select(userId, draft);
  } catch {
    throw expiredPreview();
  }
  if (selected.identity !== identity) throw expiredPreview();
  return selected;
}

function compileTurn(userId: number, draft: Preview, selected: ReturnType<typeof select>, parent?: PreviewHead) {
  const model = selected.binding.sourceModel;
  const question = { role: "user" as const, content: draft.question };
  const { contextPreferences } = selected;
  const overflow = (deficit: number) => {
    const questionTooLarge = messageCost(question) > planInputRoom(model, contextPreferences.account.preferAnswer).inputTokens;
    return createRouteError({
      statusCode: 400, code: questionTooLarge ? "ROLE_PREVIEW_OUTPUT_BUDGET" : "ROLE_PREVIEW_CONTEXT_SPACE",
      message: questionTooLarge
        ? "The output budget cannot fit this preview. Shorten the input or check the model settings."
        : "The accepted conversation no longer fits. Shorten this question or review the context settings.",
      errors: [{ deficit }],
    });
  };
  try {
    return compileTurnPersona(
      userId, { name: draft.name, prompt: draft.prompt, preferences: selected.preferences },
      { messages: [question], contextPreferences }, model,
      parent && { tokens: parent.historyTokens, overflow },
    );
  } catch (error) {
    if (error instanceof ContextWindowRequiredError)
      throw createRouteError({ statusCode: 400, code: "ROLE_PREVIEW_WINDOW_REQUIRED", message: error.message });
    throw error;
  }
}

export async function runPreviewTurn(userId: number, draft: Preview, signal: AbortSignal, runtime: PreviewRuntime,
  identity?: string, parent?: PreviewHead) {
  const selected = selectedTurn(userId, draft, identity);
  const { snapshot, coverage, allocation } = compileTurn(userId, draft, selected, parent);
  selected.binding.outputGuard.trackPreview();
  selected.binding.outputGuard.setPlan(allocation);
  const timeout = AbortSignal.timeout(120_000);
  const stop = AbortSignal.any([signal, timeout]);
  // Recheck at the actual outgoing fetch and before releasing the answer.
  // The SDK can convert a denied send into a failed submission.
  let stale = false;
  const verify = () => {
    stop.throwIfAborted();
    try {
      selectedTurn(userId, draft, selected.identity);
    } catch {
      stale = true;
      throw expiredPreview();
    }
  };
  const { binding, display } = selected;
  try {
    const { head, reply } = await runtime.generate(binding.models, {
      model: binding.model, instructions: renderPersonaSection(snapshot.text), thinkingLevel: display.effort,
    }, draft.question, stop, verify, parent);
    verify();
    return { head, reply: { ...display, ...reply, coverage, contextReceipt: binding.outputGuard.receipt(reply.usage) } };
  } catch (error) {
    // Provider errors can contain the submitted draft. Never echo or log their bodies.
    if (stale) throw expiredPreview();
    if (timeout.aborted) throw createRouteError({
      statusCode: 504, code: "ROLE_PREVIEW_TIMEOUT", message: "Preview timed out.",
    });
    if (signal.aborted) throw createRouteError({
      statusCode: 499, code: "ROLE_PREVIEW_CANCELLED", message: "Preview cancelled.",
    });
    if (error instanceof OutputBudgetError) throw createRouteError({
      statusCode: 400, code: "ROLE_PREVIEW_OUTPUT_BUDGET",
      message: "The output budget cannot fit this preview. Shorten the input or check the model settings.",
    });
    throw createRouteError({
      statusCode: 502, code: "ROLE_PREVIEW_FAILED", message: "The model could not complete this preview.",
    });
  }
}

export async function previewRole(userId: number, draft: Preview, signal: AbortSignal) {
  const runtime = new PreviewRuntime();
  try {
    return (await runPreviewTurn(userId, draft, signal, runtime)).reply;
  } finally {
    await runtime.close();
  }
}
