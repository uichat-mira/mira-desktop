import { afterEach, describe, expect, it } from "vitest";

import { resolveHarnessToolExposure } from "./exposure.js";
import { resolveHarnessCapabilityProfiles } from "./profiles/resolver.js";
import {
  clearHarnessRegistry,
  listToolDefinitions,
} from "./registry.js";
import { initializeHarnessRuntime, resetHarnessRuntime } from "./runtime.js";

const resetRuntime = () => {
  clearHarnessRegistry();
  resetHarnessRuntime();
};

describe("initializeHarnessRuntime tool registration", () => {
  afterEach(resetRuntime);

  it("keeps public web tools and does not register retired local news and mail search", () => {
    initializeHarnessRuntime();
    const ids = listToolDefinitions().map((definition) => definition.id);
    expect(ids).toEqual(expect.arrayContaining(["web_search", "web_fetch"]));
    expect(ids).not.toContain("news_search");
    expect(ids).not.toContain("mail_query");
  });

  it("does not expose retired codebase exploration", () => {
    initializeHarnessRuntime();

    expect(listToolDefinitions().map((definition) => definition.id)).not.toContain(
      "codebase_explore",
    );

    const decision = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "请梳理 agent planner 和 tool node 的关系",
    });
    expect(decision.exposedToolIds).not.toContain("codebase_explore");
  });

  it("retires the external expert and attached tools while preserving native Chujie", () => {
    initializeHarnessRuntime();

    const definitions = listToolDefinitions();
    const ids = definitions.map((definition) => definition.id);
    expect(ids).not.toContain("ask_external_expert");
    expect(definitions.some((definition) => definition.domain === "external_expert")).toBe(false);
    expect(ids.some(id => id.startsWith("browser_attached_"))).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(["chujie_look", "chujie_act"]));
    const profiles = resolveHarnessCapabilityProfiles(definitions);
    expect(profiles.map((profile) => profile.id)).not.toContain("external_expert");
    expect(profiles.map((profile) => profile.id)).not.toContain("browser_attached");
  });

  it("registers only canonical read tools and retires legacy read wrappers", () => {
    initializeHarnessRuntime();

    const toolIds = listToolDefinitions().map((definition) => definition.id);

    expect(toolIds).toEqual(
      expect.arrayContaining(["read", "list", "glob", "grep"]),
    );
    for (const legacyId of [
      "read_discover",
      "read_open",
      "read_list",
      "read_locate",
      "read_extract",
      "read_slice",
    ]) {
      expect(toolIds).not.toContain(legacyId);
    }
  });

  it("does not register or disclose retired GitHub tools for new conversations", () => {
    initializeHarnessRuntime();

    const definitions = listToolDefinitions();
    const exposure = resolveHarnessToolExposure({
      source: "agent_intent",
      query: "读取 GitHub 仓库、Issue、Pull Request 和 Actions",
    });
    expect(definitions.some(({ domain }) => domain === "github")).toBe(false);
    expect(definitions.filter(({ id }) => id.startsWith("github_"))).toEqual([]);
    expect(exposure.exposedToolIds.filter(id => id.startsWith("github_"))).toEqual([]);
  });
});
