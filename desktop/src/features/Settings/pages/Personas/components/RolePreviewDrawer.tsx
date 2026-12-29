import { useState } from "react";
import { MessagesSquare } from "lucide-react";
import Drawer from "@/shared/ui/Drawer";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { ROLE_FIELDS } from "../constants";
import type { RoleDraft } from "../types";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RolePreviewChat from "./RolePreviewChat";

interface RolePreviewDrawerProps {
  open: boolean;
  roleName: string;
  roleAvatarSrc?: string | null;
  roleId?: string;
  revisionId?: string;
  revisionLabel?: string;
  prompt: RoleDraft;
  onClose: () => void;
}

export default function RolePreviewDrawer(props: RolePreviewDrawerProps) {
  const { open, roleName, prompt, roleId, onClose } = props;
  const t = useRoleTranslation();
  const [mode, setMode] = useState<"chat" | "settings">("chat");
  // Only the last question can be explicitly reused. The response, consent,
  // request and draft live in the keyed panel for this one preview.
  const [lastQuestion, setLastQuestion] = useState("");
  const fields = ROLE_FIELDS.filter(key => prompt[key]?.trim());

  return (
    <Drawer open={open} width={560} onClose={onClose}
      closeLabel={t("preview.close")} closeMaskLabel={t("preview.closeMask")}
      header={
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <MessagesSquare className="size-4 shrink-0 text-icon-secondary" />
          <span className="truncate">{roleName}</span>
          {props.revisionLabel && <span className="shrink-0 text-xs text-text-secondary">{props.revisionLabel}</span>}
        </div>
      }
    >
      <div className="flex h-full min-h-0 flex-col items-start gap-4">
        <SegmentedTabs<"chat" | "settings"> value={mode} onChange={setMode} items={[
          { value: "chat", label: t("preview.chat") },
          { value: "settings", label: t("preview.local") },
        ]} />
        {open && (
          <div hidden={mode !== "chat"} className="min-h-0 w-full flex-1">
            <RolePreviewChat key={JSON.stringify([roleId, props.revisionId, roleName, prompt])}
              revisionId={props.revisionId}
              roleId={roleId} roleName={roleName} roleAvatarSrc={props.roleAvatarSrc ?? null}
              prompt={prompt} lastQuestion={lastQuestion} rememberQuestion={setLastQuestion} />
          </div>
        )}
        {mode === "settings" && (
          <div className="w-full space-y-5">
            <p className="text-xs leading-5 text-text-secondary">{t("preview.localHint")}</p>
            {fields.length === 0 && <p>{t("preview.empty")}</p>}
            {fields.map(key => (
              <section key={key}>
                <h3 className="mb-1 text-sm font-semibold">{t("form." + key)}</h3>
                <p className="whitespace-pre-wrap break-words text-sm leading-6">{prompt[key]}</p>
              </section>
            ))}
          </div>
        )}
      </div>
    </Drawer>
  );
}
