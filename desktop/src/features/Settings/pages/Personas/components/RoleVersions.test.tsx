// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { get } from "@/shared/lib/request";
import { ModalProvider } from "@/shared/ui/Modal";
import type { RoleContent, RoleHistory } from "@/shared/api/roles";
import "../i18n";
import RoleVersions from "./RoleVersions";

vi.mock("@/shared/lib/request", () => ({ get: vi.fn() }));

const content: RoleContent = {
  name: "Example", summary: "Weekly report", avatarId: null, tags: [],
  prompt: { description: "", persona: "Current persona", style: "", exampleDialogues: "", constraints: "", worldview: "", scenario: "" },
};
const old = { ...content, prompt: { ...content.prompt, persona: "Earlier persona" } };
const history: RoleHistory = {
  generation: 7, personaId: "one", draft: null, currentRevisionId: "current",
  versions: [
    { revisionId: "current", createdAt: "2025-06-01", status: "active", source: null },
    { revisionId: "old", createdAt: "2025-05-01", status: "active", source: null },
    { revisionId: "initial", createdAt: "2025-04-01", status: "draft", source: null },
  ],
};

beforeAll(() => i18n.changeLanguage("en-US").then(() => {}));
afterAll(() => i18n.changeLanguage("zh-CN").then(() => {}));
afterEach(cleanup);
beforeEach(() => {
  vi.mocked(get).mockReset().mockImplementation(async path => {
    const version = history.versions.find(v => path === "/roles/one/versions/" + v.revisionId);
    if (!version) throw new Error(path);
    return { ...version, content: version.revisionId === "old" ? old : content, personaId: "one" };
  });
});

function show(isEdited = false) {
  const actions = { onClose: vi.fn(), onPreview: vi.fn(), onClone: vi.fn(), onRestore: vi.fn() };
  render(<ModalProvider><RoleVersions {...actions} history={history} draft={content} busy={false} isEdited={isEdited} /></ModalProvider>);
  return actions;
}

test("compares changed fields and keeps try, clone and restore independent", async () => {
  const actions = show();
  await screen.findByText("Earlier persona");
  expect(screen.getByText("Current persona")).toBeInTheDocument();
  expect(screen.queryByText("Weekly report")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Try this version" }));
  expect(actions.onPreview).toHaveBeenCalledWith(old, "old");
  fireEvent.click(screen.getByRole("button", { name: "Clone as draft" }));
  expect(actions.onClone).toHaveBeenCalledWith("old");
  expect(actions.onRestore).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
  await screen.findByText(/Restore v1 of/);
  expect(actions.onRestore).not.toHaveBeenCalled();
  const buttons = screen.getAllByRole("button", { name: "Restore this version" });
  await act(async () => { fireEvent.click(buttons[buttons.length - 1]); });
  expect(actions.onRestore).toHaveBeenCalledWith("old");
});

test("initial drafts are not a rollback target and external actions cannot drop edits", async () => {
  show(true);
  await screen.findByText("These settings match.");
  fireEvent.click(screen.getByRole("button", { name: "v1" }));
  await screen.findByText("Earlier persona");
  expect(screen.getByRole("button", { name: "Restore this version" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Clone as draft" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /draft/i, pressed: false }));
  await screen.findByText("These settings match.");
  expect(screen.queryByRole("button", { name: "Restore this version" })).toBeNull();
});

test("labels a saved draft separately from published versions and explains restore scope", async () => {
  const long = "note ".repeat(3000);
  const draft = { ...content, prompt: { ...content.prompt, persona: long } };
  render(<ModalProvider><RoleVersions history={{ ...history, draft }} draft={draft} busy={false}
    isEdited={false} onClose={vi.fn()} onPreview={vi.fn()} onClone={vi.fn()} onRestore={vi.fn()} /></ModalProvider>);
  await screen.findByText("Current settings · Saved draft");
  expect(screen.getByText("Selected version · v2")).toBeInTheDocument();
  expect(screen.getByText(long.trim()).textContent).toBe(long);
  fireEvent.click(screen.getByRole("button", { name: "v1" }));
  await screen.findByText("Selected version · v1");
  expect(screen.getByText(/Restoring switches the published version only/)).toBeInTheDocument();
  expect(screen.getByText(long.trim()).textContent).toBe(long);
});
