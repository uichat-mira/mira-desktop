import type { ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Link } from "react-router-dom";
import AppPageLayout, { type AppPageLayoutProps } from "./AppPageLayout";
import NavigationCardTabs, { type NavigationCardTab } from "@/shared/ui/NavigationCardTabs";

type WorkbenchNavigation<T extends string> =
  | {
      tabs: NavigationCardTab<T>[];
      activeTab: T;
      onTabChange: (value: T) => void;
      tabsLabel: string;
      triggerRef?: (value: T, element: HTMLButtonElement | null) => void;
    }
  | { tabs?: undefined; activeTab?: never; onTabChange?: never; tabsLabel?: never; triggerRef?: never };

type InternalConnectorWorkbenchLayoutProps<T extends string> =
  Pick<AppPageLayoutProps, "miniTitle" | "title" | "description" | "titleMeta" | "slot"> &
  WorkbenchNavigation<T> & {
    back?: { to: string; label: string };
    icon?: ReactNode;
    notice?: ReactNode;
    overlays?: ReactNode;
    children: ReactNode;
  };

/** Shared shell for internal connector workbenches. Business state, tab guards,
 * dialogs and panel-specific scrolling stay with the connector. */
export default function InternalConnectorWorkbenchLayout<T extends string>({
  back, icon, tabs, activeTab, onTabChange, tabsLabel, triggerRef, notice, overlays,
  children, ...header
}: InternalConnectorWorkbenchLayoutProps<T>) {
  return (
    <AppPageLayout
      {...header}
      scrollBody={false}
      contentWidth="full"
      headerVariant="workbench"
      titleIcon={icon}
      leading={back ? (
        <Link
          to={back.to}
          aria-label={back.label}
          title={back.label}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ui-control text-icon-secondary transition-colors hover:bg-surface-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </Link>
      ) : undefined}
    >
      {tabs ? (
      <NavigationCardTabs
        tabs={tabs}
        value={activeTab}
        onChange={onTabChange}
        ariaLabel={tabsLabel}
        activeTabStyle="plain"
        className="shrink-0"
        rootClassName="flex min-h-0 min-w-0 flex-1 flex-col"
        triggerRef={triggerRef}
        beforePanel={notice}
        panelClassName="min-h-0 flex-1 pt-4 outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
        panel={children}
      />
      ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col border-t border-border">
          {notice}
          <div className="min-h-0 flex-1 pt-4">{children}</div>
        </div>
      )}
      {overlays}
    </AppPageLayout>
  );
}
