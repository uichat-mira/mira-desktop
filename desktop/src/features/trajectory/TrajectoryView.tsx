import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { useTrajectoryPages } from "./useTrajectoryPages";
import { ArrowLeft, ChevronRight, MessageSquareText, RefreshCw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import Badge, { type BadgeVariant } from "@/shared/ui/Badge";
import Select from "@/shared/ui/Select";
import type { TrajectoryBinding, TrajectoryRow, TrajectoryContent } from "@ui-chat-mira/core/trajectory";
import { listRuns, readDetail } from "./api";
import { useRead, useTrajectoryObservation } from "./useTrajectory";
import { useTrajectoryNavigation } from "./navigation";
import { matchesTarget, type TrajectoryTarget } from "./identity";
import "./trajectory.css";

type RunBinding = TrajectoryBinding & {status:string};

const key = "app.workbench.trajectory.";
const kindVariant: Record<TrajectoryRow["kind"], BadgeVariant> = {
  model: "primary", generation: "primary", tool: "warning", receipt: "neutral", child: "success",
};
const failed = (row: TrajectoryRow) => ["failed", "error", "uncertain", "aborted"].includes(row.status);
const label = (row: TrajectoryRow) => row.nativeTool ?? row.toolId ?? row.model ?? row.textPreview ?? "#" + row.order;

function Status({ loading, error, retry }: { loading: boolean; error: boolean; retry: () => void }) {
  const { t } = useTranslation();
  return error ? <div role="alert" className="p-4 text-center text-sm text-danger-text">{t(key + "error")} <Button variant="ghost" size="xs" onClick={retry}>{t(key + "refresh")}</Button></div>
    : loading ? <div role="status" className="p-4 text-center text-xs text-text-secondary">{t(key + "loading")}</div> : null;
}

function Content({ value, title }: { value: TrajectoryContent; title: string }) {
  const { t } = useTranslation();
  return <section className="space-y-1">
    <h4 className="text-xs font-medium text-text-secondary">{title}</h4>
    {value.state === "available" ? <pre className="whitespace-pre-wrap break-all rounded-ui-control bg-surface-secondary p-2 text-xs">{value.preview === "" ? t(key + "emptyContent") : value.preview}</pre>
      : <p className="text-xs text-text-tertiary">{t(key + value.state)}</p>}
    {value.truncated && <p className="text-xs text-text-secondary">{t(key + "truncated")}</p>}
    {!!value.omittedNonTextBlocks && <p className="text-xs text-text-secondary">{t(key + "omitted", { count: value.omittedNonTextBlocks })}</p>}
  </section>;
}

function RowDetail({ run, conversationId, row, revision, onClose, onChild, initialContent = false }: {
  run: RunBinding; conversationId: number; row: TrajectoryRow; revision: number; onClose: () => void; onChild: (id: number) => void; initialContent?: boolean;
}) {
  const { t } = useTranslation();
  const navigation=useTrajectoryNavigation();
  const location=navigation?.locationKind(run,row);
  const cancelLocate = navigation?.cancelLocate;
  useLayoutEffect(() => cancelLocate, [cancelLocate]);
  const [tab, setTab] = useState<"overview" | "content">(initialContent && (row.kind==="tool"||row.kind==="receipt")?"content":"overview");
  const [retry, setRetry] = useState(0);
  const hasContent = row.kind === "tool" || row.kind === "receipt";
  const result = useRead(row.id, revision + retry, signal => readDetail(run, conversationId, row.id, signal), hasContent && tab === "content");
  const facts: [string, string | number | undefined][] = [
    ["status", t(key + "statuses." + row.status, { defaultValue: row.status })],
    ["conversation", row.conversationId],
    ["parentTask", row.parentTaskId],
    ["provider", row.provider],
    ["model", row.model],
    ["tokens", row.kind === "model" ? row.reportedTokens ?? t(key + "unknown") : undefined],
    ["started", row.startedAt === undefined ? undefined : new Date(row.startedAt).toLocaleString()],
    ["ended", row.endedAt === undefined ? undefined : new Date(row.endedAt).toLocaleString()],
    ["duration", row.taskWallMs === undefined ? undefined : t(key + "seconds", { value: (row.taskWallMs / 1000).toFixed(2) })],
    ["diagnostics", row.diagnosticCodes?.join(", ") || undefined],
  ];
  return <div data-trajectory-detail-row={row.id} className="trajectory-detail flex min-h-0 min-w-0 flex-col overflow-hidden">
    <header className="flex items-center gap-2 border-b border-border px-3 py-1.5">
      <Badge variant={kindVariant[row.kind]}>{t(key + "kinds." + row.kind)}</Badge>
      <span className="min-w-0 flex-1 truncate text-xs font-medium">{label(row)}</span>
      {navigation && <Button variant="ghost" size="xs" disabled={!location} aria-label={t(key + (location==="message"?"locateMessage":"locateChat"))}
        title={t(key + (location==="message"?"locateMessage":"locateChat"))} onClick={()=>navigation.locate(run,row)}><MessageSquareText className="h-3.5 w-3.5"/></Button>}
      <Button variant="ghost" size="xs" aria-label={t(key + "closeDetail")} onClick={onClose}><X className="h-4 w-4"/></Button>
    </header>
    <div className="flex gap-1 border-b border-border px-2">
      {(hasContent ? ["overview", "content"] as const : ["overview"] as const).map(value =>
        <button key={value} type="button" aria-pressed={tab === value} onClick={() => setTab(value)}
          className={"border-b-2 px-3 py-2 text-xs focus-visible:outline-primary " + (tab === value ? "border-primary text-primary" : "border-transparent text-text-secondary")}>{t(key + value)}</button>)}
    </div>
    <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
      {tab === "overview" ? <>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          {facts.filter(([, value]) => value !== undefined).map(([name, value]) => <div key={name} className="contents">
            <dt className="text-text-tertiary">{t(key + name)}</dt><dd className="break-all">{value}</dd>
          </div>)}
        </dl>
        {row.textPreview !== undefined && <div className="whitespace-pre-wrap break-words">{row.textPreview}{row.textTruncated && <p className="text-text-tertiary">{t(key + "textTruncated")}</p>}</div>}
        {row.kind === "child" && <Button size="sm" variant="outline" onClick={() => onChild(row.conversationId)}>{t(key + "openChild")}<ChevronRight className="h-3 w-3"/></Button>}
        {hasContent && <Button size="sm" variant="outline" onClick={() => setTab("content")}>{t(key + "content")}</Button>}
      </> : <>
        <Status loading={result.loading && !result.data} error={result.failed} retry={() => setRetry(n => n + 1)}/>
        {result.data && <>
          <Content title={t(key + "arguments")} value={result.data.arguments}/>
          <Content title={t(key + "result")} value={result.data.result}/>
        </>}
      </>}
    </div>
  </div>;
}

function RunView({ run, refresh, target }: { run: RunBinding; refresh: number; target?:TrajectoryTarget }) {
  const [attempt, setAttempt] = useState(0);
  const observation = useTrajectoryObservation(run, attempt + refresh);
  const [conversations, setConversations] = useState([target?.conversationId??1]);
  const conversationId = conversations.at(-1)!;
  const [selected, setSelected] = useState<string|undefined>(target?.rowId);
  const goTo = (next: number[]) => { setConversations(next); setSelected(undefined); };
  const currentTarget = conversations.length === 1 && conversationId === target?.conversationId ? target : undefined;
  return <ConversationView key={conversationId} run={run} conversationId={conversationId}
    conversations={conversations} goTo={goTo} selected={selected} setSelected={setSelected}
    target={currentTarget} observation={observation} retryObservation={() => setAttempt(n => n + 1)}/>;
}

function ConversationView({ run, conversationId, conversations, goTo, selected, setSelected, target, observation, retryObservation }: {
  run: RunBinding; conversationId: number; conversations: number[]; goTo: (next: number[]) => void;
  selected?: string; setSelected: (id?: string) => void; target?: TrajectoryTarget;
  observation: ReturnType<typeof useTrajectoryObservation>; retryObservation: () => void;
}) {
  const { t } = useTranslation();
  const active = ["queued", "running", "waiting_approval", "waiting_user"].includes(run.status);
  const pages = useTrajectoryPages(run, conversationId, target ? target.order - 1 : undefined, observation.ready, observation.revision, active);
  const { rows, page: data, loading, failed: error } = pages;
  const row = rows.find(item => item.id === selected && (item.id !== target?.rowId || matchesTarget(item, target)));
  const scroller = useRef<HTMLElement | null>(null);
  const browsedFromTarget = useRef(false);
  const listVisible = () => !row || !!scroller.current?.clientHeight;
  const [atTop, setAtTop] = useState(true);
  const [atBottom, setAtBottom] = useState(false);
  useEffect(() => {
    if ((!selected || browsedFromTarget.current) && listVisible() && !loading && !error && atTop && pages.hasEarlier && data) pages.earlier();
  }, [selected, loading, error, atTop, pages.hasEarlier, data]);
  useEffect(() => {
    if (listVisible() && !loading && !error && atBottom && data?.nextAfter !== undefined) pages.next();
  }, [selected, loading, error, atBottom, data?.nextAfter]);
  const missedTarget = !!target && selected === target.rowId && !!data && !row && !loading;
  const revision = observation.revision;
  return <>
    <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-xs text-text-secondary">
      {conversations.length > 1 && <Button variant="ghost" size="xs" onClick={() => goTo(conversations.slice(0, -1))}><ArrowLeft className="h-3 w-3"/>{t(key + "back")}</Button>}
      {conversations.length===1&&conversationId!==1&&<Button variant="ghost" size="xs" onClick={()=>goTo([1])}><ArrowLeft className="h-3 w-3"/>{t(key + "main")}</Button>}
      <span className="flex-1 truncate">{conversationId === 1 ? t(key + "main") : t(key + "kinds.child") + " #" + conversationId}</span>
      {data && <span>{data.source === "live" ? t(key + "live") : t(key + "history")} · {data.reportedUsageTokens === null ? t(key + "unknown") : data.reportedUsageTokens.toLocaleString()} tok</span>}
      <Button variant="ghost" size="xs" aria-label={t(key + "refresh")} onClick={retryObservation}><RefreshCw className="h-3.5 w-3.5"/></Button>
    </div>
    {observation.disconnected && <div role="status" className="border-b border-border px-3 py-1.5 text-xs text-text-secondary">{t(key + "disconnected")}</div>}
    <div className="trajectory-layout min-h-0 flex-1" data-selected={!!row}>
      <div className="trajectory-list flex min-h-0 min-w-0 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2 text-[11px] text-text-tertiary">
          <span>{t(key + "loadedEvents")}</span>
          <span className="flex items-center gap-2">{data && loading && <span role="status">{t(key + "loading")}</span>}<span data-trajectory-loaded-count={rows.length}>{rows.length}</span></span>
        </div>
        <Status loading={!data && (!observation.ready || loading)} error={error} retry={retryObservation}/>
        {missedTarget && <p role="status" className="p-4 text-xs text-text-secondary">{t(key+"targetUnavailable")}</p>}
        {data && !rows.length && !loading && <p className="p-4 text-center text-xs text-text-tertiary">{t(key + "emptyEvents")}</p>}
        {rows.length > 0 && <Virtuoso data={rows} firstItemIndex={pages.firstItemIndex}
          style={{ flex: 1, minHeight: 0 }} data-trajectory-scroll
          computeItemKey={(_index, item) => item.id}
          defaultItemHeight={37}
          increaseViewportBy={120}
          initialTopMostItemIndex={active && !target && rows.length > 1 ? { index: "LAST", align: "end" } : 0}
          followOutput={active && !selected ? "auto" : false}
          scrollerRef={node => { scroller.current = node instanceof HTMLElement ? node : null; }}
          atTopStateChange={top => {
            if (!top && listVisible()) browsedFromTarget.current = true;
            setAtTop(top);
          }}
          atBottomStateChange={setAtBottom}
          onWheel={event => {
            if (event.deltaY < 0 && atTop && pages.hasEarlier && !error && listVisible()) pages.earlier();
          }}
          onKeyDown={event => {
            if (["ArrowUp", "PageUp", "Home"].includes(event.key) && atTop && pages.hasEarlier && !error && listVisible()) pages.earlier();
          }}
          startReached={() => {
            if ((!selected || browsedFromTarget.current) && listVisible() && !error && pages.hasEarlier) pages.earlier();
          }}
          endReached={() => { if (listVisible() && !error && data?.nextAfter !== undefined) pages.next(); }}
          itemContent={(_index, item) => <button type="button" data-trajectory-row={item.id} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}
            className={"flex w-full min-w-0 items-center gap-2 border-b border-border/60 px-3 py-2 text-left text-xs hover:bg-surface-secondary focus-visible:outline-primary " + (selected === item.id ? "bg-primary/10" : "")}>
            <Badge variant={failed(item) ? "danger" : kindVariant[item.kind]}>{t(key + "kinds." + item.kind)}</Badge>
            <span className="min-w-0 flex-1 truncate"><span className="font-mono">{label(item)}</span>{item.model && item.textPreview && <span className="ml-2 text-text-secondary">{item.textPreview}</span>}</span>
            <span className={"shrink-0 text-[11px] " + (failed(item) ? "text-danger-text" : "text-text-tertiary")}>{t(key + "statuses." + item.status, { defaultValue: item.status })}</span>
          </button>}/>}
      </div>
      {row && <RowDetail key={conversationId + ":" + row.id} run={run} conversationId={conversationId} row={row} revision={revision}
        onClose={() => setSelected(undefined)} onChild={id => goTo([...conversations, id])} initialContent={row.id===target?.rowId}/>}
    </div>
  </>;
}

