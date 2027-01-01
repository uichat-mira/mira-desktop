import type { DeliveredPage } from "@/tools/read/text-page";
import { AsyncLocalStorage } from "node:async_hooks";

// The native read implementation also serves interactive chats. A scheduled
// invocation must stay on its single approved descriptor-checked read path.
type ScheduledText = {
  text: string;
  onPage?: (page: DeliveredPage) => void;
};
export const scheduledRead = new AsyncLocalStorage<(path: string) => Promise<ScheduledText>>();
