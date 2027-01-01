import { expect, test } from "vitest";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import {
  registerWorkbenchBuiltins,
  ensureWorkbenchHome,
} from "@/app/workbench/builtins";
import type { ChatMessage } from "@/shared/uchat/core";
import type {
  ForgeMainThread,
  ForgeMainThreadSnapshot,
} from "@/shared/api/forge";
import {
  nativeMembers,
  conversationText,
  cliMembers,
  forgeScope,
  lastTurn,
} from "./members";
import { registerTeam, openTeam, TEAM_TAB } from "./TeamSurface";

const child = {
  id: "child:12",
  kind: "child",
  conversationId: 12,
  parentConversationId: 1,
  parentTaskId: 10,
  taskId: 10,
  status: "completed",
};
function message(id: string, runId: string): ChatMessage {
  return {
    id,
    role: "assistant",
    threadId: "a",
    parts: [{ type: "data", name: "durable-activity", value: child }],
    metadata: { agent: { runtime: "durable", runId } },
    createdAt: "",
    parentId: null,
    status: "complete",
  };
}
test("native members require an owned child and keep separate runs with reused task numbers distinct", () => {
  const one = message("m1", "r1"),
    two = message("m2", "r2");
  expect(nativeMembers("a", [one, two, one])).toHaveLength(2);
  expect(
    nativeMembers("a", [
      { ...one, threadId: "b" },
      { ...one, metadata: {} },
      {
        ...two,
        parts: [
          {
            type: "data",
            name: "durable-activity",
            value: { ...child, parentTaskId: 11 },
          },
        ],
      },
    ]),
  ).toEqual([]);
  expect(nativeMembers("a", [])).toEqual([]);
});
test("context handoff excludes system, tool data, attachments and thinking", () => {
  const base = message("m", "r");
  expect(
    conversationText([
      { ...base, role: "system", parts: [{ type: "text", text: "private" }] },
      {
        ...base,
        parts: [
          ...base.parts,
          { type: "text", text: "public" },
          { type: "image", source: "private", mimeType: "image/png" },
        ],
      },
    ]),
  ).toBe("Mira: public");
});
test("only scoped CLI threads are included and an earlier answer never substitutes for a pending turn", () => {
  const scope = forgeScope(7, "a:b");
  const thread = {
    id: scope + crypto.randomUUID(),
    projectId: "p",
    adapter: "codex",
  } as ForgeMainThread;
  const [member] = cliMembers(scope, [thread, { ...thread, id: "ordinary" }]);
  expect(member.id).toBe(thread.id);
  expect(cliMembers(forgeScope(9, "a:b"), [thread])).toEqual([]);
  expect(cliMembers(forgeScope(7, "a"), [thread])).toEqual([]);
  const events = ["user", "assistant", "user"].map((role, i) => ({
    threadId: thread.id,
    projectId: "p",
    type: "message",
    role,
    text: String(i),
  })) as ForgeMainThreadSnapshot["events"];
  expect(lastTurn(member, { thread, events })).toMatchObject({
    task: "2",
    reply: "",
  });
  expect(() =>
    lastTurn(member, { thread, events: [{ ...events[0], threadId: "other" }] }),
  ).toThrow();
});
test("the workbench focuses a single team tab and isolates the selected member across chats", () => {
  const runtime = new WorkbenchRuntime();
  const builtins = registerWorkbenchBuiltins(runtime),
    remove = registerTeam(runtime, 7);
  runtime.activateSession("a");
  ensureWorkbenchHome(runtime);
  openTeam(runtime, "one");
  runtime.setAuxiliaryVisible(false);
  openTeam(runtime, "two");
  expect(runtime.tabs().filter((t) => t.id === TEAM_TAB)).toHaveLength(1);
  expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  runtime.activateSession("b");
  ensureWorkbenchHome(runtime);
  expect(runtime.tabs().some((t) => t.id === TEAM_TAB)).toBe(false);
  runtime.activateSession("a");
  expect(runtime.store.getState().instances[TEAM_TAB].resourceAddress).toBe(
    "two",
  );
  remove();
  builtins();
  runtime.dispose();
});

test("member messages are committed, scoped to an owned child and deduplicated", () => {
  const base = message("m1", "r1");
  const msg = (taskId: number, overrides = {}) => ({
    type: "data" as const, name: "durable-activity",
    value: { ...child, kind: "tool", id: "tool:" + taskId, taskId,
      callId: "call-" + taskId, toolId: "notify_parent", entryId: taskId + 100, ...overrides },
  });
  const [member] = nativeMembers("a", [{...base, parts: [
    msg(14), ...base.parts, msg(14), msg(15, {parentTaskId: 9}),
    msg(16, {status:"failed"}), msg(17, {conversationId: 99}),
    msg(18, {toolId:"ask_parent"}), msg(19, {toolId:"read"}),
  ]}]);
  expect(member.notes.map(note => note.taskId)).toEqual([14, 18]);
});
