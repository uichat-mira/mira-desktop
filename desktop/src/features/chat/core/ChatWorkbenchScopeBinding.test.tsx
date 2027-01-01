// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerWorkbenchBuiltins } from "@/app/workbench/builtins";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import type { WorkbenchLifecycleEvent } from "@/app/workbench/types";

const chatState = vi.hoisted(() => ({
  activeThreadId: null as string | null,
  threads: [{ id: "temp", metadata: { temporary: true } }],
}));

vi.mock("./runtime", () => ({
  useChatRuntimeSelector: (selector: (state: typeof chatState) => unknown) =>
    selector(chatState),
}));

import { ChatWorkbenchScopeBinding } from "./ChatWorkbenchScopeBinding";
import {
  activateExistingChatWorkbenchSession,
  CHAT_WORKBENCH_WELCOME_SESSION_ID,
  chatWorkbenchThreadSessionId,
} from "./workbenchScope";

function renderBinding(runtime: WorkbenchRuntime) {
  return render(
    <WorkbenchRuntimeProvider runtime={runtime}>
      <ChatWorkbenchScopeBinding />
    </WorkbenchRuntimeProvider>,
  );
}

describe("ChatWorkbenchScopeBinding", () => {
  beforeEach(() => {
    chatState.activeThreadId = null;
  });

  it("preserves welcome tabs and discards the temporary workbench on exit", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);
    runtime.registerSurface({
      id: "browser", kind: "browser", title: "Browser", keepAlive: true, create: () => null,
    });
    const view = renderBinding(runtime);
    const select = (id: string | null) => {
      chatState.activeThreadId = id;
      view.rerender(
        <WorkbenchRuntimeProvider runtime={runtime}>
          <ChatWorkbenchScopeBinding />
        </WorkbenchRuntimeProvider>,
      );
    };
    runtime.openSurface("browser", { instanceId: "browser:original" });
    select("temp");
    const temporary = runtime.getActiveSessionId();
    expect(temporary).not.toBe(chatWorkbenchThreadSessionId("temp"));
    expect(runtime.store.getState().instances["browser:original"]).toBeUndefined();
    runtime.openSurface("browser", { instanceId: "browser:private" });
    select(null);
    expect(runtime.store.getState().instances["browser:original"]).toBeDefined();
    expect(runtime.store.getState().instances["browser:private"]).toBeUndefined();
    expect(runtime.hasSession(temporary)).toBe(false);
  });

  it("moves the welcome workbench into the thread created by first send", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);
    runtime.registerSurface({
      id: "browser",
      kind: "browser",
      title: "Browser",
      keepAlive: true,
      create: () => null,
    });

    const view = renderBinding(runtime);
    expect(runtime.getActiveSessionId()).toBe(
      CHAT_WORKBENCH_WELCOME_SESSION_ID,
    );

    const lifecycleEvents: WorkbenchLifecycleEvent[] = [];
    runtime.subscribeLifecycle((event) => {
      lifecycleEvents.push(event);
    });

    runtime.openSurface("browser", { instanceId: "browser:draft" });
    runtime.setAuxiliaryWidth(506);
    lifecycleEvents.length = 0;

    chatState.activeThreadId = "thread-created";
    view.rerender(
      <WorkbenchRuntimeProvider runtime={runtime}>
        <ChatWorkbenchScopeBinding />
      </WorkbenchRuntimeProvider>,
    );

    expect(runtime.getActiveSessionId()).toBe(
      chatWorkbenchThreadSessionId("thread-created"),
    );
    expect(runtime.store.getState().instances["browser:draft"]).toBeDefined();
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(506);
    expect(runtime.hasSession(CHAT_WORKBENCH_WELCOME_SESSION_ID)).toBe(false);
    expect(lifecycleEvents).toEqual([
      {
        type: "session-migrated",
        fromSessionId: CHAT_WORKBENCH_WELCOME_SESSION_ID,
        toSessionId: chatWorkbenchThreadSessionId("thread-created"),
      },
    ]);
  });

  it("does not migrate welcome tabs when an existing thread is preselected", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);
    runtime.registerSurface({
      id: "browser",
      kind: "browser",
      title: "Browser",
      keepAlive: true,
      create: () => null,
    });

    const view = renderBinding(runtime);
    runtime.openSurface("browser", { instanceId: "browser:draft" });

    activateExistingChatWorkbenchSession(runtime, "history");
    expect(runtime.store.getState().instances["browser:draft"]).toBeUndefined();

    chatState.activeThreadId = "history";
    view.rerender(
      <WorkbenchRuntimeProvider runtime={runtime}>
        <ChatWorkbenchScopeBinding />
      </WorkbenchRuntimeProvider>,
    );

    expect(runtime.getActiveSessionId()).toBe(
      chatWorkbenchThreadSessionId("history"),
    );
    expect(runtime.store.getState().instances["browser:draft"]).toBeUndefined();
    expect(
      runtime
        .tabs(CHAT_WORKBENCH_WELCOME_SESSION_ID)
        .some((tab) => tab.id === "browser:draft"),
    ).toBe(true);
  });

  it("creates a fresh welcome workbench after leaving a persisted thread", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);

    chatState.activeThreadId = "thread-a";
    const view = renderBinding(runtime);
    runtime.setAuxiliaryWidth(540);
    runtime.setAuxiliaryVisible(true);

    chatState.activeThreadId = null;
    view.rerender(
      <WorkbenchRuntimeProvider runtime={runtime}>
        <ChatWorkbenchScopeBinding />
      </WorkbenchRuntimeProvider>,
    );

    expect(runtime.getActiveSessionId()).toBe(
      CHAT_WORKBENCH_WELCOME_SESSION_ID,
    );
    expect(runtime.store.getState().auxiliaryWidthPx).toBe(420);
    expect(runtime.store.getState().auxiliaryVisible).toBe(false);
    expect(runtime.store.getState().auxiliaryGroup.instanceIds).toEqual([
      "workbench-home:root",
    ]);
  });
});
