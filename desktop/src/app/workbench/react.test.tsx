// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { StrictMode, useEffect } from "react";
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
      <StrictMode>
        <WorkbenchApplicationStateProvider sessionKey={7}>
          <Probe />
        </WorkbenchApplicationStateProvider>
      </StrictMode>,
    );
    const first = observed.at(-1);
    expect(first).toBeDefined();
    expect(first?.store.getState()).toMatchObject({
      registeredDefinitionIds: ["workbench-home"],
      auxiliaryGroup: {
        activeSurfaceId: "workbench-home:root",
      },
      auxiliaryVisible: false,
    });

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
      <StrictMode>
        <WorkbenchApplicationStateProvider sessionKey={7}>
          <Probe />
        </WorkbenchApplicationStateProvider>
      </StrictMode>,
    );
    expect(observed.at(-1)).toBe(first);
    expect(first?.store.getState().auxiliaryGroup.activeSurfaceId).toBe(
      "demo:one",
    );

    view.rerender(
      <StrictMode>
        <WorkbenchApplicationStateProvider sessionKey={8}>
          <Probe />
        </WorkbenchApplicationStateProvider>
      </StrictMode>,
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
