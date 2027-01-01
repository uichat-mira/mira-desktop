// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { MemoryChatPreference, MemoryChatRequest, MemoryChatView } from "@ui-chat-mira/core";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { DesktopChatRepository } from "@/features/chat/core/protocol";
import { useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import {
  TrajectoryNavigationProvider,
  useTrajectoryNavigation,
} from "@/features/trajectory/navigation";
import "@/shared/i18n";
import { ApiError, client, ErrorCodes } from "@/shared/lib/request";
import { ChatRuntime, type ChatMessage } from "@/shared/uchat/core";
import { UChatRuntimeProvider } from "@/shared/uchat/ui/react";
import { UChatThreadView } from "@/shared/uchat/ui/UChatThreadView";
import {
  DesktopChatMessageExtensions,
  DesktopChatMessageExtensionsProvider,
} from "./DesktopChatMessageExtensions";
import { MemorySourceNavigation } from "./MemoryChatOutput";

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({ colorTheme: "warm-neutral", themeMode: "light" }),
}));

const original = client.defaults.adapter;
const reply =
  vi.fn<(path: string, body: MemoryChatRequest) => MemoryChatView | Promise<MemoryChatView>>();
const history = vi.fn<(url: string, before?: string) => unknown>();
const activity = {
  kind: "tool",
  toolId: "memory",
  status: "completed",
  conversationId: 1,
  id: "tool:9",
  taskId: 9,
  callId: "a".repeat(64),
  assistantEntryId: 7,
  entryId: 10,
};
const anchor = (value: object): ChatMessage["parts"][number] => ({
  type: "data",
  name: "durable-activity",
  value,
});
const message: ChatMessage = {
  id: "answer",
  threadId: "home",
  role: "assistant",
  status: "complete",
  parentId: "input",
  createdAt: "2026-12-26T10:00:00Z",
  metadata: { agent: { runtime: "durable", runId: "r" } },
  parts: [anchor(activity), { type: "text", text: "好，以后的周报我会先写结论。" }],
};
const target = {
  threadId: message.threadId,
  runId: "r",
  taskId: activity.taskId,
  callId: activity.callId,
};
const remembered = { state: "done", action: "remember", token: "receipt" } as const;
const preview = {
  state: "preview",
  action: "forget",
  token: "before",
  content: "澄灯每分钟 31 次",
  affected: ["两分钟 62 次", "旧排程"],
  retained: ["签名要求"],
} satisfies MemoryChatView;
const source = {
  type: "conversation",
  threadId: "past",
  userMessageId: "old",
  title: "发布计划",
} as const;
const button = (name: string) => screen.getByRole("button", { name });

