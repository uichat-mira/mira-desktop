// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, it, expect, vi } from "vitest";
import { MemoryReader } from "./MemoryPage";

const api = vi.hoisted(() => ({
  askMemory: vi.fn(),
  verifyMemoryAnswer: vi.fn(),
  getMemoryOverview: vi.fn(),
  changeMemory: vi.fn(),
  getMemorySource: vi.fn(),
  previewMemoryChange: vi.fn(),
}));
vi.mock("@/shared/api/memory", () => api);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (s: string) => s, i18n: { language: "zh-CN" } }),
}));
vi.mock("@/features/chat/core/runtime", () => ({ useChatRuntime: vi.fn() }));
vi.mock("@/app/Layouts/WindowChromeRegion", () => ({ WindowChromeRegion: () => null }));
const note = {
  id: "one",
  version: 1,
  content: "早上喝咖啡",
  kind: "preference",
  origin: "manual",
  createdAt: "2026-01-01",
};
const value = (records: object[]) => ({ enabled: false, autoRemember: false, records });
beforeEach(() => {
  vi.resetAllMocks();
  api.getMemoryOverview.mockResolvedValue(value([note]));
});
const answer = (text: string) => ({
  kind: "answer",
  revision: "abc",
  sources: [
    {
      date: "2026-08-28",
      period: "current",
      id: "one",
      version: 1,
      text,
      source: { type: "conversation", threadId: "meeting", userMessageId: "original" },
    },
  ],
});
const ask = async (question: string) => {
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: question } });
  await userEvent.click(screen.getByLabelText("查看搜索结果"));
};

it("cancels on input change, ignores slow answers and verifies the exact source before navigating", async () => {
  const jump = vi.fn().mockResolvedValue(true);
  api.getMemoryOverview.mockResolvedValue({ ...value([note]), enabled: true });
  api.verifyMemoryAnswer.mockResolvedValue({ valid: true });
  let finish!: (data: object) => void;
  api.askMemory
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(answer("在北楼开会"));
  render(<MemoryReader onChat={vi.fn()} onSettings={vi.fn()} onSource={jump} />);
  await ask("之前呢？");
  const signal = api.askMemory.mock.calls[0][1];
  await ask("现在呢？");
  expect(signal.aborted).toBe(true);
  await screen.findByText("在北楼开会");
  finish(answer("旧地点"));
  await userEvent.click(screen.getByText("查看依据"));
  await userEvent.click(await screen.findByText("查看原话"));
  expect(jump).toHaveBeenCalledWith(
    "meeting",
    "original",
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(screen.queryByText("旧地点")).toBeNull();
  expect(api.changeMemory).not.toHaveBeenCalled();
});

it("drops a stale answer, handles manual cancel and keeps disabled browsing local", async () => {
  api.getMemoryOverview.mockResolvedValue({ ...value([note]), enabled: true });
  api.verifyMemoryAnswer.mockResolvedValue({ valid: true });
  api.askMemory.mockResolvedValueOnce(answer("在北楼开会")).mockReturnValue(new Promise(() => {}));
  const jump = vi.fn();
  render(<MemoryReader onChat={vi.fn()} onSettings={vi.fn()} onSource={jump} />);
  await ask("在哪里？");
  await screen.findByText("在北楼开会");
  api.verifyMemoryAnswer.mockRejectedValue(new Error("deleted"));
  await userEvent.click(screen.getByText("查看依据"));
  await screen.findByText(/依据已变化/);
  expect(screen.queryByText("在北楼开会")).toBeNull();
  expect(jump).not.toHaveBeenCalled();
  await ask("何时？");
  await userEvent.click(await screen.findByText("取消"));
  expect(api.askMemory.mock.calls[1][1].aborted).toBe(true);
  await ask("何地？");
  api.getMemoryOverview.mockResolvedValue(value([note]));
  fireEvent.focus(window);
  await screen.findByText(/私人记忆已关闭/);
  expect(api.askMemory.mock.calls[2][1].aborted).toBe(true);
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.getByText(note.content)).toBeInTheDocument();
});

