import { useEffect, useState } from "react";
import {
  discardRetainedPreferences, getRoleActivation, listRetainedPreferences, restoreRolePreferences, setRoleActivation,
  type RetainedPreferences, type RoleActivation,
} from "@/shared/api/roleLifecycle";
import { getRolePreferences, type InteractionPreferences } from "@/shared/api/rolePreferences";
import { Button } from "@/shared/ui/Button";
import Drawer from "@/shared/ui/Drawer";
import { Modal } from "@/shared/ui/Modal";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import { showRoleRemoval } from "./RoleRemovalDialog";
import type { TransferProps } from "./RoleTransfer";

interface Snapshot {
  activation: RoleActivation | null;
  preferences: InteractionPreferences | null;
  retained: RetainedPreferences[];
}

export default function RoleLifecycleDrawer({ role, history, onChanged, onClose }: TransferProps) {
  const t = useRoleTranslation();
  const [attempt, setAttempt] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const activation = snapshot?.activation;
  const prefs = snapshot?.preferences;
  const source = history?.versions.find(item => item.revisionId === role?.revisionId)?.source;
  const stale = role && activation && role.generation !== activation.generation;
  const occupied = Boolean(prefs?.address || prefs?.selfName || prefs?.tone || prefs?.feedbackStyle);

  useEffect(() => {
    let active = true;
    setFailed(false);
    setSnapshot(undefined);
    Promise.all([
      role && getRoleActivation(role.id),
      role && getRolePreferences(role.id),
      listRetainedPreferences(),
    ]).then(([activation, preferences, retained]) => {
      if (active) setSnapshot({ activation, preferences, retained });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [role?.id, role?.generation, attempt]);

  function confirm(title: string, description: string, action: () => Promise<void>, danger = false) {
    Modal.confirm({
      title, description, tone: danger ? "danger" : "default",
      confirmText: t("transfer.confirm"), cancelText: t("transfer.cancel"),
      onConfirm: async () => {
        try {
          await action();
        } catch {
          throw new Error(t("transfer.actionFailed"));
        }
      },
    });
  }

  function changeEnabled() {
    if (!role || !activation) return;
    const enabled = !activation.enabled;
    confirm(
      t(enabled ? "transfer.enable" : "transfer.disable"),
      t(enabled ? "transfer.enableHint" : "transfer.disableHint", { name: role.name }),
      async () => {
        await setRoleActivation(role.id, role.generation, enabled);
        onChanged(role.id);
      },
      !enabled,
    );
  }

  function archiveAction(item: RetainedPreferences, restore: boolean) {
    const { name, savedAt, retainedId } = item;
    const from = name + " · " + new Date(savedAt).toLocaleString();
    if (restore && role && prefs) {
      confirm(t("transfer.link"), t("transfer.linkHint", { from, name: role.name }), async () => {
        await restoreRolePreferences(role.id, role.generation, prefs.revision, retainedId);
        onChanged(role.id);
      });
    } else if (!restore) {
      confirm(t("transfer.discard"), t("transfer.discardHint", { from }), async () => {
        await discardRetainedPreferences(retainedId);
        setAttempt(value => value + 1);
      }, true);
    }
  }

  return (
    <Drawer
      open
      width={520}
      onClose={onClose}
      closeLabel={t("transfer.close")}
      header={<h2 className="font-semibold">{t("transfer.manage")}</h2>}
    >
      {failed || stale ? (
        <div role="alert" className="flex items-center gap-2 text-sm text-danger-text">
          {t("transfer.loadFailed")}
          <Button size="sm" onClick={() => stale ? onChanged(role?.id) : setAttempt(value => value + 1)}>
            {t("transfer.reload")}
          </Button>
        </div>
      ) : snapshot ? (
        <div className="space-y-5 text-sm">
          {role && activation && (
            <section className="space-y-3 border-b border-border pb-5">
              <h3 className="break-words text-base font-semibold">{role.name}</h3>
              <p className="break-all text-text-secondary">
                {source ? source.packageId + " · " + source.version : t("transfer.local")}
              </p>
              <p>
                {t(role.status === "draft" ? "transfer.draft" : activation.enabled ? "transfer.active" : "transfer.disabled")}
                {typeof activation.activeRuns === "number" && <> · {t("transfer.runs", { total: activation.activeRuns })}</>}
              </p>
              <p className="text-xs leading-5 text-text-secondary">{t("transfer.stopHint")}</p>
              <div className="flex gap-2">
                {role.status !== "draft" && (
                  <Button size="sm" onClick={changeEnabled}>{t(activation.enabled ? "transfer.disable" : "transfer.enable")}</Button>
                )}
                <Button size="sm" variant="danger" onClick={() => showRoleRemoval(role, () => onChanged(), t("transfer.uninstall"))}>
                  {t("transfer.uninstall")}
                </Button>
              </div>
            </section>
          )}
          <section className="space-y-2">
            <h3 className="font-semibold">{t("transfer.retained")}</h3>
            <p className="text-xs leading-5 text-text-secondary">
              {t(!snapshot.retained.length ? "transfer.none" : !role ? "transfer.chooseTarget" :
                occupied ? "transfer.occupied" : "transfer.restoreHint")}
            </p>
            {snapshot.retained.map(item => {
              const p = item.preferences;
              return (
                <div key={item.retainedId} className="space-y-2 border-t border-border py-3">
                  <p>{item.name} · {new Date(item.savedAt).toLocaleString()}</p>
                  <p className="break-words text-xs leading-5 text-text-secondary">
                    {[p.address?.mode === "none" ? t("preferences.none") : p.address?.text,
                      p.selfName, p.tone, p.feedbackStyle].filter(Boolean).join(" · ")}
                  </p>
                  <div className="flex gap-2">
                    <Button size="sm" disabled={!role || occupied} onClick={() => archiveAction(item, true)}>
                      {t("transfer.link")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => archiveAction(item, false)}>
                      {t("transfer.discard")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </section>
        </div>
      ) : <p role="status">{t("transfer.working")}</p>}
    </Drawer>
  );
}
