import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, test, vi } from "vitest";
import Fastify from "fastify";
import {
  initializeAuthDatabase,
  createAccessToken,
  createLocalLoginAccessToken,
  getAuthUserFromRequest,
} from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/mcp/bootstrap.js";
import { clearHarnessRegistry } from "@/harness/registry.js";
import * as harnessInvocations from "@/harness/invocations.js";
import {
  knowledgeBaseRepository,
  roleRepository,
  userRepository,
} from "@/db/repositories";
import { tailscaleRemoteAccessRepository } from "@/db/repositories/tailscale-remote-access.repository.js";
import proxyProviderRoute from "@/routes/proxy-provider/index.js";
import { getLoggerConfig } from "@/logger";
import { knowledgeBaseService } from "@/services/knowledge-base.service.js";
import { providerProxyService } from "@/services/provider-proxy.service/index.js";
import * as providerResolution from "@/services/provider-proxy.service/resolution.js";
import { ragPipeline } from "@/services/rag-pipeline.js";
import { threadService } from "@/services/thread.service.js";
import { sendRouteError } from "@/utils/route-errors.js";
import * as agentModule from "@/agent/index.js";
import { persistAssistantMessage } from "@/routes/proxy-provider/message-persistence.js";
import { shouldUseThreadRag } from "./chat.routes.js";
import {
  resolveChatToolSurface,
  __chatToolSurfaceTestUtils,
} from "./chat-tool-surface.js";
import { executeDefaultChatToolLoop } from "./chat-tool-loop.js";
import {
  CLOUD_INTERNAL_REQUEST_HEADER,
  cloudLocalRequestAuthority,
} from "@/services/cloud-local-request-authority.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { configureAgentRunPersistence } from "@/agent/run-store";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { providerSettingsService } from "@/services/provider-settings.service";
import { modelConfigRepository } from "@/db";
import { cloudRemoteAccessMode } from "@/services/cloud-remote-access-mode.service.js";

const testDbPath = createTimestampedTestArtifactPath(
  "db",
  "rag-demo-proxy-provider",
  ".sqlite",
);
const defaultWorkspaceRoot = createTimestampedTestArtifactPath(
  "workspace",
  "rag-demo-proxy-provider-default",
);
fs.mkdirSync(defaultWorkspaceRoot, { recursive: true });

process.env.DATABASE_URL = `file:${testDbPath}`;
process.env.UI_CHAT_WORKSPACE_ROOT = defaultWorkspaceRoot;

const originalWebSearchEnv = {
  TAVILY_API_KEY: process.env.TAVILY_API_KEY,
  SEARXNG_BASE_URL: process.env.SEARXNG_BASE_URL,
};

const restoreWebSearchEnv = () => {
  if (originalWebSearchEnv.TAVILY_API_KEY === undefined) {
    delete process.env.TAVILY_API_KEY;
  } else {
    process.env.TAVILY_API_KEY = originalWebSearchEnv.TAVILY_API_KEY;
  }
  if (originalWebSearchEnv.SEARXNG_BASE_URL === undefined) {
    delete process.env.SEARXNG_BASE_URL;
  } else {
    process.env.SEARXNG_BASE_URL = originalWebSearchEnv.SEARXNG_BASE_URL;
  }
};

const enableTestWebSearchProvider = () => {
  process.env.TAVILY_API_KEY = "chat-surface-test-key";
  delete process.env.SEARXNG_BASE_URL;
};


initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeRoleDatabase();
initializeThreadDatabase();

afterEach(() => {
  restoreWebSearchEnv();
});

afterAll(() => {
  restoreWebSearchEnv();
  try {
    fs.rmSync(testDbPath, { force: true });
    fs.rmSync(defaultWorkspaceRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup failure on Windows file locking
  }
});

const createAuthedApp = async (user: {
  id: number;
  username: string;
  role: "admin" | "user";
}) => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async (request) => {
    request.authUser = user;
  });
  await app.register(proxyProviderRoute);
  return app;
};

// T3 Remote Gateway fixture: the real auth resolver is used so paired device
// credentials and Cloud one-shot capabilities are exercised, not bypassed.
const createRemoteGatewayApp = async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async (request, reply) => {
    const user = getAuthUserFromRequest(request);
    if (!user) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    request.authUser = user;
  });
  await app.register(proxyProviderRoute);
  await app.register((await import("@/agent/routes")).default);
  // DSK-018 fixture: paired Direct devices are admitted only while the native
  // Cloud lifecycle confirms a signed-out Desktop. Tests that exercise the
  // denial path switch this to signed_in explicitly.
  cloudRemoteAccessMode.applyNativeSessionState("signed_out");
  return app;
};

const createPairedDeviceCredential = (
  user: {
    id: number;
    username: string;
    role: "admin" | "user";
  },
  permissions: Array<"messages:write" | "messages:read" | "agent:read" | "agent:approve" | "agent:control" | "threads:read"> = [
    "messages:write",
    "messages:read",
  ],
) => {
  const deviceId = `device-${crypto.randomUUID()}`;
  const credential = `mira_device_${deviceId}.${randomBytes(32).toString("base64url")}`;
  tailscaleRemoteAccessRepository.createDevice({
    id: deviceId,
    userId: user.id,
    name: "Mira Mobile test",
    platform: "android",
    permissions,
    tokenHash: createHash("sha256").update(credential, "utf8").digest("hex"),
    createdAt: new Date().toISOString(),
  });
  return credential;
};

const issueCloudChatCapability = (user: {
  id: number;
  username: string;
  role: "admin" | "user";
}) => {
  const capability = cloudLocalRequestAuthority.issue(
    {
      owner: { id: user.id, username: user.username, role: user.role },
      accountId: "account-a",
      hostId: "host-a",
      mobileDeviceId: "phone-a",
      revision: 1,
      scopes: ["messages:write"],
    },
    "POST",
    "/proxy/chat/default",
  );
  assert.ok(capability);
  return capability;
};

test("shouldUseThreadRag only depends on knowledgeBaseId and required runtime inputs", () => {
  assert.equal(
    shouldUseThreadRag({
      knowledgeBaseId: "kb-1",
      ragInput: {
        question: "hello",
        conversationHistory: [],
      },
      threadId: "thread-1",
      hasAuthUser: true,
    }),
    true,
  );

  assert.equal(
    shouldUseThreadRag({
      knowledgeBaseId: null,
      ragInput: {
        question: "hello",
        conversationHistory: [],
      },
      threadId: "thread-1",
      hasAuthUser: true,
    }),
    false,
  );

  assert.equal(
    shouldUseThreadRag({
      knowledgeBaseId: "kb-1",
      ragInput: null,
      threadId: "thread-1",
      hasAuthUser: true,
    }),
    false,
  );

  assert.equal(
    shouldUseThreadRag({
      knowledgeBaseId: "kb-1",
      ragInput: {
        question: "hello",
        conversationHistory: [],
      },
      threadId: undefined,
      hasAuthUser: true,
    }),
    false,
  );
});

test("resolveChatToolSurface excludes the default web_search tool when its runtime is unavailable", () => {
  delete process.env.TAVILY_API_KEY;
  delete process.env.SEARXNG_BASE_URL;
  clearHarnessRegistry();
  resetHarnessRuntime();
  initializeHarnessRuntime();

  assert.deepEqual(resolveChatToolSurface(), []);
});

test("resolveChatToolSurface exposes only allowlisted safe chat tools by default", () => {
  enableTestWebSearchProvider();
  clearHarnessRegistry();
  resetHarnessRuntime();
  initializeHarnessRuntime();

  const toolSurface = resolveChatToolSurface();

  assert.ok(toolSurface.length > 0);
  assert.deepEqual(
    toolSurface.map((tool) => tool.id),
    [...__chatToolSurfaceTestUtils.DEFAULT_CHAT_TOOL_ALLOWLIST],
  );
  assert.ok(toolSurface.every((tool) => tool.id !== "terminal"));
});

test("resolveChatToolSurface respects custom allowlist and maxTools trimming", () => {
  enableTestWebSearchProvider();
  clearHarnessRegistry();
  resetHarnessRuntime();
  initializeHarnessRuntime();

  const toolSurface = resolveChatToolSurface({
    allowlist: ["web_search", "read_list", "list", "read"],
    maxTools: 3,
  });

  assert.equal(toolSurface.length, 3);
  assert.deepEqual(
    new Set(toolSurface.map((tool) => tool.id)),
    new Set(["list", "read", "web_search"]),
  );
  assert.ok(toolSurface.every((tool) => tool.id !== "read_list"));
  assert.ok(toolSurface.every((tool) => tool.id !== "terminal"));
});


