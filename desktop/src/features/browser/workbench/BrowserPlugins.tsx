import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BookOpen, ChevronDown, Puzzle, Plus, Globe2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Switch } from "@/shared/ui/Switch";
import { Modal } from "@/shared/ui/Modal";
import {
  requestBrowserPlugins, type InstalledPlugin, type PluginList, type PluginCommand, type PluginReview,
} from "@/shared/platform/desktopBrowser";

type Props = { lease: string; url: string; blockedReason: string | null; triggerClass: string };
type Review = { command: PluginCommand; item?: InstalledPlugin; preview?: PluginReview };
const prefix = "app.workbench.browser.plugins.";
const reason = (error: unknown) => {
  const code = String(error).match(/INVALID_VERSION|INVALID_PERMISSION|INVALID_SOURCE|INVALID_SITE|PLUGIN_EXECUTION_FAILED|PLUGIN_STORAGE_FAILED|PLUGIN_STORE_INVALID|PLUGIN_LIMIT|CONTROL_REQUIRED|PAGE_CHANGED|APPROVAL_REQUIRED|INVALID_PACKAGE|STALE_OPERATION/)?.[0];
  return code ?? "failed";
};

// Keep the dialog through redirects, but never carry a draft or approval to another document.
export function BrowserPlugins(props: Props) {
  const [open, setOpen] = useState(false);
  return <PluginPanel key={props.url} {...props} open={open} setOpen={setOpen} />;
}

