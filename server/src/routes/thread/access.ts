import type { MessageResponse } from "@/services/thread.service";
import {
  isErrorMessage,
  THREAD_ACCESS_ERROR_MESSAGE,
} from "@/utils/index.js";

/** True when a service error should be hidden as a not-found response. */
export const isThreadAccessError = (error: unknown): boolean =>
  isErrorMessage(error, THREAD_ACCESS_ERROR_MESSAGE);


type Metadata = MessageResponse["metadata"];

export function withoutPersona(metadata: Metadata) {
  const agent = metadata.agent;
  if (!agent || typeof agent !== "object" || !("persona" in agent)) return metadata;
  const { persona: _display, ...rest } = agent;
  return { ...metadata, agent: rest };
}

// A client can edit its own metadata but cannot manufacture an assistant
// identity or replace the host's run binding by replaying a cached message.
export function clientMetadata(metadata: Metadata, existing?: Metadata) {
  const agent = existing?.agent;
  if (agent && typeof agent === "object" && "persona" in agent) {
    return { ...metadata, agent };
  }
  return withoutPersona(metadata);
}

export function remoteMessage(message: MessageResponse) {
  return {
    ...message,
    metadata: withoutPersona(message.metadata),
    parts: message.parts.filter(part => !(part.type === "data" && part.name === "durable-activity" &&
      (part.value as { kind?: string } | null)?.kind === "model_thinking")),
  };
}
