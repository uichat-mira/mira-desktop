// @vitest-environment jsdom
import assert from "node:assert/strict";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterAll, beforeAll, expect, test } from "vitest";
import "@/shared/i18n";
import i18n from "@/shared/i18n";
import { UChatDurableActivity, UChatDurableOutcome } from "./UChatDurableActivity";
import {
  projectActivity, nestActivity, flattenActivity,
  type ActivityAnchor, type ChildAnchor, type RunOutcome,
} from "./durableActivityPresentation";
import type { ChatMessagePart } from "../core";

beforeAll(async () => { await i18n.changeLanguage("en-US"); });
afterAll(async () => { await i18n.changeLanguage("zh-CN"); });

const parent: ActivityAnchor = {
  id: "tool:3", kind: "tool", conversationId: 1, taskId: 3,
  callId: "call-parent", toolId: "delegate_task", status: "completed",
};
const child: ChildAnchor = {
  id: "child:5", kind: "child", conversationId: 5, taskId: 3,
  parentConversationId: 1, parentTaskId: 3, status: "completed",
};
const read: ActivityAnchor = {
  id: "tool:7", kind: "tool", conversationId: 5, taskId: 7,
  parentConversationId: 1, parentTaskId: 3, callId: "call-child", toolId: "read", status: "completed", entryId: 8,
};
const second: ActivityAnchor = {
  id: "tool:9", kind: "tool", conversationId: 1, taskId: 9,
  callId: "call-main", toolId: "list", status: "completed",
};
const outcome: RunOutcome = {
  id: "outcome:run", kind: "run_outcome", conversationId: 1,
  status: "answered", answerEntryId: 12, effectsUncertain: false,
};
const data = (value: unknown): ChatMessagePart => ({ type: "data", name: "durable-activity", value });
const prose = (text: string): ChatMessagePart => ({ type: "text", id: "text:" + text, text });
const ids = (nodes: ReturnType<typeof nestActivity>) => flattenActivity(nodes).map(item => item.id);

test("presentation never groups across public prose or changes native activity ordering", () => {
  const view = projectActivity([prose("Before"), data(parent), data(child), data(read), prose("Between"),
    data(second), data({ ...read, id: "tool:10", taskId: 10 }), prose("After"), data(outcome)]);
  assert.deepEqual(view.segments.map(s => s.kind), ["content", "activity", "content", "activity", "content", "outcome"]);
  const groups = view.segments.flatMap(s => s.kind === "activity" ? [s] : []);
  assert.deepEqual(ids(nestActivity(groups[0].items)), [parent.id, child.id, read.id]);
  assert.equal(nestActivity(groups[0].items)[1].children[0].item.id, read.id);
  assert.deepEqual(ids(nestActivity(groups[1].items)), [second.id, "tool:10"]);
  const interleaved = nestActivity([child, second, read]);
  assert.equal(interleaved.length, 3);
  assert.deepEqual(ids(interleaved), [child.id, second.id, read.id]);
  assert.equal(interleaved[0].children.length, 0);
});

test("completed direct answer has no ornamental activity or raw settlement", () => {
  const view = projectActivity([prose("Direct answer"), data(outcome), data({
    id: "settlement:1", conversationId: 1, kind: "native_settlement", submissionId: 1, status: "done",
  }), data({ ...read, raw: { reasoning: "PRIVATE" } })]);
  assert.equal(view.hasActivity, false);
  assert.deepEqual(view.segments.map(s => s.kind), ["content"]);
  assert.equal(projectActivity([data({ ...outcome, status: "cancelled", answerEntryId: undefined })]).segments[0].kind, "outcome");
});

