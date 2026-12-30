import { Bot, Copy } from "lucide-react";
import type { PersonaChoice } from "@/shared/api/personaSelection";
import type { RoleContent } from "@/shared/api/roles";
import { Button } from "@/shared/ui/Button";
import { ROLE_FIELDS } from "../constants";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RolePlacement from "./RolePlacement";
import RoleEditorFrame from "./RoleEditorFrame";

interface Props {
  content: RoleContent;
  busy: boolean;
  onPreview: () => void;
  onCopy: () => void;
  onUse: (apply: (choice: PersonaChoice) => Promise<void>) => Promise<void>;
}

export default function BuiltinPersonaView({ content, busy, onPreview, onCopy, onUse }: Props) {
  const t = useRoleTranslation();
  return (
    <RoleEditorFrame busy={busy} name={content.name} summary={t("transfer.builtins")}
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={onPreview}>
            <Bot className="size-4" />{t("actions.preview")}
          </Button>
          <Button variant="secondary" size="sm" onClick={onCopy}>
            <Copy className="size-4" />{t("versions.clone")}
          </Button>
        </>
      }
    >
      <RolePlacement onUseBuiltin={onUse} />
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
