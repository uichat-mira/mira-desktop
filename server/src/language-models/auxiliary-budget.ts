import { normalizeContext, type Context, type Api, type Model } from "pi-ai-durable";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import { measureProjection } from "./context-receipt";
import { allowanceAtInput, minimumReplyRoom, planInputRoom } from "./input-room";
import { OutputBudgetError, type OutputDecision } from "./output-budget";

// Output intentions, never provider metadata. A structured answer needs room
// for a positive decision as well as the shorter empty result.
export const auxiliaryTasks = {
  title: { tokens: 2048 },
  summary: { tokens: 4096 },
  task: { tokens: 4096 },
  probe: { tokens: 2048, shape: "OK" },
  capability: { tokens: 64, shape: "NONE" },
  preference: { tokens: 256, shape: "SAVE" },
  evidence: { tokens: 512, shape: '{"ids":[0,1,2,3]}' },
  consolidation: { tokens: 4096, shape: '{"patches":[{"operation":"create","kind":"preference","content":"...","confidence":0.95,"reason":"..."}]}' },
};

export type AuxiliaryTask = keyof typeof auxiliaryTasks;
export function responseRoom(task?: AuxiliaryTask) {
  const spec = task && auxiliaryTasks[task];
  return spec && "shape" in spec ? estimateTextTokens(spec.shape) : 1;
}

export type AuxiliaryDecision = OutputDecision & {
  task?: AuxiliaryTask;
  defaultTokens?: number;
  modelMaxTokens?: number;
  override?: number;
  omitted: number;
};

export type InputUnits = {
  count: number;
  // Rebuild the last user message from intact units in source order.
  render: (count: number) => string;
};

export function fitAuxiliaryInput(model: Model<Api>, context: Context, units?: InputUnits) {
  // Hard ceilings need not be reserved in full. Accept the same useful
  // contraction as the wire guard, including for short classification calls.
  const minimum = minimumReplyRoom(model.maxTokens);
  const estimated = model.contextWindow ? undefined : planInputRoom(model).inputTokens;
  const fits = (candidate: Context) => {
    const { input } = measureProjection(normalizeContext(candidate), {});
    if (estimated !== undefined) return input <= estimated;
    return input + minimum <= model.contextWindow &&
      allowanceAtInput(model, input, model.maxTokens) >= minimum;
  };
  if (fits(context)) return { context, omitted: 0 };
  const last = context.messages.at(-1);
  if (!units || last?.role !== "user") throw new OutputBudgetError();

  const candidate = (count: number): Context => ({
    ...context,
    messages: [...context.messages.slice(0, -1), { ...last, content: units.render(count) }],
  });
  let low = 0, high = units.count - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(candidate(mid))) low = mid;
    else high = mid - 1;
  }
  if (!low) throw new OutputBudgetError();
  return { context: candidate(low), omitted: units.count - low };
}
