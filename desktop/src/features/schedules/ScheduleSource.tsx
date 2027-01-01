import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { workspaceRelativePath, type WorkspaceFileNode, type WorkspaceFileTarget } from "@ui-chat-mira/core";
import { useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { listChatWorkspaces } from "@/shared/api/thread";
import { readWorkspaceFiles } from "@/shared/api/workspaceFiles";
import { Button } from "@/shared/ui/Button";
import { GroupedSearchPanel, type GroupedSearchGroup } from "@/shared/ui/GroupedSearchSelect";

const zh = {
  required: "只读文件（必选）",
  optional: "只读文件（可选）",
  choose: "选择文件",
  change: "更换",
  clear: "移除",
  close: "取消选择",
  back: "返回",
  source: "来源工作区与对话",
  search: "搜索工作区或对话",
  private: "对话专属工作区",
  untitled: "未命名对话",
  loading: "正在加载…",
  unavailable: "来源不可用，请检查工作区或重新选择。",
  retry: "重试",
  empty: "请先在工作区中创建对话，再选择该对话下的文件。",
  noMatch: "未找到匹配项",
  folders: "文件夹",
  files: "文件",
  filter: "搜索当前目录",
  emptyFolder: "此目录中没有可选文件。",
  truncated: "仅列出了部分内容，请尝试较小的目录。",
  invalid: "请选择不超过 256 KiB 的 UTF-8 文本文件。",
};
const en: typeof zh = {
  required: "Read-only file (required)",
  optional: "Read-only file (optional)",
  choose: "Choose file",
  change: "Change",
  clear: "Remove",
  close: "Cancel selection",
  back: "Back",
  source: "Workspace and conversation",
  search: "Find a workspace or conversation",
  private: "Private conversation workspace",
  untitled: "Untitled conversation",
  loading: "Loading…",
  unavailable: "Source unavailable. Check the workspace or choose another file.",
  retry: "Retry",
  empty: "Start a conversation in a workspace before choosing a file from it.",
  noMatch: "No matches",
  folders: "Folders",
  files: "Files",
  filter: "Search this folder",
  emptyFolder: "No files to choose here.",
  truncated: "Only part of this folder is shown. Try a smaller folder.",
  invalid: "Choose a UTF-8 text file no larger than 256 KiB.",
};
const useLabels = () => (useTranslation().i18n.language?.startsWith("en") ? en : zh);

type Props = {
  value?: WorkspaceFileTarget;
  required: boolean;
  onChange: (value: WorkspaceFileTarget | undefined) => void;
};

export function ScheduleSource({ value, required, onChange }: Props) {
  const labels = useLabels();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  function close() {
    setOpen(false);
    trigger.current?.focus();
  }
  function choose(next?: WorkspaceFileTarget) {
    close();
    onChange(next);
  }
  return (
    <div
      className="min-w-0 space-y-1 text-xs text-text-secondary"
      onKeyDownCapture={(event) => {
        if (!open) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          if (!event.nativeEvent.isComposing) close();
        }
        // Search with no matches must not submit the enclosing schedule form.
        if (
          event.key === "Enter" &&
          event.target instanceof HTMLInputElement &&
          !event.nativeEvent.isComposing
        )
          event.preventDefault();
      }}
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-auto font-medium">{required ? labels.required : labels.optional}</span>
        <Button
          size="xs"
          aria-expanded={open}
          onClick={(event) => {
            trigger.current = event.currentTarget;
            setOpen(!open);
          }}
        >
          {open ? labels.close : value ? labels.change : labels.choose}
        </Button>
        {value && (
          <Button size="xs" variant="ghost" onClick={() => choose()}>
            {labels.clear}
          </Button>
        )}
      </div>
      {(open || value) && <Sources value={value} onPick={open ? choose : undefined} />}
    </div>
  );
}

export function ScheduleSourceSummary({ value }: { value: WorkspaceFileTarget }) {
  return <Sources value={value} />;
}

type PickFile = (file: WorkspaceFileTarget) => void;

