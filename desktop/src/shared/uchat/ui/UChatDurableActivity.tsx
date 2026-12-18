"use client";

import { DocumentSources } from "./DocumentSources";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { UChatProcessDisclosure, useProcessDisclosureChoice } from "./UChatProcessDisclosure";
import { useTranslation } from "react-i18next";
import {
  AlertCircle, Check, ChevronRight, Circle, Clock3,
  FileText, GitBranch, Globe, LoaderCircle, Square, Terminal, Wrench,
} from "lucide-react";
import {
  flattenActivity, nestActivity,
  type ActivityAnchor, type ActivityNode, type ChildAnchor, type RunOutcome,
} from "./durableActivityPresentation";

type OwnerLabels = ReadonlyMap<number, { ordinal: number; owner: ChildAnchor }>;
const statusKey = "chat.thread.durableActivity.status.";
const labelKey = "chat.thread.durableActivity.";
const activeStatuses = new Set(["started", "running", "approval_resumed", "requested", "waiting", "approval_wait"]);
const issueStatuses = new Set(["failed", "cancelled", "uncertain", "approval_wait"]);
const toolLabels: Record<string, string> = {
  read: "read", list: "list", edit: "edit", write: "write",
  web_search: "search", web_fetch: "fetch", terminal: "terminal",
  delegate_task: "delegate", unavailable_tool: "unavailable",
};

function StatusIcon({ status }: { status: string }) {
  const props = { className: "size-3.5 shrink-0", "aria-hidden": true as const };
  if (status === "completed" || status === "answered")
    return <Check {...props} className="size-3.5 shrink-0 text-success-text" />;
  if (status === "cancelled") return <Square {...props} />;
  if (issueStatuses.has(status) || ["blocked", "unanswered", "budget_exhausted"].includes(status))
    return <AlertCircle {...props} className="size-3.5 shrink-0 text-warning-text" />;
  if (status === "started" || status === "running" || status === "approval_resumed")
    return <LoaderCircle {...props} className="size-3.5 shrink-0 motion-safe:animate-spin text-text-secondary" />;
  if (status === "waiting" || status === "requested") return <Clock3 {...props} />;
  return <Circle {...props} />;
}

function ToolIcon({ toolId }: { toolId: string }) {
  const Icon = ["read", "list", "edit", "write"].includes(toolId) ? FileText
    : ["web_search", "web_fetch"].includes(toolId) ? Globe
    : toolId === "terminal" ? Terminal
    : toolId === "delegate_task" ? GitBranch : Wrench;
  return <Icon className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />;
}

function ActivityCounts({ items }: { items: ActivityAnchor[] }) {
  const { t } = useTranslation();
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-text-tertiary">
      {[...counts].map(([status, count]) => (
        <span key={status} className={issueStatuses.has(status) ? "text-warning-text" : undefined}>
          {count} {t(statusKey + status)}
        </span>
      ))}
    </span>
  );
}

type ActivityFocus = {activityId: string; requestId: number};
type ActivityAction = (item:ActivityAnchor)=>ReactNode;
function ActivityRow({ node, owners, nested = false, focus, action }: {
  node: ActivityNode; owners: OwnerLabels; nested?: boolean; focus?: ActivityFocus; action?: ActivityAction;
}) {
  const { t } = useTranslation();
  const { item, children } = node;
  const knownOwner = owners.get(item.conversationId);
  const owner = item.kind === "child" || (knownOwner &&
    knownOwner.owner.parentConversationId === item.parentConversationId &&
    knownOwner.owner.parentTaskId === item.parentTaskId) ? knownOwner : undefined;
  const parent = item.kind === "child" && item.parentConversationId !== undefined ? owners.get(item.parentConversationId) : undefined;
  const descendantItems = flattenActivity(children);
  const defaultOpen = item.kind === "child" && (activeStatuses.has(item.status) || descendantItems.some(i => issueStatuses.has(i.status)));
  const [open, setOpenOverride] = useProcessDisclosureChoice("child:" + item.id, defaultOpen);
  const canExpand = children.length > 0;
  const revealsTarget = !!focus && descendantItems.some(child=>child.id===focus.activityId);
  useLayoutEffect(()=>{if(revealsTarget)setOpenOverride(true);},[focus?.requestId,revealsTarget]);
  const ownerLabel = !nested && (item.kind === "tool" ? owner : parent);
  const name = item.kind === "child"
    ? t(labelKey + "child", { number: owner?.ordinal ?? "" })
    : Object.hasOwn(toolLabels, item.toolId) ? t(labelKey + "tool." + toolLabels[item.toolId]) : item.toolId;
  const status = t(statusKey + item.status);
  const row = (
    <>
      {item.kind === "child" ? <GitBranch className="size-3.5 shrink-0 text-text-tertiary" aria-hidden="true" /> : <ToolIcon toolId={item.toolId} />}
      <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
        {ownerLabel && <span className="text-text-tertiary">{t(labelKey + "child", { number: ownerLabel.ordinal })} / </span>}
        {name}
      </span>
      <span className="flex max-w-[50%] shrink-0 items-center gap-1.5 break-words text-[11px] text-text-secondary [overflow-wrap:anywhere]">
        <StatusIcon status={item.status} /><span>{status}</span>
      </span>
      {canExpand && <ChevronRight className={`size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-100 ${open ? "rotate-90" : ""}`} aria-hidden="true" />}
    </>
  );
  const rowClass = "flex min-h-7 w-full min-w-0 items-start gap-2 rounded-ui-control px-1.5 py-1 text-left text-xs leading-5 text-text-secondary";
  return (
    <div tabIndex={-1} className="min-w-0 rounded-ui-control focus:outline-none" data-durable-activity-id={item.id} data-durable-status={item.status} data-durable-conversation={item.conversationId}>
      <div className="flex min-w-0 items-start">
      {canExpand ? (
        <button type="button" aria-expanded={open} aria-label={name + " · " + status}
          className={rowClass + " hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"}
          onClick={() => setOpenOverride(!open)}>{row}</button>
      ) : <div className={rowClass}>{row}</div>}
      {action?.(item)}
      </div>
      {item.kind === "tool" && item.sources?.length ? <DocumentSources sources={item.sources} /> : null}
      {canExpand && !open && <div className="pb-1 pl-7"><ActivityCounts items={descendantItems} /></div>}
      {canExpand && (
        <UChatProcessDisclosure open={open} immediate={revealsTarget}>
          <div className="ml-3 min-w-0 border-l border-border/70 pl-2">
            {children.map(child => <ActivityRow key={child.item.id} node={child} owners={owners} nested focus={focus} action={action} />)}
          </div>
        </UChatProcessDisclosure>
      )}
    </div>
  );
}

