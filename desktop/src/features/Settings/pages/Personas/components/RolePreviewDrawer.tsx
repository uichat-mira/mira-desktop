import { useState } from "react";
import { MessagesSquare, X } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import Drawer from "@/shared/ui/Drawer";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { ROLE_FIELDS } from "../constants";
import type { RoleDraft } from "../types";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleHistory } from "@/shared/api/roles";
import RoleComparison from "./RoleComparison";
import RoleAvatar from "./RoleAvatar";
import RolePreviewChat from "./RolePreviewChat";

interface RolePreviewDrawerProps {
  history?: RoleHistory;
  open: boolean;
  onStart?: () => void;
  changed?: boolean;
  onSwitch?: () => void;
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
  type Mode = "chat" | "settings" | "compare";
  const [mode, setMode] = useState<Mode>("chat");
  const [visited, setVisited] = useState(false);
  // Only the last question can be explicitly reused. The response, consent,
  // request and draft live in the keyed panel for this one preview.
  const [lastQuestion, setLastQuestion] = useState("");
  const fields = ROLE_FIELDS.filter(key => prompt[key]?.trim());

  const header = (
    <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
      <MessagesSquare className="size-4 shrink-0 text-icon-secondary" />
      <span className="truncate">{roleName}</span>
      {props.revisionLabel && <span className="shrink-0 text-xs text-text-secondary">{props.revisionLabel}</span>}
    </div>
  );
  const content = (
    <div className="flex h-full min-h-0 flex-col items-start gap-4">
      <SegmentedTabs<Mode> size="sm" value={mode} onChange={next => {
        if (next === "compare") setVisited(true);
        setMode(next);
      }} items={[
        { value: "chat", label: t("preview.chat") },
        ...(props.onStart ? [{ value: "compare" as const, label: t("compare.title") }] : []),
        { value: "settings", label: t("preview.local") },
      ]} />
      {open && (
        <div hidden={mode !== "chat"} className="min-h-0 w-full flex-1 overflow-y-auto">
          <RolePreviewChat key={JSON.stringify([roleId, props.revisionId, roleName, prompt])}
            revisionId={props.revisionId} revisionLabel={props.revisionLabel}
            roleId={roleId} roleName={roleName} roleAvatarSrc={props.roleAvatarSrc ?? null}
            prompt={prompt} lastQuestion={lastQuestion} rememberQuestion={setLastQuestion} />
        </div>
      )}
      {open && visited && (
        <div hidden={mode !== "compare"} className="min-h-0 w-full flex-1 overflow-y-auto">
          <RoleComparison history={props.history} snapshot={{ name: roleName, prompt, revisionId: props.revisionId }}
            label={props.revisionLabel ?? t("status.draft")} />
        </div>
      )}
      {mode === "settings" && (
        <div className="min-h-0 w-full flex-1 space-y-5 overflow-y-auto">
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
  );

  if (props.onStart) {
    return (
      <section className="flex h-full min-h-0 min-w-0 flex-col" aria-label={t("actions.preview")}>
        <div className="flex shrink-0 items-center min-h-11 justify-between gap-2 border-b border-border px-4 pb-3">
          {open ? header : <h3 className="flex h-8 items-center text-sm font-semibold">{t("actions.preview")}</h3>}
          {open && <IconButton size="sm" ariaLabel={t("preview.close")} onClick={onClose}>
            <X className="size-4" />
          </IconButton>}
        </div>
        {open && props.changed && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface-soft px-4 py-3">
            <p role="status" className="min-w-36 flex-1 text-xs leading-5 text-text-secondary">{t("studio.changed")}</p>
            <Button size="sm" variant="secondary" disabled={!props.onSwitch} onClick={props.onSwitch}>
              {t("studio.switch")}
            </Button>
          </div>
        )}
        {open ? <div className="min-h-0 flex-1 p-4">{content}</div> : (
          <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 py-6 text-center">
            <div className="my-auto flex w-full flex-col items-center gap-3">
              <RoleAvatar src={props.roleAvatarSrc} name={roleName} sizeClassName="size-16" />
              <h3 className="max-w-full truncate text-base font-semibold">{roleName}</h3>
              <p className="max-w-64 text-xs leading-5 text-text-secondary">{t("studio.hint")}</p>
              <Button size="sm" variant="secondary" disabled={!roleName.trim()} onClick={props.onStart}>
                <MessagesSquare className="size-4" />{t("studio.start")}
              </Button>
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <Drawer open={open} width={560} onClose={onClose} header={header}
      closeLabel={t("preview.close")} closeMaskLabel={t("preview.closeMask")}>
      {content}
    </Drawer>
  );
}