// The chat workspace provider is page-local. Only resolve names for this dialog,
// using the existing thread index without fetching or activating any conversation.
function Sources({ value, onPick }: { value?: WorkspaceFileTarget; onPick?: PickFile }) {
  const labels = useLabels();
  const threads = useChatRuntimeSelector((state) => state.threads);
  const status = useChatRuntimeSelector((state) => state.threadListStatus);
  const selected = threads.find((t) => t.id === value?.source.threadId);
  const needsNames = onPick ? threads.some((t) => t.workspaceId) : !!selected?.workspaceId;
  const [names, setNames] = useState<Map<string, string> | null>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!needsNames) {
      setNames(undefined);
      return;
    }
    let disposed = false;
    void listChatWorkspaces().then(
      (rows) => {
        if (!disposed)
          setNames(
            new Map(rows.filter((w) => w.status === "active" && w.rootPath).map((w) => [w.id, w.name])),
          );
      },
      () => {
        if (!disposed) setNames(null);
      },
    );
    return () => {
      disposed = true;
    };
  }, [needsNames, retry]);

  const workspace = (id?: string | null) => (id ? names?.get(id) : labels.private);
  const loading = status === "loading" || status === "idle" || (needsNames && names === undefined);
  if (!onPick && value) {
    const name = selected && workspace(selected.workspaceId);
    return (
      <span className="break-all">
        {loading
          ? labels.loading
          : name
            ? [name, selected?.title || labels.untitled].join(" · ")
            : labels.unavailable}
        {" / "}
        <bdi>{value.relativePath}</bdi>
      </span>
    );
  }
  if (loading) return <span role="status">{labels.loading}</span>;
  if (status === "error" || (needsNames && names === null))
    return (
      <span role="alert" className="text-danger-text">
        {labels.unavailable}
        {names === null && (
          <Button
            size="xs"
            variant="link"
            onClick={() => {
              setNames(undefined);
              setRetry(retry + 1);
            }}
          >
            {labels.retry}
          </Button>
        )}
      </span>
    );

  const byWorkspace = new Map<string, GroupedSearchGroup>();
  for (const thread of threads) {
    const label = workspace(thread.workspaceId);
    if (!label || thread.metadata?.status === "deleted") continue;
    const id = thread.workspaceId ?? "";
    const group: GroupedSearchGroup = byWorkspace.get(id) ?? { id, label, options: [] };
    group.options.push({ value: thread.id, label: thread.title || labels.untitled });
    byWorkspace.set(id, group);
  }
  if (!byWorkspace.size) return <span role="status">{labels.empty}</span>;
  return (
    onPick && (
      <FilePicker
        key={JSON.stringify([value?.source.threadId, value?.scopeKey, value?.relativePath])}
        groups={Array.from(byWorkspace.values())}
        value={value}
        onPick={onPick}
      />
    )
  );
}

type Folder = { target: WorkspaceFileTarget; entries: WorkspaceFileNode[]; truncated?: boolean };
const root: WorkspaceFileNode = { kind: "directory", relativePath: "." };
const parent = (path: string) => path.split("/").slice(0, -1).join("/") || ".";

