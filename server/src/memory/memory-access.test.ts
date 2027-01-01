import { describe, expect, it } from "vitest";
import { memoryAllowed, type MemoryScope } from "./memory-access.js";

const owner: MemoryScope = { userId: 1, audience: "desktop", access: "current" };
const on = { enabled: true, autoRemember: true, access: "current" };
const off = { ...on, enabled: false };

describe("private memory policy", () => {
  it("allows authenticated personal turns and separates opt-in learning and manual management", () => {
    for (const audience of ["desktop", "owner"] as const) {
      const scope = { ...owner, audience };
      for (const action of ["read", "write", "learn"] as const) {
        expect(memoryAllowed(scope, action, on)).toBe(true);
        expect(memoryAllowed(scope, action, off)).toBe(false);
        expect(memoryAllowed(scope, action, { ...on, access: "reopened" })).toBe(false);
      }
      expect(memoryAllowed(scope, "write", { ...on, autoRemember: false })).toBe(true);
      expect(memoryAllowed(scope, "learn", { ...on, autoRemember: false })).toBe(false);
      expect(memoryAllowed(scope, "manage", off)).toBe(audience === "desktop");
    }
  });

  it("denies unresolved, shared, disabled, temporary, scoped and delegated turns", () => {
    const denied: (MemoryScope | undefined)[] = [
      undefined,
      { ...owner, userId: 0 },
      { ...owner, audience: "shared" },
      { ...owner, audience: "unknown" },
      { ...owner, child: true },
      { ...owner, scheduled: true },
      { ...owner, disabled: true },
      { ...owner, temporary: true },
      { ...owner, knowledgeBaseId: "source" },
    ];
    for (const scope of denied) {
      for (const action of ["read", "write", "learn", "manage"] as const) {
        expect(memoryAllowed(scope, action, on)).toBe(false);
      }
    }
  });
});
