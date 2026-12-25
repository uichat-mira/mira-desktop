import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { bindWeixinThread, type WeixinPeer } from "@/shared/api/weixin";
import { createBoundThread, bindBotDirect, type BotChannel, type ChannelBinding } from "@/shared/api/pi-channel";
import { getThreads, listChatWorkspaces, type Thread } from "@/shared/api/thread";
import { Modal } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import Switch from "@/shared/ui/Switch";

export type BindingTarget =
  | { channel: "weixin"; peer: WeixinPeer; threadId?: string | null }
  | { channel: BotChannel; botId: string; binding?: ChannelBinding; senderId?: string };

export function ChatBinding({ target, bindings, onClose, onSaved }: {
  target: BindingTarget;
  bindings: ChannelBinding[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const wx = target.channel === "weixin";
  const bot = wx ? target.peer.botId : target.botId;
  const current = wx ? target.threadId : target.binding?.threadId;
  const [peer, setPeer] = useState(wx ? target.peer.peerId : target.binding?.senderId ?? target.senderId ?? "");
  const [owner, setOwner] = useState(wx || target.binding?.audience === "owner");
  const [chosen, setChosen] = useState(owner ? current ?? "" : "");
  const [threads, setThreads] = useState<Thread[]>([]);
  const [spaces, setSpaces] = useState(new Map<string, string>());
  const [search, setSearch] = useState("");
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!owner) return;
    let active = true;
    Promise.all([getThreads({ status: "active", sortBy: "updatedAt", sortOrder: "desc" }), listChatWorkspaces()])
      .then(([rows, workspaces]) => {
        if (!active) return;
        setThreads(rows.filter(row => !row.knowledgeBaseId && row.status === "active"));
        setSpaces(new Map(workspaces.map(w => [w.id, w.name])));
      }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [owner]);

  const shared = new Set(bindings.filter(b => b.audience !== "owner").map(b => b.threadId));
  const label = (row: Thread) => [row.title || t("channelsPage.untitled"), spaces.get(row.workspaceId ?? "")].filter(Boolean).join(" · ");
  const options = threads.filter(row => !shared.has(row.id) && label(row).toLowerCase().includes(search.trim().toLowerCase()));
  const duplicate = !wx && !target.binding && bindings.some(b => b.channel === target.channel &&
    b.instanceId === bot && b.kind === "direct" && b.senderId === peer.trim());

  const feishu = target.channel === "feishu";
  const qq = target.channel === "qq";
  const invalid = feishu && !!peer.trim() && !/^ou_[A-Za-z0-9_]+$/.test(peer.trim());
  async function save() {
    setSaving(true);
    setError("");
    try {
      if (!chosen) {
        const name = t("channelsPage." + target.channel);
        await createBoundThread(target.channel, bot, peer.trim(), owner, t("channelsPage.newTitle", { name }));
      } else if (wx) await bindWeixinThread(target.peer, chosen);
      else await bindBotDirect(target.channel, bot, peer.trim(), chosen, owner);
      onSaved();
    } catch {
      setError(t("channelsPage.bindFailed"));
      setSaving(false);
    }
  }

  return <Modal open width={460} title={t("channelsPage.bind")} onClose={onClose} closable={!saving}
    footer={<Button onClick={save} disabled={saving || !peer.trim() || duplicate || invalid ||
      (!!chosen && !threads.some(row => row.id === chosen && !shared.has(row.id)))}>
      {t(chosen ? "channelsPage.bindExisting" : "channelsPage.createBind")}
    </Button>}>
    <div className="space-y-4">
      {wx ? <p className="break-all text-text-secondary">{t("channelsPage.scanPeer", { id: peer })}</p> : <>
        <p className="break-all text-xs text-text-secondary">{t("channelsPage." + target.channel)} · {bot}</p>
        <TextInput label={t(feishu ? "channelsPage.openId" : qq ? "channelsPage.qqPeerId" : "channelsPage.peerId")} value={peer}
          disabled={!!target.binding || !!target.senderId || saving}
          onChange={value => { setPeer(value); setOwner(false); setChosen(""); }}
          error={duplicate ? t("channelsPage.duplicate") : invalid ? t("channelsPage.invalidPeer") : undefined} />
        {target.senderId && <p className="text-xs text-text-secondary">{t("channelsPage.afterBind")}</p>}
        <div className="flex items-center justify-between">
          <span>{t(feishu ? "channelsPage.feishuOwner" : qq ? "channelsPage.qqOwner" : "channelsPage.ownerCheck")}</span>
          <Switch checked={owner} ariaLabel={t(feishu ? "channelsPage.feishuOwner" : qq ? "channelsPage.qqOwner" : "channelsPage.ownerCheck")} disabled={!peer.trim() || saving}
            onChange={() => { setOwner(!owner); setChosen(""); setError(""); }} />
        </div>
      </>}
      <p className="text-xs leading-5 text-text-secondary">{t(owner ? "channelsPage.ownerHint" : "channelsPage.guestHint")}</p>
      {owner && <>
        <TextInput value={search} onChange={setSearch} placeholder={t("channelsPage.search")} ariaLabel={t("channelsPage.search")} />
        <div className="max-h-56 space-y-1 overflow-y-auto" role="radiogroup" aria-label={t("channelsPage.bind")}>
          {[{ id: "", title: t("channelsPage.new") }, ...options.map(row => ({ id: row.id, title: label(row) }))].map(row => (
            <label key={row.id} className={`flex cursor-pointer items-center gap-2 rounded-ui-control px-3 py-2 hover:bg-surface-secondary ${chosen === row.id ? "bg-primary/10 text-primary" : ""}`}>
              <input className="accent-primary" type="radio" name="channel-thread" value={row.id} checked={chosen === row.id} disabled={saving} onChange={() => setChosen(row.id)} />
              <span className="truncate" title={row.title}>{row.title}</span>
            </label>
          ))}
        </div>
        {failed && <p role="alert">{t("channelsPage.loadFailed")}</p>}
      </>}
      {error && <p role="alert" className="text-danger-text">{error}</p>}
    </div>
  </Modal>;
}