it("aborts a pending answer at account replacement even if both lists are empty", async () => {
  api.getMemoryOverview.mockResolvedValue({ ...value([]), enabled: true });
  let finish!: (result: object) => void;
  api.askMemory.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const page = (key: string) => (
    <MemoryReader key={key} onChat={vi.fn()} onSettings={vi.fn()} onSource={vi.fn()} />
  );
  const { rerender } = render(page("owner"));
  await ask("我们的约定是什么？");
  const signal = api.askMemory.mock.calls[0][1];
  rerender(page("another-account"));
  await screen.findByRole("searchbox");
  expect(signal.aborted).toBe(true);
  finish(answer("旧账号的约定"));
  await screen.findByText(/还没有记忆/);
  expect(screen.queryByText("旧账号的约定")).toBeNull();
  expect(api.verifyMemoryAnswer).not.toHaveBeenCalled();
});

it("discards late answers when another page changes the evidence version", async () => {
  api.getMemoryOverview.mockResolvedValue({ ...value([note]), enabled: true });
  let finish!: (result: object) => void;
  api.askMemory.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(<MemoryReader onChat={vi.fn()} onSettings={vi.fn()} onSource={vi.fn()} />);
  await ask("我们约定了什么？");
  api.getMemoryOverview.mockResolvedValue({
    ...value([{ ...note, version: 2, content: "下午喝茶" }]),
    enabled: true,
  });
  fireEvent.focus(window);
  await waitFor(() => expect(api.askMemory.mock.calls[0][1].aborted).toBe(true));
  finish(answer("过期的回复"));
  await userEvent.click(screen.getByLabelText("清空搜索"));
  expect(screen.getByText("下午喝茶")).toBeInTheDocument();
  expect(screen.queryByText("过期的回复")).toBeNull();
});

it("starts empty, preserves a failed draft and reuses its command on retry", async () => {
  api.getMemoryOverview.mockResolvedValue(value([]));
  api.changeMemory.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
  render(<MemoryReader onSettings={vi.fn()} onChat={vi.fn()} onSource={vi.fn()} />);
  await screen.findByText(/还没有记忆/);
  await userEvent.click(screen.getByText("记一件事"));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  await userEvent.type(screen.getByRole("textbox"), note.content);
  await userEvent.click(screen.getByText("记住"));
  expect(await screen.findByRole("alert")).toHaveTextContent("重试");
  expect(screen.getByRole("textbox")).toHaveValue(note.content);
  await userEvent.click(screen.getByText("记住"));
  expect(api.changeMemory.mock.calls[0]).toEqual(api.changeMemory.mock.calls[1]);
});
it("does not submit an outdated version or erase text after another thread edits it", async () => {
  render(<MemoryReader onSettings={vi.fn()} onChat={vi.fn()} onSource={vi.fn()} />);
  await userEvent.click(await screen.findByText(note.content));
  expect(screen.getByText("由你记下")).toBeInTheDocument();
  await userEvent.click(screen.getByText("修改"));
  await userEvent.type(screen.getByRole("textbox"), "加冰");
  api.getMemoryOverview.mockResolvedValue(value([{ ...note, version: 2, content: "改喝绿茶" }]));
  fireEvent.focus(window);
  await screen.findByRole("button", { name: /改喝绿茶/ });
  expect(screen.getByRole("textbox")).toHaveValue(note.content + "加冰");
  expect(screen.getByText("保存")).toBeDisabled();
  expect(api.changeMemory).not.toHaveBeenCalled();
});
it("keeps a missing source on the page and cancels without a write", async () => {
  api.getMemoryOverview.mockResolvedValue(value([{ ...note, origin: "conversation" }]));
  api.getMemorySource.mockRejectedValue(new Error("missing"));
  api.previewMemoryChange.mockResolvedValue({ affected: [] });
  const jump = vi.fn();
  render(<MemoryReader onSettings={vi.fn()} onChat={vi.fn()} onSource={jump} />);
  await userEvent.click(await screen.findByText(note.content));
  await userEvent.click(screen.getByText("查看原话"));
  await screen.findByText("原话已不可用");
  expect(jump).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("忘记"));
  await screen.findByText("确认忘记");
  await userEvent.click(screen.getByText("取消"));
  await waitFor(() => expect(screen.queryByText("确认忘记")).toBeNull());
  expect(api.changeMemory).not.toHaveBeenCalled();
});
it("searches the current reading page without writing and keeps dated project constraints apart from preferences", async () => {
  const settings = vi.fn(),
    chat = vi.fn();
  api.getMemoryOverview.mockResolvedValue({
    ...value([note, { ...note, id: "two", kind: "constraint", content: "发布前必须签名" }]),
    enabled: true,
  });
  render(<MemoryReader onSettings={settings} onChat={chat} onSource={vi.fn()} />);
  const item = await screen.findByText("发布前必须签名");
  await userEvent.click(screen.getByRole("button", { name: "共同经历" }));
  expect(screen.queryByText(note.content)).toBeNull();
  expect(item).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "全部" }));
  expect(item.closest("button")?.querySelector("time")).toBeTruthy();
  await userEvent.type(screen.getByRole("searchbox"), "签名");
  expect(screen.queryByText(note.content)).toBeNull();
  await userEvent.click(screen.getByLabelText("清空搜索"));
  expect(screen.getByText(note.content)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "关于你" }));
  expect(screen.queryByText("发布前必须签名")).toBeNull();
  await userEvent.click(screen.getByText("记忆设置"));
  await userEvent.click(screen.getByRole("button", { name: "回到对话" }));
  expect(settings).toHaveBeenCalledOnce();
  expect(chat).toHaveBeenCalledOnce();
  expect(api.changeMemory).not.toHaveBeenCalled();
});

