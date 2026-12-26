// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceFileTarget, WorkspaceFileView } from "@ui-chat-mira/core";
import { AppChatRuntimeProvider } from "@/features/chat/core/runtime";
import type { Thread } from "@/shared/api/thread";
import { client } from "@/shared/lib/request";
import { clearSessionFromStorage, writeSessionToStorage } from "@/shared/lib/sessionStorage";
import { ScheduleSource, ScheduleSourceSummary } from "./ScheduleSource";

const original = client.defaults.adapter;
const thread: Pick<Thread, "id" | "title" | "workspaceId" | "status"> = {
  id: "thread",
  title: "周报",
  workspaceId: "team",
  status: "active",
};
const workspace = { id: "team", name: "编辑部", rootPath: "/private/folder", status: "active" };
const scopeKey = "a".repeat(64);
const target = (relativePath: string): WorkspaceFileTarget => ({
  source: { threadId: thread.id },
  scopeKey,
  relativePath,
});
const file = target("drafts/report.md");
const text: WorkspaceFileView = {
  target: file,
  node: { kind: "file", relativePath: file.relativePath },
  preview: { kind: "text", text: "PRIVATE-FILE-BODY" },
};
function directory(relativePath: string, entries: WorkspaceFileView["entries"]): WorkspaceFileView {
  return { target: target(relativePath), node: { kind: "directory", relativePath }, entries };
}

