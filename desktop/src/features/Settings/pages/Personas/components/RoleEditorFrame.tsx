import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Bot, MessagesSquare } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RoleAvatar from "./RoleAvatar";

const editorWidth = "mx-auto w-full max-w-[704px] px-[clamp(0.75rem,4%,1.5rem)]";

interface Props {
  name: string;
  summary: string;
  avatar?: string | null;
  busy: boolean;
  status: ReactNode;
  actions: ReactNode;
  toolbar: ReactNode;
  onPreview: () => void;
  onOpenPreferences?: () => void;
  editProfile?: ReactNode;
  profileOpen?: boolean;
  children: ReactNode;
}

export default function RoleEditorFrame({
  name, summary, avatar, busy, status, actions, toolbar, onPreview, onOpenPreferences,
  editProfile, profileOpen, children,
}: Props) {
  const t = useRoleTranslation();
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (profileOpen && scroll.current) scroll.current.scrollTop = 0;
  }, [profileOpen]);

  return (
    <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden [container-type:inline-size]">
      <div className="stable-scrollbar shrink-0 overflow-hidden border-b border-border">
        <div className={`${editorWidth} flex flex-wrap items-center gap-x-3 gap-y-2 pb-3 [@container(max-width:400px)]:pt-2`}>
          <div className="flex min-w-0 flex-[1_1_190px] items-center gap-3">
            <RoleAvatar name={name} src={avatar} sizeClassName="size-11 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1">
                <h2 title={name} className="min-w-0 truncate font-serif text-xl font-semibold text-text-primary">
                  {name}
                </h2>
                {editProfile}
              </div>
              <div className="flex min-w-0 items-center gap-2 text-xs text-text-secondary">
                {status}
                {summary && <span title={summary} className="min-w-0 truncate text-text-tertiary">{summary}</span>}
              </div>
            </div>
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5 [@container(max-width:310px)]:[&>button]:px-2">
            {actions}
          </div>
        </div>
      </div>
      <div ref={scroll} className="stable-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className={`${editorWidth} pb-5`}>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-3">
            {toolbar}
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 [&>button]:gap-1.5 [&>button]:px-2">
              {onOpenPreferences && (
                <Button variant="ghost" size="sm" onClick={onOpenPreferences} title={t("preferences.title")}>
                  <MessagesSquare className="size-4" />
                  <span className="[@container(max-width:560px)]:sr-only">{t("preferences.title")}</span>
                </Button>
              )}
              <Button variant="secondary" size="sm" className="group-data-[compact=true]/studio:hidden" onClick={onPreview}>
                <Bot className="size-4" />{t("actions.preview")}
              </Button>
            </div>
          </div>
          {children}
        </div>
      </div>
    </fieldset>
  );
}
