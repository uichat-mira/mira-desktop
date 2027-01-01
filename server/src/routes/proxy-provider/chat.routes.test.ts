import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime.js";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import { afterAll, afterEach, test, vi } from "vitest";
import Fastify from "fastify";
import {
  initializeAuthDatabase,
  createLocalLoginAccessToken,
  getAuthUserFromRequest,
} from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import {
  roleRepository,
  userRepository,
} from "@/db/repositories";
import { tailscaleRemoteAccessRepository } from "@/db/repositories/tailscale-remote-access.repository.js";
import proxyProviderRoute from "@/routes/proxy-provider/index.js";
import { getLoggerConfig } from "@/logger";
import { threadService } from "@/services/thread.service.js";
import { sendRouteError } from "@/utils/route-errors.js";
import * as durableTransport from "@/agent/durable-runtime/chat-transport";
import {
  CLOUD_INTERNAL_REQUEST_HEADER,
  cloudLocalRequestAuthority,
} from "@/services/cloud-local-request-authority.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { configureAgentRunPersistence } from "@/agent/run-store";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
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

const previousWorkspaceRoot = process.env.UI_CHAT_WORKSPACE_ROOT;
process.env.DATABASE_URL = `file:${testDbPath}`;
process.env.UI_CHAT_WORKSPACE_ROOT = defaultWorkspaceRoot;

initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeRoleDatabase();
initializeThreadDatabase();
initializeHarnessRuntime();

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  resetHarnessRuntime();
  // Vitest reuses a single fork across suites. Do not provision a default
  // workspace in the next suite from this suite's temporary root.
  if (previousWorkspaceRoot === undefined) {
    delete process.env.UI_CHAT_WORKSPACE_ROOT;
  } else {
    process.env.UI_CHAT_WORKSPACE_ROOT = previousWorkspaceRoot;
  }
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

test("provider proxy no longer registers global embeddings", async () => {
  const app = Fastify();
  try {
    await app.register(proxyProviderRoute);
    await app.ready();
    assert.equal(
      app.hasRoute({ method: "POST", url: "/proxy/embeddings/:provider" }),
      false,
    );
  } finally {
    await app.close();
  }
});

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

