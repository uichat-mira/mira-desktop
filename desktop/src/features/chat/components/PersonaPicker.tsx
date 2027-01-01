import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import { TextInput } from "@/shared/ui/Input";
import { getRoleVersion, getRoleVersions, type RoleRevisionInfo, type RoleSummary } from "@/shared/api/roles";
import { getPersonaSelection, type PersonaChoice, type PersonaSelection } from "@/shared/api/personaSelection";
import { PersonaAvatar } from "./PersonaAvatar";
import { basePersona, loadChoices, personaTaskHint, samePersona, type useChatPersona } from "./useChatPersona";

type Props = {
  picker: ReturnType<typeof useChatPersona>;
  threadId: string | null;
  running: boolean;
  actor?: PersonaChoice;
};

export function PersonaPicker({ picker, threadId, running, actor }: Props) {
  const { t } = useTranslation();
  const [roles, setRoles] = useState<RoleSummary[]>();
  const [savedDefault, setDefaults] = useState<PersonaSelection>();
  const defaults = threadId ? savedDefault : picker.current;
  const [filter, setFilter] = useState("");
  const [choice, setChoice] = useState<PersonaChoice>();
  const [versions, setVersions] = useState<RoleRevisionInfo[]>();
  const [loadingVersion, setLoadingVersion] = useState(false);
  const [loadingChoices, setLoadingChoices] = useState(true);
  const [error, setError] = useState(false);
  const attempt = picker.refresh;

  useEffect(() => {
    let active = true;
    setError(false);
    setLoadingChoices(true);
    Promise.all([loadChoices(), threadId ? getPersonaSelection(null) : undefined]).then(([items, value]) => {
      if (!active) return;
      setRoles(items);
      setDefaults(value);
      setLoadingChoices(false);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [attempt, threadId]);

  const selected = choice ?? picker.selected ?? basePersona;
  const { roleId } = selected;
  const latest = roles?.find(role => role.id === roleId);
  useEffect(() => {
    let active = true;
    setVersions(undefined);
    if (!roleId) return;
    getRoleVersions(roleId).then(({ versions }) => {
      if (active) setVersions(versions.filter(item => item.status === "active"));
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [roleId, attempt]);

  const chooseVersion = async (revisionId: string) => {
    if (!roleId || loadingVersion) return;
    setLoadingVersion(true);
    try {
      const revision = await getRoleVersion(roleId, revisionId);
      setChoice({ roleId, revisionId, name: revision.content.name, avatarId: revision.content.avatarId });
    } catch {
      setError(true);
    } finally {
      setLoadingVersion(false);
    }
  };

  const items = roles?.filter(role => [role.name, role.summary, ...role.tags].join(" ")
    .toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const loading = !roles || !defaults || !picker.current;
  const disabled = loading || loadingChoices || picker.reading || picker.busy || loadingVersion || error || picker.error;
  const current = picker.selected ?? basePersona;
  const label = (key: string) => t("chat.thread.roles." + key);
  const row = (value: PersonaChoice, hint: string) => (
    <button
      type="button"
      key={value.roleId ?? "base"}
      disabled={disabled}
      aria-pressed={roleId === value.roleId}
      onClick={() => setChoice(value)}
      className="flex w-full items-center gap-3 rounded-ui-control px-3 py-2 text-left transition-colors hover:bg-surface-secondary aria-pressed:bg-primary/10"
    >
      <PersonaAvatar {...value} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-text-primary">{value.name ?? "Mira"}</span>
        {hint && <span className="block truncate text-xs leading-5 text-text-secondary">{hint}</span>}
      </span>
      {defaults?.roleId === value.roleId && <span className="text-xs text-text-secondary">{label("default")}</span>}
      {roleId === value.roleId && <Check className="size-4 shrink-0 text-primary" />}
    </button>
  );

  return (
    <Modal
      open title={label("title")} width={500} onClose={picker.close} closable={!picker.busy}
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <Button size="sm" variant="ghost" disabled={disabled || !defaults || samePersona(selected, defaults)}
            onClick={() => void picker.choose(selected, defaults)}>
            {label("makeDefault")}
          </Button>
          <Button size="sm" variant="primary" disabled={disabled || samePersona(current, selected)}
            onClick={() => void picker.choose(selected)}>
            {label(running ? "useNext" : threadId ? "apply" : "useDraft")}
          </Button>
        </div>
      }
    >
      {picker.error || error ? (
        <div className="flex items-center gap-2" role="alert">
          <span className="text-sm text-danger">{label("loadFailed")}</span>
          <Button size="sm" onClick={picker.retry}>{label("retry")}</Button>
        </div>
      ) : loading ? <div role="status">{label("loading")}</div> : (
        <div className="space-y-3">
          <TextInput compact ariaLabel={label("searchPlaceholder")} placeholder={label("searchPlaceholder")} value={filter} onChange={setFilter} />
          <div className="stable-scrollbar max-h-64 space-y-1 overflow-y-auto">
            {row(basePersona, label("base"))}
            {items?.map(item => row({
              roleId: item.id, revisionId: item.revisionId, name: item.name, avatarId: item.avatarId,
            }, item.summary))}
            {!items?.length && <p className="px-3 py-2 text-xs text-text-secondary">{label("empty")}</p>}
          </div>
          {roleId && versions && versions.length > 1 && (
            <label className="flex items-center gap-3 text-xs text-text-secondary">
              {label("version")}
              <span className="relative min-w-0 flex-1">
                <select aria-label={label("version")} disabled={disabled} value={selected.revisionId ?? ""}
                  onChange={event => void chooseVersion(event.target.value)}
                  className="w-full appearance-none rounded-ui-control border border-border bg-surface-primary px-3 py-2 pr-8 text-sm text-text-primary">
                  {versions.map((version, index) => (
                    <option key={version.revisionId} value={version.revisionId}>
                      {version.source?.version ?? "v" + (versions.length - index)} · {version.createdAt.slice(0, 10)}
                      {latest?.revisionId === version.revisionId ? " · " + label("published") : ""}
                      {defaults?.revisionId === version.revisionId ? " · " + label("default") : ""}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2 top-2.5 size-4" />
              </span>
            </label>
          )}
          <p className="text-xs leading-5 text-text-secondary">
            {running
              ? personaTaskHint(t, actor, selected)
              : label(threadId ? "scope" : "welcome")}
          </p>
        </div>
      )}
    </Modal>
  );
}
