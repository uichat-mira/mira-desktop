import type { ReactNode } from "react";

export type AtlasPillTone = "success" | "warning" | "danger" | "neutral" | "info";

const toneClassNames: Record<AtlasPillTone, { dot: string; text: string }> = {
  success: { dot: "bg-success", text: "text-success-text" },
  warning: { dot: "bg-warning", text: "text-warning-text" },
  danger: { dot: "bg-danger", text: "text-danger-text" },
  neutral: { dot: "bg-text-tertiary", text: "text-text-tertiary" },
  info: { dot: "bg-info", text: "text-info-text" },
};

export function AtlasPill({
  tone,
  children,
}: {
  tone: AtlasPillTone;
  children: ReactNode;
}) {
  const styles = toneClassNames[tone];
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-xs ${styles.text}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${styles.dot}`} aria-hidden="true" />
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}
