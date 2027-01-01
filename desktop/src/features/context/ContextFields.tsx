import { useTranslation } from "react-i18next";
import { CONTEXT_SECTIONS, hasPercentageCap, type ContextSection, type ContextSettings } from "@ui-chat-mira/core/context-preferences";
import { TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import type { Draft, SectionDraft } from "./contextDraft";

interface Props {
  settings: ContextSettings;
  thread: boolean;
  draft: Draft;
  change: (draft: Draft) => void;
  errors: Set<ContextSection | "reply">;
  saving: boolean;
}

const grid = "grid grid-cols-2 items-center gap-2 sm:grid-cols-[minmax(8rem,1.3fr)_1fr_1fr_1fr]";

export default function ContextFields({ settings, thread, draft, change, errors, saving }: Props) {
  const { t } = useTranslation();
  const label = (key: string) => t("settings.contextAllocation." + key);
  const { account, model, personaMaxTokens, roleMaxTokens } = settings;
  const automatic = label(thread ? "inherit" : "auto");
  const choices = (keys: string[]) => keys.map(value => ({ value, label: label(value) }));
  const capacity = (field: "contextWindow" | "maxTokens") => {
    if (!model?.[field]) return label("unknown");
    return model[field].toLocaleString() + " tokens · " + t("settings.providers.source_" + model.sources[field]);
  };
  const answerHint = [];
  if (thread && account.preferAnswer !== undefined) answerHint.push(label(account.preferAnswer ? "long" : "balanced"));
  if (thread && account.replyMaxTokens) answerHint.push(account.replyMaxTokens + " tokens");
  const hasDraftRatio = CONTEXT_SECTIONS.some(key => draft.sections[key].unit === "percent");

  function section(key: ContextSection) {
    const mobileLabel = (name: string) => <span className="mb-1 block text-xs text-text-secondary sm:hidden">{label(name)}</span>;
    const { priority, unit, value } = draft.sections[key];
    const inherited = thread ? account[key] : undefined;
    const hints = [
      inherited?.priority && label(inherited.priority),
      inherited?.maxTokens && inherited.maxTokens + " tokens",
      inherited?.percent && inherited.percent + "%",
    ].filter(Boolean);
    const update = (patch: Partial<SectionDraft>) => change({
      ...draft, sections: { ...draft.sections, [key]: { ...draft.sections[key], ...patch } },
    });
    const invalidRatio = unit === "percent" && !model?.contextWindow;
    return (
      <div className={grid + " py-2"} key={key}>
        <div className="min-w-0">
          <span className="font-medium">{label(key)}</span>
          {hints.length > 0 && <p className="text-xs text-text-secondary">{label("account")} · {hints.join(" · ")}</p>}
          {key === "persona" && personaMaxTokens && <p className="text-xs text-text-secondary">{label("defaultPersona")} · {personaMaxTokens} tokens</p>}
        </div>
        {key === "tools" ? <span className="text-xs text-text-secondary">{label("combined")}</span> : <div className="min-w-0">
          {mobileLabel("priority")}
          <Select compact ariaLabel={label(key) + " " + label("priority")} value={priority} disabled={saving}
            options={[{ value: "auto", label: automatic }, ...choices(["high", "normal", "low"])]}
            onChange={next => update({ priority: next as SectionDraft["priority"] })} />
        </div>}
        <div className="min-w-0">
          {mobileLabel("unit")}
          <Select compact ariaLabel={label(key) + " " + label("unit")} value={unit} disabled={saving}
            options={[{ value: "auto", label: automatic }, ...choices(model?.contextWindow || invalidRatio ? ["maxTokens", "percent"] : ["maxTokens"])]}
            onChange={next => update({ unit: next as SectionDraft["unit"], value: "" })} />
        </div>
        {unit !== "auto" && (
          <div className="min-w-0">
            {mobileLabel("maximum")}
            <TextInput compact ariaLabel={label(key) + " " + label("maximum")} value={value} disabled={saving || invalidRatio}
              placeholder={unit === "percent" ? "1–100" : "tokens"}
              onChange={next => update({ value: next })}
              error={errors.has(key) && !invalidRatio ? label(unit === "percent" ? "percentError" : "invalid") : undefined} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p className="break-words font-medium">
          {model ? [label(model.scope === "thread" ? "threadModel" : "accountModel"), model.provider, model.name].join(" · ") : label("unconfigured")}
        </p>
        <p className="flex flex-wrap gap-x-4 text-xs leading-5 text-text-secondary">
          <span>{label("window")} · {capacity("contextWindow")}</span>
          <span>{label("output")} · {capacity("maxTokens")}</span>
        </p>
        <p className="text-xs leading-5 text-text-secondary">{label(thread ? "threadScope" : "accountScope")} {label("next")}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select compact label={label("prefer")} value={draft.answer} disabled={saving}
          options={[{ value: "auto", label: automatic }, { value: "normal", label: label("balanced") }, { value: "long", label: label("long") }]}
          onChange={answer => change({ ...draft, answer })} />
        <TextInput compact label={label("reply")} placeholder={automatic} value={draft.reply} disabled={saving}
          error={errors.has("reply") ? label("invalid") : undefined} onChange={reply => change({ ...draft, reply })} />
        {answerHint.length > 0 && <span className="text-xs text-text-secondary">{label("account")} · {answerHint.join(" · ")}</span>}
        {roleMaxTokens && <span className="text-xs text-text-secondary">{label("role")} · {roleMaxTokens} tokens</span>}
      </div>
      <fieldset className="min-w-0 border-t border-border">
        <legend className="pr-2 font-medium">{label("advanced")}</legend>
        <p className="my-2 text-xs leading-5 text-text-secondary">{label(model?.contextWindow ? "denominator" : "noWindow")}</p>
        {!model?.contextWindow && hasDraftRatio && <p role="alert" className="text-xs text-danger">{label("clearPercent")}</p>}
        {!model?.contextWindow && thread && hasPercentageCap(account) && <p role="alert" className="text-xs text-danger">{label("clearAccountPercent")}</p>}
        <div className={grid + " hidden text-xs text-text-secondary sm:grid"}>
          <span /><span>{label("priority")}</span><span>{label("unit")}</span><span>{label("maximum")}</span>
        </div>
        <div className="divide-y divide-border">{CONTEXT_SECTIONS.map(section)}</div>
        <p className="text-xs leading-5 text-text-secondary">{label("toolLimit")}</p>
      </fieldset>
    </div>
  );
}