function FilePicker({
  groups,
  value,
  onPick,
}: {
  groups: GroupedSearchGroup[];
  value?: WorkspaceFileTarget;
  onPick: PickFile;
}) {
  const labels = useLabels();
  const [folder, setFolder] = useState<Folder>();
  const [status, setStatus] = useState<"loading" | "invalid" | "unavailable">();
  const active = useRef(0);
  const publish = useRef(onPick);
  useLayoutEffect(() => {
    publish.current = onPick;
  }, [onPick]);
  useLayoutEffect(
    () => () => {
      active.current++;
    },
    [],
  );

  async function open(threadId: string, item: WorkspaceFileNode, scopeKey?: string) {
    const read = ++active.current;
    const { kind, relativePath } = item;
    setStatus("loading");
    try {
      const result = await readWorkspaceFiles(
        { threadId },
        {
          scopeKey,
          relativePath,
          view: kind === "file" ? "preview" : "children",
        },
      );
      if (active.current !== read) return;
      const { target, node } = result;
      if (
        target.source.threadId !== threadId ||
        target.source.reference ||
        !/^[a-f0-9]{64}$/.test(target.scopeKey) ||
        (scopeKey && target.scopeKey !== scopeKey) ||
        target.relativePath !== relativePath ||
        node.relativePath !== relativePath ||
        node.kind !== kind
      )
        return setStatus("unavailable");

      if (kind === "file") {
        if (result.preview?.kind !== "text" || typeof result.preview.text !== "string")
          return setStatus("invalid");
        // Never retain the preview body in the form or send it with the plan.
        publish.current({ source: { threadId }, scopeKey: target.scopeKey, relativePath });
        return;
      }
      const entries = result.entries?.filter((entry) => {
        const path = entry.relativePath;
        return (
          (entry.kind === "file" || entry.kind === "directory") &&
          path !== "." &&
          workspaceRelativePath(path) === path &&
          path.trim() === path &&
          parent(path) === relativePath
        );
      });
      if (!entries) return setStatus("unavailable");
      setFolder({ target, entries, truncated: result.truncated });
      setStatus(undefined);
    } catch {
      if (active.current === read) setStatus("unavailable");
    }
  }

  const target = folder?.target;
  function back() {
    setStatus(undefined);
    if (!target || target.relativePath === ".") setFolder(undefined);
    else
      void open(
        target.source.threadId,
        { kind: "directory", relativePath: parent(target.relativePath) },
        target.scopeKey,
      );
  }
  function choose(key: string) {
    if (!folder) {
      void open(key, root);
      return;
    }
    const item = folder.entries.find((entry) => entry.relativePath === key);
    if (item) void open(folder.target.source.threadId, item, folder.target.scopeKey);
  }

  const files =
    folder &&
    (["directory", "file"] as const).map((kind) => ({
      id: kind,
      label: kind === "directory" ? labels.folders : labels.files,
      options: folder.entries
        .filter((entry) => entry.kind === kind)
        .map(({ relativePath }) => ({
          value: relativePath,
          label: relativePath.split("/").at(-1)!,
        })),
    }));
  const threadId = target?.source.threadId;
  const workspace =
    threadId && groups.find((group) => group.options.some((option) => option.value === threadId));
  const thread = workspace && workspace.options.find((option) => option.value === threadId);
  const path =
    workspace && thread && target
      ? [workspace.label, thread.label, target.relativePath].join(" / ")
      : labels.source;
  useLayoutEffect(() => {
    if (threadId && !thread) {
      active.current++;
      setFolder(undefined);
      setStatus("unavailable");
    }
  }, [threadId, thread]);
  const selected = target
    ? value?.scopeKey === target.scopeKey && value.relativePath
    : value?.source.threadId;

  return (
    <div className="space-y-1">
      {folder && (
        <div className="flex items-center gap-2">
          <Button size="xs" variant="ghost" disabled={status === "loading"} onClick={back}>
            {labels.back}
          </Button>
          <span className="min-w-0 truncate" title={path}>
            {path}
          </span>
        </div>
      )}
      {status === "loading" ? (
        <span role="status">{labels.loading}</span>
      ) : (
        <>
          {status && (
            <div role="alert" className="text-danger-text">
              {labels[status]}
            </div>
          )}
          <div className="flex max-h-48 flex-col overflow-hidden rounded-ui-control border border-border bg-surface-primary text-text-primary">
            <GroupedSearchPanel
              key={target?.relativePath ?? ""}
              ariaLabel={path}
              searchPlaceholder={folder ? labels.filter : labels.search}
              value={selected || ""}
              groups={files ?? groups}
              emptyText={folder && !folder.entries.length ? labels.emptyFolder : labels.noMatch}
              onChange={choose}
            />
          </div>
          {folder?.truncated && <span role="status">{labels.truncated}</span>}
        </>
      )}
    </div>
  );
}
