import { useEffect, useState } from "react";
import { useChatPersona, samePersona } from "@/features/chat/components/useChatPersona";
import { useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { getThreadRunStatus } from "@/shared/uchat/core";
import { getPersonaSelection, updatePersonaSelection, type PersonaSelection } from "@/shared/api/personaSelection";
import type { RoleSummary } from "@/shared/api/roles";
import { Button } from "@/shared/ui/Button";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

// Settings shares the live chat runtime. Applying a version must not reload
// the transcript or interrupt a pending tool/approval.
export default function RolePlacement({ role }: { role: RoleSummary }) {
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

  const choice = { roleId: role.id, revisionId: role.revisionId, name: role.name, avatarId: role.avatarId };
  const isDefault = defaults && samePersona(defaults, choice);
  const applied = here.current && samePersona(here.current, choice);

  async function makeDefault() {
    if (!defaults || saving) return;
    setSaving(true);
    try {
      setDefaults(await updatePersonaSelection(null, defaults.generation, choice));
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button variant="ghost" size="sm" disabled={!defaults || isDefault || saving || error} onClick={makeDefault}>
        {t(isDefault ? "versions.default" : "versions.useDefault")}
      </Button>
      <Button variant="ghost" size="sm" disabled={!threadId || !here.current || applied || here.reading || here.busy || here.error}
        title={!threadId ? t("versions.none") : undefined} onClick={() => void here.choose(choice)}>
        {t(applied ? "versions.applied" : "versions.useHere")}
      </Button>
      {(error || here.error) && <Button size="sm" variant="ghost" onClick={() => {
        if (error) refresh(value => value + 1);
        if (here.error) here.retry();
      }}>{t("versions.retryChat")}</Button>}
      {pending && <span className="w-full text-xs text-text-secondary">{t("versions.next")}</span>}
    </>
  );
}
