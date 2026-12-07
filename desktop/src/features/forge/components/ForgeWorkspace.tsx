import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  CircleAlert,
  FileClock,
  GitBranch,
  Hammer,
  ListTodo,
  Menu,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Terminal,
} from "lucide-react";
import {
  Badge,
  Button,
  Drawer,
  IconButton,
  Modal,
} from "@/shared/ui";
import type {
  ForgeRegisterProjectValues,
  ForgeRuntimeRecord,
  ForgeTask,
  ForgeWorkspaceSnapshot,
} from "../types";
import { ForgeBuilderResultCard } from "./workspace/ForgeBuilderResultCard";
import {
  ForgeDispatchModal,
  type ForgeBuilderChoice,
} from "./workspace/ForgeDispatchModal";
import { ForgeRegisterProjectModal } from "./workspace/ForgeRegisterProjectModal";
import { ForgeRuntimePanel } from "./workspace/ForgeRuntimePanel";
import { ForgeTaskContext } from "./workspace/ForgeTaskContext";
import { ForgeTaskList } from "./workspace/ForgeTaskList";
import { builderLabel } from "./workspace/presentation";

const runViewAction = (
  action: void | Promise<void> | undefined,
) => {
  void Promise.resolve(action).catch(() => undefined);
};

export interface ForgeWorkspaceProps {
  snapshot?: ForgeWorkspaceSnapshot | null;
  busy?: boolean;
  onBackToChat?: () => void;
  onRefresh?: () => void | Promise<void>;
  onSelectProject?: (projectId: string) => void | Promise<void>;
  onSelectTask?: (taskId: string) => void | Promise<void>;
  onRegisterProject?: (
    values: ForgeRegisterProjectValues,
  ) => void | Promise<void>;
  onSendMessage?: (value: string) => void | Promise<void>;
  onDispatch?: (
    task: ForgeTask,
    builder: "opencode" | "piagent" | "codex",
  ) => void | Promise<void>;
  onCancel?: (runtime: ForgeRuntimeRecord) => void | Promise<void>;
  onIntegrate?: (task: ForgeTask) => void | Promise<void>;
  onSwitchView?: () => void;
}