export function UChatDurableActivity({ items, owners, focus, action, running = false }: { items: ActivityAnchor[]; owners: OwnerLabels; focus?: ActivityFocus; action?: ActivityAction; running?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useProcessDisclosureChoice("group:" + items[0]?.id, true);
  const nodes = nestActivity(items);
  const revealsTarget=!!focus&&items.some(item=>item.id===focus.activityId);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const followTail = useRef(running);
  useLayoutEffect(() => {
    if (revealsTarget) {
      // Exact native-ID navigation must win over automatic tail following.
      followTail.current = false;
      setOpen(true);
    }
  }, [focus?.requestId, revealsTarget]);
  useLayoutEffect(() => {
    const body = viewport.current;
    const rows = content.current;
    if (!running || !open || !body || !rows) return;
    const follow = () => {
      if (followTail.current && body.clientHeight > 0) body.scrollTop = body.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(body);
    observer.observe(rows);
    return () => observer.disconnect();
  }, [running, open]);
  return (
    <section data-durable-activity-group={items[0]?.id} className="my-2 min-w-0 max-w-full text-text-secondary">
      {items.length > 1 && (
        <button type="button" aria-expanded={open}
          className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-ui-control px-1.5 py-1 text-left text-xs hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          onClick={() => setOpen(!open)}>
          <ChevronRight className={`size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-100 ${open ? "rotate-90" : ""}`} aria-hidden="true" />
          <span className="font-medium">{t(labelKey + "title", { count: items.length })}</span>
          {!open && <ActivityCounts items={items} />}
        </button>
      )}
      <UChatProcessDisclosure open={open || items.length === 1} immediate={revealsTarget}>
        <div ref={viewport} data-uchat-process-viewport
          tabIndex={items.length > 1 ? 0 : undefined}
          aria-label={items.length > 1 ? t(labelKey + "title", { count: items.length }) : undefined}
          className="min-w-0 max-h-[min(400px,50vh)] overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/20"
          onScroll={() => {
            const body = viewport.current;
            if (body && body.clientHeight > 0)
              followTail.current = body.scrollHeight - body.clientHeight - body.scrollTop <= 2;
          }}>
          <div ref={content} className="min-w-0">
            {nodes.map(node => <ActivityRow key={node.item.id} node={node} owners={owners} focus={focus} action={action} />)}
          </div>
        </div>
      </UChatProcessDisclosure>
    </section>
  );
}

export function UChatDurableOutcomeLabel({ item }: { item: RunOutcome }) {
  const { t } = useTranslation();
  const status=t(labelKey + (item.reason ? "outcome." + item.reason : "outcome." + item.status));
  let duration: string | undefined;
  if (item.elapsedMs !== undefined) {
    if (item.elapsedMs < 1000) duration = t(labelKey + "elapsedUnderSecond");
    else {
      const total = Math.round(item.elapsedMs / 1000);
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor(total % 3600 / 60);
      const seconds = total % 60;
      duration = [
        hours ? t(labelKey + "elapsedHours", { count: hours }) : "",
        minutes ? t(labelKey + "elapsedMinutes", { count: minutes }) : "",
        seconds ? t(labelKey + "elapsedSeconds", { count: seconds }) : "",
      ].filter(Boolean).join(" ");
    }
  }
  return <span data-durable-elapsed-ms={item.elapsedMs}>{duration===undefined?status:t(labelKey+"outcomeWithElapsed",{status,duration})}</span>;
}

export function UChatDurableOutcome({ item }: { item: RunOutcome }) {
  const { t } = useTranslation();
  return (
    <div data-durable-outcome={item.status} className="my-2 flex min-w-0 flex-wrap items-center gap-2 text-xs text-text-secondary">
      <StatusIcon status={item.status} />
      <UChatDurableOutcomeLabel item={item} />
      {item.reason === "output_limit" && <>
        {item.outputTokens !== undefined && <span>{t(labelKey+"generatedTokens", {count:item.outputTokens})}</span>}
        {item.outputLimit !== undefined && <span>{t(labelKey+"modelLimit", {count:item.outputLimit})}</span>}
        <a href="#/settings/providers" className="text-primary hover:underline">{t(labelKey+"modelSettings")}</a>
      </>}
      {item.effectsUncertain && <span className="break-words text-warning-text">{t(labelKey + "effectsUncertain")}</span>}
    </div>
  );
}
