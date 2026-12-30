import { planPersonaWindow, type ConfiguredContextInput, type ConfiguredContextModel } from "@/agent/configured-context-window";
import { compilePersona, personaDemand, PersonaBudgetError, type PersonaSource } from "@/agent/persona-expression";
import { readPersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { createRouteError } from "@/utils/route-errors";

// Resolve once per new turn. A resumed run uses the snapshot it already owns.
// General instructions without a selected speaker have no persona preference.
export function compileTurnPersona(
  userId: number, source: PersonaSource, context: ConfiguredContextInput,
  model: ConfiguredContextModel, acceptedHistory?: { tokens: number; overflow: (deficit: number) => Error },
) {
  const limit = source.name ? readPersonaBudgetLimit(userId) : null;
  const demand = personaDemand(source);
  const { available, ceiling, deficit, allocation, sectionLimited } = planPersonaWindow(context, model, {
    ...demand, limit, historyTokens: acceptedHistory?.tokens,
  });
  try {
    const compiled = compilePersona(source, available, ceiling);
    const persona = compiled.coverage.estimatedTokens;
    const omitted = Math.max(0, demand.demand - persona);
    return {
      snapshot: { ...compiled.snapshot, allocation: { minimum: Math.min(persona, demand.minimum), omitted } },
      coverage: compiled.coverage,
      allocation: { ...allocation, persona, omitted: allocation.omitted + omitted },
    };
  } catch (error) {
    if (!(error instanceof PersonaBudgetError)) throw error;
    const shortage = deficit ? "还差 " + deficit + " 个估算 token。" : "";
    const capped = limit !== null && (ceiling === limit || limit < demand.minimum);
    if (sectionLimited) throw createRouteError({
      statusCode: 400, code: "PERSONA_BUDGET_EXCEEDED",
      errors: [{ deficit, source: "context" }],
      message: shortage + "请在「上下文分配」中调高人格上限，或恢复自动。",
    });
    if (acceptedHistory && !capped) throw acceptedHistory.overflow(deficit);
    throw createRouteError({
      statusCode: 400, code: "PERSONA_BUDGET_EXCEEDED",
      ...(deficit > 0 && { errors: [{ deficit }] }),
      message: shortage + (capped
        ? "人格上限不足以容纳必要设定。请在「设置 → 人格 → 人格预算」中调高上限或恢复自动。"
        : "当前模型可用空间不足以容纳必要设定。请缩短内容或切换模型。"),
    });
  }
}
