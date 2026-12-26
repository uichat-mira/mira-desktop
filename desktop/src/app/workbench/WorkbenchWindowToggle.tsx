import { PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWorkbenchRuntime, useWorkbenchSelector } from "./react";

export function WorkbenchWindowToggle() {
  const { t } = useTranslation();
  const runtime = useWorkbenchRuntime();
  const visible = useWorkbenchSelector((state) => state.auxiliaryVisible);

  if (visible) {
    return null;
  }

  const label = t("app.workbench.showAuxiliary");

  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={false}
      onClick={() => runtime.setAuxiliaryVisible(true)}
      className={[
        "mira-workbench-window-toggle mira-window-no-drag",
        "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]",
        "bg-transparent text-text-secondary",
        "transition-[background-color,color,opacity,transform] duration-200",
        "ease-[cubic-bezier(0.22,1,0.36,1)]",
        "hover:bg-surface-primary hover:text-text-primary",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25",
        "active:scale-[0.96]",
      ].join(" ")}
    >
      <PanelRight className="h-[15px] w-[15px]" strokeWidth={1.8} />
    </button>
  );
}
