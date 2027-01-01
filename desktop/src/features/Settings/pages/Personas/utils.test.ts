import assert from "node:assert/strict";
import { test } from "vitest";
import {
  localRoleLabels,
  normalizeLlmProfile,
  patchLlmProfileNumber,
  summarizeLlmProfile,
} from "./utils";

test("disambiguates local instances without changing the original name or relying on list order", () => {
  const a = { id: "abcd1234", name: "澜音" };
  const b = { id: "23456789", name: "澜音" };
  const c = { id: "c", name: "月" };
  const labels = localRoleLabels([a, b, c]);
  assert.equal(labels[0].name, "澜音 · #abcd12");
  assert.equal(labels[2], c);
  assert.equal(localRoleLabels([b, a])[1].name, labels[0].name);
  const collision = localRoleLabels([a, { ...a, id: "abcd1235" }]);
  assert.notEqual(collision[0].name, collision[1].name);
  assert.equal(a.name, "澜音");
});

const createT = () => {
  const dictionary: Record<string, string> = {
    "llmProfile.empty": "Not configured",
    "llmProfile.fields.temperature.label": "Temperature",
    "llmProfile.fields.topP.label": "Top P",
    "llmProfile.fields.topK.label": "Top K",
    "llmProfile.fields.maxTokens.label": "Max Tokens",
    "llmProfile.fields.frequencyPenalty.label": "Frequency Penalty",
    "llmProfile.fields.presencePenalty.label": "Presence Penalty",
  };

  return (key: string, params?: Record<string, string>) => {
    const template = dictionary[key] ?? key;
    if (!params) {
      return template;
    }

    return Object.entries(params).reduce(
      (result, [paramKey, value]) =>
        result.replace(`{{${paramKey}}}`, String(value)),
      template,
    );
  };
};

test("normalizeLlmProfile keeps only finite numeric values", () => {
  assert.deepEqual(
    normalizeLlmProfile({
      temperature: 0.2,
      topP: Number.NaN,
      topK: 24,
      maxTokens: Number.POSITIVE_INFINITY,
    }),
    {
      temperature: 0.2,
      topK: 24,
    },
  );
});

test("patchLlmProfileNumber clears one key when the input becomes blank", () => {
  assert.deepEqual(
    patchLlmProfileNumber(
      {
        temperature: 0.2,
        topP: 0.9,
      },
      "topP",
      "   ",
    ),
    {
      temperature: 0.2,
    },
  );
});

test("summarizeLlmProfile returns a friendly compact summary", () => {
  const t = createT();

  assert.equal(
    summarizeLlmProfile(t, {
      temperature: 0.2,
      topP: 0.9,
      maxTokens: 768,
      presencePenalty: 0.3,
    }),
    "Temperature 0.2 · Top P 0.9 · Max Tokens 768",
  );
});

test("summarizeLlmProfile returns the empty label when nothing is configured", () => {
  const t = createT();
  assert.equal(summarizeLlmProfile(t, {}), "Not configured");
});
