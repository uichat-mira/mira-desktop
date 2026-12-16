import assert from "node:assert/strict";
import { test } from "vitest";
import {
  getProviderCapabilities,
  getProviderDefinition,
  supportsRoleForProvider,
} from "./catalog.js";

test("global provider capabilities exclude retrieval roles", () => {
  for (const code of ["volcengine","openai","cloudflare","ollama"] as const) {
    assert.equal(supportsRoleForProvider(code,"embedding"),false);
    assert.equal(supportsRoleForProvider(code,"rerank"),false);
  }
});

test("image-generation capability is declared independently from chat compatibility", () => {
  assert.equal(getProviderDefinition("openai").imageAdapter, "openai-images");
  assert.equal(getProviderDefinition("volcengine").imageAdapter, "openai-images");
  assert.equal(getProviderDefinition("ollama").imageAdapter, "none");

  const openAiCapabilities = getProviderCapabilities("openai");
  assert.ok(openAiCapabilities.supportsRoles.includes("imageGeneration"));
  assert.equal(supportsRoleForProvider("openai", "imageGeneration"), true);
  assert.equal(supportsRoleForProvider("volcengine", "imageGeneration"), true);
  assert.equal(supportsRoleForProvider("cloudflare", "imageGeneration"), false);
});

test("Volcengine Plan templates expose separate services under one provider", () => {
  assert.equal(
    getProviderDefinition("volcengine-code-plan").displayName,
    "火山引擎 Code Plan",
  );
  assert.equal(
    getProviderDefinition("volcengine-agent-plan").displayName,
    "火山引擎 Agent Plan",
  );
  assert.equal(supportsRoleForProvider("volcengine-code-plan", "task"), false);
  assert.equal(
    supportsRoleForProvider("volcengine-agent-plan", "agentTask"),
    false,
  );
  assert.equal(
    supportsRoleForProvider("volcengine-code-plan", "embedding"),
    false,
  );
  assert.equal(
    getProviderDefinition("volcengine-code-plan").imageAdapter,
    "none",
  );
  assert.equal(
    getProviderDefinition("volcengine-agent-plan").imageAdapter,
    "none",
  );
  assert.equal(
    supportsRoleForProvider("volcengine-code-plan", "voice"),
    false,
  );
  assert.equal(
    supportsRoleForProvider("volcengine-agent-plan", "voice"),
    false,
  );
  assert.equal(
    supportsRoleForProvider("volcengine", "voice"),
    true,
  );
});
