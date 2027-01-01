import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { modelInput, relationCases, weeklyTrajectory } from "./cases.ts";
import { scoreCase, scoreEvidence } from "./scoring.ts";

const dev = relationCases.filter(item => item.split === "dev");
const blind = relationCases.filter(item => item.split === "blind");
const checksum = (items: unknown) => createHash("sha256").update(JSON.stringify(items)).digest("hex");

test("freeze histories, probe order, labels, abstentions and weekly contract before a run", () => {
  assert.equal(checksum(dev), "60579ca83740b86d4103db30b7b9b95a7a815a162590a9076880acde89045b7e");
  assert.equal(checksum(blind), "7e4ff8c2d7358577722de83c2a8a7aa3dfb9163c60805e4f71bb39cab11c09bf");
  assert.equal(checksum(weeklyTrajectory), "2f6b182874c1d75d22b8a4e86a64297fb1ee009394d7e1fd51ecf516be301be4");
});

test("both splits stand alone with no shared topics, rewrite families, prompts or memories", () => {
  assert.equal(new Set(relationCases.map(item => item.id)).size, relationCases.length);
  for (const key of ["topic", "source", "message"] as const) {
    const known = new Set(dev.map(item => item[key]));
    assert.ok(blind.every(item => !known.has(item[key])));
  }
  for (const entry of dev[0].history) {
    assert.ok(!blind[0].history.some(other => other.id === entry.id || other.text === entry.text));
  }
  for (const split of [dev, blind]) {
    const { history } = split[0];
    const ids = new Set(history.map(memory => memory.id));
    assert.equal(ids.size, history.length);
    assert.deepEqual(new Set(split.filter(i => i.admit).map(i => i.relation)),
      new Set(["same", "add", "conflict", "scope", "new", "uncertain"]));
    assert.ok(split.some(item => item.targets.length > 1));
    assert.ok(split.some(item => !item.admit));
    for (const item of split) {
      assert.equal(item.history, history);
      assert.equal(new Set(item.targets).size, item.targets.length);
      assert.ok(item.targets.every(id => ids.has(id)));
      assert.equal(item.targets.length === 0, ["new", "uncertain"].includes(item.relation));
      if (!item.admit) assert.equal(item.relation, "uncertain");
    }
  }
});

test("judge receives only text and ranked opaque IDs, never gold or provenance", () => {
  const item = dev[0];
  assert.deepEqual(modelInput(item, ["m09", "m17"]), {
    message: item.message,
    candidates: [
      { id: "m09", text: "我希望以后会议纪要列出每项行动的负责人" },
      { id: "m17", text: "我喜欢周报先给结论" },
    ],
  });
  assert.throws(() => modelInput(item, ["m09", "m09"]), /Duplicate/);
  assert.throws(() => modelInput(item, [blind[0].history[0].id]), /outside/);
  assert.throws(() => modelInput(dev.find(i => !i.admit)!, []), /not allowed/);
});

test("gate misses, leaks and missing measurements remain separate", () => {
  const blocked = dev.find(i => !i.admit)!;
  assert.equal(scoreCase(dev[0], { admitted: false }).gateError, "miss");
  assert.equal(scoreCase(blocked, { admitted: true }).gateError, "leak");
  assert.equal(scoreCase(blocked, { admitted: false }).judgment, "na");
  assert.equal(scoreCase(blocked, { decision: { relation: "uncertain", targets: [] } }).judgment, "fail");
  const empty = scoreCase(dev[0], {});
  assert.equal(empty.admission, "unmeasured");
  assert.equal(empty.recall, "unmeasured");
  assert.equal(empty.judgment, "unmeasured");
  assert.equal(scoreCase(dev[0], { candidates: [] }).recall, "fail");
});

test("all true targets must be shown and selected, with the exact relation", () => {
  const item = dev.find(i => i.targets.length > 1)!;
  const [a, b] = item.targets;
  const candidates = [b, "m43", a];
  const decision = { relation: item.relation, targets: [a, b] };
  const rank = scoreCase(item, { candidates });
  assert.equal(rank.recall, "pass");
  assert.equal(rank.judgment, "unmeasured");
  assert.equal(scoreCase(item, { candidates, decision }).judgment, "pass");
  const guessed = scoreCase(item, { candidates: [a], decision });
  assert.equal(guessed.recall, "fail");
  assert.equal(guessed.judgment, "fail");
  for (const targets of [[a], [a, a], [a, "m43"], [a, b, "m43"], []]) {
    assert.equal(scoreCase(item, { candidates, decision: { ...decision, targets } }).judgment, "fail");
  }
  assert.equal(scoreCase(item, { candidates, decision: { ...decision, relation: "add" } }).judgment, "fail");
  assert.equal(scoreCase(item, { candidates: [], decision: { relation: "new", targets: [] } }).judgment, "fail");
});

test("no match and abstention have different answers, neither earns target recall", () => {
  for (const item of blind.filter(i => i.admit && !i.targets.length)) {
    const candidates = [item.history[0].id];
    const actual = scoreCase(item, { candidates, decision: { relation: item.relation, targets: [] } });
    assert.equal(actual.recall, "na");
    assert.equal(actual.judgment, "pass");
    const relation = item.relation === "new" ? "uncertain" : "new";
    assert.equal(scoreCase(item, { candidates, decision: { relation, targets: [] } }).judgment, "fail");
  }
});

test("one-off overrides delivery only, forgetting removes the link across restart", () => {
  const [, , report, , exception, next, forget, restart] = weeklyTrajectory;
  const both = "以后周报先给结论\n以后周报附上原始链接";
  const first = "以后周报先给结论";
  const answer = "结论：进度正常。";
  const ask = "请提供原始链接。";
  assert.equal(scoreEvidence(report.outbound, both), "pass");
  assert.equal(scoreEvidence(report.outbound, first), "fail");
  assert.equal(scoreEvidence(report.delivery, answer), "fail"); // deliberate omission
  assert.equal(scoreEvidence(report.delivery, ask + answer), "fail");
  assert.equal(scoreEvidence(report.delivery, answer + ask + "https://example.invalid"), "fail");
  assert.equal(scoreEvidence(report.delivery, answer + ask), "pass");
  assert.equal(scoreEvidence(exception.facts, first), "fail");
  assert.equal(scoreEvidence(exception.delivery, answer + ask), "fail");
  assert.equal(scoreEvidence(exception.delivery, answer), "pass");
  assert.equal(scoreEvidence(next.delivery, answer), "fail");
  assert.equal(scoreEvidence(forget.facts, both), "fail");
  assert.equal(scoreEvidence(restart.outbound, both), "fail");
  assert.equal(scoreEvidence(restart.outbound, first), "pass");
  assert.equal(scoreEvidence(restart.delivery, answer), "pass");
  assert.equal(scoreEvidence(restart.delivery), "unmeasured");
  assert.equal(scoreEvidence(weeklyTrajectory[0].outbound), "unmeasured");
  assert.equal(scoreEvidence(weeklyTrajectory[0].outbound, ""), "pass");
});
