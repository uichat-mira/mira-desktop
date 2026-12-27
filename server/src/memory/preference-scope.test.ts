import { describe, expect, it } from "vitest";
import { resolveMemoryIntent } from "./chat-intent";
import { issuePreferenceGrant, preferenceCandidate } from "./preference-candidate";
import { bindPreferenceScope, decidePreferenceScope } from "./preference-scope";

describe("host-owned preference scope", () => {
  it.each([
    ["以后只有希尔薇叫我小船", "persona", "希尔薇"],
    ["以后只在希尔薇这里叫我小船", "persona", "希尔薇"],
    ["以后让知薇叫我小船", "persona", "知薇"],
    ["以后希尔薇自称姐姐", "persona", "希尔薇"],
    ["以后希尔薇的语气再温柔些", "persona", "希尔薇"],
    ["以后希尔薇说话温柔一点", "persona", "希尔薇"],
    ["以后希尔薇提意见要直接", "persona", "希尔薇"],
    ["记住，知薇有分歧时先说结论", "persona", "知薇"],
    ["以后当你是知薇时，语气温柔一点", "mixed", undefined],
    ["以后叫我小船", "choose", undefined],
    ["以后你可以叫我小船", "choose", undefined],
    ["以后 叫 我 小船", "choose", undefined],
    ["以后扮演希尔薇时温柔一些", "persona", undefined],
    ["以后只在希尔薇这里先说结论", "persona", undefined],
    ["以后周报先给结论，希尔薇的语气温柔些", "mixed", undefined],
    ["以后所有人格里希尔薇叫我小船", "mixed", undefined],
    ["记住，'周报先给结论'", "defer", undefined],
    ["以后用亲切语气和我说话", "choose", undefined],
    ["以后你反驳我时直接说", "choose", undefined],
    ["From now on call me Tom", "choose", undefined],
    ["这次叫我小船", "once", undefined],
    ["以后叫我小船，周报先给结论", "mixed", undefined],
    ["以后周报先给结论；只有知薇叫我小船", "mixed", undefined],
    ["以后所有人格里只有知薇叫我小船", "mixed", undefined],
    ["记住，假设所有人格都叫我小船", "defer", undefined],
    ["以后不要叫我小船", "defer", undefined],
    ["记住，原文是「以后都叫我小船」", "defer", undefined],
    ["记住，助手说以后都叫我小船", "defer", undefined],
    ["记住，工具返回：以后叫我小船", "defer", undefined],
    ["记住，摘要里说我喜欢喝茶", "defer", undefined],
  ] as const)("does not publish %s", (text, scope, target) => {
    const decision = decidePreferenceScope(text);
    expect(decision.scope).toBe(scope);
    expect(decision.scope === "persona" ? decision.target : undefined).toBe(target);
    expect(preferenceCandidate(text)).toBe(false);
    expect(issuePreferenceGrant("epoch", "source", text)).toBeUndefined();
    for (const action of ["remember", "correct"] as const) {
      expect(resolveMemoryIntent({ action }, text, [], [])).toBeUndefined();
    }
  });

  it.each([
    "以后周报先给结论",
    "以后只有周报需要先写结论",
    "以后周报语气正式一点",
    "以后开会前叫我一下",
    "I prefer only text in reports",
    "From now on call me before the meeting",
  ])("keeps ordinary shared candidates eligible: %s", (text) => {
    expect(preferenceCandidate(text)).toBe(true);
    expect(issuePreferenceGrant("epoch", "source", text)?.text).toBe(text);
  });

  it.each([
    "记住，周报先给结论",
    "记住，所有人格都叫我小船",
    "以后所有人格都叫我小船",
    "所有人格都叫我小船",
  ])("permits a literal shared instruction: %s", (text) => {
    const plan = resolveMemoryIntent({ action: "remember" }, text, [], []);
    expect(plan).toMatchObject({ action: "remember", scope: false });
  });

  it.each(["全局搜索暂时不可用", "所有人格都能导入模板", "全局变量暂不可用"])(
    "does not infer explicit memory permission from %s",
    (text) => {
      expect(resolveMemoryIntent({ action: "remember" }, text, [], [])).toBeUndefined();
    },
  );

  it("binds the exact source revision, UTF-16 range, message and access generation", () => {
    const text = "  以后周报标题加上🌿  ";
    const evidence = bindPreferenceScope("a", text);
    expect(evidence).toMatchObject({
      userMessageId: "a", scope: "shared", fragment: { start: 2, end: text.length - 2 },
    });
    const issued = issuePreferenceGrant("v1", "a", text)!;
    expect(issued.text).toBe(text.trim());
    expect(issuePreferenceGrant("v1", "a", text)).toEqual(issued);
    expect(issuePreferenceGrant("v1", "a", text.trim())?.grant).not.toEqual(issued.grant);
    expect(issuePreferenceGrant("v1", "b", text)?.grant).not.toEqual(issued.grant);
    expect(issuePreferenceGrant("v2", "a", text)?.grant).not.toEqual(issued.grant);
  });
});
