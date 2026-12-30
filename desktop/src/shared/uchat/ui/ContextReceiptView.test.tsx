// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterAll, beforeEach, expect, test } from "vitest";
import type { ContextReceipt } from "@ui-chat-mira/core/durable-events";
import { ThemeProvider } from "@/app/providers/ThemeProvider";
import i18n from "@/shared/i18n";
import { UChatThreadView } from "./UChatThreadView";
import type { ChatMessagePart } from "../core";

beforeEach(async () => { await i18n.changeLanguage("en-US"); });
afterAll(async () => { await i18n.changeLanguage("zh-CN"); });

const receipt: ContextReceipt = {
  window: 65536, windowSource: "catalog", modelMax: 8192, outputSource: "discovered",
  requested: 4096, wire: 1024, input: 59320, current: 204, history: 1035, persona: 420,
  memory: 64, background: 548, flexible: 39000, omitted: 321, answer: 2048, tools: 48129,
  toolLimit: 49152, schemas: 941, thinking: 512, usedInput: 59354, usedOutput: 975, reduction: "window",
};
const activity = (value: object): ChatMessagePart => ({
  type: "data", name: "durable-activity", value: { conversationId: 1, ...value },
});

function thread(contextReceipt?: unknown, withTool = false, failed = false) {
  const parts: ChatMessagePart[] = [];
  if (withTool) parts.push(activity({ id: "tool:4", kind: "tool", taskId: 4, callId: "read-4", toolId: "read", status: "completed" }));
  if (!failed) parts.push({ type: "text", id: "entry:9:0", text: "Final answer." });
  parts.push(activity({
    id: "outcome:run", kind: "run_outcome", effectsUncertain: false, contextReceipt,
    ...(failed ? { status: "unanswered" } : { status: "answered", answerEntryId: 9 }),
  }));
  return <ThemeProvider>
    <UChatThreadView activeThreadId="thread" title="Thread"
      messages={[{ id: "reply", role: "assistant", threadId: "thread", parentId: "question", parts,
        createdAt: "2026-01-01T00:00:00.000Z", status: failed ? "error" : "complete" }]}
      composer={{ text: "", attachments: [] }} runStatus={{ type: "idle" }} threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }} placeholder="Type" isSendDisabled={false}
      onComposerTextChange={() => {}} onComposerAttachmentsChange={() => {}} onSend={() => {}} onComposerAction={() => {}}
      threadContextTags={[]} resolveAttachmentSource={v => v} />
  </ThemeProvider>;
}

test.each([false, true])("one independent disclosure on an answered turn (tool: %s)", withTool => {
  const { container } = render(thread(receipt, withTool));
  const button = screen.getByRole("button", { name: /Context details/ });
  expect(button).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("59,320")).toBeNull();
  expect(container.querySelectorAll("[data-durable-outcome]").length).toBe(withTool ? 1 : 0);
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  const details = screen.getByRole("region", { name: "Context details" });
  expect(details).toHaveAttribute("tabindex", "0");
  expect(button).toHaveAttribute("aria-controls", details.id);
  expect(screen.getByText("Final answer.")).toBeVisible();
  if (withTool) expect(screen.getByText("Read file")).not.toBeVisible();
  expect(screen.getByText("65,536 · Model catalog")).toBeVisible();
  expect(screen.getByText("8,192 · Provider")).toBeVisible();
  for (const count of ["4,096", "1,024", "59,320", "59,354", "975", "48,129", "49,152", "941", "321"])
    expect(screen.getByText(count)).toBeVisible();
  expect(screen.getByText("Limited by available space")).toBeVisible();
  fireEvent.click(button);
  expect(screen.queryByText("59,320")).toBeNull();
});

test("distinguishes unknown capacity, no protocol cap, and reported zero after a failed request", async () => {
  await i18n.changeLanguage("zh-CN");
  render(thread({ ...receipt, window: 0, windowSource: "unknown", modelMax: undefined, outputSource: "unknown",
    usedInput: undefined, usedOutput: 0, requested: undefined, wire: undefined, reduction: "protocol" }, false, true));
  fireEvent.click(screen.getByRole("button", { name: /上下文详情/ }));
  expect(screen.getAllByText("未知")).toHaveLength(2);
  expect(screen.getByText("未下发")).toBeVisible();
  expect(screen.getByText("自动")).toBeVisible();
  expect(screen.getByText("未报告")).toBeVisible();
  expect(screen.getByText("0")).toBeVisible();
  expect(screen.queryByText(/%/)).toBeNull();
});

test("does not guess receipt values for historical or malformed outcomes", () => {
  const { rerender } = render(thread());
  expect(screen.queryByRole("button", { name: /Context details/ })).toBeNull();
  rerender(thread({ ...receipt, privateInput: "sensitive" }));
  expect(screen.queryByRole("button", { name: /Context details/ })).toBeNull();
  expect(screen.queryByText("sensitive")).toBeNull();
  expect(screen.getByText("Final answer.")).toBeVisible();
});
