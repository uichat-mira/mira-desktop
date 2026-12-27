import { useEffect, useState } from "react";
import { messageBinding } from "@/features/trajectory/identity";
import { get } from "@/shared/lib/request";
import type { ChatMessage } from "@/shared/uchat/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";

type LocalAnswer = { threadId: string; messageId: string; text: string };

// Read the saved answer for display only. ChatMessage is also serialized
// into future model requests, so never merge the local text into its parts.
export function CloudChatOutput({ message, onRequestLayout }: { message: ChatMessage; onRequestLayout?: () => void }) {
  const owner = messageBinding(message);
  if (owner?.status !== "completed" || !message.parts.some(part => {
    const event = readActivity(part);
    return event?.kind === "tool" && event.status === "completed" && event.parentTaskId === undefined &&
      event.toolId.startsWith("mcp:mira-id-");
  })) return null;
  return <LocalAnswerText key={JSON.stringify([owner.runId, owner.threadId, owner.assistantMessageId])} {...owner} onRequestLayout={onRequestLayout} />;
}

function LocalAnswerText({ runId, threadId, assistantMessageId, onRequestLayout }: {
  runId: string; threadId: string; assistantMessageId: string; onRequestLayout?: () => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void get<LocalAnswer | null>("/agent/runs/" + encodeURIComponent(runId) + "/local-answer",
      { signal: controller.signal }).then(answer => {
      if (!controller.signal.aborted && answer?.messageId === assistantMessageId && answer.threadId === threadId) {
        setText(answer.text);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setText("本地回答读取失败，请重新打开对话。");
    });
    return () => controller.abort();
  }, [runId, threadId, assistantMessageId]);
  useEffect(() => { if (text) onRequestLayout?.(); }, [text, onRequestLayout]);
  return text ? <div className="mt-2 whitespace-pre-wrap break-words">{text}</div> : null;
}