async function startMainFixture(userId: number) {
  const requests: Array<{messages: Array<{role: string; content: unknown}>}> = [];
  const endpoint = http.createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push(body);
      const base = { id: "test", object: "chat.completion.chunk", created: 1, model: body.model };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      for (const choice of [
        { delta: {role: "assistant", content: "Fixture answer"}, finish_reason: null },
        { delta: {}, finish_reason: "stop" },
      ]) res.write("data: " + JSON.stringify({...base, choices: [{index: 0, ...choice}]}) + "\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(resolve => endpoint.listen(0, "127.0.0.1", resolve));
  fixtureMainModel(userId, "http://127.0.0.1:" + (endpoint.address() as { port: number }).port + "/v1", "gpt-4o");
  configureAgentRunPersistence({
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
    complete: agentRunRepository.complete.bind(agentRunRepository),
  });
  return {
    requests,
    async close() {
      configureAgentRunPersistence(undefined);
      endpoint.closeAllConnections();
      await new Promise<void>(resolve => endpoint.close(() => resolve()));
    },
  };
}

test("Desktop follow-up keeps the same Durable thread and its visible history", async () => {
  const user = userRepository.create({
    username: "follow-up-" + crypto.randomUUID(), passwordHash: "hash", role: "user", isActive: true,
  });
  const app = await createAuthedApp(user);
  const model = await startMainFixture(user.id);
  const thread = threadService.createThread({userId: user.id, title: "Follow up"});
  try {
    for (const text of ["First question", "Follow up question"]) {
      const history = threadService.getMessages(thread.id, user.id);
      const id = crypto.randomUUID();
      const response = await app.inject({
        method: "POST", url: "/proxy/chat/default",
        payload: {
          id: thread.id, messageId: id, clientRequestId: crypto.randomUUID(),
          messages: [
            ...history.map(m => ({id: m.id, role: m.role, parts: [{type: "text", text: m.content}]})),
            {id, role: "user", parts: [{type: "text", text}]},
          ],
        },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.headers["x-mira-agent-runtime"], "durable");
      await vi.waitFor(() => assert.equal(durableTransport.hasActiveDurableChat(thread.id, user.id), false));
      const current = threadService.getMessages(thread.id, user.id);
      assert.deepEqual(current.slice(0, -2), history);
      assert.equal(current.at(-2)?.id, id);
      assert.equal(current.at(-1)?.content, "Fixture answer");
    }
    assert.equal(model.requests.length, 2);
    assert.match(JSON.stringify(model.requests[1].messages), /First question.*Fixture answer.*Follow up question/);
  } finally {
    await model.close();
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
  const model = await startMainFixture(user.id);
  try {
    const directPayload = makePayload();
    cloudRemoteAccessMode.applyNativeSessionState("signed_in");
    const denied = await app.inject({
      method: "POST", url: "/proxy/chat/default", headers: directAuth,
      payload: directPayload,
    });
    assert.equal(denied.statusCode, 403, denied.body);
    assert.equal(model.requests.length, 0);

    cloudRemoteAccessMode.applyNativeSessionState("restoring");
    const restoring = await app.inject({
      method: "POST", url: "/proxy/chat/default", headers: directAuth,
      payload: directPayload,
    });
    assert.equal(restoring.statusCode, 403, restoring.body);
    assert.equal(model.requests.length, 0);

    // A denied Direct request must not fall through to local or Cloud
    // authority; those independent positive controls keep working.
    const localJwt = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { authorization: `Bearer ${createLocalLoginAccessToken(user)}` },
      payload: makePayload(),
    });
    assert.equal(localJwt.statusCode, 200, localJwt.body);
    const cloud = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { [CLOUD_INTERNAL_REQUEST_HEADER]: issueCloudChatCapability(user) },
      payload: makePayload(),
    });
    assert.equal(cloud.statusCode, 200, cloud.body);
    assert.equal(model.requests.length, 2);

    cloudRemoteAccessMode.applyNativeSessionState("signed_out");
    const allowed = await app.inject({
      method: "POST", url: "/proxy/chat/default", headers: directAuth,
      payload: directPayload,
    });
    assert.equal(allowed.statusCode, 200, allowed.body);
    assert.equal(model.requests.length, 3);
  } finally {
    await model.close();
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
  const model = await startMainFixture(user.id);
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
    const sent = JSON.stringify(model.requests[0].messages);
    assert.match(sent, /Earlier question.*Earlier answer.*New question/);
    const snapshot=threadService.getMessages(thread.id,user.id);
    assert.equal(snapshot.length,4);
    assert.deepEqual(snapshot.slice(0,2).map(m=>m.id),[before.id,reply.id]);
    await vi.waitFor(() => assert.equal(durableTransport.hasActiveDurableChat(thread.id, user.id), false));
    const stale = await send(reply.id,"stale-"+crypto.randomUUID());
    assert.equal(stale.statusCode,409,stale.body);
    assert.equal(threadService.getMessages(thread.id,user.id).length,4);
  } finally {
    await model.close();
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
  const model = await startMainFixture(owner.id);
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
    assert.match(JSON.stringify(model.requests[0].messages), /Host question.*Host answer.*Cloud follow up/);
    const latest = threadService.getMessages(thread.id, owner.id).at(-1)!;
    assert.equal(latest.role, "assistant");

    await vi.waitFor(() => assert.equal(durableTransport.hasActiveDurableChat(thread.id, owner.id), false));
    const duplicate = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      headers: { [CLOUD_INTERNAL_REQUEST_HEADER]: issueCloudChatCapability(owner) },
      payload: {
        id: thread.id, messageId: stableId,
        appendAtTail: { expectedTailMessageId: latest.id },
        messages: [{
          id: stableId, role: "user",
          parts: [{ type: "text", text: "Cloud follow up" }],
        }],
      },
    });
    assert.equal(duplicate.statusCode, 409, duplicate.body);
    assert.deepEqual(
      threadService.getMessages(thread.id, owner.id).map((message) => message.id),
      [question.id, answer.id, stableId, latest.id],
    );
  } finally {
    await model.close();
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
  const model = await startMainFixture(user.id);
  try {
    const branchId = "branch-edit-" + crypto.randomUUID();
    const response = await app.inject({
      method: "POST", url: "/proxy/chat/default",
      payload: {
        id: thread.id, messageId: branchId, clientRequestId: crypto.randomUUID(),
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
      threadService.getMessages(thread.id, user.id).slice(0, 2).map((message) => message.id),
      [parent.id, branchId],
    );
    assert.equal(
      threadService.getMessages(thread.id, user.id)
        .some((message) => message.id === staleAssistant.id),
      false,
    );
  } finally {
    await model.close();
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
    workspaceId: workspace.id,
  });
  const token = createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const app = await createAuthedApp(user);
  const nativeAdmissionSpy = vi.spyOn(durableTransport, "startDurableChat");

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
        clientRequestId: crypto.randomUUID(),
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
    assert.equal(nativeAdmissionSpy.mock.calls.length, 0);
  } finally {
    nativeAdmissionSpy.mockRestore();
    await app.close();
  }
});

