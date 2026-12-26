import { afterEach, expect, it, vi } from "vitest";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service";
import { pendingMedia } from "./media";

const file = { url: "https://ww-aibot-file-123.cos.ap-guangzhou.myqcloud.com/object?sign=do-not-log" };
const signal = new AbortController().signal;
afterEach(() => { vi.restoreAllMocks(); });

it.each([
  [401, "attachment_forbidden"], [403, "attachment_forbidden"], [410, "attachment_expired"],
  [413, "attachment_too_large"], [500, "attachment_failed"],
] as const)("reports media HTTP %i without leaking the signed URL", async (status, expected) => {
  const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status }));
  expect(await pendingMedia("file", file).download(signal)).toBe(expected);
  expect(request).toHaveBeenCalledWith(new URL(file.url), expect.objectContaining({ redirect: "error" }));
});

it("rejects unsafe media destinations and aborted connections before networking", async () => {
  const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected request"));
  for (const url of ["http://example.qq.com/x", "https://qq.com.example.org/x", "https://user@a.qq.com/x",
    "https://127.0.0.1/x", "file:///tmp/test", "https://badqq.com/"]) {
    expect(await pendingMedia("file", { url }).download(signal)).toBe("attachment_failed");
  }
  expect(await pendingMedia("file", file).download(AbortSignal.abort())).toBe("attachment_failed");
  expect(request).not.toHaveBeenCalled();
});

it("bounds the stream even without Content-Length and cancels the rest", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_CHAT_ATTACHMENT_BYTES));
      controller.enqueue(new Uint8Array(1));
    },
    cancel,
  });
  const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(stream))
    .mockResolvedValueOnce(new Response("tiny", { headers: { "content-length": String(MAX_CHAT_ATTACHMENT_BYTES + 1) } }));
  for (let i = 0; i < 2; i++) expect(await pendingMedia("file", file).download(signal)).toBe("attachment_too_large");
  expect(cancel).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(2);
});

it("does not stage invalid images, failed decryptions, paths or network failures", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("not an image"))
    .mockResolvedValueOnce(new Response("not a valid encrypted attachment"))
    .mockResolvedValueOnce(new Response("file", { headers: { "content-disposition": 'attachment; filename="../test"' } }))
    .mockRejectedValueOnce(new Error(file.url));
  for (const item of [pendingMedia("image", file), pendingMedia("file", { ...file, aeskey: "invalid" }),
    pendingMedia("file", file), pendingMedia("file", file)]) {
    expect(await item.download(signal)).toBe("attachment_failed");
  }
});
