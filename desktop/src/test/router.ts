import { afterEach, beforeEach, vi } from "vitest";

// Get the test runner's native controller without depending on the renderer's Node typings.
const { transferableAbortController } = await vi.importActual<{
  transferableAbortController(): AbortController;
}>("node:util");

// React Router creates a Node Request, which cannot accept a jsdom AbortSignal.
export function setupRouterTests() {
  beforeEach(() => {
    vi.stubGlobal("AbortController", transferableAbortController().constructor);
  });
  afterEach(() => vi.unstubAllGlobals());
}
