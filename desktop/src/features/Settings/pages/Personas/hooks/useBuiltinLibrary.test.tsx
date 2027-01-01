// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { get, post } from "@/shared/lib/request";
import type { RoleSummary } from "@/shared/api/roles";
import { prepareBuiltin, useBuiltinLibrary } from "./useBuiltinLibrary";

vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), post: vi.fn() }));

const item = {
  name: "Editor", packageId: "example.editor", identity: "Review",
  archiveBase64: btoa("synthetic archive"),
  prompt: { description: "Review", persona: "Editor", style: "", constraints: "", exampleDialogues: "", worldview: "", scenario: "" },
};
const installed = { personaId: "local", revisionId: "published" };
const local: RoleSummary = {
  name: item.name, prompt: item.prompt, id: installed.personaId, revisionId: installed.revisionId,
  status: "active", generation: 1, createdAt: "", updatedAt: "", tags: [], llmProfile: {}, avatarId: null, summary: "",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(get).mockResolvedValue([item]);
});

it("browses separately from same-name personas without writing or requesting a preview", async () => {
  const { result } = renderHook(() => useBuiltinLibrary([local], "builtin:example.editor", false));
  await waitFor(() => expect(result.current.builtin).toEqual(item));
  expect(result.current.personal).toEqual([local]);
  expect(post).not.toHaveBeenCalled();
});

it("shows the same official row for an existing revision and preserves separate personal edits", async () => {
  vi.mocked(get).mockResolvedValue([{ ...item, installed }]);
  const { result, rerender } = renderHook(role => useBuiltinLibrary([role], role.id, false), { initialProps: local });
  await waitFor(() => expect(result.current.personal).toEqual([]));
  expect(result.current.resolve(result.current.selectedId)).toBe(local.id);
  await act(async () => { rerender({ ...local, revisionId: "new" }); });
  expect(result.current.personal).toHaveLength(1);
  expect(result.current.selectedId).toBe(local.id);
  expect(post).not.toHaveBeenCalled();
});

it("uses exactly the bundled bytes and the fresh consent receipt on first use", async () => {
  const target = { kind: "install" };
  vi.mocked(post).mockResolvedValueOnce({ target, previewId: "receipt", package: { sha256: "digest" } })
    .mockResolvedValueOnce(installed);
  await expect(prepareBuiltin(item)).resolves.toMatchObject({ roleId: local.id, revisionId: local.revisionId });
  expect(vi.mocked(post).mock.calls).toEqual([
    ["/roles/packages/preview", { archiveBase64: item.archiveBase64, target }],
    ["/roles/packages/confirm", { archiveBase64: item.archiveBase64, target, previewId: "receipt", sha256: "digest", confirmed: true }],
  ]);
});

it("rechecks other windows before applying and refuses changed content", async () => {
  vi.mocked(get).mockResolvedValueOnce([{ ...item, installed }])
    .mockResolvedValueOnce([{ ...item, prompt: { ...item.prompt, persona: "different" } }]);
  await expect(prepareBuiltin(item)).resolves.toMatchObject({ roleId: local.id });
  await expect(prepareBuiltin(item)).rejects.toThrow("Bundled persona changed");
  expect(post).not.toHaveBeenCalled();
});

it.each([
  { draft: { name: "Unpublished" }, versions: [{}] },
  { draft: null, versions: [{}, {}] },
])("keeps personal work accessible separately from the read-only package", async history => {
  const role = { ...local, generation: 2 };
  vi.mocked(get).mockResolvedValueOnce([{ ...item, installed }])
    .mockResolvedValueOnce(history);
  const { result, rerender } = renderHook(id => useBuiltinLibrary([role], id, false),
    { initialProps: "builtin:example.editor" });
  await waitFor(() => expect(result.current.builtin?.name).toBe(item.name));
  expect(result.current.resolve(result.current.selectedId)).toBe(role.id);
  expect(result.current.personal).toEqual([role]);
  rerender(role.id);
  expect(result.current.selectedId).toBe(role.id);
  expect(result.current.builtin).toBeUndefined();
  expect(post).not.toHaveBeenCalled();
});
