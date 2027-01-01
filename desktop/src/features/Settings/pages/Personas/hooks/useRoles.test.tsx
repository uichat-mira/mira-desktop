// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import "../i18n";
import { Modal, ModalProvider } from "@/shared/ui/Modal";
import { useRoles } from "./useRoles";
import { createRole, getRoleById } from "@/shared/api/roles";
import { listBuiltinPersonas } from "@/shared/api/rolePackages";
import RoleLlmProfileDrawer from "../components/RoleLlmProfileDrawer";
import { showRoleRemoval } from "../components/RoleRemovalDialog";
const loadHistory = vi.hoisted(() => vi.fn());
const loadActivation = vi.hoisted(() => vi.fn());
const saveDraft = vi.hoisted(() => vi.fn());
const publish = vi.hoisted(() => vi.fn());
const restore = vi.hoisted(() => vi.fn());
const clone = vi.hoisted(() => vi.fn());

const loadPreferences = vi.hoisted(() => vi.fn());
const removeRole = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/rolePreferences", () => ({ getRolePreferences: loadPreferences }));
vi.mock("@/shared/api/roleLifecycle", () => ({ uninstallRole: removeRole, getRoleActivation: loadActivation }));
const listRolesMock = vi.fn();
const updateRoleMock = vi.fn();
const messageSuccessMock = vi.fn();
const messageErrorMock = vi.fn();

vi.mock("@/shared/api/rolePackages", () => ({ listBuiltinPersonas: vi.fn() }));
vi.mock("@/shared/api/roles", () => ({
  createRole: vi.fn(), getRoleById: vi.fn(),
  getRoleVersions: loadHistory, saveRoleDraft: saveDraft, publishRoleDraft: publish, rollbackRole: restore, cloneRole: clone,
  listRoles: (...args: unknown[]) => listRolesMock(...args),
  updateRole: (...args: unknown[]) => updateRoleMock(...args),
}));

vi.mock("@/shared/ui/Message", () => ({
  message: {
    success: (...args: unknown[]) => messageSuccessMock(...args),
    error: (...args: unknown[]) => messageErrorMock(...args),
    info: vi.fn(),
  },
}));

