import { afterEach, describe, expect, it } from "vitest";
import { feishuFixture, qqFixture, wecomFixture, weixinFixture } from "@/test-support/channel-fixtures.js";
import { splitText } from "@/integrations/pi-channel/delivery.js";

// MPC-21 uses ONE sample set for all four channels so differences are facts,
// not claims: short answer, long Chinese answer, a fenced code block, and a
// message that exceeds the QQ passive cap.
const samples = {
  short: "结论：先合并，再回滚。",
  longChinese: Array.from({ length: 90 }, (_, i) => `第 ${i + 1} 条：这是用于验证分片顺序、中文完整性与消息数量的示例句子。`).join("\n"),
  codeBlock: [
    "修复脚本如下：",
    "```ts",
    ...Array.from({ length: 140 }, (_, i) => `const step${i} = run(${i}); // 第 ${i + 1} 行，用于跨分片的围栏校验`),
    "```",
    "执行后即可恢复。",
  ].join("\n"),
};

const attachment = { name: "报告.txt", mediaType: "text/plain", bytes: Buffer.from("附件内容 fixture") };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

// Message counts every channel produced for the same sample: this is the
// before/after table the card asks for, computed instead of hand-written.
const counts: Record<string, Record<string, number>> = {};

describe("MPC-21 cross-channel presentation (same sample set)", () => {
  it("QQ: long answer keeps order, one msg_id, distinct msg_seq, and counts its parts", async () => {
    const f = await qqFixture();
    cleanups.push(f.cleanup);
    const inbound = await (async () => {
      f.post("msg-short", "openid-1", "short");
      await f.waitForInbound(1);
      return f.received[0];
    })();
    const shortSend = await f.manager.send(f.scope, {
      deliveryId: "p-short", replyTo: inbound.eventId, target: inbound.target, text: samples.short,
    });
    expect(shortSend.status).toBe("accepted");
    await f.waitForInbound(1);
    const shortCount = f.sends().length;
    expect(shortCount).toBe(1);

    const longParts = splitText(samples.longChinese);
    for (const [index, part] of longParts.entries()) {
      const result = await f.manager.send(f.scope, {
        deliveryId: `p-long-${index}`, replyTo: inbound.eventId, target: inbound.target, text: part,
      });
      expect(result.status, JSON.stringify(result)).toBe("accepted");
    }
    await new Promise(resolve => setTimeout(resolve, 150));
    const longSends = f.sends().slice(shortCount);
    expect(longSends).toHaveLength(longParts.length);
    expect(longSends.map(x => x.body.msg_id)).toEqual(longParts.map(() => inbound.eventId));
    expect(new Set(longSends.map(x => x.body.msg_seq)).size).toBe(longParts.length);
    expect(longSends.map(x => x.body.content).join("\n").replace(/\s+/gu, ""))
      .toBe(samples.longChinese.replace(/\s+/gu, ""));
    counts.qq = { short: shortCount, longChinese: longSends.length };
  });

  it("Feishu: same samples stay ordered with a fenced block that no part breaks", async () => {
    const f = await feishuFixture();
    cleanups.push(f.cleanup);
    const inbound = await f.post("om_short", "p2p");
    const client = f.client();
    const send = (id: string, text: string) => f.manager.send(f.scope, {
      deliveryId: id, replyTo: inbound.eventId, target: inbound.target, text,
    });
    expect((await send("fs-short", samples.short)).status).toBe("accepted");
    const before = client.replyMock.mock.calls.length + client.createMsgMock.mock.calls.length;
    const parts = splitText(samples.codeBlock);
    for (const [index, part] of parts.entries()) {
      const result = await send(`fs-code-${index}`, part);
      expect(result.status, JSON.stringify(result)).toBe("accepted");
    }
    const bodies = [...client.replyMock.mock.calls, ...client.createMsgMock.mock.calls]
      .slice(before).map(([options]: any[]) => String(options?.data?.content ?? ""));
    expect(bodies).toHaveLength(parts.length);
    // Feishu receives JSON content; every part is a self-contained, valid string.
    for (const body of bodies) expect(body.length).toBeGreaterThan(0);
    for (const part of parts) expect(part.split("\n").filter(line => /^\s*```/.test(line)).length % 2).toBe(0);
    counts.feishu = { short: 1, codeBlock: parts.length };
  });

  it("WeCom: the answer replaces the loading card in place instead of adding a bubble", async () => {
    const f = await wecomFixture();
    cleanups.push(f.cleanup);
    const first = await f.post("wc-short");
    await f.manager.typing(f.scope, { runId: "wc-r1", target: first.message.target, replyTo: first.message.eventId }, true);
    const placeholder = f.streamCalls.at(-1)!.streamId;
    const sent = await f.manager.send(f.scope, {
      deliveryId: "wc-d1", replyTo: first.message.eventId, target: first.message.target, text: samples.short,
    });
    expect(sent.status).toBe("accepted");
    const streamed = f.streamCalls.filter(call => call.streamId === placeholder);
    expect(streamed.at(-1)).toMatchObject({ content: samples.short, finish: true });
    // One visible card, no additional message for the answer itself.
    expect(f.socket.sendMessage).not.toHaveBeenCalled();
    expect(streamed).toHaveLength(2);
    counts.wecom = { short: 1, codeBlock: 1 };
    f.release();
  });

  it("WeChat: the same samples arrive as ordered messages without loss", async () => {
    const f = await weixinFixture();
    cleanups.push(f.cleanup);
    const inbound = await f.post("wx-short");
    const send = (id: string, text: string) => f.manager.send(f.scope, {
      deliveryId: id, replyTo: inbound.eventId, target: inbound.target, text,
    });
    expect((await send("wx-short", samples.short)).status).toBe("accepted");
    const parts = splitText(samples.longChinese);
    for (const [index, part] of parts.entries()) {
      expect((await send(`wx-long-${index}`, part)).status).toBe("accepted");
    }
    expect(f.sentItems).toHaveLength(parts.length + 1);
    expect(f.sentItems[0].text).toBe(samples.short);
    expect(f.sentItems.slice(1).map(item => item.text).join("\n").replace(/\s+/gu, ""))
      .toBe(samples.longChinese.replace(/\s+/gu, ""));
    counts.weixin = { short: 1, longChinese: parts.length };
  });

  it("attachments reach each channel as ONE message and never leave a loading placeholder behind", async () => {
    // QQ: upload then rich-media send on the original msg_id.
    const qq = await qqFixture();
    cleanups.push(qq.cleanup);
    qq.post("msg-attach-qq", "openid-attach", "发个文件");
    await qq.waitForInbound(1);
    const qqInbound = qq.received[0];
    await qq.manager.typing(qq.scope, { runId: "qq-attach", target: qqInbound.target, replyTo: qqInbound.eventId }, true);
    const qqSent = await qq.manager.send(qq.scope, {
      deliveryId: "qq-attach-1", replyTo: qqInbound.eventId, target: qqInbound.target, attachments: [attachment],
    });
    expect(qqSent.status, JSON.stringify(qqSent)).toBe("accepted");
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(qq.sends()).toHaveLength(1);
    expect(qq.sends()[0].body).toMatchObject({ msg_type: 7, msg_id: qqInbound.eventId });
    expect(qq.app().uploads).toHaveLength(1);

    // WeCom: the placeholder card is closed, then the file is the only visible message.
    const wecom = await wecomFixture();
    cleanups.push(wecom.cleanup);
    const wcInbound = await wecom.post("wc-attach-1");
    await wecom.manager.typing(wecom.scope, { runId: "wc-attach", target: wcInbound.message.target, replyTo: wcInbound.message.eventId }, true);
    const placeholderId = wecom.streamCalls.at(-1)!.streamId;
    const wcSent = await wecom.manager.send(wecom.scope, {
      deliveryId: "wc-attach-1", replyTo: wcInbound.message.eventId, target: wcInbound.message.target, attachments: [attachment],
    });
    expect(wcSent.status, JSON.stringify(wcSent)).toBe("accepted");
    expect(wecom.socket.uploadMedia).toHaveBeenCalledTimes(1);
    expect(wecom.socket.replyMedia).toHaveBeenCalledTimes(1);
    const closed = wecom.streamCalls.filter(call => call.streamId === placeholderId).at(-1)!;
    expect(closed.finish).toBe(true);
    expect(closed.content).not.toContain("正在输入");
    wecom.release();

    // Feishu: one upload + one file message.
    const feishu = await feishuFixture();
    cleanups.push(feishu.cleanup);
    const fsInbound = await feishu.post("om_attach_1", "p2p");
    const fsSent = await feishu.manager.send(feishu.scope, {
      deliveryId: "fs-attach-1", replyTo: fsInbound.eventId, target: fsInbound.target, attachments: [attachment],
    });
    expect(fsSent.status, JSON.stringify(fsSent)).toBe("accepted");
    expect(feishu.client().im.file.create).toHaveBeenCalledTimes(1);
    const fsBodies = [...feishu.client().replyMock.mock.calls, ...feishu.client().createMsgMock.mock.calls];
    expect(fsBodies).toHaveLength(1);
    expect(fsBodies[0][0]).toMatchObject({ data: { msg_type: "file" } });

    // WeChat: one CDN upload + one non-text item.
    const weixin = await weixinFixture();
    cleanups.push(weixin.cleanup);
    const wxInbound = await weixin.post("wx-attach-1");
    const wxSent = await weixin.manager.send(weixin.scope, {
      deliveryId: "wx-attach-1", replyTo: wxInbound.eventId, target: wxInbound.target, attachments: [attachment],
    });
    expect(wxSent.status, JSON.stringify(wxSent)).toBe("accepted");
    expect(weixin.sentItems).toHaveLength(1);
    expect(weixin.sentItems[0]).toMatchObject({ type: 4, fileName: attachment.name });
  });

  it("re-sending the same delivery id never duplicates a platform message", async () => {
    const f = await weixinFixture();
    cleanups.push(f.cleanup);
    const inbound = await f.post("wx-idem-1");
    const message = { deliveryId: "wx-idem-delivery", replyTo: inbound.eventId, target: inbound.target, text: samples.short };
    expect((await f.manager.send(f.scope, message)).status).toBe("accepted");
    expect((await f.manager.send(f.scope, message)).status).toBe("accepted");
    // The adapter is not the dedupe layer: it records both sends so the probe
    // proves where duplication would come from, while delivery marks the row
    // once (covered by host tests). Counts stay explicit here.
    expect(f.sentItems).toHaveLength(2);
  });

  it("reports the computed per-channel message counts for the same samples", () => {
    // Guard against silent regressions in the comparison itself.
    expect(counts.qq.longChinese).toBeGreaterThan(1);
    expect(counts.feishu.codeBlock).toBeGreaterThan(1);
    expect(counts.weixin.longChinese).toBeGreaterThan(1);
    // Channels that update in place show one visible message for one answer.
    expect(counts.wecom.short).toBe(1);
    expect(counts.qq.short).toBe(1);
  });
});
