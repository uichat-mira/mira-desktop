import { Copy } from "lucide-react";
import type { PersonaChoice } from "@/shared/api/personaSelection";
import type { RoleContent, RoleHistory } from "@/shared/api/roles";
import { Button } from "@/shared/ui/Button";
import { ROLE_FIELDS } from "../constants";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RolePlacement from "./RolePlacement";
import RoleEditorMenu from "./RoleEditorMenu";
import RoleEditorFrame from "./RoleEditorFrame";

interface Props {
  content: RoleContent;
  busy: boolean;
  installed?: PersonaChoice;
  history?: RoleHistory;
  disabled?: boolean;
  onOpenPreferences?: () => void;
  onManage?: () => void;
  onExport?: () => void;
  onOpenLlmProfile?: () => void;
  onPreview: () => void;
  onCopy: () => void;
  onUse: (apply: (choice: PersonaChoice) => Promise<void>) => Promise<void>;
}

export default function BuiltinPersonaView({
  content, busy, installed, history, disabled, onOpenPreferences, onManage, onExport, onOpenLlmProfile,
  onPreview, onCopy, onUse,
}: Props) {
  const t = useRoleTranslation();
  return (
    <RoleEditorFrame busy={busy} name={content.name} summary={content.summary}
      status={<span className="shrink-0">{t("transfer.builtins")}{disabled && " · " + t("versions.disabled")}</span>}
      onPreview={onPreview} onOpenPreferences={onOpenPreferences}
      toolbar={!disabled && <RolePlacement history={history} installed={installed} onUseBuiltin={onUse} />}
      actions={
        <>
          <Button variant="secondary" size="sm" onClick={onCopy}>
            <Copy className="size-4" />{t("library.copy")}
          </Button>
          <RoleEditorMenu busy={busy} onManage={onManage} onExport={onExport} onOpenLlmProfile={onOpenLlmProfile} />
        </>
      }
    >
      {ROLE_FIELDS.filter(field => content.prompt[field]).map(field => (
        <section key={field} className="border-t border-border py-3">
          <h3 className="text-sm font-semibold">{t("form." + field)}</h3>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-7 text-text-secondary [overflow-wrap:anywhere]">
            {content.prompt[field]}
          </p>
        </section>
      ))}
    </RoleEditorFrame>
  );
}
