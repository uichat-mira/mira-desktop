import { afterEach, describe, expect, it } from "vitest";

import { resolveHarnessToolExposure } from "./exposure.js";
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

  it("registers exactly four GitHub domain tools and no legacy read wrappers", () => {
    initializeHarnessRuntime();

    const githubToolIds = listToolDefinitions()
      .filter((definition) => definition.domain === "github")
      .map((definition) => definition.id)
      .sort();

    expect(githubToolIds).toEqual([
      "github_actions",
      "github_issue",
      "github_pull_request",
      "github_repository",
    ]);
    expect(githubToolIds).not.toEqual(
      expect.arrayContaining([
        "github_repo_read",
        "github_issue_read",
        "github_pr_read",
        "github_actions_status",
      ]),
    );
  });
});
