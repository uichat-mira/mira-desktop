import { createCipheriv, createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MAX_UPLOAD_FILE_BYTES } from "@/constants/knowledge-base.js";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";
import { downloadFile, uploadFile } from "./media.js";

const cdn = "https://novac2c.cdn.weixin.qq.com/c2c";
const signal = new AbortController().signal;
const file = { name: "附件.txt", mediaType: "text/plain", bytes: Buffer.from("0123456789abcdef") };
const image = { type: 2, image_item: { media: { encrypt_query_param: "img" } } };
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

it.each([false, true])("round-trips file bytes through the iLink grant and CDN (full URL %s)", async full => {
  const url = cdn + "/upload?ticket=opaque%2Bvalue";
  const grant = vi.fn(async (_params: Record<string, unknown>) =>
    full ? { upload_full_url: url } : { upload_param: "up+/" });
  const post = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
    headers: { "x-encrypted-param": "down+/" },
  }));
  const item = await uploadFile(file, "peer", grant, post, signal);
  const params = grant.mock.calls[0][0];
  expect(params).toMatchObject({
    to_user_id: "peer", media_type: 3, no_need_thumb: true,
    filekey: expect.stringMatching(/^[a-f0-9]{32}$/), aeskey: expect.stringMatching(/^[a-f0-9]{32}$/),
    rawsize: 16, filesize: 32, rawfilemd5: createHash("md5").update(file.bytes).digest("hex"),
  });
  const [target, options] = post.mock.calls[0];
  expect(target).toBe(full ? url : cdn + "/upload?encrypted_query_param=up%2B%2F&filekey=" + params.filekey);
  expect(options).toMatchObject({ method: "POST", redirect: "error", headers: { "Content-Type": "application/octet-stream" } });
  expect(options?.body).toHaveLength(32);
  expect(item).toEqual({
    type: 4,
    file_item: {
      file_name: file.name, len: "16",
      media: { encrypt_query_param: "down+/", encrypt_type: 1, aes_key: Buffer.from(String(params.aeskey)).toString("base64") },
    },
  });
  const get = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(options!.body as Buffer)));
  expect(await downloadFile(item, get, signal)).toEqual(file);
  expect(get).toHaveBeenCalledWith(cdn + "/download?encrypted_query_param=down%2B%2F", expect.objectContaining({ redirect: "error" }));
});

it.each(["plain", "raw", "hex"])("reads a %s image using the trusted download URL", async encoding => {
  const key = Buffer.alloc(16, 3);
  const cipher = createCipheriv("aes-128-ecb", key, null);
  const body = encoding === "plain" ? png : Buffer.concat([cipher.update(png), cipher.final()]);
  const media = {
    full_url: cdn + "/download?ticket=image",
    aes_key: encoding === "raw" ? key.toString("base64") : undefined,
  };
  const image_item = { media, aeskey: encoding === "hex" ? key.toString("hex") : undefined };
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(body));
  expect(await downloadFile({ type: 2, image_item }, request, signal)).toEqual({
    name: "image.png", mediaType: "image/png", bytes: png,
  });
  expect(request).toHaveBeenCalledWith(media.full_url, expect.objectContaining({ redirect: "error" }));
});

it.each(["http://novac2c.cdn.weixin.qq.com", "https://novac2c.cdn.weixin.qq.com.invalid",
  "https://user@novac2c.cdn.weixin.qq.com", "https://novac2c.cdn.weixin.qq.com:8888"])(
  "rejects untrusted CDN origins before requesting %s", async origin => {
    const request = vi.fn<typeof fetch>();
    const grant = async () => ({ upload_full_url: origin + "/c2c/upload", upload_param: "unused" });
    const media = { full_url: origin + "/c2c/download", encrypt_query_param: "unused" };
    await expect(uploadFile(file, "peer", grant, request, signal)).rejects.toThrow("CDN URL");
    await expect(downloadFile({ type: 2, image_item: { media } }, request, signal)).rejects.toThrow("CDN URL");
    expect(request).not.toHaveBeenCalled();
  },
);

it.each([200, 302, 403])("requires HTTP 200 and a CDN receipt, got %i", async status => {
  const post = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
    status, headers: status === 200 ? {} : { "x-encrypted-param": "ignored" },
  }));
  await expect(uploadFile(file, "peer", async () => ({ upload_param: "p" }), post, signal))
    .rejects.toThrow("not confirmed");
  expect(post).toHaveBeenCalledTimes(1);
});

it("rejects missing keys, path names and excessive sizes before transport", async () => {
  const request = vi.fn<typeof fetch>();
  const grant = vi.fn();
  const media = { encrypt_query_param: "x", aes_key: Buffer.alloc(16).toString("base64") };
  for (const file_item of [
    { media: { encrypt_query_param: "x" } }, { media, file_name: "../example" },
    { media, len: String(MAX_CHAT_ATTACHMENT_BYTES + 1) },
  ]) {
    await expect(downloadFile({ type: 4, file_item }, request, signal)).rejects.toThrow();
  }
  const large = { ...file, bytes: new Uint8Array(MAX_UPLOAD_FILE_BYTES + 1) };
  await expect(uploadFile(large, "peer", grant, request, signal)).rejects.toThrow();
  expect(grant).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each([true, false])("cancels oversized bodies (declared size %s)", async declared => {
  const cancel = vi.fn();
  const size = MAX_CHAT_ATTACHMENT_BYTES + 1;
  const body = new ReadableStream({
    start(controller) {
      if (!declared) controller.enqueue(new Uint8Array(size));
    },
    cancel,
  });
  const request = async () => new Response(body, { headers: declared ? { "content-length": String(size) } : {} });
  await expect(downloadFile(image, request, signal)).rejects.toThrow();
  expect(cancel).toHaveBeenCalledOnce();
});

it("does not post bytes when the channel stops during grant acquisition", async () => {
  const controller = new AbortController();
  const post = vi.fn<typeof fetch>();
  const grant = async () => {
    controller.abort();
    return { upload_param: "x" };
  };
  await expect(uploadFile(file, "peer", grant, post, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  expect(post).not.toHaveBeenCalled();
});

it("cancels a stalled response body at the CDN deadline", async () => {
  const timeout = new AbortController();
  const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
  const cancel = vi.fn();
  try {
    const request = async () => new Response(new ReadableStream({ cancel }));
    const pending = downloadFile(image, request, signal);
    await Promise.resolve();
    expect(deadline).toHaveBeenCalledWith(60_000);
    timeout.abort(new DOMException("expired", "TimeoutError"));
    await expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    deadline.mockRestore();
  }
});
