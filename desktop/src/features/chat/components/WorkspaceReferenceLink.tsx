import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { parseWorkspaceReference, type WorkspaceReference } from "@ui-chat-mira/core";
import { get } from "@/shared/lib/request";
import { isDesktopShell } from "@/shared/platform/desktopRuntime";
import type { ChatMessage } from "@/shared/uchat/core";
import { message as notice } from "@/shared/ui/Message";

export const resolveMessageWorkspaceReference = (message: Pick<ChatMessage,"id"|"threadId">, href: string) =>
  get<WorkspaceReference>(
    "/threads/" + encodeURIComponent(message.threadId) + "/messages/" + encodeURIComponent(message.id) + "/workspace-reference",
    {params: {href}},
  );

/** Round A resolves a link only. The same validated resource will be consumed
 * by Workbench and native file actions in round B, not by URL navigation. */
export function WorkspaceReferenceLink({message,href,children}: {
  message: Pick<ChatMessage,"id"|"threadId">; href: string; children?: ReactNode;
}) {
  const {t} = useTranslation();
  const [busy,setBusy] = useState(false);
  const path = parseWorkspaceReference(href);
  if (path === null || !isDesktopShell())
    return <span title={t("chat.thread.workspaceReferenceUnavailable",{defaultValue:"Workspace reference unavailable"})}>{children}</span>;
  return <button type="button" disabled={busy}
    className="appearance-none text-left font-medium text-primary underline break-all"
    title={path}
    onClick={async () => {
      setBusy(true);
      try {
        const resource = await resolveMessageWorkspaceReference(message,href);
        notice.info(t("chat.thread.workspaceReferenceResolved",{defaultValue:"Workspace resource located: {{path}}",path:resource.relativePath}));
      } catch (error) {
        notice.error(error instanceof Error ? error.message : t("chat.thread.workspaceReferenceUnavailable",{defaultValue:"Workspace reference unavailable"}));
      } finally { setBusy(false); }
    }}>{children}</button>;
}