test("executeDefaultChatToolLoop invokes Harness when the provider returns a tool call", async () => {
  clearHarnessRegistry();
  resetHarnessRuntime();
  initializeHarnessRuntime();

  const originalFetch = globalThis.fetch;
  const resolveProviderForRoleSpy = vi
    .spyOn(providerResolution, "resolveProviderForRole")
    .mockReturnValue({
      providerCode: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "test-key",
      model: "gpt-4o-mini",
      modelConfigId: "cfg-test",
      params: {},
    });

  const toolCallResponse = {
    id: "chatcmpl-tool-1",
    object: "chat.completion",
    created: 0,
    model: "mock-model",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "web_search",
                arguments: JSON.stringify({ query: "hello world" }),
              },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
  };

  const finalResponse = {
    id: "chatcmpl-tool-2",
    object: "chat.completion",
    created: 0,
    model: "mock-model",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: "final answer after tool",
        },
        finish_reason: "stop",
      },
    ],
  };

  let executeHarnessInvocationCalls = 0;
  const executeHarnessInvocationSpy = vi
    .spyOn(harnessInvocations, "executeHarnessInvocation")
    .mockImplementation(async () => {
      executeHarnessInvocationCalls += 1;
    return {
      id: "inv-1",
      toolId: "web_search",
      status: "completed",
      args: { query: "hello world" },
      artifacts: [],
      result: {
        query: "hello world",
        provider: "tavily",
        results: [{ title: "result", link: "https://example.com", snippet: "snippet" }],
      },
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    };
    });

  let fetchCallCount = 0;
  globalThis.fetch = (async () => {
    fetchCallCount += 1;
    const payload = fetchCallCount === 1 ? toolCallResponse : finalResponse;
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const result = await executeDefaultChatToolLoop({
      requestedProvider: "default",
      threadId: "thread-1",
      userId: 1,
      agentEnabled: true,
      messages: [
        {
          role: "user",
          content: "hello",
          parts: [{ type: "text", text: "hello" }],
        },
      ],
    });

    assert.equal(executeHarnessInvocationCalls, 1);
    assert.equal(result?.answer, "final answer after tool");
  } finally {
    resolveProviderForRoleSpy.mockRestore();
    executeHarnessInvocationSpy.mockRestore();
    globalThis.fetch = originalFetch;
  }
});


