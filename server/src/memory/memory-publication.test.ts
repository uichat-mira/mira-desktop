import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { MemoryService } from "./memory.service";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger";
import { VersionedMemoryRepository } from "./versioned-memory.repository";
import { FileMemoryRepository } from "./file-memory.repository";
import type { MemoryAudience } from "./memory-access";

const source = { type: "conversation", threadId: "t", userMessageId: "u", assistantMessageId: "a" } as const;

test("a queued write loses its grant after a binding or settings change", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "grant-"));
  try {
    let audience: MemoryAudience = "desktop";
    const service = new MemoryService(new VersionedMemoryRepository(root),
      { propose: vi.fn() }, new FileMemoryTurnLedger(root), () => audience);
    const scope = { userId: 1, audience, access: service.accessState(1).access };
    const grant = { scope, action: "write" as const };
    const create = [{ operationId: "one", action: "create", kind: "fact", content: "测试独立约定" } as const];
    expect(() => service.admitConversation(1, source)).toThrow("unavailable");
    expect(() => service.admitConversation(2, source, grant)).toThrow("unavailable");
    const admission = service.admitConversation(1, source, grant);
    const pending = service.recordConversation(1, admission, create);
    audience = "shared";
    await expect(pending).rejects.toThrow("unavailable");
    audience = "desktop";
    await service.setEnabled(1, false);
    await service.setEnabled(1, true);
    await expect(service.recordConversation(1, admission, create)).rejects.toThrow("unavailable");
    expect((await service.getOverview(1)).records).toHaveLength(0);
    grant.scope.access = service.accessState(1).access;
    await service.recordConversation(1, service.admitConversation(1, source, grant), create);
    expect((await service.getOverview(1)).records).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("turning off memory cancels consolidation in flight before publication", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "learning-"));
  try {
    const repo = new FileMemoryRepository(root);
    let closing: Promise<unknown> | undefined;
    const propose = vi.fn(async () => {
      closing = service.setEnabled(1, false);
      return [{ operation: "create" as const, kind: "preference" as const, content: "喜欢简短的回答", confidence: 1, reason: "test" }];
    });
    const service: MemoryService = new MemoryService(repo, { propose }, new FileMemoryTurnLedger(root), () => "desktop");
    const scope = { userId: 1, audience: "desktop" as const, access: service.accessState(1).access };
    const input = { userId: 1, source, userText: "喜欢简短的回答", assistantText: "好的" };
    await service.commitTurn(input);
    expect(propose).not.toHaveBeenCalled();
    await service.commitTurn({ ...input, grant: { scope, action: "learn" } });
    expect(propose).not.toHaveBeenCalled();
    const settings = repo.accessState.bind(repo);
    vi.spyOn(repo, 'accessState').mockImplementation(id => ({...settings(id), autoRemember: true}));
    await service.commitTurn({ ...input, grant: { scope, action: 'learn' } });
    await closing;
    expect(propose).toHaveBeenCalledOnce();
    expect((await service.getOverview(1)).records).toHaveLength(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
