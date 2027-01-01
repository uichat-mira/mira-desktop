import { expect, test } from "vitest";
import { fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import type { DurablePublicFrame } from "@ui-chat-mira/core/durable-events";
import { finishAgentRunControl } from "../run-control";
import { registerDurableFixture, exposure, call, turn, task, type Responses } from "./durable-test-fixture";

const fixture = registerDurableFixture(() => {});
async function run(child: Responses, blind = false) {
  const events: DurablePublicFrame[] = [];
  const f = await fixture(exposure([], []), [
    turn(call("parent", "delegate_task", blind ? {...task, mode: "blind"} : task)),
    fauxAssistantMessage("Mira answered"),
  ], child, "start", undefined, frame => events.push(frame));
  try {
    const result = await f.handle.wait();
    const receipt = result.entries.flatMap(e => e.model ?? []).find(m => m.role === "toolResult" && m.toolName === "delegate_task");
    return { receipt, events: JSON.stringify(events), calls: f.modelCalls() };
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
}

test("an update continues the child and a question returns control to Main without a completion claim", async () => {
  const { receipt, events, calls } = await run([
    turn(call("update", "notify_parent", { message: "Capacity is 25" })),
    turn(call("ask", "ask_parent", { message: "Guest count?" })),
  ]);
  expect(calls).toBe(4);
  expect(receipt).toMatchObject({ isError: false, details: { status: "needs_input", evidence: [] } });
  expect(JSON.stringify(receipt?.content)).toContain("Guest count?");
  expect(JSON.stringify(receipt?.content)).toContain("Capacity is 25");
  expect(events).toContain("notify_parent");
  expect(events).toContain("ask_parent");
  expect(events).not.toContain("Guest count?");
  expect(events).not.toContain("Capacity is 25");
});

test("progress alone does not prove an action and identical updates are folded in the handoff", async () => {
  const { receipt } = await run([
    turn(call("a", "notify_parent", {message:"Only a claim"})),
    turn(call("b", "notify_parent", {message:"Only a claim"})),
    fauxAssistantMessage("Completed"),
  ]);
  expect(receipt).toMatchObject({isError:true, details:{status:"incomplete", evidence:[]}});
  expect(JSON.stringify(receipt?.content).match(/Only a claim/g)).toHaveLength(1);
});

test("blind reading has no parent communication channel", async () => {
  const {receipt} = await run([
    ctx => {
      const names = ctx.messages.flatMap(m => m.role === "system" ? m.toolsAdded ?? [] : []).map(t => t.name);
      expect(names).toEqual([]);
      return fauxAssistantMessage("An independent view");
    },
  ], true);
  expect(receipt).toMatchObject({isError:false,details:{status:"returned",kind:"opinion"}});
});

test("a mixed tool round cannot terminate as a question", async () => {
  const { receipt } = await run([
    turn(call("a", "notify_parent", { message: "capacity" }), call("b", "ask_parent", { message: "misplaced" })),
    turn(call("c", "ask_parent", { message: "guest count" })),
  ]);
  expect(receipt).toMatchObject({ isError: false, details: { status: "needs_input", evidence: [] } });
  expect(JSON.stringify(receipt?.content)).toContain("guest count");
  expect(JSON.stringify(receipt?.content)).not.toContain("misplaced");
});
