// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import "../i18n";
import { Modal } from "@/shared/ui/Modal";
import { useRoles } from "./useRoles";

const loadPreferences = vi.hoisted(() => vi.fn());
const removeRole = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/rolePreferences", () => ({ getRolePreferences: loadPreferences }));
vi.mock("@/shared/api/roleLifecycle", () => ({ uninstallRole: removeRole }));
const listRolesMock = vi.fn();
const updateRoleMock = vi.fn();
const messageSuccessMock = vi.fn();
const messageErrorMock = vi.fn();

vi.mock("@/shared/api/roles", () => ({
  createRole: vi.fn(),
  deleteRole: vi.fn(),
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

vi.mock("@/shared/ui/Modal", () => ({
  Modal: {
    show: vi.fn(), close: vi.fn(),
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
  loadPreferences.mockReset().mockResolvedValue({ personaId: baseRole.id, revision: 0 });
  removeRole.mockReset();
  listRolesMock.mockReset();
  updateRoleMock.mockReset();
  messageSuccessMock.mockReset();
  messageErrorMock.mockReset();
  listRolesMock.mockResolvedValue([baseRole]);
});

test("deleting a role combines the role prompt with the global cancel label", async () => {
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.selectedRole));
  result.current.handleDelete();
  const dialog = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
  assert.equal(dialog?.title, "Delete Role");
  render(<>{dialog?.content}</>);
  await screen.findByRole("button", { name: "Delete" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  assert.equal(removeRole.mock.calls.length, 0);
});

test.each(["keep", "clear"])("deleting with %s requires an explicit choice and leaves a failed request editable", async choice => {
  loadPreferences.mockResolvedValue({ personaId: baseRole.id, revision: 3, address: { mode: "none" } });
  removeRole.mockRejectedValueOnce(new Error("conflict")).mockResolvedValueOnce({});
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.selectedRole));
  result.current.handleDelete();
  render(<>{vi.mocked(Modal.show).mock.calls.at(-1)?.[0].content}</>);
  const action = await screen.findByRole("button", { name: "Delete and " + choice + " preferences" });
  fireEvent.click(action);
  await screen.findByRole("alert");
  assert.equal(result.current.roles.length, 1);
  assert.equal(messageSuccessMock.mock.calls.length, 0);
  assert.deepEqual(removeRole.mock.calls[0], [baseRole.id, 4, 3, choice]);
  fireEvent.click(action);
  await waitFor(() => assert.equal(result.current.roles.length, 0));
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
    assert.equal(result.current.isLoading, false);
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

test("a stale save keeps user edits and never silently retries", async () => {
  updateRoleMock.mockRejectedValue(new Error("Reload before saving"));
  const { result } = renderHook(() => useRoles());
  await waitFor(() => assert.ok(result.current.selectedRole));
  act(() => result.current.setDraftName("Unsaved name"));
  act(() => result.current.handleSave());
  await waitFor(() => assert.deepEqual(messageErrorMock.mock.calls[0], ["Reload before saving"]));
  assert.equal(updateRoleMock.mock.calls.length, 1);
  assert.equal(updateRoleMock.mock.calls[0][1].expectedGeneration, 4);
  assert.equal(result.current.draftName, "Unsaved name");
  assert.equal(result.current.selectedRole?.name, baseRole.name);
});
