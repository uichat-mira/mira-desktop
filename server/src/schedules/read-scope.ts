import { AsyncLocalStorage } from "node:async_hooks";

// The native read implementation also serves interactive chats. A scheduled
// invocation must stay on its single approved descriptor-checked read path.
export const scheduledRead = new AsyncLocalStorage<(path: string) => Promise<string>>();