export function ForgeWorkspace({
  snapshot,
  busy = false,
  onBackToChat,
  onRefresh,
  onSelectProject,
  onSelectTask,
  onRegisterProject,
  onSendMessage,
  onDispatch,
  onCancel,
  onIntegrate,
  onSwitchView,
}: ForgeWorkspaceProps) {
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [taskListOpen, setTaskListOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [runtimePanel, setRuntimePanel] = useState<
    "summary" | "inspector" | "events" | null
  >(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [messageText, setMessageText] = useState("");
  const [builderChoice, setBuilderChoice] =
    useState<ForgeBuilderChoice>("codex");

  const selectedTask = useMemo(
    () =>
      snapshot?.tasks.find(
        (task) => task.id === snapshot.selectedTaskId,
      ) ??
      snapshot?.tasks[0] ??
      null,
    [snapshot],
  );
  const activeRuntime = snapshot?.runtimes.find(
    (runtime) =>
      runtime.state === "starting" || runtime.state === "running",
  );

  useEffect(() => {
    const choices = snapshot?.builderChoices ?? [];
    if (!choices.length || choices.includes(builderChoice)) return;
    setBuilderChoice(choices.includes("codex") ? "codex" : choices[0]);
  }, [builderChoice, snapshot?.builderChoices]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen(true);
      } else if (modifier && event.key.toLowerCase() === "p") {
        event.preventDefault();
        if (selectedTask) setDispatchOpen(true);
      } else if (modifier && event.key.toLowerCase() === "e") {
        event.preventDefault();
        setRuntimePanel("events");
      } else if (event.key === "Escape") {
        setCommandOpen(false);
        setDispatchOpen(false);
        setRegisterOpen(false);
        setRuntimePanel(null);
        setContextOpen(false);
        setTaskListOpen(false);
        setMobileRailOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedTask]);

  const submitMessage = async () => {
    const value = messageText.trim();
    if (!value || !onSendMessage) return;
    try {
      await onSendMessage(value);
      setMessageText("");
    } catch {
      // The orchestration hook owns user-visible error reporting.
    }
  };

  const sidebar = (
    <aside
      className="flex w-12 shrink-0 flex-col overflow-hidden border-r border-border bg-surface-primary md:w-60"
      aria-label="Project Rail"
    >
      <div className="flex shrink-0 flex-col gap-1 px-1.5 py-2 md:px-3">
        <div className="flex min-w-0 items-center gap-2 px-1 py-1">
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-ui-control bg-ink text-xs font-semibold text-text-inverted">淬</span>
          <span className="hidden min-w-0 truncate font-serif text-lg md:block">淬行</span>
        </div>
        <nav aria-label="Forge workspace actions" className="flex flex-col gap-1">
          {onBackToChat ? (
            <Button size="sm" variant="ghost" aria-label="Back to chat" title="Back to chat" className="w-full !px-0 md:justify-start md:!px-2" onClick={onBackToChat}>
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span className="hidden md:inline">Back to chat</span>
            </Button>
          ) : null}
          {snapshot?.projects.length ? (
            <>
              <Button size="sm" variant="ghost" aria-label="Open project rail" title="Projects" className="w-full !px-0 md:hidden" onClick={() => setMobileRailOpen(true)}>
                <Menu className="h-4 w-4" />
              </Button>
              {activeRuntime ? (
                <Button size="sm" variant="ghost" title={`${builderLabel(activeRuntime.builder)} · ${activeRuntime.taskId}`} aria-label="Active Builder" className="w-full min-w-0 !px-0 md:justify-start md:!px-2" onClick={() => setRuntimePanel("summary")}>
                  <Hammer className="h-4 w-4 shrink-0" />
                  <span className="hidden min-w-0 truncate md:inline">{builderLabel(activeRuntime.builder)} · {activeRuntime.taskId}</span>
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" aria-label={`${snapshot.activeRuntimeCount} active`} title={`${snapshot.activeRuntimeCount} active`} className="w-full !px-0 md:justify-start md:!px-2" onClick={() => setRuntimePanel("summary")}>
                <Activity className="h-4 w-4 shrink-0" />
                <span className="hidden md:inline">{snapshot.activeRuntimeCount} active</span>
              </Button>
              <Button size="sm" variant="ghost" aria-label={`${snapshot.attentionCount} attention`} title={`${snapshot.attentionCount} attention`} className="w-full !px-0 md:justify-start md:!px-2" onClick={() => setRuntimePanel("inspector")}>
                <CircleAlert className="h-4 w-4 shrink-0" />
                <span className="hidden md:inline">{snapshot.attentionCount} attention</span>
              </Button>
              <Button size="sm" variant="ghost" aria-label="Command palette" title="Command palette" className="w-full !px-0 md:justify-start md:!px-2" onClick={() => setCommandOpen(true)}>
                <Search className="h-4 w-4 shrink-0" />
                <span className="hidden md:inline">Command palette</span>
              </Button>
            </>
          ) : null}
          {onSwitchView ? (
            <Button size="sm" variant="ghost" aria-label="终端" title="终端" className="w-full !px-0 md:justify-start md:!px-2" onClick={onSwitchView}>
              <Terminal className="h-4 w-4 shrink-0" />
              <span className="hidden md:inline">终端</span>
            </Button>
          ) : null}
          {!snapshot?.projects.length ? (
            <Button size="sm" variant="ghost" aria-label="Register project" title="Register project" className="w-full !px-0 md:justify-start md:!px-2" onClick={() => setRegisterOpen(true)}>
              <Plus className="h-4 w-4 shrink-0" />
              <span className="hidden md:inline">Register project</span>
            </Button>
          ) : null}
        </nav>
      </div>
      {snapshot?.projects.length ? (
        <>
          <div className="hidden h-10 shrink-0 items-center justify-between px-3 md:flex">
            <span className="text-caption text-text-tertiary">PROJECTS</span>
            <IconButton
              ariaLabel="Register project"
              size="sm"
              onClick={() => setRegisterOpen(true)}
            >
              <Plus className="h-4 w-4" />
            </IconButton>
          </div>
          <div className="stable-scrollbar hidden min-h-0 flex-1 overflow-y-auto p-2 md:block">
            {snapshot.projects.map((project) => (
              <button
                key={project.id}
                type="button"
                aria-pressed={project.id === snapshot.selectedProjectId}
                onClick={() => runViewAction(onSelectProject?.(project.id))}
                className={
                  "mb-1 flex w-full items-center gap-2 rounded-ui-control px-2 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 " +
                  (project.id === snapshot.selectedProjectId
                    ? "bg-surface-secondary text-text-primary"
                    : "text-text-secondary hover:bg-surface-secondary")
                }
              >
                <span
                  className={
                    "h-2 w-2 rounded-full " +
                    (project.attentionCount
                      ? "bg-danger"
                      : project.activeRuntimeCount
                        ? "bg-primary"
                        : "bg-success")
                  }
                />
                <span className="min-w-0 flex-1 truncate">{project.name}</span>
                {project.activeRuntimeCount ? (
                  <span className="font-mono text-[11px] text-primary">
                    {project.activeRuntimeCount}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </aside>
  );

  if (!snapshot || snapshot.projects.length === 0) {
    return (
      <div className="flex h-full min-h-0 bg-surface-secondary text-text-primary">
        {sidebar}
        <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
          <section className="max-w-md text-center">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-primary/10 text-primary">
              <GitBranch className="h-5 w-5" />
            </div>
            <h1 className="mt-5 font-serif text-3xl">淬行</h1>
            <p className="mt-3 text-sm leading-6 text-text-secondary">
              Register a local repository to open the Main Thread,
              repository tasks, Builder dispatch, and runtime review flow.
            </p>
            <Button
              className="mt-6"
              variant="primary"
              onClick={() => setRegisterOpen(true)}
            >
              <Plus className="h-4 w-4" />
              Register project
            </Button>
          </section>
        </main>
        <ForgeRegisterProjectModal
          open={registerOpen}
          busy={busy}
          onClose={() => setRegisterOpen(false)}
          onSubmit={async (values) => {
            if (!onRegisterProject) return;
            await onRegisterProject(values);
          }}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-secondary text-text-primary">
      <div className="flex min-h-0 flex-1">
        {sidebar}

        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-border bg-surface-secondary px-4 py-3 sm:px-7">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-serif text-xl">Main Thread</h1>
                {snapshot.mainThread ? (
                  <Badge
                    variant={
                      snapshot.mainThread.status === "error"
                        ? "danger"
                        : snapshot.mainThread.status === "running"
                          ? "primary"
                          : "muted"
                    }
                  >
                    {snapshot.mainThread.adapter} · {snapshot.mainThread.status}
                  </Badge>
                ) : (
                  <Badge variant="muted">not opened</Badge>
                )}
              </div>
              <p className="mt-0.5 truncate text-xs text-text-tertiary">
                {selectedTask
                  ? selectedTask.id + " · " + selectedTask.title
                  : snapshot.taskSourceError
                    ? "Task Source unavailable"
                    : "No task selected"}
              </p>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setTaskListOpen(true)}
              >
                <ListTodo className="h-4 w-4" />
                Tasks
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setDispatchOpen(true)}
                disabled={!selectedTask}
              >
                <Play className="h-4 w-4" />
                Dispatch
              </Button>
              <IconButton
                ariaLabel="Open task context"
                className="xl:hidden"
                onClick={() => setContextOpen(true)}
              >
                <PanelRight className="h-4 w-4" />
              </IconButton>
            </div>
          </div>

          <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-7">
            {snapshot.messages.map((item) =>
              item.kind === "builder-result" ? (
                <ForgeBuilderResultCard key={item.id} message={item} />
              ) : (
                <article key={item.id} className="mb-7 flex gap-3">
                  <div
                    className={
                      "grid h-8 w-8 shrink-0 place-items-center rounded-ui-control text-xs font-semibold " +
                      (item.author === "operator"
                        ? "bg-ink text-text-inverted"
                        : "bg-surface-soft text-text-primary")
                    }
                  >
                    {item.author === "operator" ? "你" : "M"}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-medium">
                        {item.author === "operator" ? "Operator" : "Mira"}
                      </span>
                      <span className="text-text-tertiary">{item.createdAt}</span>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-text-secondary">
                      {item.body}
                    </p>
                  </div>
                </article>
              ),
            )}
            {snapshot.messages.length === 0 ? (
              <div className="mx-auto max-w-md py-16 text-center">
                <div className="mx-auto grid h-10 w-10 place-items-center rounded-full bg-surface-primary text-text-tertiary">
                  <FileClock className="h-4 w-4" />
                </div>
                <div className="mt-4 text-sm font-medium text-text-primary">
                  Main Thread 还没有内容
                </div>
                <p className="mt-2 text-sm leading-6 text-text-tertiary">
                  在这里讨论项目判断、Task 取舍和 Builder 结果。第一次发送时会显式创建 Main Thread。
                </p>
              </div>
            ) : null}
          </div>

          <div className="border-t border-border bg-surface-secondary p-3 sm:p-5">
            <div className="rounded-ui-panel border border-border bg-surface-primary p-3 focus-within:border-primary">
              <textarea
                aria-label="Main Thread message"
                value={messageText}
                disabled={busy}
                onChange={(event) => setMessageText(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.key === "Enter"
                  ) {
                    event.preventDefault();
                    void submitMessage();
                  }
                }}
                placeholder="Continue the Main Thread…"
                className="min-h-[72px] w-full resize-none border-0 bg-transparent p-0 text-sm text-text-primary outline-none placeholder:text-text-tertiary disabled:opacity-60"
              />
              <div className="mt-2 flex items-center justify-between">
                <span className="text-xs text-text-tertiary">
                  <kbd className="rounded-ui-control border border-border px-1.5 py-0.5 font-mono">
                    ⌘↵
                  </kbd>{" "}
                  send
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy || !messageText.trim()}
                  onClick={() => void submitMessage()}
                >
                  <Send className="h-4 w-4" />
                  Send
                </Button>
              </div>
            </div>
          </div>
        </main>

        <aside className="hidden w-80 shrink-0 border-l border-border xl:flex">
          <ForgeTaskContext
            task={selectedTask}
            taskSourceError={snapshot.taskSourceError}
            busy={busy}
            onDispatch={() => setDispatchOpen(true)}
            onIntegrate={() => {
              if (selectedTask) runViewAction(onIntegrate?.(selectedTask));
            }}
          />
        </aside>
      </div>

      <Drawer
        open={mobileRailOpen}
        onClose={() => setMobileRailOpen(false)}
        width={280}
        header={<div className="text-sm font-semibold">Projects</div>}
      >
        <div className="space-y-1">
          {snapshot.projects.map((project) => (
            <Button
              key={project.id}
              variant={
                project.id === snapshot.selectedProjectId
                  ? "secondary"
                  : "ghost"
              }
              className="w-full justify-start"
              onClick={() => {
                setMobileRailOpen(false);
                runViewAction(onSelectProject?.(project.id));
              }}
            >
              {project.name}
            </Button>
          ))}
        </div>
      </Drawer>

      <Drawer
        open={taskListOpen}
        onClose={() => setTaskListOpen(false)}
        width={360}
        header={<div className="text-sm font-semibold">Repository Tasks</div>}
      >
        {snapshot.taskSourceError ? (
          <div className="mb-3 rounded-ui-panel border border-warning-border bg-warning-soft p-3 text-xs leading-5 text-warning-text">
            {snapshot.taskSourceError}
          </div>
        ) : null}
        <ForgeTaskList
          tasks={snapshot.tasks}
          selectedTaskId={snapshot.selectedTaskId}
          onSelect={(taskId) => {
            setTaskListOpen(false);
            runViewAction(onSelectTask?.(taskId));
          }}
        />
      </Drawer>

      <Drawer
        open={contextOpen}
        onClose={() => setContextOpen(false)}
        width={360}
        header={<div className="text-sm font-semibold">Current Task</div>}
      >
        <ForgeTaskContext
          task={selectedTask}
          taskSourceError={snapshot.taskSourceError}
          busy={busy}
          onDispatch={() => {
            setContextOpen(false);
            setDispatchOpen(true);
          }}
          onIntegrate={() => {
            setContextOpen(false);
            if (selectedTask) runViewAction(onIntegrate?.(selectedTask));
          }}
        />
      </Drawer>

      {runtimePanel ? (
        <ForgeRuntimePanel
          mode={runtimePanel}
          runtimes={snapshot.runtimes}
          events={snapshot.events}
          inspector={snapshot.inspector}
          busy={busy}
          onCancel={(runtime) => runViewAction(onCancel?.(runtime))}
          onClose={() => setRuntimePanel(null)}
        />
      ) : null}

      <ForgeDispatchModal
        open={dispatchOpen}
        busy={busy}
        task={selectedTask}
        builderChoice={builderChoice}
        builderChoices={snapshot.builderChoices}
        onBuilderChange={setBuilderChoice}
        onClose={() => setDispatchOpen(false)}
        onDispatch={async (task, builder) => {
          if (!onDispatch) return;
          await onDispatch(task, builder);
        }}
      />

      <ForgeRegisterProjectModal
        open={registerOpen}
        busy={busy}
        onClose={() => setRegisterOpen(false)}
        onSubmit={async (values) => {
          if (!onRegisterProject) return;
          await onRegisterProject(values);
        }}
      />

      <Modal
        open={commandOpen}
        title="Command palette"
        onClose={() => setCommandOpen(false)}
        footer={
          <Button variant="ghost" onClick={() => setCommandOpen(false)}>
            Close
          </Button>
        }
      >
        <div className="space-y-1">
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => {
              setCommandOpen(false);
              setTaskListOpen(true);
            }}
          >
            <ListTodo className="h-4 w-4" />
            Tasks
          </Button>
          <Button
            variant="ghost"
            className="w-full justify-start"
            disabled={!selectedTask}
            onClick={() => {
              setCommandOpen(false);
              setDispatchOpen(true);
            }}
          >
            <Play className="h-4 w-4" />
            Dispatch current Task
          </Button>
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => {
              setCommandOpen(false);
              setRuntimePanel("inspector");
            }}
          >
            <PanelRight className="h-4 w-4" />
            Runtime Inspector
          </Button>
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => {
              setCommandOpen(false);
              setRuntimePanel("events");
            }}
          >
            <FileClock className="h-4 w-4" />
            Event Log
          </Button>
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => {
              setCommandOpen(false);
              setRegisterOpen(true);
            }}
          >
            <Plus className="h-4 w-4" />
            Register project
          </Button>
          <Button
            variant="ghost"
            className="w-full justify-start"
            disabled={busy}
            onClick={() => {
              setCommandOpen(false);
              runViewAction(onRefresh?.());
            }}
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </Button>
        </div>
      </Modal>
    </div>
  );
}

export default ForgeWorkspace;
