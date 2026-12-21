import { useState, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_EFFORT_LEVELS } from "@ui-chat-mira/core/agent-effort";
import type { LanguageModelProtocol, LanguageModelEntry as Model, LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import { listPiTemplates, resolveCatalog } from "@/shared/api/languageModels";
import { Button } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import GroupedSearchSelect from "@/shared/ui/GroupedSearchSelect";
import { Select } from "@/shared/ui/Select";
import { message } from "@/shared/ui/Message";

const key = "settings.providers.";
export function parseLimit(value:string) {
  if (!value) return undefined;
  const match = /^([1-9][0-9]*)([km]?)$/i.exec(value.trim());
  if (!match) return NaN;
  const tokens = Number(match[1]) * ({K:1024,M:1048576}[match[2].toUpperCase()] ?? 1);
  return Number.isSafeInteger(tokens) ? tokens : NaN;
}
export const formatLimit = (n?:number) => !n ? "" : n%1048576===0 ? n/1048576+"M" : n%1024===0 ? n/1024+"K" : String(n);

export function useCapabilities(endpoint:string,protocol:LanguageModelProtocol,models:Model[],saved?:LanguageModelProvider) {
  const [result,setResult] = useState<{models:Model[];endpoint:string;protocol:LanguageModelProtocol;values?:LanguageModelProvider["resolved"]}>();
  const initial = saved?.endpoint===endpoint && saved.protocol===protocol && saved.models===models ? saved.resolved : undefined;
  useEffect(() => {
    if (initial || !models.length || !endpoint) return;
    let active = true;
    const timer = setTimeout(() => {
      resolveCatalog({endpoint,protocol,models}).then(values => {
        if (active) setResult({models,endpoint,protocol,values});
      }).catch(() => { if (active) setResult({models,endpoint,protocol}); });
    },120);
    return () => { active=false; clearTimeout(timer); };
  },[endpoint,protocol,models,initial]);
  const current = result?.models===models && result.protocol===protocol && result.endpoint===endpoint ? result : undefined;
  return {values:initial ?? current?.values,failed:!!current && !current.values};
}

export function ModelEditor({ endpoint, protocol, initial, models, onClose, onSave }: { endpoint: string; protocol: LanguageModelProtocol; initial: Model | null; models: Model[]; onClose: () => void; onSave: (model: Model) => void }) {
  const { t } = useTranslation();
  const [model, setModel] = useState<Model>(initial ?? { id: "", name: "" });
  const [templates, setTemplates] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    listPiTemplates().then(data => { if (active) setTemplates(data[protocol]); })
      .catch(() => { if (active) message.error(t(key + "templateError")); });
    return () => { active = false; };
  }, [protocol]);
  const id = model.id.trim();
  const [windowText, setWindow] = useState(String(initial?.contextWindow ?? ""));
  const [outputText, setOutput] = useState(String(initial?.maxTokens ?? ""));
  const discovered = initial?.id === id ? initial.discovered : undefined;
  const preview = useMemo(() => id ? [{id,name:id, discovered, piTemplate:model.piTemplate, reasoning:model.reasoning}] : [],
    [id, discovered, model.piTemplate, model.reasoning]);
  const {values,failed} = useCapabilities(endpoint,protocol,preview);
  const info = values?.[id];
  const vision = model.input ? model.input.length === 2 : info?.vision;
  const reasoning = model.reasoning ?? info?.reasoning;
  const map = model.thinkingLevelMap;
  const levels = map ? AGENT_EFFORT_LEVELS.filter(level => map[level] !== null) : info?.levels ?? [];
  const names = levels.filter(level=>level !== "off").map(level => map?.[level]?.trim());
  const invalidMap = map && (!levels.some(level => level !== "off") || names.some(v => !v || v.length > 64) || new Set(names).size !== names.length);
  const windowSize = parseLimit(windowText);
  const outputSize = parseLimit(outputText);
  const context = windowSize ?? info?.contextWindow;
  const output = outputSize ?? info?.maxTokens;
  const validLimits = !Number.isNaN(windowSize) && !Number.isNaN(outputSize) && (!context || !output || output < context);
  const source = (field: "input"|"reasoning"|"contextWindow"|"maxTokens", manual: boolean) => {
    const origin = manual ? "manual" : info?.sources[field];
    return origin ? t(key + "source_" + origin) : "…";
  };
  const canSave = Boolean(validLimits && !invalidMap && info !== null && id && !models.some(item => item.id === id && item.id !== initial?.id));
  return (
    <div className="space-y-3 rounded-ui-control border border-border bg-surface-secondary p-3">
      <div className="text-xs font-medium text-text-primary">{t(key + (initial ? "editModel" : "addModel"))}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput compact label={t(key + "modelId")} value={model.id} onChange={id => setModel({ ...model, id })} autoFocus />
        <TextInput compact label={t(key + "modelName")} value={model.name} onChange={name => setModel({ ...model, name })} />
        <TextInput compact label={t(key + "contextWindow")} value={windowText} onChange={setWindow}
          placeholder={formatLimit(info?.contextWindow) || t(key + "automatic")} />
        <TextInput compact label={t(key + "maxTokens")} value={outputText} onChange={setOutput}
          placeholder={formatLimit(info?.maxTokens) || t(key + "automatic")} />
        <fieldset className="space-y-2 text-xs">
          <legend>{t(key + "inputTypes")} · {source("input",!!model.input)}</legend>
          <div className="flex gap-5">
            <label className="flex items-center gap-2"><input type="checkbox" checked disabled />{t(key + "text")}</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={!!vision}
              onChange={event => setModel({...model,input:event.target.checked ? ["text","image"] : ["text"]})} />{t(key + "vision")}</label>
          </div>
        </fieldset>
        <Select compact label={t(key + "reasoning")} value={String(model.reasoning ?? "")}
          options={[{value:"", label:info ? t(key + "automatic")+" · "+t(key + (info.reasoning ? "supported" : "unsupported")) : t(key + "automatic")}, {value:"true", label:t(key + "supported")}, {value:"false", label:t(key + "unsupported")}]}
          onChange={value => setModel({...model, reasoning: value ? value === "true" : undefined, thinkingLevelMap:undefined})} />
      </div>
      {info && <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
        <span>{t(key+"contextWindow")} · {source("contextWindow",!!windowText)}</span>
        <span>{t(key+"maxTokens")} · {source("maxTokens",!!outputText)}</span>
        <span>{t(key+"reasoning")} · {source("reasoning",model.reasoning !== undefined)}</span>
        {reasoning && <span>{levels.map(level => t("settings.agentExecution."+level)).join(" / ")}</span>}
      </div>}
      {(failed || info === null) && <p role="alert" className="text-xs text-danger">{t(key+"templateError")}</p>}
      <details className="space-y-2">
        <summary className="cursor-pointer text-xs text-text-secondary">{t(key+"advanced")}</summary>
      <div className="space-y-1">
        <div className="text-xs text-text-secondary">{t(key + "piTemplate")}</div>
        <GroupedSearchSelect ariaLabel={t(key + "piTemplate")} value={model.piTemplate ?? ""}
          selectedLabel={model.piTemplate || t(key + "automatic")} searchPlaceholder={t(key + "searchTemplate")} emptyText={t(key + "noTemplate")}
          groups={[{id:"auto", options:[{value:"", label:t(key + "automatic")}]},
            {id:"pi", options:templates.map(value => ({value, label:value}))}]}
          onChange={value => setModel({...model, piTemplate: value || undefined, thinkingLevelMap:undefined})} />
        <p className="text-xs text-text-tertiary">{t(key + "templateHint")}</p>
      </div>
      {reasoning && info && <div className="space-y-2">
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={!!map}
          onChange={event => setModel({...model, reasoning:true, thinkingLevelMap:event.target.checked ?
            Object.fromEntries(AGENT_EFFORT_LEVELS.map(level => {
              if (!levels.includes(level) || (protocol === "openai-responses" && level === "max")) return [level,null];
              if (level === "off") return [level,undefined];
              return [level,protocol === "openai-responses" ? level : info?.thinkingLevelMap?.[level] ?? level];
            })) : undefined})}/>
          {t(key+"customLevels")}</label>
        {map && <p className="text-xs text-text-tertiary">{t(key+"mapping")}</p>}
        {map && <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">{AGENT_EFFORT_LEVELS.map(level => {
          if (protocol === "openai-responses" && level === "max") return null;
          const enabled = map[level] !== null;
          const update = (value:string|null|undefined) => setModel({...model,thinkingLevelMap:{...map,[level]:value}});
          return <div key={level} className="flex items-center gap-2 text-xs">
            <label className="flex min-w-24 items-center gap-2"><input type="checkbox" checked={enabled}
              onChange={() => update(enabled ? null : level==="off" ? undefined : level)} />{t("settings.agentExecution."+level)}</label>
            {enabled && level !== "off" && <TextInput compact ariaLabel={t(key+"mapping")+" "+level} disabled={protocol==="openai-responses"}
              value={map[level] ?? ""} onChange={update}/>}
          </div>;
        })}</div>}
        {invalidMap && <p role="alert" className="text-xs text-danger">{t(key+"invalidMap")}</p>}
      </div>}
      </details>
      {!validLimits && <p role="alert" className="text-xs text-danger">{t(key + "invalidLimits")}</p>}
      <div className="flex justify-end gap-2">
        <Button size="xs" className="mr-auto" variant="ghost" onClick={() => {
          setModel({id:model.id,name:model.name}); setWindow(""); setOutput("");
        }}>{t(key+"resetCapabilities")}</Button>
        <Button size="xs" variant="ghost" onClick={onClose}>{t("common.actions.cancel")}</Button>
        <Button size="xs" variant="primary" disabled={!canSave} onClick={() => onSave({ id, name: model.name.trim() || id,
          ...(model.input ? {input:model.input} : {}),
          ...(model.reasoning !== undefined ? {reasoning:model.reasoning} : {}),
          ...(map ? {thinkingLevelMap:map} : {}),
          ...(model.piTemplate ? {piTemplate:model.piTemplate} : {}),
          ...(discovered ? { discovered } : {}),
          ...(windowText ? { contextWindow: windowSize } : {}),
          ...(outputText ? { maxTokens: outputSize } : {}),
        })}>{t(key + "confirmDraft")}</Button>
      </div>
    </div>
  );
}
