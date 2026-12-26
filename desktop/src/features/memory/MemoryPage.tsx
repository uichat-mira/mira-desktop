import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ChevronDown, Plus } from "lucide-react";
import { WindowChromeRegion } from "@/app/Layouts/WindowChromeRegion";
import { useChatRuntime } from "@/features/chat/core/runtime";
import { revealChatMessage } from "@/features/chat/core/message-focus";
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
  return (
    <MemoryReader
      onSource={async (threadId, messageId, signal) => {
        const initial = chat.getState().activeThreadId;
        let thread: ReturnType<typeof chat.getThread> = await chat.refreshThread(threadId);
        while (thread && !signal.aborted && initial === chat.getState().activeThreadId) {
          if (
            thread.messages.some(
              (m) => m.id === messageId && m.role === "user" && m.threadId === threadId,
            )
          ) {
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
}: {
  onSource: (thread: string, message: string, signal: AbortSignal) => Promise<boolean>;
}) {
  const { i18n } = useTranslation();
  const en = i18n.language?.startsWith("en");
  const say = (cn: string, english: string) => (en ? english : cn);
  const [data, setData] = useState<MemoryOverview>();
  const [expanded, setExpanded] = useState<string>();
  const [edit, setEdit] = useState<Edit>();
  const [preview, setPreview] = useState<Preview>();
  const [undo, setUndo] = useState<{ receipt: MemoryReceipt; operationId: string }>();
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState(false);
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
        setError(
          say("记忆已变化，请查看最新内容。", "This memory changed. Check the latest text."),
        );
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
  const current = (r: MemoryRecord) =>
    records.some((x) => x.id === r.id && x.version === r.version);
  const legacy = data && data.autoRemember === undefined;
  useEffect(() => {
    if (
      preview &&
      data &&
      !data.records.some(
        (r) => r.id === preview.record.id && r.version === preview.record.version,
      )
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
    setEdit({ record, text: record?.content ?? "", operationId: crypto.randomUUID() });
  };
  const save = () =>
    run(async () => {
      if (!edit) return;
      const { record, operationId } = edit;
      const content = edit.text.trim();
      const kind =
        record?.kind ??
        (/偏好|喜欢|习惯|默认|以后|每次|希望|prefer|always/i.test(content)
          ? "preference"
          : "fact");
      await changeMemory(
        record
          ? { action: "replace", operationId, ...target(record), content, kind }
          : { action: "create", operationId, content, kind },
      );
      setEdit(undefined);
      setExpanded(undefined);
      setUndo(undefined);
    });
  const stale = edit?.record && !current(edit.record);
  const editor = edit && (
    <form
      className="space-y-3 py-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <textarea
        autoFocus
        aria-label={say("记忆内容", "Memory text")}
        className="block w-full resize-y rounded-xl border border-border bg-surface-primary p-3 text-sm leading-6 focus:outline-primary"
        rows={3}
        placeholder={say("写下你想让我记住的一句话", "What should I remember?")}
        maxLength={500}
        value={edit.text}
        disabled={busy}
        onChange={(e) =>
          setEdit({ ...edit, text: e.target.value, operationId: crypto.randomUUID() })
        }
      />
      {stale && (
        <p role="alert">
          {say(
            "这条记忆已变化。请保留下你的文字，重新打开后再修改。",
            "This changed. Keep your text and reopen the latest version.",
          )}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {edit.text.trim().length < 4 && (
          <span className="mr-auto text-xs text-text-secondary">
            {say("至少写 4 个字", "At least 4 characters")}
          </span>
        )}
        <Button size="sm" type="button" disabled={busy} onClick={cancel}>
          {say("取消", "Cancel")}
        </Button>
        <Button
          size="sm"
          type="submit"
          variant="primary"
          disabled={busy || !!stale || edit.text.trim().length < 4}
        >
          {say("保存", "Save")}
        </Button>
      </div>
    </form>
  );
  const personal = (r: MemoryRecord) => r.kind === "preference" || r.kind === "constraint";
  const link = "text-xs text-text-secondary hover:text-primary disabled:opacity-50";
  return (
    <main className="h-full min-h-0 flex-1 overflow-auto bg-surface-primary text-text-primary">
      <WindowChromeRegion className="w-full" />
      <div className="mx-auto w-full max-w-[748px] px-5 pb-20 pt-8 sm:px-12 sm:pt-12">
        <header className="mb-7 flex items-center justify-between gap-3">
          <h1 className="font-serif text-[30px] font-semibold tracking-tight">
            {say("记忆", "Memory")}
          </h1>
          <Button
            size="sm"
            disabled={!data || !!legacy || busy || !!edit || !!preview}
            onClick={() => begin()}
          >
            <Plus className="h-4 w-4" />
            {say("记一件事", "Add a memory")}
          </Button>
        </header>
        {legacy && (
          <div className="space-y-3 text-sm">
            <p>
              {say(
                "升级后可修改和撤销。原档将保留，自动记住偏好默认关闭。",
                "Upgrade to edit and undo changes. Your original files are kept and automatic learning stays off.",
              )}
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  setData(await upgradeMemory());
                })
              }
            >
              {say("升级记忆", "Upgrade memories")}
            </Button>
          </div>
        )}
        {!edit?.record && editor}
        {loadError && (
          <button onClick={() => void refresh()}>
            {say("读取失败，重试", "Could not load. Retry")}
          </button>
        )}
        {error && (
          <p role="alert" className="my-3 text-sm text-danger-text">
            {error}
          </p>
        )}
        {undo && (
          <div role="status" className="flex items-center gap-3 text-sm">
            {say("已忘记", "Forgotten")}
            <Button
              variant="link"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await changeMemory({
                    operationId: undo.operationId,
                    action: "undo",
                    receiptId: undo.receipt.receiptId,
                  });
                  setUndo(undefined);
                })
              }
            >
              {say("撤销", "Undo")}
            </Button>
          </div>
        )}
        {data && !records.length && !edit && (
          <p className="py-12 text-sm text-text-secondary">
            {say(
              "还没有记忆。写下一件想让我记住的事吧。",
              "No memories yet. Add something you’d like me to remember.",
            )}
          </p>
        )}
        {stale && !records.some((r) => r.id === edit?.record?.id) && editor}
        {[true, false].map((about) => {
          const rows = records.filter((r) => personal(r) === about);
          if (!rows.length) return null;
          return (
            <section key={String(about)} className="mt-9">
              <h2 className="mb-2 font-serif text-lg font-semibold">
                {about
                  ? say("关于你", "About you")
                  : say("我们共同经历的事", "Things we’ve shared")}
              </h2>
              <div className="divide-y divide-border">
                {rows.map((r) => {
                  const open = expanded === r.id;
                  const pending = preview?.record.id === r.id ? preview : undefined;
                  return (
                    <article key={r.id} className="py-1">
                      <button
                        type="button"
                        aria-expanded={open}
                        className="group flex w-full items-start justify-between gap-4 py-3 text-left text-[15px] leading-7"
                        disabled={busy || !!edit || !!preview}
                        onClick={() => {
                          cancel();
                          setExpanded(open ? undefined : r.id);
                        }}
                      >
                        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
                          {!about && (
                            <time
                              className="block text-xs text-text-tertiary"
                              dateTime={r.createdAt}
                            >
                              {new Date(r.createdAt).toLocaleDateString(
                                en ? "en-US" : "zh-CN",
                                { year: "numeric", month: "short", day: "numeric" },
                              )}
                            </time>
                          )}
                          {r.content}
                        </span>
                        <ChevronDown
                          aria-hidden
                          className={
                            "mt-1.5 h-4 w-4 shrink-0 text-text-tertiary " +
                            (open ? "rotate-180" : "")
                          }
                        />
                      </button>
                      {open &&
                        (edit?.record?.id === r.id ? (
                          editor
                        ) : pending ? (
                          <div className="space-y-2 border-l-2 border-border pl-4 text-sm leading-6">
                            <strong>{say("忘记这条记忆？", "Forget this memory?")}</strong>
                            <p>
                              {say(
                                "今后不再使用这条记忆及其旧版本。原聊天仍然保留。",
                                "This and earlier versions will no longer be used. The original chat stays.",
                              )}
                            </p>
                            {pending.impact.affected?.map((a) => (
                              <p key={a.id}>
                                {say("不再沿用的推算", "No longer used")} ·{" "}
                                {records.find((x) => x.id === a.id && x.version === a.version)
                                  ?.content ?? say("内容已变化", "Changed")}
                              </p>
                            ))}
                            <div className="flex gap-2 pb-3">
                              <Button size="sm" disabled={busy} onClick={cancel}>
                                {say("取消", "Cancel")}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                disabled={busy || !current(pending.record)}
                                onClick={() =>
                                  void run(async () => {
                                    const receipt = await changeMemory({
                                      operationId: pending.operationId,
                                      action: "forget",
                                      ...target(pending.record),
                                      expectedAffected: pending.impact.affected ?? [],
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
                        ) : (
                          <div className="flex flex-wrap items-center gap-5 pb-3">
                            {r.origin === "manual" ? (
                              <span className={link}>{say("由你记下", "Added by you")}</span>
                            ) : r.origin === "conversation" && !legacy ? (
                              <button
                                className={link}
                                disabled={busy}
                                onClick={() =>
                                  void run(async (signal) => {
                                    try {
                                      const s = await getMemorySource(target(r));
                                      if (
                                        s.type === "conversation" &&
                                        (await onSource(s.threadId, s.userMessageId, signal))
                                      )
                                        return;
                                    } catch {
                                      /* A removed thread cannot provide a usable link. */
                                    }
                                    setError(
                                      say("原话已不可用", "Original message unavailable"),
                                    );
                                  })
                                }
                              >
                                {say("查看原话", "View original")}
                              </button>
                            ) : (
                              <span className={link}>
                                {say("原话不可用", "Source unavailable")}
                              </span>
                            )}
                            {!legacy && (
                              <>
                                <button
                                  className={link}
                                  disabled={busy}
                                  onClick={() => begin(r)}
                                >
                                  {say("修改", "Edit")}
                                </button>
                                <button
                                  className={link}
                                  disabled={busy}
                                  onClick={() =>
                                    void run(async () =>
                                      setPreview({
                                        record: r,
                                        impact: await previewMemoryChange(target(r)),
                                        operationId: crypto.randomUUID(),
                                      }),
                                    )
                                  }
                                >
                                  {say("忘记", "Forget")}
                                </button>
                              </>
                            )}
                          </div>
                        ))}
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </main>
  );
}