beforeEach(() => {
  client.defaults.adapter = async (config) => {
    const url = config.url!.split("?")[0];
    const data = url.startsWith("/memory/")
      ? await reply(url, JSON.parse(config.data))
      : await history(url, config.params?.beforeMessageId);
    return {
      data: { success: true, data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
});
afterEach(() => {
  cleanup();
  client.defaults.adapter = original;
  vi.resetAllMocks();
});

function extensions(m = message, key = "A") {
  return (
    <DesktopChatMessageExtensions
      key={key}
      placement="content"
      message={m}
      onPreviewImage={vi.fn()}
      onRequestLayout={vi.fn()}
    />
  );
}

it("ignores copied data, forged arguments, unrelated tools, children, and unbound messages", () => {
  const fake = [
    { type: "text" as const, text: JSON.stringify(activity) },
    anchor({ ...activity, arguments: { token: "fake" } }),
    anchor({ ...activity, toolId: "read" }),
    anchor({ ...activity, parentConversationId: 1, parentTaskId: 2 }),
    anchor({ ...activity, callId: "raw" }),
    anchor({ ...activity, status: "failed" }),
  ];
  const page = render(extensions({ ...message, parts: fake }));
  page.rerender(extensions({ ...message, metadata: {} }));
  page.rerender(extensions({ ...message, role: "user" }));
  expect(reply).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();
});

it("opens a streamed activity once, reads the durable receipt after remount, and never replays a write", async () => {
  reply
    .mockRejectedValueOnce(
      new ApiError({
        success: false,
        message: "Not yet persisted",
        code: ErrorCodes.NOT_FOUND,
        timestamp: message.createdAt,
      }),
    )
    .mockResolvedValueOnce(remembered)
    .mockResolvedValueOnce({ state: "undone", action: "remember" })
    .mockResolvedValueOnce({ state: "undone", action: "remember" });
  const streaming = {
    ...message,
    status: "streaming" as const,
    parts: [anchor(activity), anchor(activity)],
  };
  const page = render(extensions(streaming));
  await waitFor(() => expect(reply).toHaveBeenCalledOnce());
  page.rerender(extensions({ ...streaming, parts: [...streaming.parts, ...message.parts] }));
  expect(screen.queryByText("已记住")).toBeNull();
  page.rerender(extensions());
  await screen.findByText("已记住");
  const user = userEvent.setup();
  await user.tab();
  expect(document.activeElement).toBe(button("撤销"));
  await user.keyboard("{Enter}");
  await screen.findByText("已撤销");
  expect(screen.queryByRole("button")).toBeNull();
  page.unmount();
  render(extensions());
  await screen.findByText("已撤销");
  expect(reply.mock.calls).toEqual([
    ["/memory/chat/open", { target }],
    ["/memory/chat/open", { target }],
    ["/memory/chat/undo", { target, token: "receipt" }],
    ["/memory/chat/open", { target }],
  ]);
});

const correction = {
  state: "scope",
  action: "correct",
  previousContent: "原图交付使用无损格式",
  content: "原图交付使用压缩格式",
  token: "scope",
} satisfies MemoryChatView;

it.each([
  ["仅这次", "once", "none"],
  ["取消", "cancel", "cancelled"],
  ["更新这条记忆", "apply", "done"],
] as const)("shows the current and proposed values before %s", async (label, command, state) => {
  reply.mockResolvedValueOnce(correction).mockResolvedValueOnce({ action: "correct", state });
  render(extensions());
  const action = await screen.findByRole("button", { name: label });
  expect(screen.getByText("要更新这条共享记忆吗？")).toBeVisible();
  expect(screen.getByText(correction.previousContent)).toBeVisible();
  expect(screen.getByText(correction.content)).toBeVisible();
  expect(screen.queryByText("已更新")).toBeNull();
  fireEvent.click(action);
  await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
  expect(!!screen.queryByText("已更新")).toBe(command === "apply");
  expect(reply.mock.calls).toEqual([
    ["/memory/chat/open", { target }],
    ["/memory/chat/" + command, { target, token: "scope" }],
  ]);
});

it("uses the new token after choosing a target and clears both values on expiry", async () => {
  reply
    .mockResolvedValueOnce({
      state: "choose",
      action: "correct",
      token: "choose",
      choices: [
        { id: "print", content: "印刷稿须用矢量图" },
        { id: "original", content: correction.previousContent },
      ],
    })
    .mockResolvedValueOnce(correction)
    .mockResolvedValueOnce({ state: "expired", action: "correct" });
  render(extensions());
  fireEvent.click(await screen.findByRole("button", { name: correction.previousContent }));
  const apply = await screen.findByRole("button", { name: "更新这条记忆" });
  expect(screen.queryByText("印刷稿须用矢量图")).toBeNull();
  expect(screen.getByText(correction.previousContent)).toBeVisible();
  expect(screen.getByText(correction.content)).toBeVisible();
  fireEvent.click(apply);
  await screen.findByText("操作已失效");
  expect(screen.queryByText(correction.previousContent)).toBeNull();
  expect(screen.queryByText(correction.content)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(reply.mock.calls.slice(1)).toEqual([
    ["/memory/chat/select", { target, token: "choose", choice: "original" }],
    ["/memory/chat/apply", { target, token: correction.token }],
  ]);
});

it.each(["previousContent", "content", "token"] as const)(
  "does not offer an update if the host omits %s",
  async (field) => {
    reply.mockResolvedValueOnce({ ...correction, [field]: undefined });
    render(extensions());
    await screen.findByText("操作已失效");
    expect(screen.queryByRole("button")).toBeNull();
    expect(reply).toHaveBeenCalledOnce();
  },
);

it("displays related memories as read-only when saving a separate requirement", async () => {
  const related = [
    { id: "a", content: "航次计划出发前先确认" },
    { id: "b", content: "航次计划附天气报告" },
  ];
  reply
    .mockResolvedValueOnce({
      action: "remember",
      state: "scope",
      choices: related,
      content: "以后航次计划列出备选路线",
      token: "add",
    })
    .mockResolvedValueOnce(remembered)
    .mockResolvedValueOnce({ state: "undone", action: "remember" });
  render(extensions());
  const save = await screen.findByRole("button", { name: "单独记住" });
  expect(screen.getByText("要把这条要求单独存为共享记忆吗？原有约定会保留。")).toBeVisible();
  for (const { content } of related) {
    expect(screen.getByText(content)).toBeVisible();
    expect(screen.queryByRole("button", { name: content })).toBeNull();
  }
  expect(screen.getByText("以后航次计划列出备选路线")).toBeVisible();
  expect(screen.queryByRole("button", { name: "更新这条记忆" })).toBeNull();
  fireEvent.click(save);
  await screen.findByText("已记住");
  fireEvent.click(button("撤销"));
  await screen.findByText("已撤销");
  expect(reply.mock.calls).toEqual([
    ["/memory/chat/open", { target }],
    ["/memory/chat/apply", { target, token: "add" }],
    ["/memory/chat/undo", { target, token: "receipt" }],
  ]);
});

it("can cancel an independent proposal without a matched memory", async () => {
  reply
    .mockResolvedValueOnce({
      action: "remember",
      state: "scope",
      content: "交付时附上里程表",
      token: "independent",
    })
    .mockResolvedValueOnce({ action: "remember", state: "cancelled" });
  render(extensions());
  await screen.findByRole("button", { name: "单独记住" });
  fireEvent.click(button("取消"));
  await screen.findByText("已取消");
  expect(reply).toHaveBeenLastCalledWith("/memory/chat/cancel", { target, token: "independent" });
});

it("selects a target, displays both sides of impact, and cancels when the preview has changed", async () => {
  reply
    .mockResolvedValueOnce({
      action: "forget",
      state: "choose",
      token: "choices",
      choices: [
        { id: "a", content: "澄灯" },
        { id: "b", content: "青汀" },
      ],
    })
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({
      ...preview,
      token: "after",
      changed: true,
      content: "澄灯每分钟 40 次",
    })
    .mockResolvedValueOnce({ action: "forget", state: "cancelled" });
  render(extensions());
  fireEvent.click(await screen.findByRole("button", { name: "澄灯" }));
  await screen.findByText(/澄灯每分钟 31 次/);
  screen.getByText(/两分钟 62 次、旧排程/);
  screen.getByText(/签名要求/);
  screen.getByText(/原聊天仍然保留/);
  expect(screen.queryByText("已忘记")).toBeNull();
  fireEvent.click(button("忘记"));
  await screen.findByText(/记忆已变化/);
  screen.getByText(/澄灯每分钟 40 次/);
  fireEvent.click(button("取消"));
  await screen.findByText("已取消");
  expect(reply.mock.calls.slice(1)).toEqual([
    ["/memory/chat/select", { target, token: "choices", choice: "a" }],
    ["/memory/chat/confirm", { target, token: "before" }],
    ["/memory/chat/cancel", { target, token: "after" }],
  ]);
});

it("locks double confirmation and removes expired undo", async () => {
  const answer = Promise.withResolvers<MemoryChatView>();
  reply
    .mockResolvedValueOnce(preview)
    .mockReturnValueOnce(answer.promise)
    .mockResolvedValueOnce({ action: "forget", state: "expired" });
  render(extensions());
  const confirm = await screen.findByRole("button", { name: "忘记" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("已忘记")).toBeNull();
  await act(async () => answer.resolve({ action: "forget", state: "done", token: "one" }));
  await screen.findByText("已忘记");
  fireEvent.click(button("撤销"));
  await screen.findByText("操作已失效");
  expect(screen.queryByRole("button")).toBeNull();
});

it("retries an explicit failure but only reads the result of a lost reply", async () => {
  reply
    .mockResolvedValueOnce({ action: "remember", state: "failed", token: "retry" })
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValueOnce(remembered);
  render(extensions());
  await screen.findByText("这次没能记住");
  fireEvent.click(button("重试"));
  await screen.findByText("暂时无法确认结果");
  fireEvent.click(button("重试"));
  await screen.findByText("已记住");
  expect(reply.mock.calls.slice(1)).toEqual([
    ["/memory/chat/retry", { target, token: "retry" }],
    ["/memory/chat/open", { target }],
  ]);
});

it("never turns invisible actions into long-term receipts on settlement", async () => {
  reply.mockResolvedValue({ state: "none", action: "remember" });
  const page = render(extensions({ ...message, status: "streaming" }));
  await waitFor(() => expect(reply).toHaveBeenCalledOnce());
  page.rerender(extensions());
  expect(reply).toHaveBeenCalledOnce();
  expect(screen.queryByRole("group")).toBeNull();
});

it("reports undo failures accurately, then retries with the new token", async () => {
  reply
    .mockResolvedValueOnce(remembered)
    .mockResolvedValueOnce({
      state: "failed",
      action: "remember",
      retry: "undo",
      token: "undo-retry",
    })
    .mockResolvedValueOnce({ state: "undone", action: "remember" });
  render(extensions());
  fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
  await screen.findByText("这次没能撤销");
  fireEvent.click(button("重试"));
  await screen.findByText("已撤销");
  expect(reply).toHaveBeenLastCalledWith("/memory/chat/retry", { target, token: "undo-retry" });
});

it("isolates delayed replies across thread switches and account remounts", async () => {
  const delayed = Promise.withResolvers<MemoryChatView>();
  reply
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce({ state: "source", action: "source", source: { type: "manual" } })
    .mockResolvedValueOnce({ state: "missing", action: "source" });
  const page = render(extensions());
  await waitFor(() => expect(reply).toHaveBeenCalledOnce());
  page.rerender(extensions({ ...message, threadId: "other" }));
  await screen.findByText("由你手动记下");
  page.rerender(extensions({ ...message, threadId: "other" }, "B"));
  await screen.findByText("原话已不可用");
  await act(async () => delayed.resolve(remembered));
  expect(screen.queryByText("已记住")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

const preferenceView = (...preferences: MemoryChatPreference[]): MemoryChatView => ({
  state: "preferences",
  action: "remember",
  preferences,
});
const nickname: MemoryChatPreference = {
  content: "以后叫我小船",
  state: "pending",
  scope: "choose",
  persona: "希尔薇",
  token: "nickname",
};

it.each([
  ["仅当前人格", "persona", "仅「希尔薇」使用"],
  ["所有人格", "shared", "已记住"],
  ["仅这次", "once", null],
] as const)("uses the keyboard and the fragment token for %s", async (label, scope, result) => {
  const once = scope === "once";
  reply
    .mockResolvedValueOnce(preferenceView(nickname))
    .mockResolvedValueOnce(preferenceView(once
      ? { ...nickname, state: "once" }
      : { ...nickname, state: "done", scope, token: "undo", persona: scope === "persona" ? nickname.persona : undefined },
    ))
    .mockResolvedValueOnce(preferenceView({ ...nickname, state: "undone", token: undefined }));
  render(extensions());
  await screen.findByText("当前人格 · 希尔薇");
  screen.getByText("已单独设置的人格保留自己的约定。");
  const user = userEvent.setup();
  button(label).focus();
  await user.keyboard("{Enter}");
  expect(reply.mock.calls[1]).toEqual(once
    ? ["/memory/chat/once", { target, token: "nickname" }]
    : ["/memory/chat/select", { target, token: "nickname", choice: scope }]);
  if (!result) {
    await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
    return;
  }
  await screen.findByText(result);
  fireEvent.click(button("撤销"));
  await screen.findByText("已撤销");
  expect(reply).toHaveBeenLastCalledWith("/memory/chat/undo", { target, token: "undo" });
  expect(screen.queryByRole("button")).toBeNull();
});

it("binds each mixed fragment separately, shows partial failure and reads fresh references after a lost reply", async () => {
  const named = { ...nickname, scope: "persona", content: "只有希尔薇叫我小船" } as const;
  const report = { state: "pending", scope: "shared", content: "周报先写结论", token: "report" } as const;
  const saved = { ...named, state: "done", token: "saved" } as const;
  const failed = { ...report, state: "failed", retry: "commit", token: "retry" } as const;
  const writing = Promise.withResolvers<MemoryChatView>();
  reply
    .mockResolvedValueOnce(preferenceView(named, report))
    .mockReturnValueOnce(writing.promise)
    .mockResolvedValueOnce(preferenceView(saved, failed))
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(preferenceView({ ...saved, token: "latest" }, { ...report, state: "done", token: undefined }))
    .mockResolvedValueOnce(preferenceView({ ...saved, state: "expired", token: undefined }, { ...report, state: "done", token: undefined }));
  render(extensions());
  await screen.findByText("只为「希尔薇」保存这条约定？");
  expect(screen.queryByRole("button", { name: "所有人格" })).toBeNull();
  const confirm = (name: string) => within(screen.getByRole("group", { name })).getByRole("button", { name: "确认" });
  const first = confirm(named.content);
  fireEvent.click(first);
  fireEvent.click(first);
  expect(confirm(report.content)).toBeDisabled();
  await act(async () => writing.resolve(preferenceView(saved, { ...report, token: "fresh" })));
  fireEvent.click(confirm(report.content));
  await screen.findByText("这条约定未保存");
  screen.getByText("仅「希尔薇」使用");
  expect(screen.queryByText("已记住")).toBeNull();
  fireEvent.click(button("重试"));
  await screen.findByText("暂时无法确认结果");
  expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
  fireEvent.click(button("重试"));
  await screen.findByText("已记住");
  fireEvent.click(button("撤销"));
  await screen.findByText("操作已失效");
  expect(screen.queryByRole("button")).toBeNull();
  expect(reply.mock.calls).toEqual([
    ["/memory/chat/open", { target }],
    ["/memory/chat/select", { target, token: "nickname", choice: "persona" }],
    ["/memory/chat/select", { target, token: "fresh", choice: "shared" }],
    ["/memory/chat/retry", { target, token: "retry" }],
    ["/memory/chat/open", { target }],
    ["/memory/chat/undo", { target, token: "latest" }],
  ]);
});

it("does not silently retarget an old receipt or retain private preference controls on access loss", async () => {
  reply
    .mockResolvedValueOnce(preferenceView(nickname))
    .mockResolvedValueOnce(preferenceView({ ...nickname, state: "expired", token: undefined }))
    .mockResolvedValueOnce(preferenceView({ ...nickname, persona: undefined, token: "new" }))
    .mockRejectedValueOnce(new ApiError({
      success: false, code: ErrorCodes.FORBIDDEN, message: "Access revoked", timestamp: message.createdAt,
    }));
  const page = render(extensions());
  fireEvent.click(await screen.findByRole("button", { name: "仅当前人格" }));
  await screen.findByText("操作已失效");
  expect(screen.queryByText(/希尔薇/)).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  page.unmount();
  render(extensions());
  const shared = await screen.findByRole("button", { name: "所有人格" });
  expect(screen.queryByRole("button", { name: "仅当前人格" })).toBeNull();
  fireEvent.click(shared);
  await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
  expect(screen.queryByText(nickname.content)).toBeNull();
  expect(reply.mock.calls.slice(2)).toEqual([
    ["/memory/chat/open", { target }],
    ["/memory/chat/select", { target, token: "new", choice: "shared" }],
  ]);
});

it("labels each undo with its own fragment and undoes just that fragment", async () => {
  const saved = { ...nickname, scope: "persona", state: "done" } as const;
  const shared = { content: "周报先写结论", scope: "shared", state: "done", token: "weekly" } as const;
  reply
    .mockResolvedValueOnce(preferenceView(saved, shared))
    .mockResolvedValueOnce(preferenceView(saved, { ...shared, state: "undone", token: undefined }));
  render(extensions());
  const [personaUndo, sharedUndo] = await screen.findAllByRole("button", { name: "撤销" });
  expect(personaUndo).toHaveAccessibleDescription(nickname.content);
  expect(sharedUndo).toHaveAccessibleDescription(shared.content);
  fireEvent.click(sharedUndo);
  await screen.findByText("已撤销");
  expect(button("撤销")).toHaveAccessibleDescription(nickname.content);
  expect(reply).toHaveBeenLastCalledWith("/memory/chat/undo", { target, token: "weekly" });
});

it("distinguishes inherited and disabled addresses from forgetting a fact", async () => {
  reply
    .mockResolvedValueOnce(preferenceView({
      ...nickname, scope: "persona", content: "不用昵称", addressMode: "none",
    }))
    .mockResolvedValueOnce(preferenceView({
      ...nickname, scope: "persona", content: "不用昵称", addressMode: "none", state: "done", token: "restore",
    }))
    .mockResolvedValueOnce(preferenceView({
      ...nickname, scope: "persona", content: "不用昵称", addressMode: "inherit", state: "undone", token: undefined,
    }));
  render(extensions());
  await screen.findByText("不使用昵称");
  fireEvent.click(button("确认"));
  fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
  await screen.findByText(/沿用通用称呼/);
  expect(screen.queryByText("已忘记")).toBeNull();
  expect(screen.queryByText(/不使用昵称/)).toBeNull();
});

it("keeps a local answer as the copy source beside a fact and a cancellable preference", async () => {
  const copyText = { current: null as string | null };
  const marker = "仅本机展示的正文";
  const local = { ...activity, taskId: 10, id: "tool:10", callId: "b".repeat(64),
    toolId: "mcp:mira-id-" + "a".repeat(64) + ":tool:search" };
  const fact = { ...activity, taskId: 11, id: "tool:11", callId: "c".repeat(64) };
  const answer = {
    ...message,
    metadata: { agent: { runtime: "durable", runId: "r", status: "completed" } },
    parts: [...message.parts, anchor(local), anchor(fact)],
  };
  history.mockReturnValue({ threadId: message.threadId, messageId: message.id, text: marker });
  reply.mockImplementation((path, body) => {
    if (body.target.taskId === fact.taskId) return remembered;
    return preferenceView({
      ...nickname, scope: "persona", state: path.endsWith("/cancel") ? "cancelled" : "pending",
    });
  });
  render(<DesktopChatMessageExtensions
    placement="content" message={answer} copyText={copyText} onPreviewImage={vi.fn()}
  />);
  await screen.findByText(marker);
  await screen.findByText("已记住");
  fireEvent.click(await screen.findByRole("button", { name: "取消" }));
  await screen.findByText("已取消");
  expect(reply).toHaveBeenLastCalledWith("/memory/chat/cancel", { target, token: "nickname" });
  screen.getByText("已记住");
  expect(copyText.current).toBe(marker);
  expect(JSON.stringify(answer)).not.toContain(marker);
  expect(JSON.stringify(answer)).not.toContain(nickname.content);
});

function Thread() {
  const navigation = useTrajectoryNavigation();
  const thread = useChatRuntimeSelector(
    (state) => state.threads.find((t) => t.id === state.activeThreadId)!,
  );
  return (
    <MemorySourceNavigation.Provider value={navigation?.locateSource}>
      <DesktopChatMessageExtensionsProvider threadId={thread.id} onRequestTts={vi.fn()}>
        <UChatThreadView
          activeThreadId={thread.id}
          focus={navigation?.focus}
          title={thread.title}
          messages={thread.messages}
          composer={{ text: "", attachments: [] }}
          runStatus={{ type: "idle" }}
          threadStatus="ready"
          capabilities={{}}
          placeholder="Type"
          isSendDisabled={false}
          onComposerTextChange={vi.fn()}
          onComposerAttachmentsChange={vi.fn()}
          onSend={vi.fn()}
          onComposerAction={vi.fn()}
          threadContextTags={[]}
          resolveAttachmentSource={(s) => s}
          slots={{ MessageExtensions: DesktopChatMessageExtensions }}
        />
      </DesktopChatMessageExtensionsProvider>
    </MemorySourceNavigation.Provider>
  );
}

async function showSource(role: string, click = true) {
  const run = vi.fn();
  const chat = new ChatRuntime({
    repository: new DesktopChatRepository(() => undefined),
    runDriver: { run },
  });
  const workbench = new WorkbenchRuntime();
  const createdAt = message.createdAt;
  chat.store
    .getState()
    .upsertThread({
      id: "home",
      title: "本次聊天",
      createdAt,
      updatedAt: createdAt,
      messages: [message],
    });
  chat.store.getState().markHydrated("home");
  await chat.selectThread("home");
  chat.setComposerText("原草稿");
  workbench.activateSession(chatWorkbenchThreadSessionId("home"));
  reply.mockResolvedValue({ state: "source", action: "source", source });
  history.mockImplementation((_, before) => ({
    id: "past",
    title: "发布计划",
    createdAt,
    updatedAt: createdAt,
    status: "active",
    messageCount: 2,
    messages: before
      ? [{ id: "old", role, createdAt, parts: [{ type: "text", text: "周报请先写结论。" }] }]
      : [
          {
            id: "newer",
            role: "assistant",
            createdAt,
            parts: [{ type: "text", text: "好的。" }],
          },
        ],
    historyPage: before ? {} : { previousMessageId: "old" },
  }));
  render(
    <MemoryRouter>
      <WorkbenchRuntimeProvider runtime={workbench}>
        <UChatRuntimeProvider runtime={chat}>
          <TrajectoryNavigationProvider>
            <Thread />
          </TrajectoryNavigationProvider>
        </UChatRuntimeProvider>
      </WorkbenchRuntimeProvider>
    </MemoryRouter>,
  );
  if (click) fireEvent.click(await screen.findByRole("button", { name: "查看原话" }));
  return { chat, workbench, run };
}

it("opens the exact original user message on an older page in UChat without sending or losing the draft", async () => {
  const { chat, workbench, run } = await showSource("user");
  await waitFor(() =>
    expect(document.activeElement).toHaveAttribute("data-uchat-message-id", "old"),
  );
  expect(history.mock.calls).toEqual([
    ["/threads/past", undefined],
    ["/threads/past", "newer"],
  ]);
  expect(workbench.getActiveSessionId()).toBe(chatWorkbenchThreadSessionId("past"));
  expect(run).not.toHaveBeenCalled();
  await act(async () => {
    await chat.selectThread("home");
  });
  expect(chat.getState().composer.text).toBe("原草稿");
});

it("checks the source again before opening a removed conversation", async () => {
  reply
    .mockResolvedValueOnce({ state: "source", action: "source", source })
    .mockResolvedValueOnce({ state: "missing", action: "source" });
  const { chat } = await showSource("user");
  await screen.findByText("原话已不可用");
  expect(history).not.toHaveBeenCalled();
  expect(chat.getState().activeThreadId).toBe("home");
  expect(reply.mock.calls).toEqual([
    ["/memory/chat/open", { target }],
    ["/memory/chat/open", { target }],
  ]);
});

it("leaves the current conversation in place if the claimed source is not a user message", async () => {
  const { chat, workbench } = await showSource("assistant");
  await screen.findByText("原话已不可用");
  expect(chat.getState().activeThreadId).toBe("home");
  expect(workbench.getActiveSessionId()).toBe(chatWorkbenchThreadSessionId("home"));
});

it("leaves keyboard focus at the original answer if only this turn is selected", async () => {
  reply
    .mockResolvedValueOnce(correction)
    .mockResolvedValueOnce({ state: "none", action: "correct" });
  const { chat } = await showSource("user", false);
  const user = userEvent.setup();
  (await screen.findByRole("button", { name: "仅这次" })).focus();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(document.activeElement).toHaveAttribute("data-uchat-message-id", message.id),
  );
  expect(chat.getState().composer.text).toBe("原草稿");
  expect(screen.queryByRole("group", { name: "记忆" })).toBeNull();
});

it("does not hijack a newer workbench session when a history page arrives late", async () => {
  const pending = Promise.withResolvers<unknown>();
  history.mockReturnValueOnce(pending.promise);
  const { chat, workbench } = await showSource("user");
  await waitFor(() => expect(history).toHaveBeenCalledOnce());
  act(() => workbench.activateSession(chatWorkbenchThreadSessionId("elsewhere")));
  const createdAt = message.createdAt;
  await act(async () => {
    pending.resolve({
      id: "past",
      title: "发布计划",
      createdAt,
      updatedAt: createdAt,
      status: "active",
      messages: [{ id: "old", role: "user", createdAt, parts: [{ type: "text", text: "原话" }] }],
    });
  });
  expect(workbench.getActiveSessionId()).toBe(chatWorkbenchThreadSessionId("elsewhere"));
  expect(chat.getState().activeThreadId).toBe("home");
  expect(screen.queryByText("原话已不可用")).toBeNull();
});

it("removes all old actions when the host revokes memory access", async () => {
  reply.mockResolvedValueOnce(remembered).mockRejectedValueOnce(
    new ApiError({
      success: false,
      code: "MEMORY_UNAVAILABLE",
      message: "Unavailable",
      timestamp: message.createdAt,
    }),
  );
  render(extensions());
  fireEvent.click(await screen.findByRole("button", { name: "撤销" }));
  await waitFor(() => expect(screen.queryByRole("group", { name: "记忆" })).toBeNull());
  expect(screen.queryByRole("button")).toBeNull();
  expect(reply).toHaveBeenCalledTimes(2);
});
