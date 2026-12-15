import { resolveModelEffort, type ModelEffort } from "@ui-chat-mira/core/agent-effort";
import { TOOL_APPROVAL_THRESHOLDS, isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { AGENT_APPROVAL_SETTINGS_UPDATED, getAgentApprovalSettings } from "@/shared/api/agentExecution";
import { createContext, useContext, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { AGENT_EXECUTION_SETTINGS_UPDATED, getAgentExecutionSettings, isAgentExecutionStrength, type AgentExecutionStrength } from "@/shared/api/agentExecution";

type Control = { enabled: boolean; disabled: boolean; value: AgentExecutionStrength | null; modelName?: string; modelKey?:string; approvalValue: ToolApprovalThreshold | null; onApprovalSelect: (value: ToolApprovalThreshold | null) => void; onSelect: (value: AgentExecutionStrength | null) => void };
export const AgentExecutionComposerContext = createContext<Control | null>(null);

export function AgentExecutionComposerControl() {
  const control = useContext(AgentExecutionComposerContext);
  const { t } = useTranslation();
  const [effortSettings, setEffortSettings] = useState<{modelKey?:string;strength:AgentExecutionStrength|null;effort:ModelEffort}|null>(null);
  const settings=effortSettings?.modelKey===control?.modelKey?effortSettings:null;
  const [defaultApproval, setDefaultApproval] = useState<ToolApprovalThreshold | null>(null);
  useEffect(() => {
    if (!control?.enabled) return;
    let disposed = false;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const result = await getAgentExecutionSettings();
        if ((result.strength!==null&&!isAgentExecutionStrength(result.strength))||
            !Array.isArray(result.effort?.levels)||!result.effort.levels.every(isAgentExecutionStrength)||!isAgentExecutionStrength(result.effort.defaultLevel))
          throw Error("Invalid effort response");
        if (!disposed && current === revision) setEffortSettings({modelKey:control?.modelKey,strength:result.strength,effort:result.effort});
      } catch { if (!disposed && current === revision) setEffortSettings(null); }
    };
    const refresh = () => { setEffortSettings(null); void load(); };
    void load();
    window.addEventListener(AGENT_EXECUTION_SETTINGS_UPDATED, refresh);
    window.addEventListener("role-model-config-changed",refresh);
    return () => { disposed = true; window.removeEventListener(AGENT_EXECUTION_SETTINGS_UPDATED, refresh);window.removeEventListener("role-model-config-changed",refresh); };
  }, [control?.enabled,control?.modelKey]);
  useEffect(() => {
    if (!control?.enabled) return;
    let disposed = false;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const result = await getAgentApprovalSettings();
        if (!isToolApprovalThreshold(result.threshold)) throw Error("Invalid approval threshold");
        if (!disposed && current === revision) setDefaultApproval(result.threshold);
      } catch { if (!disposed && current === revision) setDefaultApproval(null); }
    };
    const refresh = () => { setDefaultApproval(null); void load(); };
    void load();
    window.addEventListener(AGENT_APPROVAL_SETTINGS_UPDATED, refresh);
    return () => { disposed = true; window.removeEventListener(AGENT_APPROVAL_SETTINGS_UPDATED, refresh); };
  }, [control?.enabled]);
  if (!control?.enabled) return null;
  const levels=settings?.effort.levels??[];
  const showEffort=levels.length>1&&!!settings;
  const defaultStrength=settings?resolveModelEffort(settings.effort,null,settings.strength):null;
  const effective=settings?resolveModelEffort(settings.effort,control.value,settings.strength):null;
  const explicit=control.value!==null&&levels.includes(control.value);
  const label=effective?t("settings.agentExecution."+effective):t("settings.agentExecution.inherit");
  const approval = control.approvalValue ?? defaultApproval;
  const approvalLabel = approval ? t("settings.agentApproval."+approval) : t("settings.agentExecution.inherit");
  const strengthTitle = t("settings.agentExecution.threadStrength");
  const modelTitle = t("settings.model.config.llm.title");
  return <DropdownMenu side="top" align="end" trigger={<button type="button" disabled={control.disabled}
    className="inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-ui-control px-2 text-xs text-text-secondary hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-50"
    aria-label={showEffort?strengthTitle:t("settings.navigation.agent")} title={[control.modelName,showEffort?strengthTitle+" · "+label:undefined].filter(Boolean).join(" · ")}>
    {control.modelName && <span className="max-w-[12rem] truncate text-text-primary">{control.modelName}</span>}
    {showEffort&&<span className="shrink-0">{label}{!explicit&&effective?" · "+t("settings.agentExecution.inherit"):""}</span>}
    <ChevronDown className="h-3 w-3 shrink-0" />
  </button>} items={[
    ...(control.modelName ? [{id:"current-model",label:modelTitle,trailingText:control.modelName,disabled:true}] : []),
    ...(showEffort?[{id:"strength",label:strengthTitle+" · "+label,children:[
      {id:"inherit",label:t("settings.agentExecution.inherit")+(defaultStrength ? " · "+t("settings.agentExecution."+defaultStrength) : ""),checked:!explicit},
      ...levels.map(id=>({id,label:t("settings.agentExecution."+id),checked:control.value===id})),
    ]}]:[]),
    {id:"approval",label:t("settings.agentApproval.title")+" · "+approvalLabel,children:[
      {id:"approval-inherit",label:t("settings.agentExecution.inherit")+(defaultApproval ? " · "+t("settings.agentApproval."+defaultApproval) : ""),checked:control.approvalValue===null},
      ...TOOL_APPROVAL_THRESHOLDS.map(level=>({id:"approval-"+level,label:t("settings.agentApproval."+level),checked:control.approvalValue===level})),
    ]},
  ]} onSelect={item=>{
    if(item.id==="inherit")control.onSelect(null);
    else if(isAgentExecutionStrength(item.id)&&levels.includes(item.id))control.onSelect(item.id);
    else if(item.id==="approval-inherit")control.onApprovalSelect(null);
    else if(item.id.startsWith("approval-")) {
      const level=item.id.slice("approval-".length);
      if(isToolApprovalThreshold(level))control.onApprovalSelect(level);
    }
  }} />;
}