function PluginPanel({ lease, url, blockedReason, triggerClass, open, setOpen }: Props & {
  open: boolean; setOpen: (value: boolean) => void;
}) {
  const site = url ? new URL(url).origin : "";
  const { t } = useTranslation();
  const label = (key: string) => t(prefix + key);
  const enabled = blockedReason === null;
  const [list, setList] = useState<PluginList>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [review, setReview] = useState<Review>();
  const trigger = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const active = list?.plugins.filter(p => p.applicable && !p.error).length ?? 0;
  const proposal = list?.proposal;
  const action = review?.command.action;
  const candidate = review?.preview?.pkg;
  const item = review?.item;
  const title = review ? label("review") : draft !== null ? label("import") : label("title");
  const old = list?.plugins.find(p => p.id === "mira-outline");

  useEffect(() => {
    if (!enabled) {
      setList(undefined);
      setError("");
      setReview(undefined);
      setDraft(null);
      return;
    }
    const ticket = ++sequence.current;
    let retry: ReturnType<typeof setTimeout>;
    const refresh = () => requestBrowserPlugins(lease, site, { kind: "list" }).then(result => {
      if (ticket === sequence.current && open && result.plugins.some(p => p.applicable && !p.running && !p.error)) {
        retry = setTimeout(refresh, 600);
      }
      if (ticket === sequence.current) { setList(result); setError(result.problem ?? ""); }
    }).catch(err => { if (ticket === sequence.current) setError(reason(err)); });
    void refresh();
    return () => { sequence.current++; clearTimeout(retry); };
  }, [enabled, lease, site, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = body.current?.closest("section");
    const focus = () => (body.current?.querySelector("textarea") ?? body.current)?.focus();
    focus();
    const intercept = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) dismiss();
      } else if (event.key === "Tab" && dialog) {
        const all = [...dialog.querySelectorAll<HTMLElement>("button:enabled,textarea,summary")];
        const index = all.indexOf(document.activeElement as HTMLElement);
        if (index === -1 || (event.shiftKey ? index === 0 : index === all.length - 1)) {
          event.preventDefault();
          all[event.shiftKey ? all.length - 1 : 0]?.focus();
        }
      }
    };
    window.addEventListener("keydown", intercept, true);
    return () => window.removeEventListener("keydown", intercept, true);
  }, [open, title, busy]);

  function dismiss() {
    setError("");
    if (review) setReview(undefined);
    else if (draft !== null) setDraft(null);
    else { setOpen(false); trigger.current?.focus(); }
  }
  function reviewPackage(preview: PluginReview) {
    const { pkg, digest, source } = preview;
    const installed = list?.plugins.find(p => p.id === pkg.id);
    setReview({ preview, item: installed, command: {
      action: installed ? "update" : "install", id: pkg.id, pkg, source, approvedDigest: digest,
    } });
  }
  async function inspect() {
    setError(""); setBusy(true);
    try {
      if (draft && draft.length > 100000) throw new Error("INVALID_PACKAGE");
      const preview = await requestBrowserPlugins(lease, site, draft === null
        ? { kind: "preview", builtin: true } : { kind: "preview", pkg: JSON.parse(draft) });
      reviewPackage(preview);
    } catch (err) { setError(err instanceof SyntaxError ? "INVALID_PACKAGE" : reason(err)); }
    finally { setBusy(false); }
  }
  async function change(command: PluginCommand) {
    setBusy(true); setError(""); sequence.current++;
    try {
      const result = await requestBrowserPlugins(lease, site, { kind: "change", command });
      setList(result); setDraft(null); setReview(undefined);
      if (command.action === "open") { setOpen(false); trigger.current?.focus(); }
    } catch (err) { setError(reason(err)); }
    finally { setBusy(false); }
  }
  const confirm = (p: InstalledPlugin, command: PluginCommand) => {
    setError(""); setReview({ item: p, command });
  };
  const permissions = (p: InstalledPlugin | PluginReview["pkg"]) => p.permissions.map(label).join(" · ");
  const details = (p: InstalledPlugin) => (
    <details key={p.id} className="border-t border-border py-3 first:border-0">
      <summary className="flex cursor-pointer list-none items-center gap-3">
        {p.source === "builtin" ? <BookOpen size={18} /> : <Puzzle size={18} />}
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{p.name} <span className="text-xs text-text-tertiary">v{p.version}</span></span>
          <span className="text-xs text-text-secondary">{label(p.source)} · {p.error ? label(reason(p.error)) :
            label(!p.enabled ? "disabled" : !p.applicable ? "other" : p.running ? "running" : "ready")}</span>
        </span>
        {p.applicable && p.running && <Button size="xs" variant="ghost" disabled={busy}
          onClick={() => void change({ id: p.id, action: "open" })}>{label("open")}</Button>}
        <Switch size="sm" checked={p.enabled} ariaLabel={p.name} disabled={busy}
          onChange={() => void change({ id: p.id, action: p.enabled ? "disable" : "enable" })} />
        <ChevronDown size={14} />
      </summary>
      <div className="mt-3 space-y-2 pl-7 text-xs text-text-secondary">
        <div>{permissions(p)}</div>
        {p.grants.map(origin => <div key={origin} className="flex items-center justify-between gap-2">
          <span className="break-all">{origin}</span>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => confirm(p,{ action:"revoke", id:p.id, site:origin })}>{label("revoke")}</Button>
        </div>)}
        <div className="flex flex-wrap gap-2">
          {!p.grants.includes(site) && (p.source === "builtin" || p.sites.includes(site)) &&
            <Button size="xs" variant="outline" disabled={busy} onClick={() => confirm(p,{ action:"grant", id:p.id, site })}>{label("grant")}</Button>}
          {p.previousVersion && <Button size="xs" variant="outline" disabled={busy} onClick={() => confirm(p,{action:"rollback",id:p.id})}>{label("rollback")} v{p.previousVersion}</Button>}
          <Button size="xs" variant="danger-ghost" disabled={busy} onClick={() => confirm(p,{action:"uninstall",id:p.id})}>{label("uninstall")}</Button>
        </div>
      </div>
    </details>
  );

  return <>
    <button type="button" ref={trigger} className={triggerClass + " relative"}
      aria-label={label("title")} title={blockedReason ?? label("title")}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <Puzzle size={16} />
      {proposal ? <span aria-label={label("pending")} className="absolute -right-1 -top-1 rounded-full bg-primary px-1 text-[10px] leading-4 text-white">!</span> : active > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-primary px-1 text-[10px] leading-4 text-white">{active}</span>}
    </button>
    <Modal open={open} width={490} title={title} onClose={dismiss}
      closable={!busy} enableEscapeClose={false} maskClosable={!review && draft === null}
      footer={enabled && (review || draft !== null) ? <>
        <Button size="sm" variant="ghost" disabled={busy} onClick={dismiss}>{label("cancel")}</Button>
        <Button size="sm" variant={action === "uninstall" || action === "revoke" ? "danger" : "primary"}
          disabled={busy || (!review && !draft?.trim())}
          onClick={() => void (review ? change(review.command) : inspect())}>
          {busy ? label("working") : label(action ?? "review")}
        </Button>
      </> : null}>
      {blockedReason !== null ?
        <div ref={body} tabIndex={-1} role="status" className="outline-none">{blockedReason}</div> :
        <div ref={body} tabIndex={-1} className="space-y-4 outline-none">
        {error && <div role="alert" className="text-sm text-red-600">{label(error)}</div>}
        {review ? <div className="space-y-3">
          <div className="break-all font-medium">{candidate?.name ?? item?.name}
            <span className="pl-2 text-xs text-text-secondary">{label(review.preview?.source ?? item!.source)}
              {item && " · v" + item.version}{candidate && (item ? " → v" : " · v") + candidate.version}
              {action === "rollback" && " → v" + item?.previousVersion}
            </span>
          </div>
          {candidate ? <>
            <div className="rounded-lg bg-surface-secondary p-3 text-sm">
              <div className="mb-2 font-medium">{label("scope")}</div>
              {candidate.sites.map(origin => {
                const revoked = item?.sites.includes(origin) && !item.grants.includes(origin);
                return <div className={revoked ? "break-all line-through" : "break-all"} key={origin}>
                  {item?.sites.includes(origin) ? "" : "+ "}{origin}</div>;
              })}
              {item?.grants.filter(s => !candidate.sites.includes(s)).map(s =>
                <div key={s} className="break-all line-through">− {s}</div>)}
              <div className="mt-3 border-t border-border pt-2">
                {candidate.permissions.map(p => <div key={p}>{item?.permissions.includes(p) ? "" : "+ "}{label(p)}</div>)}
                {item?.permissions.filter(p => !candidate.permissions.includes(p)).map(p =>
                  <div key={p} className="line-through">− {label(p)}</div>)}
              </div>
            </div>
            <details><summary className="cursor-pointer text-xs text-text-secondary">{label("code")} · {candidate.id}</summary>
              {[...(item ? [item] : []),candidate].map(p => <pre key={p.version}
                className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-secondary p-3 text-xs">
                {"v" + p.version + " · " + p.selector + "\n" + p.script}</pre>)}
            </details>
          </> : <>
            {"site" in review.command && <p className="break-all">{review.command.site}</p>}
            <p className="text-text-secondary">{label(action + "Hint")}</p>
            {action === "grant" && item && <p>{permissions(item)}</p>}
          </>}
        </div> : draft !== null ? <label className="block text-sm">{label("paste")}
          <textarea spellCheck={false} value={draft} onChange={e => { setDraft(e.target.value); setError(""); }}
            className="mt-2 block h-52 w-full resize-y rounded-lg border border-border bg-surface-primary p-3 font-mono text-xs focus:border-primary focus:outline-none" />
        </label> : list && !list.problem ? <>
          <div className="flex items-center gap-2 text-sm text-text-secondary">
            <Globe2 size={15} className="shrink-0" /><span className="truncate" title={site}>{site}</span>
            <span className="ml-auto shrink-0">{label("available")} {active}</span>
          </div>
          {proposal && <div className="space-y-2 rounded-xl bg-surface-secondary p-3">
            <div className="break-all font-medium">{proposal.pkg.name} · v{proposal.pkg.version}</div>
            <div className="text-xs text-text-secondary">{label("pending")} · {t(prefix + "counts", { matched: proposal.matched, output: proposal.output })}</div>
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => void change({
                action: "dismiss", id: proposal.pkg.id, digest: proposal.digest,
              })}>{label("dismiss")}</Button>
              <Button size="xs" disabled={busy} onClick={() => reviewPackage(proposal)}>{label("review")}</Button>
            </div>
          </div>}
          {list.plugins.length > 0 && <div>{list.plugins.map(details)}</div>}
          {!old && <div className="flex items-center gap-3 rounded-xl bg-surface-secondary p-3">
            <BookOpen size={20} className="shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{label("outline")} · {label("builtin")}</div>
              <div className="mt-1 text-xs text-text-secondary">{label("outlineHint")}</div>
            </div>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => void inspect()}>{label("add")}</Button>
          </div>}
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setDraft(""); setError(""); }}>
            <Plus size={15} />{label("import")}
          </Button>
        </> : !error && <div role="status">{label("working")}</div>}
        </div>}
    </Modal>
  </>;
}
