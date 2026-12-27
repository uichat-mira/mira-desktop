// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeEach, beforeAll, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import "../i18n";
import { get, patch, post } from "@/shared/lib/request";
import RolePreferencesDrawer from "./RolePreferencesDrawer";

vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));

const role = { id: "one", name: "Sylvie" };
const initial = { personaId: role.id, revision: 2, selfName: "Mira", tone: "Warm" };
const view = (current = role) => (
  <RolePreferencesDrawer key={current.id} role={current} onClose={vi.fn()} />
);
const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const edit = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

beforeAll(() => i18n.changeLanguage("en-US").then(() => undefined));
afterAll(() => i18n.changeLanguage("zh-CN").then(() => undefined));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(get).mockResolvedValue(initial);
});

test("sends only edited fields, preserves draft after failed save, and confirms reset", async () => {
  const changes = { address: { mode: "custom", text: "Pip" }, tone: null, feedbackStyle: "Explain" };
  const saved = { personaId: role.id, revision: 3, selfName: "Mira", ...changes };
  vi.mocked(patch).mockRejectedValueOnce(new Error("Disconnected")).mockResolvedValueOnce(saved);
  vi.mocked(post).mockResolvedValue({ personaId: role.id, revision: 4 });
  render(view());
  await screen.findByDisplayValue("Warm");
  expect(get).toHaveBeenCalledWith("/roles/one/preferences");
  expect(screen.getByText(/Only for this persona/)).toBeTruthy();
  click("Custom name");
  edit("Call me", "Pip");
  edit("When we disagree", "Explain");
  click("Clear Everyday tone");
  click("Save");
  await screen.findByRole("alert");
  expect(screen.queryByText("Saved")).toBeNull();
  expect(screen.getByDisplayValue("Pip")).toBeTruthy();
  click("Save");
  await screen.findByText("Saved");
  expect(patch).toHaveBeenCalledTimes(2);
  expect(patch).toHaveBeenLastCalledWith("/roles/one/preferences", { expectedRevision: 2, changes });
  click("Restore defaults");
  expect(post).not.toHaveBeenCalled();
  click("Confirm reset");
  await screen.findByText("Defaults restored");
  expect(post).toHaveBeenCalledWith("/roles/one/preferences/reset", { expectedRevision: 3 });
  expect(screen.queryByDisplayValue("Mira")).toBeNull();
});

test("distinguishes disabling nicknames from inheriting, never replays a conflicting write", async () => {
  const stale = Object.assign(new Error("stale"), { code: "ROLE_PREFERENCES_CONFLICT" });
  vi.mocked(patch).mockRejectedValueOnce(stale);
  render(view());
  await screen.findByDisplayValue("Mira");
  click("No nickname");
  click("Save");
  await screen.findByRole("alert");
  expect(patch).toHaveBeenCalledWith("/roles/one/preferences", {
    expectedRevision: 2, changes: { address: { mode: "none" } },
  });
  vi.mocked(get).mockResolvedValueOnce({ ...initial, revision: 4, address: { mode: "none" } });
  click("Discard edits and reload");
  await screen.findByText(/skip nicknames/);
  expect(patch).toHaveBeenCalledTimes(1);
  vi.mocked(patch).mockResolvedValueOnce({ ...initial, revision: 5 });
  click("Default");
  click("Save");
  await screen.findByText("Saved");
  expect(patch).toHaveBeenLastCalledWith("/roles/one/preferences", {
    expectedRevision: 4, changes: { address: null },
  });
});

test("retries failed reads, isolates the next role and rejects long input", async () => {
  vi.mocked(get).mockRejectedValueOnce(new Error("offline"));
  const { rerender } = render(view());
  await screen.findByRole("alert");
  click("Retry");
  await screen.findByDisplayValue("Mira");
  edit("Everyday tone", "x".repeat(121));
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  vi.mocked(get).mockResolvedValueOnce({ personaId: "two", revision: 0 });
  rerender(view({ id: "two", name: "New" }));
  await waitFor(() => expect(get).toHaveBeenLastCalledWith("/roles/two/preferences"));
  await screen.findByLabelText("Everyday tone");
  expect(screen.queryByDisplayValue("Mira")).toBeNull();
  expect(patch).not.toHaveBeenCalled();
});
