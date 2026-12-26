// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VirtuosoMockContext } from "react-virtuoso";
import { expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import type { ChatMessage } from "../core";
import { UChatMessageList, type UChatHistory } from "./UChatMessageList";
import type { UChatMessageFocus } from "./UChatThreadView";

const dimensions = { viewportHeight: 600, itemHeight: 96 };

function page(
  history: UChatHistory,
  focus?: UChatMessageFocus,
  threadId = "A",
  count = 150,
) {
  const messages = Array.from({ length: count - history.olderCount }, (_, i): ChatMessage => {
    const n = i + history.olderCount;
    return {
      id: threadId + n, threadId, parentId: "p" + n, role: "assistant",
      parts: [{ type: "text", text: "Reply " + n }],
      status: "complete", createdAt: "2025-01-01T00:00:00.000Z",
    };
  });
  return (
    <VirtuosoMockContext.Provider value={dimensions}>
      <UChatMessageList
        activeThreadId={threadId}
        messages={messages}
        history={history}
        focus={focus}
        running={false}
        welcome={false}
        loading={false}
      >
        {(message, index, key) => (
          <div data-uchat-message-id={message.id} tabIndex={-1} data-key={key} data-local={index}>
            {message.id}
          </div>
        )}
      </UChatMessageList>
    </VirtuosoMockContext.Provider>
  );
}

function viewport(container: HTMLElement) {
  const element = container.querySelector<HTMLElement>("[data-virtuoso-scroller]")!;
  // jsdom does not implement scroll geometry or Virtuoso's scrollBy.
  Object.defineProperties(element, {
    clientHeight: { value: dimensions.viewportHeight },
    scrollHeight: { value: 150 * dimensions.itemHeight },
    scrollBy: { value: ({ top }: ScrollToOptions) => {
      element.scrollTop += top ?? 0;
    } },
  });
  return element;
}

function history(): UChatHistory {
  return { olderCount: 90, hasOlder: true, loading: false, error: false, loadOlder: vi.fn() };
}

test("only an upward crossing loads a page and a failed request needs an explicit retry", async () => {
  const current = history();
  const { container, rerender } = render(page(current));
  const list = viewport(container);
  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  expect(current.loadOlder).not.toHaveBeenCalled();
  expect(await screen.findByText("A149")).toHaveAttribute("data-local", "59");
  fireEvent.scroll(list, { target: { scrollTop: 1000 } });
  fireEvent.scroll(list, { target: { scrollTop: 1 } });
  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  expect(current.loadOlder).toHaveBeenCalledTimes(1);

  rerender(page({ ...current, loading: true }));
  expect(screen.getByRole("button")).toBeDisabled();
  fireEvent.scroll(list, { target: { scrollTop: 100 } });
  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  rerender(page({ ...current, error: true }));
  fireEvent.scroll(list, { target: { scrollTop: 100 } });
  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  expect(current.loadOlder).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.thread.history.retryOlder") }));
  expect(current.loadOlder).toHaveBeenCalledTimes(2);
});

test("prepending pages preserves the key and reading offset, including the final partial page", async () => {
  const current = history();
  const { container, rerender } = render(page(current));
  const list = viewport(container);
  await screen.findByText("A149");
  fireEvent.scroll(list, { target: { scrollTop: 1000 } });
  fireEvent.scroll(list, { target: { scrollTop: 3 } });
  const key = (await screen.findByText("A90")).dataset.key;
  rerender(page({ ...current, olderCount: 30 }));
  await waitFor(() => expect(list.scrollTop).toBe(60 * dimensions.itemHeight + 3));
  fireEvent.scroll(list);
  expect(await screen.findByText("A90")).toHaveAttribute("data-key", key);
  expect(screen.getByText("A90")).toHaveAttribute("data-local", "60");
  expect(current.loadOlder).toHaveBeenCalledTimes(1);

  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  rerender(page({ ...current, olderCount: 0, hasOlder: false }));
  await waitFor(() => expect(list.scrollTop).toBe(30 * dimensions.itemHeight));
  fireEvent.scroll(list);
  expect(await screen.findByText("A30")).toHaveAttribute("data-local", "30");
  fireEvent.scroll(list, { target: { scrollTop: 0 } });
  expect(screen.queryByRole("button")).toBeNull();
  expect(current.loadOlder).toHaveBeenCalledTimes(2);
});

test("a source request on route entry wins over the initial scroll to the tail", async () => {
  const current = { ...history(), olderCount: 0, hasOlder: false };
  const { container, rerender } = render(page(current));
  viewport(container);
  rerender(page(current, { threadId: "A", requestId: 1, messageId: "A0" }));
  await waitFor(() => expect(screen.getByText("A0")).toHaveFocus());
});

test("offscreen trajectory focus uses the loaded index across prepends, appends and switches", async () => {
  const current = history();
  const { container, rerender } = render(page(current));
  viewport(container);
  expect(await screen.findByText("A149")).toHaveAttribute("data-key", "A:assistant:p149:149");
  const focus = { threadId: "A", requestId: 1, messageId: "A99" };
  rerender(page(current, focus));
  await waitFor(() => expect(screen.getByText("A99")).toHaveFocus());
  const earlier = { ...current, olderCount: 30 };
  rerender(page(earlier, { ...focus, requestId: 2, messageId: "A42" }, "A", 151));
  await waitFor(() => expect(screen.getByText("A42")).toHaveFocus());
  expect(screen.getByText("A42")).toHaveAttribute("data-local", "12");
  rerender(page(history(), focus, "B"));
  expect(await screen.findByText("B149")).toHaveAttribute("data-local", "59");
  expect(screen.queryByText("A42")).toBeNull();
});

test("returning to a thread restores the reading anchor in its expanded window", async () => {
  const current = history();
  const { container, rerender } = render(page(current));
  const list = viewport(container);
  await screen.findByText("A149");
  fireEvent.scroll(list, { target: { scrollTop: 1000 } });
  fireEvent.scroll(list, { target: { scrollTop: 3 } });
  const expanded = { ...current, olderCount: 30 };
  rerender(page(expanded));
  await waitFor(() => expect(list.scrollTop).toBe(60 * dimensions.itemHeight + 3));
  fireEvent.scroll(list);
  const anchor = (await screen.findByText("A90")).closest<HTMLElement>("[data-uchat-item]")!;
  vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -3, 500, 96));
  fireEvent.scroll(list);

  const other = history();
  rerender(page(other, undefined, "B"));
  const otherList = viewport(container);
  fireEvent.scroll(otherList, { target: { scrollTop: 0 } });
  await screen.findByText("B149");
  expect(other.loadOlder).not.toHaveBeenCalled();
  rerender(page(expanded));
  expect(await screen.findByText("A90")).toHaveAttribute("data-local", "60");
  expect(screen.queryByText("A149")).toBeNull();
  expect(current.loadOlder).toHaveBeenCalledTimes(1);
});
