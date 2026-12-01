export function WindowChromeRegion({
  className = "",
}: {
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={["mira-window-drag-region mira-window-chrome-region shrink-0", className]
        .filter(Boolean)
        .join(" ")}
    />
  );
}
