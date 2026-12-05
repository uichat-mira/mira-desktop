import { describe, expect, it } from "vitest";
import {
  MAX_BROWSER_URL_LENGTH,
  parseBrowserAddress,
} from "./url";

describe("parseBrowserAddress", () => {
  it("normalizes host input to HTTPS and preserves explicit HTTP", () => {
    expect(parseBrowserAddress("example.com/path")).toEqual({
      ok: true,
      target: {
        kind: "https",
        url: "https://example.com/path",
        title: "example.com",
      },
    });
    expect(parseBrowserAddress("http://127.0.0.1:3000/health")).toEqual({
      ok: true,
      target: {
        kind: "http",
        url: "http://127.0.0.1:3000/health",
        title: "127.0.0.1",
      },
    });
  });

  it("rejects empty, malformed, overlong, credentialed, and non-http targets", () => {
    expect(parseBrowserAddress(" ")).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(parseBrowserAddress("https://exa mple.com")).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(parseBrowserAddress("x".repeat(MAX_BROWSER_URL_LENGTH + 1))).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(parseBrowserAddress("https://user:pass@example.com")).toEqual({
      ok: false,
      reason: "credentials",
    });
    expect(parseBrowserAddress("file:///tmp/demo.txt")).toEqual({
      ok: false,
      reason: "protocol",
    });
    expect(parseBrowserAddress("javascript:alert(1)")).toEqual({
      ok: false,
      reason: "protocol",
    });
    expect(parseBrowserAddress("data:text/plain,hello")).toEqual({
      ok: false,
      reason: "protocol",
    });
  });

  it("rejects the application origin without failing open on an invalid origin", () => {
    expect(
      parseBrowserAddress(
        "https://mira.local/path",
        "https://mira.local/shell",
      ),
    ).toEqual({
      ok: false,
      reason: "application-origin",
    });

    expect(parseBrowserAddress("https://example.com", "not a url")).toMatchObject({
      ok: true,
      target: { url: "https://example.com/" },
    });
  });
});
