// @vitest-environment jsdom
import assert from "node:assert/strict";
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, describe, test, vi } from "vitest";
import "@/shared/i18n";
import i18n from "@/shared/i18n";
import UChatThread from "./UChatThread";
import userEvent from "@testing-library/user-event";
import { WorkbenchApplicationStateProvider } from "@/app/workbench/react";

// Match the real application-owned Workbench context. Keep the existing
// chat mocks and assertions; do not stub the WindowToggle or runtime.
function WorkbenchFixture({ children }: { children: React.ReactNode }) {
  return <WorkbenchApplicationStateProvider sessionKey={1}>{children}</WorkbenchApplicationStateProvider>;
}

const picker = vi.hoisted(() => ({ configured: true, save: vi.fn() }));
vi.mock("@/shared/api/languageModels", () => ({ setAgentLanguageModelBinding: picker.save }));
const sendMock = vi.fn();
const updateThreadRuntimeMock = vi.fn();
const refreshThreadMock = vi.fn();
const setComposerTextMock = vi.fn();
const setDraftWorkspaceIdMock = vi.fn();
const setDraftAgentEnabledMock = vi.fn();
const setDraftStrengthMock = vi.fn();
const setDraftApprovalMock = vi.fn();
const strengthSettingsMock=vi.hoisted(()=>vi.fn());
vi.mock("@/shared/api/agentExecution",async importOriginal=>({...(await importOriginal<typeof import("@/shared/api/agentExecution")>()),getAgentExecutionSettings:strengthSettingsMock,getAgentApprovalSettings:vi.fn().mockResolvedValue({threshold:"off"})}));
const messageErrorMock = vi.hoisted(() => vi.fn());
const draftWorkspaceState = vi.hoisted(() => ({
  value: "workspace-1" as string | null,
}));
const draftAgentEnabledState = vi.hoisted(() => ({
  value: true as boolean,
}));
const runtimeSelectorState = vi.hoisted(() => ({
  activeThreadId: null as string | null,
  threads: [] as any[],
  runStatuses: {} as Record<string, { type: "idle" | "running" }>,
}));

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({
    colorTheme: "warm-neutral",
    themeMode: "light",
    setColorTheme: () => {},
    setThemeMode: () => {},
    themePresets: [],
  }),
}));

vi.mock("@/app/providers/RoleModelConfigProvider", () => ({
  useRoleModelConfigs: () => ({
    hasDefaultLlm: picker.configured,
    languageProviders: [{ id:"fixture", name:"Gateway", resolved:picker.configured ? {} : {"gpt-test":{vision:true,levels:["low","high"]}}, models:[{id:"gpt-test",name:"gpt-test"}] }],
    mainModel:picker.configured ? {binding:{providerId:"fixture",modelId:"gpt-test"},name:"gpt-test",key:"fixture"} : null,
  }),
}));


vi.mock("@/features/chat/core/runtime", () => ({
  useChatRuntime: () => ({
    send: sendMock,
    cancelSend: vi.fn(),
    regenerate: vi.fn(),
    editUserMessage: vi.fn(),
    setComposerText: setComposerTextMock,
    setComposerAttachments: vi.fn(),
    appendComposerAttachments: vi.fn(),
    removeComposerAttachment: vi.fn(),
    updateThread: updateThreadRuntimeMock,
    refreshThread: refreshThreadMock,
  }),
  useChatRuntimeSelector: (selector: (state: any) => unknown) =>
    selector({
      activeThreadId: runtimeSelectorState.activeThreadId,
      threads: runtimeSelectorState.threads,
      composer: { text: composerTextState.value, attachments: [] },
      runStatuses: runtimeSelectorState.runStatuses,
      threadStatus: "ready",
      capabilities: { composerActions: [], messagePresentation: {} },
    }),
  useChatThreadDraftState: () => ({
    draftKnowledgeBaseId: null,
    draftRoleId: null,
    draftAgentEnabled: draftAgentEnabledState.value,
    draftAgentExecutionStrength: null,
    draftToolApprovalThreshold: null,
    setDraftToolApprovalThreshold: setDraftApprovalMock,
    setDraftAgentExecutionStrength: setDraftStrengthMock,
    draftWorkspaceId: draftWorkspaceState.value,
    setDraftKnowledgeBaseId: vi.fn(),
    setDraftRoleId: vi.fn(),
    setDraftAgentEnabled: setDraftAgentEnabledMock,
    setDraftWorkspaceId: setDraftWorkspaceIdMock,
  }),
}));

