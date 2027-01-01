import { readPersona } from "../core/persona";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { getPersonaAvatar, type PersonaChoice } from "@/shared/api/personaSelection";
import { getBuiltinAvatarPack16Options } from "@/shared/avatars";
import type { ChatMessage } from "@/shared/uchat/core";
import { UChatAssistantAvatar } from "@/shared/uchat/ui/UChatMessageBubbleShells";
import { resolveRoleAvatarSrc } from "./roleChatState";

export function messagePersona(message?: ChatMessage | null): PersonaChoice | undefined {
  if (message?.role !== "assistant") return;
  const agent = message.metadata?.agent as { persona?: unknown } | undefined;
  return readPersona(agent?.persona);
}

// Scope local avatar reads to this login's chat view. One request per package
// even when a long conversation mounts many replies at once.
const AvatarCache = createContext<Map<string, Promise<string>> | null>(null);
export function PersonaAvatarScope({ children }: { children: React.ReactNode }) {
  const cache = useMemo(() => new Map<string, Promise<string>>(), []);
  return <AvatarCache.Provider value={cache}>{children}</AvatarCache.Provider>;
}

export function usePersonaAvatar(id?: string | null) {
  const cache = useContext(AvatarCache);
  const builtin = useMemo(() =>
    id ? resolveRoleAvatarSrc(id, getBuiltinAvatarPack16Options()) : null, [id]);
  const [asset, setAsset] = useState<{ id: string; src: string }>();
  useEffect(() => {
    if (!id || !/^package:[0-9a-f]{64}$/.test(id)) return;
    let active = true;
    const pending = cache?.get(id) ?? getPersonaAvatar(id.slice(8)).then(({ mediaType, base64 }) => {
      if (mediaType !== "image/png" && mediaType !== "image/webp") throw new Error("Invalid avatar");
      return `data:${mediaType};base64,${base64}`;
    });
    if (cache && !cache.has(id)) {
      if (cache.size >= 32) cache.delete(cache.keys().next().value!);
      cache.set(id, pending);
    }
    pending.then(src => {
      if (active) setAsset({ id, src });
    }).catch(() => {
      if (cache?.get(id) === pending) cache.delete(id);
    });
    return () => { active = false; };
  }, [cache, id]);
  return asset && asset.id === id ? asset.src : builtin;
}

export function PersonaAvatar({ avatarId, name }: Pick<PersonaChoice, "name" | "avatarId">) {
  const src = usePersonaAvatar(avatarId);
  return <UChatAssistantAvatar src={src} name={name ?? "Mira"} />;
}

// Never infer an old message's author from the current thread selection.
export function assistantIdentity(message: ChatMessage) {
  const p = messagePersona(message);
  return p?.name ? { name: p.name, avatar: <PersonaAvatar {...p} /> } : undefined;
}
