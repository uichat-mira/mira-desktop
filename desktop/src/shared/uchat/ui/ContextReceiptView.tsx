"use client";

import type { ContextReceipt } from "@ui-chat-mira/core/durable-events";
import { ChevronDown } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useProcessDisclosureChoice } from "./UChatProcessDisclosure";

const key = "chat.thread.contextReceipt.";

function ReceiptDetails({ receipt }: { receipt: ContextReceipt }) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.resolvedLanguage);
  const number = (value: number | undefined, fallback = "unreported") =>
    value === undefined ? t(key + fallback) : format.format(value);
  const capacity = (value: number | undefined, source: ContextReceipt["windowSource"]) =>
    value ? format.format(value) + " · " + t(key + "source." + source) : t(key + "unknown");

  function group(title: string, rows: [keyof ContextReceipt, string][]) {
    return (
      <div className="min-w-0">
        <p className="mb-1 font-medium text-text-primary">{t(key + title)}</p>
        <dl className="space-y-0.5">
          {rows.map(([field, value]) => (
            <div className="flex justify-between gap-x-2 [overflow-wrap:anywhere]" key={field}>
              <dt className="min-w-0">{t(key + field)}</dt>
              <dd className="min-w-0 text-right tabular-nums text-text-primary">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  return (
    <div className="space-y-2 border-l border-border pl-3 text-text-secondary">
      <p>{t(key + "scope")}</p>
      {receipt.reduction && <p className="font-medium">{t(key + "reason." + receipt.reduction)}</p>}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-x-6 gap-y-3">
        {group("limits", [
          ["window", capacity(receipt.window, receipt.windowSource)],
          ["modelMax", capacity(receipt.modelMax, receipt.outputSource)],
          ["requested", number(receipt.requested, "auto")],
          ["wire", number(receipt.wire, "notSent")],
        ])}
        {group("usage", [
          ["usedInput", number(receipt.usedInput)],
          ["usedOutput", number(receipt.usedOutput)],
        ])}
        {group("request", [
          ["input", number(receipt.input)],
          ["tools", number(receipt.tools)],
          ["schemas", number(receipt.schemas)],
          ["toolLimit", number(receipt.toolLimit, "auto")],
          ["thinking", number(receipt.thinking)],
          ["answer", number(receipt.answer)],
        ])}
        {group("assembly", [
          ["current", number(receipt.current)],
          ["history", number(receipt.history)],
          ["persona", number(receipt.persona)],
          ["memory", number(receipt.memory)],
          ["background", number(receipt.background)],
          ["flexible", number(receipt.flexible)],
          ["omitted", number(receipt.omitted)],
        ])}
      </div>
    </div>
  );
}

export function ContextReceiptView({ receipt }: { receipt: ContextReceipt }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useProcessDisclosureChoice("context-receipt", false);
  const id = useId();
  return (
    <div className="mt-1 min-w-0 text-chat-trace leading-5">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="flex min-h-7 max-w-full flex-wrap items-center gap-x-1 text-left text-text-tertiary hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
        {t(key + "title")}
        {receipt.deficit !== undefined && (
          <span className="text-warning-text [overflow-wrap:anywhere]">
            {t(key + "shortfall", { amount: receipt.deficit.toLocaleString(i18n.resolvedLanguage) })}
          </span>
        )}
        <ChevronDown className={`size-3.5 shrink-0 ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      <div id={id} role="region" aria-label={t(key + "title")} hidden={!open} tabIndex={open ? 0 : -1}
        className="max-h-[min(400px,50vh)] overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/30">
        {open && <ReceiptDetails receipt={receipt} />}
      </div>
    </div>
  );
}
