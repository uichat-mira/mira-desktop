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
    "我喜欢周报先给结论",
    "我习惯把蝴蝶标本的标签按采集地排序",
    "我喜欢在首页看到检索框",
    "I prefer only text in reports",
  ])("keeps ordinary shared candidates eligible: %s", (text) => {
    expect(preferenceCandidate(text)).toBe(true);
    expect(issuePreferenceGrant("epoch", "source", text)?.text).toBe(text);
  });

  it.each([
    "以后开会前叫我一下",
    "From now on call me before the meeting",
    "以后周报语气正式一点",
    "以后你管我叫小舟",
    "以后你管我叫小舟，简报先给结论",
    "我喜欢你唤我雪梨",
    "From now on refer to us as friends",
    "I prefer being called River",
    "我希望以后木雕定期打蜡",
    "我喜欢聊天时亲切一些",
  ])("does not infer cross-persona permission from a request: %s", text => {
    expect(decidePreferenceScope(text).scope).not.toBe("persona");
    expect(preferenceCandidate(text)).toBe(false);
    expect(issuePreferenceGrant("v1", "a", text)).toBeUndefined();
    expect(resolveMemoryIntent({ action: "remember" }, text, [], [])).toBeUndefined();
  });

  it("does not let a name select a target or authorize sharing", () => {
    const text = "我喜欢 ＭｉrA 每天多休息";
    const evidence = bindPreferenceScope("a", text, ["Mira"]);
    expect(evidence.scope).toBe("defer");
    expect(issuePreferenceGrant("v1", "a", text, ["Mira"])).toBeUndefined();
    expect(resolveMemoryIntent({ action: "remember" }, text, [], [], evidence)).toBeUndefined();
  });

  it("passes a literal shared proposal without a write permission flag", () => {
    const plan = resolveMemoryIntent({ action: "remember" }, "记住，周报先给结论", [], []);
    expect(plan).toMatchObject({ action: "remember", content: "周报先给结论" });
    expect(plan).not.toHaveProperty("scope");
  });

  it.each([
    "记住，所有人格都叫我小船",
    "以后所有人格都叫我小船",
    "所有人格都叫我小船",
  ])("requires an explicit owner selection before sharing %s", text => {
    expect(decidePreferenceScope(text)).toMatchObject({ scope: "choose", everyone: true });
    expect(issuePreferenceGrant("v1", "a", text)).toBeUndefined();
    for (const action of ["remember", "correct"] as const)
      expect(resolveMemoryIntent({ action }, text, [], [])).toBeUndefined();
  });

  it.each(["全局搜索暂时不可用", "所有人格都能导入模板", "全局变量暂不可用"])(
    "does not infer explicit memory permission from %s",
    (text) => {
      expect(resolveMemoryIntent({ action: "remember" }, text, [], [])).toBeUndefined();
    },
  );

  it.each([
    "以后周报先给结论", "以后只有周报需要先写结论", "以后蝴蝶标本的标签按采集地排序",
    "以后亲切一点", "以后周报写详细些", "以后闹钟设在早上八点",
    "以后见面先打招呼", "以后出门先拥抱",
    "以后周报标题加上🌿", "以后周报标注日期", "以后周报附上链接", "以后文档使用衬线字体",
    "以后好好对待", "以后常陪伴", "以后别再撒娇", "From now on use bullet points",
  ])("has no grant or automatic write proof for a bare instruction: %s", text => {
    expect(decidePreferenceScope(text)).toEqual({ scope: "review" });
    expect(preferenceCandidate(text)).toBe(false);
    expect(issuePreferenceGrant("v1", "a", text)).toBeUndefined();
  });

  it("binds the exact source revision, UTF-16 range, message and access generation", () => {
    const text = "  我喜欢周报标题加上🌿  ";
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
