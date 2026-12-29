// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { del, get, patch, post } from "@/shared/lib/request";
import { ModalProvider } from "@/shared/ui/Modal";
import type { RoleHistory, RoleSummary } from "@/shared/api/roles";
import "../i18n";
import RoleTransfer, { type TransferProps } from "./RoleTransfer";

vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn(), del: vi.fn() }));

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({ colorTheme: "warm-neutral" }),
}));

const role: RoleSummary = {
  id: "owner", name: "Old", summary: "", avatarId: null, status: "active", tags: [],
  prompt: { description: "", persona: "Original", style: "", exampleDialogues: "", constraints: "", worldview: "", scenario: "" },
  llmProfile: { temperature: 0.2 }, generation: 7, createdAt: "", updatedAt: "", revisionId: "old",
};
const source = { packageId: "local.review", version: "1.0.0", sha256: "old" };
const history: RoleHistory = {
  generation: 7, personaId: role.id, draft: null, currentRevisionId: role.revisionId,
  versions: [{ revisionId: role.revisionId, createdAt: "", status: "active", source }],
};
const pkg = {
  manifest: { packageId: source.packageId, version: "2.0.0", name: "New", files: { soul: "SOUL.md" }, author: "Test" },
  sha256: "abc", entries: [{ path: "SOUL.md", bytes: 15, sha256: "file" }], soul: "New instructions",
};
const preview = {
  package: pkg, previewId: "first", target: { kind: "install" }, changes: [{ path: "SOUL.md", change: "added" }],
};
const changed = vi.fn();
const close = vi.fn();
const show = (mode: TransferProps["mode"], overrides: Partial<TransferProps> = {}) =>
  render(<ModalProvider><RoleTransfer mode={mode} role={role} history={history} onChanged={changed} onClose={close} {...overrides} /></ModalProvider>);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
function choose(name = "test.mira-persona") {
  fireEvent.change(screen.getByLabelText("Choose file", { selector: "input" }), {
    target: { files: [new File(["sample"], name)] },
  });
}

beforeAll(async () => { await i18n.changeLanguage("en-US"); });
afterAll(async () => { await i18n.changeLanguage("zh-CN"); });
beforeEach(() => { vi.resetAllMocks(); vi.mocked(get).mockResolvedValue([]); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

test("previews external settings and tests only the imported prompt, without local preferences or enabling it", async () => {
  vi.mocked(get).mockResolvedValueOnce([]).mockResolvedValue({ modelId: "test-model", effort: "low" });
  vi.mocked(post).mockResolvedValueOnce(preview).mockResolvedValueOnce({
    text: "Model response", usage: { totalTokens: 40 }, modelId: "test-model", effort: "low",
    coverage: {
      budgetTokens: 1200, estimatedTokens: 230,
      fields: {
        name: { status: "full" }, persona: { status: "full" },
        ...Object.fromEntries(["instructions", "preferences", "description", "style", "constraints",
          "worldview", "scenario", "exampleDialogues"].map(key => [key, { status: "omitted", reason: "empty" }])),
      },
    },
  });
  show("import");
  choose();
  await screen.findByText("New instructions");
  expect(screen.getByText(/Unverified/)).toBeTruthy();
  expect(screen.getByText(/existing permissions/)).toBeTruthy();
  click("Try chat");
  await screen.findByText(/test-model/);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("Test question"), { target: { value: "Test" } });
  click("Send");
  await screen.findByText("Model response");
  expect(post).toHaveBeenLastCalledWith("/roles/preview/chat", {
    name: "New", prompt: { ...role.prompt, persona: pkg.soul }, question: "Test",
  }, expect.anything());
  click("Close preview");
  click("Cancel");
  expect(changed).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(2);
});

test("starts an imported conversation only on send and closes it without ever sending local preferences", async () => {
  const session = { id: "trial", revision: 0, turns: 0 };
  const draft = { name: "New", prompt: { ...role.prompt, persona: pkg.soul } };
  const response = Promise.withResolvers<unknown>();
  vi.mocked(get).mockResolvedValueOnce([]).mockResolvedValue({ modelId: "test-model", effort: "low" });
  vi.mocked(del).mockResolvedValue({ closed: true });
  vi.mocked(post).mockResolvedValueOnce(preview).mockResolvedValueOnce(session)
    .mockReturnValueOnce(response.promise).mockResolvedValueOnce({ ...session, revision: 1 });
  show("import");
  choose();
  await screen.findByText("New instructions");
  click("Try chat");
  await screen.findByText(/test-model/);
  click("Conversation");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("Test question"), { target: { value: "Imported" } });
  click("Send");
  await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
  expect(post).toHaveBeenNthCalledWith(2, "/roles/preview/sessions", draft);
  expect(post).toHaveBeenNthCalledWith(3, "/roles/preview/chat", {
    ...draft, question: "Imported", session: { id: "trial", revision: 0 },
  }, expect.anything());
  click("Stop");
  await screen.findByText("Preview stopped");
  expect(post).toHaveBeenNthCalledWith(4, "/roles/preview/sessions/trial/stop", { revision: 0 }, expect.anything());
  response.resolve(undefined);
  click("Close preview");
  expect(del).toHaveBeenCalledWith("/roles/preview/sessions/trial");
  expect(post).toHaveBeenCalledTimes(4);
  expect(changed).not.toHaveBeenCalled();
});

