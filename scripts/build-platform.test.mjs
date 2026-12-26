import assert from "node:assert/strict";
import test from "node:test";
import { resolveDesktopBuildTarget } from "./artifacts-utils.js";

test("local build selects each supported Node host architecture", () => {
  assert.equal(resolveDesktopBuildTarget(undefined, "win32", "x64"), "win");
  assert.equal(resolveDesktopBuildTarget(undefined, "darwin", "x64"), "mac");
  assert.equal(resolveDesktopBuildTarget(undefined, "darwin", "arm64"), "mac-arm64");
});
test("unsupported hosts fail closed and explicit CI targets remain supported", () => {
  assert.throws(() => resolveDesktopBuildTarget(undefined, "linux", "x64"), /Unsupported/);
  assert.throws(() => resolveDesktopBuildTarget(undefined, "win32", "arm64"), /Unsupported/);
  assert.equal(resolveDesktopBuildTarget("mac-arm64", "darwin", "arm64"), "mac-arm64");
  assert.equal(resolveDesktopBuildTarget("WIN", "win32", "x64"), "win");
});
