import assert from "node:assert/strict";
import { test } from "vitest";
import {
  getProviderCapabilities,
  getProviderDefinition,
  supportsRoleForProvider,
} from "./catalog.js";

test("global provider capabilities exclude retrieval and image roles", () => {
  for (const code of ["volcengine","openai","cloudflare","ollama"] as const) {
    assert.equal("imageAdapter" in getProviderCapabilities(code), false);
    assert.equal(supportsRoleForProvider(code,"imageGeneration"),false);
    assert.equal(supportsRoleForProvider(code,"embedding"),false);
    assert.equal(supportsRoleForProvider(code,"rerank"),false);
  }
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