test("new install never selects an existing target until explicitly chosen and confirms a fresh read", async () => {
  const target = { kind: "update", personaId: role.id, expectedGeneration: 7 };
  const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
  vi.mocked(post).mockResolvedValueOnce(preview).mockResolvedValueOnce({
    ...preview, target, previewId: "second", previous: { ...pkg, soul: "Original content" },
    changes: [{ path: "SOUL.md", change: "changed" }],
  }).mockRejectedValueOnce(new Error("Role changed"));
  show("import");
  choose();
  await screen.findByText("New instructions");
  expect(post).toHaveBeenCalledWith("/roles/packages/preview", { archiveBase64: btoa("sample"), target: { kind: "install" } });
  click("Update “Old”");
  await screen.findByText("Original content");
  expect(screen.getByText("Changed")).toBeTruthy();
  click("Confirm update");
  await screen.findByRole("alert");
  expect(post).toHaveBeenLastCalledWith("/roles/packages/confirm", {
    archiveBase64: btoa("sample"), previewId: "second", target, confirmed: true, sha256: "abc",
  });
  expect(read).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Preview again")).toBeTruthy();
  expect(changed).not.toHaveBeenCalled();
});

test("SOUL.md requires a name, checks the file again and creates an unpublished draft", async () => {
  const draft = { sha256: "draft", soul: "A new persona" };
  vi.mocked(post).mockResolvedValueOnce(draft).mockResolvedValueOnce(draft).mockResolvedValueOnce({ id: "fresh" });
  show("import", { role: null, history: null });
  choose("SOUL.md");
  await screen.findByText("A new persona");
  expect(screen.getByRole("button", { name: "Save draft" }).hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("Persona name"), { target: { value: "New" } });
  click("Save draft");
  await waitFor(() => expect(changed).toHaveBeenCalledWith("fresh"));
  expect(post).toHaveBeenLastCalledWith("/roles", { name: "New", status: "draft", prompt: { persona: draft.soul } });
  expect(post).toHaveBeenCalledTimes(3);
});

test("invalid or changed draft cannot become a persona", async () => {
  vi.mocked(post).mockResolvedValueOnce({ sha256: "first", soul: "Old draft" })
    .mockResolvedValueOnce({ sha256: "new", soul: "Changed" });
  show("import");
  choose("other.md");
  await screen.findByRole("alert");
  expect(post).not.toHaveBeenCalled();
  choose("SOUL.md");
  await screen.findByText("Old draft");
  fireEvent.change(screen.getByLabelText("Persona name"), { target: { value: "New" } });
  click("Save draft");
  await screen.findByText("This file changed. Preview it again.");
  expect(post).toHaveBeenCalledTimes(2);
  expect(changed).not.toHaveBeenCalled();
});

test("export previews actual bytes from one revision without passing model settings or downloading automatically", async () => {
  vi.mocked(post).mockResolvedValue({ archiveBase64: btoa("zip"), package: pkg });
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  show("export");
  click("Preview files");
  await screen.findByText("SOUL.md");
  expect(post).toHaveBeenCalledWith("/roles/owner/versions/old/export", {});
  expect(screen.getByText(/private details/)).toBeTruthy();
  expect(screen.getByText("New instructions")).toBeTruthy();
  expect(download).not.toHaveBeenCalled();
});

function manage(occupied = false) {
  vi.mocked(get).mockImplementation(async path => {
    if (path.endsWith("/activation")) return { enabled: true, generation: 7, activeRuns: 2 };
    if (path.endsWith("/preferences")) return { personaId: "owner", revision: 4, ...(occupied && { selfName: "Taken" }) };
    return [{ retainedId: "saved", name: "Older", savedAt: "2026-09-01", preferences: { tone: "Soft" } }];
  });
  show("lifecycle");
}

test("disabling presents running tasks, supports cancellation and passes the generation on confirm", async () => {
  manage();
  await screen.findByText(/Tasks in progress · 2/);
  click("Disable");
  click("Cancel");
  expect(patch).not.toHaveBeenCalled();
  click("Disable");
  click("Confirm");
  await waitFor(() => expect(changed).toHaveBeenCalledWith(role.id));
  expect(patch).toHaveBeenCalledWith("/roles/owner/activation", { enabled: false, expectedGeneration: 7 });
});

test("restore shows source and destination and guards both revisions", async () => {
  manage();
  await screen.findByText("Soft");
  click("Restore to this persona");
  expect(screen.getByText(/Older.*to “Old”/)).toBeTruthy();
  click("Confirm");
  await waitFor(() => expect(changed).toHaveBeenCalledWith(role.id));
  expect(post).toHaveBeenCalledWith("/roles/owner/restore-preferences", {
    expectedGeneration: 7, expectedRevision: 4, retainedId: "saved", confirmed: true,
  });
});

test("an occupied target cannot consume an archive and archive deletion needs confirmation", async () => {
  manage(true);
  await screen.findByText("Soft");
  expect(screen.getByRole("button", { name: "Restore to this persona" }).hasAttribute("disabled")).toBe(true);
  click("Delete archive");
  expect(del).not.toHaveBeenCalled();
  click("Confirm");
  await waitFor(() => expect(del).toHaveBeenCalledWith("/roles/retained-preferences/saved"));
  expect(post).not.toHaveBeenCalled();
});

test("reviews a bundled persona through the file flow and can go back without installing", async () => {
  const archiveBase64 = btoa("local package");
  vi.mocked(get).mockResolvedValueOnce([{ name: "未央", identity: "夜雨", packageId: "test.weiyang", archiveBase64 }]);
  vi.mocked(post).mockResolvedValueOnce(preview);
  show("import", { role: null, history: null });
  fireEvent.click(await screen.findByText("未央"));
  await screen.findByText("New instructions");
  expect(post).toHaveBeenCalledWith("/roles/packages/preview", { archiveBase64, target: { kind: "install" } });
  click("Back to built-ins");
  expect(screen.getByText("夜雨")).toBeTruthy();
  expect(post).toHaveBeenCalledTimes(1);
  expect(changed).not.toHaveBeenCalled();
});
