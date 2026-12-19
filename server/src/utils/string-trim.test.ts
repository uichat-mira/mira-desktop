import { expect, it } from "vitest";
import { trimSeparator, trimTrailingSlash } from "@ui-chat-mira/core";

it("preserves the exact endpoint except for trailing slashes", () => {
  const base = "https://host.example/v1//images";
  expect(trimTrailingSlash(base + "/".repeat(100_000))).toBe(base);
  expect(trimTrailingSlash(base + "//?x=1")).toBe(base + "//?x=1");
  expect(trimTrailingSlash("///")).toBe("");
  expect(trimTrailingSlash("")).toBe("");
});

it("only removes the requested separator at the edges of tool names", () => {
  expect(trimSeparator("---a--b---", "-")).toBe("a--b");
  expect(trimSeparator("__-abc-__", "_")).toBe("-abc-");
  expect(trimSeparator("_".repeat(100_000), "_")).toBe("");
});
