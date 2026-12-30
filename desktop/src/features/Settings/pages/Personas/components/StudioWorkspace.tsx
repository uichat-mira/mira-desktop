import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelLeft, PanelRight } from "lucide-react";
import { IconButton } from "@/shared/ui/Button";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

type Pane = "library" | "editor" | "preview";
interface Props {
  library: (returnToEditor: () => void) => ReactNode;
  children: ReactNode;
  preview: ReactNode;
  selectedId: string;
  previewOpen: boolean;
  previewRequest: number;
}

// Measure only the available settings body. The app navigation and window
// chrome can consume different amounts of the same viewport.
export default function StudioWorkspace({ library, children, preview, selectedId, previewOpen, previewRequest }: Props) {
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

  const compact = width < 710;
  const wide = width >= 990;
  const withPreview = !!preview && (compact ? pane === "preview" : wide ? !previewHidden : previewOpen && !previewHidden);
  const withLibrary = compact ? pane === "library" : !libraryHidden && (wide || !withPreview);
  const withEditor = !compact || (!withLibrary && !withPreview);

  return (
    <div ref={host} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-ui-panel border border-border">
      <div className="flex shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-border bg-surface-secondary px-2 py-1.5">
        {compact ? (
          <SegmentedTabs<Pane> size="sm" value={pane} onChange={setPane}
            items={[
              { value: "library", label: t("library.title") },
              { value: "editor", label: t("studio.edit") },
              ...(preview ? [{ value: "preview" as const, label: t("actions.preview") }] : []),
            ]} />
        ) : (
          <>
            <IconButton size="sm" styleType="ghost" aria-pressed={withLibrary} ariaLabel={t("studio.toggleLibrary")} title={t("studio.toggleLibrary")}
              onClick={() => {
                if (!wide && withPreview) hidePreview(true);
                hideLibrary(withLibrary);
              }}><PanelLeft className="size-4" /></IconButton>
            <span className="truncate text-xs text-text-tertiary">{t("page.description")}</span>
            {preview && (wide || previewOpen) && (
              <IconButton size="sm" styleType="ghost" aria-pressed={withPreview} ariaLabel={t("studio.togglePreview")} title={t("studio.togglePreview")}
                onClick={() => hidePreview(withPreview)}><PanelRight className="size-4" /></IconButton>
            )}
          </>
        )}
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className={!withLibrary ? "hidden" : compact ? "flex w-full min-w-0 flex-col" : "flex w-[21%] min-w-[195px] max-w-[260px] flex-col border-r border-border"}>
          {library(() => setPane("editor"))}
        </div>
        <div className={withEditor ? "flex min-w-0 flex-1 flex-col" : "hidden"}>{children}</div>
        <div className={!withPreview ? "hidden" : compact ? "flex min-w-0 flex-1 flex-col" : "flex w-[32%] min-w-[320px] max-w-[490px] flex-col border-l border-border bg-surface-secondary"}>
          {preview}
        </div>
      </div>
    </div>
  );
}
