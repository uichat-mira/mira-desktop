import { describe, expect, it } from "vitest";
import {
  MOBILE_ACCESS_MODES, MOBILE_ACCESS_SCOPES,
  describeMobileAccessMode, changeMobileAccessMode, changeMobileAccessScope,
} from "./mobileAccessModes";
import type { RemoteDeviceScope } from "@/shared/api/remoteAccess";

const canonical: readonly RemoteDeviceScope[] = [
  "threads:read", "messages:read", "messages:write",
  "agent:read", "agent:approve", "agent:control",
  "tools:read", "tools:invoke", "tools:approve", "tools:control", "artifacts:read",
];

describe("mobile access mode projections", () => {
  it("covers the existing eleven atomic scopes exactly once", () => {
    expect([...MOBILE_ACCESS_SCOPES].sort()).toEqual([...canonical].sort());
    expect(new Set(MOBILE_ACCESS_SCOPES).size).toBe(11);
  });

  it("preserves exact selections and changes only the selected mode for every scope subset", () => {
    for (let mask = 0; mask < 1 << canonical.length; mask++) {
      const selected = canonical.filter((_, i) => (mask & (1 << i)) !== 0);
      for (const mode of MOBILE_ACCESS_MODES) {
        const group: readonly RemoteDeviceScope[] = mode.scopes;
        const count = group.filter((scope) => selected.includes(scope)).length;
        const outside = selected.filter((scope) => !group.includes(scope));
        const view = describeMobileAccessMode(mode.id, selected, canonical);
        expect(view.state).toBe(count === 0 ? "off" : count === group.length ? "full" : "partial");
        expect(view.selected).toBe(count);
        expect(view.allAvailableSelected).toBe(count === group.length);
        expect(changeMobileAccessMode(mode.id, selected, canonical, false)).toEqual(outside);
        expect(changeMobileAccessMode(mode.id, selected, canonical, true).sort())
          .toEqual([...outside, ...group].sort());
        expect(selected).toEqual(canonical.filter((_, i) => (mask & (1 << i)) !== 0));
      }
    }
  });

  it("only grants requested scopes for every possible device request, including partial modes", () => {
    for (let mask = 0; mask < 1 << canonical.length; mask++) {
      const requested = canonical.filter((_, i) => (mask & (1 << i)) !== 0);
      for (const mode of MOBILE_ACCESS_MODES) {
        const group: readonly RemoteDeviceScope[] = mode.scopes;
        const allowed = requested.filter((scope) => group.includes(scope));
        const other = requested.filter((scope) => !group.includes(scope));
        const next = changeMobileAccessMode(mode.id, other, requested, true);
        expect(next.sort()).toEqual([...requested].sort());
        const view = describeMobileAccessMode(mode.id, next, requested);
        expect(view.available).toBe(allowed.length);
        expect(view.allAvailableSelected).toBe(allowed.length > 0);
        expect(view.state).toBe(allowed.length === 0 ? "off" : allowed.length === group.length ? "full" : "partial");
        expect(changeMobileAccessMode(mode.id, next, requested, false).sort()).toEqual(other.sort());
      }
    }
  });

  it("never adds an unavailable atomic scope or drops unrecognized saved scopes on unrelated changes", () => {
    const existing = ["threads:read", "future:read"];
    expect(changeMobileAccessScope("tools:invoke", existing, ["tools:read"], true)).toEqual(existing);
    expect(changeMobileAccessMode("tools", existing, MOBILE_ACCESS_SCOPES, true))
      .toContain("future:read");
    expect(changeMobileAccessMode("direct", existing, MOBILE_ACCESS_SCOPES, false))
      .toEqual(["future:read"]);
  });
});
