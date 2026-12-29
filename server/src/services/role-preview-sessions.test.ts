import { afterEach, expect, it, vi } from "vitest";
import { PreviewRuntime } from "./role-preview-runtime";
import { PreviewSessions } from "./role-preview-sessions";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("owns bounded session slots by account and releases all on host close", async () => {
  const sessions = new PreviewSessions();
  const released = vi.spyOn(PreviewRuntime.prototype, "close");
  for (let user = 1; user <= 4; user++) {
    for (let n = 0; n < 4; n++) sessions.open(user, "draft");
    expect(() => sessions.open(user, "another")).toThrow(/limit/);
  }
  expect(() => sessions.open(5, "draft")).toThrow(/limit/);
  await sessions.shutdown();
  expect(released).toHaveBeenCalledTimes(16);
});

it("expires idle sessions without another request and leaves an active attempt alone", async () => {
  vi.useFakeTimers();
  const sessions = new PreviewSessions();
  const released = vi.spyOn(PreviewRuntime.prototype, "close");
  const idle = sessions.open(1, "idle");
  const active = sessions.open(1, "active");
  const pending = Promise.withResolvers<never>();
  const turn = sessions.run(1, active, "first", new AbortController().signal, () => pending.promise);
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  expect(released).toHaveBeenCalledTimes(1);
  await expect(sessions.stop(1, idle.id, 0)).rejects.toMatchObject({ code: "ROLE_PREVIEW_EXPIRED" });
  pending.reject(Error("failed call"));
  await expect(turn).rejects.toThrow("failed call");
  await vi.advanceTimersByTimeAsync(15 * 60_000);
  expect(released).toHaveBeenCalledTimes(2);
  await sessions.shutdown();
  expect(vi.getTimerCount()).toBe(0);
});

it("cannot grow a retained Pi store indefinitely with unsuccessful attempts", async () => {
  const sessions = new PreviewSessions();
  const session = sessions.open(1, "draft");
  const send = vi.fn(async () => { throw Error("failed call"); });
  const run = () => sessions.run(1, session, "again", new AbortController().signal, send);
  for (let i = 0; i < 40; i++) await expect(run()).rejects.toThrow("failed call");
  await expect(run()).rejects.toMatchObject({ code: "ROLE_PREVIEW_LIMIT" });
  expect(send).toHaveBeenCalledTimes(40);
  await sessions.shutdown();
});
