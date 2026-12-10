import type { ComponentType, ReactNode } from "react";
import type { ChatMessage } from "../core";

export type UChatMessageExtensionPlacement = "content" | "actions";

export type UChatMessageExtensionProps = {
  message: ChatMessage;
  placement: UChatMessageExtensionPlacement;
  onPreviewImage: (src: string) => void;
  onRequestLayout: () => void;
};

export type UChatThreadSlots = {
  WorkspaceReferenceLink?: ComponentType<{ message: Pick<ChatMessage, "id" | "threadId">; href: string; children?: ReactNode }>;
  MessageExtensions?: ComponentType<UChatMessageExtensionProps>;
  ComposerTools?: ComponentType;
  HeaderCorner?: ComponentType;
};
