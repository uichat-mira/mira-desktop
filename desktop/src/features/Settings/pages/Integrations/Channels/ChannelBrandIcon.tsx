import type { ChannelBinding } from "@/shared/api/pi-channel";
import feishuLogo from "@/assets/brands/feishu.svg";
import qqLogo from "@/assets/brands/qq.svg";
import wechatLogo from "@/assets/brands/wechat.svg";
import wecomLogo from "@/assets/brands/wecom.svg";

// Official brand marks bundled locally: no third-party CDN request at runtime.
const brandLogos: Record<ChannelBinding["channel"], string> = {
  weixin: wechatLogo,
  wecom: wecomLogo,
  feishu: feishuLogo,
  qq: qqLogo,
};

export function ChannelBrandIcon({ channel, className = "size-5" }: {
  channel: ChannelBinding["channel"];
  className?: string;
}) {
  return <img src={brandLogos[channel]} alt="" aria-hidden="true" className={`shrink-0 object-contain ${className}`} />;
}
