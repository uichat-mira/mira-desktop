import type { ContextPreferences, ContextSettings } from "@ui-chat-mira/core/context-preferences";
import { get, put } from "../lib/request";

const path = (id?: string) => id === undefined ? "/agent-context-settings"
  : "/agent-context-settings/" + encodeURIComponent(id);

export const getContextSettings = (id: string | undefined, signal: AbortSignal) =>
  get<ContextSettings>(path(id), { signal });

export const saveContextSettings = (
  id: string | undefined, expected: ContextPreferences, settings: ContextPreferences, signal: AbortSignal,
) => put<ContextSettings>(path(id), { expected, settings }, { signal });
