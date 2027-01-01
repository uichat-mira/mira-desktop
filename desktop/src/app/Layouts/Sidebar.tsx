import logoIcon from "@/assets/branding/uichat-logo-icon.png";
import { appPackageMeta } from "@/shared/appMeta";
import { WindowChromeRegion } from "@/app/Layouts/WindowChromeRegion";

function Sidebar({ children, header }: { children: React.ReactNode; header?: React.ReactNode }) {
  return (
    <aside
      className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-surface-tertiary"
    >
      <div className="shrink-0 bg-surface-tertiary">
        <WindowChromeRegion className="w-full" />
        <div className="mira-window-brand-region flex h-[var(--mira-workspace-header-height)] items-center px-3 text-[15px] font-semibold">
          {header ?? (
            <>
              <img
                src={logoIcon}
                alt=""
                aria-hidden="true"
                draggable={false}
                className="mr-2 h-6 w-6 rounded-[6px] object-contain"
              />
              <span className="truncate font-serif font-semibold text-text-primary">
                {appPackageMeta.displayName}
              </span>
            </>
          )}
        </div>
      </div>

      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-tertiary py-2.5 pl-1 pr-0"
      >
        {children}
      </div>
    </aside>
  );
}

export default Sidebar;
