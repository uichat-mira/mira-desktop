import { TOOL_APPROVAL_THRESHOLDS, isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { AGENT_APPROVAL_SETTINGS_UPDATED, getAgentApprovalSettings } from "@/shared/api/agentExecution";
import { createContext, useContext, useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { AGENT_EXECUTION_SETTINGS_UPDATED, agentExecutionStrengths, getAgentExecutionSettings, isAgentExecutionStrength, type AgentExecutionStrength } from "@/shared/api/agentExecution";

type Control = { enabled: boolean; disabled: boolean; value: AgentExecutionStrength | null; modelName?: string; approvalValue: ToolApprovalThreshold | null; onApprovalSelect: (value: ToolApprovalThreshold | null) => void; onSelect: (value: AgentExecutionStrength | null) => void };
export const AgentExecutionComposerContext = createContext<Control | null>(null);

export function AgentExecutionComposerControl() {
  const control = useContext(AgentExecutionComposerContext);
  const { t } = useTranslation();
  const [defaultStrength, setDefaultStrength] = useState<AgentExecutionStrength | null>(null);
  const [defaultApproval, setDefaultApproval] = useState<ToolApprovalThreshold | null>(null);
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
  const effective = control.value ?? defaultStrength;
  const label = effective ? t("settings.agentExecution."+effective) : t("settings.agentExecution.inherit");
  const approval = control.approvalValue ?? defaultApproval;
  const approvalLabel = approval ? t("settings.agentApproval."+approval) : t("settings.agentExecution.inherit");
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
    {id:"approval",label:t("settings.agentApproval.title")+" · "+approvalLabel,children:[
      {id:"approval-inherit",label:t("settings.agentExecution.inherit")+(defaultApproval ? " · "+t("settings.agentApproval."+defaultApproval) : ""),checked:control.approvalValue===null},
      ...TOOL_APPROVAL_THRESHOLDS.map(level=>({id:"approval-"+level,label:t("settings.agentApproval."+level),checked:control.approvalValue===level})),
    ]},
  ]} onSelect={item=>{
    if(item.id==="inherit")control.onSelect(null);
    else if(isAgentExecutionStrength(item.id))control.onSelect(item.id);
    else if(item.id==="approval-inherit")control.onApprovalSelect(null);
    else if(item.id.startsWith("approval-")) {
      const level=item.id.slice("approval-".length);
      if(isToolApprovalThreshold(level))control.onApprovalSelect(level);
    }
  }} />;
}
