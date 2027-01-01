export interface ChannelScope {
  readonly accountId: string;
  readonly channel: "wecom" | "weixin" | "feishu" | "qq";
  readonly instanceId: string;
}

export interface ChannelInstance extends ChannelScope {
  readonly enabled: boolean;
  readonly credentialRef: string;
  readonly botId?: string;
}

export interface ChannelTarget {
  readonly kind: "direct" | "group";
  readonly chatId: string;
  readonly topicId?: string;
}

export interface Attachment {
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export type AttachmentFailure =
  | "attachment_forbidden" | "attachment_expired" | "attachment_too_large" | "attachment_failed";

export interface PendingAttachment {
  /** Only the receiving host may start a download, after authorization and replay checks. */
  download(signal: AbortSignal): Promise<Attachment | AttachmentFailure>;
}

type Content<T = Attachment> =
  | { readonly text: string; readonly attachments?: readonly T[] }
  | { readonly text?: string; readonly attachments: readonly [T, ...T[]] };

/** Host-owned, opaque choice IDs. Adapters only translate native interactions. */
export interface ChannelMenu {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly buttons: readonly { readonly label: string; readonly key: string }[];
}

export type InboundMessage = Content<Attachment | PendingAttachment> & {
  readonly eventId: string;
  readonly senderId: string;
  readonly target: ChannelTarget;
  readonly mentioned?: boolean;
  /** Set only for a single original text item, without quote, forwarding or media. */
  readonly standaloneText?: boolean;
  readonly action?: { readonly menuId: string; readonly key: string };
};

export type OutboundMessage = Content & {
  readonly deliveryId: string;
  /** Revalidate just before committing a message, including after a media upload. */
  readonly isCurrent?: () => boolean;
  readonly target: ChannelTarget;
  readonly replyTo?: string;
  readonly menu?: ChannelMenu;
};

export type DeliveryResult =
  | { status: "accepted"; receiptId?: string }
  | { status: "failed"; code: string; retryable: boolean }
  | { status: "unknown"; code: string };

export type ChannelStatus =
  | "stopped" | "connecting" | "connected" | "reconnecting" | "stopping" | "failed";
export type DisconnectReason = "network" | "unauthorized" | "forbidden" | "configuration";
export type FailureReason = DisconnectReason | "load_failed" | "connect_failed" | "close_failed";

export interface ChannelHost {
  loadAdapter(channel: ChannelScope["channel"]): Promise<ChannelAdapter>;
  getCredential(scope: ChannelScope, ref: string, signal: AbortSignal): Promise<string>;
  readState(scope: ChannelScope, key: string, signal: AbortSignal): Promise<string | undefined>;
  writeState(scope: ChannelScope, key: string, value: string | null, signal: AbortSignal): Promise<void>;
  /** Called for each usable connection, including automatic reconnects. */
  onConnected?(scope: ChannelScope, signal: AbortSignal): void;
  /** Resolve only after the event has been accepted by the host. */
  onMessage(scope: ChannelScope, message: InboundMessage, signal: AbortSignal): Promise<void>;
}

export interface AdapterContext {
  readonly instance: ChannelInstance;
  readonly signal: AbortSignal;
  getCredential(): Promise<string>;
  readState(key: string): Promise<string | undefined>;
  writeState(key: string, value: string | null): Promise<void>;
  receive(message: InboundMessage): Promise<void>;
  disconnect(reason?: DisconnectReason): void;
}

export interface ChannelAdapter {
  /** Honour signal during setup and release partial resources if setup rejects. */
  connect(context: AdapterContext): Promise<ChannelConnection>;
}

export interface ChannelConnection {
  send(message: OutboundMessage): Promise<DeliveryResult>;
  /** Resolve after all listeners and polling have stopped. */
  close(): Promise<void>;
  /**
   * Optional best-effort typing/loading indicator. Never part of durable
   * delivery: implementations must not retry or block answers on failure.
   * `active=true` starts (or keeps alive) for a run; `active=false` stops it.
   * A platform that already shows a visible placeholder must replace or close
   * it when stopping, so no misleading "typing" state survives completion,
   * failure, cancellation or an approval prompt.
   */
  typing?(request: TypingIndicatorRequest, active: boolean, options?: TypingIndicatorOptions): Promise<void>;
}

export interface TypingIndicatorRequest {
  readonly runId: string;
  readonly target: ChannelTarget;
  readonly replyTo?: string;
}

export interface TypingIndicatorOptions {
  /**
   * Text to leave in a visible placeholder when it is closed without a
   * replacement reply (failure, cancellation, approval, revoked binding).
   * Platforms without a placeholder ignore it.
   */
  readonly closingText?: string;
}
