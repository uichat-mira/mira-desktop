import { useEffect, useState, type ReactNode } from "react";
import { History, MessageSquareText, UserRound, X } from "lucide-react";
import type { MemoryRecord } from "@/shared/api/memory";
import { IconButton } from "@/shared/ui/Button";
import Drawer from "@/shared/ui/Drawer";

export type MemoryGroup = "all" | "about" | "shared";

export function inGroup(record: MemoryRecord, group: MemoryGroup) {
  return group === "all" || (record.kind === "preference") === (group === "about");
}

type Props = {
  records: MemoryRecord[];
  selected?: MemoryRecord;
  onSelect: (id?: string) => void;
  disabled: boolean;
  en: boolean;
  sourceTitle?: string;
  actions: ReactNode;
  original: ReactNode;
  feedback: ReactNode;
  empty: ReactNode;
};

const narrowQuery = "(max-width: 830px)";

export function MemoryWorkbench({
  records,
  selected,
  onSelect,
  disabled,
  en,
  sourceTitle,
  actions,
  original,
  feedback,
  empty,
}: Props) {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(narrowQuery).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(narrowQuery);
    const update = () => setNarrow(query.matches);
    query?.addEventListener("change", update);
    return () => query?.removeEventListener("change", update);
  }, []);
  const close = () => onSelect(undefined);
  const say = (cn: string, english: string) => (en ? english : cn);
  const date = (stamp: string, full = false) => {
    const value = new Date(stamp);
    return value.toLocaleDateString(en ? "en-US" : "zh-CN", {
      year: full || value.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
      month: "short",
      day: "numeric",
    });
  };
  const origin = (record: MemoryRecord) =>
    record.origin === "manual"
      ? say("手动记下", "Manual")
      : record.origin === "conversation"
        ? say("来自对话", "Chat")
        : say("来源未知", "Unknown");
  const title =
    selected?.kind === "preference" ? say("关于你", "About you") : say("共同经历", "Shared experiences");
  const closeLabel = say("关闭详情", "Close details");
  const details = selected && (
    <div key={selected.id} className="min-w-0 [overflow-wrap:anywhere]">
      <p className="whitespace-pre-wrap font-serif text-lg leading-[1.9] text-text-primary xl:text-xl">
        {selected.content}
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-2">{actions}</div>
      <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-5 gap-y-3 border-t border-border pt-5 text-sm [&_dt]:text-text-tertiary">
        <dt>{say("记下时间", "Created")}</dt>
        <dd>{date(selected.createdAt, true)}</dd>
        {selected.updatedAt && (
          <>
            <dt>{say("最近更新", "Updated")}</dt>
            <dd>{date(selected.updatedAt, true)}</dd>
          </>
        )}
        <dt>{say("记忆来源", "Source")}</dt>
        <dd>{selected.origin === "manual" ? say("由你记下", "Added by you") : origin(selected)}</dd>
      </dl>
      {original && (
        <div className="mt-6 space-y-3 border-t border-border pt-5">
          {sourceTitle && (
            <div className="flex items-start gap-2 text-sm font-medium">
              <MessageSquareText size={16} className="mt-0.5 shrink-0 text-text-secondary" />
              {sourceTitle}
            </div>
          )}
          {original}
        </div>
      )}
    </div>
  );
  const columns = "flex w-full items-center gap-3 px-2 text-left sm:gap-5 sm:px-3";
  return (
    <>
      <div className="flex min-h-0 flex-1 border-t border-border">
        <div className="stable-scrollbar min-w-0 flex-1 overflow-y-auto">
          <div
            className={
              columns +
              " sticky top-0 z-10 border-b border-border bg-surface-primary py-3 text-xs text-text-tertiary"
            }
          >
            <span className="flex-1">{say("记忆内容", "Memory")}</span>
            <span className="hidden w-20 lg:block">{say("来源", "Source")}</span>
            <span className="w-20">{say("记下日期", "Created")}</span>
          </div>
          {empty}
          {records.map((record) => {
            const active = selected?.id === record.id;
            const Icon = record.kind === "preference" ? UserRound : History;
            return (
              <button
                type="button"
                key={record.id}
                aria-expanded={active}
                disabled={disabled}
                onClick={() => onSelect(active ? undefined : record.id)}
                className={
                  columns +
                  " border-b border-border/70 py-4 text-sm focus-visible:outline-offset-[-2px] " +
                  (active
                    ? "bg-primary/10 shadow-[inset_2px_0_0_currentColor] text-primary"
                    : "text-text-tertiary hover:bg-surface-soft")
                }
              >
                <span className="flex min-w-0 flex-1 items-center gap-3">
                  <Icon size={16} className="shrink-0" aria-hidden />
                  <span className="line-clamp-2 whitespace-pre-wrap leading-6 text-text-primary [overflow-wrap:anywhere]">
                    {record.content}
                  </span>
                </span>
                <span className="hidden w-20 shrink-0 text-xs lg:block">{origin(record)}</span>
                <time className="w-20 shrink-0 text-xs tabular-nums" dateTime={record.createdAt}>
                  {date(record.createdAt)}
                </time>
              </button>
            );
          })}
        </div>
        {narrow ? (
          <Drawer
            open={!!selected}
            onClose={close}
            header={title}
            footer={selected && feedback}
            width={420}
            closeLabel={closeLabel}
            closeMaskLabel={say("关闭遮罩并返回列表", "Dismiss overlay and return to list")}
          >
            {details}
          </Drawer>
        ) : (
          selected && (
            <aside
              key={selected.id}
              aria-label={title}
              className="stable-scrollbar ml-4 w-[36%] min-w-[300px] overflow-y-auto border-l border-border py-4 pl-6 pr-1"
            >
              <div className="mb-6 flex items-center justify-between text-sm text-text-secondary">
                {title}
                <IconButton ariaLabel={closeLabel} onClick={close}>
                  <X size={16} />
                </IconButton>
              </div>
              {details}
            </aside>
          )
        )}
      </div>
      {(!narrow || !selected) && feedback}
    </>
  );
}
