import type { ReactNode } from "react";
import RoleAvatar from "./RoleAvatar";
import StudioLandscape from "./StudioLandscape";

const editorWidth = "mx-auto w-full max-w-[704px] px-[clamp(0.75rem,4%,1.5rem)]";

interface Props {
  name: string;
  summary: string;
  avatar?: string | null;
  busy: boolean;
  actions: ReactNode;
  editProfile?: ReactNode;
  children: ReactNode;
}

export default function RoleEditorFrame({ name, summary, avatar, busy, actions, editProfile, children }: Props) {
  return (
    <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden [container-type:inline-size]">
      <div className="shrink-0 border-b border-border">
        <div className={`${editorWidth} flex flex-wrap items-center justify-between gap-y-1 pb-3`}>
          {actions}
        </div>
      </div>
      <div className="stable-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className={`${editorWidth} pb-5`}>
          <div className="relative isolate flex min-w-0 items-center gap-3 py-4">
            <StudioLandscape />
            <RoleAvatar name={name} src={avatar} sizeClassName="size-16 shrink-0 ring-2 ring-surface-primary" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 title={name} className="line-clamp-2 min-w-0 [overflow-wrap:anywhere] font-serif text-2xl font-semibold text-text-primary">
                  {name}
                </h2>
                {editProfile}
              </div>
              <p className="mt-1 line-clamp-2 [overflow-wrap:anywhere] text-sm text-text-secondary" title={summary}>
                {summary}
              </p>
            </div>
          </div>
          {children}
        </div>
      </div>
    </fieldset>
  );
}
