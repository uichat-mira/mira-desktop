import { createContext, useContext, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { AGENT_EXECUTION_SETTINGS_UPDATED, agentExecutionStrengths, getAgentExecutionSettings, isAgentExecutionStrength, type AgentExecutionStrength } from "@/shared/api/agentExecution";

type Control = { enabled: boolean; disabled: boolean; value: AgentExecutionStrength | null; modelName?: string; onSelect: (value: AgentExecutionStrength | null) => void };
export const AgentExecutionComposerContext = createContext<Control | null>(null);

export function AgentExecutionComposerControl() {
  const control = useContext(AgentExecutionComposerContext);
  const { t } = useTranslation();
  const [defaultStrength, setDefaultStrength] = useState<AgentExecutionStrength | null>(null);
  useEffect(() => {
    if (!control?.enabled) return;
    let disposed = false;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const result = await getAgentExecutionSettings();
        if (!isAgentExecutionStrength(result.strength)) throw Error("Invalid strength response");
        if (!disposed && current === revision) setDefaultStrength(result.strength);
      } catch { if (!disposed && current === revision) setDefaultStrength(null); }
    };
    const refresh = () => { setDefaultStrength(null); void load(); };
    void load();
    window.addEventListener(AGENT_EXECUTION_SETTINGS_UPDATED, refresh);
    return () => { disposed = true; window.removeEventListener(AGENT_EXECUTION_SETTINGS_UPDATED, refresh); };
  }, [control?.enabled]);
  if (!control?.enabled) return null;
  const effective = control.value ?? defaultStrength;
  const label = effective ? t("settings.agentExecution."+effective) : t("settings.agentExecution.inherit");
  const strengthTitle = t("settings.agentExecution.threadStrength");
  const modelTitle = t("settings.model.config.llm.title");
  return <DropdownMenu side="top" align="end" trigger={<button type="button" disabled={control.disabled}
    className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-ui-control px-2 text-xs text-text-secondary hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-50"
    aria-label={strengthTitle} title={[control.modelName, strengthTitle + " · " + label].filter(Boolean).join(" · ")}>
    {control.modelName && <span className="max-w-[12rem] truncate text-text-primary">{control.modelName}</span>}
    <span className="shrink-0">{label}{!control.value && effective ? " · "+t("settings.agentExecution.inherit") : ""}</span>
    <ChevronDown className="h-3 w-3 shrink-0" />
  </button>} items={[
    ...(control.modelName ? [{id:"current-model",label:modelTitle,trailingText:control.modelName,disabled:true}] : []),
    {id:"strength",label:strengthTitle+" · "+label,children:[
      {id:"inherit",label:t("settings.agentExecution.inherit")+(defaultStrength ? " · "+t("settings.agentExecution."+defaultStrength) : ""),checked:control.value===null},
      ...agentExecutionStrengths.map(id=>({id,label:t("settings.agentExecution."+id),checked:control.value===id})),
    ]},
  ]} onSelect={item=>{ if(item.id==="inherit")control.onSelect(null);else if(isAgentExecutionStrength(item.id))control.onSelect(item.id); }} />;
}
