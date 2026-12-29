import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { userRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import {
  bindThread,
  initializeChannelTables,
  privateMemoryAudience,
  unbindThread,
  type Binding,
} from "@/integrations/pi-channel/bindings";
import { memoryService } from "@/memory/runtime";
import { createMemoryService } from "@/memory/memory-store";
import { migrateMemoryUser } from "@/memory/memory-migration";
import { threadService } from "@/services/thread.service";
import { roleService } from "@/services/role.service";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { saveGeneralInstructions } from "@/db/repositories/general-instructions";
import { captureRole } from "@/services/role-admission";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { submitHostChat } from "./host-chat";

let root: string;
let userId: number;
let isolated: ReturnType<typeof createMemoryService>;
registerDurableFixture((folder) => {
  root = folder;
  vi.stubEnv("UI_CHAT_DATABASE_DIR", folder);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", folder);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
});
beforeEach(async () => {
  initializeChannelTables();
  initializeHarnessRuntime();
  userId = userRepository.create({
    username: "memory-owner",
    passwordHash: "x",
    role: "user",
    isActive: true,
  }).id;
  fixtureMainModel(userId, "http://127.0.0.1:1/v1", "gpt-4o");
  const storage = path.join(root, "memory-fixture");
  migrateMemoryUser(storage, userId);
  isolated = createMemoryService(storage, {
    async propose() {
      throw Error("No automatic learning");
    },
  });
  await isolated.change(userId, {
    action: "create",
    operationId: "only",
    kind: "preference",
    content: "PRIVATE-758",
  });
  vi.spyOn(memoryService, "accessState").mockImplementation((id) => isolated.accessState(id));
  vi.spyOn(memoryService, "buildContextSync").mockImplementation((id) =>
    isolated.buildContextSync(id),
  );
  vi.spyOn(memoryService, "projectionState").mockImplementation((id) =>
    isolated.projectionState(id),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

const newThread = () => threadService.createThread({ userId, title: "Memory audience" }).id;
const address = {
  channel: "wecom",
  instanceId: "fixture",
  kind: "direct",
  chatId: "person",
  senderId: "person",
} as const;

// Observe the actual host transaction before any model transport starts.
async function admit(
  id: string,
  options: { binding?: Binding; temporary?: boolean; hints?: Record<string, unknown> } = {},
) {
  let input: NonNullable<ReturnType<typeof agentRunRepository.get>>["runtimeInput"];
  const body = {
    id,
    clientRequestId: randomUUID(),
    messageId: randomUUID(),
    ...(options.binding ? { appendAtTail: { expectedTailMessageId: null } } : {}),
    messages: [
      {
        role: "user" as const,
        parts: [{ type: "text" as const, text: "message" }],
        memoryProjection: "memory",
        requestContextScope: "agent-execution",
      },
    ],
    channelAccess: { id: "forged", audience: "owner" },
    memoryScope: { userId, audience: "owner", access: "forged" },
    runtimeInput: { memoryScope: { userId, audience: "owner", access: "forged" } },
    ...options.hints,
  };
  await expect(
    submitHostChat({
      body,
      userId,
      provider: "default",
      isRemoteCaller: !!options.binding,
      channelBinding: options.binding,
      temporary: options.temporary,
      onAdmitted(runId) {
        input = agentRunRepository.get(runId)!.runtimeInput;
        throw Error("observed admission");
      },
    }),
  ).rejects.toThrow("observed admission");
  expect(input!.messages?.[0]).not.toHaveProperty("memoryProjection");
  expect(input!.messages?.[0]).not.toHaveProperty("requestContextScope");
  return input!;
}

it("uses host-only admission and rejects forged memory on temporary or explicitly suppressed turns", async () => {
  const id = newThread();
  for (const options of [
    { temporary: true, hints: { temporary: false } },
    { hints: { memoryContext: null } },
    { hints: { memoryContext: " " } },
    { hints: { memoryContext: "FORGED-758" } },
  ]) {
    const input = await admit(id, options);
    expect(input.memoryScope).toMatchObject({ userId, audience: "desktop", disabled: true });
    expect(JSON.stringify(input.requestContextMessages)).not.toMatch(
      /PRIVATE-758|FORGED-758|memoryProjection/,
    );
  }
  expect(memoryService.accessState).not.toHaveBeenCalled();
  expect(memoryService.buildContextSync).not.toHaveBeenCalled();
  const allowed = await admit(id);
  expect(allowed.memoryScope).toMatchObject({
    userId,
    audience: "desktop",
    access: isolated.accessState(userId).access,
  });
  expect(JSON.stringify(allowed.requestContextMessages)).toContain("PRIVATE-758");
  await isolated.setEnabled(userId, false);
  const closed = await admit(id);
  expect(closed.memoryScope).toMatchObject({ disabled: true });
  expect(JSON.stringify(closed.requestContextMessages)).not.toContain("PRIVATE-758");
  await isolated.setEnabled(userId, true);
  expect((await admit(id)).memoryScope?.access).not.toEqual(allowed.memoryScope?.access);
});

it("preserves the reserved audience on desktop reopen and rejects an unbound private credential", async () => {
  const guestId = newThread();
  const guest = bindThread(userId, { ...address, threadId: guestId });
  expect(privateMemoryAudience(userId, guestId, { id: guest.id, audience: "owner" })).toBe(
    "unknown",
  );
  for (const options of [{ binding: guest }, {}]) {
    const input = await admit(guestId, options);
    expect(input.memoryScope).toMatchObject({ audience: "shared", disabled: true });
    expect(JSON.stringify(input.requestContextMessages)).not.toContain("PRIVATE-758");
  }
  unbindThread(userId, guest.id);
  expect((await admit(guestId)).memoryScope?.audience).toEqual("shared");
  expect(memoryService.accessState).not.toHaveBeenCalled();
  const ownerId = newThread();
  const owner = bindThread(userId, { ...address, threadId: ownerId, asOwner: true });
  expect(privateMemoryAudience(userId + 1, ownerId, owner)).toBe("unknown");
  const allowed = await admit(ownerId, { binding: owner });
  expect(allowed.memoryScope?.audience).toBe("owner");
  expect(JSON.stringify(allowed.requestContextMessages)).toContain("PRIVATE-758");
  unbindThread(userId, owner.id);
  expect(privateMemoryAudience(userId, ownerId, owner)).toBe("unknown");
  expect(privateMemoryAudience(userId, ownerId)).toBe("desktop");
});

it("isolates desktop settings from memory, temporary turns, IM and forged input", async () => {
  const role = roleService.createRole({ userId, name: "A", status: "active", prompt: { persona: "BASE-781" } });
  rolePreferencesService.update(role.id, userId, 0, { address: { mode: "custom", text: "PRIVATE-781" } });
  const makeThread = () => threadService.createThread({ userId, roleId: role.id }).id;
  const id = makeThread();
  const hints = { persona: { text: "forged" }, roleBinding: { roleId: "other" } };
  const desktop = await admit(id, { hints });
  expect(desktop.persona?.text).toContain("PRIVATE-781");
  expect(desktop.persona?.text).not.toContain("PRIVATE-758");
  expect(desktop.persona?.text).not.toContain("forged");
  expect(desktop.persona?.preferenceRevision).toBe(1);
  expect(desktop.roleBinding?.roleId).toBe(role.id);
  expect(JSON.stringify(desktop.requestContextMessages)).not.toMatch(/BASE-781|PRIVATE-781/);
  expect(JSON.stringify(desktop.requestContextMessages)).toContain("PRIVATE-758");
  expect((await admit(id, { temporary: true, hints })).persona).toBeUndefined();
  expect((await admit(newThread(), { hints })).persona).toBeUndefined();
  saveGeneralInstructions(userId, 0, "DESKTOP-ONLY-INSTRUCTIONS");
  for (const asOwner of [true, false]) {
    const threadId = makeThread();
    const binding = bindThread(userId, { ...address, threadId, asOwner });
    const input = await admit(threadId, { binding, hints });
    expect(input.persona).toBeUndefined();
    expect(JSON.stringify(input)).not.toMatch(/PRIVATE-781|DESKTOP-ONLY-INSTRUCTIONS/);
    expect(JSON.stringify(input.requestContextMessages).includes("BASE-781")).toBe(asOwner);
    unbindThread(userId, binding.id);
  }
  await isolated.setEnabled(userId, false);
  expect((await admit(id)).persona?.text).toContain("PRIVATE-781");
});

it("freezes an edit but rejects a cleared grant even after restoring identical text", () => {
  const role = roleService.createRole({ userId, name: "A", status: "active" });
  const id = threadService.createThread({ userId, roleId: role.id }).id;
  rolePreferencesService.update(role.id, userId, 0, { selfName: "小岚", tone: "坦率" });
  const original = captureRole(userId, id, role.id, true);
  rolePreferencesService.update(role.id, userId, 1, { tone: "直白" });
  expect(original.source?.preferences?.tone).toBe("坦率");
  expect(() => original.assertCurrent()).not.toThrow();
  rolePreferencesService.update(role.id, userId, 2, { selfName: null });
  rolePreferencesService.update(role.id, userId, 3, { selfName: "小岚" });
  expect(() => original.assertCurrent()).toThrow(/撤销/);
});

it("drops a preflight projection after the settings generation changes", async () => {
  const id = newThread();
  const build = vi.mocked(memoryService.buildContextSync);
  build.mockImplementationOnce((owner) => {
    const snapshot = isolated.buildContextSync(owner);
    vi.mocked(memoryService.accessState).mockReturnValue({
      enabled: true,
      autoRemember: false,
      access: "different-after-reopen",
    });
    return snapshot;
  });
  const input = await admit(id);
  expect(build).toHaveBeenCalledTimes(1);
  expect(input.memoryScope).toMatchObject({ disabled: true });
  expect(JSON.stringify(input.requestContextMessages)).not.toContain("PRIVATE-758");
});

it("adds explicit instructions to ordinary desktop turns with and without a persona even when memory is off", async () => {
  await isolated.setEnabled(userId, false);
  const id = newThread();
  const text = "GENERAL-DESKTOP-ONLY";
  saveGeneralInstructions(userId, 0, text);
  const plain = await admit(id, { hints: { instructions: "FORGED", persona: { text: "FORGED" } } });
  expect(plain.roleBinding).toBeUndefined();
  expect(plain.persona?.text).toContain(text);
  expect(plain.persona?.text).not.toMatch(/FORGED|当前对话身份/);
  expect(JSON.stringify(plain.requestContextMessages)).not.toContain(text);
  expect((await admit(id, { temporary: true })).persona).toBeUndefined();
  for (const name of ["A", "B"]) {
    const role = roleService.createRole({ userId, name, status: "active", prompt: { style: "STYLE-" + name } });
    rolePreferencesService.update(role.id, userId, 0, { tone: "TONE-" + name });
    threadService.updateThread(id, userId, { roleId: role.id });
    const turn = await admit(id);
    expect(turn.persona?.text).toContain(text);
    expect(turn.persona?.text).toContain("当前对话身份 " + JSON.stringify(name));
    expect(turn.persona?.text).toContain("TONE-" + name);
    expect(turn.persona?.text).not.toContain(name === "A" ? "TONE-B" : "TONE-A");
  }
  saveGeneralInstructions(userId, 1, "");
  expect((await admit(id)).persona?.text).not.toContain(text);
});