vi.mock("@/features/chat/core/composerPolicy", () => ({
  useUChatComposerState: ({
    isCurrentThreadRunning,
  }: {
    isCurrentThreadRunning: boolean;
  }) => ({
    isComposerDisabled: isCurrentThreadRunning,
    isSendDisabled: isCurrentThreadRunning,
    placeholder: isCurrentThreadRunning
      ? "Thinking..."
      : "Type a question and press Enter...",
  }),
}));

vi.mock("@/features/chat/core/protocol", () => ({
  resolveAttachmentSource: (value: string) => value,
}));

vi.mock("@/shared/api/roles", () => ({
  listRoles: vi.fn().mockResolvedValue([]),
}));
const composerTextState = vi.hoisted(() => ({ value: "hello" }));

vi.mock("@/shared/api/skills", () => ({
  getSkillCatalog: vi.fn().mockResolvedValue({ skills: [] }),
}));

vi.mock("@/shared/api/tools", () => ({
  getMcpTools: vi.fn().mockResolvedValue([]),
  getImageReadiness: vi.fn().mockResolvedValue({ state: "unavailable" }),
}));

vi.mock("@/shared/api/thread", () => ({
  createChatWorkspace: vi.fn(),
  updateThread: vi.fn(),
  approveAgentRun: vi.fn(),
  rejectAgentRun: vi.fn(),
}));

vi.mock("@/shared/avatars", () => ({
  getBuiltinAvatarPack16Options: () => [],
}));

vi.mock("@/shared/platform/desktopRuntime", () => ({
  getDesktopRuntime: () => ({
    platform: "win32",
  }),
  getApiBaseUrl: () => "http://127.0.0.1:3000",
  getChatApiUrl: () => "http://127.0.0.1:3000/proxy/chat/default",
}));

vi.mock("@/shared/ui", async () => {
  const actual = await vi.importActual("@/shared/ui");
  return {
    ...actual,
    message: {
      error: messageErrorMock,
    },
  };
});

vi.mock("./ThreadContextSummaryModalContent", () => ({
  default: () => null,
}));

vi.mock("@/shared/ui/SearchSelectModal", () => ({
  default: () => null,
}));

