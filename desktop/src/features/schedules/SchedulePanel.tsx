import type { ReactNode } from "react";

// This is a page section, not an overlay. The body scrolls independently
// so the editor's review and confirmation actions stay within reach.
export function SchedulePanel({ title, actions, footer, children }: {
  title: string;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-1 pb-3">
        <h2 className="min-w-0 break-words text-heading-2 font-semibold">{title}</h2>
        {actions}
      </header>
      <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto px-1 py-4">
        {children}
      </div>
      {footer && (
        <div className="shrink-0 border-t border-border px-1 pt-3">{footer}</div>
      )}
    </section>
  );
}