it("keeps unavailable-source feedback inside the narrow details drawer", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  try {
    api.getMemoryOverview.mockResolvedValue(value([{ ...note, origin: "conversation" }]));
    api.getMemorySource.mockRejectedValue(new Error("missing"));
    render(<MemoryReader onSettings={vi.fn()} onChat={vi.fn()} onSource={vi.fn()} />);
    await userEvent.click(await screen.findByText(note.content));
    await userEvent.click(screen.getByText("查看原话"));
    const message = await screen.findByText("原话已不可用");
    expect(message.closest("aside")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "关闭详情" }));
    await waitFor(() => expect(screen.queryByText("查看原话")).toBeNull());
    expect(api.changeMemory).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

const instructions = vi.hoisted(() => ({
  getGeneralInstructions: vi.fn(), saveGeneralInstructions: vi.fn(),
}));
vi.mock("@/shared/api/generalInstructions", () => instructions);

it("edits instructions while memory is off and requires confirmation to clear", async () => {
  instructions.getGeneralInstructions.mockResolvedValueOnce({ text: "", revision: 0 })
    .mockResolvedValueOnce({ text: "先给结论", revision: 1 });
  instructions.saveGeneralInstructions.mockResolvedValue({});
  render(<MemoryReader onChat={vi.fn()} onSettings={vi.fn()} onSource={vi.fn()} />);
  const open = () => userEvent.click(screen.getByRole("button", { name: "通用指令" }));
  await open();
  const box = await screen.findByLabelText("希望 Mira 遵循的要求");
  await userEvent.type(box, " 先给结论 ");
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(instructions.saveGeneralInstructions).toHaveBeenCalledWith(0, "先给结论");
  await open();
  expect(await screen.findByLabelText("希望 Mira 遵循的要求")).toHaveValue("先给结论");
  await userEvent.click(screen.getByRole("button", { name: "清空" }));
  expect(instructions.saveGeneralInstructions).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "确认清空" }));
  expect(instructions.saveGeneralInstructions).toHaveBeenLastCalledWith(1, "");
  expect(api.changeMemory).not.toHaveBeenCalled();
});

it("keeps a conflicting draft visible without overwriting a newer edit", async () => {
  instructions.getGeneralInstructions.mockResolvedValueOnce({ text: "原稿", revision: 2 })
    .mockResolvedValueOnce({ text: "最新版", revision: 3 });
  instructions.saveGeneralInstructions.mockRejectedValue(Object.assign(new Error(), { code: "GENERAL_INSTRUCTIONS_CONFLICT" }));
  render(<MemoryReader onChat={vi.fn()} onSettings={vi.fn()} onSource={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: "通用指令" }));
  const box = await screen.findByLabelText("希望 Mira 遵循的要求");
  fireEvent.change(box, { target: { value: "一".repeat(501) } });
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  fireEvent.change(box, { target: { value: "草稿" } });
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(box).toHaveValue("草稿");
  await userEvent.click(await screen.findByText("放弃草稿并重载"));
  expect(await screen.findByDisplayValue("最新版")).toBeInTheDocument();
  expect(instructions.saveGeneralInstructions).toHaveBeenCalledTimes(1);
});
