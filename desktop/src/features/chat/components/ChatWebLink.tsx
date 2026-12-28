import { useState, type ReactNode } from "react";
import { Copy, ExternalLink, Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { parseBrowserAddress } from "@/features/browser/core/url";
import { BROWSER_WORKBENCH_DEFINITION_ID } from "@/features/browser/workbench/BrowserWorkbenchNativeCoordinator";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { openExternalUrl } from "@/shared/platform/desktopRuntime";
import { Button } from "@/shared/ui/Button";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { message } from "@/shared/ui/Message";
import { ModalShell } from "@/shared/ui/Modal";
import { chatWorkbenchThreadSessionId } from "../core/workbenchScope";

type Props = { href: string; threadId: string; children?: ReactNode };

export function ChatWebLink({ href, threadId, children }: Props) {
  const runtime = useWorkbenchRuntime();
  const { t } = useTranslation();
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const parsed = parseBrowserAddress(href, window.location.origin);
  if (!/^https?:\/\//i.test(href) || !parsed.ok) return <span>{children}</span>;
  const url = parsed.target.url;
  const label = (name: string) => t("chat.thread.webLink." + name);

  const open = (external = false) => {
    setMenu(false);
    setConfirm(false);
    const session = runtime.getActiveSessionId();
    if (session !== chatWorkbenchThreadSessionId(threadId) && session !== "chat:temporary:" + threadId) {
      message.error(label("changed"));
      return;
    }
    if (external) {
      void openExternalUrl(url).catch(() => message.error(label("failed")));
      return;
    }
    const browser = runtime.getSurfaceDefinition(BROWSER_WORKBENCH_DEFINITION_ID);
    if (!browser?.entry?.openAddress) {
      setConfirm(true);
      return;
    }
    const state = runtime.store.getState();
    const existing = state.auxiliaryGroup.instanceIds.find((id) => {
      const tab = state.instances[id];
      if (tab.definitionId !== browser.id) return false;
      // Before the first navigation commits, only the launch address is available.
      return (tab.resourceAddress ?? (tab.payload as { initialUrl?: string } | undefined)?.initialUrl) === url;
    });
    if (existing && runtime.focusSurface(existing)) return;
    if (!browser.entry.openAddress(url)) message.error(label("failed"));
  };
  const copy = async () => {
    const ok = await copyTextToClipboard(url).catch(() => false);
    if (ok) message.success(label("copied"));
    else message.error(label("copyFailed"));
  };

  return (
    <>
      <a
        href={url}
        title={url}
        rel="noreferrer noopener"
        onClick={(event) => {
          event.preventDefault();
          open(event.ctrlKey || event.metaKey);
        }}
        onAuxClick={(event) => event.preventDefault()}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setMenu(true);
        }}
      >
        {children}
      </a>
      {menu && (
        <DropdownMenu
          open
          onOpenChange={setMenu}
          trigger={<span aria-hidden="true" className="inline-block w-0" />}
          items={[
            { id: "sidebar", label: label("sidebar"), leadingIcon: <Globe size={15} /> },
            { id: "external", label: label("external"), leadingIcon: <ExternalLink size={15} /> },
            { id: "copy", label: label("copy"), leadingIcon: <Copy size={15} /> },
          ]}
          onSelect={({ id }) => {
            setMenu(false);
            if (id === "copy") void copy();
            else open(id === "external");
          }}
        />
      )}
      {confirm && (
        <ModalShell
          open
          title={label("title")}
          width={448}
          onClose={() => setConfirm(false)}
          footer={
            <div className="flex w-full flex-wrap items-center justify-end gap-2">
              <Button variant="ghost" size="sm" className="mr-auto" onClick={() => void copy()}>
                <Copy size={14} />{label("copy")}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setConfirm(false)}>{label("cancel")}</Button>
              <Button variant="primary" size="sm" onClick={() => open(true)}>
                <ExternalLink size={14} />{label("open")}
              </Button>
            </div>
          }
        >
          <p className="text-sm leading-6 text-text-secondary">{label("unavailable")}</p>
          <div className="mt-3 rounded-ui-control border border-border bg-surface-soft px-3 py-2.5 [overflow-wrap:anywhere]" dir="ltr">
            <bdi className="block font-medium text-text-primary">{new URL(url).host}</bdi>
            <div className="stable-scrollbar mt-1 max-h-32 select-text overflow-y-auto text-xs leading-5 text-text-secondary">{url}</div>
          </div>
        </ModalShell>
      )}
    </>
  );
}
