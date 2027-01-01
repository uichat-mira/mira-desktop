import { useState } from "react";
import { Download } from "lucide-react";
import { exportRolePackage, saveRolePackage, type PersonaArchive } from "@/shared/api/rolePackages";
import type { RoleHistory, RoleSummary } from "@/shared/api/roles";
import { Button } from "@/shared/ui/Button";
import Drawer from "@/shared/ui/Drawer";
import { TextInput } from "@/shared/ui/Input";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RoleImportDrawer from "./RoleImportDrawer";
import RoleLifecycleDrawer from "./RoleLifecycleDrawer";
import RolePackageDetails from "./RolePackageDetails";

export interface TransferProps {
  mode: "import" | "export" | "lifecycle";
  role: RoleSummary | null;
  history?: RoleHistory | null;
  onClose: () => void;
  onChanged: (selectedId?: string) => void;
}

function ExportDrawer({ role, history, onClose }: TransferProps) {
  const t = useRoleTranslation();
  const [packageId, setPackageId] = useState("");
  const [version, setVersion] = useState("1.0.0");
  const [author, setAuthor] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [archive, setArchive] = useState<PersonaArchive>();
  const source = history?.versions.find(item => item.revisionId === role?.revisionId)?.source;
  const ready = role && (source || (packageId.trim() && version.trim()));

  async function prepare() {
    if (!role || !ready || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const metadata = source ? {} : {
        packageId: packageId.trim(), version: version.trim(), author: author.trim() || undefined,
      };
      setArchive(await exportRolePackage(role.id, role.revisionId, metadata));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open
      width={580}
      onClose={onClose}
      header={<h2 className="font-semibold">{t("transfer.exportTitle")}</h2>}
      closeLabel={t("transfer.close")}
      footer={
        <div className="w-full space-y-3">
          {failed && <p role="alert" className="text-sm text-danger-text">{t("transfer.exportFailed")}</p>}
          <p className="text-xs leading-5 text-text-secondary">{t("transfer.privacy")}</p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={onClose}>{t("transfer.cancel")}</Button>
            {archive ? (
              <>
                {!source && <Button size="sm" onClick={() => setArchive(undefined)}>{t("transfer.back")}</Button>}
                <Button size="sm" variant="primary" onClick={() => saveRolePackage(archive)}>
                  <Download className="h-4 w-4" />{t("transfer.download")}
                </Button>
              </>
            ) : (
              <Button size="sm" variant="primary" disabled={!ready || busy} onClick={() => void prepare()}>
                {t(busy ? "transfer.working" : "transfer.preview")}
              </Button>
            )}
          </div>
        </div>
      }
    >
      {archive ? <RolePackageDetails pkg={archive.package} /> : role ? (
        <div className="space-y-4">
          <h3 className="font-medium">{role.name} · {source?.version ?? role.revisionId.slice(0, 8)}</h3>
          <p className="text-sm leading-6 text-text-secondary">
            {t(source ? "transfer.source" : role.status === "draft" ? "transfer.localDraft" : "transfer.published")}
          </p>
          {!source && (
            <fieldset disabled={busy} className="space-y-4">
              <TextInput label={t("transfer.packageId")} value={packageId} onChange={setPackageId} placeholder="my.persona" />
              <TextInput label={t("transfer.version")} value={version} onChange={setVersion} />
              <TextInput label={t("transfer.author")} value={author} onChange={setAuthor} />
            </fieldset>
          )}
        </div>
      ) : <p>{t("transfer.noRole")}</p>}
    </Drawer>
  );
}

export default function RoleTransfer(props: TransferProps) {
  if (props.mode === "import") return <RoleImportDrawer {...props} />;
  if (props.mode === "lifecycle") return <RoleLifecycleDrawer {...props} />;
  return <ExportDrawer {...props} />;
}
