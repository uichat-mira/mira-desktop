import type { IntegrationCapabilityRecord, IntegrationCapabilityStatus } from "@/shared/api/integrations";

export type BotChannel = "wecom" | "feishu" | "qq";

type ConfiguredBot = {
  channel: BotChannel;
  instanceEnabled: boolean;
  robot: Pick<IntegrationCapabilityRecord, "enabled" | "hasSecret" | "config">;
  status?: IntegrationCapabilityStatus | null;
  connecting?: boolean;
};

export function botBotId(channel: BotChannel, config: Record<string, unknown>) {
  return String((channel === "wecom" ? config.botId : config.appId) ?? "").trim();
}

export function statusDotClass(state: string) {
  if (state === "connected") return "bg-success";
  if (state === "error" || state === "expired") return "bg-danger";
  if (state === "connecting" || state === "reconnecting") return "bg-warning";
  return "bg-cloudy-4";
}

export function botConfigured({ channel, robot, status }: Pick<ConfiguredBot, "channel" | "robot" | "status">) {
  const botId = botBotId(channel, robot.config);
  const hasSecret = status?.hasSecret ?? robot.hasSecret ?? false;
  return !!botId && hasSecret;
}

/**
 * One display state from three independent facts: saved config, instance
 * enablement and the live connection. "idle" means saved but not connected.
 */
export function botDisplayState({ channel, instanceEnabled, robot, status, connecting }: ConfiguredBot) {
  if (connecting) return "connecting";
  if (!instanceEnabled || !robot.enabled) return "disabled";
  if (!botConfigured({ channel, robot, status })) return "incomplete";
  if (!status) return "unknown";
  return status.status;
}

export type RepairAction = "config" | "retry" | "rescan";

/**
 * Status-level failures only. Message delivery failures stay on their own
 * delivery records and are not mixed into connection troubleshooting here.
 */
export function repairAction(channel: BotChannel | "weixin", code: string | null | undefined): RepairAction | undefined {
  if (!code) return undefined;
  if (channel === "weixin") {
    return code === "login_expired" || code === "expired" ? "rescan" : "retry";
  }
  if (["unauthorized", "forbidden", "configuration", "connect_failed"].includes(code)) return "config";
  return "retry";
}
