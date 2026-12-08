import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UNCATEGORIZED_COLLECTION,
  type EmbeddingProvider,
} from "@ui-chat-mira/atlas";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import {
  createAccessToken,
  createLocalLoginAccessToken,
  initializeAuthDatabase,
} from "@/db/auth.db.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { AtlasHost, atlasDatabasePath } from "./host.js";
import { AtlasAdminService } from "./admin-service.js";
import { registerAtlasAdminRoutes } from "./admin-routes.js";
import {
  DeterministicTestProvider,
  FlakyProvider,
} from "../../../packages/atlas/test/support/providers.ts";

const root = path.resolve(import.meta.dirname, "../../../.test-artifact/atlas-admin");
const cleanup: Array<() => void | Promise<void>> = [];
let dir: string;
let host: AtlasHost;
let app: FastifyInstance;
let headers: { authorization: string };

const responseData = <T>(response: { json: () => unknown }): T => {
  const body = response.json() as { data: T };
  return body.data;
};

async function setup(provider: EmbeddingProvider | null = null) {
  host = new AtlasHost(atlasDatabasePath(dir), () => {});
  cleanup.unshift(() => host.close());
  host.start(provider);
  const admin = new AtlasAdminService(host);
  await admin.initialize();
  app = Fastify();
  cleanup.unshift(() => app.close());
  app.setErrorHandler(sendRouteError);
  await registerAtlasAdminRoutes(app, admin);
  return admin;
}

beforeEach(() => {
  resetDatabaseClients();
  mkdirSync(root, { recursive: true });
  dir = mkdtempSync(path.join(root, "case-"));
  vi.stubEnv("DATABASE_URL", "file:" + path.join(dir, "settings.sqlite"));
  vi.stubEnv("JWT_SECRET", randomUUID());
  vi.stubEnv("SEED_ADMIN_USERNAME", "atlas-admin-test");
  vi.stubEnv("SEED_ADMIN_PASSWORD", randomUUID());
  initializeAuthDatabase();
  const user = getSqlite()
    .prepare("SELECT id,username,role FROM users WHERE username='atlas-admin-test'")
    .get() as { id: number; username: string; role: "admin" };
  headers = { authorization: "Bearer " + createLocalLoginAccessToken(user) };
});

afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  resetDatabaseClients();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("Atlas management HTTP bridge", () => {
  it("requires fresh local authority, sanitizes malformed bodies and works without a model", async () => {
    await setup(null);
    expect((await app.inject({ method: "GET", url: "/atlas/collections" })).statusCode).toBe(401);
    const user = getSqlite()
      .prepare("SELECT id,username,role FROM users WHERE username='atlas-admin-test'")
      .get() as { id: number; username: string; role: "admin" };
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/atlas/collections",
          headers: { authorization: "Bearer " + createAccessToken(user) },
        })
      ).statusCode,
    ).toBe(401);

    const secret = "synthetic-private-source-text";
    const malformed = await app.inject({
      method: "POST",
      url: "/atlas/documents/import",
      headers: { ...headers, "content-type": "application/json" },
      payload: '{"items":[{"content":"' + secret + '"}',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body).not.toContain(secret);

    const collections = responseData<Array<{ id: string; name: string; isSystem: boolean; status: string }>>(
      await app.inject({ method: "GET", url: "/atlas/collections", headers }),
    );
    expect(collections).toMatchObject([
      { id: UNCATEGORIZED_COLLECTION.id, name: UNCATEGORIZED_COLLECTION.name, isSystem: true, status: "active" },
    ]);

    const imported = responseData<{
      succeeded: number;
      failed: number;
      results: Array<{ ok: boolean; document?: { id: string; sourcePath: string }; error?: { code: string } }>;
    }>(
      await app.inject({
        method: "POST",
        url: "/atlas/documents/import",
        headers,
        payload: {
          items: [
            {
              origin: "upload",
              fileName: "note.md",
              documentId: "uploaded",
              content: "# Synthetic\r\nprivate body",
            },
            {
              origin: "paste",
              title: "Pasted",
              documentId: "pasted",
              content: secret,
            },
            {
              origin: "upload",
              fileName: "blocked.pdf",
              content: "not accepted",
            },
          ],
        },
      }),
    );
    expect(imported.succeeded).toBe(2);
    expect(imported.failed).toBe(1);
    expect(imported.results[2]).toMatchObject({ ok: false, error: { code: "INVALID_ARGUMENT" } });
    expect(imported.results[0].document?.sourcePath).toBe("note.md");
    expect(imported.results[1].document?.sourcePath).toBe("");

    const list = responseData<Array<Record<string, unknown>>>(
      await app.inject({ method: "GET", url: "/atlas/documents", headers }),
    );
    expect(list).toHaveLength(2);
    for (const document of list) {
      expect(document).not.toHaveProperty("content");
      expect(document).not.toHaveProperty("normalizedText");
      expect(document.collectionId).toBe(UNCATEGORIZED_COLLECTION.id);
    }

    await app.inject({ method: "POST", url: "/atlas/documents/pasted/disable", headers });
    const disabledDetail = await app.inject({ method: "GET", url: "/atlas/documents/pasted", headers });
    expect(disabledDetail.statusCode).toBe(200);
    expect(responseData<{ document: { content: string; status: string } }>(disabledDetail)).toMatchObject({
      document: { content: secret, status: "disabled" },
    });
    expect((await app.inject({ method: "POST", url: "/atlas/read", headers, payload: { documentId: "pasted" } })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "POST", url: "/atlas/search", headers, payload: { query: "synthetic" } })).statusCode,
    ).toBe(503);

    const indexResponse = await app.inject({ method: "GET", url: "/atlas/index", headers });
    const status = responseData<Record<string, unknown>>(indexResponse);
    expect(status).toMatchObject({ indexTarget: null, activeGeneration: null });
    expect(status).not.toHaveProperty("database.integrity");
    expect(status.jobs).toMatchObject({ queued: 0, dispatched: 0, succeeded: 0, failed: 0 });

    expect((await app.inject({ method: "DELETE", url: "/atlas/documents/pasted", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/atlas/documents/pasted", headers })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "POST", url: "/atlas/read", headers, payload: { documentId: "pasted" } })).statusCode,
    ).toBe(404);
  }, 20000);

  it("imports concurrent uncategorized sources into one stable collection and protects it", async () => {
    await setup(null);
    const items = Array.from({ length: 12 }, (_, index) => ({
      origin: "create",
      title: "Created " + index,
      content: "body " + index,
    }));
    const imported = responseData<{ succeeded: number; failed: number }>(
      await app.inject({ method: "POST", url: "/atlas/documents/import", headers, payload: { items } }),
    );
    expect(imported).toMatchObject({ succeeded: 12, failed: 0 });
    const list = responseData<Array<{ collectionId: string }>>(
      await app.inject({ method: "GET", url: "/atlas/documents", headers }),
    );
    expect(list).toHaveLength(12);
    expect(new Set(list.map((document) => document.collectionId))).toEqual(
      new Set([UNCATEGORIZED_COLLECTION.id]),
    );
    const collections = responseData<Array<{ id: string }>>(
      await app.inject({ method: "GET", url: "/atlas/collections", headers }),
    );
    expect(collections).toHaveLength(1);

    expect(
      (await app.inject({
        method: "PATCH",
        url: "/atlas/collections/" + UNCATEGORIZED_COLLECTION.id,
        headers,
        payload: { name: "Renamed" },
      })).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({
        method: "POST",
        url: "/atlas/collections/" + UNCATEGORIZED_COLLECTION.id + "/disable",
        headers,
      })).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({
        method: "DELETE",
        url: "/atlas/collections/" + UNCATEGORIZED_COLLECTION.id,
        headers,
      })).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({
        method: "POST",
        url: "/atlas/collections",
        headers,
        payload: { name: UNCATEGORIZED_COLLECTION.name },
      })).statusCode,
    ).toBe(409);

    const disabled = responseData<{ id: string }>(
      await app.inject({ method: "POST", url: "/atlas/collections", headers, payload: { name: "Disabled" } }),
    );
    await app.inject({ method: "POST", url: "/atlas/collections/" + disabled.id + "/disable", headers });
    const after = responseData<Array<{ id: string; status: string }>>(
      await app.inject({ method: "GET", url: "/atlas/collections", headers }),
    );
    expect(after.find((collection) => collection.id === disabled.id)?.status).toBe("disabled");
  });

  it("rejects non-empty collection deletion and enforces atomic edit versions", async () => {
    await setup(null);
    const collection = responseData<{ id: string }>(
      await app.inject({ method: "POST", url: "/atlas/collections", headers, payload: { name: "Ops" } }),
    );
    await app.inject({
      method: "POST",
      url: "/atlas/documents/import",
      headers,
      payload: {
        items: [{ origin: "paste", title: "Runbook", documentId: "runbook", collectionId: collection.id, content: "v1" }],
      },
    });
    expect(
      (await app.inject({ method: "DELETE", url: "/atlas/collections/" + collection.id, headers })).statusCode,
    ).toBe(409);

    const edited = await app.inject({
      method: "PATCH",
      url: "/atlas/documents/runbook",
      headers,
      payload: { expectedVersion: 1, content: "v2" },
    });
    expect(edited.statusCode).toBe(200);
    const stale = await app.inject({
      method: "PATCH",
      url: "/atlas/documents/runbook",
      headers,
      payload: { expectedVersion: 1, content: "stale" },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "SOURCE_CHANGED" });
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/atlas/documents/runbook",
          headers,
          payload: { content: "missing version" },
        })
      ).statusCode,
    ).toBe(400);
    const detail = responseData<{ document: { content: string; contentVersion: number } }>(
      await app.inject({ method: "GET", url: "/atlas/documents/runbook", headers }),
    );
    expect(detail.document).toMatchObject({ content: "v2", contentVersion: 2 });

    await app.inject({ method: "DELETE", url: "/atlas/documents/runbook", headers });
    expect(
      (await app.inject({ method: "DELETE", url: "/atlas/collections/" + collection.id, headers })).statusCode,
    ).toBe(200);
  });

  it("indexes, searches, fences old versions and reports native receipts", async () => {
    await setup(new DeterministicTestProvider());
    await app.inject({
      method: "POST",
      url: "/atlas/documents/import",
      headers,
      payload: {
        items: [{ origin: "paste", title: "Runbook", documentId: "runbook", content: "蓝鲸计划恢复第一版" }],
      },
    });
    await host.idle();

    const status = responseData<{
      indexTarget: { descriptor: { fingerprint: string } } | null;
      activeGeneration: { id: string; fingerprint: string; stale: boolean } | null;
      documents: { indexed: number; pending: number };
      jobs: { succeeded: number };
    }>(await app.inject({ method: "GET", url: "/atlas/index", headers }));
    expect(status.indexTarget).not.toBeNull();
    expect(status.activeGeneration).not.toBeNull();
    expect(status.activeGeneration?.fingerprint).toBe(status.indexTarget?.descriptor.fingerprint);
    expect(status.activeGeneration?.stale).toBe(false);
    expect(status.documents).toMatchObject({ indexed: 1, pending: 0 });
    expect(status.jobs.succeeded).toBeGreaterThan(0);

    const jobs = responseData<
      Array<{
        status: string;
        embeddingReceipt: { chunks: number } | null;
        nativeTask: { outcome: string | null; status: string } | null;
      }>
    >(await app.inject({ method: "GET", url: "/atlas/index/jobs?status=succeeded", headers }));
    expect(jobs[0]).toMatchObject({
      status: "succeeded",
      nativeTask: { status: "terminal", outcome: "completed" },
    });
    expect(jobs[0].embeddingReceipt?.chunks).toBeGreaterThan(0);

    const search = responseData<{
      results: Array<{ chunkId: string; documentId: string; documentVersion: number }>;
    }>(await app.inject({ method: "POST", url: "/atlas/search", headers, payload: { query: "蓝鲸计划恢复" } }));
    const hit = search.results.find((result) => result.documentId === "runbook");
    expect(hit?.documentVersion).toBe(1);
    expect(
      (await app.inject({
        method: "POST",
        url: "/atlas/read",
        headers,
        payload: { documentId: "runbook", documentVersion: 1, startOffset: 0 },
      })).statusCode,
    ).toBe(200);

    const edited = await app.inject({
      method: "PATCH",
      url: "/atlas/documents/runbook",
      headers,
      payload: { expectedVersion: 1, content: "蓝鲸计划恢复第二版" },
    });
    expect(edited.statusCode).toBe(200);
    expect(
      (await app.inject({
        method: "POST",
        url: "/atlas/read",
        headers,
        payload: { documentId: "runbook", documentVersion: 1, startOffset: 0 },
      })).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({
        method: "POST",
        url: "/atlas/read",
        headers,
        payload: { documentId: "runbook", chunkId: hit?.chunkId },
      })).statusCode,
    ).toBe(404);

    await host.idle();
    const read = await app.inject({
      method: "POST",
      url: "/atlas/read",
      headers,
      payload: { documentId: "runbook", documentVersion: 2, startOffset: 0, maxChars: 4 },
    });
    expect(read.statusCode).toBe(200);
    expect(responseData<{ content: string; nextOffset: number | null }>(read)).toMatchObject({
      content: "蓝鲸计划",
      nextOffset: 4,
    });

    await app.inject({ method: "POST", url: "/atlas/documents/runbook/disable", headers });
    expect((await app.inject({ method: "GET", url: "/atlas/documents/runbook", headers })).statusCode).toBe(200);
    expect(
      (await app.inject({ method: "POST", url: "/atlas/read", headers, payload: { documentId: "runbook" } })).statusCode,
    ).toBe(404);
  }, 30000);

  it("surfaces sanitized native failure and retries through the existing manager", async () => {
    const provider = new FlakyProvider(new DeterministicTestProvider());
    await setup(provider);
    await app.inject({
      method: "POST",
      url: "/atlas/documents/import",
      headers,
      payload: { items: [{ origin: "paste", title: "Retry", content: "重试正文" }] },
    });
    await host.idle();
    const failed = responseData<
      Array<{ id: string; status: string; attempt: number; failureCode: string | null; failureReason: string | null }>
    >(await app.inject({ method: "GET", url: "/atlas/index/jobs?status=failed", headers }));
    expect(failed).toHaveLength(1);
    expect(failed[0].failureCode).toBe("EMBEDDING_FAILED");
    expect(failed[0].failureReason).not.toContain("sk-live-should-not-persist");

    expect(
      (await app.inject({ method: "POST", url: "/atlas/index/jobs/" + failed[0].id + "/retry", headers })).statusCode,
    ).toBe(200);
    await host.idle();
    const succeeded = responseData<Array<{ status: string; attempt: number }>>(
      await app.inject({ method: "GET", url: "/atlas/index/jobs?status=succeeded", headers }),
    );
    expect(succeeded[0]).toMatchObject({ status: "succeeded", attempt: 2 });
    const status = responseData<{ activeGeneration: { id: string } | null }>(
      await app.inject({ method: "GET", url: "/atlas/index", headers }),
    );
    expect(status.activeGeneration).not.toBeNull();
  }, 30000);
});