test("POST /proxy/chat/default routes knowledge-bound threads into the RAG branch", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const knowledgeBase = knowledgeBaseRepository.create({
    name: `KB-${crypto.randomUUID()}`,
    description: "",
    status: "active",
    chunkingConfigJson: "{}",
    metadataJson: "{}",
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Existing title",
    knowledgeBaseId: knowledgeBase.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalStreamChat = providerProxyService.streamChat;
  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  const originalAssistantStream = ragPipeline.assistantStream;
  const originalGetKnowledgeBaseById = knowledgeBaseService.getKnowledgeBaseById;
  let streamChatCalls = 0;
  let persistedStreamCalls = 0;
  let ragAssistantStreamCalls = 0;

  knowledgeBaseService.getKnowledgeBaseById = ((id: string) => {
    const current = originalGetKnowledgeBaseById(id);
    return current
      ? {
          ...current,
          enabledDocumentCount: Math.max(current.enabledDocumentCount, 1),
        }
      : null;
  }) as typeof knowledgeBaseService.getKnowledgeBaseById;

  providerProxyService.streamChat = () => {
    streamChatCalls += 1;
    return Readable.from(["unexpected"]);
  };
  providerProxyService.createPersistedChatStream = () => {
    persistedStreamCalls += 1;
    return Readable.from(["unexpected"]);
  };
  ragPipeline.assistantStream = (() => {
    ragAssistantStreamCalls += 1;
    return Readable.from(["data: [DONE]\n\n"]);
  }) as typeof ragPipeline.assistantStream;

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messages: [
          {
            role: "user",
            parts: [{ type: "text", text: "hello rag" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.match(
      response.headers["content-type"] ?? "",
      /^text\/event-stream/i,
    );
    assert.equal(streamChatCalls, 0);
    assert.equal(persistedStreamCalls, 0);
    assert.equal(ragAssistantStreamCalls, 1);
  } finally {
    providerProxyService.streamChat = originalStreamChat;
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    ragPipeline.assistantStream = originalAssistantStream;
    knowledgeBaseService.getKnowledgeBaseById = originalGetKnowledgeBaseById;
    await app.close();
  }
}, 15_000);

test("POST /proxy/chat/default passes bound role request context into the RAG branch", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const knowledgeBase = knowledgeBaseRepository.create({
    name: `KB-${crypto.randomUUID()}`,
    description: "",
    status: "active",
    chunkingConfigJson: "{}",
    metadataJson: "{}",
  });
  const role = roleRepository.create({
    userId: user.id,
    name: "Programmer",
    summary: "Writes and verifies code carefully",
    avatarId: "pilot-helper",
    status: "active",
    tagsJson: JSON.stringify(["code"]),
    promptJson: JSON.stringify({
      description: "你是一个程序员人设。",
      worldview: "遇到可验证问题优先验证。",
      persona: "直接、克制、基于事实。",
      scenario: "",
      exampleDialogues: "",
      style: "简洁",
      constraints: "不要假装运行过代码。",
    }),
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Existing title",
    knowledgeBaseId: knowledgeBase.id,
    roleId: role.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalAssistantStream = ragPipeline.assistantStream;
  const originalGetKnowledgeBaseById = knowledgeBaseService.getKnowledgeBaseById;
  let capturedInput:
    | Parameters<typeof ragPipeline.assistantStream>[0]
    | null = null;
  knowledgeBaseService.getKnowledgeBaseById = ((id: string) => {
    const current = originalGetKnowledgeBaseById(id);
    return current
      ? {
          ...current,
          enabledDocumentCount: Math.max(current.enabledDocumentCount, 1),
        }
      : null;
  }) as typeof knowledgeBaseService.getKnowledgeBaseById;
  ragPipeline.assistantStream = ((input) => {
    capturedInput = input;
    return Readable.from([""]);
  }) as typeof ragPipeline.assistantStream;

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messages: [
          {
            role: "system",
            parts: [{ type: "text", text: "debug system prompt that should be ignored" }],
          },
          {
            role: "assistant",
            parts: [{ type: "text", text: "previous visible answer" }],
          },
          {
            role: "user",
            parts: [{ type: "text", text: "hello rag" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.match(
      response.headers["content-type"] ?? "",
      /^text\/event-stream/i,
    );
    assert.ok(capturedInput);
    assert.match(
      capturedInput?.requestContextMessages?.[0]?.content ?? "",
      /程序员人设|不要假装运行过代码/,
    );
    assert.deepEqual(capturedInput?.conversationHistory, [
      {
        role: "assistant",
        content: "previous visible answer",
        parts: [{ type: "text", text: "previous visible answer" }],
      },
    ]);
    assert.ok(
      !capturedInput?.conversationHistory?.some((message) =>
        /程序员人设|不要假装运行过代码/.test(message.content),
      ),
    );
  } finally {
    ragPipeline.assistantStream = originalAssistantStream;
    knowledgeBaseService.getKnowledgeBaseById = originalGetKnowledgeBaseById;
    await app.close();
  }
});

test("POST /proxy/chat/default routes non-RAG threads into persisted default chat", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Existing title",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalStreamChat = providerProxyService.streamChat;
  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockResolvedValue({
      run: null,
      output: {
        answer: "",
        observations: [],
        retrievedChunks: [],
        status: "completed",
      },
    } as never);
  let streamChatCalls = 0;
  let persistedStreamCalls = 0;
  let capturedThreadId = "";
  let capturedUserMessageId = "";

  providerProxyService.streamChat = () => {
    streamChatCalls += 1;
    return Readable.from(["unexpected"]);
  };
  providerProxyService.createPersistedChatStream = (input) => {
    persistedStreamCalls += 1;
    capturedThreadId = input.threadId;
    capturedUserMessageId = input.userMessageId;
    return Readable.from([""]);
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-message-1",
        messages: [
          {
            id: "user-message-1",
            role: "user",
            parts: [{ type: "text", text: "hello default" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(streamChatCalls, 0);
    assert.equal(persistedStreamCalls, 1);
    assert.equal(createAndRunAgentSpy.mock.calls.length, 0);
    assert.equal(capturedThreadId, thread.id);
    assert.equal(capturedUserMessageId, "user-message-1");
  } finally {
    providerProxyService.streamChat = originalStreamChat;
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("paired Direct credentials are denied while Mira Cloud is signed in and recover after sign-out", async () => {
  const user = userRepository.create({
    username: "remote-cloud-mode-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const app = await createRemoteGatewayApp();
  const credential = createPairedDeviceCredential(user, ["messages:write", "threads:read"]);
  const directAuth = { authorization: `Bearer ${credential}` };
  const makePayload = () => {
    const thread = threadService.createThread({
      userId: user.id, title: "Cloud mode " + crypto.randomUUID(),
    });
    const userMessage = threadService.createMessage(thread.id, user.id, {
      id: "tail-" + crypto.randomUUID(), role: "user",
      content: "Earlier", parts: [{ type: "text", text: "Earlier" }],
    });
    const tail = threadService.createMessage(thread.id, user.id, {
      id: "tail-reply-" + crypto.randomUUID(), parentId: userMessage.id,
      role: "assistant", content: "Earlier answer",
      parts: [{ type: "text", text: "Earlier answer" }],
    });
    const id = "cloud-mode-" + crypto.randomUUID();
    return {
      id: thread.id, messageId: id,
      appendAtTail: { expectedTailMessageId: tail.id },
      messages: [{ id, role: "user",
        parts: [{ type: "text", text: "Cloud mode question" }] }],
    };
  };
  const original = providerProxyService.createPersistedChatStream;
  const provider = vi.fn(() => Readable.from([""]));
  providerProxyService.createPersistedChatStream = provider;
  try {
    const directPayload = makePayload();
    cloudRemoteAccessMode.applyNativeSessionState("signed_in");
    const denied = await app.inject({
      method: "POST", url: "/proxy/chat/default", headers: directAuth,
      payload: directPayload,
    });
    assert.equal(denied.statusCode, 403, denied.body);
    assert.equal(provider.mock.calls.length, 0);

    cloudRemoteAccessMode.applyNativeSessionState("restoring");
    const restoring = await app.inject({
      method: "POST", url: "/proxy/chat/default", headers: directAuth,
      payload: directPayload,
    });
    assert.equal(restoring.statusCode, 403, restoring.body);
    assert.equal(provider.mock.calls.length, 0);

    // A denied Direct request must not fall through to local or Cloud
    // authority; those independent positive controls keep working.
    const localJwt = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { authorization: `Bearer ${createAccessToken(user)}` },
      payload: makePayload(),
    });
    assert.equal(localJwt.statusCode, 200, localJwt.body);
    const cloud = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { [CLOUD_INTERNAL_REQUEST_HEADER]: issueCloudChatCapability(user) },
      payload: makePayload(),
    });
    assert.equal(cloud.statusCode, 200, cloud.body);
    assert.equal(provider.mock.calls.length, 2);

    cloudRemoteAccessMode.applyNativeSessionState("signed_out");
    const allowed = await app.inject({
      method: "POST", url: "/proxy/chat/default", headers: directAuth,
      payload: directPayload,
    });
    assert.equal(allowed.statusCode, 200, allowed.body);
    assert.equal(provider.mock.calls.length, 3);
  } finally {
    providerProxyService.createPersistedChatStream = original;
    cloudRemoteAccessMode.reset();
    await app.close();
  }
});

test("paired device append uses Host history and never truncates earlier messages; stale turn conflicts", async () => {
  const user = userRepository.create({
    username: "remote-append-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const thread = threadService.createThread({ userId: user.id, title: "Existing history" });
  const before = threadService.createMessage(thread.id,user.id,{
    id:"before-"+crypto.randomUUID(),role:"user",
    content:"Earlier question",parts:[{type:"text",text:"Earlier question"}],
  });
  const reply = threadService.createMessage(thread.id,user.id,{
    id:"reply-"+crypto.randomUUID(),parentId:before.id,role:"assistant",
    content:"Earlier answer",parts:[{type:"text",text:"Earlier answer"}],
  });
  const app = await createRemoteGatewayApp();
  const credential = createPairedDeviceCredential(user);
  const auth = { authorization: `Bearer ${credential}` };
  const original = providerProxyService.createPersistedChatStream;
  let modelMessages: Array<{role:string;content:string;id?:string}> = [];
  providerProxyService.createPersistedChatStream = (input) => {
    modelMessages = input.messages.map(m=>({
      role: m.role, content: m.content, id: m.id,
    }));
    return Readable.from([""]);
  };
  const send = async (
    cursor: string | null,
    id: string,
    append = true,
  ) => app.inject({
    method:"POST",url:"/proxy/chat/default",headers:auth,
    payload:{
      id:thread.id,messageId:id,
      ...(append ? { appendAtTail:{expectedTailMessageId:cursor} } : {}),
      messages:[{id,role:"user",parts:[{type:"text",text:"New question"}]}],
    },
  });
  try {
    const branchEdit = await send(reply.id, "legacy-"+crypto.randomUUID(), false);
    assert.equal(branchEdit.statusCode,400,branchEdit.body);
    assert.equal(threadService.getMessages(thread.id,user.id).length,2);

    const readOnlyCredential = createPairedDeviceCredential(user, ["messages:read"]);
    const deniedScope = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { authorization: `Bearer ${readOnlyCredential}` },
      payload: {
        id: thread.id, messageId: "denied-" + crypto.randomUUID(),
        appendAtTail: { expectedTailMessageId: reply.id },
        messages: [{
          id: "denied", role: "user",
          parts: [{ type: "text", text: "Denied turn" }],
        }],
      },
    });
    assert.equal(deniedScope.statusCode, 403, deniedScope.body);
    assert.equal(threadService.getMessages(thread.id,user.id).length,2);

    const first = await send(reply.id,"remote-"+crypto.randomUUID());
    assert.equal(first.statusCode,200,first.body);
    assert.deepEqual(modelMessages.filter(m=>m.role==="user"||m.role==="assistant")
      .map(m=>m.content),["Earlier question","Earlier answer","New question"]);
    const snapshot=threadService.getMessages(thread.id,user.id);
    assert.equal(snapshot.length,3);
    assert.deepEqual(snapshot.slice(0,2).map(m=>m.id),[before.id,reply.id]);
    const stale = await send(reply.id,"stale-"+crypto.randomUUID());
    assert.equal(stale.statusCode,409,stale.body);
    assert.equal(threadService.getMessages(thread.id,user.id).length,3);
  } finally {
    providerProxyService.createPersistedChatStream=original;
    await app.close();
  }
});

test("paired canonical append recovers after definitive empty-model failure without losing history", async () => {
  const user = userRepository.create({
    username: "failed-followup-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const thread = threadService.createThread({ userId: user.id, title: "Known conversation" });
  const oldQuestion = threadService.createMessage(thread.id, user.id, {
    id: "old-q-" + crypto.randomUUID(), role: "user",
    content: "prior question", parts: [{ type: "text", text: "prior question" }],
  });
  const oldAnswer = threadService.createMessage(thread.id, user.id, {
    id: "old-a-" + crypto.randomUUID(), parentId: oldQuestion.id,
    role: "assistant", content: "prior answer",
    parts: [{ type: "text", text: "prior answer" }],
  });
  const app = await createRemoteGatewayApp();
  const credential = createPairedDeviceCredential(user);
  const oldGenerate = providerProxyService.generateTextForRole;
  const send = async (id: string, cursor: string) => app.inject({
    method: "POST", url: "/proxy/chat/default",
    headers: { authorization: `Bearer ${credential}` },
    payload: {
      id: thread.id, messageId: id,
      appendAtTail: { expectedTailMessageId: cursor },
      messages: [{ id, role: "user", parts: [{ type: "text", text: "new question" }] }],
    },
  });
  try {
    providerProxyService.generateTextForRole = async () => "";
    const failedId = "failed-" + crypto.randomUUID();
    const failed = await send(failedId, oldAnswer.id);
    assert.equal(failed.statusCode, 200, failed.body);
    assert.match(failed.body, /"finishReason":"error"/);
    assert.deepEqual(threadService.getMessages(thread.id, user.id).map(m => m.id),
      [oldQuestion.id, oldAnswer.id, failedId]);
    assert.equal(threadService.getMessages(thread.id, user.id).at(-1)?.metadata.remoteAppend?.status,
      "failed");
    providerProxyService.generateTextForRole = async () => "Recovery worked";
    const nextId = "recovery-" + crypto.randomUUID();
    const recovered = await send(nextId, failedId);
    assert.equal(recovered.statusCode, 200, recovered.body);
    assert.match(recovered.body, /"finishReason":"stop"/);
    const history = threadService.getMessages(thread.id, user.id);
    assert.deepEqual(history.slice(0, 4).map(m => m.id),
      [oldQuestion.id, oldAnswer.id, failedId, nextId]);
    assert.equal(history[4]?.role, "assistant");
    assert.equal(history[4]?.content, "Recovery worked");
    const noReplay = await send(failedId, history[4]!.id);
    assert.equal(noReplay.statusCode, 409, noReplay.body);
    assert.equal(threadService.getMessages(thread.id, user.id).length, 5);
  } finally {
    providerProxyService.generateTextForRole = oldGenerate;
    await app.close();
  }
});

test("Cloud append shares the Host contract and rejects cross-owner threads and duplicate ids", async () => {
  const owner = userRepository.create({
    username: "cloud-owner-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const other = userRepository.create({
    username: "cloud-other-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const thread = threadService.createThread({ userId: owner.id, title: "Cloud history" });
  const question = threadService.createMessage(thread.id, owner.id, {
    id: "cloud-question-" + crypto.randomUUID(), role: "user",
    content: "Host question", parts: [{ type: "text", text: "Host question" }],
  });
  const answer = threadService.createMessage(thread.id, owner.id, {
    id: "cloud-answer-" + crypto.randomUUID(), parentId: question.id,
    role: "assistant", content: "Host answer",
    parts: [{ type: "text", text: "Host answer" }],
  });
  const app = await createRemoteGatewayApp();
  const otherCredential = createPairedDeviceCredential(other);
  const capability = issueCloudChatCapability(owner);
  const original = providerProxyService.createPersistedChatStream;
  let modelMessages: string[] = [];
  providerProxyService.createPersistedChatStream = (input) => {
    modelMessages = input.messages.map((message) => message.content);
    return Readable.from([""]);
  };
  const send = async (
    credential: string,
    messageId: string,
    cursor: string | null,
  ) => app.inject({
    method: "POST", url: "/proxy/chat/default",
    headers: { authorization: `Bearer ${credential}` },
    payload: {
      id: thread.id, messageId,
      appendAtTail: { expectedTailMessageId: cursor },
      messages: [{
        id: messageId, role: "user",
        parts: [{ type: "text", text: "Cloud follow up" }],
      }],
    },
  });
  try {
    const denied = await send(otherCredential, "denied-" + crypto.randomUUID(), answer.id);
    assert.equal(denied.statusCode, 404, denied.body);
    assert.deepEqual(
      threadService.getMessages(thread.id, owner.id).map((message) => message.id),
      [question.id, answer.id],
    );

    const stableId = "cloud-turn-" + crypto.randomUUID();
    const accepted = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { [CLOUD_INTERNAL_REQUEST_HEADER]: capability },
      payload: {
        id: thread.id, messageId: stableId,
        appendAtTail: { expectedTailMessageId: answer.id },
        messages: [{
          id: stableId, role: "user",
          parts: [{ type: "text", text: "Cloud follow up" }],
        }],
      },
    });
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.deepEqual(modelMessages, ["Host question", "Host answer", "Cloud follow up"]);

    const duplicate = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { [CLOUD_INTERNAL_REQUEST_HEADER]: issueCloudChatCapability(owner) },
      payload: {
        id: thread.id, messageId: stableId,
        appendAtTail: { expectedTailMessageId: stableId },
        messages: [{
          id: stableId, role: "user",
          parts: [{ type: "text", text: "Cloud follow up" }],
        }],
      },
    });
    assert.equal(duplicate.statusCode, 409, duplicate.body);
    assert.deepEqual(
      threadService.getMessages(thread.id, owner.id).map((message) => message.id),
      [question.id, answer.id, stableId],
    );
  } finally {
    providerProxyService.createPersistedChatStream = original;
    await app.close();
  }
});

test("paired device RAG append builds retrieval context from Host history", async () => {
  const user = userRepository.create({
    username: "remote-rag-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const knowledgeBase = knowledgeBaseRepository.create({
    name: `KB-${crypto.randomUUID()}`,
    description: "",
    status: "active",
    chunkingConfigJson: "{}",
    metadataJson: "{}",
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Existing RAG history",
    knowledgeBaseId: knowledgeBase.id,
  });
  const previousQuestion = threadService.createMessage(thread.id, user.id, {
    id: "rag-question-" + crypto.randomUUID(), role: "user",
    content: "Earlier RAG question",
    parts: [{ type: "text", text: "Earlier RAG question" }],
  });
  const previousAnswer = threadService.createMessage(thread.id, user.id, {
    id: "rag-answer-" + crypto.randomUUID(), parentId: previousQuestion.id,
    role: "assistant", content: "Earlier RAG answer",
    parts: [{ type: "text", text: "Earlier RAG answer" }],
  });
  const app = await createRemoteGatewayApp();
  const credential = createPairedDeviceCredential(user);
  const originalAssistantStream = ragPipeline.assistantStream;
  const originalGetKnowledgeBaseById = knowledgeBaseService.getKnowledgeBaseById;
  let ragInput: Parameters<typeof ragPipeline.assistantStream>[0] | undefined;
  knowledgeBaseService.getKnowledgeBaseById = ((id: string) => {
    const current = originalGetKnowledgeBaseById(id);
    return current
      ? {
          ...current,
          enabledDocumentCount: Math.max(current.enabledDocumentCount, 1),
        }
      : null;
  }) as typeof knowledgeBaseService.getKnowledgeBaseById;
  ragPipeline.assistantStream = ((input) => {
    ragInput = input;
    return Readable.from(["data: [DONE]\n\n"]);
  }) as typeof ragPipeline.assistantStream;
  try {
    const stableId = "rag-follow-up-" + crypto.randomUUID();
    const response = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { authorization: `Bearer ${credential}` },
      payload: {
        id: thread.id, messageId: stableId,
        appendAtTail: { expectedTailMessageId: previousAnswer.id },
        messages: [{
          id: stableId, role: "user",
          parts: [{ type: "text", text: "New RAG question" }],
        }],
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(ragInput?.question, "New RAG question");
    assert.deepEqual(
      ragInput?.conversationHistory?.map((message) => message.content),
      ["Earlier RAG question", "Earlier RAG answer"],
    );
    assert.deepEqual(
      threadService.getMessages(thread.id, user.id).map((message) => message.id),
      [previousQuestion.id, previousAnswer.id, stableId],
    );
  } finally {
    ragPipeline.assistantStream = originalAssistantStream;
    knowledgeBaseService.getKnowledgeBaseById = originalGetKnowledgeBaseById;
    await app.close();
  }
});

test("Desktop branch edit without appendAtTail keeps intentional pruning", async () => {
  const user = userRepository.create({
    username: "desktop-branch-" + crypto.randomUUID(),
    passwordHash: "hash", role: "user", isActive: true,
  });
  const thread = threadService.createThread({ userId: user.id, title: "Branch thread" });
  const parent = threadService.createMessage(thread.id, user.id, {
    id: "branch-parent-" + crypto.randomUUID(), role: "user",
    content: "Original question",
    parts: [{ type: "text", text: "Original question" }],
  });
  const staleAssistant = threadService.createMessage(thread.id, user.id, {
    id: "branch-stale-" + crypto.randomUUID(), parentId: parent.id,
    role: "assistant", content: "Original answer",
    parts: [{ type: "text", text: "Original answer" }],
  });
  const app = await createAuthedApp(user);
  const original = providerProxyService.createPersistedChatStream;
  providerProxyService.createPersistedChatStream = () => Readable.from([""]);
  try {
    const branchId = "branch-edit-" + crypto.randomUUID();
    const response = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      payload: {
        id: thread.id, messageId: branchId,
        messages: [
          {
            id: parent.id, role: "user",
            parts: [{ type: "text", text: "Original question" }],
          },
          {
            id: branchId, role: "user",
            parts: [{ type: "text", text: "Branch replacement" }],
          },
        ],
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(
      threadService.getMessages(thread.id, user.id).map((message) => message.id),
      [parent.id, branchId],
    );
    assert.equal(
      threadService.getMessages(thread.id, user.id)
        .some((message) => message.id === staleAssistant.id),
      false,
    );
  } finally {
    providerProxyService.createPersistedChatStream = original;
    await app.close();
  }
});

test("Cloud append never trusts client Agent override and preserves private Agent root", async () => {
  const user=userRepository.create({
    username:"remote-agent-"+crypto.randomUUID(),passwordHash:"hash",
    role:"user",isActive:true,
  });
  const thread=threadService.createThread({
    userId:user.id,title:"Private Agent",agentEnabled:true,
  });
  assert.equal(thread.workspaceId,null);
  const app=await createRemoteGatewayApp();
  const capability=issueCloudChatCapability(user);
  const original=providerProxyService.createPersistedChatStream;
  let executeFullAnswer:
    Parameters<typeof providerProxyService.createPersistedChatStream>[0]["executeFullAnswer"]|undefined;
  providerProxyService.createPersistedChatStream=(input)=>{
    executeFullAnswer=input.executeFullAnswer;
    return Readable.from([""]);
  };
  const spy=vi.spyOn(agentModule,"createAndRunAgent").mockResolvedValue({
    run:{id:"test-run",status:"completed",threadId:thread.id,userId:user.id,
      goal:{id:"goal",text:"agent action",successCriteria:[],constraints:[],riskLevel:"low"},
      plan:{id:"plan",goalId:"goal",version:1,steps:[]},
      observations:[],traceId:"trace",createdAt:new Date().toISOString(),
      updatedAt:new Date().toISOString()},
    output:{answer:"Agent answer",status:"completed",observations:[],retrievedChunks:[]},
  } as never);
  try {
    const response=await app.inject({
      method:"POST",url:"/proxy/chat/default",
      headers:{[CLOUD_INTERNAL_REQUEST_HEADER]:capability},
      payload:{id:thread.id,messageId:"agent-"+crypto.randomUUID(),
        appendAtTail:{expectedTailMessageId:null},
        agentEnabled:false,
        messages:[{role:"user",parts:[{type:"text",text:"agent action"}]}],
      },
    });
    assert.equal(response.statusCode,200,response.body);
    assert.ok(executeFullAnswer,"Host-owned Agent execution path should be used");
    const result=await executeFullAnswer?.({
      emitToolEvent:async()=>{},emitExecutionNode:async()=>{},
    });
    assert.equal(result?.answer,"Agent answer");
    assert.equal(spy.mock.calls.length,1);
    assert.ok(spy.mock.calls[0]?.[0].workspaceRoot);
    assert.equal(threadService.getMessages(thread.id,user.id).length,1);
  } finally {
    spy.mockRestore();
    providerProxyService.createPersistedChatStream=original;
    await app.close();
  }
});

test("POST /proxy/chat/default routes knowledge-bound agent sends through AgentRun instead of the legacy RAG branch", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const knowledgeBase = knowledgeBaseRepository.create({
    name: `KB-${crypto.randomUUID()}`,
    description: "",
    status: "active",
    chunkingConfigJson: "{}",
    metadataJson: "{}",
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Agent KB thread",
    knowledgeBaseId: knowledgeBase.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  const originalAssistantStream = ragPipeline.assistantStream;
  const originalGetKnowledgeBaseById = knowledgeBaseService.getKnowledgeBaseById;
  let ragAssistantStreamCalls = 0;
  let capturedExecuteFullAnswer:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["executeFullAnswer"]
    | undefined;
  let capturedAgentInput:
    | Parameters<typeof agentModule.createAndRunAgent>[0]
    | null = null;

  knowledgeBaseService.getKnowledgeBaseById = ((id: string) => {
    const current = originalGetKnowledgeBaseById(id);
    return current
      ? {
          ...current,
          enabledDocumentCount: Math.max(current.enabledDocumentCount, 1),
        }
      : null;
  }) as typeof knowledgeBaseService.getKnowledgeBaseById;

  providerProxyService.createPersistedChatStream = (input) => {
    capturedExecuteFullAnswer = input.executeFullAnswer;
    return Readable.from([""]);
  };
  providerProxyService.streamTaskChatText = async function* () {
    yield "知识库 Agent 标题";
  };
  ragPipeline.assistantStream = (() => {
    ragAssistantStreamCalls += 1;
    return Readable.from(["unexpected"]);
  }) as typeof ragPipeline.assistantStream;
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockImplementation(async (input) => {
    capturedAgentInput = input;
    return {
      run: {
        id: "agent-run-1",
        threadId: input.threadId,
        userId: input.userId,
        goal: {
          id: "goal-1",
          text: input.goalText,
          successCriteria: [],
          constraints: [],
          riskLevel: "low",
        },
        plan: {
          id: "plan-1",
          goalId: "goal-1",
          version: 1,
          steps: [],
        },
        status: "completed",
        observations: [],
        traceId: "trace-1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      output: {
        answer: "agent answer",
        observations: [],
        retrievedChunks: [],
        status: "completed",
      },
    };
  });

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-kb-1",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-kb-1",
            role: "user",
            parts: [{ type: "text", text: "请用知识库回答我" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(ragAssistantStreamCalls, 0);
    assert.ok(capturedExecuteFullAnswer);

    const answer = await capturedExecuteFullAnswer?.({
      emitToolEvent: async () => {},
      emitExecutionNode: async () => {},
    });

    assert.equal(answer?.answer, "agent answer");
    assert.ok(capturedAgentInput);
    assert.equal(capturedAgentInput?.threadId, thread.id);
    assert.equal(capturedAgentInput?.knowledgeBaseId, knowledgeBase.id);
    assert.equal(capturedAgentInput?.goalText, "请用知识库回答我");
    assert.equal(capturedAgentInput?.messages.length, 1);
    assert.equal(capturedAgentInput?.messages[0]?.role, "user");
    assert.equal(capturedAgentInput?.requestContextMessages?.length ?? 0, 0);
    const expectedPrivateRoot = threadService.getEffectiveAgentWorkspaceRoot(
      thread.id,
      user.id,
    );
    assert.ok(expectedPrivateRoot);
    assert.equal(capturedAgentInput?.workspaceRoot, expectedPrivateRoot);
    assert.equal(
      threadService.getThreadSummaryById(thread.id, user.id)?.workspaceId,
      null,
    );
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    ragPipeline.assistantStream = originalAssistantStream;
    knowledgeBaseService.getKnowledgeBaseById = originalGetKnowledgeBaseById;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
}, 20_000);

test("POST /proxy/chat/default passes agentEnabled true into createAndRunAgent", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Agent enabled thread",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  let capturedExecuteFullAnswer:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["executeFullAnswer"]
    | undefined;
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockResolvedValue({
      run: {
        id: "agent-run-1",
        threadId: thread.id,
        userId: user.id,
        goal: {
          id: "goal-1",
          text: "帮我回答",
          successCriteria: [],
          constraints: [],
          riskLevel: "low",
        },
        plan: {
          id: "plan-1",
          goalId: "goal-1",
          version: 1,
          steps: [],
        },
        status: "completed",
        observations: [],
        traceId: "trace-1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      output: {
        answer: "agent answer",
        observations: [],
        retrievedChunks: [],
        status: "completed",
      },
    } as never);
  providerProxyService.createPersistedChatStream = (input) => {
    capturedExecuteFullAnswer = input.executeFullAnswer;
    return Readable.from([""]);
  };
  providerProxyService.streamTaskChatText = async function* () {
    yield "Agent 标题";
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-1",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-1",
            role: "user",
            parts: [{ type: "text", text: "帮我回答" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.ok(capturedExecuteFullAnswer);
    const answer = await capturedExecuteFullAnswer?.({
      emitToolEvent: async () => {},
      emitExecutionNode: async () => {},
    });

    assert.equal(answer?.answer, "agent answer");
    assert.equal(createAndRunAgentSpy.mock.calls.length, 1);
    assert.equal(createAndRunAgentSpy.mock.calls[0]?.[0].threadId, thread.id);
    assert.equal(createAndRunAgentSpy.mock.calls[0]?.[0].goalText, "帮我回答");
    assert.equal(createAndRunAgentSpy.mock.calls[0]?.[0].messages.length, 1);
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("POST /proxy/chat/default passes bound thread workspaceRoot into createAndRunAgent", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const workspaceRoot = os.platform() === "win32"
    ? "D:\\testData"
    : "/tmp/test-data";
  const workspace = threadService.createChatWorkspace({
    userId: user.id,
    name: "PW Test",
    rootPath: workspaceRoot,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Agent workspace thread",
    agentEnabled: true,
    workspaceId: workspace.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  let capturedExecuteFullAnswer:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["executeFullAnswer"]
    | undefined;
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockResolvedValue({
      run: {
        id: "agent-run-workspace-1",
        threadId: thread.id,
        userId: user.id,
        goal: {
          id: "goal-workspace-1",
          text: "看看当前 workspace 有哪些文件",
          successCriteria: [],
          constraints: [],
          riskLevel: "low",
        },
        plan: {
          id: "plan-workspace-1",
          goalId: "goal-workspace-1",
          version: 1,
          steps: [],
        },
        status: "completed",
        observations: [],
        traceId: "trace-workspace-1",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      output: {
        answer: "agent answer",
        observations: [],
        retrievedChunks: [],
        status: "completed",
      },
    } as never);
  providerProxyService.createPersistedChatStream = (input) => {
    capturedExecuteFullAnswer = input.executeFullAnswer;
    return Readable.from([""]);
  };
  providerProxyService.streamTaskChatText = async function* () {
    yield "Agent 工作空间标题";
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-workspace-1",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-workspace-1",
            role: "user",
            parts: [{ type: "text", text: "看看当前 workspace 有哪些文件" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.ok(capturedExecuteFullAnswer);
    const answer = await capturedExecuteFullAnswer?.({
      emitToolEvent: async () => {},
      emitExecutionNode: async () => {},
    });

    assert.equal(answer?.answer, "agent answer");
    assert.equal(createAndRunAgentSpy.mock.calls.length, 1);
    assert.equal(
      createAndRunAgentSpy.mock.calls[0]?.[0].workspaceRoot,
      workspaceRoot,
    );
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("POST /proxy/chat/default fails closed when an explicit Agent workspace has no root", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const workspace = threadService.createChatWorkspace({
    userId: user.id,
    name: "Unavailable Workspace",
    rootPath: os.platform() === "win32" ? "D:\\unavailable-root" : "/tmp/unavailable-root",
  });
  threadService.updateChatWorkspace(workspace.id, user.id, { rootPath: null });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Unavailable Agent workspace",
    agentEnabled: true,
    workspaceId: workspace.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);
  const createAndRunAgentSpy = vi.spyOn(agentModule, "createAndRunAgent");

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-workspace-missing-root",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-workspace-missing-root",
            role: "user",
            parts: [{ type: "text", text: "看看当前 workspace" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 400, response.body);
    assert.match(response.body, /Agent workspace is unavailable/);
    assert.equal(createAndRunAgentSpy.mock.calls.length, 0);
  } finally {
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("POST /proxy/chat/default persists agent metadata on completed agent responses", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Agent completed thread",
    agentEnabled: true,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  providerProxyService.streamTaskChatText = async function* () {
    yield "完成标题";
  };
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockImplementation(async (input) => {
      // The real runtime persists the assistant message; the stub must keep
      // that contract or the route-level persistence assertions are vacuous.
      persistAssistantMessage({
        threadId: input.threadId,
        userId: input.userId,
        assistantMessageId: input.assistantMessageId ?? crypto.randomUUID(),
        parentId: input.assistantParentId ?? null,
        content: "agent answer",
        parts: [{ type: "text", text: "agent answer" }],
        metadata: {
          agent: {
            status: "completed",
            runId: "agent-run-2",
            traceId: "trace-2",
          },
        },
      });
      return {
      run: {
        id: "agent-run-2",
        threadId: thread.id,
        userId: user.id,
        goal: {
          id: "goal-2",
          text: "帮我回答",
          successCriteria: [],
          constraints: [],
          riskLevel: "low",
        },
        plan: {
          id: "plan-2",
          goalId: "goal-2",
          version: 1,
          steps: [],
        },
        status: "completed",
        observations: [],
        traceId: "trace-2",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      output: {
        answer: "agent answer",
        observations: [],
        retrievedChunks: [],
        status: "completed",
      },
      } as never;
    });

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-completed-1",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-completed-1",
            role: "user",
            parts: [{ type: "text", text: "帮我回答" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(createAndRunAgentSpy.mock.calls.length, 1);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const assistantMessage = persistedThread?.messages.at(-1);
    assert.equal(assistantMessage?.role, "assistant");
    assert.equal(assistantMessage?.content, "agent answer");
    assert.equal(
      (assistantMessage?.metadata?.agent as { status?: string } | undefined)?.status,
      "completed",
    );
    assert.equal(
      (assistantMessage?.metadata?.agent as { runId?: string } | undefined)?.runId,
      "agent-run-2",
    );
    assert.equal(
      (assistantMessage?.metadata?.agent as { traceId?: string } | undefined)?.traceId,
      "trace-2",
    );
    assert.equal(persistedThread?.messages.filter((message) => message.role === "assistant").length, 1);
  } finally {
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("POST /proxy/chat/default does not block stream finish on async title generation", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "新对话",
    agentEnabled: true,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  providerProxyService.streamTaskChatText = async function* () {
    await new Promise<void>(() => {});
    yield "不会到这里";
  };
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockImplementation(async (input) => {
      // Keep the runtime persistence contract so the assertions below observe
      // a real assistant message instead of a stub that writes nothing.
      persistAssistantMessage({
        threadId: input.threadId,
        userId: input.userId,
        assistantMessageId: input.assistantMessageId ?? crypto.randomUUID(),
        parentId: input.assistantParentId ?? null,
        content: "agent answer",
        parts: [{ type: "text", text: "agent answer" }],
        metadata: {
          agent: {
            status: "completed",
            runId: "agent-run-async-title",
            traceId: "trace-async-title",
          },
        },
      });
      return {
      run: {
        id: "agent-run-async-title",
        threadId: thread.id,
        userId: user.id,
        goal: {
          id: "goal-async-title",
          text: "hi",
          successCriteria: [],
          constraints: [],
          riskLevel: "low",
        },
        plan: {
          id: "plan-async-title",
          goalId: "goal-async-title",
          version: 1,
          steps: [],
        },
        status: "completed",
        observations: [],
        traceId: "trace-async-title",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      output: {
        answer: "agent answer",
        observations: [],
        retrievedChunks: [],
        status: "completed",
      },
      } as never;
    });

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-async-title-1",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-async-title-1",
            role: "user",
            parts: [{ type: "text", text: "hi" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.match(response.body, /"type":"text-delta".*"delta":"agent answer"/);
    assert.match(response.body, /"type":"text-end"/);
    assert.match(response.body, /"type":"finish","finishReason":"stop"/);
    assert.match(response.body, /\[DONE\]/);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const assistantMessage = persistedThread?.messages.at(-1);
    assert.equal(assistantMessage?.role, "assistant");
    assert.equal(assistantMessage?.content, "agent answer");
    assert.equal(createAndRunAgentSpy.mock.calls.length, 1);
  } finally {
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("POST /proxy/chat/default injects agent execution environment into request-only context", async () => {
  clearHarnessRegistry();
  resetHarnessRuntime();
  initializeHarnessRuntime();

  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Agent environment thread",
    agentEnabled: true,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  let capturedMessages:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["messages"]
    | null = null;
  providerProxyService.createPersistedChatStream = (input) => {
    capturedMessages = input.messages;
    return Readable.from([""]);
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-env-1",
        messages: [
          {
            id: "user-agent-env-1",
            role: "user",
            parts: [{ type: "text", text: "帮我看看当前文件夹有哪些文件" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.ok(capturedMessages);
    assert.equal(capturedMessages?.[0]?.role, "system");
    assert.match(capturedMessages?.[0]?.content ?? "", /当前执行平台：/);
    assert.match(capturedMessages?.[0]?.content ?? "", /当前 shell：/);
    assert.match(capturedMessages?.[0]?.content ?? "", /当前可用工具：/);
    const expectedPrivateRoot = threadService.getEffectiveAgentWorkspaceRoot(
      thread.id,
      user.id,
    );
    assert.ok(expectedPrivateRoot);
    assert.ok((capturedMessages?.[0]?.content ?? "").includes(expectedPrivateRoot));
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default prepends thread context summary as a system request message", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Summary thread",
    contextSummary: "用户偏好简洁回答，并且当前正在改 shared node。",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  let capturedMessages:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["messages"]
    | null = null;
  let capturedParams:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["params"]
    | null = null;
  providerProxyService.createPersistedChatStream = (input) => {
    capturedMessages = input.messages;
    capturedParams = input.params ?? null;
    return Readable.from([""]);
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-summary-1",
        messages: [
          {
            id: "user-summary-1",
            role: "user",
            parts: [{ type: "text", text: "继续说下去" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.ok(capturedMessages);
    assert.equal(capturedMessages?.[0]?.role, "system");
    assert.match(
      capturedMessages?.[0]?.content ?? "",
      /线程摘要|用户偏好简洁回答/,
    );
    assert.equal(capturedMessages?.[1]?.role, "user");
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default prepends bound role prompt before visible messages", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const role = roleRepository.create({
    userId: user.id,
    name: "Programmer",
    summary: "Writes and verifies code carefully",
    avatarId: "pilot-helper",
    status: "active",
    tagsJson: JSON.stringify(["code"]),
    promptJson: JSON.stringify({
      description: "你是一个程序员人设。",
      worldview: "遇到可验证问题优先验证。",
      persona: "直接、克制、基于事实。",
      scenario: "",
      exampleDialogues: "",
      style: "简洁",
      constraints: "不要假装运行过代码。",
    }),
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Role thread",
    roleId: role.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  let capturedMessages:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["messages"]
    | null = null;
  providerProxyService.createPersistedChatStream = (input) => {
    capturedMessages = input.messages;
    return Readable.from([""]);
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-role-1",
        messages: [
          {
            id: "user-role-1",
            role: "user",
            parts: [{ type: "text", text: "帮我分析一下这段代码" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.ok(capturedMessages);
    assert.equal(capturedMessages?.[0]?.role, "system");
    assert.match(capturedMessages?.[0]?.content ?? "", /程序员人设|不要假装运行过代码/);
    assert.equal(capturedMessages?.at(-1)?.role, "user");
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default applies bound role llmProfile to the default chat invocation", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const role = roleRepository.create({
    userId: user.id,
    name: "Focused Programmer",
    summary: "Uses restrained generation parameters",
    avatarId: "pilot-helper",
    status: "active",
    tagsJson: JSON.stringify(["code"]),
    promptJson: JSON.stringify({
      description: "你是一个程序员人设。",
      worldview: "",
      persona: "",
      scenario: "",
      exampleDialogues: "",
      style: "",
      constraints: "",
    }),
    llmProfileJson: JSON.stringify({
      temperature: 0.1,
      topP: 0.7,
      topK: 12,
      maxTokens: 640,
    }),
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Role model profile thread",
    roleId: role.id,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  let capturedParams:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["params"]
    | null = null;
  providerProxyService.createPersistedChatStream = (input) => {
    capturedParams = input.params ?? null;
    return Readable.from([""]);
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-role-profile-1",
        messages: [
          {
            id: "user-role-profile-1",
            role: "user",
            parts: [{ type: "text", text: "给我一个简洁答案" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(capturedParams, {
      temperature: 0.1,
      topP: 0.7,
      topK: 12,
      maxTokens: 640,
    });
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default passes thread requestContextMessages into createAndRunAgent", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const role = roleRepository.create({
    userId: user.id,
    name: "Programmer",
    summary: "Writes and verifies code carefully",
    avatarId: "pilot-helper",
    status: "active",
    tagsJson: JSON.stringify(["code"]),
    promptJson: JSON.stringify({
      description: "你是一个程序员人设。",
      worldview: "",
      persona: "",
      scenario: "",
      exampleDialogues: "",
      style: "",
      constraints: "不要假装运行过代码。",
    }),
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Agent role summary thread",
    roleId: role.id,
    contextSummary: "用户当前正在排查 request context 注入顺序。",
    agentEnabled: true,
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  let capturedExecuteFullAnswer:
    | Parameters<typeof providerProxyService.createPersistedChatStream>[0]["executeFullAnswer"]
    | undefined;
  let capturedAgentInput:
    | Parameters<typeof agentModule.createAndRunAgent>[0]
    | null = null;

  providerProxyService.createPersistedChatStream = (input) => {
    capturedExecuteFullAnswer = input.executeFullAnswer;
    return Readable.from([""]);
  };
  providerProxyService.streamTaskChatText = async function* () {
    yield "Agent 标题";
  };
  const createAndRunAgentSpy = vi
    .spyOn(agentModule, "createAndRunAgent")
    .mockImplementation(async (input) => {
      capturedAgentInput = input;
      return {
        run: {
          id: "agent-run-context-1",
          threadId: input.threadId,
          userId: input.userId,
          goal: {
            id: "goal-context-1",
            text: input.goalText,
            successCriteria: [],
            constraints: [],
            riskLevel: "low",
          },
          plan: {
            id: "plan-context-1",
            goalId: "goal-context-1",
            version: 1,
            steps: [],
          },
          status: "completed",
          observations: [],
          traceId: "trace-context-1",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        output: {
          answer: "agent answer",
          observations: [],
          retrievedChunks: [],
          status: "completed",
        },
      };
    });

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-agent-context-1",
        agentEnabled: true,
        messages: [
          {
            id: "user-agent-context-1",
            role: "user",
            parts: [{ type: "text", text: "继续帮我排查这个问题" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.ok(capturedExecuteFullAnswer);

    const answer = await capturedExecuteFullAnswer?.({
      emitToolEvent: async () => {},
      emitExecutionNode: async () => {},
    });

    assert.equal(answer?.answer, "agent answer");
    assert.ok(capturedAgentInput);
    assert.equal(capturedAgentInput?.requestContextMessages?.length, 3);
    assert.match(
      capturedAgentInput?.requestContextMessages?.[0]?.content ?? "",
      /程序员人设|不要假装运行过代码/,
    );
    assert.match(
      capturedAgentInput?.requestContextMessages?.[1]?.content ?? "",
      /线程摘要|request context 注入顺序/,
    );
    assert.match(
      capturedAgentInput?.requestContextMessages?.[2]?.content ?? "",
      /智能体模式|当前执行平台：/,
    );
    assert.equal(
      capturedAgentInput?.requestContextMessages?.[2]?.requestContextScope,
      "agent-execution",
    );
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    createAndRunAgentSpy.mockRestore();
    await app.close();
  }
});

test("POST /proxy/chat/default persists canonical image parts for default chat threads", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Image thread",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;

  providerProxyService.createPersistedChatStream = () => Readable.from([""]);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-image-1",
        messages: [
          {
            id: "user-image-1",
            role: "user",
            parts: [
              { type: "text", text: "这是什么图？" },
              {
                type: "image",
                image: "/attachments/test-image.webp",
                filename: "test-image.webp",
                fileId: "file-1",
                mediaType: "image/webp",
              },
            ],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const persistedUserMessage = persistedThread?.messages.find(
      (message) => message.id === "user-image-1",
    );

    assert.ok(persistedUserMessage);
    assert.equal(persistedUserMessage?.parts.length, 2);
    assert.deepEqual(persistedUserMessage?.parts[1], {
      type: "image",
      image: "/attachments/test-image.webp",
      filename: "test-image.webp",
      fileId: "file-1",
      mediaType: "image/webp",
    });
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default persists assistant answers after image user messages", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Image answer thread",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalGenerateTextForRole = providerProxyService.generateTextForRole;
  providerProxyService.generateTextForRole = async () => "assistant reply";

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-image-answer-1",
        messages: [
          {
            id: "user-image-answer-1",
            role: "user",
            parts: [
              { type: "text", text: "这是什么图？" },
              {
                type: "image",
                image: "/attachments/test-image-answer.webp",
                filename: "test-image-answer.webp",
                fileId: "file-answer-1",
                mediaType: "image/webp",
              },
            ],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const assistantMessage = persistedThread?.messages.find(
      (message) => message.role === "assistant",
    );

    assert.ok(assistantMessage);
    assert.equal(assistantMessage?.content, "assistant reply");
    assert.equal(assistantMessage?.parts.at(0)?.type, "text");
  } finally {
    providerProxyService.generateTextForRole = originalGenerateTextForRole;
    await app.close();
  }
});

test("POST /proxy/chat/default emits an explicit error when default chat returns empty text", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Empty answer thread",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalGenerateTextForRole = providerProxyService.generateTextForRole;
  providerProxyService.generateTextForRole = async () => "";

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-empty-answer-1",
        messages: [
          {
            id: "user-empty-answer-1",
            role: "user",
            parts: [{ type: "text", text: "hello default" }],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.match(response.body, /Model returned empty assistant response/);
    assert.match(response.body, /"finishReason":"error"/);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const assistantMessages =
      persistedThread?.messages.filter((message) => message.role === "assistant") ?? [];

    assert.equal(assistantMessages.length, 0);
  } finally {
    providerProxyService.generateTextForRole = originalGenerateTextForRole;
    await app.close();
  }
});

test("POST /proxy/chat/default does not misroute pure image messages away from persisted default chat on non-RAG threads", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Pure image default thread",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  providerProxyService.createPersistedChatStream = () => Readable.from([""]);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-image-default-1",
        messages: [
          {
            id: "user-image-default-1",
            role: "user",
            parts: [
              {
                type: "image",
                image: "/attachments/default-only.webp",
                filename: "default-only.webp",
                fileId: "default-image-1",
                mediaType: "image/webp",
              },
            ],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const persistedUserMessage = persistedThread?.messages.find(
      (message) => message.id === "user-image-default-1",
    );

    assert.ok(persistedUserMessage);
    assert.equal(persistedUserMessage?.content, "");
    assert.equal(persistedUserMessage?.parts.length, 1);
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default preserves pure image user messages with empty content", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "Pure image thread",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalPersistedStream = providerProxyService.createPersistedChatStream;
  providerProxyService.createPersistedChatStream = () => Readable.from([""]);

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-image-only-1",
        messages: [
          {
            id: "user-image-only-1",
            role: "user",
            parts: [
              {
                type: "image",
                image: "/attachments/test-image-only.webp",
                filename: "test-image-only.webp",
                fileId: "file-image-only",
                mediaType: "image/webp",
              },
            ],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    const persistedUserMessage = persistedThread?.messages.find(
      (message) => message.id === "user-image-only-1",
    );

    assert.ok(persistedUserMessage);
    assert.equal(persistedUserMessage?.content, "");
    assert.equal(persistedUserMessage?.parts.length, 1);
    assert.deepEqual(persistedUserMessage?.parts[0], {
      type: "image",
      image: "/attachments/test-image-only.webp",
      filename: "test-image-only.webp",
      fileId: "file-image-only",
      mediaType: "image/webp",
    });
  } finally {
    providerProxyService.createPersistedChatStream = originalPersistedStream;
    await app.close();
  }
});

test("POST /proxy/chat/default generates a thread title for pure image messages", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "新对话",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalGenerateTextForRole = providerProxyService.generateTextForRole;
  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  providerProxyService.generateTextForRole = async () => "这是一只猫";
  providerProxyService.streamTaskChatText = async function* () {
    yield "猫咪图片";
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-image-title-1",
        messages: [
          {
            id: "user-image-title-1",
            role: "user",
            parts: [
              {
                type: "image",
                image: "/attachments/title-only.webp",
                filename: "title-only.webp",
                fileId: "title-image-1",
                mediaType: "image/webp",
              },
            ],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    assert.equal(persistedThread?.title, "猫咪图片");
  } finally {
    providerProxyService.generateTextForRole = originalGenerateTextForRole;
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    await app.close();
  }
});

test("POST /proxy/chat/default falls back to the user's first sentence when task title generation fails", async () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
    title: "新对话",
  });
  const token = createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);

  const originalGenerateTextForRole = providerProxyService.generateTextForRole;
  const originalStreamTaskChatText = providerProxyService.streamTaskChatText;
  providerProxyService.generateTextForRole = async () => "主回复正常";
  providerProxyService.streamTaskChatText = async function* () {
    throw new Error("task model unavailable");
  };

  try {
    const response = await app.inject({
      method: "POST",
      url: "/proxy/chat/default",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      payload: {
        id: thread.id,
        messageId: "user-title-fallback-1",
        messages: [
          {
            id: "user-title-fallback-1",
            role: "user",
            parts: [
              {
                type: "text",
                text: "第一句标题。第二句不该进标题",
              },
            ],
          },
        ],
      },
    });

    assert.equal(response.statusCode, 200, response.body);

    const persistedThread = threadService.getThreadById(thread.id, user.id);
    assert.equal(persistedThread?.title, "第一句标题。");
  } finally {
    providerProxyService.generateTextForRole = originalGenerateTextForRole;
    providerProxyService.streamTaskChatText = originalStreamTaskChatText;
    await app.close();
  }
});

test("Durable cutover admission refuses an unsupported model before changing existing conversation history",async()=>{
  const user=userRepository.create({username:"cutover-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const thread=threadService.createThread({userId:user.id,title:"Cutover admission",agentEnabled:true});
  threadService.createMessage(thread.id,user.id,{id:"original-user-"+thread.id,role:"user",content:"Original request",parts:[{type:"text",text:"Original request"}]});
  threadService.createMessage(thread.id,user.id,{id:"original-assistant-"+thread.id,role:"assistant",content:"Original answer",parts:[{type:"text",text:"Original answer"}]});
  const before=threadService.getMessages(thread.id,user.id);
  const app=await createAuthedApp(user);
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  const resolver=vi.spyOn(providerResolution,"resolveProviderForRole").mockImplementation(()=>{throw Error("Unsupported configured provider");});
  const legacy=vi.spyOn(agentModule,"createAndRunAgent");
  try{
    const result=await app.inject({method:"POST",url:"/proxy/chat/default",
      headers:{authorization:"Bearer "+createLocalLoginAccessToken(user)},
      payload:{id:thread.id,messageId:before[0].id,clientRequestId:crypto.randomUUID(),agentEnabled:true,
        messages:[{id:before[0].id,role:"user",parts:[{type:"text",text:"Replacement request"}]}]}});
    assert.equal(result.statusCode,400);
    assert.match(result.body,/model roles or conversation context/);
    assert.deepEqual(threadService.getMessages(thread.id,user.id),before);
    assert.equal(legacy.mock.calls.length,0);
  }finally{
    resolver.mockRestore();legacy.mockRestore();
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();
  }
});

test("persisted unsettled native run fences ordinary and candidate POST before history mutation",async()=>{
  const {agentRunRepository}=await import("@/db/repositories/agent-run.repository");
  const {createAgentGoal}=await import("@/agent/nodes/goal-plan");
  const user=userRepository.create({username:"cutover-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const thread=threadService.createThread({userId:user.id,title:"Unsettled native",agentEnabled:true});
  threadService.createMessage(thread.id,user.id,{id:"original-user-"+thread.id,role:"user",content:"Original request",parts:[{type:"text",text:"Original request"}]});
  const before=threadService.getMessages(thread.id,user.id);
  const run=agentRunRepository.create({threadId:thread.id,userId:user.id,goal:createAgentGoal("Original request"),
    runtimeInput:{messages:[{role:"user",content:"Original request"}],workspaceRoot:defaultWorkspaceRoot,durableCandidate:true}});
  agentRunRepository.update(run.id,{status:"running"});
  const app=await createAuthedApp(user);
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  try{
    for(const agentEnabled of [false,true]){
      const result=await app.inject({method:"POST",url:"/proxy/chat/default",
        headers:{authorization:"Bearer "+createLocalLoginAccessToken(user)},
        payload:{id:thread.id,messageId:before[0].id,clientRequestId:crypto.randomUUID(),agentEnabled,
          messages:[{id:before[0].id,role:"user",parts:[{type:"text",text:"Replacement request"}]}]}});
      assert.equal(result.statusCode,400);
      assert.match(result.body,/unsettled Durable run/);
      assert.deepEqual(threadService.getMessages(thread.id,user.id),before);
      assert.equal(agentRunRepository.get(run.id)?.status,"running");
    }
  }finally{
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();
  }
});

test("Durable image admission rejects text-only and unsafe images before visible history or model dispatch",async()=>{
  const user=userRepository.create({username:"vision-admission-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const thread=threadService.createThread({userId:user.id,title:"Vision admission",agentEnabled:true});
  threadService.createMessage(thread.id,user.id,{id:"original-user-"+thread.id,role:"user",content:"Original request",parts:[{type:"text",text:"Original request"}]});
  threadService.createMessage(thread.id,user.id,{id:"original-assistant-"+thread.id,role:"assistant",content:"Original answer",parts:[{type:"text",text:"Original answer"}]});
  const before=threadService.getMessages(thread.id,user.id);
  const app=await createAuthedApp(user);
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  let model="text-only-fixture";
  const resolver=vi.spyOn(providerResolution,"resolveProviderForRole").mockImplementation(role=>({
    providerCode:"volcengine",providerTemplateCode:"openai-compatible-custom",providerConnectionId:"fixture-vision-admission",modelConfigId:"fixture-"+role,
    baseUrl:"https://must-not-fetch.invalid/v1",apiKey:"fixture-only",model:role==="llm"?model:"text-child",params:{maxTokens:256,contextWindow:8192},
  }));
  const legacy=vi.spyOn(agentModule,"createAndRunAgent");
  const request=(image:string)=>app.inject({method:"POST",url:"/proxy/chat/default",
    headers:{authorization:"Bearer "+createLocalLoginAccessToken(user)},
    payload:{id:thread.id,messageId:before[0].id,clientRequestId:crypto.randomUUID(),agentEnabled:true,
      messages:[{id:before[0].id,role:"user",parts:[{type:"image",image}]}]}});
  try{
    const result=await request("data:image/png;base64,AAAA");
    assert.equal(result.statusCode,400);
    assert.match(result.body,/does not declare image input support/);
    model="gpt-4o";
    const unsafe=await request("https://must-not-fetch.invalid/attachments/other.png");
    assert.equal(unsafe.statusCode,400);
    assert.match(unsafe.body,/remote URLs are not fetched/);
    const malformed=await request("data:image/png;base64,AAAA");
    assert.equal(malformed.statusCode,400);
    assert.deepEqual(threadService.getMessages(thread.id,user.id),before);
    assert.equal(legacy.mock.calls.length,0);
  }finally{
    resolver.mockRestore();legacy.mockRestore();
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();
  }
});

test("Host-selected Durable admits authenticated local, paired and Cloud turns through canonical chat; remote scopes and tail conflicts are enforced",async()=>{
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  configureAgentRunPersistence({get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),complete:agentRunRepository.complete.bind(agentRunRepository)});
  let calls=0;
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",c=>raw+=c);req.on("end",()=>{
      const body=JSON.parse(raw);calls++;
      if(!body.stream){
        res.writeHead(200,{"Content-Type":"application/json"});
        res.end(JSON.stringify({id:"direct-entry",object:"chat.completion",created:1,model:body.model,choices:[{index:0,message:{role:"assistant",content:"Direct answer"},finish_reason:"stop"}],usage:{prompt_tokens:10,completion_tokens:3,total_tokens:13}}));
        return;
      }
      const direct=JSON.stringify(body.messages).includes("Answer directly");
      if(direct)assert.equal(Boolean(body.tools?.length),false,"Ordinary chat must not expose Agent tools");
      const base={id:"host-entry",object:"chat.completion.chunk",created:1,model:body.model};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{role:"assistant",content:direct?"Direct answer":"Actual Host answer"},finish_reason:null}]})+"\n\n");
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:"stop"}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r=>endpoint.listen(0,"127.0.0.1",r));
  const app=await createRemoteGatewayApp();
  const user=userRepository.create({username:"native-host-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const other=userRepository.create({username:"native-foreign-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const connection=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"Isolated Host entry",baseUrl:"http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1",apiKey:"fixture-only"});
  for(const type of ["llm","task","agentTask"] as const)modelConfigRepository.upsertDefault({type,name:"gpt-4o",providerConnectionId:connection.id,remoteModelId:"gpt-4o",params:JSON.stringify({maxTokens:256,contextWindow:8192})});
  const legacy=vi.spyOn(agentModule,"createAndRunAgent");
  // Isolate the existing asynchronous memory consolidation from counts of
  // synchronous chat and Agent requests. Memory has its own tests.
  const {memoryService}=await import("@/memory/runtime");
  const memory=vi.spyOn(memoryService,"commitTurn").mockResolvedValue({created:0,replaced:0,deleted:0});
  const auth={authorization:"Bearer "+createAccessToken(user)};
  const paired={authorization:"Bearer "+createPairedDeviceCredential(user,["messages:write","agent:read","agent:approve","agent:control"])};
  const readOnly={authorization:"Bearer "+createPairedDeviceCredential(user,["agent:read"])};
  const noRead={authorization:"Bearer "+createPairedDeviceCredential(user,["messages:write"])};
  const cloud=()=>({[CLOUD_INTERNAL_REQUEST_HEADER]:issueCloudChatCapability(user)});
  try{
    for(const source of ["local","paired","cloud"] as const){
      const thread=threadService.createThread({userId:user.id,title:"Host "+source,agentEnabled:true});
      const id=crypto.randomUUID(),payload={id:thread.id,messageId:id,clientRequestId:crypto.randomUUID(),messages:[{id,role:"user",parts:[{type:"text",text:"Answer in plain text"}]}],...(source==="local"?{agentEnabled:true}:{appendAtTail:{expectedTailMessageId:null},agentEnabled:false})};
      const headers=source==="local"?auth:source==="paired"?paired:cloud();
      const response=await app.inject({method:"POST",url:"/proxy/chat/default",headers,payload});
      assert.equal(response.statusCode,200,response.body);
      assert.equal(response.headers["x-mira-agent-runtime"],"durable");
      const packets=response.body.split("\n").filter(l=>l.startsWith("data: {")).map(l=>JSON.parse(l.slice(6)));
      const binding=packets.find(p=>p.type==="data-durable-binding")?.data;
      assert.ok(binding?.runId);
      assert.equal(packets.filter(p=>p.type==="text-delta").map(p=>p.delta).join(""),"Actual Host answer");
      assert.equal(packets.find(p=>p.type==="finish")?.finishReason,"stop");
      assert.equal(agentRunRepository.get(binding.runId)?.status,"completed");
      const persisted=threadService.getMessages(thread.id,user.id);
      assert.equal(persisted.length,2);assert.equal(persisted[0].id,id);
      assert.equal(persisted[1].id,binding.messageId);
      const url="/agent/runs/"+binding.runId;
      assert.equal((await app.inject({method:"GET",url,headers:readOnly})).statusCode,200);
      assert.equal((await app.inject({method:"GET",url:url+"/events",headers:readOnly})).statusCode,200);
      assert.equal((await app.inject({method:"POST",url:url+"/recover",headers:readOnly,payload:{}})).statusCode,403);
      assert.equal((await app.inject({method:"POST",url:url+"/recover",headers:paired,payload:{}})).statusCode,200);
      assert.equal((await app.inject({method:"GET",url,headers:noRead})).statusCode,403);
      assert.equal((await app.inject({method:"GET",url,headers:{authorization:"Bearer "+createAccessToken(other)}})).statusCode,404);
      {
        const conflict=await app.inject({method:"POST",url:"/proxy/chat/default",headers:source==="local"?auth:source==="paired"?paired:cloud(),payload});
        assert.equal(conflict.statusCode,409,conflict.body);
        assert.deepEqual(threadService.getMessages(thread.id,user.id),persisted);
      }
    }
    assert.equal(calls,3);
    const direct=threadService.createThread({userId:user.id,title:"Ordinary Host",agentEnabled:false});
    const directId=crypto.randomUUID();
    const ordinary=await app.inject({method:"POST",url:"/proxy/chat/default",headers:auth,payload:{id:direct.id,messageId:directId,agentEnabled:false,messages:[{id:directId,role:"user",parts:[{type:"text",text:"Answer directly"}]}]}});
    assert.equal(ordinary.statusCode,200,ordinary.body);
    assert.notEqual(ordinary.headers["x-mira-agent-runtime"],"durable");
    assert.ok(ordinary.body.includes("Direct answer"));
    assert.equal(calls,4);
    const race=threadService.createThread({userId:user.id,title:"Concurrent append",agentEnabled:true});
    const sends=[0,1].map(()=>{
      const id=crypto.randomUUID();
      return app.inject({method:"POST",url:"/proxy/chat/default",headers:paired,payload:{id:race.id,messageId:id,appendAtTail:{expectedTailMessageId:null},messages:[{id,role:"user",parts:[{type:"text",text:"Concurrent append"}]}]}});
    });
    const results=await Promise.all(sends);
    assert.equal(results.filter(r=>r.statusCode===200).length,1);
    assert.ok(results.some(r=>r.statusCode===400||r.statusCode===409));
    assert.equal(threadService.getMessages(race.id,user.id).length,2);
    assert.equal(calls,5);
    assert.equal(legacy.mock.calls.length,0);
  }finally{
    memory.mockRestore();
    legacy.mockRestore();
    configureAgentRunPersistence(undefined);
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();endpoint.closeAllConnections();await new Promise<void>(r=>endpoint.close(()=>r()));
  }
},30000);
