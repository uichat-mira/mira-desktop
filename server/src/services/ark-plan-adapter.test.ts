import assert from "node:assert/strict";
import { test } from "vitest";
import { resolveArkPlanModelsUrl } from "./ark-plan-adapter.js";

test("resolves the official Ark model catalog through the coding endpoint", () => {
  assert.equal(
    resolveArkPlanModelsUrl(
      "https://ark.cn-beijing.volces.com/api/plan/v3",
    ),
    "https://ark.cn-beijing.volces.com/api/coding/v3/models",
  );
  assert.equal(
    resolveArkPlanModelsUrl("https://proxy.example.com/api/plan/v3"),
    null,
  );
});
