// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/shared/i18n";
import "../i18n";
import type { RoleRecord } from "../types";
import RoleList from "./RoleList";

const account = vi.hoisted(() => ({ id: 1 }));
vi.mock("@/app/providers/AuthProvider", () => ({ useAuth: () => ({ session: { user: account } }) }));
vi.mock("@/features/chat/components/PersonaAvatar", () => ({ usePersonaAvatar: () => null }));

const first: RoleRecord = {
  id: "a", name: "Ada", summary: "Editor", avatarId: null, status: "active", tags: [],
  prompt: { description: "", worldview: "", persona: "", style: "", scenario: "", constraints: "", exampleDialogues: "" },
  llmProfile: {},
};
const props = {
  roles: [first, { ...first, id: "b", name: "Robin", summary: "云端档案", tags: ["Poetry"] }],
  selectedRoleId: "a", avatarSrcMap: new Map<string, string>(),
  onSelectRoleId: vi.fn(), onNewRole: vi.fn(), onImport: vi.fn(), disabled: false,
};
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(async () => {
  account.id = 1;
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  await i18n.changeLanguage("zh-CN");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("filters the library without changing selection or bypassing the owner's switch guard", async () => {
  const user = userEvent.setup();
  render(<RoleList {...props} />);
  const input = screen.getByRole("searchbox", { name: "搜索人格" });
  for (const text of ["robin", "云端", "POETRY"]) {
    await user.clear(input);
    await user.type(input, text);
    expect(screen.queryByText("Ada")).toBeNull();
    expect(screen.getByText("Robin")).toBeTruthy();
  }
  await user.type(input, "x");
  expect(screen.getByRole("status").textContent).toBe("没有匹配的人格");
  expect(props.onSelectRoleId).not.toHaveBeenCalled();
  await user.clear(input);
  const other = screen.getByRole("button", { name: /Robin/, pressed: false });
  other.focus();
  await user.keyboard("{Enter}");
  expect(props.onSelectRoleId).toHaveBeenCalledWith("b");
  expect(screen.getByRole("button", { pressed: true }).textContent).toContain("Ada");
});

it("keeps favorites local to the account, restores them and preserves keyboard focus", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<RoleList {...props} />);
  button("收藏「Robin」").focus();
  await user.keyboard(" ");
  expect(document.activeElement).toBe(button("取消收藏「Robin」"));
  expect(screen.getByRole("heading", { name: "收藏" })).toBeTruthy();
  expect(screen.getAllByText("Robin")).toHaveLength(1);
  account.id = 2;
  rerender(<RoleList {...props} />);
  expect(button("收藏「Robin」")).toBeTruthy();
  account.id = 1;
  rerender(<RoleList {...props} />);
  await user.click(button("取消收藏「Robin」"));
  expect(screen.queryByRole("heading", { name: "收藏" })).toBeNull();
  expect(props.onSelectRoleId).not.toHaveBeenCalled();
});

it("preserves the list on a local preference read failure and keeps the entry points", async () => {
  const user = userEvent.setup();
  localStorage.setItem("mira:persona-favorites:1", "bad-json");
  await i18n.changeLanguage("en-US");
  render(<RoleList {...props} />);
  expect(screen.getByRole("alert").textContent).toContain("favorites");
  expect(screen.getByText("Ada")).toBeTruthy();
  await user.click(button(i18n.t("roles:actions.new")));
  await user.click(button(i18n.t("roles:actions.import")));
  expect(props.onNewRole).toHaveBeenCalledTimes(1);
  expect(props.onImport).toHaveBeenCalledTimes(1);
});

it.each(["bad-json", '{"invalid":true}'])("repairs damaged favorites only when a star is clicked (%s)", async raw => {
  const user = userEvent.setup();
  const key = "mira:persona-favorites:1";
  const other = "mira:persona-favorites:2";
  localStorage.setItem(key, raw);
  localStorage.setItem(other, '["a"]');
  render(<RoleList {...props} />);
  expect(screen.getByRole("alert")).toBeVisible();
  expect(localStorage.getItem(key)).toBe(raw);
  await user.click(button("收藏「Robin」"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(button("取消收藏「Robin」")).toBeVisible();
  expect(localStorage.getItem(key)).toBe('["b"]');
  expect(localStorage.getItem(other)).toBe('["a"]');
});

it("uses the latest valid favorites if another window repaired them first", async () => {
  const user = userEvent.setup();
  const key = "mira:persona-favorites:1";
  localStorage.setItem(key, "bad-json");
  render(<RoleList {...props} />);
  localStorage.setItem(key, '["a"]');
  await user.click(button("收藏「Robin」"));
  expect(localStorage.getItem(key)).toBe('["a","b"]');
});

it("lists bundled personas next to local ones and keeps them searchable and favoritable", async () => {
  const user = userEvent.setup();
  const builtin = { ...first, id: "builtin:editor", name: "慕思", summary: "文学编辑" };
  render(<RoleList {...props} builtins={[builtin]} />);
  expect(screen.getByRole("heading", { name: "Mira 内置" })).toBeVisible();
  expect(button("慕思")).toHaveAccessibleDescription("文学编辑");
  expect(screen.getByText("文学编辑")).toBeVisible();
  expect(screen.getByText("Editor")).toBeVisible();
  await user.type(screen.getByRole("searchbox"), "文学");
  expect(screen.queryByText("Ada")).toBeNull();
  await user.click(button("收藏「慕思」"));
  expect(screen.getAllByText("慕思")).toHaveLength(1);
  expect(props.onSelectRoleId).not.toHaveBeenCalled();
  await user.click(button("慕思"));
  expect(props.onSelectRoleId).toHaveBeenCalledWith(builtin.id);
});
