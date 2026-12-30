import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PanelLeft, PanelRight } from "lucide-react";
import { IconButton } from "@/shared/ui/Button";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { PAGE_GUTTER_CLASS } from "@/app/Layouts/AppPageLayout";
import SettingsPageLayout from "../../../components/SettingsPageLayout";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

type Pane = "library" | "editor" | "preview";
interface Props {
  actions?: (iconOnly: boolean) => ReactNode;
  library: (returnToEditor: () => void) => ReactNode;
  children: ReactNode;
  preview: ReactNode;
  selectedId: string;
  previewOpen: boolean;
  onPreview: () => void;
  previewRequest: number;
}

const libraryKey = "mira:studio:library-collapsed";
const twoColumnWidth = 750;
const threeColumnWidth = 1040;

// Measure only the available settings body. The app navigation and window
// chrome can consume different amounts of the same viewport.
export default function StudioWorkspace({ actions, library, children, preview, selectedId, previewOpen, previewRequest, onPreview }: Props) {
  const t = useRoleTranslation();
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [pane, setPane] = useState<Pane>("editor");
  const [libraryHidden, hideLibrary] = useState(() => sessionStorage.getItem(libraryKey) === "1");
  const [previewHidden, hidePreview] = useState(false);
  const [trialPairOnly, setTrialPairOnly] = useState(false);

  useLayoutEffect(() => {
    const node = host.current!;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width;
      setWidth(next);
      // When trial and editor share a smaller window, widening it should
      // expand the document, not reinsert a sidebar in the middle of typing.
      if (next > 0 && next < twoColumnWidth) hideLibrary(true);
      if (next > 0 && next < threeColumnWidth) setTrialPairOnly(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setPane(previewOpen ? "preview" : "editor");
    hidePreview(false);
    setTrialPairOnly(host.current!.clientWidth < threeColumnWidth);
  }, [previewOpen, selectedId, previewRequest]);

  const compact = width < twoColumnWidth;
  const wide = width >= threeColumnWidth;
  const withPreview = !!preview && previewOpen && (compact ? pane === "preview" : !previewHidden);
  const withLibrary = compact ? pane === "library" : (!libraryHidden || pane === "library") && (!withPreview || (wide && !trialPairOnly));
  const withEditor = !compact || (!withLibrary && !withPreview);

  function toggleLibrary() {
    if (!withLibrary) {
      if (withPreview && !wide) hidePreview(true);
      setTrialPairOnly(false);
    }
    hideLibrary(withLibrary);
    sessionStorage.setItem(libraryKey, withLibrary ? "1" : "0");
    setPane(withLibrary ? "editor" : "library");
  }

  function selectPane(next: Pane) {
    if (next === "preview") {
      if (!previewOpen) return onPreview();
      setTrialPairOnly(!wide);
    }
    setPane(next);
    hidePreview(next !== "preview");
  }

  const controls = (
    <div className="flex items-center gap-2">
      {!compact && (
        <>
          <IconButton size="sm" styleType="ghost" aria-pressed={withLibrary}
            ariaLabel={t("studio.toggleLibrary")} title={t("studio.toggleLibrary")}
            onClick={toggleLibrary}><PanelLeft className="size-4" /></IconButton>
          {preview && previewOpen && (
            <IconButton size="sm" styleType="ghost" aria-pressed={withPreview}
              ariaLabel={t("studio.togglePreview")} title={t("studio.togglePreview")}
              onClick={() => selectPane(withPreview ? "editor" : "preview")}><PanelRight className="size-4" /></IconButton>
          )}
        </>
      )}
      {actions?.(width < 340)}
    </div>
  );

  return (
    <SettingsPageLayout contentMode="workspace" contentClassName={`${PAGE_GUTTER_CLASS} pt-4`} miniTitle={compact ? "" : t("page.miniTitle")} title={t("page.title")}
      titleMeta={wide && <span className="text-xs text-text-tertiary">{t("page.description")}</span>}
      slot={controls}>
      <div ref={host} className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden [contain:inline-size]">
        {compact && (
          <div className="shrink-0 overflow-x-auto border-b border-border pb-2">
            <SegmentedTabs<Pane> size="sm" value={pane} onChange={selectPane}
              items={[
                { value: "library", label: t("library.title") },
                { value: "editor", label: t("studio.edit") },
                ...(preview ? [{ value: "preview" as const, label: t("actions.preview") }] : []),
              ]} />
          </div>
        )}
        <div className="flex min-h-0 w-full min-w-0 flex-1">
          <div className={!withLibrary ? "hidden" : compact ? "flex w-full min-w-0 flex-col" : "flex w-[clamp(208px,22%,260px)] min-w-0 flex-none flex-col border-r border-border"}>
            {library(() => selectPane("editor"))}
          </div>
          <div data-compact={compact} className={withEditor ? "group/studio flex min-w-0 flex-1 flex-col" : "hidden"}>{children}</div>
          <div className={!withPreview ? "hidden" : compact ? "flex min-w-0 flex-1 flex-col" : "flex w-[clamp(320px,30%,384px)] min-w-0 flex-none flex-col border-l border-border bg-surface-secondary"}>
            {preview}
          </div>
        </div>
      </div>
    </SettingsPageLayout>
  );
}
