export function WindowChromeRegion({
  className = "",
  variant = "surface",
}: {
  className?: string;
  variant?: "surface" | "global";
}) {
  const regionClassName =
    variant === "global"
      ? "mira-window-global-chrome-region"
      : "mira-window-chrome-region";

  return (
    <div
      aria-hidden="true"
      className={["mira-window-drag-region shrink-0", regionClassName, className]
        .filter(Boolean)
        .join(" ")}
    />
  );
}
