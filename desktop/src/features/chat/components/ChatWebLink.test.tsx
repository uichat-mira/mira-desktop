// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import i18n from "@/shared/i18n";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { registerBrowserWorkbench } from "@/features/browser/workbench/BrowserWorkbenchSurface";
import { ChatWebLink } from "./ChatWebLink";

const external = vi.hoisted(() => vi.fn());
vi.mock("@/shared/platform/desktopRuntime", async (original) => ({
  ...await original<typeof import("@/shared/platform/desktopRuntime")>(),
  openExternalUrl: external,
}));
beforeEach(async () => {
  await i18n.changeLanguage("zh-CN");
  external.mockReset().mockResolvedValue(undefined);
});

const url = "https://example.org/docx/report?a=1#part2";
function mount(native = true, href = url) {
  const runtime = new WorkbenchRuntime();
  runtime.activateSession("chat:thread:one");
  registerBrowserWorkbench(runtime, native);
  render(<WorkbenchRuntimeProvider runtime={runtime}>
    <ChatWebLink threadId="one" href={href}>文档</ChatWebLink>
  </WorkbenchRuntimeProvider>);
  return runtime;
}

it("opens the registered browser once and reuses the same destination only in the active chat", () => {
  const runtime = mount();
  const link = screen.getByRole("link", { name: "文档" });
  expect(link).toHaveAttribute("title", url);
  fireEvent.click(link);
  const tab = runtime.active();
  expect(runtime.store.getState().instances[tab!.id]).toMatchObject({ kind: "browser", payload: { initialUrl: url } });
  runtime.getSurfaceDefinition("browser")?.entry?.openAddress?.("https://example.org/other");
  fireEvent.click(link);
  expect(runtime.active()?.id).toBe(tab?.id);
  expect(runtime.tabs()).toHaveLength(2);
  expect(screen.queryByRole("dialog")).toBeNull();
  runtime.activateSession("chat:thread:two");
  fireEvent.click(link);
  expect(runtime.tabs()).toHaveLength(0);
  expect(external).not.toHaveBeenCalled();
});

it("requires explicit confirmation when the sidebar is unavailable", () => {
  mount(false);
  const link = screen.getByRole("link");
  fireEvent.click(link);
  expect(screen.getByRole("dialog")).toHaveTextContent(url);
  fireEvent.click(screen.getByText("取消"));
  expect(external).not.toHaveBeenCalled();
  fireEvent.click(link);
  fireEvent.click(screen.getByText("打开网页"));
  expect(external).toHaveBeenCalledWith(url);
});

it("respects modifier clicks and the context menu", async () => {
  const runtime = mount();
  const link = screen.getByRole("link");
  fireEvent.click(link, { metaKey: true });
  fireEvent.click(link, { ctrlKey: true });
  expect(external).toHaveBeenCalledTimes(2);
  fireEvent.contextMenu(link);
  fireEvent.click(await screen.findByText("在触界打开"));
  await waitFor(() => expect(runtime.active()?.kind).toBe("browser"));
});

it.each(["javascript:alert(1)", "file:///tmp/doc", "https://user:pw@example.org", location.origin + "/private"])(
  "does not expose a navigable anchor for %s", (href) => {
    mount(true, href);
    expect(screen.queryByRole("link")).toBeNull();
    expect(external).not.toHaveBeenCalled();
  },
);