test("Durable cutover admission refuses an unsupported model before changing existing conversation history",async()=>{
  const user=userRepository.create({username:"cutover-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const thread=threadService.createThread({userId:user.id,title:"Cutover admission"});
  threadService.createMessage(thread.id,user.id,{id:"original-user-"+thread.id,role:"user",content:"Original request",parts:[{type:"text",text:"Original request"}]});
  threadService.createMessage(thread.id,user.id,{id:"original-assistant-"+thread.id,role:"assistant",content:"Original answer",parts:[{type:"text",text:"Original answer"}]});
  const before=threadService.getMessages(thread.id,user.id);
  const app=await createAuthedApp(user);
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  const legacy=vi.spyOn(durableTransport,"startDurableChat");
  try{
    const result=await app.inject({method:"POST",url:"/proxy/chat/default",
      headers:{authorization:"Bearer "+createLocalLoginAccessToken(user)},
      payload:{id:thread.id,messageId:before[0].id,clientRequestId:crypto.randomUUID(),
        messages:[{id:before[0].id,role:"user",parts:[{type:"text",text:"Replacement request"}]}]}});
    assert.equal(result.statusCode,400);
    assert.match(result.body,/main model or conversation context/);
    assert.match(result.body,/Main model is not configured/);
    assert.deepEqual(threadService.getMessages(thread.id,user.id),before);
    assert.equal(legacy.mock.calls.length,0);
  }finally{
    legacy.mockRestore();
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();
  }
});

test("persisted unsettled native run fences POST regardless of obsolete flags before history mutation",async()=>{
  const {agentRunRepository}=await import("@/db/repositories/agent-run.repository");
  const {createAgentGoal}=await import("@/agent/run-goal");
  const user=userRepository.create({username:"cutover-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const thread=threadService.createThread({userId:user.id,title:"Unsettled native"});
  threadService.createMessage(thread.id,user.id,{id:"original-user-"+thread.id,role:"user",content:"Original request",parts:[{type:"text",text:"Original request"}]});
  const before=threadService.getMessages(thread.id,user.id);
  const run=agentRunRepository.create({threadId:thread.id,userId:user.id,goal:createAgentGoal("Original request"),
    runtimeInput:{messages:[{role:"user",content:"Original request"}],workspaceRoot:defaultWorkspaceRoot,durableCandidate:true,nativeExecution:{version:1,autoCompaction:true,maxTurns:256}}});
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
  const thread=threadService.createThread({userId:user.id,title:"Vision admission"});
  threadService.createMessage(thread.id,user.id,{id:"original-user-"+thread.id,role:"user",content:"Original request",parts:[{type:"text",text:"Original request"}]});
  threadService.createMessage(thread.id,user.id,{id:"original-assistant-"+thread.id,role:"assistant",content:"Original answer",parts:[{type:"text",text:"Original answer"}]});
  const before=threadService.getMessages(thread.id,user.id);
  const app=await createAuthedApp(user);
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET",randomBytes(32).toString("hex"));
  fixtureMainModel(user.id,"https://must-not-fetch.invalid/v1","text-only-fixture");
  const legacy=vi.spyOn(durableTransport,"startDurableChat");
  const request=(image:string)=>app.inject({method:"POST",url:"/proxy/chat/default",
    headers:{authorization:"Bearer "+createLocalLoginAccessToken(user)},
    payload:{id:thread.id,messageId:before[0].id,clientRequestId:crypto.randomUUID(),
      messages:[{id:before[0].id,role:"user",parts:[{type:"image",image}]}]}});
  try{
    const result=await request("data:image/png;base64,AAAA");
    assert.equal(result.statusCode,400);
    assert.match(result.body,/does not declare image input support/);
    fixtureMainModel(user.id,"https://must-not-fetch.invalid/v1","gpt-4o");
    const unsafe=await request("https://must-not-fetch.invalid/attachments/other.png");
    assert.equal(unsafe.statusCode,400);
    assert.match(unsafe.body,/remote URLs are not fetched/);
    const malformed=await request("data:image/png;base64,AAAA");
    assert.equal(malformed.statusCode,400);
    assert.deepEqual(threadService.getMessages(thread.id,user.id),before);
    assert.equal(legacy.mock.calls.length,0);
  }finally{
    legacy.mockRestore();
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();
  }
});

test("G09-D local strength settings and thread override enforce account and remote authority",async()=>{
  const app=await createRemoteGatewayApp();
  await app.register((await import("@/routes/thread/index")).default);
  await app.register((await import("@/routes/agent-execution-settings")).default);
  const {getSqlite}=await import("@/db");
  const db=getSqlite();
  const user=userRepository.create({username:"strength-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const other=userRepository.create({username:"strength-other-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const auth={authorization:"Bearer "+createLocalLoginAccessToken(user)}, foreign={authorization:"Bearer "+createLocalLoginAccessToken(other)};
  const paired={authorization:"Bearer "+createPairedDeviceCredential(user,["messages:write","threads:read"])};
  const settings="/agent-execution-settings";
  const cloudFor=(method:string,url:string)=>{
    const token=cloudLocalRequestAuthority.issue({owner:{id:user.id,username:user.username,role:user.role},accountId:"a",hostId:"h",mobileDeviceId:"m",revision:1,scopes:["messages:write","threads:read"]},method,url);
    assert.ok(token);
    return {[CLOUD_INTERNAL_REQUEST_HEADER]:token};
  };
  try{
    db.exec("CREATE TABLE IF NOT EXISTS agent_budget_settings (user_id INTEGER PRIMARY KEY,max_requests INTEGER NOT NULL)");
    db.prepare("INSERT INTO agent_budget_settings VALUES (?,?)").run(user.id,17);
    const approvalSettings="/agent-approval-settings";
    assert.deepEqual((await app.inject({method:"GET",url:approvalSettings,headers:auth})).json().data,{threshold:"off"});
    assert.equal((await app.inject({method:"PUT",url:approvalSettings,headers:auth,payload:{threshold:"high"}})).statusCode,200);
    assert.deepEqual((await app.inject({method:"GET",url:approvalSettings,headers:foreign})).json().data,{threshold:"off"});
    assert.equal((await app.inject({method:"PUT",url:approvalSettings,headers:auth,payload:{threshold:"unknown"}})).statusCode,400);
    assert.equal((await app.inject({method:"PUT",url:approvalSettings,headers:paired,payload:{threshold:"high"}})).statusCode,403);
    const approvalThread=await app.inject({method:"POST",url:"/threads",headers:auth,payload:{title:"Approval override",toolApprovalThreshold:"medium"}});
    assert.equal(approvalThread.statusCode,200,approvalThread.body);
    const approvalThreadId=approvalThread.json().data.id;
    assert.equal(approvalThread.json().data.toolApprovalThreshold,"medium");
    const approvalRepo=(await import("@/db/repositories/agent-execution-settings.repository")).agentExecutionSettingsRepository;
    assert.equal(approvalRepo.resolveApproval(user.id,approvalThreadId),"medium");
    assert.equal(approvalRepo.resolveApproval(other.id,approvalThreadId),"off");
    assert.equal((await app.inject({method:"POST",url:"/threads",headers:paired,payload:{title:"Forbidden",toolApprovalThreshold:"high"}})).statusCode,403);
    assert.equal((await app.inject({method:"PATCH",url:"/threads/"+approvalThreadId,headers:auth,payload:{toolApprovalThreshold:null}})).json().data.toolApprovalThreshold,null);
    assert.equal(approvalRepo.resolveApproval(user.id,approvalThreadId),"high");
    const { evaluateInvocationApproval }=await import("@/tools/core/permissions");
    const { writeTool }=await import("@/tools/native/write.tool");
    const env=(await import("@/harness/environment")).createHarnessEnvironmentSnapshot({workspace:{rootPath:"/fixture/workspace",source:"selected"}});
    const owned={userId:user.id,agentThreadId:approvalThreadId,environment:env};
    assert.equal(evaluateInvocationApproval({...owned,definition:writeTool.definition,args:{path:"note.txt",content:"hello"}}).type,"allow");
    assert.equal(evaluateInvocationApproval({...owned,definition:writeTool.definition,args:{path:"../outside.txt",content:"hello"}}).scope,"workspace");
    const unknown={...writeTool.definition,behavior:undefined};
    assert.equal(evaluateInvocationApproval({...owned,definition:unknown,args:{path:"note.txt",content:"hello"}}).type,"require_approval");
    assert.equal(evaluateInvocationApproval({...owned,userId:other.id,definition:writeTool.definition,args:{path:"note.txt",content:"hello"}}).type,"require_approval");

    const read=await app.inject({method:"GET",url:settings,headers:auth});
    assert.equal(read.statusCode,200,read.body);
    assert.deepEqual(read.json().data,{strength:null,autoCompaction:true,maxTurns:256,effort:{levels:[],defaultLevel:"off"}});
    assert.deepEqual((await app.inject({method:"GET",url:settings,headers:foreign})).json().data,{strength:null,autoCompaction:true,maxTurns:256,effort:{levels:[],defaultLevel:"off"}});
    for(const strength of ["high",123,true,"unlimited"]){
      const res=await app.inject({method:"PUT",url:settings,headers:auth,payload:{strength}});
      if(strength==="high"){assert.equal(res.statusCode,200,res.body);assert.deepEqual(res.json().data,{strength:"high",autoCompaction:true,maxTurns:256,effort:{levels:[],defaultLevel:"off"}});}
      else assert.equal(res.statusCode,400,res.body);
    }
    const cleared=await app.inject({method:"PUT",url:settings,headers:auth,payload:{strength:null}});
    assert.equal(cleared.statusCode,200,cleared.body);assert.equal(cleared.json().data.strength,null);
    assert.equal((await app.inject({method:"PUT",url:settings,headers:auth,payload:{strength:"high"}})).statusCode,200);
    const changed=await app.inject({method:"PUT",url:settings,headers:auth,payload:{autoCompaction:false,maxTurns:32}});
    assert.equal(changed.statusCode,200,changed.body);
    assert.deepEqual(changed.json().data,{strength:"high",autoCompaction:false,maxTurns:32,effort:{levels:[],defaultLevel:"off"}});
    assert.deepEqual((await app.inject({method:"GET",url:settings,headers:auth})).json().data,changed.json().data);
    for(const maxTurns of [0,-1,1.5])assert.equal((await app.inject({method:"PUT",url:settings,headers:auth,payload:{maxTurns}})).statusCode,400);
    assert.deepEqual(db.prepare("SELECT max_requests FROM agent_budget_settings WHERE user_id=?").get(user.id),{max_requests:17});
    assert.deepEqual((await app.inject({method:"GET",url:settings,headers:foreign})).json().data,{strength:null,autoCompaction:true,maxTurns:256,effort:{levels:[],defaultLevel:"off"}});
    assert.equal((await app.inject({method:"GET",url:settings,headers:paired})).statusCode,403);
    assert.equal((await app.inject({method:"PUT",url:settings,headers:paired,payload:{strength:"low"}})).statusCode,403);
    const create=await app.inject({method:"POST",url:"/threads",headers:auth,payload:{title:"Override",agentExecutionStrength:"low"}});
    assert.equal(create.statusCode,200,create.body);
    const thread=create.json().data;assert.equal(thread.agentExecutionStrength,"low");
    const detail="/threads/"+thread.id;
    const list=await app.inject({method:"GET",url:"/threads",headers:auth});
    assert.equal(list.statusCode,200,list.body);
    assert.equal(list.json().data.find((t:{id:string})=>t.id===thread.id).agentExecutionStrength,"low");
    assert.equal((await app.inject({method:"GET",url:detail,headers:auth})).json().data.agentExecutionStrength,"low");
    assert.equal((await app.inject({method:"PATCH",url:detail,headers:foreign,payload:{agentExecutionStrength:"high"}})).statusCode,404);
    assert.equal((await app.inject({method:"PATCH",url:detail,headers:paired,payload:{agentExecutionStrength:"high"}})).statusCode,403);
    for(const strength of [12,false,"unlimited"]){
      assert.equal((await app.inject({method:"PATCH",url:detail,headers:auth,payload:{agentExecutionStrength:strength}})).statusCode,400);
    }
    const unrelated=await app.inject({method:"PATCH",url:detail,headers:auth,payload:{title:"Renamed"}});
    assert.equal(unrelated.json().data.agentExecutionStrength,"low");
    const reset=await app.inject({method:"PATCH",url:detail,headers:auth,payload:{agentExecutionStrength:null}});
    assert.equal(reset.statusCode,200,reset.body);assert.equal(reset.json().data.agentExecutionStrength,null);
    for(const headers of [paired,cloudFor("POST","/threads")]){
      const remote=await app.inject({method:"POST",url:"/threads",headers,payload:{title:"Forbidden",agentExecutionStrength:"high"}});
      assert.equal(remote.statusCode,403,remote.body);
    }
    for(const headers of [paired,cloudFor("POST","/threads")]){
      const remote=await app.inject({method:"POST",url:"/threads",headers,payload:{title:"Inherited"}});
      assert.equal(remote.statusCode,200,remote.body);assert.equal(remote.json().data.agentExecutionStrength,null);
    }
    assert.deepEqual((await app.inject({method:"GET",url:settings,headers:auth})).json().data,{strength:"high",autoCompaction:false,maxTurns:32,effort:{levels:[],defaultLevel:"off"}});
  }finally{await app.close();}
});

test("Durable alone admits local, paired and Cloud turns; context, workspace, history, scope and tail contracts hold",async()=>{
  const prior=process.env.MIRA_AGENT_RUNTIME;
  delete process.env.MIRA_AGENT_RUNTIME;
  configureAgentRunPersistence({get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),complete:agentRunRepository.complete.bind(agentRunRepository)});
  let calls=0, titleCalls=0;
  const prompts: string[] = [];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",c=>raw+=c);req.on("end",()=>{
      const body=JSON.parse(raw);calls++;
      const title=JSON.stringify(body.messages).includes("生成一个简短的中文标题");
      if (!title) prompts.push(JSON.stringify(body.messages));
      if(title){
        titleCalls++;
        assert.equal(body.model,"title-utility");
        assert.equal(Boolean(body.tools?.length),false,"Title generation must not expose Agent tools");
      }
      const base={id:"host-entry",object:"chat.completion.chunk",created:1,model:body.model};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{role:"assistant",content:title?"实际会话标题":"Actual Host answer"},finish_reason:null}]})+"\n\n");
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:"stop"}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r=>endpoint.listen(0,"127.0.0.1",r));
  const app=await createRemoteGatewayApp();
  const user=userRepository.create({username:"native-host-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const other=userRepository.create({username:"native-foreign-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET",randomBytes(32).toString("hex"));
  fixtureMainModel(user.id,"http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1","gpt-4o");
  const {languageModelProviders,agentLanguageModelBindings}=await import("@/language-models/repository.js");
  const utilityProvider=languageModelProviders.create(user.id,{name:"Title fixture",endpoint:"http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1",protocol:"openai-completions",apiKey:"fixture-only",models:[{id:"title-utility",name:"Title fixture"}]});
  agentLanguageModelBindings.set(user.id,"utility",{binding:{providerId:utilityProvider.id,modelId:"title-utility"}});
  const auth={authorization:"Bearer "+createLocalLoginAccessToken(user)};
  const paired={authorization:"Bearer "+createPairedDeviceCredential(user,["messages:write","agent:read","agent:approve","agent:control"])};
  const readOnly={authorization:"Bearer "+createPairedDeviceCredential(user,["agent:read"])};
  const noRead={authorization:"Bearer "+createPairedDeviceCredential(user,["messages:write"])};
  const cloud=()=>({[CLOUD_INTERNAL_REQUEST_HEADER]:issueCloudChatCapability(user)});
  try{
    const role=roleRepository.create({userId:user.id,name:"Fixture role",summary:"Host role",avatarId:"pilot-helper",status:"active",tagsJson:"[]",promptJson:JSON.stringify({description:"Fixture programmer role",worldview:"",persona:"",scenario:"",exampleDialogues:"",style:"",constraints:"Fixture constraint"})});
    const workspace=threadService.createChatWorkspace({userId:user.id,name:"Bound workspace",rootPath:defaultWorkspaceRoot});
    const {agentExecutionSettingsRepository}=await import("@/db/repositories/agent-execution-settings.repository");
    agentExecutionSettingsRepository.set(user.id,"high");
    const { rolePreferencesService } = await import("@/services/role-preferences.service");
    rolePreferencesService.update(role.id, user.id, 0, { selfName: "local-persona-781" });
    for(const source of ["local","paired","cloud"] as const){
      const thread=threadService.createThread({userId:user.id,title:source==="local"?"新对话":"Host "+source,roleId:role.id,contextSummary:"Fixture context summary",...(source==="local"?{workspaceId:workspace.id,agentExecutionStrength:"low" as const}:{})});
      let historicalRunId:string|undefined;
      let oldHistory=threadService.getMessages(thread.id,user.id);
      if(source==="cloud") {
        const {createAgentGoal}=await import("@/agent/run-goal");
        const originalId=crypto.randomUUID(),answerId=crypto.randomUUID();
        threadService.createMessage(thread.id,user.id,{id:originalId,role:"user",content:"Old user message",parts:[{type:"text",text:"Old user message"}]});
        threadService.createMessage(thread.id,user.id,{id:answerId,parentId:originalId,role:"assistant",content:"Old answer",parts:[{type:"text",text:"Old answer"}],metadata:{agent:{status:"waiting_approval"}}});
        const historical=agentRunRepository.create({threadId:thread.id,userId:user.id,goal:createAgentGoal("Old user message"),assistantParentId:originalId,assistantMessageId:answerId,runtimeInput:{messages:[],workspaceRoot:defaultWorkspaceRoot}});
        historicalRunId=historical.id;agentRunRepository.update(historical.id,{status:"waiting_approval"});
        oldHistory=threadService.getMessages(thread.id,user.id);
      }
      const id=crypto.randomUUID(),payload={id:thread.id,messageId:id,clientRequestId:crypto.randomUUID(),messages:[{id,role:"user",parts:[{type:"text",text:"Answer in plain text"}]}],...(source==="local"?{}:{appendAtTail:{expectedTailMessageId:oldHistory.at(-1)?.id??null},agentEnabled:false})};
      const headers=source==="local"?auth:source==="paired"?paired:cloud();
      const response=await app.inject({method:"POST",url:"/proxy/chat/default",headers,payload});
      assert.equal(response.statusCode,200,response.body);
      assert.equal(response.headers["x-mira-agent-runtime"],"durable");
      const packets=response.body.split("\n").filter(l=>l.startsWith("data: {")).map(l=>JSON.parse(l.slice(6)));
      const binding=packets.find(p=>p.type==="data-durable-binding")?.data;
      assert.ok(binding?.runId);
      assert.equal(packets.filter(p=>p.type==="text-delta").map(p=>p.delta).join(""),"Actual Host answer");
      assert.equal(packets.find(p=>p.type==="finish")?.finishReason,"stop");
      const stored=agentRunRepository.get(binding.runId)!;
      assert.equal(stored.status,"completed");
      assert.equal(threadService.getThreadSummaryById(thread.id,user.id)?.title,source==="local"?"实际会话标题":"Host "+source);
      assert.deepEqual(stored.runtimeInput?.nativeExecution,{version:1,autoCompaction:true,maxTurns:256});
      assert.equal(stored.runtimeInput?.nativeEffort?.main,"off");
      assert.equal(stored.runtimeInput?.workspaceRoot,threadService.getEffectiveAgentWorkspaceRoot(thread.id,user.id));
      assert.ok(stored.runtimeInput?.workspaceRoot);
      if(source==="local")assert.equal(stored.runtimeInput.workspaceRoot,defaultWorkspaceRoot);
      const context=stored.runtimeInput?.requestContextMessages??[];
      const expression = stored.runtimeInput?.persona;
      const local = source === "local";
      assert.equal(Boolean(expression), local);
      assert.deepEqual(binding.persona, local
        ? { name: role.name, avatarId: role.avatarId, roleId: role.id, revisionId: role.revisionId } : undefined);
      assert.ok(!JSON.stringify(binding).includes("local-persona-781"));
      assert.equal(JSON.stringify(context).includes("Fixture programmer role"), !local);
      assert.equal(prompts.at(-1)?.split("Fixture programmer role").length, 2);
      assert.equal(prompts.at(-1)?.includes("local-persona-781"), local);
      assert.equal(JSON.stringify(context).includes("local-persona-781"), false);
      assert.ok(context.some(m=>m.content.includes("Fixture context summary")));
      assert.ok(context.some(m=>m.requestContextScope==="agent-execution"&&m.content.includes(stored.runtimeInput!.workspaceRoot!)));
      const persisted=threadService.getMessages(thread.id,user.id);
      assert.equal(persisted.length,oldHistory.length+2);
      assert.deepEqual(persisted.slice(0,oldHistory.length),oldHistory);
      assert.equal(persisted.at(-2)?.id,id);
      assert.equal(persisted.at(-1)?.id,binding.messageId);
      assert.equal(persisted.at(-1)?.content,"Actual Host answer");
      assert.deepEqual(persisted.at(-1)?.metadata.agent, {
        runId: binding.runId, traceId: stored.traceId, runtime: "durable", status: "completed",
        ...(local && { persona: { name: role.name, avatarId: role.avatarId, roleId: role.id, revisionId: role.revisionId } }),
      });
      assert.ok(!JSON.stringify(persisted).includes("local-persona-781"));
      if(historicalRunId)assert.equal(agentRunRepository.get(historicalRunId)?.status,"waiting_approval");
      const url="/agent/runs/"+binding.runId;
      assert.equal((await app.inject({method:"GET",url,headers:readOnly})).statusCode,200);
      assert.equal((await app.inject({method:"GET",url:url+"/events",headers:readOnly})).statusCode,200);
      assert.equal((await app.inject({method:"POST",url:url+"/recover",headers:readOnly,payload:{}})).statusCode,403);
      assert.equal((await app.inject({method:"POST",url:url+"/recover",headers:paired,payload:{}})).statusCode,200);
      assert.equal((await app.inject({method:"GET",url,headers:noRead})).statusCode,403);
      assert.equal((await app.inject({method:"GET",url,headers:{authorization:"Bearer "+createLocalLoginAccessToken(other)}})).statusCode,404);
      {
        const conflict=await app.inject({method:"POST",url:"/proxy/chat/default",headers:source==="local"?auth:source==="paired"?paired:cloud(),payload});
        assert.equal(conflict.statusCode,409,conflict.body);
        assert.deepEqual(threadService.getMessages(thread.id,user.id),persisted);
      }
    }
    assert.equal(calls,4);
    const direct=threadService.createThread({userId:user.id,title:"Ordinary Host"});
    for(const override of ["durabl","pi_loop","langgraph",""]){
    process.env.MIRA_AGENT_RUNTIME=override;
    const invalidThread=threadService.createThread({userId:user.id,title:"Invalid runtime"});
    const invalidId=crypto.randomUUID();
    const invalid=await app.inject({method:"POST",url:"/proxy/chat/default",headers:auth,payload:{id:invalidThread.id,messageId:invalidId,clientRequestId:crypto.randomUUID(),messages:[{id:invalidId,role:"user",parts:[{type:"text",text:"Do not dispatch"}]}]}});
    assert.ok(invalid.statusCode>=400,invalid.body);
    assert.equal(threadService.getMessages(invalidThread.id,user.id).length,0);
    assert.equal(calls,4);
    }
    process.env.MIRA_AGENT_RUNTIME="durable";
    const directId=crypto.randomUUID();
    const retired=await app.inject({method:"POST",url:"/proxy/chat/default",headers:auth,payload:{
      id:direct.id,messageId:directId,agentEnabled:false,
      messages:[{id:directId,role:"user",parts:[{type:"text",text:"Answer directly"}]}],
    }});
    assert.equal(retired.statusCode,400,retired.body);
    assert.equal(threadService.getMessages(direct.id,user.id).length,0);
    assert.equal(calls,4);
    const race=threadService.createThread({userId:user.id,title:"Concurrent append"});
    const sends=[0,1].map(()=>{
      const id=crypto.randomUUID();
      return app.inject({method:"POST",url:"/proxy/chat/default",headers:paired,payload:{id:race.id,messageId:id,appendAtTail:{expectedTailMessageId:null},messages:[{id,role:"user",parts:[{type:"text",text:"Concurrent append"}]}]}});
    });
    const results=await Promise.all(sends);
    assert.equal(results.filter(r=>r.statusCode===200).length,1);
    assert.ok(results.some(r=>r.statusCode===400||r.statusCode===409));
    assert.equal(threadService.getMessages(race.id,user.id).length,2);
    assert.equal(calls,5);
    assert.equal(titleCalls,1);
  }finally{
    configureAgentRunPersistence(undefined);
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();endpoint.closeAllConnections();await new Promise<void>(r=>endpoint.close(()=>r()));
  }
},30000);


