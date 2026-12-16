import { useEffect, useId, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Check, ChevronDown } from "lucide-react";

export type GroupedSearchOption = {
  value: string;
  label: string;
  keywords?: string[];
};

export type GroupedSearchGroup = {
  id: string;
  label?: string;
  options: GroupedSearchOption[];
};

type Props = {
  ariaLabel: string;
  value: string;
  selectedLabel: string;
  groups: GroupedSearchGroup[];
  searchPlaceholder: string;
  emptyText: string;
  disabled?: boolean;
  onChange: (value: string) => void;
};

export default function GroupedSearchSelect({
  ariaLabel, value, selectedLabel, groups, searchPlaceholder, emptyText, disabled, onChange,
}: Props) {
  const [open, setOpen] = useState(false);

  const choose = (next: string) => {
    setOpen(false);
    if (next !== value) onChange(next);
  };
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <button type="button" aria-label={ariaLabel} title={selectedLabel} disabled={disabled}
        onKeyDown={event => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="inline-flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-ui-control border border-border bg-surface-primary px-2.5 text-left text-[13px] text-text-primary shadow-shadow-sm outline-none transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 disabled:cursor-not-allowed disabled:bg-surface-secondary disabled:text-text-tertiary">
        <span className="min-w-0 truncate">{selectedLabel}</span>
        <ChevronDown className="h-4 w-4 shrink-0 text-icon-secondary" />
      </button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="end" sideOffset={6} collisionPadding={8} aria-label={ariaLabel}
        onOpenAutoFocus={event => event.preventDefault()}
        onEscapeKeyDown={event => { if (event.isComposing) event.preventDefault(); }}
        className="z-[240] flex min-w-[var(--radix-popover-trigger-width)] flex-col overflow-hidden rounded-ui-surface border border-border bg-surface-elevated shadow-shadow-lg"
        style={{ width: "min(320px, var(--radix-popover-content-available-width))", maxWidth: "var(--radix-popover-content-available-width)", maxHeight: "min(340px, var(--radix-popover-content-available-height))" }}>
        <GroupedSearchPanel {...{ariaLabel, groups, searchPlaceholder, emptyText, value}} onChange={choose} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function GroupedSearchPanel({ ariaLabel, groups, searchPlaceholder, emptyText, value, onChange: choose }:
  Pick<Props, "ariaLabel" | "groups" | "searchPlaceholder" | "emptyText" | "value" | "onChange">) {
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<number | null>(null);

  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Radix places keyboard focus on the submenu at mount.
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const activeOption = useRef<HTMLDivElement>(null);
  const listId = useId();

  const term = query.trim().toLowerCase();
  const filtered = groups.map(group => ({
    ...group,
    options: group.options.filter(option => !term ||
      [group.label ?? "", option.label, ...(option.keywords ?? [])].some(text => text.toLowerCase().includes(term))),
  })).filter(group => group.options.length > 0);
  const visible = filtered.flatMap(group => group.options);
  const selected = visible.findIndex(option => option.value === value);
  const active = Math.min(highlighted ?? Math.max(0, selected), visible.length - 1);

  useEffect(() => {
    activeOption.current?.scrollIntoView?.({ block: "nearest" });
  }, [active, query]);

  let index = 0;
  return <>
        <div className="shrink-0 border-b border-border px-2 py-1.5">
          <input ref={input} type="text" role="combobox" aria-label={searchPlaceholder} aria-autocomplete="list" aria-expanded={true} autoFocus
            aria-controls={listId} aria-activedescendant={active >= 0 ? listId + "-" + active : undefined}
            placeholder={searchPlaceholder} value={query}
            onChange={event => { setQuery(event.target.value); setHighlighted(0); }}
            onKeyDown={event => {
              if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation();
              if (event.nativeEvent.isComposing) return;
              if ((event.key === "ArrowDown" || event.key === "ArrowUp") && visible.length) {
                event.preventDefault();
                setHighlighted((active + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length);
              } else if (event.key === "Enter" && active >= 0) {
                event.preventDefault();
                choose(visible[active].value);
              }
            }}
            className="h-7 w-full bg-transparent px-1 text-[13px] text-text-primary outline-none placeholder:text-text-tertiary" />
        </div>
        <div id={listId} role="listbox" aria-label={ariaLabel} className="min-h-0 overflow-y-auto overscroll-contain p-1">
          {filtered.map(group => <div key={group.id} role={group.label ? "group" : undefined} aria-label={group.label}>
            {group.label && <div aria-hidden="true" className="sticky top-0 z-10 bg-surface-elevated px-2 py-1 text-xs text-text-tertiary">{group.label}</div>}
            {group.options.map(option => {
              const at = index++;
              const checked = option.value === value;
              return <div key={option.value} id={listId + "-" + at} role="option" aria-selected={checked}
                ref={at === active ? activeOption : undefined} title={option.label}
                onMouseMove={() => setHighlighted(at)}
                onMouseDown={event => event.preventDefault()}
                onClick={() => choose(option.value)}
                className={"flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded-ui-control px-2 py-1.5 text-[13px] text-text-primary " + (at === active || checked ? "bg-surface-secondary" : "")}>
                <span className="min-w-0 truncate">{option.label}</span>
                {checked && <Check className="h-4 w-4 shrink-0 text-primary" />}
              </div>;
            })}
          </div>)}
        </div>
        {visible.length === 0 && <div role="status" className="px-3 py-4 text-center text-xs text-text-secondary">{emptyText}</div>}
  </>;
}
