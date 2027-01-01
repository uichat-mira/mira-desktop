import Header from "@/app/Layouts/PageHeader";

/**
 * Page gutter for the app-level page shell. Keep this as the single source of
 * truth so every page shares the same horizontal rhythm instead of overriding
 * per page.
 */
export const PAGE_GUTTER_CLASS = "px-5 sm:px-6 xl:px-8";

export interface AppPageLayoutProps {
  miniTitle?: string;
  title: string;
  titleMeta?: React.ReactNode;
  leading?: React.ReactNode;
  titleIcon?: React.ReactNode;
  description?: string;
  slot?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  contentClassName?: string;
  containerClassName?: string;
  scrollBody?: boolean;
  /** Workspace panels own their scrolling and padding. The header keeps the page gutter. */
  contentMode?: "fill" | "flow" | "workspace";
  contentWidth?: "standard" | "full";
  headerVariant?: "standard" | "workbench";
  windowChrome?: boolean;
}

export default function AppPageLayout({
  miniTitle,
  title,
  titleMeta,
  leading,
  titleIcon,
  description,
  slot,
  children,
  className = "",
  bodyClassName = "",
  contentClassName = "",
  containerClassName = "",
  scrollBody = true,
  contentMode = "fill",
  contentWidth = "standard",
  headerVariant = "standard",
  windowChrome = false,
}: AppPageLayoutProps) {
  const workspace = contentMode === "workspace";
  const contentLayout = workspace
    ? "h-full min-h-0 min-w-0 overflow-hidden"
    : `${PAGE_GUTTER_CLASS} pb-6 ${contentMode === "flow" ? "min-h-full" : "h-full min-h-0"}`;
  const containerClasses = ["mx-auto w-full", contentWidth === "standard" ? "max-w-[1180px]" : "max-w-none", containerClassName]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={`mx-auto flex h-full min-h-0 w-full flex-col overflow-hidden ${className}`}>
      <div className={`shrink-0 ${PAGE_GUTTER_CLASS} ${containerClasses}`}>
        <Header
          miniTitle={miniTitle}
          title={title}
          titleMeta={titleMeta}
          leading={leading}
          titleIcon={titleIcon}
          variant={headerVariant}
          windowChrome={windowChrome}
          description={description}
          slot={slot}
        />
      </div>
      <div
        className={["min-h-0 flex-1", workspace ? "min-w-0 overflow-hidden" : scrollBody ? "stable-scrollbar overflow-y-auto" : "", bodyClassName].join(" ")}
      >
        <div
          className={`flex flex-col ${contentLayout} ${containerClasses} ${contentClassName}`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
