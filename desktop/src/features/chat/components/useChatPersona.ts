import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getPersonaSelection, updatePersonaSelection, type PersonaChoice, type PersonaSelection,
} from "@/shared/api/personaSelection";
import { listRoles } from "@/shared/api/roles";
import { message } from "@/shared/ui";
import { useChatRuntime, useChatThreadDraftState } from "../core/runtime";

export const basePersona: PersonaChoice = { roleId: null, revisionId: null, name: null, avatarId: null };
export const samePersona = (a: PersonaChoice, b: PersonaChoice) =>
  a.roleId === b.roleId && a.revisionId === b.revisionId;
export function personaTaskHint(
  t: ReturnType<typeof useTranslation>["t"], actor: PersonaChoice | undefined, next: PersonaChoice,
) {
  const name = actor ? actor.name ?? "Mira" : t("chat.thread.roles.original");
  if (actor && samePersona(actor, next)) return t("chat.thread.roles.taskPinned", { actor: name });
  if (actor?.roleId && actor.roleId === next.roleId && actor.name === next.name) {
    return t("chat.thread.roles.versionPending", { actor: name });
  }
  return t("chat.thread.roles.inFlight", { actor: name, name: next.name ?? "Mira" });
}

export const loadChoices = () => listRoles({ status: "active", sortBy: "updatedAt", sortOrder: "desc" });

export function useChatPersona(threadId: string | null, enabled: boolean) {
  const { t } = useTranslation();
  const runtime = useChatRuntime();
  const { draftPersona, draftRoleId, setDraftRoleId } = useChatThreadDraftState();
  const [snapshot, setSnapshot] = useState<{ target: string | null; value: PersonaSelection }>();
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  const [picker, setPicker] = useState<string | null>();
  const [pending, setPending] = useState<string | null>();
  const [refresh, setRefresh] = useState(0);
  const latest = useRef(0);
  const target = useRef(threadId);
  target.current = threadId;
  const open = enabled && picker === threadId;
  const current = enabled && snapshot?.target === threadId ? snapshot.value : undefined;
  const selected = !threadId && draftPersona ? draftPersona : current;
  const busy = pending === threadId;

  useEffect(() => setPicker(undefined), [threadId, enabled]);

  useEffect(() => {
    const load = ++latest.current;
    setError(false);
    if (!enabled) return;
    setReading(true);
    getPersonaSelection(threadId).then(value => {
      if (load === latest.current) setSnapshot({ target: threadId, value });
    }).catch(() => {
      if (load === latest.current) setError(true);
    }).finally(() => {
      if (load === latest.current) setReading(false);
    });
    return () => { ++latest.current; };
  }, [threadId, enabled, refresh]);

  useEffect(() => {
    if (!enabled || threadId || !draftRoleId) return;
    let active = true;
    loadChoices().then(roles => {
      // A failed read must not retire a welcome draft.
      if (active && !roles.some(role => role.id === draftRoleId)) setDraftRoleId(null);
    }).catch(() => {
      if (active) message.error(t("chat.thread.roles.loadFailed"));
    });
    return () => { active = false; };
  }, [enabled, threadId, draftRoleId, setDraftRoleId, t]);

  const choose = useCallback(async (choice: PersonaChoice, defaults?: PersonaSelection) => {
    if (!enabled || busy || reading || error || threadId !== target.current) return;
    if (!defaults && !threadId) {
      setDraftRoleId(choice.roleId, choice);
      setPicker(undefined);
      return;
    }
    const before = defaults ?? current;
    if (!before) return;
    setPending(threadId);
    try {
      const id = defaults ? null : threadId;
      const value = await updatePersonaSelection(id, before.generation, choice);
      if (id) {
        // Never re-hydrate the thread for a role change. A streaming answer,
        // its pending approval and the current composer belong to the runtime.
        const thread = runtime.getThread(id);
        if (thread) runtime.store.getState().upsertThread({
          ...thread, metadata: { ...thread.metadata, roleId: value.roleId },
        });
      }
      if (target.current !== threadId) return;
      if (id === threadId) {
        ++latest.current;
        setSnapshot({ target: threadId, value });
        setError(false);
      }
      setPicker(undefined);
      if (defaults) message.success(t("chat.thread.roles.defaultSaved", { name: value.name ?? "Mira" }));
    } catch {
      if (target.current === threadId) {
        message.error(t("chat.thread.roles.saveFailed"));
        setRefresh(r => r + 1);
      }
    } finally {
      setPending(previous => previous === threadId ? undefined : previous);
    }
  }, [busy, current, enabled, error, reading, runtime, setDraftRoleId, t, threadId]);

  return {
    selected, current, error, reading, refresh, open, busy, choose,
    show: () => {
      if (!enabled || busy) return;
      setPicker(threadId);
      setRefresh(r => r + 1);
    },
    close: () => { if (!busy) setPicker(undefined); },
    retry: () => setRefresh(r => r + 1),
  };
}
