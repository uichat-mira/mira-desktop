import { useEffect, useState } from "react";
import { useChatPersona, samePersona } from "@/features/chat/components/useChatPersona";
import { useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { getThreadRunStatus } from "@/shared/uchat/core";
import { getPersonaSelection, updatePersonaSelection, type PersonaChoice, type PersonaSelection } from "@/shared/api/personaSelection";
import { versionName } from "../utils";
import type { RoleHistory, RoleSummary } from "@/shared/api/roles";
import { Button } from "@/shared/ui/Button";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

// Settings shares the live chat runtime. Applying a version must not reload
// the transcript or interrupt a pending tool/approval.
type PlacementProps =
  | { role: RoleSummary; history: RoleHistory; installed?: never; onUseBuiltin?: never }
  | { role?: never; history?: RoleHistory; installed?: PersonaChoice; onUseBuiltin: (apply: (choice: PersonaChoice) => Promise<void>) => Promise<void> };

export default function RolePlacement({ role, history, installed, onUseBuiltin }: PlacementProps) {
  const t = useRoleTranslation();
  const threadId = useChatRuntimeSelector(state => {
    const thread = state.threads.find(item => item.id === state.activeThreadId);
    return !thread || thread.metadata?.temporary || thread.metadata?.knowledgeBaseId ? null : thread.id;
  });
  const pending = useChatRuntimeSelector(state => {
    if (!threadId) return false;
    if (getThreadRunStatus(state, threadId).type === "running") return true;
    const replies = state.threads.find(item => item.id === threadId)?.messages;
    const agent = replies?.slice().reverse().find(m => m.role === "assistant")?.metadata?.agent;
    return !!agent && typeof agent === "object" && "status" in agent && agent.status === "waiting_approval";
  });
  const here = useChatPersona(threadId, !!threadId);
  const [defaults, setDefaults] = useState<PersonaSelection>();
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retry, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    setError(false);
    setDefaults(undefined);
    getPersonaSelection(null).then(value => {
      if (live) setDefaults(value);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [retry]);

  const choice = role ? { roleId: role.id, revisionId: role.revisionId, name: role.name, avatarId: role.avatarId } : installed;
  const isDefault = choice && defaults && samePersona(defaults, choice);
  const applied = choice && here.current && samePersona(here.current, choice);

  function describe(value: PersonaSelection | undefined, failed: boolean) {
    if (failed) return "—";
    if (!value) return t("versions.loading");
    if (!value.roleId) return "Mira";
    const version = history && value.roleId === history.personaId && value.revisionId && versionName(history, value.revisionId);
    return [value.name, version].filter(Boolean).join(" · ");
  }

  function apply(action: (target: PersonaChoice) => Promise<void>) {
    if (onUseBuiltin) return onUseBuiltin(action);
    if (choice) return action(choice);
  }

  async function makeDefault(target: PersonaChoice) {
    if (!defaults || saving) return;
    setSaving(true);
    try {
      setDefaults(await updatePersonaSelection(null, defaults.generation, target));
    } catch (reason) {
      setError(true);
      if (onUseBuiltin) throw reason;
    } finally {
      setSaving(false);
    }
  }

  const newChats = `${t("versions.newChats")} · ${describe(defaults, error)}`;
  const thisChat = `${t("versions.thisChat")} · ${threadId ? describe(here.current, here.error) : t("versions.noSelection")}`;

  return (
    <>
      <div className="grid min-w-0 flex-[1_1_246px] group-data-[compact=true]/studio:basis-0 grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-text-secondary">
        <span role="status" title={newChats} className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">
          {newChats}
        </span>
        <span role="status" title={thisChat} className="line-clamp-2 min-w-0 [overflow-wrap:anywhere]">
          {thisChat}
        </span>
        <Button variant="link" size="sm" className="min-h-6 justify-self-start !whitespace-normal text-left"
          disabled={!defaults || isDefault || saving || error} onClick={() => void apply(makeDefault)}>
          {t(isDefault ? "versions.default" : "versions.useDefault")}
        </Button>
        <Button variant="link" size="sm" className="min-h-6 justify-self-start !whitespace-normal text-left"
          disabled={!threadId || !here.current || applied || here.reading || here.busy || here.error}
          title={!threadId ? t("versions.none") : undefined} onClick={() => void apply(here.choose)}>
          {t(applied ? "versions.applied" : "versions.useHere")}
        </Button>
      </div>
      {(error || here.error) && <Button size="sm" variant="ghost" className="order-last w-full" onClick={() => {
        if (error) refresh(value => value + 1);
        if (here.error) here.retry();
      }}>{t("versions.retryChat")}</Button>}
      {pending && <span className="order-last w-full text-xs text-text-secondary">{t("versions.next")}</span>}
    </>
  );
}
