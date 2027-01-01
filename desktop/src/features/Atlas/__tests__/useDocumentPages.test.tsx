// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AtlasDocumentPage, AtlasDocumentSummary } from "@/shared/api/atlas";

const api = vi.hoisted(() => ({ listAtlasDocuments: vi.fn() }));
vi.mock("@/shared/api/atlas", () => api);

import { useAtlasDocumentPages } from "../useDocumentPages";

const document = (id: string): AtlasDocumentSummary => ({
  id,
  collectionId: "col-1",
  title: `Document ${id}`,
  sourcePath: "",
  origin: "create",
  mediaType: "text/plain",
  contentVersion: 1,
  status: "active",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  indexStatus: "pending",
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useAtlasDocumentPages", () => {
  beforeEach(() => {
    api.listAtlasDocuments.mockReset();
  });

  it("appends the next cursor page and stops at the explicit end", async () => {
    api.listAtlasDocuments
      .mockResolvedValueOnce({ items: [document("a")], nextCursor: "cursor-1" } satisfies AtlasDocumentPage)
      .mockResolvedValueOnce({ items: [document("b")], nextCursor: null } satisfies AtlasDocumentPage);
    const { result } = renderHook(() => useAtlasDocumentPages({ collectionId: "col-1" }, "failed"));

    await waitFor(() => expect(result.current.documents.map((item) => item.id)).toEqual(["a"]));
    expect(result.current.hasMore).toBe(true);
    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() => expect(result.current.documents.map((item) => item.id)).toEqual(["a", "b"]));
    expect(result.current.hasMore).toBe(false);
    expect(api.listAtlasDocuments).toHaveBeenNthCalledWith(
      2,
      { collectionId: "col-1", cursor: "cursor-1" },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("keeps the first page when a later page fails and retries the same cursor", async () => {
    api.listAtlasDocuments
      .mockResolvedValueOnce({ items: [document("a")], nextCursor: "cursor-1" } satisfies AtlasDocumentPage)
      .mockRejectedValueOnce(new Error("page failed"))
      .mockResolvedValueOnce({ items: [document("b")], nextCursor: null } satisfies AtlasDocumentPage);
    const { result } = renderHook(() => useAtlasDocumentPages({}, "failed"));

    await waitFor(() => expect(result.current.documents).toHaveLength(1));
    await act(async () => {
      await result.current.loadMore();
    });
    await waitFor(() => expect(result.current.loadMoreError).toBe("page failed"));
    expect(result.current.documents.map((item) => item.id)).toEqual(["a"]);
    expect(result.current.hasMore).toBe(true);
    await act(async () => {
      result.current.retryMore();
    });
    await waitFor(() => expect(result.current.documents.map((item) => item.id)).toEqual(["a", "b"]));
    expect(result.current.loadMoreError).toBe("");
    expect(api.listAtlasDocuments.mock.calls[2][0]).toEqual({ cursor: "cursor-1" });
  });

  it("aborts and ignores an old collection response after a concurrent switch", async () => {
    const first = deferred<AtlasDocumentPage>();
    const second = deferred<AtlasDocumentPage>();
    api.listAtlasDocuments.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const { result, rerender } = renderHook(
      ({ collectionId }) => useAtlasDocumentPages({ collectionId }, "failed"),
      { initialProps: { collectionId: "col-a" } },
    );

    await waitFor(() => expect(api.listAtlasDocuments).toHaveBeenCalledTimes(1));
    const firstSignal = api.listAtlasDocuments.mock.calls[0][1].signal as AbortSignal;
    rerender({ collectionId: "col-b" });
    await waitFor(() => expect(api.listAtlasDocuments).toHaveBeenCalledTimes(2));
    await act(async () => {
      second.resolve({ items: [document("b")], nextCursor: null });
    });
    await waitFor(() => expect(result.current.documents.map((item) => item.id)).toEqual(["b"]));
    expect(firstSignal.aborted).toBe(true);
    await act(async () => {
      first.resolve({ items: [document("a")], nextCursor: null });
    });
    expect(result.current.documents.map((item) => item.id)).toEqual(["b"]);
  });
});
