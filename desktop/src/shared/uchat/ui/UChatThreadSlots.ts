import type { ComponentType, ReactNode, RefObject } from "react";
import type { ActivityAnchor } from "./durableActivityPresentation";
import type { ChatMessage } from "../core";

export type UChatMessageExtensionPlacement = "content" | "actions";

export type UChatMessageExtensionProps = {
  message: ChatMessage;
  placement: UChatMessageExtensionPlacement;
  onPreviewImage: (src: string) => void;
  onRequestLayout: () => void;
  /** Display-only text for the explicit Copy action. Never used for send or replay. */
  copyText?: RefObject<string | null>;
};

export type UChatThreadSlots = {
  assistantIdentity?: (message: ChatMessage) => { name: string; avatar: ReactNode } | undefined;
  WebLink?: ComponentType<{ threadId: string; href: string; children?: ReactNode }>;
  WorkspaceReferenceLink?: ComponentType<{ message: Pick<ChatMessage, "id" | "threadId">; href: string; children?: ReactNode }>;
  DurableActivityAction?: ComponentType<{ message: ChatMessage; activity: ActivityAnchor }>;
  MessageExtensions?: ComponentType<UChatMessageExtensionProps>;
  ComposerTools?: ComponentType<{ inputRef: RefObject<HTMLTextAreaElement>; disabled: boolean; threadId: string | null }>;
  HeaderCorner?: ComponentType;
  Welcome?: ComponentType;
};
