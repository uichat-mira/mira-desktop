// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ContextSettings } from "@ui-chat-mira/core/context-preferences";
import i18n from "@/shared/i18n";
import { get, put } from "@/shared/lib/request";
import ContextPreferencesDialog from "./ContextPreferencesDialog";

const account = vi.hoisted(() => ({ id: 1 }));
vi.mock("@/app/providers/AuthProvider", () => ({ useAuth: () => ({ session: { user: account } }) }));
vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("@/shared/ui/Message", () => ({ message: { success: vi.fn() } }));

const known: ContextSettings = {
  account: {}, thread: {}, personaMaxTokens: 329,
  model: { scope: "account", provider: "Local", name: "Wide", contextWindow: 32768, maxTokens: 4096,
    sources: { contextWindow: "manual", maxTokens: "discovered" } },
};
const endpoint = "/agent-context-settings";
const button = (name: string) => screen.getByRole("button", { name });
const input = (name: string) => screen.getByRole("textbox", { name });
const choose = async (name: string, option: string) => {
  const user = userEvent.setup();
  const field = await screen.findByRole("combobox", { name });
  field.focus();
  await user.keyboard("[ArrowDown]");
  await user.click(await screen.findByRole("option", { name: option }));
};
const fill = (name: string, value: string) => fireEvent.change(input(name), { target: { value } });

beforeEach(async () => {
  vi.resetAllMocks();
  account.id = 1;
  await i18n.changeLanguage("zh-CN");
});
afterEach(cleanup);

it("explains each real capability and saves the account's priorities, percentages and reply limit", async () => {
  const settings = { history: { priority: "high", percent: 27 }, preferAnswer: true, replyMaxTokens: 111 };
  vi.mocked(get).mockResolvedValueOnce(known);
  vi.mocked(put).mockResolvedValueOnce({ ...known, account: settings });
  const close = vi.fn();
  render(<ContextPreferencesDialog onClose={close} />);
  expect(await screen.findByText(/账号主模型 · Local · Wide/)).toBeVisible();
  expect(screen.getByText(/模型窗口.*手动/)).toBeVisible();
  expect(screen.getByText(/模型最大输出.*接入商/)).toBeVisible();
  expect(screen.getByText(/个人上限.*329/)).toBeVisible();
  expect(screen.getByText(/扣除必要输入和回答预留/)).toBeVisible();
  expect(button("保存")).toBeDisabled();
  await choose("回答偏好", "优先长回答");
  await choose("对话历史 优先级", "优先");
  await choose("对话历史 上限单位", "百分比");
  fill("对话历史 上限", "101");
  expect(button("保存")).toBeDisabled();
  fill("对话历史 上限", "27");
  fill("回答上限（tokens）", "0");
  expect(button("保存")).toBeDisabled();
  fill("回答上限（tokens）", "111");
  fireEvent.click(button("保存"));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(put).toHaveBeenCalledWith(endpoint, { expected: {}, settings }, { signal: expect.any(AbortSignal) });
});

it("keeps parent limits visible and restores thread inheritance only after saving", async () => {
  const state = {
    ...known, roleMaxTokens: 250, account: { history: { maxTokens: 399 }, replyMaxTokens: 900 },
    thread: { tools: { maxTokens: 50 }, replyMaxTokens: 1000 },
  };
  vi.mocked(get).mockResolvedValueOnce(state);
  vi.mocked(put).mockResolvedValueOnce({ ...state, thread: {} });
  const close = vi.fn();
  render(<ContextPreferencesDialog threadId="thread/alpha" onClose={close} />);
  expect(await screen.findByText(/账号 · 399 tokens/)).toBeVisible();
  expect(screen.getByText(/角色 · 250 tokens/)).toBeVisible();
  expect(input("工具返回 上限")).toHaveValue("50");
  expect(screen.queryByRole("combobox", { name: "工具返回 优先级" })).toBeNull();
  expect(screen.getByText(/单次模型请求中所有工具返回的总量/)).toBeVisible();
  fireEvent.click(button("恢复账号设置"));
  expect(put).not.toHaveBeenCalled();
  expect(input("回答上限（tokens）")).toHaveValue("");
  fireEvent.click(button("保存"));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(put).toHaveBeenCalledWith(endpoint + "/thread%2Falpha", {
    expected: state.thread, settings: {},
  }, { signal: expect.any(AbortSignal) });
});

it("offers only absolute limits for unknown windows, including after a model change", async () => {
  const initial = { ...known, model: null, account: { background: { percent: 30 } } };
  vi.mocked(get).mockResolvedValueOnce(initial).mockResolvedValueOnce(known);
  render(<ContextPreferencesDialog onClose={vi.fn()} />);
  expect(await screen.findByText(/窗口未知/)).toBeVisible();
  expect(input("背景与资料 上限")).toBeDisabled();
  expect(button("保存")).toBeDisabled();
  await choose("背景与资料 上限单位", "tokens");
  fill("背景与资料 上限", "7800");
  expect(screen.queryByText(/移除已保存的比例限制/)).toBeNull();
  expect(button("保存")).toBeEnabled();
  fireEvent(window, new Event("role-model-config-changed"));
  expect(button("保存")).toBeDisabled();
  fireEvent.click(button("重新读取"));
  expect(await screen.findByText(/模型窗口.*手动/)).toBeVisible();
});

it("ignores late reads when the model changes while loading", async () => {
  let complete!: (value: ContextSettings) => void;
  vi.mocked(get).mockReturnValueOnce(new Promise<ContextSettings>(resolve => { complete = resolve; }));
  render(<ContextPreferencesDialog onClose={vi.fn()} />);
  fireEvent(window, new Event("role-model-config-changed"));
  await act(async () => complete(known));
  expect(screen.queryByText(/Local · Wide/)).toBeNull();
  expect(button("重新读取")).toBeEnabled();
});

it("retains edits after a failed write and makes stale updates reload explicitly", async () => {
  const close = vi.fn();
  vi.mocked(get).mockRejectedValueOnce(new Error("private")).mockResolvedValueOnce(known);
  vi.mocked(put).mockRejectedValueOnce(new Error("private")).mockRejectedValueOnce({ code: "CONTEXT_SETTINGS_CHANGED" });
  render(<ContextPreferencesDialog onClose={close} />);
  fireEvent.click(await screen.findByRole("button", { name: "重新读取" }));
  await screen.findByText(/模型窗口.*手动/);
  fill("回答上限（tokens）", "777");
  fireEvent.click(button("保存"));
  await screen.findByText(/保存失败/);
  expect(input("回答上限（tokens）")).toHaveValue("777");
  expect(screen.queryByText("private")).toBeNull();
  fireEvent.click(button("保存"));
  expect(await screen.findByText(/设置已在其他位置更新/)).toBeVisible();
  expect(button("保存")).toBeDisabled();
  expect(close).not.toHaveBeenCalled();
});

it("drops the previous account draft and aborts its request when accounts change", async () => {
  vi.mocked(get).mockResolvedValueOnce(known).mockResolvedValueOnce({ ...known, model: null });
  const close = vi.fn();
  const { rerender } = render(<ContextPreferencesDialog onClose={close} />);
  await screen.findByText(/模型窗口.*手动/);
  fill("回答上限（tokens）", "888");
  account.id = 2;
  rerender(<ContextPreferencesDialog onClose={close} />);
  expect(await screen.findByText(/模型未配置/)).toBeVisible();
  expect(input("回答上限（tokens）")).toHaveValue("");
  expect(vi.mocked(get).mock.calls[0][1]?.signal?.aborted).toBe(true);
});
