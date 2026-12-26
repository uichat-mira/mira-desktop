import { expect, test } from "vitest";
import { estimateTextTokens } from "@/services/context-budget/token-estimator";
import { directoryBudget, renderDirectory } from "./directory";
import type { NativeSkillCatalog } from "./skill";

const available = new Set(["read", "write", "guide"]);
function sample(count: number): NativeSkillCatalog {
  const summaries = Array.from({length:count}, (_, i) => ({
    name:"example-" + i, description:"描述 <skill> & \"quoted\" 'text' " + "文档".repeat(300),
    disableModelInvocation:false,
  }));
  return {
    scope:new Map(summaries.map((summary, i) => [summary.name, {
      directory:"unused", bodyHash:"unused", userInstalled:false,
      ...(i === 0 ? {connector:{prefix:"sample", requiredTool:"guide", summary}} : {}),
    }])),
    instructions:"", summaries, expanded:new Set<string>(), hash:"unused",
  };
}

test("preserves complete locations before descriptions, independently of registration order", () => {
  const catalog = sample(12);
  const connectors = ["one", "two"].map(id => ({id, name:"Same", summary:"Use docs"}));
  const output = renderDirectory(connectors, available, catalog, false, 1024);
  expect(output).toContain("[Directory shortened]");
  expect(output).toContain("&lt;skill&gt; &amp; &quot;quoted&quot; &apos;text&apos;");
  expect(output.match(/Same/g)).toHaveLength(2);
  for (const item of catalog.summaries) expect(output.split("skill://" + item.name + "/SKILL.md")).toHaveLength(2);
  expect(estimateTextTokens(output)).toBeLessThanOrEqual(1024);
  catalog.summaries.reverse();
  expect(renderDirectory(connectors.reverse(), available, catalog, false, 1024)).toBe(output);
});

test("an oversized label cannot hide later entries", () => {
  const output = renderDirectory([{id:"one", name:"&".repeat(600), summary:""}], available, sample(1), false, 512);
  expect(output).toContain("skill://example-0/SKILL.md");
  expect(output).toContain("[Directory shortened]");
  expect(estimateTextTokens(output)).toBeLessThanOrEqual(512);
});

test("a large index drops only complete entries, reports truncation and leaves bindings unchanged", () => {
  const catalog = sample(500);
  const limit = directoryBudget(8192);
  const output = renderDirectory([], available, catalog, false, limit);
  expect(estimateTextTokens(output)).toBeLessThanOrEqual(limit);
  const locations = output.split("\n").filter(line => line.startsWith("skill://"));
  expect(locations.length).toBeGreaterThan(0);
  expect(locations.every(line => /^skill:\/\/example-\d+\/SKILL\.md$/.test(line))).toBe(true);
  expect(output).toContain("[Directory shortened]");
  expect(catalog.scope.size).toBe(500);
  expect(directoryBudget(128000)).toBeGreaterThan(limit);
  expect(directoryBudget(1000000)).toBe(4096);
});

test("recomputes visibility for Main and Child and never repeats the already expanded skill", () => {
  const catalog = sample(2);
  catalog.expanded.add("example-0");
  expect(renderDirectory([], available, catalog)).not.toContain("example-0");
  expect(renderDirectory([], available, catalog, true)).toContain("example-0");
  expect(renderDirectory([], new Set(["read"]), catalog, true)).not.toContain("example-0");
  expect(renderDirectory([], new Set(["guide"]), catalog, true)).toBe("");
  expect(renderDirectory([], available, catalog, true)).not.toContain("[Directory shortened]");
});