describe("UChatThread", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("en-US");
  });

  afterAll(async () => {
    await i18n.changeLanguage("zh-CN");
  });

  beforeEach(() => {
    sendMock.mockReset();
    updateThreadRuntimeMock.mockReset();
    refreshThreadMock.mockReset();
    setComposerTextMock.mockReset();
    setDraftWorkspaceIdMock.mockReset();
    setDraftAgentEnabledMock.mockReset();
    setDraftStrengthMock.mockReset();
    setDraftApprovalMock.mockReset();
    strengthSettingsMock.mockReset().mockResolvedValue({strength:"medium",effort:{levels:["low","medium","high"],defaultLevel:"medium"}});
    messageErrorMock.mockReset();
    draftWorkspaceState.value = "workspace-1";
    draftAgentEnabledState.value = true;
    runtimeSelectorState.activeThreadId = null;
    runtimeSelectorState.threads = [];
    runtimeSelectorState.runStatuses = {};
    composerTextState.value = "hello";
  });

  test("welcome state can run agent without an explicit workspace", async () => {
    draftWorkspaceState.value = null;

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.thread.actions.send") }));

    await waitFor(() => {
      assert.equal(sendMock.mock.calls.length, 1);
    });
    assert.deepEqual(sendMock.mock.calls[0]?.[0], { agentEnabled: true });
  });

  test("unbound composer lets the user select the default main model", async () => {
    const user = userEvent.setup();
    picker.configured = false;
    try {
      await act(async () => { render(<UChatThread />, { wrapper: WorkbenchFixture }); });
      const trigger = screen.getByRole("button", { name: /^Default main model ·/ });
      assert.match(trigger.textContent ?? "", /Select main model/);
      await user.click(trigger);
      await user.click(await screen.findByRole("menuitem", { name: /Main model Select main model/ }));
      const search = await screen.findByRole("combobox");
      await user.type(search, "gpt");
      await user.click(await screen.findByRole("option", { name: "gpt-test · Image input · Low · High" }));
      await waitFor(() => assert.equal(screen.queryByRole("combobox"), null));
      assert.deepEqual(picker.save.mock.calls, [["main", {providerId:"fixture",modelId:"gpt-test"}]]);
    } finally {
      picker.configured = true;
    }
  });

  test("combined trigger opens searchable model panel by keyboard and keeps the current binding", async () => {
    const user = userEvent.setup();
    picker.save.mockClear();
    await act(async () => { render(<UChatThread />, { wrapper: WorkbenchFixture }); });
    const trigger = screen.getByRole("button", { name: /^Default main model · gpt-test · Medium/ });
    trigger.focus();
    await user.keyboard("{Enter}");
    const model = await screen.findByRole("menuitem", { name: "Main model gpt-test" });
    model.focus();
    await user.keyboard("{ArrowRight}");
    const input = await screen.findByRole("combobox");
    await waitFor(() => assert.ok(document.activeElement === input));
    await user.keyboard("Gateway{Enter}");
    await waitFor(() => assert.equal(screen.queryByRole("combobox"), null));
    assert.equal(picker.save.mock.calls.length, 0);
  });

  test("welcome strength selection only changes draft, and follows actual account default", async () => {
    const user = userEvent.setup();
    await act(async () => {render(<UChatThread />, {wrapper:WorkbenchFixture});});
    const trigger=screen.getByRole("button",{name:/^Default main model ·/});
    await waitFor(()=>assert.match(trigger.textContent??"",/Medium/));
    assert.match(screen.getByRole("button",{name:/^Default main model ·/}).textContent??"",/gpt-test/);
    const send=screen.getByRole("button",{name:i18n.t("chat.thread.actions.send")});
    assert.equal(trigger.parentElement,send.parentElement);

    await user.click(trigger);
    const submenu = await screen.findByRole("menuitem",{name:/^Effort /});
    submenu.focus();
    await user.keyboard("{ArrowRight}");
    const high = await screen.findByRole("menuitem",{name:"High"});
    high.focus();
    await user.keyboard("{Enter}");
    assert.deepEqual(setDraftStrengthMock.mock.calls, [["high"]]);
    assert.equal(updateThreadRuntimeMock.mock.calls.length,0);
    strengthSettingsMock.mockResolvedValue({strength:"low",effort:{levels:["low","medium","high"],defaultLevel:"medium"}});
    await act(async()=>window.dispatchEvent(new Event("mira:agent-execution-settings-updated")));
    await waitFor(()=>assert.match(trigger.textContent??"",/Low/));
  });
  test("effort uses only current model levels and disappears when unsupported",async()=>{
    strengthSettingsMock.mockResolvedValue({strength:"medium",effort:{levels:["low","high","max"],defaultLevel:"low"}});
    const user=userEvent.setup();
    await act(async()=>{render(<UChatThread/>,{wrapper:WorkbenchFixture});});
    const trigger=await screen.findByRole("button",{name:/^Default main model ·/});
    assert.match(trigger.textContent??"",/Low/);
    await user.click(trigger);
    const submenu=await screen.findByRole("menuitem",{name:/^Effort /});
    submenu.focus();await user.keyboard("{ArrowRight}");
    assert.ok(await screen.findByRole("menuitem",{name:"Max"}));
    assert.equal(screen.queryByRole("menuitem",{name:"Medium"}),null);
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    strengthSettingsMock.mockResolvedValue({strength:"medium",effort:{levels:[],defaultLevel:"off"}});
    await act(async()=>window.dispatchEvent(new Event("role-model-config-changed")));
    await waitFor(()=>assert.equal(trigger.textContent,"gpt-test"));
    await user.click(trigger);
    assert.equal(screen.queryByRole("menuitem", {name:/^Effort/}),null);
    assert.ok(screen.getByRole("menuitem", {name:/^Auto-approval/}));
  });
  test("welcome approval selection changes only the welcome draft", async()=>{
    const user=userEvent.setup();
    await act(async()=>{render(<UChatThread/>,{wrapper:WorkbenchFixture});});
    await user.click(screen.getByRole("button",{name:/^Default main model ·/}));
    const submenu=await screen.findByRole("menuitem",{name:"Auto-approval Off"});
    submenu.focus(); await user.keyboard("{ArrowRight}");
    const high=await screen.findByRole("menuitem",{name:"High risk"});
    high.focus(); await user.keyboard("{Enter}");
    assert.deepEqual(setDraftApprovalMock.mock.calls,[["high"]]);
    assert.equal(updateThreadRuntimeMock.mock.calls.length,0);
  });
  test("thread approval override writes only the selected thread and gates send during save",async()=>{
    runtimeSelectorState.activeThreadId="approval-thread";
    runtimeSelectorState.threads=[{id:"approval-thread",title:"Approval",createdAt:"2026-01-01",updatedAt:"2026-01-01",metadata:{agentEnabled:true,agentExecutionStrength:"low",toolApprovalThreshold:"off"},messages:[]}];
    let finish!:()=>void;
    updateThreadRuntimeMock.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const user=userEvent.setup();
    await act(async()=>{render(<UChatThread/>,{wrapper:WorkbenchFixture});});
    await user.click(screen.getByRole("button",{name:/^Default main model ·/}));
    const submenu=await screen.findByRole("menuitem",{name:"Auto-approval Off"});
    submenu.focus(); await user.keyboard("{ArrowRight}");
    const medium=await screen.findByRole("menuitem",{name:"Medium risk"});
    medium.focus(); await user.keyboard("{Enter}");
    assert.deepEqual(updateThreadRuntimeMock.mock.calls[0],["approval-thread",{metadata:{toolApprovalThreshold:"medium"}}]);
    const send=screen.getByRole("button",{name:i18n.t("chat.thread.actions.send")});
    assert.equal(send.hasAttribute("disabled"),true);
    await act(async()=>finish());
  });
  test("existing thread saves strength delta and gates send until save settles",async()=>{
    runtimeSelectorState.activeThreadId="strength-thread";
    runtimeSelectorState.threads=[{id:"strength-thread",title:"Strength",workspaceId:null,createdAt:"2026-01-01",updatedAt:"2026-01-01",metadata:{agentEnabled:true,agentExecutionStrength:"low",roleId:"old-role"},messages:[]}];
    let finish!:()=>void;
    updateThreadRuntimeMock.mockImplementation(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const user=userEvent.setup();
    await act(async()=>{render(<UChatThread/>,{wrapper:WorkbenchFixture});});
    const trigger=screen.getByRole("button",{name:/^Default main model ·/});
    assert.match(trigger.textContent??"",/Low/);
    await user.click(trigger);
    const submenu = await screen.findByRole("menuitem",{name:/^Effort /});
    submenu.focus();
    await user.keyboard("{ArrowRight}");
    const high = await screen.findByRole("menuitem",{name:"High"});
    high.focus();
    await user.keyboard("{Enter}");
    assert.deepEqual(updateThreadRuntimeMock.mock.calls[0],["strength-thread",{metadata:{agentExecutionStrength:"high"}}]);
    assert.equal(trigger.hasAttribute("disabled"),true);
    const send=screen.getByRole("button",{name:i18n.t("chat.thread.actions.send")});
    assert.equal(send.hasAttribute("disabled"),true);
    fireEvent.click(send);assert.equal(sendMock.mock.calls.length,0);
    await act(async()=>finish());
    await waitFor(()=>assert.equal(trigger.hasAttribute("disabled"),false));
  });
  test("failed thread strength save reports error, retains the saved value",async()=>{
    runtimeSelectorState.activeThreadId="strength-thread";
    runtimeSelectorState.threads=[{id:"strength-thread",title:"Strength",workspaceId:null,createdAt:"2026-01-01",updatedAt:"2026-01-01",metadata:{agentEnabled:true,agentExecutionStrength:"low"},messages:[]}];
    updateThreadRuntimeMock.mockRejectedValue(Error("Save denied"));
    const user=userEvent.setup();
    await act(async()=>{render(<UChatThread/>,{wrapper:WorkbenchFixture});});
    const trigger=screen.getByRole("button",{name:/^Default main model ·/});
    await user.click(trigger);
    const submenu = await screen.findByRole("menuitem",{name:/^Effort /});
    submenu.focus();
    await user.keyboard("{ArrowRight}");
    const high = await screen.findByRole("menuitem",{name:"High"});
    high.focus();
    await user.keyboard("{Enter}");
    await waitFor(()=>assert.deepEqual(messageErrorMock.mock.calls,[["Save denied"]]));
    assert.match(trigger.textContent??"",/Low/);
  });
  test("restores applied Skill mentions before Agent submission", async () => {
    composerTextState.value = "请使用 @(xlsx) 分析";

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.thread.actions.send") }));

    await waitFor(() => assert.equal(sendMock.mock.calls.length, 1));
    assert.deepEqual(setComposerTextMock.mock.calls[0], ["请使用 $xlsx 分析"]);
    assert.deepEqual(sendMock.mock.calls[0]?.[0], { agentEnabled: true });
  });

  test("agent toggle stays available in welcome state when workspace is missing", async () => {
    draftWorkspaceState.value = null;
    draftAgentEnabledState.value = false;

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    const button = screen.getByRole("button", { name: "Return to Agent" });
    assert.equal(button.hasAttribute("disabled"), false);

    fireEvent.click(button);
    await waitFor(() => {
      assert.deepEqual(setDraftAgentEnabledMock.mock.calls[0], [true]);
    });
    assert.equal(messageErrorMock.mock.calls.length, 0);
  });

  test("agent toggle stays enabled once workspace is bound even if agent mode is still off", async () => {
    draftWorkspaceState.value = "workspace-1";
    draftAgentEnabledState.value = false;

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    const button = screen.getByRole("button", { name: "Return to Agent" });
    assert.equal(button.hasAttribute("disabled"), false);
    fireEvent.click(button);

    await waitFor(() => {
      assert.deepEqual(setDraftAgentEnabledMock.mock.calls[0], [true]);
    });
  });

  test("welcome state falls back to normal send when agent toggle is off", async () => {
    draftAgentEnabledState.value = false;

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    const button = screen.getByRole("button", { name: i18n.t("chat.thread.actions.send") });
    assert.equal(button.hasAttribute("disabled"), false);
    fireEvent.click(button);

    await waitFor(() => {
      assert.equal(sendMock.mock.calls.length, 1);
    });
    assert.equal(sendMock.mock.calls[0]?.length ?? 0, 0);
  });

  test("thread agent enabled plus running status passes agent running state to view", async () => {
    runtimeSelectorState.activeThreadId = "thread-1";
    runtimeSelectorState.runStatuses = { "thread-1": { type: "running" } };
    runtimeSelectorState.threads = [
      {
        id: "thread-1",
        title: "Thread",
        workspaceId: "workspace-1",
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2025-01-01T00:00:00.000Z",
        metadata: {
          agentEnabled: true,
        },
        messages: [
          {
            id: "assistant-1",
            threadId: "thread-1",
            role: "assistant",
            parts: [],
            createdAt: "2025-01-01T00:00:00.000Z",
            parentId: "user-1",
            status: "streaming",
            metadata: {},
          },
        ],
      },
    ];

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    assert.ok(screen.getByText(i18n.t("chat.thread.agent.running")));
    assert.ok(
      screen.getByRole("button", {
        name: i18n.t("chat.thread.composer.cancelGeneration"),
      }),
    );
    assert.equal(
      screen.queryByRole("button", { name: i18n.t("chat.thread.actions.send") }),
      null,
    );
  });

  test("renders saved role replies without the retired image action", async () => {
    runtimeSelectorState.activeThreadId = "thread-1";
    runtimeSelectorState.threads = [
      {
        id: "thread-1",
        title: "Role Thread",
        workspaceId: null,
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2025-01-01T00:00:00.000Z",
        metadata: {
          agentEnabled: true,
          roleId: "role-1",
          knowledgeBaseId: null,
        },
        messages: [
          {
            id: "assistant-1",
            threadId: "thread-1",
            role: "assistant",
            parts: [{ type: "text", text: "A cinematic portrait." }],
            createdAt: "2025-01-01T00:00:01.000Z",
            parentId: "user-1",
            status: "complete",
            metadata: {},
          },
        ],
      },
    ];

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    assert.ok(screen.getByText("A cinematic portrait."));
    assert.equal(screen.queryByRole("button", { name: /generate image|生成图片/i }), null);
  });

  test("allows another thread to send while a different thread is running", async () => {
    runtimeSelectorState.activeThreadId = "thread-2";
    runtimeSelectorState.runStatuses = { "thread-1": { type: "running" } };
    runtimeSelectorState.threads = [
      {
        id: "thread-2",
        title: "Thread Two",
        workspaceId: "workspace-1",
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2025-01-01T00:00:00.000Z",
        metadata: { agentEnabled: false },
        messages: [],
      },
    ];

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    assert.ok(screen.getByRole("button", { name: "Default main model" }));
    const editor = screen.getByRole("textbox");
    assert.equal(editor.hasAttribute("disabled"), false);
    fireEvent.change(editor, { target: { value: "thread two draft" } });
    assert.deepEqual(setComposerTextMock.mock.calls.at(-1), ["thread two draft"]);
    const sendButton = screen.getByRole("button", {
      name: i18n.t("chat.thread.actions.send"),
    });
    assert.equal(sendButton.hasAttribute("disabled"), false);
    fireEvent.click(sendButton);
    await waitFor(() => assert.equal(sendMock.mock.calls.length, 1));
    assert.equal(
      screen.queryByRole("button", { name: i18n.t("chat.thread.composer.cancelGeneration") }),
      null,
    );
  });

});
