import { resolveModelEffort } from "@ui-chat-mira/core/agent-effort";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { personaBudget } from "@/agent/configured-context-window";
import { compilePersona, renderPersonaSection, type PersonaSource } from "@/agent/persona-expression";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { roleRepository } from "@/db/repositories/role.repository";
import { readRoleGrant } from "@/db/role-lifecycle";
import { resolveMainModel } from "@/language-models/main-model";
import { badRequest, createRouteError, notFound } from "@/utils/route-errors";
import { getContextBudgetPolicy } from "./context-budget";
import { rolePreferencesService } from "./role-preferences.service";
import { PreviewRuntime, type PreviewHead } from "./role-preview-runtime";
import { expiredPreview, previewLimit } from "./role-preview-sessions";

type Draft = Pick<PersonaSource, "name" | "prompt"> & { preferencesRoleId?: string; revisionId?: string };
type Preview = Draft & { question: string };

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

function select(userId: number, { name, prompt, preferencesRoleId, revisionId }: Draft) {
  const { binding, display } = resolvePreview(userId);
  const preferences = preferencesRoleId ? rolePreferencesService.get(preferencesRoleId, userId) : undefined;
  const grant = preferencesRoleId ? readRoleGrant(userId, preferencesRoleId) : undefined;
  if (preferences === null || grant === null) throw notFound("Persona preferences not found");
  const current = preferencesRoleId ? roleRepository.findById(preferencesRoleId, userId)?.revisionId : undefined;
  const identity = createInvocationInputHash({
    name, prompt, revisionId, current, grant, preferencesRoleId, preferenceRevision: preferences?.revision,
    model: binding.model, effort: display.effort,
  });
  return { binding, display, preferences, identity };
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

function compileTurn(draft: Preview, selected: ReturnType<typeof select>, parent?: PreviewHead) {
  const { sourceModel } = selected.binding;
  const messages = [{ role: "user" as const, content: draft.question }];
  const model = { ...sourceModel };
  if (parent) {
    const policy = getContextBudgetPolicy({ name: "plain-chat", model: model.id, params: { maxTokens: model.maxTokens } });
    if (parent.historyTokens > policy.historyMaxTokens) throw previewLimit();
    model.contextWindow = (model.contextWindow || policy.modelContextTokens) - parent.historyTokens;
    model.maxTokens = policy.reservedOutputTokens;
    if (model.contextWindow <= model.maxTokens) throw previewLimit();
  }
  const budget = personaBudget({ messages }, model);
  try {
    return compilePersona({ name: draft.name, prompt: draft.prompt, preferences: selected.preferences }, budget);
  } catch {
    if (parent) throw previewLimit();
    throw badRequest("当前模型窗口无法容纳人格设定和本次问题，请缩短内容或切换模型。");
  }
}

export async function runPreviewTurn(userId: number, draft: Preview, signal: AbortSignal, runtime: PreviewRuntime,
  identity?: string, parent?: PreviewHead) {
  const selected = selectedTurn(userId, draft, identity);
  const { snapshot, coverage } = compileTurn(draft, selected, parent);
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
    return { head, reply: { ...display, ...reply, coverage } };
  } catch {
    // Provider errors can contain the submitted draft. Never echo or log their bodies.
    if (stale) throw expiredPreview();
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

export async function previewRole(userId: number, draft: Preview, signal: AbortSignal) {
  const runtime = new PreviewRuntime();
  try {
    return (await runPreviewTurn(userId, draft, signal, runtime)).reply;
  } finally {
    await runtime.close();
  }
}
