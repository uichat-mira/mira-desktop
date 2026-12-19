import { describe, expect, it, vi } from "vitest";
import { createComputerUseBrowserTools } from "@/tools/native/browser-tools.tool.js";
import { normalizeToolResult, projectToolEvidence } from "@/tools/core/tool-result.js";

describe("generic tool evidence projection", () => {
  it("projects partial apply_patch evidence without hiding the committed prefix", () => {
    const evidence = projectToolEvidence(
      {
        id: "apply_patch",
        source: "internal",
        domain: "edit",
      },
      normalizeToolResult({
        structuredContent: {
          operation: "apply_patch",
          status: "partial",
          changed: true,
          hunkCount: 3,
          committed: [
            {
              hunkIndex: 0,
              hunkType: "add",
              path: "a.txt",
              mutation: { operation: "write", path: "a.txt", changed: true },
            },
          ],
          failed: {
            hunkIndex: 1,
            hunkType: "update",
            path: "b.txt",
            stage: "update",
            message: "simulated write failure",
          },
          unapplied: [
            {
              hunkIndex: 2,
              hunkType: "delete",
              path: "c.txt",
            },
          ],
          committedDeltaExact: false,
          artifactId: "artifact-patch",
        },
        isError: true,
      }),
    );

    expect(evidence).toMatchObject({
      status: "partial",
      actionTaken: "Patch stopped after 1 definitely committed mutation(s).",
      data: {
        kind: "file_mutation_patch",
        status: "partial",
        committedMutationCount: 1,
        unappliedHunkCount: 1,
        committedDeltaExact: false,
        artifactId: "artifact-patch",
      },
    });
    expect(evidence?.facts).toContain("failedHunkIndex=1");
    expect(evidence?.gaps?.join(" ")).toMatch(/commit point/i);
  });

  it("preserves unknown patch changed state instead of inventing no-op evidence", () => {
    const evidence = projectToolEvidence(
      { id: "apply_patch", source: "internal", domain: "edit" },
      normalizeToolResult({
        structuredContent: {
          operation: "apply_patch",
          status: "failed",
          changed: "unknown",
          hunkCount: 1,
          committed: [],
          failed: {
            hunkIndex: 0,
            hunkType: "add",
            path: "a.txt",
            stage: "add",
            message: "commit outcome uncertain",
          },
          unapplied: [],
          committedDeltaExact: false,
        },
        isError: true,
      }),
    );

    expect(evidence?.data).toMatchObject({
      kind: "file_mutation_patch",
      status: "failed",
      changed: "unknown",
      committedDeltaExact: false,
    });
  });

  it("projects the real browser_navigate evidence fields", async () => {
    const tools = createComputerUseBrowserTools({
      navigate: vi.fn().mockResolvedValue({
        ok: true,
        sessionId: "browser-session-1",
        invocationId: "browser-navigate-1",
        page: { url: "https://example.com", title: "Example Domain", snapshotHash: "snapshot-1" },
        observation: { snapshot: "button ref=e1", visibleText: "Example Domain content" },
        artifacts: [],
      }),
      observe: vi.fn(),
      act: vi.fn(),
      assert: vi.fn(),
    } as never, {
      sessionManager: {
        create: vi.fn().mockResolvedValue({ id: "browser-session-1", status: "ready" }),
        get: vi.fn().mockReturnValue({ info: { status: "ready" } }),
      } as never,
    });
    const definition = tools.find((tool) => tool.definition.id === "browser_navigate")!.definition;
    const adapterOutput = await tools.find((tool) => tool.definition.id === "browser_navigate")!.execute({
      invocationId: "browser-navigate-1",
      args: { url: "https://example.com" },
      threadId: "thread-evidence-test",
      pushEvent: vi.fn(),
      addArtifact: vi.fn(),
      trace: { startSpan: vi.fn(() => ({ end: vi.fn() })) },
      signal: new AbortController().signal,
    } as never);
    const evidence = projectToolEvidence(definition, normalizeToolResult(adapterOutput));

    expect(evidence?.data).toMatchObject({
      kind: "computer_use_browser",
      operation: "browser_navigate",
      page: { title: "Example Domain" },
      observation: { visibleText: "Example Domain content" },
    });
    expect(evidence?.facts).toContain("visibleText=Example Domain content");
  });
});
