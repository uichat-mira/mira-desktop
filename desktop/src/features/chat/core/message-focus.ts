import type { ChatRuntime } from "@/shared/uchat/core";
import type { UChatMessageFocus } from "@/shared/uchat/ui/UChatThreadView";
import type { TrajectoryBinding } from "@ui-chat-mira/core/trajectory";

type Intent = (TrajectoryBinding & Pick<UChatMessageFocus, "approvalId" | "activityId">)
  | {threadId: string; userMessageId: string};
type Receiver = (target: Intent) => void;

// The chat route may not be mounted when a result is opened from Settings.
// Hand off once, scoped to the live account runtime, never in browser history.
const active = new WeakMap<ChatRuntime, Receiver>();
const pending = new WeakMap<ChatRuntime, Intent>();

export function revealChatMessage(runtime: ChatRuntime, target: Intent) {
  const receive = active.get(runtime);
  if (receive) receive(target);
  else pending.set(runtime, target);
}

export function receiveChatMessageFocus(runtime: ChatRuntime, receive: Receiver) {
  active.set(runtime, receive);
  const target = pending.get(runtime);
  if (target) {
    pending.delete(runtime);
    receive(target);
  }
  return () => {
    if (active.get(runtime) === receive) active.delete(runtime);
  };
}
