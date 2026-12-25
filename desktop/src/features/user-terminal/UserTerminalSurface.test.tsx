// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { WorkbenchSurfaceHost } from "@/app/workbench/WorkbenchSurfaceHost";
import { registerUserTerminal } from "./UserTerminalSurface";

test("each tab owns a shell until explicitly closed or discarded", () => {
  const runtime = new WorkbenchRuntime();
  const host = { mount: vi.fn(async (_id: string, _thread: string) => {}), close: vi.fn() };
  const dispose = registerUserTerminal(runtime, host);
  runtime.activateSession("chat:thread:first");
  const first = runtime.openSurface("user-terminal");
  render(<WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div />} /></WorkbenchRuntimeProvider>);
  const id = host.mount.mock.calls[0][0];
  expect(host.mount.mock.calls[0][1]).toBe("first");
  act(() => { runtime.openSurface("user-terminal"); });
  const second = host.mount.mock.calls.at(-1)![0];
  expect(second).not.toBe(id);
  act(() => { runtime.activateSession("chat:thread:other"); });
  act(() => { runtime.activateSession("chat:thread:first"); });
  expect(host.mount.mock.calls.at(-1)![0]).toBe(second);
  act(() => { runtime.focusSurface(first); });
  expect(host.mount.mock.calls.at(-1)![0]).toBe(id);
  expect(host.close).not.toHaveBeenCalled();
  act(() => { runtime.closeSurface(first); });
  expect(host.close.mock.calls).toEqual([[id]]);
  act(() => { runtime.resetSession("chat:thread:first"); });
  expect(host.close.mock.calls).toEqual([[id], [second]]);
  act(dispose);
});
