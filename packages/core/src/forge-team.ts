// Forge owns persistence. The same opaque ID convention links desktop and
// main-agent sessions without matching titles, paths or conversation text.
export const FORGE_CLI = "forge_cli";
export const FORGE_INSPECT = "forge_inspect";

export function forgeScope(userId: number, threadId: string) {
  return "uchat:" + userId + ":" + encodeURIComponent(threadId) + ":";
}
export function belongsToForgeChat(scope: string, id: string) {
  return (
    id.startsWith(scope) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id.slice(scope.length),
    )
  );
}

type Event = { type: string; role: string | null; text: string | null };
// A new request invalidates the previous answer even if the adapter fails.
export function latestForgeTurn(events: readonly Event[]) {
  let task = "",
    reply = "";
  for (const event of events) {
    if (event.type !== "message") continue;
    if (event.role === "user") {
      task = event.text ?? "";
      reply = "";
    }
    if (event.role === "assistant" && task && event.text) reply = event.text;
  }
  return { task, reply };
}

export const isForgeTool = (id: string) =>
  id === FORGE_INSPECT || id === FORGE_CLI;

export const teamModes = ["conversation", "selected", "blind"] as const;
export type TeamMode = (typeof teamModes)[number];
export type TeamHandoff = { mode: TeamMode; sourceIds?: string[] };