test("retired knowledge-bound history is readable but cannot admit a new model request", async () => {
  const { getSqlite } = await import("@/db");
  const user = userRepository.create({username: "retired-"+crypto.randomUUID(), passwordHash:"hash",role:"user",isActive:true});
  const thread = threadService.createThread({userId:user.id,title:"Old knowledge history"});
  const before = threadService.createMessage(thread.id,user.id,{id:crypto.randomUUID(),role:"user",content:"Historical question",parts:[{type:"text",text:"Historical question"}]});
  getSqlite().prepare("UPDATE threads SET knowledge_base_id = (SELECT id FROM knowledge_bases LIMIT 1) WHERE id = ?").run(thread.id);
  const app = await createAuthedApp(user);
  const model = vi.spyOn(durableTransport,"startDurableChat");
  try {
    for (const agentEnabled of [false,true]) {
      const response = await app.inject({method:"POST",url:"/proxy/chat/default",payload:{id:thread.id,agentEnabled,messages:[{id:crypto.randomUUID(),role:"user",parts:[{type:"text",text:"New question"}]}]}});
      assert.equal(response.statusCode,400,response.body);
    }
    assert.equal(model.mock.calls.length,0);
    assert.equal(getSqlite().prepare("SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?").get(thread.id).n,1);
    assert.ok(getSqlite().prepare("SELECT id FROM messages WHERE id = ?").get(before.id));
  } finally {model.mockRestore();await app.close();}
});

