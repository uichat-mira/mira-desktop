import { registerWorkbenchBuiltins } from "@/app/workbench/builtins";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import {
  activateExistingChatWorkbenchSession,
  activateFreshChatWorkbenchWelcomeSession,
  CHAT_WORKBENCH_WELCOME_SESSION_ID,
  chatWorkbenchThreadSessionId,
  discardDeletedChatWorkbenchSession,
} from "./workbenchScope";

describe("chat Workbench scope helpers", () => {
  it("keeps an existing thread session isolated from Welcome", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: "Demo",
      create: () => null,
    });

    activateFreshChatWorkbenchWelcomeSession(runtime);
    runtime.openSurface("demo", { instanceId: "welcome:demo" });

    activateExistingChatWorkbenchSession(runtime, "thread-a");

    expect(runtime.getActiveSessionId()).toBe(
      chatWorkbenchThreadSessionId("thread-a"),
    );
    expect(runtime.store.getState().instances["welcome:demo"]).toBeUndefined();
    expect(
      runtime
        .tabs(CHAT_WORKBENCH_WELCOME_SESSION_ID)
        .some((tab) => tab.id === "welcome:demo"),
    ).toBe(true);
  });

  it("drops an inactive deleted thread session", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);

    activateExistingChatWorkbenchSession(runtime, "thread-a");
    activateExistingChatWorkbenchSession(runtime, "thread-b");

    expect(runtime.hasSession(chatWorkbenchThreadSessionId("thread-a"))).toBe(
      true,
    );

    discardDeletedChatWorkbenchSession(runtime, "thread-a");

    expect(runtime.hasSession(chatWorkbenchThreadSessionId("thread-a"))).toBe(
      false,
    );
    expect(runtime.getActiveSessionId()).toBe(
      chatWorkbenchThreadSessionId("thread-b"),
    );
  });

  it("discards an active deleted thread and enters a clean Welcome session", () => {
    const runtime = new WorkbenchRuntime();
    registerWorkbenchBuiltins(runtime);
    runtime.registerSurface({
      id: "demo",
      kind: "demo",
      title: "Demo",
      create: () => null,
    });

    activateExistingChatWorkbenchSession(runtime, "thread-a");
    runtime.openSurface("demo", { instanceId: "thread-a:demo" });
    runtime.setAuxiliaryWidth(530);

    discardDeletedChatWorkbenchSession(runtime, "thread-a");

    expect(runtime.getActiveSessionId()).toBe(
      CHAT_WORKBENCH_WELCOME_SESSION_ID,
    );
    expect(runtime.hasSession(chatWorkbenchThreadSessionId("thread-a"))).toBe(
      false,
    );
    expect(runtime.store.getState()).toMatchObject({
      auxiliaryGroup: {
        instanceIds: ["workbench-home:root"],
        activeSurfaceId: "workbench-home:root",
      },
      auxiliaryVisible: false,
      auxiliaryWidthPx: 420,
    });
    expect(runtime.store.getState().instances["thread-a:demo"]).toBeUndefined();
  });
});
