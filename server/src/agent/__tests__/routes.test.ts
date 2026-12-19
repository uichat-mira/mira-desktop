import assert from "node:assert/strict";
import Fastify from "fastify";
import { afterEach, describe, expect, test, vi } from "vitest";
import { getLoggerConfig } from "@/logger";
import { sendRouteError } from "@/utils/route-errors";
import agentRoute from "../routes";
import { agentRunStore } from "../run-store";
import { createAgentGoal } from "../run-goal";

const requireAuthMock = vi.hoisted(() =>
  vi.fn(async (request: { authUser?: unknown }) => {
    request.authUser = {
      id: 1,
      username: "owner",
      role: "user",
    };
  }),
);

vi.mock("@/db/auth.db.js", () => ({
  requireAuth: requireAuthMock,
}));

const createRun = () => {
  const goal = createAgentGoal("answer the user");
  return agentRunStore.create({
    threadId: "thread-1",
    userId: 1,
    goal,
  });
};

describe("agent routes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    agentRunStore.clear();
    requireAuthMock.mockClear();
    vi.restoreAllMocks();
  });

  test("returns 404 for unknown runs", async () => {
    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(agentRoute);

    const response = await app.inject({
      method: "GET",
      url: "/agent/runs/missing",
    });

    assert.equal(response.statusCode, 404);

    await app.close();
  });

  test.each([undefined,"durable","pi_loop","langgraph"])("historical Run is readable, never executable (%s)",async(runtime)=>{
    vi.stubEnv("MIRA_AGENT_RUNTIME",runtime);
    const app=Fastify();app.setErrorHandler(sendRouteError);await app.register(agentRoute);
    const run=createRun();
    agentRunStore.update(run.id,{status:"waiting_approval",runtimeInput:{messages:[],workspaceRoot:"/host-private"}});
    const historical = {...agentRunStore.get(run.id)!, pendingApproval:{id:"historical-approval",runId:run.id,stepId:"approval",toolId:"terminal",reason:"Legacy task",createdAt:new Date().toISOString()}};
    vi.spyOn(agentRunStore,"get").mockReturnValue(historical);
    const before=structuredClone(agentRunStore.get(run.id));
    try {
      const url="/agent/runs/"+run.id;
      const view=await app.inject({method:"GET",url});
      expect(view.statusCode).toBe(200);expect(view.json().data.id).toBe(run.id);expect(view.json().data.runtimeInput).toBeUndefined();
      for(const action of ["approve","reject","cancel"]){
        const response=await app.inject({method:"POST",url:url+"/"+action,payload:action==="cancel"?undefined:{approvalId:"historical-approval"}});
        expect(response.statusCode).toBe(400);expect(response.body).toContain("Historical Agent runs are read-only");
      }
      expect((await app.inject({method:"POST",url:url+"/recover"})).statusCode).toBe(404);
      expect((await app.inject({method:"GET",url:url+"/events"})).statusCode).toBe(404);
      expect(agentRunStore.get(run.id)).toEqual(before);
    }finally{await app.close();}
  });

  test("approve is idempotent when run is not waiting approval", async () => {
    const app = Fastify({
      logger: getLoggerConfig(),
      serializerOpts: { encoding: "utf8" },
    });
    app.setErrorHandler(sendRouteError);
    await app.register(agentRoute);

    const run = createRun();
    agentRunStore.update(run.id, {
      status: "completed",
    });

    const response = await app.inject({
      method: "POST",
      url: `/agent/runs/${run.id}/approve`,
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    expect((response.json() as { data: { status: string } }).data.status).toBe(
      "completed",
    );

    await app.close();
  });


});


test("cancel is idempotent after an Agent run is terminal", async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(agentRoute);

  const completedRun = createRun();
  agentRunStore.complete(completedRun.id, {
    status: "completed",
    terminalReason: "answered",
  });

  const response = await app.inject({
    method: "POST",
    url: `/agent/runs/${completedRun.id}/cancel`,
  });

  expect(response.statusCode).toBe(200);
  const data = (response.json() as { data: { status: string; terminalReason?: string } }).data;
  expect(data.status).toBe("completed");
  expect(data.terminalReason).toBe("answered");
  expect(agentRunStore.get(completedRun.id)?.status).toBe("completed");
  expect(agentRunStore.get(completedRun.id)?.terminalReason).toBe("answered");

  await app.close();
  agentRunStore.clear();
});
