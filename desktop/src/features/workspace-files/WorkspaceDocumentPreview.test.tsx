// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, test, vi } from "vitest";
import mammoth from "mammoth/mammoth.browser.min.js";
import i18n from "@/shared/i18n";
import { WorkspaceDocumentPreview } from "./WorkspaceDocumentPreview";

vi.mock("mammoth/mammoth.browser.min.js", () => ({
  default: { convertToHtml: vi.fn() },
}));
beforeAll(async () => { await i18n.changeLanguage("en-US"); });

const convert = vi.mocked(mammoth.convertToHtml);
const word = (text: string) => (
  <WorkspaceDocumentPreview preview={{ kind: "document", format: "docx", base64: btoa(text) }} />
);

test("Word keeps embedded raster images and strips executable or remote content", async () => {
  convert.mockResolvedValueOnce({
    value: '<p onclick="bad()">中文</p><script>bad()</script><a href="file:///tmp">link</a>' +
      '<img src="https://example.invalid/x"><img src="data:image/svg+xml;base64,AA==">' +
      '<img src="data:image/png;base64,AA==" onerror="bad()">',
    messages: [],
  });
  const { container } = render(word("sample"));
  await screen.findByText("中文");
  expect(container.querySelector("script,a,[onclick],[onerror]")).toBeNull();
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector("img")?.src).toBe("data:image/png;base64,AA==");
  expect(convert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ externalFileAccess: false }));
});

test("late results cannot replace a newer document", async () => {
  let finish!: () => void;
  convert.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ value: "<p>old</p>", messages: [] });
  })).mockResolvedValueOnce({ value: "<p>new</p>", messages: [] });
  const { rerender } = render(word("first"));
  await waitFor(() => expect(finish).toBeDefined());
  rerender(word("second"));
  await screen.findByText("new");
  await act(async () => { finish(); });
  expect(screen.queryByText("old")).toBeNull();
  expect(screen.getByText("new")).toBeTruthy();
});

test("a corrupt document shows a visible failure", async () => {
  convert.mockRejectedValueOnce(new Error("invalid zip"));
  render(word("corrupt"));
  await screen.findByText("Preview failed");
});