test("SMOKE-07 uses the Main binding for Child delegation without a separate model role", async () => {
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  configureAgentRunPersistence({get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),complete:agentRunRepository.complete.bind(agentRunRepository)});
  const requests:Array<{model:string;tools?:Array<{function:{name:string}}>}>=[];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",c=>raw+=c);req.on("end",()=>{
      const body=JSON.parse(raw);requests.push(body);
      const base={id:"smoke07",object:"chat.completion.chunk",created:1,model:body.model};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{role:"assistant",content:"Main completed"},finish_reason:null}]})+"\n\n");
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:"stop"}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(resolve=>endpoint.listen(0,"127.0.0.1",resolve));
  const app=await createRemoteGatewayApp();
  const user=userRepository.create({username:"smoke07-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET",randomBytes(32).toString("hex"));
  fixtureMainModel(user.id,"http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1","gpt-4o");
  try {
    for(const _ of [0,1]){
      const thread=threadService.createThread({userId:user.id,title:"Existing title"});
      const id=crypto.randomUUID();
      const response=await app.inject({method:"POST",url:"/proxy/chat/default",headers:{authorization:"Bearer "+createLocalLoginAccessToken(user)},payload:{
        id:thread.id,messageId:id,clientRequestId:crypto.randomUUID(),
        messages:[{id,role:"user",parts:[{type:"text",text:"Complete this task directly"}]}],
      }});
      assert.equal(response.statusCode,200,response.body);
      const packets=response.body.split("\n").filter(line=>line.startsWith("data: {")).map(line=>JSON.parse(line.slice(6)));
      assert.equal(packets.find(p=>p.type==="finish")?.finishReason,"stop",response.body);
      assert.equal(packets.filter(p=>p.type==="text-delta").map(p=>p.delta).join(""),"Main completed");
      const run=agentRunRepository.get(packets.find(p=>p.type==="data-durable-binding")?.data.runId)!;
      assert.equal(run.runtimeInput?.durableChildEnabled,true);
      assert.ok(run.runtimeInput?.nativeModelProvider);
      assert.equal(run.status,"completed");
      const offered=requests.at(-1)?.tools?.map(t=>t.function.name)??[];
      assert.equal(offered.includes("delegate_task"),true);
      assert.equal(requests.at(-1)?.model,"gpt-4o");
      assert.ok(offered.some(name=>name!=="delegate_task"),"Main must still have tools");
    }
    assert.equal(requests.length,2,"No auxiliary or Child requests unless Main delegates");
  }finally{
    configureAgentRunPersistence(undefined);
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
    await app.close();endpoint.closeAllConnections();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));
  }
},20000);

