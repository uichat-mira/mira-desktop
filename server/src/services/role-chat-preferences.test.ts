import { afterEach, beforeEach, expect, it } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeRoleDatabase } from "@/db/role.db";
import { setRoleEnabled } from "@/db/role-lifecycle";
import { readPreferenceGrant } from "@/db/repositories/role-preferences";
import { account, closeMemoryRoutes, openMemoryRoutes } from "@/test-support/memory-routes";
import { roleChatPreferences as chat } from "./role-chat-preferences";
import { rolePreferencesService as settings } from "./role-preferences.service";
import { roleLifecycle } from "./role-lifecycle";
import { roleService } from "./role.service";
import { editPersonaSelection } from "./role-selection";

let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
let owner: number;
const create = (name: string) => roleService.createRole({
  userId: owner, name, status: "active", prompt: { persona: name },
}).id;
const select = (roleId: string, expectedGeneration: number) =>
  editPersonaSelection(owner, { roleId, expectedGeneration }, "thread");
const changes = { address: { mode: "custom", text: "小船" } } as const;
const previous = () => getSqlite().prepare<[], { previous: string | null }>(
  "SELECT previous FROM role_preference_receipts",
).get()?.previous;

beforeEach(async () => {
  fixture = await openMemoryRoutes("role-chat-preferences");
  owner = fixture.owner;
});
afterEach(() => closeMemoryRoutes(fixture.app, fixture.root));

it("persists one confirmed change to a named instance and undoes once after reopening", () => {
  const a = create("A"), b = create("B");
  select(a, 0);
  const address = { mode: "custom", text: "原称呼" } as const;
  settings.update(b, owner, 0, { address, tone: "不应复制" });
  const target = chat.capture(owner, "thread", b)!;
  expect(target).toMatchObject({ selectedRoleId: a, roleId: b, revision: 1, name: "B" });
  const apply = () => chat.apply(owner, "thread", "op", target, changes);
  const undo = () => chat.undo(owner, "thread", "op", target);
  const done = { roleId: b, state: "done", revision: 2, canUndo: true };
  expect(apply()).toEqual(done);
  expect(apply()).toEqual(done);
  expect(chat.current(owner, "thread", target)).toBe(false);
  expect(JSON.parse(previous()!)).toEqual({ address });
  expect(chat.apply(owner, "thread", "op", target, { tone: "其他提议" })).toBeNull();
  expect(chat.apply(owner, "thread", "op", chat.capture(owner, "thread", a)!, changes)).toBeNull();
  expect(settings.get(a, owner)).toEqual({ personaId: a, revision: 0 });
  expect(settings.get(b, owner)).toEqual({ personaId: b, revision: 2, ...changes, tone: "不应复制" });
  resetDatabaseClients();
  initializeRoleDatabase();
  expect(chat.read(owner, "op")).toEqual(done);
  expect(apply()).toEqual(done);
  const grant = readPreferenceGrant(b, owner);
  const undone = { roleId: b, state: "undone", revision: 3, canUndo: false };
  expect(undo()).toEqual(undone);
  expect(previous()).toBeNull();
  expect(readPreferenceGrant(b, owner)).not.toBe(grant);
  expect(undo()).toEqual(undone);
  expect(apply()).toEqual(undone);
  expect(settings.get(b, owner)).toEqual({ personaId: b, revision: 3, address, tone: "不应复制" });
});

it("rejects stale, cross-thread, cross-user, disabled and uninstalled targets", () => {
  const a = create("A"), b = create("B"), other = account().login.owner;
  const capture = () => chat.capture(owner, "thread", b)!;
  const original = capture();
  expect(chat.capture(other, "thread", b)).toBeNull();
  expect(chat.current(other, "thread", original)).toBe(false);
  getSqlite().prepare("INSERT INTO threads(id,user_id) VALUES ('second',?)").run(owner);
  expect(chat.apply(owner, "second", "op", original, changes)).toBeNull();
  select(a, 0);
  expect(chat.apply(owner, "thread", "op", original, changes)).toBeNull();
  const beforeEdit = capture();
  settings.update(b, owner, 0, { address: { mode: "none" } });
  expect(chat.apply(owner, "thread", "op", beforeEdit, changes)).toBeNull();
  const beforeDisable = capture();
  setRoleEnabled(owner, b, 1, false);
  expect(capture()).toBeNull();
  setRoleEnabled(owner, b, 2, true);
  expect(chat.apply(owner, "thread", "op", beforeDisable, changes)).toBeNull();
  const beforeRemoval = capture();
  expect(chat.apply(owner, "thread", "op", beforeRemoval, changes)?.canUndo).toBe(true);
  expect(chat.read(other, "op")).toBeNull();
  expect(chat.undo(other, "thread", "op", beforeRemoval)).toBeNull();
  roleLifecycle.uninstall(owner, b, { expectedGeneration: 3, expectedRevision: 2, preferences: "clear" });
  create("B");
  expect(chat.undo(owner, "thread", "op", beforeRemoval)).toBeNull();
  expect(chat.read(owner, "op")).toBeNull();
  expect(previous()).toBeUndefined();
});

it.each(["manual edit", "switch back", "role edit", "first switch"])(
  "retires undo data on %s without losing the receipt", reason => {
    const a = create("A"), b = create("B");
    if (reason !== "first switch") select(a, 0);
    const target = chat.capture(owner, "thread", a)!;
    expect(chat.apply(owner, "thread", "op", target, changes)?.canUndo).toBe(true);
    expect(JSON.parse(previous()!)).toEqual({ address: null });
    if (reason === "manual edit") settings.reset(a, owner, 1);
    if (reason === "role edit") roleService.updateRole(a, owner, { name: "renamed", expectedGeneration: 1 });
    if (reason === "switch back") { select(b, 1); select(a, 2); }
    if (reason === "first switch") select(b, 0);
    expect(previous()).toBeNull();
    expect(chat.read(owner, "op")).toMatchObject({ state: "done", canUndo: false });
    expect(chat.undo(owner, "thread", "op", target)).toBeNull();
    expect(settings.get(a, owner)?.revision).toBe(reason === "manual edit" ? 2 : 1);
  },
);

it("rolls back the setting if the receipt cannot be saved, leaving a safe retry", () => {
  const a = create("A");
  select(a, 0);
  const target = chat.capture(owner, "thread", a)!;
  const apply = () => chat.apply(owner, "thread", "op", target, changes);
  getSqlite().exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON role_preference_receipts
    BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
  expect(apply).toThrow("injected failure");
  expect(chat.read(owner, "op")).toBeNull();
  expect(settings.get(a, owner)).toEqual({ personaId: a, revision: 0 });
  getSqlite().exec("DROP TRIGGER fail_receipt");
  expect(apply()).toMatchObject({ state: "done", revision: 1 });
  expect(chat.undo(owner, "thread", "op", target)).toMatchObject({ state: "undone" });
  expect(settings.get(a, owner)).toEqual({ personaId: a, revision: 2 });
});
