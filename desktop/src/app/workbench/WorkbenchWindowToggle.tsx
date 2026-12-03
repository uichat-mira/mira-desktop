import { PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { useWorkbenchRuntime, useWorkbenchSelector } from "./react";

export function WorkbenchWindowToggle() {
  const { t } = useTranslation();
  const location = useLocation();
  const runtime = useWorkbenchRuntime();
  const visible = useWorkbenchSelector((state) => state.auxiliaryVisible);
  const isChatRoute =
    location.pathname === "/" || location.pathname.startsWith("/chat");

  if (!isChatRoute) {
    return null;
  }

  const label = visible
    ? t("app.workbench.hideAuxiliary")
    : t("app.workbench.showAuxiliary");

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={visible}
      onClick={() => runtime.toggleAuxiliary()}
      className={[
        "mira-workbench-window-toggle mira-window-no-drag fixed z-[70]",
        "inline-flex h-8 w-8 items-center justify-center rounded-[9px] border",
        "transition-[background-color,border-color,color,opacity,transform] duration-200",
        "ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25",
        visible
          ? "border-border bg-surface-primary text-text-primary shadow-shadow-sm"
          : "border-border/70 bg-surface-primary/75 text-text-secondary shadow-[0_1px_2px_rgba(15,23,42,0.05)] hover:border-border hover:bg-surface-primary hover:text-text-primary",
        "active:scale-[0.96]",
      ].join(" ")}
    >
      <PanelRight
        className="h-[18px] w-[18px] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
        strokeWidth={1.8}
        style={{ transform: visible ? "translateX(0)" : "translateX(1px)" }}
      />
    </button>
  );
}
