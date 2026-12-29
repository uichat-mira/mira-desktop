import { useEffect, useState } from "react";
import { getRoleVersion, type RoleContent, type RoleHistory } from "@/shared/api/roles";
import Drawer from "@/shared/ui/Drawer";
import { Modal } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import { ROLE_FIELDS } from "../constants";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

type Props = {
  history: RoleHistory;
  draft: RoleContent;
  isEdited: boolean;
  busy: boolean;
  onClose: () => void;
  onRestore: (revisionId: string) => void;
  onClone: (revisionId: string) => void;
  onPreview: (content: RoleContent, revisionId: string) => void;
};

export function versionName(history: RoleHistory, id: string) {
  const versions = history.versions.filter(v => v.status === "active");
  const index = versions.findIndex(v => v.revisionId === id);
  if (index === -1) return "";
  const source = versions[index].source;
  return "v" + (versions.length - index) + (source ? " · " + source.version : "");
}

export default function RoleVersions({ history, draft, isEdited, busy,
  onClose, onRestore, onClone, onPreview }: Props) {
  const t = useRoleTranslation();
  const [id, select] = useState(history.versions.find(v =>
    v.status === "active" && (isEdited || history.draft || v.revisionId !== history.currentRevisionId)
  )?.revisionId ?? history.currentRevisionId ?? history.versions[0]?.revisionId);
  const [version, setVersion] = useState<Awaited<ReturnType<typeof getRoleVersion>>>();
  const [error, setError] = useState(false);
  const [retry, reload] = useState(0);
  useEffect(() => {
    let live = true;
    setError(false);
    getRoleVersion(history.personaId, id).then(result => {
      if (live) setVersion(result);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [history.personaId, id, retry]);

  const selected = version?.revisionId === id ? version : undefined;
  const other = selected?.content;
  const fields = other ? [
    [t("form.name"), draft.name, other.name],
    [t("form.summary"), draft.summary, other.summary],
    [t("form.tags"), draft.tags.join(" · "), other.tags.join(" · ")],
    [t("versions.avatar"), draft.avatarId, other.avatarId],
    ...ROLE_FIELDS.map(field => [t("form." + field), draft.prompt[field], other.prompt[field]]),
  ].filter(([, left, right]) => left !== right) : [];

  function restore() {
    if (!other) return;
    Modal.confirm({
      title: t("versions.titleRollback"),
      description: t("versions.confirmRollback", { name: other.name, version: versionName(history, id) }),
      confirmText: t("versions.rollback"),
      onConfirm: () => onRestore(id),
    });
  }

  return (
    <Drawer open width={620} onClose={onClose}
      header={<h2 className="font-semibold text-text-primary">{t("versions.history")} · {draft.name}</h2>}
      footer={selected && (
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {isEdited && <span className="w-full text-xs text-text-secondary">{t("versions.saveBefore")}</span>}
          <Button variant="ghost" size="sm" onClick={() => onPreview(selected.content, selected.revisionId)}>{t("versions.viewChat")}</Button>
          <Button variant="secondary" size="sm" disabled={busy || isEdited} onClick={() => onClone(id)}>{t("versions.clone")}</Button>
          {selected.status === "active" && id !== history.currentRevisionId && (
            <Button size="sm" disabled={busy || isEdited} onClick={restore}>{t("versions.rollback")}</Button>
          )}
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2" aria-label={t("versions.pick")}>
          {history.versions.map(v => (
            <Button key={v.revisionId} size="sm" variant={v.revisionId === id ? "primary" : "secondary"}
              aria-pressed={id === v.revisionId} onClick={() => select(v.revisionId)}>
              {versionName(history, v.revisionId) || t("status.draft")}
              {v.revisionId === history.currentRevisionId && " · " + t("versions.current")}
            </Button>
          ))}
        </div>
        {error ? <Button size="sm" onClick={() => reload(n => n + 1)}>{t("versions.retry")}</Button> :
          selected ? (
            <>
              <p className="break-all text-xs text-text-secondary">
                {new Date(selected.createdAt).toLocaleString()}
                {selected.source && " · " + selected.source.packageId + " · " + selected.source.version}
              </p>
              <div className="grid grid-cols-2 gap-4 text-sm font-semibold text-text-primary">
                <span>{t("versions.before")}</span><span>{t("versions.after")}</span>
              </div>
              {fields.length === 0 && <p className="text-sm text-text-secondary">{t("versions.same")}</p>}
              {fields.map(([label, left, right]) => (
                <section key={label} className="space-y-2 border-t border-border pt-3">
                  <h3 className="text-xs font-medium text-text-secondary">{label}</h3>
                  <div className="grid grid-cols-2 gap-4 whitespace-pre-wrap text-sm leading-6 text-text-primary [overflow-wrap:anywhere]">
                    <p>{left || "—"}</p><p>{right || "—"}</p>
                  </div>
                </section>
              ))}
            </>
          ) : <p role="status">{t("versions.loading")}</p>}
      </div>
    </Drawer>
  );
}