const index = vi.fn(() => [thread]);
const folders = vi.fn(() => [workspace]);
const files = vi.fn<(params: Record<string, string>) => WorkspaceFileView | Promise<WorkspaceFileView>>();
const changed = vi.fn();
const requests: string[] = [];

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal("desktopRuntime", {
    hostKind: "electron",
    platform: "darwin",
    backendUrl: "",
    isPackaged: false,
  });
  files.mockImplementation(({ relativePath }) => {
    if (relativePath === ".") return directory(".", [{ kind: "directory", relativePath: "drafts" }]);
    if (relativePath === "drafts")
      return directory("drafts", [{ kind: "file", relativePath: file.relativePath }]);
    return text;
  });
  client.defaults.adapter = async (config) => {
    const path = config.url!.split("?")[0];
    requests.push(path);
    let data: unknown;
    if (path === "/threads") data = index();
    if (path === "/chat-workspaces") data = folders();
    if (path === "/threads/thread/workspace-files") data = await files(config.params);
    return {
      data: { success: data !== undefined, data },
      status: 200,
      statusText: "OK",
      headers: {},
      config,
    };
  };
});
afterEach(() => {
  cleanup();
  clearSessionFromStorage();
  client.defaults.adapter = original;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function Draft() {
  const [value, setValue] = useState<WorkspaceFileTarget>();
  return (
    <ScheduleSource
      required
      value={value}
      onChange={(next) => {
        changed(next);
        setValue(next);
      }}
    />
  );
}
function app(id = 1, child = <Draft />) {
  writeSessionToStorage({ token: "owner-" + id, user: { id, username: "test", role: "user" } });
  return <AppChatRuntimeProvider sessionKey={id}>{child}</AppChatRuntimeProvider>;
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const option = async (name: string) => fireEvent.click(await screen.findByRole("option", { name }));
async function toFile() {
  click("选择文件");
  await option(thread.title);
  await option("drafts");
  return screen.findByRole("option", { name: "report.md" });
}

it("navigates by keyboard, validates only the chosen file, and keeps the body and root out of the draft", async () => {
  render(app());
  await waitFor(() => expect(requests).toEqual(["/threads"]));
  click("选择文件");
  const search = await screen.findByRole("combobox", { name: "搜索工作区或对话" });
  fireEvent.change(search, { target: { value: workspace.name } });
  fireEvent.keyDown(search, { key: "Enter" });
  await option("drafts");
  await screen.findByRole("option", { name: "report.md" });
  expect(files.mock.calls.map(([request]) => request.view)).toEqual(["children", "children"]);
  const filter = await screen.findByRole("combobox", { name: "搜索当前目录" });
  fireEvent.change(filter, { target: { value: "report" } });
  fireEvent.keyDown(filter, { key: "Enter" });
  await screen.findByText(file.relativePath);
  expect(files).toHaveBeenLastCalledWith({ view: "preview", scopeKey, relativePath: file.relativePath });
  expect(changed.mock.calls).toEqual([[file]]);
  expect(screen.getByText(/编辑部 · 周报/)).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("PRIVATE-FILE-BODY");
  expect(document.body).not.toHaveTextContent(workspace.rootPath);
  expect(requests).toEqual([
    "/threads",
    "/chat-workspaces",
    ...Array(3).fill("/threads/thread/workspace-files"),
  ]);
  click("更换");
  click("取消选择");
  expect(screen.getByText(file.relativePath)).toBeInTheDocument();
  click("移除");
  expect(changed).toHaveBeenLastCalledWith(undefined);
  expect(screen.queryByText(file.relativePath)).not.toBeInTheDocument();
});

it("keeps search shortcuts local to the picker inside a form", async () => {
  const submit = vi.fn();
  const user = userEvent.setup();
  render(
    app(
      1,
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Draft />
        <button type="submit">下一步</button>
      </form>,
    ),
  );
  click("选择文件");
  const search = await screen.findByRole("combobox");
  await user.type(search, "zz{Enter}{Escape}");
  expect(screen.getByRole("button", { name: "选择文件" })).toHaveFocus();
  expect(submit).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  expect(files).not.toHaveBeenCalled();
});

it("shows the confirmed location without reading the file or opening the source conversation", async () => {
  render(app(1, <ScheduleSourceSummary value={file} />));
  expect(await screen.findByText(/编辑部 · 周报/)).toHaveTextContent(file.relativePath);
  expect(requests).toEqual(["/threads", "/chat-workspaces"]);
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("shows how to get started without creating a conversation or granting access", async () => {
  index.mockReturnValueOnce([]);
  render(app());
  click("选择文件");
  expect(await screen.findByText(/创建对话/)).toBeInTheDocument();
  expect(requests).toEqual(["/threads"]);
});

it("selects an existing private folder without listing other workspaces", async () => {
  index.mockReturnValueOnce([{ ...thread, workspaceId: null }]);
  render(app());
  fireEvent.click(await toFile());
  expect(await screen.findByText(/对话专属工作区 · 周报/)).toHaveTextContent(file.relativePath);
  expect(folders).not.toHaveBeenCalled();
  expect(changed).toHaveBeenCalledWith(file);
});

it("retries a missing workspace index without reading any files", async () => {
  folders.mockImplementationOnce(() => {
    throw new Error("offline");
  });
  render(app());
  click("选择文件");
  await screen.findByRole("alert");
  click("重试");
  await screen.findByRole("option", { name: thread.title });
  expect(folders).toHaveBeenCalledTimes(2);
  expect(files).not.toHaveBeenCalled();
});

it("limits navigation to direct children and reuses the signed scope on the way back", async () => {
  render(app());
  files.mockReturnValueOnce(
    directory(".", [
      { kind: "directory", relativePath: "drafts" },
      ...["..", ".", "../outside", "/root", "skip/child", "a\\file", " space"].map((relativePath) => ({
        kind: "file" as const,
        relativePath,
      })),
    ]),
  );
  click("选择文件");
  await option(thread.title);
  await screen.findByRole("option", { name: "drafts" });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  await option("drafts");
  await screen.findByRole("option", { name: "report.md" });
  click("返回");
  await screen.findByRole("option", { name: "drafts" });
  expect(files).toHaveBeenLastCalledWith({ view: "children", scopeKey, relativePath: "." });
  expect(changed).not.toHaveBeenCalled();
});

it.each([
  ["binary", { ...text, preview: { kind: "unsupported" } }],
  ["another scope", { ...text, target: { ...file, scopeKey: "b".repeat(64) } }],
  ["another thread", { ...text, target: { ...file, source: { threadId: "other" } } }],
  ["another file", { ...text, target: target("../other") }],
  ["directory", { ...text, node: { kind: "directory", relativePath: file.relativePath } }],
] as const)("never confirms a response for %s", async (_, response) => {
  render(app());
  const item = await toFile();
  files.mockReturnValueOnce(response);
  fireEvent.click(item);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(changed).not.toHaveBeenCalled();
});

it("keeps a failed folder read recoverable without displaying sensitive diagnostics", async () => {
  render(app());
  files.mockRejectedValueOnce(new Error(workspace.rootPath));
  click("选择文件");
  await option(thread.title);
  expect(await screen.findByRole("alert")).not.toHaveTextContent(workspace.rootPath);
  await option(thread.title);
  expect(await screen.findByRole("option", { name: "drafts" })).toBeInTheDocument();
});

it("discards an old preview after switching accounts and returning to the first account", async () => {
  const page = render(app());
  const item = await toFile();
  let finish!: (value: WorkspaceFileView) => void;
  const pending = new Promise<WorkspaceFileView>((resolve) => {
    finish = resolve;
  });
  files.mockReturnValueOnce(pending);
  fireEvent.click(item);
  await waitFor(() => expect(files).toHaveBeenCalledTimes(3));
  page.rerender(app(2));
  await waitFor(() => expect(index).toHaveBeenCalledTimes(2));
  page.rerender(app());
  await waitFor(() => expect(index).toHaveBeenCalledTimes(3));
  await act(async () => {
    finish(text);
    await pending;
  });
  expect(changed).not.toHaveBeenCalled();
  expect(screen.queryByText(file.relativePath)).not.toBeInTheDocument();
});
