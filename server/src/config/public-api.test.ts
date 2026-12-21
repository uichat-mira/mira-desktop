import { describe, expect, it } from "vitest";
import { isAuthExemptPath } from "./public-api.js";

describe("public api auth exemptions", () => {
  it("treats swagger routes as auth exempt on their dedicated prefix", () => {
    expect(isAuthExemptPath("/api-docs")).toBe(true);
    expect(isAuthExemptPath("/api-docs/")).toBe(true);
    expect(isAuthExemptPath("/api-docs/json")).toBe(true);
  });

  it("requires auth for all image capability routes", () => {
    for (const path of ["config", "enabled", "readiness"]) {
      expect(isAuthExemptPath("/mcp/image-generation/" + path)).toBe(false);
    }
  });

  it("requires auth for retired studio paths", () => {
    expect(
      isAuthExemptPath("/artifacts/image-generation/job-1/result.png"),
    ).toBe(false);
    expect(
      isAuthExemptPath(
        "/microapps/image-generation/generations/job-1/events?token=abc",
      ),
    ).toBe(false);
    expect(
      isAuthExemptPath("/microapps/image-generation/generations/job-1"),
    ).toBe(false);
  });

  it("does not exempt unrelated routes", () => {
    expect(isAuthExemptPath("/doc")).toBe(false);
    expect(isAuthExemptPath("/settings/docs")).toBe(false);
  });

  it("does not exempt retired extension endpoints", () => {
    expect(isAuthExemptPath("/webbridge")).toBe(false);
    expect(isAuthExemptPath("/oauth/token")).toBe(false);
    expect(isAuthExemptPath("/webbridge/other")).toBe(false);
  });
});
