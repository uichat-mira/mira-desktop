import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarClock, CalendarDays, ChevronRight, History, List, Monitor, Plus, RefreshCw } from "lucide-react";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import { Button, IconButton } from "@/shared/ui/Button";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { overview, type Plan } from "./api";
import { useScheduleLabels } from "./labels";
import { wording as tr } from "./timing";
import { purposes, PurposeMark, type PlanActions } from "./schedulePresentation";
import ScheduleTable from "./ScheduleTable";
import ScheduleCalendar from "./ScheduleCalendar";

type Props = PlanActions & {
  onSelect: (id: string) => void;
  selectedId?: string;
  accountKey?: string;
  revision: number;
  panel?: ReactNode;
  lockSelection?: boolean;
  notice?: string;
  focusId?: string;
  onReload: () => void;
  error?: string;
};

export function ScheduleFrame({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  const l = useScheduleLabels();
  return (
    <AppPageLayout
      title={l.title}
      contentWidth="full"
      headerVariant="workbench"
      scrollBody={false}
      contentClassName="pt-0"
      slot={actions}
      titleMeta={
        <span
          title={l.condition}
          className="hidden items-center gap-1.5 border-l border-border pl-3 text-xs text-text-tertiary lg:inline-flex"
        >
          <Monitor className="size-3.5" />
          {l.device}
        </span>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col border-t border-border">{children}</div>
    </AppPageLayout>
  );
}

function Empty({ edit }: Pick<Props, "edit">) {
  const l = useScheduleLabels();
  const hints = {
    reminder: tr("到点提醒，不调用模型", "Notify without a model"),
    report: tr("按要求整理一份草稿", "Prepare a private draft"),
    morning: tr("每天开始前梳理重点", "Start the day with a briefing"),
    monitor: tr("文件有变化时再分析", "Analyze changes in a file"),
  };
  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
      <div className="m-auto w-full max-w-2xl py-10 text-center">
        <CalendarClock aria-hidden className="mx-auto mb-5 size-10 text-icon-secondary" strokeWidth={1.4} />
        <h2 className="font-serif text-xl font-semibold">{l.empty}</h2>
        <p className="mb-7 mt-2 text-sm text-text-secondary">{l.emptyHint}</p>
        <div className="grid gap-x-6 sm:grid-cols-2">
          {purposes.map((p) => (
            <button
              type="button"
              key={p}
              onClick={() => edit(undefined, p)}
              className="flex items-center gap-3 border-t border-border px-2 py-4 text-left hover:bg-surface-soft focus-visible:ring-2 focus-visible:ring-primary/20"
            >
              <PurposeMark purpose={p} />
              <span className="flex-1 text-sm font-medium">
                {l[p]}
                <span className="mt-1 block text-xs font-normal text-text-secondary">{hints[p]}</span>
              </span>
              <ChevronRight className="size-4 text-icon-secondary" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

type Mode = "list" | "calendar";
export function ScheduleList(props: Props) {
  const { edit, results, busy, notice, error, panel, lockSelection, revision, focusId, accountKey } = props;
  const l = useScheduleLabels();
  const pref = "mira.schedules.view." + (accountKey ?? "local");
  const [mode, setMode] = useState<Mode>(() =>
    !focusId && localStorage.getItem(pref) === "calendar" ? "calendar" : "list",
  );
  const [plans, setPlans] = useState<Plan[]>();
  const [loadedRevision, setLoadedRevision] = useState(-1);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const current = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setReading(true);
    setFailed(false);
    void overview(request.signal)
      .then(
        (data) => {
          if (!request.signal.aborted) {
            setPlans(data);
            setLoadedRevision(revision);
          }
        },
        () => {
          if (!request.signal.aborted) setFailed(true);
        },
      )
      .finally(() => {
        if (!request.signal.aborted) setReading(false);
      });
  }, [revision]);
  useEffect(() => {
    reload();
    window.addEventListener("focus", reload);
    return () => {
      current.current?.abort();
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  const locked = busy || !!lockSelection;
  function refresh() {
    props.onReload();
    reload();
  }
  const actions = (
    <div className="flex items-center gap-1 md:gap-2">
      <SegmentedTabs<Mode>
        size="sm"
        value={mode}
        onChange={(v) => {
          if (locked || v === mode) return;
          localStorage.setItem(pref, v);
          setMode(v);
        }}
        items={[
          {
            value: "list",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <List className="size-3.5" />
                {tr("列表", "List")}
              </span>
            ),
          },
          {
            value: "calendar",
            label: (
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays className="size-3.5" />
                {tr("日历", "Calendar")}
              </span>
            ),
          },
        ]}
      />
      <IconButton size="sm" ariaLabel={l.refresh} disabled={locked || reading} onClick={refresh}>
        <RefreshCw className="size-4" />
      </IconButton>
      <Button size="sm" variant="ghost" aria-label={l.recent} disabled={locked} onClick={() => results()}>
        <History className="size-4" />
        <span className="hidden md:inline">{l.recent}</span>
      </Button>
      <Button size="sm" variant="primary" aria-label={l.add} disabled={locked} onClick={() => edit()}>
        <Plus className="size-4" />
        <span className="hidden sm:inline">{l.add}</span>
      </Button>
    </div>
  );
  const shared = {
    visible: !panel && loadedRevision === revision,
    edit,
    results,
    act: props.act,
    onSelect: props.onSelect,
    selectedId: props.selectedId,
    focusId,
    busy: locked || reading || failed || loadedRevision !== revision,
  };
  return (
    <ScheduleFrame actions={panel ? undefined : actions}>
      {panel && <div className="min-h-0 flex-1 pt-3">{panel}</div>}
      <div hidden={!!panel} className={panel ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        {notice && (
          <p role="status" className="pt-2 text-xs text-success-text">
            {notice}
          </p>
        )}
        {(failed || error) && (
          <div className="flex items-center justify-between gap-2 py-2">
            <span role="alert" className="text-sm text-danger-text">
              {failed ? l.loadError : error}
            </span>
            <Button size="xs" disabled={reading || locked} onClick={refresh}>
              {l.retry}
            </Button>
          </div>
        )}
        {!plans && !failed && (
          <p role="status" className="py-6 text-center text-xs text-text-secondary">
            {l.load}
          </p>
        )}
        {plans && plans.length === 0 && !failed && <Empty edit={edit} />}
        {plans &&
          plans.length > 0 &&
          (mode === "list" ? (
            <ScheduleTable {...shared} plans={plans} />
          ) : (
            <ScheduleCalendar {...shared} plans={plans} onRefresh={refresh} />
          ))}
      </div>
    </ScheduleFrame>
  );
}
