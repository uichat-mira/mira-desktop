import Divider from "@/shared/ui/Divider";
import { WindowChromeRegion } from "./WindowChromeRegion";

export default function PageHeader({
  miniTitle,
  title,
  titleMeta,
  leading,
  titleIcon,
  variant = "standard",
  windowChrome = false,
  description,
  slot,
}: {
  miniTitle?: string;
  title: string;
  titleMeta?: React.ReactNode;
  leading?: React.ReactNode;
  titleIcon?: React.ReactNode;
  variant?: "standard" | "workbench";
  windowChrome?: boolean;
  description?: string;
  slot?: React.ReactNode;
}) {
  if (variant === "workbench") {
    return (
      <div className="mira-window-drag-region flex min-h-16 shrink-0 items-center gap-4 bg-transparent py-2">
        {leading ? (
          <div className="mira-window-no-drag flex shrink-0 items-center gap-2">{leading}</div>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {titleIcon ? <span className="inline-flex size-5 shrink-0 items-center justify-center text-icon-secondary [&_svg]:size-5" aria-hidden="true">{titleIcon}</span> : null}
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              <h3 className="font-serif text-xl leading-7 font-semibold text-text-primary">{title}</h3>
              {miniTitle && miniTitle !== title ? (
                <span className="text-xs font-medium uppercase tracking-[0.12em] text-text-tertiary">{miniTitle}</span>
              ) : null}
              {titleMeta ? <div className="mira-window-no-drag shrink-0">{titleMeta}</div> : null}
            </div>
            {description ? <p className="truncate text-xs leading-5 text-text-secondary">{description}</p> : null}
          </div>
        </div>
        {slot ? <div className="mira-window-no-drag shrink-0">{slot}</div> : null}
      </div>
    );
  }
  return (
    <div className={windowChrome ? "shrink-0 bg-transparent" : "mira-window-drag-region shrink-0 bg-transparent pt-2"}>
      {windowChrome ? <WindowChromeRegion className="w-full" /> : null}
      <div className="space-y-2">
        {miniTitle ? (
          <div className="text-xs font-medium uppercase tracking-[0.12em] text-text-tertiary">
            {miniTitle}
          </div>
        ) : null}
        <div className="flex w-full items-start gap-3 sm:gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {leading ? (
                <div className="mira-window-no-drag flex shrink-0 items-center gap-2">{leading}</div>
              ) : null}
              {titleIcon ? <span className="inline-flex size-5 shrink-0 items-center justify-center text-icon-secondary [&_svg]:size-5" aria-hidden="true">{titleIcon}</span> : null}
              <h3 className="font-serif text-xl font-bold text-text-primary">
                {title}
              </h3>
              {titleMeta ? (
                <div className="mira-window-no-drag shrink-0">{titleMeta}</div>
              ) : null}
            </div>
            {description ? (
              <p className="max-w-2xl text-sm leading-6 text-text-secondary">
                {description}
              </p>
            ) : null}
          </div>
          {slot ? (
            <div className="mira-window-no-drag shrink-0 self-end sm:ml-auto">
              {slot}
            </div>
          ) : null}
        </div>
        <Divider />
      </div>
    </div>
  );
}
