import assert from "node:assert/strict";
import { test } from "vitest";
import { redactSensitiveValue } from "./redaction.js";

test("redacts external MCP secrets recursively in objects, arrays, and text", () => {
  const value = redactSensitiveValue(
    {
      safe: "visible",
      token: "token-value",
      nested: [
        { Authorization: "Bearer token-value" },
        { message: "remote secret=token-value" },
      ],
      artifact: { headers: { Authorization: "Bearer token-value" } },
    },
    ["token-value"],
  );

  assert.deepEqual(value, {
    safe: "visible",
    token: "[REDACTED]",
    nested: [
      { Authorization: "[REDACTED]" },
      { message: "remote secret=[REDACTED]" },
    ],
    artifact: { headers: "[REDACTED]" },
  });
});

test("redacts URL key parameters while preserving other query fields", () => {
  assert.equal(
    redactSensitiveValue("https://example.org/mcp?key=abc%2F123&lang=zh&key=demo#test"),
    "https://example.org/mcp?key=[REDACTED]&lang=zh&key=[REDACTED]#test",
  );
});
