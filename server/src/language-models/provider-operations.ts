import { trimEdges } from "@/utils/trim-edges.js";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { badRequest, createRouteError } from "@/utils/route-errors.js";
import { languageModelProviders } from "./repository.js";
import { createProxyAwareFetch } from "@/services/model-network.js";
import { auxiliaryTasks } from "./auxiliary-budget.js";
import { bindLanguageModel } from "./pi-runtime.js";
import { getBuiltinModels } from "pi-ai-durable/providers/all";
import { workersAiAccount, type LanguageModelEntry } from "@ui-chat-mira/core/language-models";


const failed = (message: string) => createRouteError({ statusCode: 502, code: "LANGUAGE_MODEL_PROVIDER_FAILED", message });
const advertised = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional().catch(undefined);
const modalities = z.array(z.string()).max(32).optional().catch(undefined);
const pageSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1).max(512), display_name: z.string().optional(),
    input_modalities: modalities,
    architecture: z.object({input_modalities: modalities}).optional().catch(undefined),
    reasoning: z.boolean().optional().catch(undefined),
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
      const inputs = item.input_modalities ?? item.architecture?.input_modalities;
      const discovered: LanguageModelEntry["discovered"] = {};
      if (contextWindow) discovered.contextWindow = contextWindow;
      if (maxTokens) discovered.maxTokens = maxTokens;
      if (inputs?.includes("text")) discovered.input = inputs.includes("image") ? ["text","image"] : ["text"];
      if (item.reasoning !== undefined) discovered.reasoning = item.reasoning;
      models.set(item.id, { id: item.id, name: item.display_name?.trim() || item.id,
        ...(Object.keys(discovered).length ? { discovered } : {}) });
    }
    if (!parsed.data.has_more) return [...models.values()];
    if (!claude || !parsed.data.last_id || parsed.data.last_id === url.searchParams.get("after_id")) throw failed("Provider catalog pagination is unsupported or invalid");
    url.searchParams.set("after_id", parsed.data.last_id);
  }
  throw failed("Provider catalog exceeded the page limit");
}

// A fresh challenge contains no user content and tests pixels, not a model's self-report.
async function visionChallenge() {
  const sharp = (await import("sharp")).default;
  const palette = ["red", "green", "blue", "yellow"];
  const colors = Array.from({length: 6}, () => palette[randomInt(palette.length)]);
  const rects = colors.map((color,i) => `<rect x="${i*80+8}" y="8" width="64" height="64" fill="${color}"/>`).join("");
  const data = (await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="80">${rects}</svg>`)).png().toBuffer()).toString("base64");
  return { answer: colors.map(c => c[0]).join("").toUpperCase(), content: [
    {type:"text" as const, text:"Read the six squares left to right. Reply with exactly six uppercase letters, one per square. R red, G green, B blue, Y yellow."},
    {type:"image" as const, data, mimeType:"image/png"},
  ] };
}

export async function testLanguageModel(userId: number, providerId: string, modelId: unknown, {signal, vision}: {signal?: AbortSignal; vision?: boolean} = {}) {
  if (typeof modelId !== "string" || !modelId.trim()) throw badRequest("A saved model ID is required");
  const connection = languageModelProviders.resolve(userId, providerId);
  const challenge = vision ? await visionChallenge() : undefined;
  // Pi treats contextWindow <= 0 as unknown. A fabricated 4096-token window
  // is consumed by its 4096-token safety margin, leaving only one output token.
  // This short smoke request has an explicit output cap, not inferred model metadata.
  const binding = bindLanguageModel(connection, modelId, {
    input: challenge ? ["text", "image"] : ["text"], reasoning: false,
    contextWindow: 0, maxTokens: auxiliaryTasks.probe.tokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }, createProxyAwareFetch({streamResponse:true,strictSettings:true}));
  const deadline = AbortSignal.timeout(30_000);
  const requestSignal = signal ? AbortSignal.any([deadline, signal]) : deadline;
  let message;
  try {
    const stream = binding.stream({ messages: [{ role: "user", content: challenge?.content ?? "Reply with OK.", timestamp: Date.now() }] }, { task: "probe", maxRetries: 0, signal: requestSignal, timeoutMs: 30_000 });
    message = await stream.result();
  } catch { throw failed("Model invocation failed"); }
  if (message.stopReason === "error" || message.stopReason === "aborted") throw failed("Model invocation failed or was cancelled");
  const text = message.content.filter(part => part.type === "text").map(part => part.text).join("");
  if (!text.trim()) {
    throw failed(message.stopReason === "length"
      ? "Model reached the test token limit before returning text"
      : "Model returned no text");
  }
  if (challenge && text.trim().toUpperCase() !== challenge.answer) throw failed("Vision test failed: image answer did not match");
  return { text: text.slice(0, 500), stopReason: message.stopReason, usage: { input: message.usage.input, output: message.usage.output, totalTokens: message.usage.totalTokens } };
}
