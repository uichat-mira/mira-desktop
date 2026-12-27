import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { setThreadModel } from "@/language-models/thread-model";
import { fixtureLanguageModelProvider, fixtureMainModel } from "@/test-support/language-model-fixture";
import { account, closeMemoryRoutes, openMemoryRoutes } from "@/test-support/memory-routes";
import { saveMemoryModel } from "../retrieval/model";
import { embeddingTarget, generationTarget } from "./targets";

let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
const endpoint = "https://relay.example.test/v1";
const network = vi.fn(() => { throw Error("Reading settings must not call a provider"); });

beforeEach(async () => {
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubGlobal("fetch", network.mockClear());
  fixture = await openMemoryRoutes("consolidation-targets");
});
afterEach(async () => {
  await closeMemoryRoutes(fixture.app, fixture.root);
  expect(network).not.toHaveBeenCalled();
});

it("resolves only the owner's main or selected model without obtaining generation credentials", () => {
  const { owner } = fixture;
  const fallback = fixtureLanguageModelProvider(owner, endpoint, ["one", "two"]);
  const other = { providerId: fallback.id, modelId: "two" };
  agentLanguageModelBindings.set(owner, "utility", { binding: other });
  setThreadModel("thread", other);
  expect(generationTarget(owner, null)).toBeNull();
  const main = fixtureMainModel(owner, endpoint, "two");
  const resolve = vi.spyOn(languageModelProviders, "resolve");
  const target = generationTarget(owner, null)!;
  expect(target).toMatchObject({ providerId: main.id, modelId: "two", endpoint });
  expect(Object.keys(target).sort()).toEqual(["endpoint", "modelId", "protocol", "providerId", "providerName", "revision"]);
  expect(generationTarget(owner, other)?.revision).not.toBe(target.revision);
  expect(generationTarget(owner, { ...other, modelId: "unknown" })).toBeNull();
  expect(generationTarget(account().login.owner, other)).toBeNull();
  const selected = generationTarget(owner, other);
  agentLanguageModelBindings.set(owner, "main", { binding: { ...other, modelId: "one" } });
  expect(generationTarget(owner, null)?.modelId).toBe("one");
  expect(generationTarget(owner, null)?.revision).not.toBe(selected?.revision);
  expect(generationTarget(owner, other)).toEqual(selected);
  expect(resolve).not.toHaveBeenCalled();
});

it("preserves a target on reopen and detects a changed destination even after switching back", () => {
  const { owner } = fixture;
  const { id, name, protocol, models } = fixtureMainModel(owner, endpoint, "one");
  const original = generationTarget(owner, null)!;
  resetDatabaseClients();
  expect(generationTarget(owner, null)).toEqual(original);
  const config = { name, endpoint, protocol, models, apiKey: "fixture-only" };
  languageModelProviders.update(owner, id, { ...config, endpoint: endpoint + "/other" });
  expect(generationTarget(owner, null)?.revision).not.toBe(original.revision);
  languageModelProviders.update(owner, id, config);
  expect(generationTarget(owner, null)?.revision).not.toBe(original.revision);
  languageModelProviders.update(owner, id, { ...config, apiKey: "" });
  expect(generationTarget(owner, null)).toBeNull();
});

it("does not expose credentials, queries or fragments from an invalid stored URL", () => {
  const { owner } = fixture;
  const { id } = fixtureMainModel(owner, endpoint, "one");
  for (const url of ["https://name:password@example.test", endpoint + "?token=private", endpoint + "#secret"]) {
    getSqlite().prepare("UPDATE language_model_providers SET endpoint=? WHERE id=?").run(url, id);
    expect(generationTarget(owner, null)).toBeNull();
  }
});

it("pins the owner's memory cloud grant independently of generation and survives reopen", () => {
  const { owner } = fixture;
  const cloud = {
    provider: "cloudflare", endpoint: "a".repeat(32), model: "@cf/baai/bge-m3", dimensions: 1024,
    credential: randomUUID(), allowCloudTextEgress: true,
  };
  expect(embeddingTarget(owner)?.provider).toBe("builtin");
  saveMemoryModel(owner, cloud);
  const first = embeddingTarget(owner)!;
  expect(first).toMatchObject({ provider: cloud.provider, endpoint: cloud.endpoint, model: cloud.model });
  expect(Object.keys(first).sort()).toEqual(["dimensions", "endpoint", "model", "provider", "revision"]);
  expect(embeddingTarget(account().login.owner)?.provider).toBe("builtin");
  expect(generationTarget(owner, null)).toBeNull();
  resetDatabaseClients();
  expect(embeddingTarget(owner)).toEqual(first);
  saveMemoryModel(owner, { provider: "builtin" });
  saveMemoryModel(owner, cloud);
  expect(embeddingTarget(owner)?.revision).not.toBe(first.revision);
  vi.stubEnv("SETTINGS_SECRET", randomUUID());
  expect(embeddingTarget(owner)).toBeNull();
});
