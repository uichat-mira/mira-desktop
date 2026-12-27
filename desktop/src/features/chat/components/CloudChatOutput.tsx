import { useEffect, useState } from "react";
import { messageBinding } from "@/features/trajectory/identity";
import { get } from "@/shared/lib/request";
import { getCloudServices } from "@/shared/platform/cloudServices";
import type { ChatMessage } from "@/shared/uchat/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";

type LocalAnswer = { threadId: string; messageId: string; text: string; expiresAt: number };

// Keep the answer out of ChatMessage, Markdown resources, TTS and the history cache.
export function CloudChatOutput({ message, onRequestLayout }: { message: ChatMessage; onRequestLayout?: () => void }) {
  const owner = messageBinding(message);
  if (owner?.status !== "completed" || !message.parts.some(part => {
    const event = readActivity(part);
    return event?.kind === "tool" && event.status === "completed" && event.parentTaskId === undefined &&
      event.toolId.startsWith("mcp:mira-id-");
  })) return null;
  return <LocalAnswerText key={owner.runId} {...owner} onRequestLayout={onRequestLayout} />;
}

function LocalAnswerText({ runId, threadId, assistantMessageId, onRequestLayout }: {
  runId: string; threadId: string; assistantMessageId: string; onRequestLayout?: () => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const clear = () => {
      controller.abort();
      clearTimeout(timer);
      setText("");
    };
    const unsubscribe = getCloudServices()?.subscribe(clear);
    void get<LocalAnswer | null>("/agent/runs/" + encodeURIComponent(runId) + "/local-answer",
      { signal: controller.signal }).then(answer => {
      if (controller.signal.aborted || !answer || answer.messageId !== assistantMessageId ||
          answer.threadId !== threadId || answer.expiresAt <= Date.now()) return;
      setText(answer.text);
      timer = setTimeout(clear, answer.expiresAt - Date.now());
    }).catch(clear);
    return () => { unsubscribe?.(); clear(); };
  }, [runId, threadId, assistantMessageId]);
  useEffect(() => { if (text) onRequestLayout?.(); }, [text, onRequestLayout]);
  return text ? <div className="mt-2 whitespace-pre-wrap break-words">{text}</div> : null;
}
