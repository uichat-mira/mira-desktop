import { Bot, MessagesSquare, Send } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChannelBinding } from "@/shared/api/pi-channel";
import Badge from "@/shared/ui/Badge";

const icons = { weixin: MessagesSquare, wecom: Bot, feishu: Send };
type Channel = ChannelBinding["channel"];

export function ChannelSidebar({ selected, onSelect, counts, pending }: {
  selected: Channel;
  onSelect: (channel: Channel) => void;
  counts: Record<Channel, number>;
  pending: Record<Channel, number>;
}) {
  const { t } = useTranslation();
  return <nav className="stable-scrollbar min-h-0 overflow-y-auto border-r border-border pr-3"
    aria-label={t("channelsPage.title")}>
    <ul className="divide-y divide-border">
      {(["weixin", "wecom", "feishu"] as const).map(channel => {
        const Icon = icons[channel];
        const active = selected === channel;
        const label = t("channelsPage." + channel);
        return <li key={channel}>
          <button type="button" aria-current={active ? "page" : undefined} aria-label={label}
            onClick={() => onSelect(channel)}
            className={`grid w-full grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-1.5 border-l-2 px-2 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/30 ${
              active ? "border-l-primary bg-surface-soft" : "border-l-transparent hover:bg-surface-secondary"}`}>
            <span className={`flex size-7 items-center justify-center rounded-ui-control ${
              active ? "bg-primary/10 text-primary" : "bg-surface-secondary text-icon-secondary"}`}>
              <Icon className="size-4" />
            </span>
            <span className="min-w-0 truncate text-sm font-medium text-text-primary">{label}</span>
            {pending[channel] ? <span title={t("channelsPage.awaiting") + " " + pending[channel]}>
              <Badge size="sm" variant="primary"><span aria-hidden className="mr-1 size-1.5 rounded-full bg-primary" />{pending[channel]}</Badge>
            </span>
              : <Badge size="sm" variant={active ? "primary" : "muted"}>{counts[channel]}</Badge>}
          </button>
        </li>;
      })}
    </ul>
  </nav>;
}
