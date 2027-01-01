import { beforeEach, expect, it, vi } from "vitest";
import { del, get, post, put } from "@/shared/lib/request";
import {
  bindWeixinThread, cancelWeixinQr, getWeixinStatus, listWeixinInstances, pollWeixinQr, requestWeixinQr, startWeixin, stopWeixin, unlinkWeixin,
} from "../weixin";

vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() }));

beforeEach(() => { vi.clearAllMocks(); });

it("uses the local QR handle and sends a PIN in the request body only", async () => {
  const { signal } = new AbortController();
  await requestWeixinQr();
  await pollWeixinQr("local-handle", "0123", signal);
  expect(post).toHaveBeenNthCalledWith(1, "/integrations/weixin/qr", {});
  expect(post).toHaveBeenNthCalledWith(2, "/integrations/weixin/qr/poll",
    { sessionId: "local-handle", verifyCode: "0123" }, { signal });
  await cancelWeixinQr("local-handle");
  expect(del).toHaveBeenCalledWith("/integrations/weixin/qr/local-handle");
  await requestWeixinQr("bot-a");
  expect(post).toHaveBeenLastCalledWith("/integrations/weixin/qr", { replaceBotId: "bot-a" });
});

it("uses the confirmed peer for both addresses and distinguishes stop from unlink", async () => {
  await bindWeixinThread({ botId: "bot", peerId: "phone" }, "thread");
  expect(put).toHaveBeenCalledWith("/integrations/pi-channel/bindings", {
    channel: "weixin", instanceId: "bot", kind: "direct", chatId: "phone", senderId: "phone", threadId: "thread",
  });
  await listWeixinInstances();
  expect(get).toHaveBeenCalledWith("/integrations/weixin/instances");
  const path = "/integrations/weixin/instances/a%40bot";
  await getWeixinStatus("a@bot");
  await startWeixin("a@bot");
  await stopWeixin("a@bot");
  expect(get).toHaveBeenCalledWith(path);
  expect(post).toHaveBeenCalledWith(path + "/start");
  expect(post).toHaveBeenCalledWith(path + "/stop");
  expect(del).not.toHaveBeenCalled();
  await unlinkWeixin("b@bot");
  expect(del).toHaveBeenCalledWith("/integrations/weixin/instances/b%40bot");
});
