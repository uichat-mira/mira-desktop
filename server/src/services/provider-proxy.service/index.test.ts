import assert from "node:assert/strict";
import { test } from "vitest";
import { __streamNormalizerTestUtils } from "./stream-normalizer.js";

test("chat stream filters think blocks even when tags span deltas", () => {
  const filter = new __streamNormalizerTestUtils.ThinkTagFilter();
  const visible = [
    ...filter.push("before <thi"),
    ...filter.push("nk>private reasoning"),
    ...filter.push("</think> after"),
    ...filter.finish(),
  ].join("");

  assert.equal(visible, "before  after");
});

test("chat stream preserves ordinary text and think-tag attributes", () => {
  const filter = new __streamNormalizerTestUtils.ThinkTagFilter();
  const visible = [
    ...filter.push("<think type=\"hidden\">secret</think>Answer"),
    ...filter.finish(),
  ].join("");

  assert.equal(visible, "Answer");
});

test("ThinkTagFilter releases ordinary text immediately without a tag prefix", () => {
  const filter = new __streamNormalizerTestUtils.ThinkTagFilter();
  assert.deepEqual(filter.push("ordinary text"), ["ordinary text"]);
  assert.deepEqual(filter.push(" continues <thi"), [" continues "]);
  assert.deepEqual(filter.push("nk>private</think>public"), ["public"]);
  assert.deepEqual(filter.push(" answer"), [" answer"]);
  assert.deepEqual(filter.finish(), []);
});
