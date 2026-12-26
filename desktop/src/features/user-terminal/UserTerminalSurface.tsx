import { useEffect, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { WorkbenchSurfaceContext } from "@/app/workbench/types";
import { userTerminalHost } from "@/shared/platform/desktopUserTerminal";
import i18n from "@/shared/i18n";

type Host = NonNullable<ReturnType<typeof userTerminalHost>>;
const key = "app.workbench.userTerminal";
const definitionId = "user-terminal";

export function registerUserTerminal(runtime: WorkbenchRuntime, host: Host) {
  const ids = new Map<string, string>();
  const icon = <SquareTerminal aria-hidden="true" className="h-4 w-4" />;
  const title = () => i18n.t(key + ".title");
  const unregister = runtime.registerSurface({
    id: definitionId, kind: definitionId, icon,
    title: ({instanceId}) => title() + " " + instanceId.split(":").at(-1),
    entry: { title: title(), icon, description: i18n.t(key + ".entry") },
    keepAlive: true,
    create: context => {
      const occurrence = context.owner.occurrenceId;
      let id = ids.get(occurrence);
      if (!id) {
        id = crypto.randomUUID();
        ids.set(occurrence, id);
      }
      return <UserTerminal key={id} id={id} host={host} context={context} />;
    },
  });
  const unsubscribe = runtime.subscribeLifecycle(event => {
    if (event.type !== "surface-disposed" || event.definitionId !== definitionId) return;
    const id = ids.get(event.owner.occurrenceId);
    if (id) host.close(id);
    ids.delete(event.owner.occurrenceId);
  });
  return () => {
    unsubscribe();
    unregister();
    ids.forEach(id => host.close(id));
    ids.clear();
  };
}

export function UserTerminalRegistration() {
  const runtime = useWorkbenchRuntime();
  useEffect(() => {
    const host = userTerminalHost();
    if (host) return registerUserTerminal(runtime, host);
  }, [runtime]);
  return null;
}

function UserTerminal({id, host, context}: {id: string; host: Host; context: WorkbenchSurfaceContext}) {
  const {t} = useTranslation();
  const visible = useWorkbenchSelector(state => state.auxiliaryVisible) && context.active;
  const prefix = "chat:thread:";
  const session = context.owner.sessionId;
  const threadId = session.startsWith(prefix) ? session.slice(prefix.length) : "";
  const [failed, setFailed] = useState(false);
  const exitLabel = t(key + ".exit");
  useEffect(() => {
    if (!visible || !threadId) return;
    let active = true;
    setFailed(false);
    void host.mount(id, threadId, exitLabel).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [visible, threadId, host, id, exitLabel]);
  if (!threadId) return <div className="p-5 text-sm text-text-secondary">{t(key+".noThread")}</div>;
  return <div className="relative h-full min-h-0 bg-surface-primary p-2 text-text-primary">
    <div id={id} className="h-full min-h-0" />
    {failed && <div role="alert" className="absolute inset-0 p-5 text-sm text-danger-text">{t(key+".error")}</div>}
  </div>;
}
