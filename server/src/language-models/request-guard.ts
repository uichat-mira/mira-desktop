// Transport-local callback. Symbols survive object spread but are never
// serialized into the provider payload, a Durable receipt or a Run.
export const beforeModelSend = Symbol("beforeModelSend");
export function assertModelSend(options: unknown) {
  (options as { [beforeModelSend]?: () => void } | undefined)?.[beforeModelSend]?.();
}
