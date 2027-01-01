import type { LanguageModelEntry } from "@ui-chat-mira/core/language-models";
import { expect, it } from "vitest";
import { resolveModelBudget } from "./model-budget.js";
import { findTemplate, modelMetadata } from "./model-metadata.js";

const provider = { protocol: "openai-completions" as const, endpoint: "https://relay.invalid" };
const alias = { id: "relay-private", name: "private-label" };
const resolve = (entry: LanguageModelEntry, request?: unknown) =>
  resolveModelBudget(modelMetadata(entry, provider), request);

it("traces each field after clearing an override, removing a template and switching models", () => {
  const piTemplate = "deepseek/deepseek-flash";
  const pi = findTemplate(piTemplate, provider.protocol)!;
  const advertised = { ...alias, discovered: { contextWindow: 65536, maxTokens: 4096 } };
  const preset = { ...advertised, piTemplate };
  const manual = { ...preset, maxTokens: 256 };
  expect(resolve(manual)).toMatchObject({
    contextWindow: pi.contextWindow, modelMaxTokens: 256, maxTokens: 256,
    sources: { contextWindow: "template", modelMaxTokens: "manual", maxTokens: "manual" },
  });
  expect(resolve(preset)).toMatchObject({
    contextWindow: pi.contextWindow, modelMaxTokens: pi.maxTokens,
    sources: { contextWindow: "template", modelMaxTokens: "template" },
  });
  expect(resolve({ ...advertised, contextWindow: 32768 })).toMatchObject({
    contextWindow: 32768, modelMaxTokens: 4096,
    sources: { contextWindow: "manual", modelMaxTokens: "discovered" },
  });
  expect(resolve(advertised)).toMatchObject({
    contextWindow: 65536, maxTokens: 4096,
    sources: { contextWindow: "discovered", modelMaxTokens: "discovered" },
  });
  const native = modelMetadata({ id: pi.id, name: pi.name }, { ...provider, endpoint: pi.baseUrl });
  expect(resolveModelBudget(native)).toMatchObject({
    contextWindow: pi.contextWindow, modelMaxTokens: pi.maxTokens,
    sources: { contextWindow: "catalog", modelMaxTokens: "catalog" },
  });
  expect(resolve(alias).maxTokens).toBe(0);
  expect(resolve(manual).maxTokens).toBe(256);
});

it("keeps only numeric limits and origins and never promotes estimates to model capabilities", () => {
  const unknown = resolve(alias);
  expect(unknown).toStrictEqual({
    contextWindow: 0, maxTokens: 0, requestedMaxTokens: undefined, modelMaxTokens: undefined,
    sources: { contextWindow: "unknown", modelMaxTokens: "unknown", maxTokens: "unknown" },
    local: { modelContextTokens: 8192, reservedOutputTokens: 1024, estimatedWindow: true, estimatedOutput: true },
  });
  for (const id of ["qwen2.5:relay", "gpt-4.1-relay", "gpt-4o-relay", "gpt-5-relay"]) {
    expect(resolve({ ...alias, id })).toStrictEqual(unknown);
  }
  expect(resolve(alias, 512)).toMatchObject({
    maxTokens: 512, requestedMaxTokens: 512, modelMaxTokens: undefined,
    sources: { maxTokens: "request", modelMaxTokens: "unknown" },
    local: { reservedOutputTokens: 512, estimatedOutput: false },
  });
  expect(resolve({ ...alias, maxTokens: 65536 })).toMatchObject({
    contextWindow: 0, modelMaxTokens: 65536, maxTokens: 65536,
    local: { modelContextTokens: 8192, reservedOutputTokens: 1024, estimatedOutput: true },
  });
  expect(resolve({ ...alias, contextWindow: 65536 })).toMatchObject({
    maxTokens: 0, local: { modelContextTokens: 65536, reservedOutputTokens: 1024, estimatedWindow: false, estimatedOutput: true },
  });
});

it.each([
  [undefined, 4096, "manual"], [1, 1, "request"], [4096, 4096, "request"], [8192, 4096, "manual"],
] as const)("retains the request and model ceiling separately for request %s", (request, effective, source) => {
  const model = { ...alias, contextWindow: 32768, maxTokens: 4096 };
  expect(resolve(model, request)).toMatchObject({
    contextWindow: 32768, modelMaxTokens: 4096, requestedMaxTokens: request, maxTokens: effective,
    sources: { contextWindow: "manual", modelMaxTokens: "manual", maxTokens: source },
    local: { modelContextTokens: 32768, reservedOutputTokens: effective, estimatedWindow: false, estimatedOutput: false },
  });
});

it("rejects malformed explicit limits without echoing their values", () => {
  for (const value of [null, "private", "128", true, 0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => resolve(alias, value)).toThrow(/^Requested maximum output must be a positive safe integer\.$/);
  }
  expect(() => resolve({ ...alias, maxTokens: 0 })).toThrow(/Model maximum output/);
  expect(() => resolve({ ...alias, contextWindow: -1 })).toThrow(/Context window/);
});
