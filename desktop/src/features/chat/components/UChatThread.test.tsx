// @vitest-environment jsdom
import assert from "node:assert/strict";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, describe, test, vi } from "vitest";
import "@/shared/i18n";
import i18n from "@/shared/i18n";
import UChatThread from "./UChatThread";
import { ChatWorkspacesProvider } from "./ChatWorkspacesProvider";
import { UChatThreadListSidebar } from "./UChatThreadListSidebar";
import { createDesktopComposerActions } from "../core/runtimePolicies";
import { createChatWorkspace, listChatWorkspaces, updateThread, type ChatWorkspace } from "@/shared/api/thread";
import userEvent from "@testing-library/user-event";
import { WorkbenchApplicationStateProvider } from "@/app/workbench/react";

// Match the real application-owned Workbench context. Keep the existing
// chat mocks and assertions; do not stub the WindowToggle or runtime.
function WorkbenchFixture({ children }: { children: React.ReactNode }) {
  return (
    <WorkbenchApplicationStateProvider sessionKey={1}>
      <MemoryRouter><ChatWorkspacesProvider>{children}</ChatWorkspacesProvider></MemoryRouter>
    </WorkbenchApplicationStateProvider>
  );
}

const picker = vi.hoisted(() => ({ configured: true, vision: false, save: vi.fn() }));
vi.mock("@/shared/api/languageModels", () => ({ setAgentLanguageModelBinding: picker.save }));
const sendMock = vi.fn();
const updateThreadRuntimeMock = vi.fn();
const refreshThreadMock = vi.fn();
const setComposerTextMock = vi.fn();
const setDraftWorkspaceIdMock = vi.fn();
const draftRole = vi.hoisted(() => ({ id: null as string | null, set: vi.fn(), list: vi.fn() }));
const setDraftStrengthMock = vi.fn();
const setDraftApprovalMock = vi.fn();
const strengthSettingsMock=vi.hoisted(()=>vi.fn());
vi.mock("@/shared/api/agentExecution",async importOriginal=>({...(await importOriginal<typeof import("@/shared/api/agentExecution")>()),getAgentExecutionSettings:strengthSettingsMock,getAgentApprovalSettings:vi.fn().mockResolvedValue({threshold:"off"})}));
const messageErrorMock = vi.hoisted(() => vi.fn());
const draftWorkspaceState = vi.hoisted(() => ({
  value: "workspace-1" as string | null,
}));
const runtimeSelectorState = vi.hoisted(() => ({
  activeThreadId: null as string | null,
  threads: [] as any[],
  composerActions: [] as ReturnType<typeof createDesktopComposerActions>,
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
    languageProviders: [{ id:"fixture", name:"Gateway", resolved:picker.configured ? {"gpt-test":{vision:picker.vision}} : {"gpt-test":{vision:true,levels:["low","high"]}}, models:[{id:"gpt-test",name:"gpt-test"}] }],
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
    getThread: (id: string) => runtimeSelectorState.threads.find(thread => thread.id === id),
    store: { getState: () => ({ upsertThread: persona.upsert }) },
  }),
  useChatRuntimeSelector: (selector: (state: any) => unknown) =>
    selector({
      activeThreadId: runtimeSelectorState.activeThreadId,
      threads: runtimeSelectorState.threads,
      composer: { text: composerTextState.value, attachments: [] },
      runStatuses: runtimeSelectorState.runStatuses,
      threadStatus: "ready",
      capabilities: { composerActions: runtimeSelectorState.composerActions, messagePresentation: {} },
    }),
  useChatThreadDraftState: () => ({
    draftKnowledgeBaseId: null,
    draftRoleId: draftRole.id,
    draftAgentExecutionStrength: null,
    draftToolApprovalThreshold: null,
    setDraftToolApprovalThreshold: setDraftApprovalMock,
    setDraftAgentExecutionStrength: setDraftStrengthMock,
    draftWorkspaceId: draftWorkspaceState.value,
    setDraftKnowledgeBaseId: vi.fn(),
    setDraftRoleId: draftRole.set,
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

const persona = vi.hoisted(() => ({
  get: vi.fn(), save: vi.fn(), upsert: vi.fn(), versions: vi.fn(), version: vi.fn(), avatar: vi.fn(),
}));
vi.mock("@/shared/api/personaSelection", () => ({
  getPersonaSelection: persona.get,
  updatePersonaSelection: persona.save,
  getPersonaAvatar: persona.avatar,
}));
vi.mock("@/shared/api/roles", () => ({
  getRoleVersions: persona.versions,
  getRoleVersion: persona.version,
  listRoles: draftRole.list,
}));
const composerTextState = vi.hoisted(() => ({ value: "hello" }));

vi.mock("@/shared/api/speechInput", () => ({
  SPEECH_INPUT_UPDATED: "speech-input-updated",
  loadInput: vi.fn().mockResolvedValue({ engine: "api", baseUrl: "" }),
}));

vi.mock("@/shared/api/skills", () => ({
  getSkillCatalog: vi.fn().mockResolvedValue({ skills: [] }),
}));

vi.mock("@/shared/api/tools", () => ({
  getMcpTools: vi.fn().mockResolvedValue([]),
  getImageReadiness: vi.fn().mockResolvedValue({ state: "unavailable" }),
}));

vi.mock("@/shared/api/thread", () => ({
  createChatWorkspace: vi.fn(),
  listChatWorkspaces: vi.fn(),
  deleteChatWorkspace: vi.fn(),
  updateThread: vi.fn(),
  approveAgentRun: vi.fn(),
  rejectAgentRun: vi.fn(),
}));

vi.mock("@/shared/avatars", () => ({
  getBuiltinAvatarPack16Options: () => [{ id: "avatar-a", src: "/fixture-a.png" }],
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
      success: vi.fn(),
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
    draftRole.id = null;
    draftRole.set.mockReset();
    draftRole.list.mockReset().mockResolvedValue([]);
    setDraftStrengthMock.mockReset();
    setDraftApprovalMock.mockReset();
    strengthSettingsMock.mockReset().mockResolvedValue({strength:"medium",effort:{levels:["low","medium","high"],defaultLevel:"medium"}});
    messageErrorMock.mockReset();
    for (const mock of Object.values(persona)) mock.mockReset();
    persona.get.mockResolvedValue({ ...basic, generation: 0 });
    persona.avatar.mockResolvedValue({ mediaType: "image/png", base64: "AAAA" });
    draftWorkspaceState.value = "workspace-1";
    runtimeSelectorState.activeThreadId = null;
    runtimeSelectorState.threads = [];
    runtimeSelectorState.composerActions = [];
    vi.mocked(listChatWorkspaces).mockReset().mockResolvedValue([]);
    vi.mocked(createChatWorkspace).mockReset();
    vi.mocked(updateThread).mockClear();
    runtimeSelectorState.runStatuses = {};
    composerTextState.value = "hello";
  });

  const first = { roleId: "a", revisionId: "a1", name: "Amber", avatarId: "avatar-a" };
  const second = { roleId: "b", revisionId: "b2", name: "Birch", avatarId: null };
  const basic = { roleId: null, revisionId: null, name: null, avatarId: null };

  function setupPersonas() {
    runtimeSelectorState.composerActions = createDesktopComposerActions();
    draftRole.list.mockResolvedValue([first, second].map(({ roleId, ...rest }) => ({
      id: roleId, ...rest, status: "active", summary: "", tags: [],
    })));
    persona.get.mockImplementation(async (id) => id
      ? { ...first, generation: 3 }
      : { ...basic, generation: 8 });
    persona.versions.mockImplementation(async (id) => ({
      versions: (id === "b" ? ["b2", "b1"] : ["a1"]).map(revisionId => ({
        revisionId, status: "active", createdAt: "2026-12-26T00:00:00Z",
      })),
    }));
    persona.version.mockResolvedValue({ content: { name: "Birch Original", avatarId: null } });
    persona.save.mockImplementation(async (_id, generation, value) => ({ ...value, generation: generation + 1 }));
  }

  async function openPersonas(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Composer menu" }));
    await user.click(await screen.findByRole("menuitem", { name: /Switch persona/i }));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByText("Birch");
    return dialog;
  }

  test("a welcome draft selects an exact version independently of the new chat default", async () => {
    setupPersonas();
    const user = userEvent.setup();
    render(<UChatThread />, { wrapper: WorkbenchFixture });
    const dialog = await openPersonas(user);
    await user.click(dialog.getByText("Birch"));
    await user.selectOptions(await dialog.findByLabelText("Content version"), "b1");
    const apply = dialog.getByRole("button", { name: "Use this time" });
    await waitFor(() => assert.equal((apply as HTMLButtonElement).disabled, false));
    await user.click(apply);
    assert.deepEqual(draftRole.set.mock.calls, [["b", { ...second, revisionId: "b1", name: "Birch Original" }]]);
    assert.equal(persona.save.mock.calls.length, 0);
    assert.equal(sendMock.mock.calls.length, 0);
  });

  test("defaults do not rewrite a thread, switching preserves its running reply, prior identity and old messages", async () => {
    setupPersonas();
    const user = userEvent.setup();
    runtimeSelectorState.activeThreadId = "same-thread";
    runtimeSelectorState.runStatuses = { "same-thread": { type: "running" } };
    const historical = { ...second, revisionId: "b1", name: "Original", avatarId: "package:" + "a".repeat(64) };
    const thread = {
      id: "same-thread", title: "Thread", createdAt: "", updatedAt: "",
      metadata: { roleId: "a", imageEnabled: true, agentExecutionStrength: "low" },
      messages: [undefined, historical, first].map((snapshot, index) => ({
        role: "assistant", threadId: "same-thread", id: "answer-" + index,
        parts: [{ type: "text", text: "Answer " + index }], parentId: null,
        status: index === 2 ? "streaming" : "complete", createdAt: "2026-12-26T00:00:00Z",
        metadata: snapshot ? { agent: { runId: "run-" + index, persona: snapshot } } : {},
      })),
    };
    runtimeSelectorState.threads = [thread];
    render(<UChatThread />, { wrapper: WorkbenchFixture });
    const row = (index: number) => within(document.querySelector('[data-uchat-message-id="answer-' + index + '"]') as HTMLElement);
    const defaults = await openPersonas(user);
    await user.click(defaults.getByText("Birch"));
    await user.click(defaults.getByRole("button", { name: "Set as default for new chats" }));
    await waitFor(() => assert.ok(!screen.queryByRole("dialog")));
    assert.deepEqual(persona.save.mock.calls, [[null, 8, second]]);
    assert.equal(persona.upsert.mock.calls.length, 0);

    const dialog = await openPersonas(user);
    await user.click(dialog.getByText("Birch"));
    assert.ok(dialog.getByText("Amber continues this task. Birch will take the next one."));
    await user.click(dialog.getByRole("button", { name: "Use for next task" }));
    await waitFor(() => assert.ok(!screen.queryByRole("dialog")));
    assert.deepEqual(persona.save.mock.calls[1], [thread.id, 3, second]);
    assert.deepEqual(persona.upsert.mock.calls, [[{ ...thread, metadata: { ...thread.metadata, roleId: "b" } }]]);
    assert.ok(screen.getByText("Amber continues this task. Birch will take the next one."));
    assert.equal(row(0).queryByText(/Amber|Birch/), null);
    assert.equal(row(1).getByAltText("Original").getAttribute("src"), "data:image/png;base64,AAAA");
    assert.equal(row(2).getByAltText("Amber").getAttribute("src"), "/fixture-a.png");
    assert.equal(persona.avatar.mock.calls.length, 1);
    assert.equal(sendMock.mock.calls.length, 0);
    assert.equal(refreshThreadMock.mock.calls.length, 0);
    assert.equal(setComposerTextMock.mock.calls.length, 0);
  });

  test("a pending approval keeps its pinned revision when the same persona has a newer version", async () => {
    setupPersonas();
    runtimeSelectorState.activeThreadId = "approval";
    runtimeSelectorState.threads = [{
      id: "approval", title: "Approval", metadata: { roleId: first.roleId },
      messages: [{
        role: "assistant", threadId: "approval", id: "pending", status: "streaming", parts: [],
        metadata: { agent: {
          runtime: "durable", runId: "run", status: "waiting_approval",
          persona: { ...first, revisionId: "a0" },
        } },
      }],
    }];
    render(<UChatThread />, { wrapper: WorkbenchFixture });
    assert.ok(await screen.findByText("Amber keeps the original version for this task. The selected version applies to the next task."));
    assert.equal(persona.save.mock.calls.length, 0);
    assert.equal(refreshThreadMock.mock.calls.length, 0);
  });

  test("a rejected switch reloads the generation, keeps the choice and requires an explicit retry", async () => {
    setupPersonas();
    const user = userEvent.setup();
    runtimeSelectorState.activeThreadId = "conflict";
    runtimeSelectorState.threads = [{ id: "conflict", title: "Thread", messages: [], metadata: { roleId: "a" } }];
    persona.save.mockImplementationOnce(async () => {
      persona.get.mockResolvedValue({ ...first, generation: 5 });
      throw new Error("Conflict");
    });
    render(<UChatThread />, { wrapper: WorkbenchFixture });
    const dialog = await openPersonas(user);
    await user.click(dialog.getByText("Standard voice"));
    const apply = dialog.getByRole("button", { name: "Use in this chat" });
    await user.click(apply);
    await waitFor(() => assert.equal(messageErrorMock.mock.calls.length, 1));
    assert.equal(persona.save.mock.calls.length, 1);
    assert.equal(persona.upsert.mock.calls.length, 0);
    await user.click(apply);
    await waitFor(() => assert.deepEqual(persona.save.mock.calls[1], ["conflict", 5, basic]));
  });

  test("both creation menus update the mounted sidebar and retry only the failed list read", async () => {
    runtimeSelectorState.composerActions = createDesktopComposerActions();
    const user = userEvent.setup();
    const rows: ChatWorkspace[] = [];
    vi.mocked(listChatWorkspaces).mockImplementation(async () => [...rows]);
    vi.mocked(createChatWorkspace).mockImplementation(async ({ name, rootPath }) => {
      const created: ChatWorkspace = {
        id: name, name, rootPath: rootPath ?? null, isDefault: false, status: "active",
        createdAt: "2026-12-26T00:00:00Z", updatedAt: "2026-12-26T00:00:00Z",
      };
      rows.unshift(created);
      return created;
    });
    const createLabel = i18n.t("chat.sidebar.workspaceCreate");
    const save = async (name: string) => {
      const dialog = within(await screen.findByRole("dialog"));
      const input = dialog.getByPlaceholderText(i18n.t("chat.sidebar.workspaceNamePlaceholder"));
      assert.equal((input as HTMLInputElement).value, "");
      await user.type(input, name);
      await user.type(dialog.getByPlaceholderText(i18n.t("chat.sidebar.workspaceRootPathPlaceholder")), "D:/" + name);
      await user.click(dialog.getByRole("button", { name: createLabel }));
      await waitFor(() => assert.ok(!screen.queryByRole("dialog")));
    };

    render(<><UChatThreadListSidebar /><UChatThread /></>, { wrapper: WorkbenchFixture });
    await user.click(screen.getByRole("button", { name: createLabel }));
    await save("FromSidebar");
    const originalRow = await screen.findByText("FromSidebar");

    await user.click(screen.getByRole("button", { name: "Composer menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Workspace" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^Create workspace$/i }));
    vi.mocked(listChatWorkspaces).mockRejectedValueOnce(new Error("offline"));
    await save("FromComposer");
    await screen.findByText("FromComposer");
    assert.equal(screen.getByText("FromSidebar"), originalRow);
    const alert = await screen.findByRole("alert");
    assert.ok(alert.textContent?.includes(i18n.t("chat.sidebar.workspaceLoadFailed")));
    await user.click(within(alert).getByRole("button", { name: i18n.t("common.actions.refresh") }));
    await waitFor(() => assert.ok(!screen.queryByRole("alert")));
    assert.equal(screen.getAllByText("FromComposer").length, 1);
    assert.equal(vi.mocked(createChatWorkspace).mock.calls.length, 2);
    assert.equal(vi.mocked(listChatWorkspaces).mock.calls.length, 4);
    assert.equal(vi.mocked(updateThread).mock.calls.length, 0);
    assert.equal(setDraftWorkspaceIdMock.mock.calls.length, 0);
  });

  test("only visible workspaces take threads out of history and both lists keep newest first", async () => {
    const workspace = (name: string, isDefault = false): ChatWorkspace => ({
      id: name, name, rootPath: null, isDefault, status: "active",
      createdAt: "2026-12-26T00:00:00Z", updatedAt: "2026-12-26T00:00:00Z",
    });
    vi.mocked(listChatWorkspaces).mockResolvedValue([
      workspace("Project"), workspace("Mira BASE"), workspace("Default Workspace"), workspace("System", true),
    ]);
    const thread = (title: string, workspaceId: string | null, day: number) => ({
      id: title, title, workspaceId, updatedAt: "2026-12-" + day + "T00:00:00Z",
    });
    runtimeSelectorState.threads = [
      thread("Old", "Project", 11), thread("Free", null, 12), thread("Hidden", "System", 15),
      thread("New", "Project", 14), thread("Legacy", "Mira BASE", 13), thread("Lost", "gone", 16),
    ];
    render(<UChatThreadListSidebar />, { wrapper: WorkbenchFixture });
    await screen.findByText("Project");
    for (const name of ["System", "Default Workspace", "Mira BASE"]) {
      assert.ok(!screen.queryByText(name));
    }
    assert.deepEqual(
      screen.getAllByText(/^(Old|Free|Hidden|New|Legacy|Lost)$/).map((node) => node.textContent),
      ["New", "Old", "Lost", "Hidden", "Legacy", "Free"],
    );
  });

  test("clears a retired welcome selection only after an authoritative list response", async () => {
    draftRole.id = "retired";
    draftRole.list.mockRejectedValueOnce(new Error("unavailable"));
    const first = render(<UChatThread />, { wrapper: WorkbenchFixture });
    await waitFor(() => assert.equal(messageErrorMock.mock.calls.length, 1));
    assert.equal(draftRole.set.mock.calls.length, 0);
    first.unmount();
    render(<UChatThread />, { wrapper: WorkbenchFixture });
    await waitFor(() => assert.deepEqual(draftRole.set.mock.calls, [[null]]));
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
    assert.equal(sendMock.mock.calls[0]?.[0], undefined);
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

  test("image input has its own tooltip outside the model name", async () => {
    picker.vision = true;
    try {
      await act(async () => { render(<UChatThread />, { wrapper: WorkbenchFixture }); });
      const trigger = screen.getByRole("button", { name: "Default main model · gpt-test · Supports image input · Medium" });
      assert.ok(trigger.querySelector('[title="Supports image input"] svg.lucide-eye'));
      assert.equal(trigger.textContent, "gpt-testMedium");
    } finally {
      picker.vision = false;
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
    runtimeSelectorState.threads=[{id:"approval-thread",title:"Approval",createdAt:"2026-01-01",updatedAt:"2026-01-01",metadata:{agentExecutionStrength:"low",toolApprovalThreshold:"off"},messages:[]}];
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
    runtimeSelectorState.threads=[{id:"strength-thread",title:"Strength",workspaceId:null,createdAt:"2026-01-01",updatedAt:"2026-01-01",metadata:{agentExecutionStrength:"low",roleId:"old-role"},messages:[]}];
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
    runtimeSelectorState.threads=[{id:"strength-thread",title:"Strength",workspaceId:null,createdAt:"2026-01-01",updatedAt:"2026-01-01",metadata:{agentExecutionStrength:"low"},messages:[]}];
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
    assert.equal(sendMock.mock.calls[0]?.[0], undefined);
  });

  test("running thread passes agent status to view", async () => {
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
        metadata: {},
        messages: [],
      },
    ];

    await act(async () => {
      render(<UChatThread />, { wrapper: WorkbenchFixture });
    });

    assert.equal(screen.queryByRole("button", { name: /Compatibility Chat|Return to Agent/ }), null);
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
