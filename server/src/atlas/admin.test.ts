import { legacyExtensionToken } from "@/test-support/legacy-extension-token.js";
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
  createLocalLoginAccessToken,
  initializeAuthDatabase,
} from "@/db/auth.db.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { AtlasHost, atlasDatabasePath } from "./host.js";
import { AtlasAdminService } from "./admin-service.js";
import { registerAtlasAdminRoutes } from "./admin-routes.js";
import {
  DeterministicTestProvider,
  BarrierProvider,
  FlakyProvider,
} from "../../../packages/atlas/test/support/providers.ts";

import { connectAtlasForTest } from "../../../packages/atlas/test/support/mcp-client.ts";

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
          headers: { authorization: "Bearer " + legacyExtensionToken(user) },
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

    const listPage = responseData<{ items: Array<Record<string, unknown>>; nextCursor: string | null }>(
      await app.inject({ method: "GET", url: "/atlas/documents", headers }),
    );
    const list = listPage.items;
    expect(list).toHaveLength(2);
    expect(listPage.nextCursor).toBeNull();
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
    expect(status).toHaveProperty("database.dbPath", atlasDatabasePath(dir));
    expect((await app.inject({method:"GET",url:"/atlas/index"})).statusCode).toBe(401);
    expect((await app.inject({method:"GET",url:"/atlas/index",headers:{authorization:"Bearer "+legacyExtensionToken(user)}})).statusCode).toBe(401);
    expect(status.jobs).toMatchObject({ queued: 0, dispatched: 0, succeeded: 0, failed: 0 });

    expect((await app.inject({ method: "DELETE", url: "/atlas/documents/pasted", headers })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/atlas/documents/pasted", headers })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: "POST", url: "/atlas/read", headers, payload: { documentId: "pasted" } })).statusCode,
    ).toBe(404);
  }, 20000);

  it("paginates management documents with a filter-bound cursor and bounded filters", async () => {
    await setup(null);
    const collection = responseData<{ id: string }>(
      await app.inject({ method: "POST", url: "/atlas/collections", headers, payload: { name: "Paged" } }),
    );
    const empty = responseData<{ items: unknown[]; nextCursor: string | null }>(
      await app.inject({
        method: "GET",
        url: "/atlas/documents?collectionId=" + collection.id,
        headers,
      }),
    );
    expect(empty).toEqual({ items: [], nextCursor: null });

    await app.inject({
      method: "POST",
      url: "/atlas/documents/import",
      headers,
      payload: {
        items: Array.from({ length: 7 }, (_, index) => ({
          origin: "create",
          documentId: "page-" + index,
          title: "Paged Document " + index,
          content: "synthetic body " + index,
          collectionId: collection.id,
        })),
      },
    });

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query = new URLSearchParams({ collectionId: collection.id, limit: "2" });
      if (cursor) query.set("cursor", cursor);
      const response = await app.inject({
        method: "GET",
        url: "/atlas/documents?" + query.toString(),
        headers,
      });
      expect(response.statusCode).toBe(200);
      const page = responseData<{ items: Array<Record<string, unknown>>; nextCursor: string | null }>(response);
      expect(page.items.length).toBeLessThanOrEqual(2);
      for (const item of page.items) {
        expect(item).not.toHaveProperty("content");
        expect(item).not.toHaveProperty("normalizedText");
        expect(item).toHaveProperty("indexStatus");
      }
      seen.push(...page.items.map((item) => String(item.id)));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(4);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);

    const first = responseData<{ items: Array<{ id: string }>; nextCursor: string | null }>(
      await app.inject({
        method: "GET",
        url: "/atlas/documents?collectionId=" + collection.id + "&limit=2",
        headers,
      }),
    );
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/atlas/documents?collectionId=" + collection.id + "&q=Document&cursor=" + first.nextCursor,
          headers,
        })
      ).statusCode,
    ).toBe(400);
    const invalidCursor = await app.inject({
      method: "GET",
      url: "/atlas/documents?cursor=not-a-cursor!",
      headers,
    });
    expect(invalidCursor.statusCode).toBe(400);
    expect(invalidCursor.json()).toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(
      (
        await app.inject({ method: "GET", url: "/atlas/documents?limit=201", headers })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({ method: "GET", url: "/atlas/documents?limit=nope", headers })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({ method: "GET", url: "/atlas/documents?indexStatus=unknown", headers })
      ).statusCode,
    ).toBe(400);

    const searched = responseData<{ items: Array<{ id: string }>; nextCursor: string | null }>(
      await app.inject({
        method: "GET",
        url: "/atlas/documents?collectionId=" + collection.id + "&q=document%205",
        headers,
      }),
    );
    expect(searched.items.map((item) => item.id)).toEqual(["page-5"]);
    const pending = responseData<{ items: Array<{ id: string; indexStatus: string }> }>(
      await app.inject({
        method: "GET",
        url: "/atlas/documents?collectionId=" + collection.id + "&indexStatus=pending",
        headers,
      }),
    );
    expect(pending.items).toHaveLength(7);
    expect(pending.items.every((item) => item.indexStatus === "pending")).toBe(true);
  });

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
    const list = responseData<{ items: Array<{ collectionId: string }>; nextCursor: string | null }>(
      await app.inject({ method: "GET", url: "/atlas/documents", headers }),
    ).items;
    expect(list).toHaveLength(12);
    expect(new Set(list.map((document) => document.collectionId))).toEqual(
      new Set([UNCATEGORIZED_COLLECTION.id]),
    );
    const collections = responseData<Array<{ id: string }>>(
      await app.inject({ method: "GET", url: "/atlas/collections", headers }),
    );
    expect(collections).toHaveLength(1);
    expect(collections[0]).toMatchObject({
      id: UNCATEGORIZED_COLLECTION.id, isSystem: true,
      activeDocuments: 12, disabledDocuments: 0, deletedDocuments: 0,
    });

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

  it("persists true source categories and reports only admitted index actions", async () => {
    await setup(null);
    const importReply = await app.inject({method:"POST",url:"/atlas/documents/import",headers,payload:{items:[
      {origin:"paste",documentId:"p",title:"Pasted",content:"pasted"},
      {origin:"create",documentId:"n",title:"New",content:"created"},
      {origin:"upload",documentId:"u",fileName:"sample.txt",content:"uploaded"},
    ]}});
    expect(responseData<{succeeded:number}>(importReply).succeeded).toBe(3);
    expect((await app.inject({method:"POST",url:"/atlas/index/resume",headers})).statusCode).toBe(503);
    expect(responseData(await app.inject({method:"POST",url:"/atlas/index/cancel",headers}))).toEqual({cancellationRequested:false});
    await app.inject({method:"PATCH",url:"/atlas/documents/p",headers,payload:{expectedVersion:1,content:"edited"}});
    await host.close();
    const reopened = new AtlasHost(atlasDatabasePath(dir),()=>{});
    cleanup.unshift(()=>reopened.close());
    reopened.start(null);
    expect((await reopened.access(r=>r.manager.listDocumentSummaries())).items).toEqual(expect.arrayContaining([
      expect.objectContaining({id:"p",origin:"paste",sourcePath:""}),
      expect.objectContaining({id:"n",origin:"create",sourcePath:""}),
      expect.objectContaining({id:"u",origin:"upload",sourcePath:"sample.txt"}),
    ]));
    expect(await reopened.access(r=>r.manager.documentVersions("p").map(v=>v.origin))).toEqual(["paste","paste"]);
    await expect(reopened.access(r=>r.manager.importDocument({id:"p",collectionId:UNCATEGORIZED_COLLECTION.id,title:"Replaced",content:"replacement",mediaType:"text/plain",origin:"create"}))).rejects.toMatchObject({code:"CONFLICT"});
  });

  it("only acknowledges active cancellation; the native receipt determines outcome", async () => {
    const provider = new BarrierProvider(new DeterministicTestProvider());
    await setup(provider);
    cleanup.unshift(()=>provider.release());
    expect(responseData(await app.inject({method:"POST",url:"/atlas/index/resume",headers}))).toEqual({requested:false,reason:"no-pending-work"});
    provider.block();
    await app.inject({method:"POST",url:"/atlas/documents/import",headers,payload:{items:[{origin:"paste",title:"Cancel",content:"synthetic cancellation"}]}});
    await provider.entered;
    expect(responseData(await app.inject({method:"POST",url:"/atlas/index/resume",headers}))).toEqual({requested:false,reason:"already-running"});
    expect(responseData(await app.inject({method:"POST",url:"/atlas/index/cancel",headers}))).toEqual({cancellationRequested:true});
    expect(responseData(await app.inject({method:"POST",url:"/atlas/index/cancel",headers}))).toEqual({cancellationRequested:false});
    expect(responseData(await app.inject({method:"GET",url:"/atlas/index/jobs?status=failed",headers}))).toEqual(expect.arrayContaining([expect.objectContaining({failureCode:"CANCELLED",nativeTask:expect.objectContaining({outcome:"aborted"})})]));
    expect(responseData(await app.inject({method:"POST",url:"/atlas/index/resume",headers}))).toEqual({requested:false,reason:"no-pending-work"});
  },20000);

  it("HTTP mutations and two independent stdio MCP processes share the same database and source fencing", async () => {
    await setup(new DeterministicTestProvider());
    await app.inject({method:"POST",url:"/atlas/documents/import",headers,payload:{items:[{origin:"paste",documentId:"mcp-doc",title:"Shared",content:"蓝鲸计划第一版"}]}});
    await host.idle();
    const mcp = await connectAtlasForTest(atlasDatabasePath(dir));
    const plain = await connectAtlasForTest(atlasDatabasePath(dir),false);
    cleanup.unshift(()=>mcp.close(),()=>plain.close());
    expect((await mcp.list()).tools.map(t=>t.name).sort()).toEqual(["atlas_list","atlas_read","atlas_search"]);
    const result = await mcp.call("atlas_search",{query:"蓝鲸计划"});
    expect(result.isError).toBe(false);
    expect(result.payload.results).toEqual(expect.arrayContaining([expect.objectContaining({documentId:"mcp-doc",documentVersion:1})]));
    const http = responseData<{results:Array<{chunkId:string}>}>(await app.inject({method:"POST",url:"/atlas/search",headers,payload:{query:"蓝鲸计划"}}));
    expect(http.results[0].chunkId).toBe(result.payload.results[0].chunkId);
    expect((await plain.call("atlas_read",{document_id:"mcp-doc"})).payload.content).toBe("蓝鲸计划第一版");
    expect((await plain.call("atlas_search",{query:"蓝鲸计划"})).isError).toBe(true);
    await app.inject({method:"PATCH",url:"/atlas/documents/mcp-doc",headers,payload:{expectedVersion:1,content:"蓝鲸计划第二版"}});
    expect((await mcp.call("atlas_read",{document_id:"mcp-doc",document_version:1})).isError).toBe(true);
    await host.idle();
    expect((await mcp.call("atlas_search",{query:"蓝鲸计划"})).payload.results).toEqual(expect.arrayContaining([expect.objectContaining({documentId:"mcp-doc",documentVersion:2})]));
    await app.inject({method:"POST",url:"/atlas/documents/mcp-doc/disable",headers});
    expect((await plain.call("atlas_read",{document_id:"mcp-doc"})).isError).toBe(true);
    expect((await app.inject({method:"GET",url:"/atlas/documents/mcp-doc",headers})).statusCode).toBe(200);
    await app.inject({method:"DELETE",url:"/atlas/documents/mcp-doc",headers});
    expect((await plain.call("atlas_read",{document_id:"mcp-doc"})).isError).toBe(true);
  },30000);

  it("persists retrieval strategy, validates changes, applies immediately to HTTP/MCP and never rebuilds", async () => {
    await setup(new DeterministicTestProvider());
    await app.inject({
      method: "POST",
      url: "/atlas/documents/import",
      headers,
      payload: {
        items: [{ origin: "paste", documentId: "retrieval-doc", title: "Retrieval", content: "蓝鲸计划 检索策略 恢复" }],
      },
    });
    await host.idle();
    const statusBefore = responseData<{
      corpusVersion: number;
      activeGeneration: { id: string } | null;
      indexTarget: { descriptor: { fingerprint: string } } | null;
      jobs: { queued: number; dispatched: number; succeeded: number; failed: number };
    }>(await app.inject({ method: "GET", url: "/atlas/index", headers }));
    const jobsBefore = responseData<Array<{ id: string }>>(
      await app.inject({ method: "GET", url: "/atlas/index/jobs", headers }),
    );
    const mcp = await connectAtlasForTest(atlasDatabasePath(dir));
    cleanup.unshift(() => mcp.close());

    expect((await app.inject({ method: "GET", url: "/atlas/retrieval" })).statusCode).toBe(401);
    const initial = responseData<{
      policy: Record<string, unknown>;
      defaults: Record<string, unknown>;
      limits: Record<string, unknown>;
    }>(await app.inject({ method: "GET", url: "/atlas/retrieval", headers }));
    expect(initial.policy).toEqual({
      mode: "hybrid",
      lexicalWeight: 50,
      vectorWeight: 50,
      rrfK: 60,
      candidateLimit: 40,
      defaultLimit: 5,
    });
    expect(initial.defaults).toEqual(initial.policy);
    expect(initial.limits).toMatchObject({ minWeight: 1, maxWeight: 99, maxCandidateLimit: 200, maxDefaultLimit: 20 });

    const invalidBodies = [
      { ...initial.policy, extra: true },
      { ...initial.policy, mode: "semantic" },
      { ...initial.policy, lexicalWeight: 0, vectorWeight: 100 },
      { ...initial.policy, lexicalWeight: 30, vectorWeight: 60 },
      { ...initial.policy, rrfK: 0 },
      { ...initial.policy, candidateLimit: 5, defaultLimit: 8 },
      { ...initial.policy, defaultLimit: 21 },
    ];
    for (const body of invalidBodies) {
      const invalid = await app.inject({ method: "PUT", url: "/atlas/retrieval", headers, payload: body });
      expect(invalid.statusCode).toBe(400);
      expect((invalid.json() as { code: string }).code).toBe("INVALID_ARGUMENT");
    }
    expect(
      responseData<{ policy: Record<string, unknown> }>(
        await app.inject({ method: "GET", url: "/atlas/retrieval", headers }),
      ).policy,
    ).toEqual(initial.policy);

    const policy = {
      mode: "hybrid",
      lexicalWeight: 30,
      vectorWeight: 70,
      rrfK: 5,
      candidateLimit: 50,
      defaultLimit: 10,
    };
    const saved = responseData<{ policy: Record<string, unknown> }>(
      await app.inject({ method: "PUT", url: "/atlas/retrieval", headers, payload: policy }),
    );
    expect(saved.policy).toEqual(policy);

    const search = responseData<{
      results: Array<{ documentId: string }>;
      meta: {
        mode: string;
        limit: number;
        limitSource: string;
        fusion: { rrfK: number; candidateLimit: number; weights: { lexical: number; vector: number } };
        policy: Record<string, unknown>;
      };
    }>(await app.inject({ method: "POST", url: "/atlas/search", headers, payload: { query: "蓝鲸计划 检索" } }));
    expect(search.results[0].documentId).toBe("retrieval-doc");
    expect(search.meta).toMatchObject({
      mode: "hybrid",
      limit: 10,
      limitSource: "setting",
      fusion: { rrfK: 5, candidateLimit: 50, weights: { lexical: 30, vector: 70 } },
      policy,
    });
    const mcpResult = await mcp.call("atlas_search", { query: "蓝鲸计划 检索" });
    expect(mcpResult.isError).toBe(false);
    expect(mcpResult.payload.meta).toMatchObject({
      mode: "hybrid",
      limit: 10,
      limitSource: "setting",
      fusion: { rrfK: 5, candidateLimit: 50, weights: { lexical: 30, vector: 70 } },
      policy,
    });
    const explicitMcp = await mcp.call("atlas_search", { query: "蓝鲸计划 检索", limit: 1 });
    expect(explicitMcp.payload.meta).toMatchObject({ limit: 1, limitSource: "caller" });

    const statusAfter = responseData<{
      corpusVersion: number;
      activeGeneration: { id: string } | null;
      indexTarget: { descriptor: { fingerprint: string } } | null;
      jobs: { queued: number; dispatched: number; succeeded: number; failed: number };
    }>(await app.inject({ method: "GET", url: "/atlas/index", headers }));
    const jobsAfter = responseData<Array<{ id: string }>>(
      await app.inject({ method: "GET", url: "/atlas/index/jobs", headers }),
    );
    expect(statusAfter).toEqual(statusBefore);
    expect(jobsAfter.map((job) => job.id)).toEqual(jobsBefore.map((job) => job.id));

    const reset = responseData<{ policy: Record<string, unknown> }>(
      await app.inject({ method: "POST", url: "/atlas/retrieval/reset", headers }),
    );
    expect(reset.policy).toEqual(initial.policy);
    const resetSearch = responseData<{
      meta: { fusion: { rrfK: number; weights: { lexical: number; vector: number } }; policy: Record<string, unknown> };
    }>(await app.inject({ method: "POST", url: "/atlas/search", headers, payload: { query: "蓝鲸计划" } }));
    expect(resetSearch.meta.fusion).toMatchObject({ rrfK: 60, weights: { lexical: 50, vector: 50 } });

    await app.inject({ method: "PUT", url: "/atlas/retrieval", headers, payload: policy });
    await host.close();
    const reopened = new AtlasHost(atlasDatabasePath(dir), () => {});
    cleanup.unshift(() => reopened.close());
    reopened.start(new DeterministicTestProvider());
    host = reopened;
    expect(await reopened.access((runtime) => runtime.manager.retrievalPolicy())).toEqual(policy);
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
