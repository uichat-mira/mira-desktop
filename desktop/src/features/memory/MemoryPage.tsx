import { useCallback, useEffect, useRef, useState } from "react";
import { useMemoryAnswer, type RevealSource } from "./useMemoryAnswer";
import { useTranslation } from "react-i18next";
import { Navigate, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  Eraser,
  LockKeyhole,
  Pencil,
  Plus,
  Search,
  Settings2,
  UserRound,
  X,
} from "lucide-react";
import { WindowChromeRegion } from "@/app/Layouts/WindowChromeRegion";
import { useChatRuntime, useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { revealChatMessage } from "@/features/chat/core/message-focus";
import { ModalShell } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import {
  changeMemory,
  getMemoryOverview,
  getMemorySource,
  previewMemoryChange,
  upgradeMemory,
  type MemoryOverview,
  type MemoryRecord,
  type MemoryPreview,
  type MemoryReceipt,
} from "@/shared/api/memory";

export default function MemoryPage() {
  const chat = useChatRuntime();
  const navigate = useNavigate();
  const temporary = useChatRuntimeSelector((state) =>
    state.threads.some((thread) => thread.id === state.activeThreadId && thread.metadata?.temporary),
  );
  if (temporary) return <Navigate to="/chat" replace />;
  return (
    <MemoryReader
      onSettings={() => void navigate("/settings/personalization")}
      onChat={() => void navigate("/chat")}
      onSource={async (threadId, messageId, signal, verify) => {
        const initial = chat.getState().activeThreadId;
        let thread: ReturnType<typeof chat.getThread> = await chat.refreshThread(threadId);
        while (thread && !signal.aborted && initial === chat.getState().activeThreadId) {
          if (
            thread.messages.some(
              (m) => m.id === messageId && m.role === "user" && m.threadId === threadId,
            )
          ) {
            await verify?.();
            if (signal.aborted || initial !== chat.getState().activeThreadId) return false;
            await chat.selectThread(threadId);
            if (signal.aborted || chat.getState().activeThreadId !== threadId) return false;
            revealChatMessage(chat, { threadId, userMessageId: messageId });
            void navigate("/chat");
            return true;
          }
          if (!thread.history?.olderCount || !(await chat.loadOlderMessages(threadId))) break;
          thread = chat.getThread(threadId);
        }
        return false;
      }}
    />
  );
}

type Edit = { record?: MemoryRecord; text: string; operationId: string };
type Preview = { record: MemoryRecord; impact: MemoryPreview; operationId: string };
const target = (record: MemoryRecord) => ({ id: record.id, expectedVersion: record.version! });

export function MemoryReader({
  onSource,
  onSettings,
  onChat,
}: {
  onSettings: () => void;
  onChat: () => void;
  onSource: RevealSource;
}) {
  const { i18n } = useTranslation();
  const en = i18n.language?.startsWith("en");
  const say = (cn: string, english: string) => (en ? english : cn);
  const [data, setData] = useState<MemoryOverview>();
  const [search, setInput] = useState("");
  const [source, setSource] = useState<{ id: string; version: number; title?: string }>();
  const [expanded, setExpanded] = useState<string>();
  const [edit, setEdit] = useState<Edit>();
  const [preview, setPreview] = useState<Preview>();
  const [undo, setUndo] = useState<{ receipt: MemoryReceipt; operationId: string }>();
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState(false);
  const answer = useMemoryAnswer(loadError ? undefined : data, onSource, !!en);
  const setSearch = (value: string) => {
    answer.reset();
    setInput(value);
  };
  const [busy, setBusy] = useState(false);
  const ticket = useRef(0);
  const active = useRef<AbortController>();
  const refresh = useCallback(async () => {
    const current = ++ticket.current;
    try {
      const next = await getMemoryOverview();
      if (ticket.current === current) {
        setData(next);
        setLoadError(false);
      }
    } catch {
      if (ticket.current === current) setLoadError(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const update = () => {
      if (!document.hidden && !active.current) void refresh();
    };
    const timer = setInterval(update, 5000);
    window.addEventListener("focus", update);
    return () => {
      ticket.current++;
      active.current?.abort();
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [refresh]);
  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const op = new AbortController();
    answer.reset();
    active.current = op;
    setBusy(true);
    setError("");
    try {
      await fn(op.signal);
    } catch (e) {
      if (op.signal.aborted) return;
      const code = (e as { code?: string })?.code;
      if (code === "MEMORY_CONFLICT" || code === "MEMORY_MISSING") {
        setPreview(undefined);
        setUndo(undefined);
        setError(say("记忆已变化，请查看最新内容。", "This memory changed. Check the latest text."));
      } else setError(say("操作未完成，请重试。", "Could not complete the action. Try again."));
    } finally {
      if (!op.signal.aborted) {
        await refresh();
        active.current = undefined;
        setBusy(false);
      }
    }
  };
  const records = data?.records ?? [];
  const current = (r: MemoryRecord) => records.some((x) => x.id === r.id && x.version === r.version);
  const legacy = data && data.autoRemember === undefined;
  useEffect(() => {
    if (
      preview &&
      data &&
      !data.records.some((r) => r.id === preview.record.id && r.version === preview.record.version)
    ) {
      setPreview(undefined);
      setError(say("记忆已变化，请重新确认。", "Memory changed. Review it again."));
    }
  }, [preview, data]);
  const cancel = () => {
    setEdit(undefined);
    setPreview(undefined);
    setError("");
  };
  const begin = (record?: MemoryRecord) => {
    cancel();
    answer.reset();
    setEdit({ record, text: record?.content ?? "", operationId: crypto.randomUUID() });
  };
  const save = () =>
    run(async () => {
      if (!edit) return;
      const { record, operationId } = edit;
      const content = edit.text.trim();
      const kind =
        record?.kind ??
        (/偏好|喜欢|习惯|默认|以后|每次|希望|prefer|always/i.test(content) ? "preference" : "fact");
      const receipt = await changeMemory(
        record
          ? { action: "replace", operationId, ...target(record), content, kind }
          : { action: "create", operationId, content, kind },
      );
      setEdit(undefined);
      setSearch("");
      setExpanded(receipt.id);
      setUndo({ receipt, operationId: crypto.randomUUID() });
    });
  const stale = edit?.record && !current(edit.record);
  const selected = records.find((r) => r.id === expanded);
  const conversation = selected?.origin === "conversation" && !legacy ? selected : undefined;
  const id = conversation?.id,
    version = conversation?.version;
  useEffect(() => {
    if (!id || !version) return;
    let live = true;
    getMemorySource({ id, expectedVersion: version }).then(
      (result) => {
        if (live)
          setSource({
            id,
            version,
            title: result.type === "conversation" ? result.title : undefined,
          });
      },
      () => {
        if (live) setSource({ id, version });
      },
    );
    return () => {
      live = false;
    };
  }, [id, version]);
  const label = source && source.id === id && source.version === version ? source.title : undefined;
  const openSource = (record: MemoryRecord) =>
    run(async (signal) => {
      try {
        const result = await getMemorySource(target(record));
        if (
          !signal.aborted &&
          result.type === "conversation" &&
          (await onSource(result.threadId, result.userMessageId, signal))
        )
          return;
      } catch {
        /* The host rechecks ownership, the message and the current version. */
      }
      setError(say("原话已不可用", "Original message unavailable"));
    });
  const query = data?.enabled ? search.trim().toLowerCase() : "";
  const preference = say("偏好", "Preferences");
  const visible = query && !answer.answered
    ? records.filter(
        (r) =>
          r.content.toLowerCase().includes(query) ||
          (r.kind === "preference" && preference.toLowerCase().includes(query)),
      )
    : records;
  const book = useRef<HTMLDivElement>(null);
  const showMatches = () => book.current?.scrollIntoView?.({ block: "nearest" });
  const action =
    "inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] hover:bg-text-primary/5 disabled:opacity-50";
  const secondary =
    "inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs text-text-secondary hover:bg-text-primary/5";
  const errorMessage = error && (
    <p role="alert" className="my-3 text-sm text-danger-text">
      {error}
    </p>
  );
  return (
    <main className="h-full min-h-0 flex-1 overflow-auto bg-surface-primary text-text-primary">
      <WindowChromeRegion className="w-full" />
      <div className="flex items-center justify-between px-4 py-3.5 sm:px-7 sm:py-[17px]">
        <span className="font-serif text-[21px] font-semibold leading-none tracking-tight">Mira</span>
        <button type="button" className={secondary} onClick={onChat}>
          <ArrowLeft size={14} />
          {say("回到对话", "Back to chat")}
        </button>
      </div>
      <div className="w-full px-4 pb-10 pt-[13px] sm:px-7 min-[761px]:pt-[clamp(13px,3.3vh,39px)]">
        <header className="flex items-center justify-between gap-3">
          <h1 className="font-serif text-[28px] font-semibold leading-[1.4] tracking-[1px] min-[761px]:text-[32px]">
            {say("记忆", "Memory")}
          </h1>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-[9px] border border-text-tertiary/30 px-3 py-[7px] text-xs hover:bg-surface-soft disabled:opacity-50 min-[761px]:text-sm"
            disabled={!data || legacy || busy || !!edit || !!preview}
            onClick={() => begin()}
          >
            <Plus size={15} />
            {say("记一件事", "Add a memory")}
          </button>
        </header>
        {legacy && (
          <div className="mt-4 space-y-3 text-sm">
            <p>
              {say(
                "升级后可修改和撤销。原档将保留，自动记住偏好默认关闭。",
                "Upgrade to edit and undo changes. The original files are kept and automatic learning stays off.",
              )}
            </p>
            <Button
              disabled={busy}
              onClick={() => void run(async () => setData(await upgradeMemory()))}
            >
              {say("升级记忆", "Upgrade memories")}
            </Button>
          </div>
        )}
        {data &&
          (data.enabled ? (
            <>
              <form
                role="search"
                className="mt-[18px] flex items-center gap-2 rounded-[14px] border border-text-tertiary/35 bg-surface-elevated py-2 pl-3 pr-2.5 text-text-tertiary shadow-sm focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/10 min-[761px]:gap-3 min-[761px]:py-[9px] min-[761px]:pl-[17px]"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (legacy || search === preference) showMatches();
                  else void answer.submit(search);
                }}
              >
                <Search aria-hidden size={19} />
                <input
                  type="search"
                  maxLength={180}
                  autoComplete="off"
                  aria-label={say("搜索已有记忆", "Search memories")}
                  placeholder={legacy ? say("搜索已有记忆", "Search memories") :
                    say("想知道我还记得什么？", "What do you want to know about my memories?")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="min-w-0 flex-1 bg-transparent py-1 text-[15px] text-text-primary outline-none placeholder:text-text-tertiary [&::-webkit-search-cancel-button]:hidden"
                />
                {search && (
                  <button
                    type="button"
                    aria-label={say("清空搜索", "Clear search")}
                    onClick={() => setSearch("")}
                  >
                    <X size={16} />
                  </button>
                )}
                <button
                  type="submit"
                  disabled={!query || busy || answer.pending}
                  aria-label={say("查看搜索结果", "Show matches")}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] bg-text-secondary text-surface-primary disabled:opacity-35"
                >
                  <ArrowUp size={17} />
                </button>
              </form>
              {answer.panel}
              {!answer.panel && records.some((r) => r.kind === "preference") && (
                <div className="mt-2.5 flex items-center gap-1 text-[12.5px] text-text-tertiary">
                  {say("试着搜", "Try")}
                  <button type="button" className={secondary} onClick={() => setSearch(preference)}>
                    <ArrowUpRight size={13} />
                    {say("我的偏好", "My preferences")}
                  </button>
                </div>
              )}
            </>
          ) : (
            <p className="mt-[18px] rounded-lg bg-surface-soft px-3.5 py-3 text-[13px] leading-6">
              {say(
                "私人记忆已关闭。仍可查看、修改或忘记已有内容。",
                "Memory is off. You can still view, edit and forget memories.",
              )}
              <button className="text-primary" onClick={onSettings}>
                {say("打开设置", "Open settings")}
              </button>
            </p>
          ))}
        {loadError && (
          <button className="my-4 text-sm" onClick={() => void refresh()}>
            {say("读取失败，重试", "Could not load. Retry")}
          </button>
        )}
        {!edit && !preview && errorMessage}
        <div ref={book}>
          {data && !answer.panel && !visible.length && (
            <p className="pt-14 text-center text-sm text-text-tertiary">
              {query
                ? say("没有找到相关记忆。", "No matching memories.")
                : say(
                    "还没有记忆。写下一件想让我记住的事吧。",
                    "No memories yet. Add something you’d like me to remember.",
                  )}
            </p>
          )}
          {[true, false].map((about) => {
            const rows = visible.filter((r) => (r.kind === "preference") === about);
            if (!rows.length) return null;
            const Icon = about ? UserRound : BookOpen;
            return (
              <section
                key={String(about)}
                className="mt-[25px] min-[761px]:mt-[clamp(26px,4.4vh,42px)]"
              >
                <h2 className="mb-1.5 flex items-center gap-2.5 text-[17px] font-semibold tracking-[.2px] min-[761px]:text-lg">
                  <Icon aria-hidden size={19} strokeWidth={1.7} className="text-primary" />
                  {about
                    ? say("关于你", "About you")
                    : say("我们共同经历的事", "Things we’ve shared")}
                </h2>
                {rows.map((record) => {
                  const open = record.id === expanded;
                  return (
                    <article
                      key={record.id}
                      className={
                        open
                          ? "rounded-[9px] bg-surface-soft"
                          : "border-b border-border/75 last:border-0"
                      }
                    >
                      <button
                        type="button"
                        aria-expanded={open}
                        className={[
                          "flex w-full items-baseline gap-[9px] rounded-lg py-3 pl-1 pr-2 text-left text-sm leading-[1.7] hover:bg-text-primary/[0.03] min-[761px]:gap-[13px] min-[761px]:py-3.5 min-[761px]:text-[15px]",
                          open ? "!pb-1.5" : "",
                          open && !about ? "!pl-3" : "",
                        ].join(" ")}
                        disabled={busy || !!edit || !!preview}
                        onClick={(e) => {
                          cancel();
                          setExpanded(open ? undefined : record.id);
                          const row = e.currentTarget.parentElement;
                          requestAnimationFrame(() => row?.scrollIntoView?.({ block: "nearest" }));
                        }}
                      >
                        {about ? (
                          <span
                            aria-hidden
                            className="ml-1.5 h-[5px] w-[5px] shrink-0 -translate-y-[3px] rounded-full bg-primary/60"
                          />
                        ) : (
                          <time
                            dateTime={record.createdAt}
                            className="w-[58px] shrink-0 text-xs tabular-nums text-text-tertiary min-[761px]:w-20 min-[761px]:text-[13px]"
                          >
                            {memoryDate(record.createdAt, !!en)}
                          </time>
                        )}
                        <span className="min-w-0 flex-1 whitespace-pre-line [overflow-wrap:anywhere]">
                          {record.content}
                        </span>
                        <ChevronDown
                          aria-hidden
                          size={16}
                          className={
                            "shrink-0 self-center text-text-tertiary " + (open ? "rotate-180" : "")
                          }
                        />
                      </button>
                      {open && (
                        <div className="flex flex-wrap items-center gap-1 pb-[11px] pl-1 pr-3 pt-0.5 text-text-secondary min-[761px]:pl-[18px]">
                          <span className="ml-2 min-w-0 basis-full truncate text-xs text-text-tertiary min-[761px]:ml-1 min-[761px]:flex-1">
                            {record.origin === "manual"
                              ? say("由你记下", "Added by you")
                              : conversation
                                ? label || say("来自对话", "From chat")
                                : say("原话不可用", "Source unavailable")}
                          </span>
                          {conversation && (
                            <button
                              className={action}
                              disabled={busy}
                              onClick={() => void openSource(record)}
                            >
                              <ArrowUpRight size={14} />
                              {say("查看原话", "View original")}
                            </button>
                          )}
                          {!legacy && (
                            <>
                              <button
                                className={action}
                                disabled={busy}
                                onClick={() => begin(record)}
                              >
                                <Pencil size={14} />
                                {say("修改", "Edit")}
                              </button>
                              <button
                                className={action + " text-danger-text"}
                                disabled={busy}
                                onClick={() =>
                                  void run(async () =>
                                    setPreview({
                                      record,
                                      impact: await previewMemoryChange(target(record)),
                                      operationId: crypto.randomUUID(),
                                    }),
                                  )
                                }
                              >
                                <Eraser size={14} />
                                {say("忘记", "Forget")}
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </section>
            );
          })}
        </div>
        <footer className="mt-8 flex flex-wrap items-center gap-1.5 border-t border-border pt-[15px] text-xs text-text-tertiary">
          <LockKeyhole size={13} />
          {say("仅本人可见", "Only visible to you")}
          <button className={secondary + " ml-auto"} onClick={onSettings}>
            <Settings2 size={14} />
            {say("记忆设置", "Memory settings")}
          </button>
        </footer>
        {undo && !edit && !preview && (
          <div
            role="status"
            className="sticky bottom-4 mx-auto mt-4 flex w-fit items-center gap-4 rounded-xl bg-text-primary px-4 py-2 text-sm text-surface-primary shadow-md"
          >
            {undo.receipt.action === "forget"
              ? say("已忘记", "Forgotten")
              : undo.receipt.action === "replace"
                ? say("已修改", "Updated")
                : say("已记住", "Remembered")}
            <button
              className="rounded px-1.5 py-1 font-medium underline underline-offset-4"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await changeMemory({
                    operationId: undo.operationId,
                    action: "undo",
                    receiptId: undo.receipt.receiptId,
                  });
                  setUndo(undefined);
                  setExpanded(undefined);
                })
              }
            >
              {say("撤销", "Undo")}
            </button>
          </div>
        )}
      </div>
      <ModalShell
        open={!!edit || !!preview}
        width={460}
        maskClosable={false}
        closable={!busy}
        onClose={cancel}
        footer={null}
        title={
          preview
            ? say("忘记这件事？", "Forget this memory?")
            : edit?.record
              ? say("修改记忆", "Edit memory")
              : say("记一件事", "Add a memory")
        }
      >
        {edit && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              {say("想让我记住什么？", "What should I remember?")}
              <textarea
                autoFocus
                rows={3}
                maxLength={500}
                value={edit.text}
                disabled={busy}
                placeholder={say(
                  "比如，我习惯先听结论。",
                  "For example, I prefer the conclusion first.",
                )}
                className="mt-2 block w-full resize-y rounded-lg border border-border bg-transparent px-3 py-2 text-sm leading-6 outline-primary"
                onChange={(e) =>
                  setEdit({ ...edit, text: e.target.value, operationId: crypto.randomUUID() })
                }
              />
            </label>
            {stale && (
              <p role="alert" className="mt-2 text-danger-text">
                {say(
                  "这条记忆已变化。请保留你的文字，重新打开后再修改。",
                  "This changed. Keep your text and reopen the latest version.",
                )}
              </p>
            )}
            {errorMessage}
            <div className="mt-6 flex items-center justify-end gap-2">
              {edit.text.trim().length < 4 && (
                <span className="mr-auto text-xs text-text-tertiary">
                  {say("至少写 4 个字", "At least 4 characters")}
                </span>
              )}
              <Button type="button" disabled={busy} onClick={cancel}>
                {say("取消", "Cancel")}
              </Button>
              <Button
                type="submit"
                variant="primary"
                disabled={busy || !!stale || edit.text.trim().length < 4}
              >
                {edit.record ? say("保存", "Save") : say("记住", "Remember")}
              </Button>
            </div>
          </form>
        )}
        {preview && (
          <div className="space-y-3 leading-6 [overflow-wrap:anywhere]">
            <blockquote className="rounded-lg bg-surface-soft px-3 py-2">
              {preview.record.content}
            </blockquote>
            <p>
              {say(
                "今后不再使用这条记忆及其旧版本。",
                "This and earlier versions will no longer be used.",
              )}
            </p>
            {preview.impact.affected?.map((a) => (
              <p key={a.id}>
                {say("不再沿用的推算", "No longer used")} ·{" "}
                {records.find((x) => x.id === a.id && x.version === a.version)?.content ??
                  say("内容已变化", "Changed")}
              </p>
            ))}
            <p className="text-[13px] text-text-tertiary">
              {say("原聊天仍然保留。", "The original chat stays.")}
            </p>
            {errorMessage}
            <div className="flex justify-end gap-2 pt-3">
              <Button disabled={busy} onClick={cancel}>
                {say("取消", "Cancel")}
              </Button>
              <Button
                variant="danger"
                disabled={busy || !current(preview.record)}
                onClick={() =>
                  void run(async () => {
                    const receipt = await changeMemory({
                      operationId: preview.operationId,
                      action: "forget",
                      ...target(preview.record),
                      expectedAffected: preview.impact.affected ?? [],
                    });
                    setUndo({ receipt, operationId: crypto.randomUUID() });
                    cancel();
                    setExpanded(undefined);
                  })
                }
              >
                {say("确认忘记", "Confirm")}
              </Button>
            </div>
          </div>
        )}
      </ModalShell>
    </main>
  );
}
function memoryDate(timestamp: string, en: boolean) {
  const date = new Date(timestamp),
    today = new Date();
  if (date.toDateString() === today.toDateString()) return en ? "Today" : "今天";
  return date.toLocaleDateString(en ? "en-US" : "zh-CN", {
    year: date.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
    month: "short",
    day: "numeric",
  });
}
