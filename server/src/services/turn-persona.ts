import { planPersonaWindow, type ConfiguredContextInput, type ConfiguredContextModel } from "@/agent/configured-context-window";
import { compilePersona, PersonaBudgetError, type PersonaSource } from "@/agent/persona-expression";
import { readPersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { createRouteError } from "@/utils/route-errors";

// Resolve once per new turn. A resumed run uses the snapshot it already owns.
// General instructions without a selected speaker have no persona preference.
export function compileTurnPersona(
  userId: number, source: PersonaSource, context: ConfiguredContextInput,
  model: ConfiguredContextModel, acceptedHistory?: { tokens: number; overflow: () => Error },
) {
  const limit = source.name ? readPersonaBudgetLimit(userId) : null;
  const { available, ceiling } = planPersonaWindow(context, model, { limit, historyTokens: acceptedHistory?.tokens });
  try {
    return compilePersona(source, available, ceiling);
  } catch (error) {
    if (!(error instanceof PersonaBudgetError)) throw error;
    if (acceptedHistory && (limit === null || ceiling < limit)) throw acceptedHistory.overflow();
    throw createRouteError({
      statusCode: 400, code: "PERSONA_BUDGET_EXCEEDED",
      message: limit !== null && ceiling === limit
        ? "人格上限不足以容纳必要设定。请在「设置 → 人格 → 人格预算」中调高上限或恢复自动。"
        : "当前模型可用空间不足以容纳必要设定。请缩短内容或切换模型。",
    });
  }
}
