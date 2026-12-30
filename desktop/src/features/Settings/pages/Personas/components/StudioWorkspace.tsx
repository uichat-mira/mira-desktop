import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelLeft, PanelRight } from "lucide-react";
import { IconButton } from "@/shared/ui/Button";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { PAGE_GUTTER_CLASS } from "@/app/Layouts/AppPageLayout";
import SettingsPageLayout from "../../../components/SettingsPageLayout";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

type Pane = "library" | "editor" | "preview";
interface Props {
  actions?: ReactNode;
  library: (returnToEditor: () => void) => ReactNode;
  children: ReactNode;
  preview: ReactNode;
  selectedId: string;
  previewOpen: boolean;
  previewRequest: number;
}

// Measure only the available settings body. The app navigation and window
// chrome can consume different amounts of the same viewport.
export default function StudioWorkspace({ actions, library, children, preview, selectedId, previewOpen, previewRequest }: Props) {
  const t = useRoleTranslation();
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [pane, setPane] = useState<Pane>("editor");
  const [libraryHidden, hideLibrary] = useState(false);
  const [previewHidden, hidePreview] = useState(false);
  useLayoutEffect(() => {
    const node = host.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setPane(previewOpen ? "preview" : "editor");
    if (previewOpen) hidePreview(false);
  }, [previewOpen, selectedId, previewRequest]);

  // Budget the actual settings body after both navigation rails. With the
  // preview open, keep room for editing before adding a third column.
  const compact = width < 750;
  const wide = width >= 1040;
  const withPreview = !!preview && (compact ? pane === "preview" : wide ? !previewHidden : previewOpen && !previewHidden);
  const withLibrary = compact ? pane === "library" : !libraryHidden && (wide || !withPreview);
  const withEditor = !compact || (!withLibrary && !withPreview);

  const controls = (
    <div className="flex items-center gap-2">
      {!compact && (
        <>
          <IconButton size="sm" styleType="ghost" aria-pressed={withLibrary}
            ariaLabel={t("studio.toggleLibrary")} title={t("studio.toggleLibrary")}
            onClick={() => {
              if (!wide && withPreview) hidePreview(true);
              hideLibrary(withLibrary);
            }}><PanelLeft className="size-4" /></IconButton>
          {preview && (wide || previewOpen) && (
            <IconButton size="sm" styleType="ghost" aria-pressed={withPreview}
              ariaLabel={t("studio.togglePreview")} title={t("studio.togglePreview")}
              onClick={() => hidePreview(withPreview)}><PanelRight className="size-4" /></IconButton>
          )}
        </>
      )}
      {actions}
    </div>
  );

  return (
    <SettingsPageLayout contentMode="workspace" contentClassName={`${PAGE_GUTTER_CLASS} pt-4`} miniTitle={t("page.miniTitle")} title={t("page.title")}
      titleMeta={wide && <span className="text-xs text-text-tertiary">{t("page.description")}</span>}
      slot={controls}>
      <div ref={host} className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden [contain:inline-size]">
        {compact && (
          <div className="shrink-0 overflow-x-auto border-b border-border pb-2">
            <SegmentedTabs<Pane> size="sm" value={pane} onChange={setPane}
              items={[
                { value: "library", label: t("library.title") },
                { value: "editor", label: t("studio.edit") },
                ...(preview ? [{ value: "preview" as const, label: t("actions.preview") }] : []),
              ]} />
          </div>
        )}
        <div className="flex min-h-0 w-full min-w-0 flex-1">
          <div className={!withLibrary ? "hidden" : compact ? "flex w-full min-w-0 flex-col" : "flex w-[clamp(208px,22%,260px)] min-w-0 flex-none flex-col border-r border-border"}>
            {library(() => setPane("editor"))}
          </div>
          <div className={withEditor ? "flex min-w-0 flex-1 flex-col" : "hidden"}>{children}</div>
          <div className={!withPreview ? "hidden" : compact ? "flex min-w-0 flex-1 flex-col" : "flex w-[clamp(320px,30%,384px)] min-w-0 flex-none flex-col border-l border-border bg-surface-secondary"}>
            {preview}
          </div>
        </div>
      </div>
    </SettingsPageLayout>
  );
}
