"use client";

import React from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { Check, ChevronRight } from "lucide-react";

type DropdownMenuItemData = {
  id: string;
  label: string;
  title?: string;
  disabled?: boolean;
  leadingIcon?: React.ReactNode;
  trailingText?: string;
  checked?: boolean;
  selected?: boolean;
  tone?: "default" | "danger";
  children?: DropdownMenuItemData[];
  panel?: React.ReactNode;
};

type DropdownMenuProps = {
  trigger: React.ReactNode;
  items: DropdownMenuItemData[];
  onSelect: (item: DropdownMenuItemData) => void;
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

const contentClassName =
  "z-[260] min-w-[11rem] overflow-hidden rounded-ui-overlay border border-border bg-surface-elevated p-1 shadow-shadow-lg";

const itemClassName =
  "group relative flex w-full cursor-default items-center justify-between gap-3 rounded-ui-control px-2.5 py-2 text-left text-sm outline-none transition-colors duration-150 data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

const submenuContentClassName =
  "z-[270] min-w-[12rem] overflow-hidden rounded-ui-overlay border border-border bg-surface-elevated p-1 shadow-shadow-lg";

function MenuItem({
  item,
  onSelect,
}: {
  item: DropdownMenuItemData;
  onSelect: (item: DropdownMenuItemData) => void;
}) {
  const itemToneClassName =
    item.tone === "danger"
      ? "text-danger-text data-[highlighted]:bg-primary/10"
      : "text-text-primary data-[highlighted]:bg-surface-secondary";

  const itemSelectedClassName = item.selected
    ? "bg-surface-secondary"
    : "";

  if (item.panel || item.children?.length) {
    return (
      <DropdownMenuPrimitive.Sub>
        <DropdownMenuPrimitive.SubTrigger
          onPointerLeave={item.panel ? event => event.preventDefault() : undefined}
          disabled={item.disabled}
          className={`${itemClassName} ${itemToneClassName} ${itemSelectedClassName}`}
          title={item.title ?? item.label}
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            {item.leadingIcon ? (
              <span className="shrink-0 text-icon-secondary">{item.leadingIcon}</span>
            ) : null}
            <span className="truncate">{item.label}</span>
          </span>
          {item.trailingText && <span className="ml-auto max-w-[min(12rem,42vw)] truncate text-[13px] text-text-secondary">{item.trailingText}</span>}
          <ChevronRight className="h-4 w-4 shrink-0 text-icon-tertiary" />
        </DropdownMenuPrimitive.SubTrigger>

        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.SubContent
            sideOffset={8}
            alignOffset={-4}
            collisionPadding={12}
            className={item.panel ? submenuContentClassName + " flex min-w-0 flex-col p-0" : submenuContentClassName}
            style={item.panel ? { width: "min(320px, var(--radix-dropdown-menu-content-available-width))", maxHeight: "min(340px, var(--radix-dropdown-menu-content-available-height))" } : undefined}
            onEscapeKeyDown={event => { if (event.isComposing) event.preventDefault(); }}
          >
            {item.panel ?? item.children?.map((child) => (
              <MenuItem key={child.id} item={child} onSelect={onSelect} />
            ))}
          </DropdownMenuPrimitive.SubContent>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Sub>
    );
  }

  return (
    <DropdownMenuPrimitive.Item
      disabled={item.disabled}
      onSelect={() => onSelect(item)}
      className={`${itemClassName} ${itemToneClassName} ${itemSelectedClassName}`}
      title={item.title ?? item.label}
    >
      <span className="inline-flex min-w-0 items-center gap-2">
        {item.leadingIcon ? (
          <span className="shrink-0 text-icon-secondary">{item.leadingIcon}</span>
        ) : null}
        <span className="truncate">{item.label}</span>
      </span>

      <span className={`ml-3 inline-flex shrink-0 items-center gap-2 text-[11px] ${item.tone === "danger" ? "text-danger-text/80" : "text-text-tertiary"}`}>
        {item.trailingText ? <span>{item.trailingText}</span> : null}
        {item.checked ? <Check className="h-3.5 w-3.5 text-primary" /> : null}
      </span>
    </DropdownMenuPrimitive.Item>
  );
}

export default function DropdownMenu({
  trigger,
  items,
  onSelect,
  align = "start",
  side = "bottom",
  sideOffset = 8,
  open,
  onOpenChange,
}: DropdownMenuProps) {
  return (
    <DropdownMenuPrimitive.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenuPrimitive.Trigger asChild>
        {trigger}
      </DropdownMenuPrimitive.Trigger>

      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          align={align}
          side={side}
          sideOffset={sideOffset}
          collisionPadding={12}
          className={contentClassName}
        >
          {items.map((item) => (
            <MenuItem key={item.id} item={item} onSelect={onSelect} />
          ))}
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}
