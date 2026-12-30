import { DEFAULT_COMPACTION_POLICY, type CompactionSettings, type ModelRef } from "@earendil-works/pi-durable";
import type { Models } from "pi-ai-durable";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import { planInputRoom } from "@/language-models/input-room";

type Capacity = Parameters<typeof planInputRoom>[0];
type Hints = { recentTokens?: number; growthTokens?: number; preferAnswer?: boolean };
type Binding = { models: Pick<Models, "getModel">; model: ModelRef; childModel?: ModelRef };

const modelKey = (ref: ModelRef) => ref.provider + "/" + ref.modelId;

// Pi owns cut selection, scheduling, overflow recovery and summary generation.
// Its threshold already includes the adapter margin through planInputRoom.
function thresholds(source: Capacity, hints: Hints) {
  const { inputTokens, answerTokens } = planInputRoom(source, hints.preferAnswer);
  const reserveTokens = source.contextWindow - inputTokens;
  const recent = hints.recentTokens ?? 0;
  const growth = hints.growthTokens ?? 0;
  // Keep Pi's ordinary tail when it fits. A recently observed full exchange
  // may need more, but the cut must still have a prefix to summarize.
  const tail = Math.min(DEFAULT_COMPACTION_POLICY.keepRecentTokens, Math.floor(inputTokens / 2));
  const desired = recent > 0 ? recent + growth : tail;
  const keepRecentTokens = Math.min(Math.max(0, inputTokens - 1), Math.max(tail, desired));
  // A short prompt alone cannot predict a tool round. Use the native lead
  // where it fits, otherwise allow one whole exchange before blocking.
  const gap = inputTokens - keepRecentTokens;
  const observed = Math.max(recent, growth + answerTokens);
  const native = DEFAULT_COMPACTION_POLICY.backgroundTokens;
  const advance = native < gap ? Math.max(native, observed) : observed;
  const backgroundTokens = advance < gap ? advance : 0;
  return { reserveTokens, keepRecentTokens, backgroundTokens };
}

export function durableCompaction(binding: Binding, enabled: boolean, hints: Hints = {}): CompactionSettings {
  const { models, model, childModel } = binding;
  const main = models.getModel(model.provider, model.modelId);
  // Pi gives model overrides precedence over per-conversation manual
  // settings. Use the harness defaults for Main to preserve those settings.
  const settings: CompactionSettings = main?.contextWindow ? { enabled, ...thresholds(main, hints) } : { enabled };
  if (!childModel || modelKey(childModel) === modelKey(model)) return settings;
  const source = models.getModel(childModel.provider, childModel.modelId);
  // No host estimate or Main thresholds for children with unknown windows.
  const { reserveTokens, keepRecentTokens, backgroundTokens } = DEFAULT_COMPACTION_POLICY;
  const policy = source?.contextWindow ? thresholds(source, {}) : { reserveTokens, keepRecentTokens, backgroundTokens };
  return { ...settings, modelOverrides: { [modelKey(childModel)]: policy } };
}

// Owned tasks may use the same ModelRef as Main. Override only the numbers
// for this conversation, leaving the run's frozen on/off switch in force.
export function childCompaction(ref: ModelRef, source: Capacity | undefined, task: string, preferAnswer = false): CompactionSettings | undefined {
  if (!source?.contextWindow) return undefined;
  const policy = thresholds(source, { growthTokens: estimateTextTokens(task), preferAnswer });
  return { modelOverrides: { [modelKey(ref)]: policy } };
}
