import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Bot, UserRound, ArrowLeft, ArrowRight, Ellipsis, ExternalLink, RotateCw, Settings, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Button, IconButton } from "@/shared/ui/Button";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { openExternalUrl } from "@/shared/platform/desktopRuntime";
import type { BrowserOccurrenceController } from "./BrowserWorkbenchNativeCoordinator";
import { BrowserPlugins } from "./BrowserPlugins";
import { BrowserNativeViewport } from "./BrowserNativeViewport";
import { parseBrowserAddress } from "@/features/browser/core/url";

const key = "app.workbench.browser";
const MENU_TRIGGER_CLASS =
  "shrink-0 rounded-full flex h-8 w-8 items-center justify-center border border-border/70 bg-surface-primary text-icon-secondary hover:bg-surface-secondary hover:text-icon-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20";

export function BrowserMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-0 items-center justify-center px-5 text-center text-sm text-text-secondary" role="status">
      {children}
    </div>
  );
}

type BrowserChromeProps = {
  controller: BrowserOccurrenceController;
  visible: boolean;
  lease?: string;
  onClearProfile?: () => Promise<void>;
  onRetryTarget?: (url?: string) => boolean;
};

export function BrowserChrome(props: BrowserChromeProps) {
  const inRouter = useInRouterContext();
  return inRouter ? <RoutedBrowserChrome {...props} /> : <BrowserChromeContent {...props} />;
}

function RoutedBrowserChrome(props: BrowserChromeProps) {
  const navigate = useNavigate();
  return <BrowserChromeContent {...props} onOpenSettings={() => navigate("/settings/browser")} />;
}

