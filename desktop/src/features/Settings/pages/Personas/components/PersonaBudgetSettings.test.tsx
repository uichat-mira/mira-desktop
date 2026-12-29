// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "@/shared/i18n";
import { get, put } from "@/shared/lib/request";
import "../i18n";
import PersonaBudgetSettings from "./PersonaBudgetSettings";

const account = vi.hoisted(() => ({ id: 1 }));
vi.mock("@/app/providers/AuthProvider", () => ({ useAuth: () => ({ session: { user: account } }) }));
vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), put: vi.fn() }));

const path = "/roles/persona-budget";
const button = (name: string) => screen.getByRole("button", { name });
const open = () => fireEvent.click(button("人格预算"));
const input = () => screen.getByRole("textbox", { name: "人格上限（tokens）" });

beforeEach(async () => {
  vi.resetAllMocks();
  account.id = 1;
  await i18n.changeLanguage("zh-CN");
});
afterEach(cleanup);

it("loads on demand, saves the account cap and restores automatic mode with an explicit null", async () => {
  const user = userEvent.setup();
  vi.mocked(get).mockResolvedValueOnce({ maxTokens: null }).mockResolvedValueOnce({ maxTokens: 4096 });
  vi.mocked(put).mockResolvedValueOnce({ maxTokens: 4096 }).mockResolvedValueOnce({ maxTokens: null });
  render(<PersonaBudgetSettings />);
  expect(get).not.toHaveBeenCalled();
  open();
  expect(screen.getByRole("dialog", { name: "人格预算" })).toBeVisible();
  expect(await screen.findByRole("radio", { name: "自动" })).toBeChecked();
  expect(get).toHaveBeenCalledWith(path, { signal: expect.any(AbortSignal) });
  expect(button("保存")).toBeDisabled();
  await user.click(screen.getByRole("radio", { name: "自定义" }));
  expect(button("保存")).toBeDisabled();
  await user.type(input(), "4096");
  await user.click(button("保存"));
  expect(put).toHaveBeenCalledWith(path, { maxTokens: 4096 }, { signal: expect.any(AbortSignal) });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("人格预算")).toHaveFocus();

  open();
  expect(await screen.findByRole("textbox")).toHaveValue("4096");
  expect(get).toHaveBeenCalledTimes(2);
  expect(button("保存")).toBeDisabled();
  await user.click(screen.getByRole("radio", { name: "自动" }));
  await user.click(button("保存"));
  expect(put).toHaveBeenLastCalledWith(path, { maxTokens: null }, { signal: expect.any(AbortSignal) });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps invalid drafts out of requests without rounding or silently resetting to automatic", async () => {
  vi.mocked(get).mockResolvedValue({ maxTokens: 100 });
  render(<PersonaBudgetSettings />);
  open();
  await screen.findByRole("textbox");
  for (const value of ["", "0", "-1", "1.2", "1e3", " 5", "abc", "9007199254740992"]) {
    fireEvent.change(input(), { target: { value } });
    expect(input()).toHaveAccessibleDescription("请输入有效的正整数。");
    expect(button("保存")).toBeDisabled();
  }
  for (const value of ["1", String(Number.MAX_SAFE_INTEGER)]) {
    fireEvent.change(input(), { target: { value } });
    expect(button("保存")).toBeEnabled();
  }
  fireEvent.click(button("取消"));
  expect(put).not.toHaveBeenCalled();
});

it("never invents a default on read failure and preserves edits on failed saves", async () => {
  vi.mocked(get).mockRejectedValueOnce(Error("private")).mockResolvedValueOnce({ maxTokens: 500 });
  vi.mocked(put).mockRejectedValueOnce(Error("private")).mockResolvedValueOnce({ maxTokens: 800 });
  render(<PersonaBudgetSettings />);
  open();
  expect(await screen.findByRole("alert")).toHaveTextContent("无法读取人格预算");
  expect(button("保存")).toBeDisabled();
  fireEvent.click(button("重新读取"));
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "800" } });
  fireEvent.click(button("保存"));
  expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
  expect(screen.queryByText(/private/)).toBeNull();
  expect(input()).toHaveValue("800");
  fireEvent.click(button("保存"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(put).toHaveBeenCalledTimes(2);
});

it("scopes pending reads and writes to the account that opened them", async () => {
  const read = Promise.withResolvers<{ maxTokens: number }>();
  const write = Promise.withResolvers<{ maxTokens: number }>();
  vi.mocked(get).mockReturnValueOnce(read.promise)
    .mockResolvedValueOnce({ maxTokens: 200 }).mockResolvedValueOnce({ maxTokens: null });
  vi.mocked(put).mockReturnValueOnce(write.promise);
  const view = render(<PersonaBudgetSettings />);
  open();
  account.id = 2;
  view.rerender(<PersonaBudgetSettings />);
  expect(vi.mocked(get).mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => read.resolve({ maxTokens: 300 }));
  expect(await screen.findByRole("textbox")).toHaveValue("200");

  fireEvent.change(input(), { target: { value: "400" } });
  fireEvent.click(button("保存"));
  expect(button("正在保存…")).toBeDisabled();
  account.id = 1;
  view.rerender(<PersonaBudgetSettings />);
  expect(vi.mocked(put).mock.calls[0][2]?.signal?.aborted).toBe(true);
  await act(async () => write.resolve({ maxTokens: 400 }));
  expect(await screen.findByRole("radio", { name: "自动" })).toBeChecked();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(button("保存")).toBeDisabled();
});

it("renders the English controls and cancels with Escape", async () => {
  await i18n.changeLanguage("en-US");
  vi.mocked(get).mockResolvedValueOnce({ maxTokens: 2048 });
  render(<PersonaBudgetSettings />);
  fireEvent.click(button("Persona budget"));
  expect(await screen.findByRole("textbox", { name: "Persona limit (tokens)" })).toHaveValue("2048");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(put).not.toHaveBeenCalled();
});
