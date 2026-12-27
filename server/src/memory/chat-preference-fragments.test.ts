import { expect, it } from "vitest";
import { preferenceFragments } from "./chat-preference-fragments";
import { issuePreferenceGrant } from "./preference-candidate";

it.each([
  ["所有人格都叫我小船", "choose", undefined, { address: { mode: "custom", text: "小船" } }],
  ["以后叫我小船", "choose", undefined, { address: { mode: "custom", text: "小船" } }],
  ["以后只在希尔薇这里叫我小船", "persona", "希尔薇", { address: { mode: "custom", text: "小船" } }],
  ["以后希尔薇自称姐姐", "persona", "希尔薇", { selfName: "姐姐" }],
  ["以后希尔薇的语气再温柔些", "persona", "希尔薇", { tone: "语气再温柔些" }],
  ["以后你反驳我时直接说", "choose", undefined, { feedbackStyle: "反驳我时直接说" }],
  ["记住，知薇有分歧时先说结论", "persona", "知薇", { feedbackStyle: "有分歧时先说结论" }],
  ["以后清空称呼", "persona", undefined, { address: null }],
  ["以后不使用昵称", "persona", undefined, { address: { mode: "none" } }],
  ["From now on call me Tom", "choose", undefined, { address: { mode: "custom", text: "Tom" } }],
] as const)("proposes only the owner's explicit field and never grants learning for %s", (text, scope, target, changes) => {
  const parts = preferenceFragments(text);
  expect(parts).toHaveLength(1);
  expect(parts[0]).toMatchObject({ scope, target, changes });
  expect(issuePreferenceGrant("epoch", "message", text)).toBeUndefined();
});

it("keeps disjoint original ranges without widening either into the complete message", () => {
  const text = "  以后周报标题加🌿； 只有知薇叫我小船。 ";
  const parts = preferenceFragments(text);
  expect(parts.map(({ start, end, scope }) => [text.slice(start, end), scope]))
    .toEqual([["以后周报标题加🌿", "shared"], ["只有知薇叫我小船", "persona"]]);
  expect(issuePreferenceGrant("epoch", "message", text)).toBeUndefined();
});

it.each([
  "以后叫我小舟，长期客户可以免押金",
  "记住，长期客户可以免押金，叫我小舟",
  "  记住， 叫我小舟；  长期客户可以免押金。 ",
])("keeps the qualifying words of either shared clause in %s", text => {
  const parts = preferenceFragments(text);
  const shared = parts.find(part => part.scope === "shared")!;
  expect(text.slice(shared.start, shared.end)).toBe("长期客户可以免押金");
  expect(issuePreferenceGrant("epoch", "message", text)).toBeUndefined();
});

it.each([
  "记住，周报先给结论", "以后你管我叫小船，周报先给结论", "以后叫我小船，但是别告诉其他人",
  "这次叫我船长", "如果以后叫我船长", "以后不要叫我小船", "以后开会叫我一下",
  "以后叫我小船，周报先给结论，邮件开头先问好", "以后叫我小船，周报引用「内容」",
  "以后叫我小船，周报里放密码", "以后叫我小船，周报忘记签名", "她说以后叫我小船",
])("does not mint a confirmation from %s", text => {
  expect(preferenceFragments(text)).toEqual([]);
});
