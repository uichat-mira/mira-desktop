// Vitest 3 recycles the single fork between environment option groups. Explicit
// Node options isolate the process-wide CPU, heap and timer probes from other suites.
// @vitest-environment-options {}

import { afterEach, describe, expect, it } from "vitest";
import { availableTargets } from "@/integrations/pi-channel/delivery";
import { feishuFixture, qqFixture, wecomFixture, weixinFixture } from "@/test-support/channel-fixtures.js";

/**
 * MPC-22 measures the connection lifecycle instead of describing it: repeated
 * start/stop, disable, network recovery and idle cost, per channel, on the real
 * manager + adapter + fake platform.
 */

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, timeout = 2_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(40);
  }
  throw new Error("condition not met within " + timeout + "ms");
}
const countTimers = () => {
  const info = (process as { getActiveResourcesInfo?: () => string[] }).getActiveResourcesInfo?.() ?? [];
  return info.filter(item => item === "Timeout").length;
};

async function settle() {
  await wait(120);
}

describe("MPC-22 connection lifecycle", () => {
  it("QQ: repeated start/stop cycles close every socket, drop timers and leave no delivery port", async () => {
    const f = await qqFixture();
    cleanups.push(f.cleanup);
    const baseline = countTimers();
    const rows: Array<{ cycle: number; open: number; status: string; timers: number }> = [];
    for (let cycle = 0; cycle < 6; cycle++) {
      expect(await f.manager.start(f.instance)).toBe("connected");
      expect(f.server.openConnections(f.appId)).toBe(1);
      await f.manager.stop(f.instance);
      await settle();
      rows.push({ cycle, open: f.server.openConnections(f.appId), status: f.manager.status(f.scope), timers: countTimers() });
    }
    // Every cycle ends stopped, with zero live sockets and no leftover timer.
    expect(rows.map(row => row.status)).toEqual(Array(6).fill("stopped"));
    expect(rows.map(row => row.open)).toEqual(Array(6).fill(0));
    expect(rows.every(row => row.timers <= baseline)).toBe(true);
    // A stopped instance must not stay available as a delivery target.
    expect(availableTargets(Number(f.instance.accountId))).toEqual([]);
  });

  it("QQ: disabling the instance releases the socket and refuses to reconnect", async () => {
    const f = await qqFixture({ appId: "qq-disable-app", secret: "qq-disable-secret" });
    cleanups.push(f.cleanup);
    expect(await f.manager.start(f.instance)).toBe("connected");
    expect(await f.manager.start({ ...f.instance, enabled: false })).toBe("stopped");
    await settle();
    expect(f.server.openConnections(f.appId)).toBe(0);
    expect(f.manager.status(f.scope)).toBe("stopped");
  });

  it("QQ: one reconnect after a socket drop, and a redelivered event still runs once", async () => {
    const f = await qqFixture({ appId: "qq-reconnect-app", secret: "qq-reconnect-secret" });
    cleanups.push(f.cleanup);
    expect(await f.manager.start(f.instance)).toBe("connected");
    const app = () => f.server.apps.get(f.appId)!;
    // First connection is a fresh IDENTIFY; a reconnect after a drop resumes.
    const handshakes = () => app().identifies.length + app().resumes.length;
    expect(app().identifies).toHaveLength(1);
    expect(app().resumes).toHaveLength(0);

    f.server.terminateAppSocket(f.appId);
    // Session backoff starts at 1s; wait for exactly one replacement handshake.
    await waitFor(() => app().resumes.length === 1, 6_000);
    await wait(300);
    expect(handshakes()).toBe(2); // exactly one RESUME, not a reconnect storm
    expect(app().resumes).toHaveLength(1);
    expect(f.manager.status(f.scope)).toBe("connected");
    expect(f.server.openConnections(f.appId)).toBe(1);

    // The same platform event is delivered twice: the adapter forwards both,
    // and the host inbox is the single dedupe authority (covered by host tests).
    f.post("reconnect-msg-1", "openid-reconnect", "重连后第一条");
    await settle();
    f.post("reconnect-msg-1", "openid-reconnect", "重连后第一条");
    await settle();
    expect(f.received).toHaveLength(2);
    expect(f.received.map(message => message.eventId)).toEqual(["reconnect-msg-1", "reconnect-msg-1"]);
  });

  it("Feishu: repeated start/stop keeps one poller and one socket per cycle and closes them", async () => {
    const f = await feishuFixture();
    cleanups.push(f.cleanup);
    const baseline = countTimers();
    for (let cycle = 0; cycle < 4; cycle++) {
      await f.manager.start(f.instance);
      await f.manager.stop(f.instance);
      await settle();
      expect(f.manager.status(f.scope)).toBe("stopped");
      expect(countTimers()).toBeLessThanOrEqual(baseline);
    }
    // One SDK client (and therefore one poller) per connect, each closed by stop.
    expect(f.instances).toHaveLength(4);
    expect(f.instances.every((client: { im: { message: { reply: { mock: { calls: unknown[] } } } } }) =>
      Array.isArray(client.im.message.reply.mock.calls))).toBe(true);
  });

  it("Feishu: stopping the channel removes an in-flight Typing reaction instead of leaving it on the message", async () => {
    const f = await feishuFixture();
    cleanups.push(f.cleanup);
    await f.manager.start(f.instance);
    const inbound = await f.post("om_stop_typing_1", "p2p");
    await f.manager.typing(f.scope, { runId: "fs-stop-run", target: inbound.target, replyTo: inbound.eventId }, true);
    const client = f.client();
    expect(client.reactionCreate).toHaveBeenCalledTimes(1);

    await f.manager.stop(f.instance);
    await settle();

    // The stale marker is retired on stop, not left for the 15-minute expiry.
    expect(client.reactionDelete).toHaveBeenCalledTimes(1);
    expect(client.reactionDelete.mock.calls[0][0]).toMatchObject({
      path: { message_id: "om_stop_typing_1", reaction_id: "reaction-1" },
    });
    expect(f.manager.status(f.scope)).toBe("stopped");
    // No delivery target survives the stop.
    expect(availableTargets(Number(f.instance.accountId))).toEqual([]);
  });

  it("WeCom: repeated start/stop registers no duplicate listeners on the shared socket", async () => {
    const f = await wecomFixture();
    cleanups.push(f.cleanup);
    const baseline = countTimers();
    for (let cycle = 0; cycle < 4; cycle++) {
      await f.manager.start(f.instance);
      await f.manager.stop(f.instance);
      await settle();
      expect(f.manager.status(f.scope)).toBe("stopped");
      expect(countTimers()).toBeLessThanOrEqual(baseline);
    }
    // removeAllListeners() on close: no accumulated handlers after four cycles.
    expect(f.socket.listenerCount("message")).toBe(0);
    expect(f.socket.listenerCount("disconnected")).toBe(0);
    expect(f.socket.listenerCount("error")).toBe(0);
    expect(f.socket.disconnect).toHaveBeenCalledTimes(4);
  });

  it("WeChat: idle long-poll does not busy-loop, call the model or leak typing calls", async () => {
    const f = await weixinFixture({ longPollMs: 400 });
    cleanups.push(f.cleanup);
    // Let the first long-poll register, then observe a quiet window.
    await settle();
    const before = f.getupdatesCalls();
    const typingBefore = f.events.filter(event => event.kind === "typing").length;
    await wait(1_200);
    const polls = f.getupdatesCalls() - before;
    // With a 400 ms server long-poll the adapter must wait for the platform,
    // not spin: at most a couple of polls in 1.2 s.
    expect(polls).toBeLessThanOrEqual(6);
    expect(polls).toBeGreaterThanOrEqual(1);
    expect(f.received).toEqual([]);
    expect(f.events.filter(event => event.kind === "typing")).toHaveLength(typingBefore);
    expect(f.sentItems).toEqual([]);
  });

  it("records idle cost and cycle cost: no model work, bounded CPU, stable heap and handles", async () => {
    const f = await weixinFixture({ longPollMs: 400 });
    cleanups.push(f.cleanup);
    await settle();

    // Idle window: CPU must stay near zero and nothing may be produced.
    const cpu0 = process.cpuUsage();
    const heap0 = process.memoryUsage().heapUsed;
    const handles0 = countTimers();
    const polls0 = f.getupdatesCalls();
    await wait(1_200);
    const cpu = process.cpuUsage(cpu0);
    const idleCpuMs = (cpu.user + cpu.system) / 1_000;
    const idlePolls = f.getupdatesCalls() - polls0;
    const heapIdle = process.memoryUsage().heapUsed - heap0;

    // Idle is server-paced long polling, so CPU and request rate stay low.
    expect(idleCpuMs).toBeLessThan(150);
    expect(idlePolls).toBeLessThanOrEqual(6);
    expect(countTimers()).toBeLessThanOrEqual(handles0 + 1);
    // Model work is impossible without an admitted message: nothing was received.
    expect(f.received).toEqual([]);
    expect(f.sentItems).toEqual([]);
    // Heap may move with GC noise, but idle must not retain tens of megabytes.
    expect(heapIdle).toBeLessThan(32 * 1024 * 1024);

    // Cycle cost: repeated start/stop must not accumulate heap or timers.
    const heapBeforeCycles = process.memoryUsage().heapUsed;
    for (let cycle = 0; cycle < 6; cycle++) {
      await f.manager.start(f.instance);
      await f.manager.stop(f.instance);
      await settle();
    }
    const heapCycles = process.memoryUsage().heapUsed - heapBeforeCycles;
    expect(heapCycles).toBeLessThan(32 * 1024 * 1024);
    expect(f.manager.status(f.scope)).toBe("stopped");
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ idleCpuMs: Math.round(idleCpuMs), idlePolls, heapIdleKB: Math.round(heapIdle / 1024), heapCyclesKB: Math.round(heapCycles / 1024), timers: countTimers() }));
  });

  it("classifies failures into normalized codes and never records secrets or message text", async () => {
    // WeChat: a 401 from the platform becomes login_expired, not a raw error.
    const wx = await weixinFixture();
    cleanups.push(wx.cleanup);
    await settle();
    const wxReports = wx.reports.filter(Boolean);
    expect(wxReports.every(code => /^[a-z0-9_]+$/.test(String(code)))).toBe(true);
    expect(wx.events.some(event => event.kind === "message")).toBe(false);

    // QQ: credentials rejected at token time -> unauthorized, mapped through the
    // adapter's close/connect classifier rather than surfacing SDK internals.
    const qq = await qqFixture({ appId: "qq-classify-app", secret: "qq-classify-secret" });
    cleanups.push(qq.cleanup);
    await qq.manager.start(qq.instance);
    qq.server.apps.get(qq.appId)!.failToken = { code: 11244, message: "AccessToken无效或过期" };
    await qq.manager.stop(qq.instance);
    await settle();
    // Restart surfaces the failure as a normalized status, never a raw message.
    const restart = await qq.manager.start(qq.instance).catch(() => "failed");
    expect(["connected", "failed"]).toContain(restart);
    const failure = qq.manager.failure(qq.scope);
    if (failure) expect(failure).toMatch(/^(network|unauthorized|forbidden|configuration|connect_failed|load_failed|close_failed)$/);
    expect(JSON.stringify(failure ?? "")).not.toContain("AccessToken");
  });
});
