import { PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { useWorkbenchRuntime, useWorkbenchSelector } from "./react";

export function WorkbenchWindowToggle() {
  const { t } = useTranslation();
  const location = useLocation();
  const runtime = useWorkbenchRuntime();
  const activeSurfaceId = useWorkbenchSelector(
    (state) => state.auxiliaryGroup.activeSurfaceId,
  );
  const visible = useWorkbenchSelector((state) => state.auxiliaryVisible);
  const isChatRoute =
    location.pathname === "/" || location.pathname.startsWith("/chat");

  if (!isChatRoute) {
    return null;
  }

  const disabled = !activeSurfaceId;
  const label = visible
    ? t("app.workbench.hideAuxiliary")
    : t("app.workbench.showAuxiliary");

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={visible}
      disabled={disabled}
      onClick={() => runtime.toggleAuxiliary()}
      className={[
        "mira-workbench-window-toggle mira-window-no-drag fixed z-[70]",
        "inline-flex h-8 w-8 items-center justify-center rounded-[9px] border",
        "transition-[background-color,border-color,color,opacity,transform] duration-200",
        "ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25",
        visible
          ? "border-border/80 bg-surface-primary/90 text-text-primary shadow-shadow-sm"
          : "border-transparent bg-transparent text-text-tertiary hover:bg-surface-primary/75 hover:text-text-primary",
        disabled ? "cursor-default opacity-35" : "active:scale-[0.96]",
      ].join(" ")}
    >
      <PanelRight
        className="h-[17px] w-[17px] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
        strokeWidth={1.8}
        style={{ transform: visible ? "translateX(0)" : "translateX(1px)" }}
      />
    </button>
  );
}