const baseRole = {
  id: "role-1",
  revisionId: "rev1",
  generation: 4,
  name: "Formal Reviewer",
  summary: "Persisted summary",
  avatarId: null,
  status: "active" as const,
  tags: ["review"],
  prompt: {
    description: "Persisted description",
    worldview: "Persisted worldview",
    persona: "Persisted persona",
    scenario: "Persisted scenario",
    exampleDialogues: "",
    style: "",
    constraints: "",
  },
  llmProfile: {
    temperature: 0.4,
  },
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

beforeAll(async () => {
  await i18n.changeLanguage("en-US");
});

afterAll(async () => {
  await i18n.changeLanguage("zh-CN");
});

beforeEach(() => {
  vi.mocked(listBuiltinPersonas).mockReset().mockResolvedValue([]);
  loadPreferences.mockReset().mockResolvedValue({ personaId: baseRole.id, revision: 0 });
  removeRole.mockReset();
  listRolesMock.mockReset();
  updateRoleMock.mockReset();
  messageSuccessMock.mockReset();
  messageErrorMock.mockReset();
  listRolesMock.mockResolvedValue([baseRole]);
  loadHistory.mockReset().mockResolvedValue({ personaId: baseRole.id, generation: 4, currentRevisionId: "rev1", draft: null, versions: [] });
  loadActivation.mockReset().mockResolvedValue({ enabled: true, generation: 4 });
  saveDraft.mockReset();
  publish.mockReset();
  restore.mockReset();
  clone.mockReset();
  vi.spyOn(Modal, "confirm").mockReturnValue("confirm");
});

afterEach(() => { vi.restoreAllMocks(); });

function openRemoval() {
  const removed = vi.fn();
  render(<ModalProvider><div /></ModalProvider>);
  act(() => showRoleRemoval(baseRole, removed, i18n.t("roles:deleteModal.title")));
  const dialog = screen.getByRole("dialog", { name: "Delete Role" });
  return { dialog, removed };
}

test("deleting a role combines the role prompt with the global cancel label", async () => {
  openRemoval();
  await screen.findByRole("button", { name: "Delete" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(removeRole.mock.calls.length, 0);
});

test.each(["Escape", "close button"])("pending uninstall blocks %s until failure, then allows dismissal", async method => {
  let fail!: (error: Error) => void;
  removeRole.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  const { dialog, removed } = openRemoval();
  const action = await within(dialog).findByRole("button", { name: "Delete" });
  const close = within(dialog).getByRole("button", { name: i18n.t("ui.modal.closeAria") });
  const dismiss = () => method === "Escape"
    ? fireEvent.keyDown(window, { key: "Escape" })
    : fireEvent.click(close);

  fireEvent.click(action);
  assert.equal(removeRole.mock.calls.length, 1);
  dismiss();
  assert.equal(dialog.isConnected, true);
  assert.equal(close.hasAttribute("disabled"), true);

  fail(new Error("conflict"));
  const alert = await within(dialog).findByRole("alert");
  assert.equal(alert.textContent, i18n.t("roles:deleteModal.failed"));
  assert.equal(removed.mock.calls.length, 0);
  assert.equal(close.hasAttribute("disabled"), false);
  dismiss();
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(removeRole.mock.calls.length, 1);
});

test.each(["keep", "clear"])("deleting with %s requires an explicit choice and leaves a failed request editable", async choice => {
  loadPreferences.mockResolvedValue({ personaId: baseRole.id, revision: 3, address: { mode: "none" } });
  removeRole.mockRejectedValueOnce(new Error("conflict")).mockResolvedValueOnce({});
  const { removed } = openRemoval();
  const action = await screen.findByRole("button", { name: "Delete and " + choice + " preferences" });
  fireEvent.click(action);
  await screen.findByRole("alert");
  assert.equal(removed.mock.calls.length, 0);
  assert.equal(messageSuccessMock.mock.calls.length, 0);
  assert.deepEqual(removeRole.mock.calls[0], [baseRole.id, 4, 3, choice]);
  fireEvent.click(action);
  await waitFor(() => assert.equal(removed.mock.calls.length, 1));
  assert.equal(screen.queryByRole("dialog"), null);
});

test("useRoles persists llm profile from the drawer without sending unrelated form drafts", async () => {
  updateRoleMock.mockResolvedValue({
    ...baseRole,
    llmProfile: {
      temperature: 0.8,
      maxTokens: 512,
    },
  });

  const { result } = renderHook(() => useRoles());

  await waitFor(() => {
    assert.ok(result.current.history);
  });

  act(() => {
    result.current.setDraftName("Unsaved draft name");
    result.current.patchDraftLlmProfile("temperature", "0.8");
    result.current.patchDraftLlmProfile("maxTokens", "512");
  });

  act(() => {
    result.current.handleSaveLlmProfile();
  });

  await waitFor(() => {
    assert.equal(updateRoleMock.mock.calls.length, 1);
  });

  assert.deepEqual(updateRoleMock.mock.calls[0], [
    "role-1",
    {
      expectedGeneration: 4,
      llmProfile: {
        temperature: 0.8,
        maxTokens: 512,
      },
    },
  ]);

  await waitFor(() => {
    assert.deepEqual(result.current.draftLlmProfile, {
      temperature: 0.8,
      maxTokens: 512,
    });
  });

  assert.equal(result.current.draftName, "Unsaved draft name");
  assert.deepEqual(messageSuccessMock.mock.calls[0], [
    "Role model parameters saved",
  ]);
});

test("clearing a saved output cap requests deletion, and reopening shows inheritance", async () => {
  listRolesMock.mockResolvedValue([{ ...baseRole, llmProfile: { ...baseRole.llmProfile, maxTokens: 512 } }]);
  updateRoleMock.mockResolvedValue(baseRole);
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  act(() => result.current.openLlmProfileDrawer());
  act(() => result.current.patchDraftLlmProfile("maxTokens", ""));
  act(() => result.current.handleSaveLlmProfile());
  await waitFor(() => assert.equal(result.current.isLlmProfileDrawerOpen, false));
  assert.deepEqual(updateRoleMock.mock.calls[0], [baseRole.id, {
    expectedGeneration: 4, llmProfile: { ...baseRole.llmProfile, maxTokens: null },
  }]);
  act(() => result.current.openLlmProfileDrawer());
  assert.deepEqual(result.current.draftLlmProfile, baseRole.llmProfile);
  act(() => result.current.patchDraftLlmProfile("temperature", "0.9"));
  act(() => result.current.handleSaveLlmProfile());
  await waitFor(() => assert.equal(result.current.isLlmProfileDrawerOpen, false));
  assert.deepEqual(updateRoleMock.mock.calls[1][1].llmProfile, { temperature: 0.9 });
});

test("invalid output text stays editable, never clears a saved limit, and reset restores it", async () => {
  const original = { ...baseRole, llmProfile: { ...baseRole.llmProfile, maxTokens: 512 } };
  listRolesMock.mockResolvedValue([original]);
  updateRoleMock.mockResolvedValue(baseRole);
  function Editor() {
    const roles = useRoles();
    return <>
      <button disabled={!roles.history} onClick={roles.openLlmProfileDrawer}>Open</button>
      <RoleLlmProfileDrawer open={roles.isLlmProfileDrawerOpen} profile={roles.draftLlmProfile}
        outputField={roles.outputField} saving={roles.busy} onClose={roles.closeLlmProfileDrawer}
        onChange={roles.patchDraftLlmProfile} onReset={roles.resetDraftLlmProfile} onSave={roles.handleSaveLlmProfile} />
    </>;
  }
  render(<Editor />);
  const open = screen.getByRole("button", { name: "Open" });
  await waitFor(() => assert.equal(open.hasAttribute("disabled"), false));
  fireEvent.click(open);
  const input = screen.getByLabelText<HTMLInputElement>("Max Output");
  const save = screen.getByRole("button", { name: "Save" });
  assert.equal(input.value, "512");
  assert.ok(screen.getByText(/inherit the selected chat model/));
  for (const value of ["0", "-3", "0.1", "1e3", "  ", "ABC", "9007199254740992"]) {
    fireEvent.change(input, { target: { value } });
    assert.equal(input.value, value);
    assert.equal(input.getAttribute("aria-invalid"), "true");
    assert.ok(save.hasAttribute("disabled"));
    fireEvent.click(save);
  }
  assert.equal(updateRoleMock.mock.calls.length, 0);
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  assert.equal(input.value, "512");
  assert.equal(input.getAttribute("aria-invalid"), "false");
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.click(save);
  await waitFor(() => assert.equal(updateRoleMock.mock.calls.length, 1));
  assert.equal(updateRoleMock.mock.calls[0][1].llmProfile.maxTokens, null);
  await waitFor(() => assert.ok(!screen.queryByLabelText("Max Output")));
  fireEvent.click(open);
  assert.equal(screen.getByLabelText<HTMLInputElement>("Max Output").value, "");
});

test("a stale save keeps user edits and never silently retries", async () => {
  saveDraft.mockRejectedValue(new Error("Reload before saving"));
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  act(() => result.current.setDraftName("Unsaved name"));
  act(() => result.current.handleSave());
  await waitFor(() => assert.deepEqual(messageErrorMock.mock.calls[0], ["Reload before saving"]));
  assert.equal(saveDraft.mock.calls.length, 1);
  assert.equal(publish.mock.calls.length, 0);
  assert.equal(saveDraft.mock.calls[0][1], 4);
  assert.equal(result.current.draftName, "Unsaved name");
  assert.equal(result.current.selectedRole?.name, baseRole.name);
});

test("publishes only the chosen edit with the generation returned by saving a draft", async () => {
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  saveDraft.mockResolvedValue({ ...baseRole, generation: 5 });
  publish.mockResolvedValue({ ...baseRole, generation: 6, revisionId: "rev2", name: "Second" });
  loadHistory.mockResolvedValue({ personaId: baseRole.id, currentRevisionId: "rev2", generation: 6, versions: [] });
  loadActivation.mockResolvedValue({ enabled: true, generation: 6 });
  act(() => result.current.setDraftName("Second"));
  act(() => result.current.handleSave());
  await waitFor(() => assert.equal(result.current.history?.currentRevisionId, "rev2"));
  assert.deepEqual(saveDraft.mock.calls[0], ["role-1", 4, {
    name: "Second", summary: baseRole.summary, tags: baseRole.tags, avatarId: null, prompt: baseRole.prompt,
  }]);
  assert.deepEqual(publish.mock.calls, [["role-1", 5]]);
  assert.equal(result.current.isEdited, false);
  assert.equal(updateRoleMock.mock.calls.length, 0);
});

test("an imported draft remains unpublished until explicitly confirmed", async () => {
  listRolesMock.mockResolvedValue([{ ...baseRole, status: "draft" }]);
  loadHistory.mockResolvedValue({ personaId: baseRole.id, currentRevisionId: null, generation: 4, versions: [], draft: {
    name: "SOUL", prompt: baseRole.prompt, tags: [], summary: "", avatarId: null,
  } });
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.equal(result.current.draftName, "SOUL"));
  act(() => result.current.handleSave());
  const dialog = vi.mocked(Modal.confirm).mock.calls.at(-1)?.[0];
  assert.match(dialog!.description, /memory and tools/);
  assert.equal(saveDraft.mock.calls.length, 0);
  assert.equal(publish.mock.calls.length, 0);
  publish.mockResolvedValue(baseRole);
  await act(async () => { await dialog!.onConfirm(); });
  assert.deepEqual(publish.mock.calls, [["role-1", 4]]);
});

test("keeps a draft when publishing fails and reloads the saved generation", async () => {
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  saveDraft.mockResolvedValue({ ...baseRole, generation: 5 });
  publish.mockRejectedValue(new Error("conflict"));
  loadHistory.mockResolvedValue({ personaId: baseRole.id, currentRevisionId: "rev1", generation: 5, versions: [], draft: {
    name: "My edits", prompt: baseRole.prompt, tags: baseRole.tags, summary: baseRole.summary, avatarId: null,
  } });
  loadActivation.mockResolvedValue({ enabled: true, generation: 5 });
  act(() => result.current.setDraftName("My edits"));
  act(() => result.current.handleSave());
  await waitFor(() => assert.equal(result.current.history?.generation, 5));
  assert.equal(result.current.draftName, "My edits");
  assert.equal(result.current.selectedRole?.revisionId, "rev1");
  assert.equal(result.current.failure, "save");
  assert.equal(publish.mock.calls.length, 1);
});

test("inline and expanded edits keep verbatim text, preserve the preview and guard the draft on selection", async () => {
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  const text = "  第一行\n\n    indented line  \n";
  act(() => result.current.startPreview());
  act(() => result.current.setDraftField("persona", text));
  assert.equal(result.current.snapshot?.prompt.persona, baseRole.prompt.persona);
  assert.equal(result.current.previewChanged, true);
  act(() => result.current.openFieldDrawer("persona"));
  assert.equal(result.current.fieldEditorValue, text);
  act(() => result.current.handleSaveField());
  act(() => result.current.setDraftField("exampleDialogues", text));
  const prompt = { ...baseRole.prompt, persona: text, exampleDialogues: text };
  assert.deepEqual(result.current.draft?.prompt, prompt);
  act(() => result.current.setSelectedRoleId("another"));
  assert.equal(vi.mocked(Modal.confirm).mock.calls.length, 1);
  assert.equal(result.current.selectedRoleId, baseRole.id);
  assert.equal(saveDraft.mock.calls.length, 0);
  saveDraft.mockResolvedValue({ ...baseRole, generation: 5 });
  loadActivation.mockResolvedValue({ enabled: true, generation: 5 });
  loadHistory.mockResolvedValue({ personaId: baseRole.id, generation: 5, currentRevisionId: "rev1",
    draft: { ...baseRole, prompt }, versions: [] });
  act(() => result.current.saveDraft());
  await waitFor(() => assert.equal(result.current.history?.generation, 5));
  assert.deepEqual(saveDraft.mock.calls[0][2].prompt, prompt);
  assert.equal(publish.mock.calls.length, 0);
});

test("a draft snapshot survives saving, resetting and refocusing until explicitly replaced or closed", async () => {
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  act(() => result.current.setDraftField("persona", "first draft"));
  act(() => result.current.startPreview());
  const original = result.current.snapshot!;
  assert.equal(original.revisionId, undefined);
  assert.equal(original.prompt.persona, "first draft");
  assert.equal(result.current.previewChanged, false);
  act(() => result.current.setDraftField("persona", "second draft"));
  const next = result.current.draft!;
  saveDraft.mockResolvedValue({ ...baseRole, generation: 5 });
  loadActivation.mockResolvedValue({ enabled: true, generation: 5 });
  loadHistory.mockResolvedValue({ personaId: baseRole.id, generation: 5,
    currentRevisionId: "rev1", draft: next, versions: [] });
  act(() => result.current.saveDraft());
  await waitFor(() => assert.equal(result.current.history?.generation, 5));
  assert.equal(result.current.snapshot, original);
  assert.equal(result.current.previewChanged, true);
  act(() => result.current.startPreview());
  assert.equal(result.current.snapshot?.prompt.persona, "second draft");
  assert.notEqual(result.current.snapshot?.sequence, original.sequence);
  act(() => result.current.setDraftField("style", "changed"));
  act(() => result.current.resetDraft());
  assert.equal(result.current.previewChanged, false);
  assert.equal(result.current.snapshot?.prompt.persona, "second draft");
  act(() => result.current.closePreview());
  assert.equal(result.current.snapshot, undefined);
});

test("version previews retain their identity, and switching personas drops them", async () => {
  loadHistory.mockResolvedValue({ personaId: baseRole.id, generation: 4, currentRevisionId: "rev1",
    versions: ["rev1", "old"].map(revisionId => ({ revisionId, status: "active" })) });
  listRolesMock.mockResolvedValue([baseRole, { ...baseRole, id: "other" }]);
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  act(() => result.current.startPreview(baseRole, "old"));
  assert.equal(result.current.snapshot?.version, "v1");
  assert.equal(result.current.previewChanged, true);
  act(() => result.current.startPreview());
  assert.equal(result.current.snapshot?.version, "v2");
  assert.equal(result.current.snapshot?.revisionId, "rev1");
  act(() => result.current.setSelectedRoleId("other"));
  assert.equal(result.current.snapshot, undefined);
  await waitFor(() => assert.equal(result.current.selectedRoleId, "other"));
});

test("placing a builtin keeps the selected original and an unbound trial until an explicit restart", async () => {
  const item = { packageId: "example", name: baseRole.name, prompt: baseRole.prompt,
    identity: baseRole.summary, archiveBase64: "" };
  const selected = "builtin:example";
  listRolesMock.mockResolvedValue([]);
  vi.mocked(listBuiltinPersonas).mockResolvedValue([item]);
  const role = { ...baseRole, generation: 1 };
  vi.mocked(getRoleById).mockReset().mockResolvedValue(role);
  loadHistory.mockResolvedValue({ personaId: role.id, generation: 1, currentRevisionId: role.revisionId,
    draft: null, versions: [] });
  loadActivation.mockResolvedValue({ enabled: true, generation: 1 });
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.equal(result.current.library.selectedId, selected));
  act(() => result.current.startPreview(role));
  const original = result.current.snapshot;
  assert.equal(original?.enabled, false);
  vi.mocked(listBuiltinPersonas).mockResolvedValue([{ ...item, installed: {
    personaId: role.id, revisionId: role.revisionId,
  } }]);
  await act(async () => result.current.attachBuiltin(item.packageId, role.id, role.revisionId));
  await waitFor(() => assert.equal(result.current.enabled, true));
  assert.equal(result.current.library.selectedId, selected);
  assert.equal(result.current.library.builtin?.name, item.name);
  assert.deepEqual(result.current.library.personal, []);
  assert.equal(result.current.snapshot, original);
  await act(async () => result.current.attachBuiltin(item.packageId, role.id, role.revisionId));
  assert.equal(result.current.snapshot, original);
  assert.equal(vi.mocked(getRoleById).mock.calls.length, 1);
  assert.equal(listRolesMock.mock.calls.length, 1);
  act(() => result.current.openPreferences());
  assert.equal(result.current.editingPreferences, true);
  act(() => result.current.startPreview(role));
  assert.equal(result.current.snapshot?.enabled, true);
  assert.equal(result.current.snapshot?.revisionId, role.revisionId);
});

test("copying an official persona creates a separately named unpublished draft", async () => {
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.history));
  const { name, summary, prompt } = baseRole;
  const copied = { ...baseRole, name: name + " · My copy", id: "copy", status: "draft" as const };
  vi.mocked(createRole).mockReset().mockResolvedValue(copied);
  loadHistory.mockResolvedValue({ personaId: copied.id, generation: copied.generation,
    currentRevisionId: null, draft: copied, versions: [] });
  act(() => result.current.copyBuiltin({ name, summary, prompt, tags: [], avatarId: null }));
  await waitFor(() => assert.equal(result.current.history?.personaId, copied.id));
  assert.deepEqual(vi.mocked(createRole).mock.calls[0][0], {
    name: copied.name, summary, prompt, tags: [], avatarId: null, status: "draft",
  });
  assert.equal(result.current.library.selectedId, copied.id);
  assert.equal(publish.mock.calls.length, 0);
});
