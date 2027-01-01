import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import {
  askMemory,
  verifyMemoryAnswer,
  type MemoryAnswer,
  type MemoryOverview,
} from "@/shared/api/memory";

export type RevealSource = (
  thread: string,
  message: string,
  signal: AbortSignal,
  verify?: () => Promise<void>,
) => Promise<boolean>;

type ResponseState = MemoryAnswer | "pending" | "stale" | "failed";

export function useMemoryAnswer(
  data: MemoryOverview | undefined,
  onSource: RevealSource,
  en: boolean,
) {
  const say = (cn: string, english: string) => (en ? english : cn);
  const [result, setResult] = useState<ResponseState>();
  const [open, setOpen] = useState<number>();
  const current = useRef<AbortController>();
  const reset = () => {
    current.current?.abort();
    current.current = undefined;
    setResult(undefined);
    setOpen(undefined);
  };
  // Focus/poll refreshes replace the overview even if nothing changed.
  // Scope pending and displayed answers to the versions, not object identity.
  const version = JSON.stringify(data);
  useLayoutEffect(() => {
    setResult(undefined);
    setOpen(undefined);
    return () => current.current?.abort();
  }, [version]);

  const submit = async (question: string) => {
    if (!data?.enabled || !question.trim()) return;
    reset();
    const op = new AbortController();
    current.current = op;
    setResult("pending");
    try {
      const answer = await askMemory(question.trim(), op.signal);
      if (op.signal.aborted) return;
      if (answer.kind === "matches") {
        // Current records are already visible and editable in the book.
        const sources = answer.sources.filter((item) => item.period !== "current");
        setResult(sources.length ? { ...answer, sources } : undefined);
        return;
      }
      setResult(answer);
    } catch (e) {
      if (!op.signal.aborted)
        setResult((e as { code?: string }).code === "MEMORY_CONFLICT" ? "stale" : "failed");
    }
  };

  // A thread can be truncated or removed without changing the memory list.
  // Verify references only, never replay the question or call a model on focus.
  useEffect(() => {
    const op = current.current;
    if (!op || typeof result !== "object" || !result.sources.length) return;
    let live = true;
    void verifyMemoryAnswer(result, op.signal).catch(() => {
      if (live && !op.signal.aborted) {
        op.abort();
        setResult("stale");
      }
    });
    return () => {
      live = false;
    };
  }, [data, result]);

  const reveal = async (index: number, jump = false) => {
    const op = current.current;
    if (!op || op.signal.aborted || typeof result !== "object") return;
    if (!jump && open === index) {
      setOpen(undefined);
      return;
    }
    const source = result.sources[index].source;
    const verify = async () => {
      await verifyMemoryAnswer(result, op.signal);
      op.signal.throwIfAborted();
    };
    try {
      await verify();
      if (!jump) setOpen(index);
      else if (
        source.type === "conversation" &&
        !(await onSource(source.threadId, source.userMessageId, op.signal, verify))
      )
        throw Error("Missing source");
    } catch {
      if (!op.signal.aborted) {
        op.abort();
        setResult("stale");
      }
    }
  };

  const link = "mt-1.5 inline-flex items-center gap-1 text-[13px] text-primary hover:underline";
  const content = () => {
    if (result === "pending")
      return (
        <div className="flex items-center justify-between">
          {say("正在查找依据…", "Looking for evidence…")}
          <button type="button" className="text-sm text-primary" onClick={reset}>
            {say("取消", "Cancel")}
          </button>
        </div>
      );
    if (result === "stale")
      return say("依据已变化，请重新提问。", "The evidence changed. Ask again.");
    if (!result || result === "failed" || result.kind === "unavailable")
      return say(
        "暂时无法回答。可以稍后重试，或用关键词查找。",
        "Could not answer. Retry or search with keywords.",
      );
    if (result.kind === "insufficient")
      return say("我没找到足够的依据。", "I couldn’t find enough evidence.");
    const c = result.calculation;
    return result.sources.map((item, i) => {
      const day = new Date(item.date).toLocaleDateString(en ? "en-US" : "zh-CN", {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
      return (
        <div key={i} className="mt-3 first:mt-0">
          {item.period !== "current" && (
            <p className="text-xs text-text-secondary">
              {day} ·{" "}
              {item.period === "past"
                ? say("当时的约定", "Former agreement")
                : say("当时的原话", "Original message")}
            </p>
          )}
          <p className="whitespace-pre-wrap">
            {c
              ? say(
                  `按每分钟 ${c.rate} 次计算，${c.minutes} 分钟最多能发 ${c.total} 次。`,
                  `At ${c.rate} per minute, the maximum in ${c.minutes} minutes is ${c.total}.`,
                )
              : item.text}
          </p>
          <button
            className={link}
            type="button"
            aria-expanded={open === i}
            onClick={() => void reveal(i)}
          >
            {say("查看依据", "View evidence")} <ArrowUpRight size={14} />
          </button>
          {open === i && (
            <div className="mt-2 border-l-2 border-primary/30 pl-3 text-sm">
              {c && <p>{item.text}</p>}
              <span className="text-text-secondary">{day} · </span>
              {item.source.type === "manual" ? (
                say("由你记下", "Added by you")
              ) : (
                <button
                  className="text-primary hover:underline"
                  onClick={() => void reveal(i, true)}
                  type="button"
                >
                  {say("查看原话", "Show original")}
                </button>
              )}
            </div>
          )}
        </div>
      );
    });
  };
  return {
    reset,
    submit,
    pending: result === "pending",
    answered: typeof result === "object" && result.kind === "answer",
    panel:
      result && data?.enabled ? (
        <div
          role="status"
          className="mb-1.5 mt-[15px] rounded-[11px] bg-primary/[0.07] px-[17px] py-[15px] text-[15px] leading-[1.75] [overflow-wrap:anywhere]"
        >
          {content()}
        </div>
      ) : null,
  };
}
