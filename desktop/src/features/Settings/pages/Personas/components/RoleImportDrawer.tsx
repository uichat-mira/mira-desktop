import { useEffect, useRef, useState } from "react";
import { ChevronRight, FileUp } from "lucide-react";
import { createRole } from "@/shared/api/roles";
import {
  builtinPersonaFile, listBuiltinPersonas, type BuiltinPersona,
  confirmPackage, previewPackage, previewSoul,
  type PackagePreview, type PackageTarget, type SoulDraft,
} from "@/shared/api/rolePackages";
import { Button } from "@/shared/ui/Button";
import Drawer from "@/shared/ui/Drawer";
import { TextInput } from "@/shared/ui/Input";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RolePreviewDrawer from "./RolePreviewDrawer";
import RolePackageDetails, { packageAvatar } from "./RolePackageDetails";
import type { TransferProps } from "./RoleTransfer";

type Review = { file: File; data: PackagePreview | SoulDraft };
const newInstall = { kind: "install" } as const;

export default function RoleImportDrawer({ role, history, onChanged, onClose }: TransferProps) {
  const t = useRoleTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [builtins, setBuiltins] = useState<BuiltinPersona[] | null>();
  useEffect(() => {
    let active = true;
    void listBuiltinPersonas().then(
      items => { if (active) setBuiltins(items); },
      () => { if (active) setBuiltins(null); },
    );
    return () => { active = false; };
  }, []);
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [trial, setTrial] = useState(false);
  const data = review?.data;
  const pkg = data && "package" in data ? data : undefined;
  const draft = data && "soul" in data ? data : undefined;
  const updating = pkg?.target.kind === "update";
  const source = history?.versions.find(item => item.revisionId === role?.revisionId)?.source;
  const canUpdate = role && pkg && source?.packageId === pkg.package.manifest.packageId;
  const roleName = pkg?.package.manifest.name ?? name.trim();
  const invalidName = !!draft && roleName.length > 100;

  async function inspect(file: File, target: PackageTarget = newInstall) {
    if (busy) return;
    setBusy(true);
    setError("");
    setName("");
    setReview(undefined);
    try {
      const soul = file.name === "SOUL.md";
      if ((!soul && !file.name.endsWith(".mira-persona")) ||
          file.size > (soul ? 256 : 2112) * 1024 || !file.size) {
        setError(t("transfer.invalidFile"));
        return;
      }
      const result = soul ? await previewSoul(file) : await previewPackage(file, target);
      setReview({ file, data: result });
    } catch {
      setError(t(target.kind === "update" ? "transfer.updateFailed" : "transfer.readFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function accept() {
    if (!review || busy || !roleName) return;
    setBusy(true);
    setError("");
    try {
      if (pkg) {
        const { personaId } = await confirmPackage(review.file, pkg);
        onChanged(personaId);
      } else if (draft) {
        const current = await previewSoul(review.file);
        if (current.sha256 !== draft.sha256) {
          setError(t("transfer.changedFile"));
          return;
        }
        const saved = await createRole({ name: roleName, status: "draft", prompt: { persona: current.soul } });
        onChanged(saved.id);
      }
    } catch {
      setError(t(updating ? "transfer.updateFailed" : "transfer.confirmFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Drawer
        open
        width={580}
        header={<h2 className="font-semibold">{t("transfer.importTitle")}</h2>}
        closeLabel={t("transfer.close")}
        onClose={() => { if (!busy) onClose(); }}
        footer={
          <div className="w-full space-y-3">
            {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
            {pkg && <p className="text-xs leading-5 text-text-secondary">{t("transfer.permissions")}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {error && review && (
                <Button size="sm" disabled={busy} onClick={() => void inspect(review.file, pkg?.target)}>
                  {t("transfer.recheck")}
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t("transfer.cancel")}</Button>
              {review && !error && (
                <>
                  <Button size="sm" disabled={busy || !roleName || invalidName} onClick={() => setTrial(true)}>
                    {t("transfer.trial")}
                  </Button>
                  <Button size="sm" variant="primary" disabled={busy || !roleName || invalidName} onClick={() => void accept()}>
                    {t(draft ? "transfer.saveDraft" : updating ? "transfer.confirmUpdate" : "transfer.install")}
                  </Button>
                </>
              )}
            </div>
          </div>
        }
      >
        <div className="space-y-5 text-sm text-text-primary">
          <div className="flex items-center gap-3">
            <input
              type="file"
              ref={input}
              aria-label={t("transfer.chooseFile")}
              accept=".mira-persona,.md"
              hidden
              disabled={busy}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void inspect(file);
              }}
            />
            <Button size="sm" disabled={busy} onClick={() => input.current?.click()}>
              <FileUp className="h-4 w-4" />{t("transfer.chooseFile")}
            </Button>
            <span className="min-w-0 truncate text-text-secondary">
              {busy ? t("transfer.working") : review?.file.name ?? ".mira-persona · SOUL.md"}
            </span>
          </div>
          {review ? (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setReview(undefined); setError(""); }}>
              {t("transfer.browse")}
            </Button>
          ) : (
            <section>
              <h3 className="mb-2 font-medium">{t("transfer.builtins")}</h3>
              {builtins === null ? <p role="alert">{t("transfer.unavailable")}</p> : !builtins ? (
                <p className="text-text-secondary">{t("transfer.working")}</p>
              ) : (
                <div className="border-y border-border [&>button+button]:border-t-border [&>button]:rounded-none">
                  {builtins.map(item => (
                    <Button key={item.packageId} variant="ghost" disabled={busy}
                      className="h-auto w-full justify-between gap-3 whitespace-normal px-2 py-3 text-left"
                      onClick={() => void inspect(builtinPersonaFile(item))}>
                      <span className="min-w-0">
                        <span className="block font-medium text-text-primary">{item.name}</span>
                        <span className="mt-1 block text-xs font-normal leading-5 text-text-secondary">{item.identity}</span>
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-text-tertiary" />
                    </Button>
                  ))}
                </div>
              )}
            </section>
          )}
          {canUpdate && review && (
            <SegmentedTabs<PackageTarget["kind"]>
              value={updating ? "update" : "install"}
              items={[
                { value: "install", label: t("transfer.new") },
                { value: "update", label: t("transfer.update", { name: role.name }) },
              ]}
              onChange={kind => void inspect(review.file, kind === "install" ? newInstall : {
                kind, personaId: role.id, expectedGeneration: role.generation,
              })}
            />
          )}
          {draft && (
            <>
              <TextInput label={t("transfer.personaName")} value={name} onChange={setName} disabled={busy}
                error={invalidName ? t("preferences.limit", { count: 100 }) : undefined} />
              <p className="text-xs text-text-secondary">{t("transfer.soulHint")}</p>
              <p className="break-all font-mono text-[11px] text-text-tertiary">SHA-256 {draft.sha256}</p>
              <pre className="whitespace-pre-wrap break-words font-sans leading-6">{draft.soul}</pre>
            </>
          )}
          {pkg && <RolePackageDetails pkg={pkg.package} review={pkg} />}
        </div>
      </Drawer>
      {trial && data && (
        <RolePreviewDrawer
          open
          roleName={roleName}
          roleAvatarSrc={pkg ? packageAvatar(pkg.package) : null}
          prompt={{
            persona: draft?.soul ?? pkg?.package.soul ?? "",
            description: pkg?.package.identity ?? "",
            style: pkg?.package.style ?? "",
            exampleDialogues: pkg?.package.examples?.map(item => item.text).join("\n\n") ?? "",
            scenario: "", worldview: "", constraints: "",
          }}
          onClose={() => setTrial(false)}
        />
      )}
    </>
  );
}
