// UChatThreadHeader renders the sticky title bar for the shared chat thread UI.
export function UChatThreadHeader({ title }: { title: string }) {
  return (
    <div className="mira-window-workspace-header-region absolute inset-x-0 top-0 z-20 border-b border-border/70 bg-surface-secondary">
      <div className="flex h-[var(--mira-workspace-header-height)] w-full items-center px-4 sm:px-6 lg:px-8 xl:px-10">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-text-primary">
            {title}
          </div>
        </div>
      </div>
    </div>
  );
}
