import { beforeEach, describe, expect, it, vi } from "vitest";

const taskModel = vi.hoisted(() => ({
  collectTaskModelText: vi.fn(),
}));

vi.mock("@/language-models/utility-model.js", () => ({utilityModel:{generateText:taskModel.collectTaskModelText}}));

import { createTaskModelCapabilityResolver } from "./capability-resolution.semantic.js";

const capabilities = [
  {
    capabilityId: "fixture_document",
    title: "Document",
    description: "Read a document.",
    domain: "read",
    tags: ["fixture_document"],
    toolIds: ["fixture_document"],
    aliases: ["fixture_document"],
  },
  {
    capabilityId: "fixture_document_search",
    title: "Document Search",
    description: "Search and compare document sources.",
    domain: "web_search",
    tags: ["fixture_document", "research"],
    toolIds: ["fixture_document_search"],
    aliases: ["fixture_document_search"],
  },
] as const;

const candidates = [
  { capabilityId: "fixture_document", score: 1, reason: "ambiguous lexical match" },
  {
    capabilityId: "fixture_document_search",
    score: 1,
    reason: "ambiguous lexical match",
  },
] as const;

describe("task-model capability resolver parsing", () => {
  beforeEach(() => {
    taskModel.collectTaskModelText.mockReset();
  });

  it("accepts a single exact candidate id wrapped in punctuation", async () => {
    taskModel.collectTaskModelText.mockResolvedValue("`fixture_document_search`");
    const resolver = createTaskModelCapabilityResolver(1,capabilities);

    await expect(
      resolver({ query: "search documents", candidates }),
    ).resolves.toBe("fixture_document_search");
  });

  it("does not substring-match a sibling id when multiple candidate ids appear", async () => {
    taskModel.collectTaskModelText.mockResolvedValue(
      "fixture_document_search is better than fixture_document",
    );
    const resolver = createTaskModelCapabilityResolver(1,capabilities);

    await expect(
      resolver({ query: "search documents", candidates }),
    ).resolves.toBeUndefined();
  });

  it("rejects explanatory prose even when it mentions only one candidate id", async () => {
    taskModel.collectTaskModelText.mockResolvedValue(
      "NONE; fixture_document_search is not appropriate",
    );
    const resolver = createTaskModelCapabilityResolver(1,capabilities);

    await expect(
      resolver({ query: "show document", candidates }),
    ).resolves.toBeUndefined();
  });

  it("matches the short sibling only when that exact id is the sole candidate token", async () => {
    taskModel.collectTaskModelText.mockResolvedValue("fixture_document");
    const resolver = createTaskModelCapabilityResolver(1,capabilities);

    await expect(
      resolver({ query: "show document", candidates }),
    ).resolves.toBe("fixture_document");
  });
});
