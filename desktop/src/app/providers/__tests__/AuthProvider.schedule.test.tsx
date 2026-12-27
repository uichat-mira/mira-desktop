// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { client } from "@/shared/lib/request";
import { writeSessionToStorage } from "@/shared/lib/sessionStorage";
import { AuthProvider, useAuth } from "../AuthProvider";

vi.mock("@/shared/platform/desktopBrowser", () => ({
  revokeDesktopBrowserScope: vi.fn(async () => undefined),
}));

const session = (id: number) => ({
  token: "fixture-" + id,
  user: { id, username: "user-" + id, role: "user" as const },
});
const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
const adapter = client.defaults.adapter;
const sync = vi.fn<(token: string | null) => Promise<void>>();
const syncCloud = vi.fn<typeof sync>();
const checks: Array<{ token: string; finish: (id: number | null) => void }> = [];

beforeEach(() => {
  checks.length = 0;
  syncCloud.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("cloudAccount", { setLocalSession: syncCloud });
  sync.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("desktopRuntime", {
    hostKind: "electron", platform: "darwin", isPackaged: false, backendUrl: "http://localhost",
  });
  vi.stubGlobal("desktopShell", { syncScheduleSession: sync });
  client.defaults.adapter = config => new Promise(resolve => {
    if (config.url !== "/me") throw new Error("Unexpected request");
    checks.push({
      token: String(config.headers.Authorization).slice("Bearer ".length),
      finish(id) {
        const data = id === null
          ? { success: false, code: "UNAUTHORIZED", message: "expired" }
          : { success: true, data: { user: session(id).user } };
        resolve({ config, data, status: 200, statusText: "OK", headers: {} });
      },
    });
  });
});

afterEach(() => {
  client.defaults.adapter = adapter;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("forwards only the validated local bearer, without waiting for IPC or logging out on unmount", async () => {
  writeSessionToStorage(session(1));
  sync.mockReturnValue(new Promise<void>(() => {}));
  const { result, unmount } = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(checks).toHaveLength(1));
  expect(sync).not.toHaveBeenCalled();
  expect(syncCloud).not.toHaveBeenCalled();
  await act(async () => checks[0].finish(1));
  expect(result.current.isCheckingSession).toBe(false);
  unmount();
  expect(sync.mock.calls).toEqual([[checks[0].token]]);
});

it("clears immediately on account changes and never revives a stale validation", async () => {
  writeSessionToStorage(session(1));
  const { result } = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(checks).toHaveLength(1));
  await act(async () => checks[0].finish(1));
  act(() => result.current.login(session(2)));
  expect(sync.mock.calls).toEqual([[checks[0].token], [null]]);
  await waitFor(() => expect(checks).toHaveLength(2));
  act(() => result.current.login(session(3)));
  await waitFor(() => expect(checks).toHaveLength(3));
  await act(async () => checks[2].finish(3));
  await act(async () => checks[1].finish(null));
  expect(result.current.session).toEqual(session(3));
  expect(sync.mock.calls).toEqual([[checks[0].token], [null], [null], [checks[2].token]]);
  act(() => result.current.logout());
  expect(sync).toHaveBeenLastCalledWith(null);
  expect(syncCloud.mock.calls).toEqual(sync.mock.calls);
});

it("clears a missing or rejected login and never publishes an unverified token", async () => {
  const { result } = renderHook(() => useAuth(), { wrapper });
  expect(sync.mock.calls).toEqual([[null]]);
  act(() => result.current.login(session(1)));
  await waitFor(() => expect(checks).toHaveLength(1));
  await act(async () => checks[0].finish(null));
  expect(sync.mock.calls).toEqual([[null], [null]]);
  expect(result.current.session).toBeNull();
  expect(syncCloud.mock.calls).toEqual(sync.mock.calls);
});

it("does not leak an IPC rejection into login or diagnostics", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  writeSessionToStorage(session(1));
  syncCloud.mockRejectedValue(new Error("ignored " + session(1).token));
  sync.mockRejectedValue(new Error("ignored " + session(1).token));
  const { result } = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(checks).toHaveLength(1));
  await act(async () => checks[0].finish(1));
  expect(result.current.session).toEqual(session(1));
  expect(warn).toHaveBeenCalledWith("[Mira ID] Session sync failed");
  expect(warn).toHaveBeenCalledWith("[Schedules] Session sync failed");
});
