import { useEffect, useImperativeHandle, useState, type RefObject } from "react";
import { subscribeLocalAnswer } from "../core/local-answer";
import { messageBinding } from "@/features/trajectory/identity";
import { get } from "@/shared/lib/request";
import type { ChatMessage } from "@/shared/uchat/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";

type LocalAnswer = { threadId: string; messageId: string; text: string };

// Read the saved answer for display only. ChatMessage is also serialized
// into future model requests, so never merge the local text into its parts.
type OutputProps = { onRequestLayout?: () => void; copyText?: RefObject<string | null> };

export function CloudChatOutput({ message, ...props }: OutputProps & { message: ChatMessage }) {
  const owner = messageBinding(message);
  if (!owner || !["running", "completed"].includes(owner.status) || !message.parts.some(part => {
    const event = readActivity(part);
    return event?.kind === "tool" && event.status === "completed" && event.parentTaskId === undefined &&
      event.toolId.startsWith("mcp:mira-id-");
  })) return null;
  return <LocalAnswerText key={JSON.stringify([owner.runId, owner.threadId, owner.assistantMessageId])} {...owner} {...props} />;
}

function LocalAnswerText({ runId, threadId, assistantMessageId, status, onRequestLayout, copyText }: OutputProps & {
  runId: string; threadId: string; assistantMessageId: string; status: string;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (status === "running") return subscribeLocalAnswer(runId, setText);
    const controller = new AbortController();
    void get<LocalAnswer | null>("/agent/runs/" + encodeURIComponent(runId) + "/local-answer",
      { signal: controller.signal }).then(answer => {
      if (controller.signal.aborted) return;
      setText(answer?.messageId === assistantMessageId && answer.threadId === threadId ? answer.text : "");
    }).catch(() => {
      if (!controller.signal.aborted) setText("本地回答读取失败，请重新打开对话。");
    });
    return () => controller.abort();
  }, [runId, threadId, assistantMessageId, status]);
  useImperativeHandle<string | null, string | null>(copyText, () => text || null, [text]);
  useEffect(() => { if (text) onRequestLayout?.(); }, [text, onRequestLayout]);
  return text ? <div className="mt-2 whitespace-pre-wrap break-words">{text}</div> : null;
}
