import { getSession } from "../lib/sessionStorage";
import { getDesktopRuntime } from "./desktopRuntime";

export interface DesktopUserTerminal {
  mount(id: string, threadId: string, token: string, exitLabel: string): Promise<void>;
  close(id: string): void;
}

export function userTerminalHost() {
  const bridge = globalThis.window?.desktopUserTerminal;
  if (getDesktopRuntime().hostKind !== "electron" || !bridge) return null;
  return {
    async mount(id: string, threadId: string, exitLabel: string) {
      const token = getSession()?.token;
      if (!token) throw new Error("Local session required");
      await bridge.mount(id, threadId, token, exitLabel);
    },
    close: (id: string) => bridge.close(id),
  };
}