export function TrajectoryView({threadId,threadRevision,target,targetStatus,onBrowse}:{
  threadId:string; threadRevision:string; target?:TrajectoryTarget; targetStatus?:string; onBrowse?:()=>void;
}) {
  const {t}=useTranslation();
  return <section data-trajectory-surface="" className="trajectory-surface flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-text-primary">
    {target?<><header className="flex shrink-0 items-center gap-2 border-b border-border p-2">
      <Button variant="ghost" size="xs" onClick={onBrowse}><ArrowLeft className="h-3 w-3"/>{t(key+"browseRuns")}</Button>
      <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">{target.rowId}</span>
      </header>
      {targetStatus===undefined?<p role="status" className="p-4 text-sm text-text-secondary">{t(key+"targetUnavailable")}</p>:
        <RunView key={target.requestId} run={{threadId:target.threadId,runId:target.runId,assistantMessageId:target.assistantMessageId,status:targetStatus}} refresh={0} target={target}/>}
      </>:<RunList threadId={threadId} threadRevision={threadRevision}/>}
  </section>;
}

function RunList({ threadId, threadRevision }: { threadId: string; threadRevision: string }) {
  const { t } = useTranslation();
  const [refresh, setRefresh] = useState(0);
  const [runCursors, setRunCursors] = useState<(string | undefined)[]>([undefined]);
  const cursor = runCursors.at(-1);
  const [chosen, setChosen] = useState<string>();
  const { data, loading, failed } = useRead(threadId + ":" + cursor, threadRevision + ":" + refresh, signal => listRuns(threadId, cursor, signal));
  const run = data?.runs.find(item => item.runId === chosen) ?? data?.runs[0];
  return <>
    <header className="flex shrink-0 items-center gap-2 border-b border-border p-2">
      <div className="min-w-0 flex-1">
        {run && <Select compact ariaLabel={t(key + "run")} value={run.runId} onChange={setChosen} options={data!.runs.map(item => ({ value: item.runId, label: new Date(item.createdAt).toLocaleString() + " · " + t(key + "statuses." + item.status, { defaultValue: item.status }) }))}/>}
        {!run && <span className="px-1 text-xs text-text-secondary">{t(key + "run")}</span>}
      </div>
      <Button size="xs" variant="ghost" aria-label={t(key + "refreshRuns")} onClick={() => setRefresh(n => n + 1)}><RefreshCw className="h-3.5 w-3.5"/></Button>
    </header>
    {(runCursors.length > 1 || data?.next) && <div className="flex justify-between border-b border-border px-2">
      <Button size="xs" variant="ghost" disabled={runCursors.length === 1} onClick={() => { setChosen(undefined); setRunCursors(p => p.slice(0, -1)); }}>{t(key + "newerRuns")}</Button>
      <Button size="xs" variant="ghost" disabled={!data?.next || loading} onClick={() => { if(data?.next) { setChosen(undefined); setRunCursors(p => [...p, data.next]); } }}>{t(key + "olderRuns")}</Button>
    </div>}
    <Status loading={loading && !data} error={failed} retry={() => setRefresh(n => n + 1)}/>
    {data && !run && <div className="p-5 text-center text-sm text-text-tertiary">{t(key + "emptyRuns")}</div>}
    {run && <RunView key={run.runId + ":" + run.assistantMessageId} run={run} refresh={refresh}/>}
  </>;
}