test("collaborator expands only its own contiguous tools and preserves disclosure on updates", () => {
  const parts = [data(parent), data(child), data(read), data(second)];
  const view = projectActivity(parts);
  const { container, rerender } = render(<UChatDurableActivity items={[parent, child, read, second]} owners={view.childLabels} />);
  const row = screen.getByRole("button", { name: "Collaborator 1 · Completed" });
  assert.equal(row.getAttribute("aria-expanded"), "false");
  expect(screen.getByText("Read file")).not.toBeVisible();
  fireEvent.click(row);
  assert.equal(row.getAttribute("aria-expanded"), "true");
  expect(screen.getByText("Read file")).toBeVisible();
  const childRow = container.querySelector('[data-durable-activity-id="child:5"]')!;
  assert.ok(childRow.querySelector('[data-durable-activity-id="tool:7"]'));
  assert.equal(childRow.querySelector('[data-durable-activity-id="tool:9"]'), null);
  const updated = { ...read, status: "failed" as const };
  rerender(<UChatDurableActivity items={[parent, child, updated, second]} owners={view.childLabels} />);
  assert.equal(row.getAttribute("aria-expanded"), "true");
  assert.equal(within(container.querySelector('[data-durable-activity-id="tool:7"]') as HTMLElement).getByText("Failed").textContent, "Failed");
  const group = screen.getByRole("button", { name: "Activity · 4" });
  fireEvent.click(group);
  assert.equal(group.getAttribute("aria-expanded"), "false");
  expect(screen.getByText("Read file")).not.toBeVisible();
  assert.ok(screen.getByText("1 Failed"));
});

test("late child tools retain explicit owner and waiting status instead of being moved", () => {
  const view = projectActivity([data(child), prose("Another update"), data(read)]);
  const waiting = { ...read, status: "approval_wait" as const };
  render(<UChatDurableActivity items={[waiting]} owners={view.childLabels} />);
  assert.ok(screen.getByText("Collaborator 1 /"));
  assert.ok(screen.getByText("Awaiting approval"));
  expect(screen.getByText("Read file")).toBeVisible();
});

test("terminal failure and uncertain effects use governed status, not inferred success", () => {
  const { rerender } = render(<UChatDurableOutcome item={{ ...outcome, status: "cancelled", effectsUncertain: true }} />);
  assert.ok(screen.getByText("Task cancelled"));
  assert.ok(screen.getByText("Some effects are unconfirmed"));
  rerender(<UChatDurableOutcome item={{ ...outcome, status: "budget_exhausted" }} />);
  assert.ok(screen.getByText("Task budget reached"));
  assert.equal(screen.queryByText("Task completed"), null);
});


test("native approval resumes and cancellation remain exact status updates", () => {
  const view = projectActivity([data(child), data(read)]);
  const waiting = { ...read, status: "approval_wait" as const };
  const active = { ...child, status: "started" as const };
  const { rerender } = render(<UChatDurableActivity items={[active, waiting]} owners={view.childLabels} />);
  assert.ok(screen.getByText("Awaiting approval"));
  rerender(<UChatDurableActivity items={[active, { ...read, status: "approval_resumed" }]} owners={view.childLabels} />);
  assert.ok(screen.getByText("Resumed"));
  assert.equal(screen.queryByText("Awaiting approval"), null);
  rerender(<UChatDurableActivity items={[{ ...child, status: "cancelled" }, { ...read, status: "cancelled" }]} owners={view.childLabels} />);
  assert.ok(screen.getAllByText("Cancelled").length >= 1);
  assert.equal(screen.queryByText("Completed"), null);
});


test("output limit is visible in live and persisted activity without claiming success", () => {
  const item = {...outcome, status:"unanswered" as const, answerEntryId:undefined, reason:"output_limit" as const,outputTokens:8192,outputLimit:65536};
  const view = projectActivity([prose("Partial answer"),data(item)]);
  assert.deepEqual(view.segments.map(s=>s.kind),["content","outcome"]);
  render(<UChatDurableOutcome item={item}/>);
  assert.ok(screen.getByText("Model output limit reached; task incomplete"));
  assert.ok(screen.getByText(/8192/));
  assert.ok(screen.getByText(/65536/));
  assert.equal(screen.getByRole("link",{name:"Model settings"}).getAttribute("href"),"#/settings/providers");
  assert.equal(screen.queryByText("Task completed"),null);
  assert.equal(projectActivity([data({...item,reason:"private diagnostic"})]).segments.length,0);
});

