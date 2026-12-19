import { trimEdges } from "@/utils/trim-edges.js";
import { z } from "zod";
import { badRequest, createRouteError } from "@/utils/route-errors.js";
import { languageModelProviders } from "./repository.js";
import { createProxyAwareFetch } from "@/services/model-network.js";
import { bindLanguageModel } from "./pi-runtime.js";
import { getBuiltinModels } from "pi-ai-durable/providers/all";
import { workersAiAccount, type LanguageModelEntry } from "@ui-chat-mira/core/language-models";

const TEST_MAX_TOKENS = 2048;
const failed = (message: string) => createRouteError({ statusCode: 502, code: "LANGUAGE_MODEL_PROVIDER_FAILED", message });
const advertised = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().catch(undefined);
const pageSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1).max(512), display_name: z.string().optional(),
    context_length: advertised, context_window: advertised, max_output_tokens: advertised,
    limit: z.object({ context: advertised, output: advertised }).optional().catch(undefined) })),
  has_more: z.boolean().optional(), last_id: z.string().nullish(),
});
export async function discoverLanguageModels(userId: number, providerId: string, signal?: AbortSignal): Promise<LanguageModelEntry[]> {
  const connection = languageModelProviders.resolve(userId, providerId);
  if (workersAiAccount(connection)) {
    return getBuiltinModels("cloudflare-workers-ai")
      .filter(model => model.api === connection.protocol)
      .map(({ id, name }) => ({ id, name }));
  }
  const claude = connection.protocol === "anthropic-messages";
  const base = trimEdges(connection.endpoint, "/", true);
  const url = new URL(base + (claude ? "/v1/models" : "/models"));
  const headers: Record<string, string> = claude ? { "anthropic-version": "2023-06-01" } : {};
  if (connection.apiKey) headers[claude ? "x-api-key" : "Authorization"] = claude ? connection.apiKey : "Bearer " + connection.apiKey;
  const fetcher = createProxyAwareFetch({streamResponse:true,strictSettings:true});
  const models = new Map<string, LanguageModelEntry>();
  const deadline = AbortSignal.timeout(30_000);
  const requestSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
  for (let page = 0; page < 100; page++) {
    let response: Response;
    try { response = await fetcher(url, { headers, signal: requestSignal, redirect: "error" }); }
    catch { throw failed("Model discovery request failed or was cancelled"); }
    if (!response.ok) throw failed("Model discovery failed (HTTP " + response.status + "); enter model IDs manually if this endpoint does not expose a catalog");
    const parsed = pageSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw failed("Provider returned an invalid model catalog");
    for (const item of parsed.data.data) {
      const contextWindow = item.context_window ?? item.context_length ?? item.limit?.context;
      const maxTokens = item.max_output_tokens ?? item.limit?.output;
      models.set(item.id, { id: item.id, name: item.display_name?.trim() || item.id,
        ...(contextWindow || maxTokens ? { discovered: { contextWindow, maxTokens } } : {}) });
    }
    if (!parsed.data.has_more) return [...models.values()];
    if (!claude || !parsed.data.last_id || parsed.data.last_id === url.searchParams.get("after_id")) throw failed("Provider catalog pagination is unsupported or invalid");
    url.searchParams.set("after_id", parsed.data.last_id);
  }
  throw failed("Provider catalog exceeded the page limit");
}

export async function testLanguageModel(userId: number, providerId: string, modelId: unknown, signal?: AbortSignal) {
  if (typeof modelId !== "string" || !modelId.trim()) throw badRequest("A saved model ID is required");
  const connection = languageModelProviders.resolve(userId, providerId);
  // Pi treats contextWindow <= 0 as unknown. A fabricated 4096-token window
  // is consumed by its 4096-token safety margin, leaving only one output token.
  // This short smoke request has an explicit output cap, not inferred model metadata.
  const binding = bindLanguageModel(connection, modelId, {
    input: ["text"], reasoning: false, contextWindow: 0, maxTokens: TEST_MAX_TOKENS,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }, createProxyAwareFetch({streamResponse:true,strictSettings:true}));
  const deadline = AbortSignal.timeout(30_000);
  const requestSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
  let message;
  try {
    const stream = binding.stream({ messages: [{ role: "user", content: "Reply with OK.", timestamp: Date.now() }] }, { maxTokens: TEST_MAX_TOKENS, maxRetries: 0, signal: requestSignal, timeoutMs: 30_000 });
    message = await stream.result();
  } catch { throw failed("Model invocation failed"); }
  if (message.stopReason === "error" || message.stopReason === "aborted") throw failed("Model invocation failed or was cancelled");
  const text = message.content.filter(part => part.type === "text").map(part => part.text).join("");
  if (!text.trim()) {
    throw failed(message.stopReason === "length"
      ? "Model reached the test token limit before returning text"
      : "Model returned no text");
  }
  return { text: text.slice(0, 500), stopReason: message.stopReason, usage: { input: message.usage.input, output: message.usage.output, totalTokens: message.usage.totalTokens } };
}