function BrowserChromeContent({ controller, visible, lease, onClearProfile, onRetryTarget, onOpenSettings }: BrowserChromeProps & {
  onOpenSettings?: () => void;
}) {
  const { t } = useTranslation();
  const state = useSyncExternalStore(
    controller.subscribe, controller.getSnapshot, controller.getSnapshot,
  );
  const { frame, addressFailure } = state;
  const [controlError,setControlError]=useState(false);
  const [switching,setSwitching]=useState(false);
  const human=frame.control==="human" || frame.control===undefined;
  const handoff=frame.control==="handoff";
  const toggleControl=async()=>{
    setSwitching(true);setControlError(false);
    try { if (!await controller.setControl(human?"ai":"human")) setControlError(true); }
    catch {setControlError(true)} finally{setSwitching(false)}
  };
  const current = frame.target?.url ?? state.restoreTarget?.url ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [submittedInvalid, setSubmittedInvalid] = useState(false);
  const [externalError, setExternalError] = useState(false);
  const [clearError, setClearError] = useState(false);
  const [clearing, setClearing] = useState(false);
  const addressRef = useRef<HTMLInputElement>(null);
  const selectOnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!selectOnFocus.current || draft === null) return;
    selectOnFocus.current = false;
    addressRef.current?.select();
  }, [draft]);
  const presentation = useMemo(() => ({
    present: (bounds: Parameters<BrowserOccurrenceController["present"]>[0]) => controller.present(bounds),
    hide: () => controller.hide(),
  }), [controller]);
  const displayAddress = current ? new URL(current).host : "";
  const finishEditing = () => {
    setDraft(null);
    setSubmittedInvalid(false);
    addressRef.current?.blur();
  };
  const submit = () => {
    if (!human) return;
    setExternalError(false);
    // The abbreviated, unfocused address is never a navigation target.
    if (frame.error?.code === "destroyed") {
      const parsed = parseBrowserAddress(draft ?? current);
      if (!parsed.ok) {
        setSubmittedInvalid(true);
        return;
      }
      if (onRetryTarget?.(parsed.target.url)) finishEditing();
      return;
    }
    controller.loadUrl(draft ?? current);
    if (controller.getSnapshot().addressFailure) setSubmittedInvalid(true);
    else finishEditing();
  };
  const canOpenExternal = frame.address === "observed" && Boolean(frame.target) && !frame.error && !frame.crashed;
  const retry = () => {
    finishEditing();
    if (frame.error?.code === "destroyed") {
      onRetryTarget?.();
    } else if (current) controller.loadUrl(current);
  };
  const openExternal = () => {
    setExternalError(false);
    if (canOpenExternal && frame.target) {
      void openExternalUrl(frame.target.url).catch(() => setExternalError(true));
    }
  };
  const invalidAddress = submittedInvalid && (Boolean(addressFailure) || frame.error?.code === "destroyed");
  const status = handoff ? t(key+".handoffPending") : controlError ? t(key+".handoffFailed") : clearError ? t(key + ".clearFailed") : externalError ? t(key + ".externalFailed") :
    invalidAddress ? t(key + ".invalidAddress") :
    frame.crashed ? t(key + ".crashed") :
    frame.error ? t(key + ".failed", { error: frame.error.description ?? String(frame.error.code ?? "") }) :
    frame.loading ? t(key + ".loading") : null;
  const pluginBlock = handoff || switching ? t(key + ".handoffPending") :
    !human ? t(key + ".plugins.CONTROL_REQUIRED") :
    frame.loading ? t(key + ".loading") :
    !canOpenExternal ? status ?? t(key + ".empty") : null;
  const showPage = visible && Boolean(frame.target) && !frame.crashed && !frame.error;
  const reloadLabel = t(key + (frame.loading ? ".stop" : ".reload"));
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-primary" data-browser-chrome="">
      <div className="mira-window-no-drag flex shrink-0 items-center gap-1.5 border-b border-border/60 px-2 py-1.5"
        data-browser-toolbar="">
        <div className="flex shrink-0 items-center rounded-full border border-border/70 bg-surface-primary px-0.5"
          role="group" aria-label={t(key + ".navigation")}>
          <IconButton size="xs" className="rounded-full" ariaLabel={t(key + ".back")} title={t(key + ".back")}
            disabled={!human || !frame.canGoBack} onClick={() => { finishEditing(); controller.goBack(); }}>
            <ArrowLeft className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton size="xs" className="rounded-full" ariaLabel={t(key + ".forward")} title={t(key + ".forward")}
            disabled={!human || !frame.canGoForward} onClick={() => { finishEditing(); controller.goForward(); }}>
            <ArrowRight className="h-3.5 w-3.5" />
          </IconButton>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border/70" />
          <IconButton size="xs" className="rounded-full" ariaLabel={reloadLabel} title={reloadLabel}
            disabled={!human || (!current && !frame.loading && frame.error?.code !== "destroyed")} onClick={() => {
              finishEditing();
              if (frame.loading) controller.stop();
              else if (frame.error || frame.crashed) retry();
              else controller.reload();
            }}>
            {frame.loading ? <X className="h-3.5 w-3.5" /> : <RotateCw className="h-3.5 w-3.5" />}
          </IconButton>
        </div>
        {frame.control && <IconButton size="xs" className="rounded-full border border-border/70"
          ariaLabel={t(key+(human?".giveToAi":".takeControl"))}
          title={t(key+(handoff?".handoffPending":human?".giveToAi":".takeControl"))}
          disabled={handoff || switching || frame.crashed}
          onClick={()=>void toggleControl()}>
          {human ? <UserRound className="h-4 w-4"/> : <Bot className="h-4 w-4"/>}
        </IconButton>}
        <form className="min-w-0 flex-1" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <input
            ref={addressRef}
            aria-label={t(key + ".address")}
            aria-invalid={invalidAddress}
            title={current || undefined}
            placeholder={t(key + ".placeholder")}
            readOnly={!human}
            autoComplete="off"
            spellCheck={false}
            value={draft ?? displayAddress}
            className="h-8 w-full min-w-0 rounded-full border border-border/70 bg-surface-primary px-3 text-center text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-primary focus:text-left focus:outline-none focus:ring-2 focus:ring-primary/20"
            onFocus={() => {
              selectOnFocus.current = true;
              setDraft(current);
            }}
            onChange={(event) => {
              setDraft(event.target.value);
              setSubmittedInvalid(false);
            }}
            onBlur={() => {
              selectOnFocus.current = false;
              setDraft(null);
              setSubmittedInvalid(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                finishEditing();
              }
            }}
          />
        </form>
        {visible && lease && <BrowserPlugins key={lease + human} lease={lease} url={current}
          triggerClass={MENU_TRIGGER_CLASS}
          blockedReason={pluginBlock} />}
        <DropdownMenu
          align="end" sideOffset={6}
          trigger={<button type="button" className={MENU_TRIGGER_CLASS}
            aria-label={t(key + ".more")} title={t(key + ".more")}>
            <Ellipsis className="h-4 w-4" aria-hidden="true" />
          </button>}
          items={[
            { id: "external", label: t(key + ".external"), leadingIcon: <ExternalLink className="h-4 w-4" />, disabled: !canOpenExternal },
            { id: "profile", label: t(key + ".profile"), title: t(key + ".profileHint"), trailingText: t(key + ".profilePersistent"), disabled: true },
            { id: "clear-profile", label: t(key + ".clearProfile"), disabled: !onClearProfile || clearing || frame.error?.code === "destroyed" },
            ...(onOpenSettings ? [{ id: "settings", label: t(key + ".settings"), leadingIcon: <Settings className="h-4 w-4" /> }] : []),
          ]}
          onSelect={(item) => {
            if (item.id === "external") openExternal();
            if (item.id === "settings") onOpenSettings?.();
            if (item.id === "clear-profile" && onClearProfile && !clearing) {
              setClearError(false);
              setClearing(true);
              void onClearProfile().catch(() => setClearError(true)).finally(() => setClearing(false));
            }
          }}
        />
      </div>
      {status ? <div className="shrink-0 px-3 py-1.5 text-xs text-text-secondary" role="status">{status}</div> : null}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {showPage ? <BrowserNativeViewport presentation={presentation} /> : (
          visible ? <BrowserMessage>{frame.crashed || frame.error ? (
            <div className="flex flex-col items-center gap-3">
              <span>{t(key + ".retry")}</span>
              <Button size="sm" onClick={retry} disabled={!human || (!current && frame.error?.code !== "destroyed")}>{t(key + ".retryAction")}</Button>
            </div>
          ) : t(key + ".empty")}</BrowserMessage> : null
        )}
      </div>
    </div>
  );
}
