function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export const clip = (value: string, max: number) => Array.from(value).slice(0, max).join("");

// Handles both event mentions ({ id: { open_id } }) and list-API mentions ({ id: "ou_..." }).
export function normalizeMentions(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map(entry => {
    const id = entry.id;
    const openId = typeof id === "string" ? id : isRecord(id) && typeof id.open_id === "string" ? id.open_id : undefined;
    return { key: entry.key, openId, name: typeof entry.name === "string" ? entry.name.trim() : "" };
  });
}

export function renderMentions(text: string, mentions: ReturnType<typeof normalizeMentions>, botOpenId?: string) {
  // Match whole Feishu tokens once. Names may contain other tokens, and _1 prefixes _10.
  const replacements = new Map<string, string>();
  for (const { key, openId, name } of mentions) {
    if (typeof key !== "string") continue;
    if (botOpenId && openId === botOpenId) replacements.set(key, "");
    else if (name) replacements.set(key, "@" + name);
  }
  return text.replace(/@_user_\d+/g, key => replacements.get(key) ?? key).trim();
}