test("Task uses the auxiliary model and chat rejects threadless or explicit provider requests",async()=>{
  const requests: {model:string;messages:Array<{role:string;content:unknown}>;auth:string|undefined}[]=[];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",chunk=>raw+=chunk);req.on("end",()=>{
      const body=JSON.parse(raw);
      requests.push({model:body.model,messages:body.messages,auth:req.headers.authorization});
      const base={id:"third-batch-fixture",object:"chat.completion.chunk",created:1,model:body.model};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{role:"assistant",content:body.model+" answer"},finish_reason:null}]})+"\n\n");
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:"stop"}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(resolve=>endpoint.listen(0,"127.0.0.1",resolve));
  const user=userRepository.create({username:"third-batch-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const app=await createAuthedApp(user);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET",randomBytes(32).toString("hex"));
  const {languageModelProviders,agentLanguageModelBindings}=await import("@/language-models/repository.js");
  const baseUrl="http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1";
  const c=languageModelProviders.create(user.id,{name:"Fixture",endpoint:baseUrl,protocol:"openai-completions",apiKey:"fixture-only",models:[{id:"main-fixture",name:"Main"},{id:"utility-fixture",name:"Utility"}]});
  agentLanguageModelBindings.set(user.id,"main",{binding:{providerId:c.id,modelId:"main-fixture"}});
  const headers={authorization:"Bearer "+createLocalLoginAccessToken(user)};
  const payload={messages:[{role:"user",parts:[{type:"text",text:"First"}]},{role:"assistant",parts:[{type:"text",text:"Previous answer"}]},{role:"user",parts:[{type:"text",text:"Continue"}]}]};
  try{
    const missing=await app.inject({method:"POST",url:"/proxy/task/default",headers,payload});
    assert.match(missing.body,/Auxiliary model is not configured/);
    assert.equal(requests.length,0);
    agentLanguageModelBindings.set(user.id,"utility",{binding:{providerId:c.id,modelId:"utility-fixture"}});
    const task=await app.inject({method:"POST",url:"/proxy/task/default",headers,payload});
    assert.equal(task.statusCode,200,task.body);assert.match(task.body,/utility-fixture answer/);
    const main=await app.inject({method:"POST",url:"/proxy/chat/default",headers,payload});
    assert.equal(main.statusCode,400,main.body);
    const retired=await app.inject({method:"POST",url:"/proxy/chat/openai",headers,payload});
    assert.equal(retired.statusCode,400,retired.body);
    assert.deepEqual(requests.map(r=>r.model),["utility-fixture"]);
    assert.ok(requests.every(r=>r.auth==="Bearer fixture-only"));
    assert.ok(requests.every(r=>r.messages.some(m=>m.role==="assistant"&&JSON.stringify(m.content).includes("Previous answer"))));
  }finally{await app.close();endpoint.closeAllConnections();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));}
});
