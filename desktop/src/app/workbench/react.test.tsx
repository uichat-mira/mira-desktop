// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it } from "vitest";
import {
  WorkbenchApplicationStateProvider,
  useWorkbenchRuntime,
} from "./react";
import type { WorkbenchRuntime } from "./runtime";

describe("WorkbenchApplicationStateProvider", () => {
  it("keeps one runtime for a session and replaces it when the session key changes", () => {
    const observed: WorkbenchRuntime[] = [];

    function Probe() {
      const runtime = useWorkbenchRuntime();
      useEffect(() => {
        observed.push(runtime);
      }, [runtime]);
      return null;
    }

    const view = render(
      <WorkbenchApplicationStateProvider sessionKey={7}>
        <Probe />
      </WorkbenchApplicationStateProvider>,
    );
    const first = observed.at(-1);
    expect(first).toBeDefined();

    act(() => {
      first?.registerSurface({
        id: "demo",
        kind: "demo",
        title: "Demo",
        create: () => null,
      });
      first?.openSurface("demo", { instanceId: "demo:one" });
    });

    view.rerender(
      <WorkbenchApplicationStateProvider sessionKey={7}>
        <Probe />
      </WorkbenchApplicationStateProvider>,
    );
    expect(observed.at(-1)).toBe(first);
    expect(first?.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "demo:one",
    );

    view.rerender(
      <WorkbenchApplicationStateProvider sessionKey={8}>
        <Probe />
      </WorkbenchApplicationStateProvider>,
    );
    const second = observed.at(-1);
    expect(second).not.toBe(first);
    expect(second?.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "workbench-home:root",
    );
    expect(second?.store.getState().auxiliaryVisible).toBe(false);
    expect(first?.store.getState().registeredDefinitionIds).toEqual([]);
  });
});