test("turn process separates only the exact native answer suffix, including every answer block", () => {
  const first: ChatMessagePart = {type:"text", id:"entry:2:0", text:"Before"};
  const answer: ChatMessagePart = {type:"text", id:"entry:12:0", text:"Final"};
  const secondBlock: ChatMessagePart = {type:"text", id:"entry:12:1", text:"Second block"};
  const view = projectActivity([first,data(parent),data(child),data(read),answer,secondBlock,data(outcome)]);
  assert.deepEqual([...view.turnProcess!.processKeys],["entry:2:0","activity:tool:3"]);
  assert.deepEqual([...view.turnProcess!.answerKeys],["entry:12:0","entry:12:1"]);
  assert.equal(view.turnProcess!.collapsible,true);
  assert.equal(projectActivity([answer,secondBlock,data(outcome)]).turnProcess,undefined);
  assert.equal(projectActivity([first,data(parent),answer]).turnProcess,undefined);
  assert.equal(projectActivity([first,answer,data(second),data(outcome)]).turnProcess,undefined);
  assert.equal(projectActivity([first,data(parent),answer,data({...outcome,answerEntryId:120})]).turnProcess,undefined);
  assert.equal(projectActivity([first,data(parent),answer,data({...outcome,effectsUncertain:true})]).turnProcess,undefined);
  assert.equal(projectActivity([first,data(parent),answer,data({...outcome,status:"blocked"})]).turnProcess,undefined);
  assert.equal(projectActivity([first,data({...parent,status:"failed"}),answer,data(outcome)]).turnProcess!.collapsible,true);
  for (const status of ["cancelled", "uncertain", "approval_wait", "running"] as const) {
    assert.equal(projectActivity([first,data({...parent,status}),answer,data(outcome)]).turnProcess!.collapsible,false);
  }
});

test("native elapsed time is displayed only when recorded, including subsecond runs",()=>{
  const {rerender}=render(<UChatDurableOutcome item={outcome}/>);
  expect(screen.getByText("Task completed")).toBeVisible();
  rerender(<UChatDurableOutcome item={{...outcome,elapsedMs:38400}}/>);
  expect(screen.getByText("Task completed, 38 seconds elapsed")).toHaveAttribute("data-durable-elapsed-ms","38400");
  rerender(<UChatDurableOutcome item={{...outcome,elapsedMs:761000}}/>);
  expect(screen.getByText("Task completed, 12 minutes 41 seconds elapsed")).toBeVisible();
  rerender(<UChatDurableOutcome item={{...outcome,elapsedMs:3661000}}/>);
  expect(screen.getByText("Task completed, 1 hour 1 minute 1 second elapsed")).toBeVisible();
  rerender(<UChatDurableOutcome item={{...outcome,elapsedMs:321}}/>);
  expect(screen.getByText("Task completed, less than 1 second elapsed")).toBeVisible();
});

test("thinking separates tool groups and stays outside the final answer", () => {
  const view = projectActivity([data(parent), data({kind:"model_thinking",id:"thinking:12",conversationId:1,
    entryId:12,committed:true,text:"核对"}), data(second), {type:"text",id:"entry:12:1",text:"答案"},data(outcome)]);
  expect(view.segments.map(s=>s.kind)).toEqual(["activity","content","outcome"]);
  const group = view.segments[0];
  if (group.kind !== "activity") throw Error("Missing process group");
  expect(view.turnProcess?.processKeys.has(group.key)).toBe(true);
  expect(view.turnProcess?.answerKeys.has(group.key)).toBe(false);
  const { container } = render(<UChatDurableActivity items={group.items} thinking={group.thinking} owners={view.childLabels} />);
  const windows = container.querySelectorAll("[data-uchat-process-viewport]");
  expect(windows).toHaveLength(0);
  expect(Array.from(container.querySelectorAll("[data-durable-activity-id],[data-durable-thinking]"),
    node => node.getAttribute("data-durable-activity-id") ?? node.getAttribute("data-durable-thinking")))
    .toEqual([parent.id, "thinking:12", second.id]);
});
