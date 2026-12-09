import Fastify from "fastify";
import { beforeEach, afterEach, expect, test } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { agentBudgetRepository } from "@/db/repositories/agent-budget.repository";
import { sendRouteError } from "@/utils/route-errors";
import route from "./agent-budget";

const prior = process.env.DATABASE_URL;
beforeEach(() => {
  process.env.DATABASE_URL = "file::memory:";
  resetDatabaseClients();
  getSqlite().exec("CREATE TABLE users (id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1),(2);");
});
afterEach(() => {
  resetDatabaseClients();
  if (prior === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = prior;
});

test("budget settings are persisted by local account and bounded", async () => {
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async request => {
    const id = Number(request.headers["x-test-user"]);
    if (id) request.authUser = { id, username: "fixture", role: "user" };
    if (request.headers["x-test-remote"]) request.remoteDevice = {} as NonNullable<typeof request.remoteDevice>;
  });
  await app.register(route);
  const url = "/agent-budget-settings";
  try {
    expect((await app.inject({method:"GET",url})).statusCode).toBe(401);
    const headers = {"x-test-user":"1"};
    const defaults = {maxRequests:32,maxWallSeconds:300};
    expect((await app.inject({method:"GET",url,headers})).json().data.settings).toEqual(defaults);
    const settings = {maxRequests:16,maxWallSeconds:90};
    expect((await app.inject({method:"PUT",url,headers,payload:settings})).json().data.settings).toEqual(settings);
    expect(agentBudgetRepository.get(1)).toEqual(settings);
    expect(agentBudgetRepository.get(2)).toEqual(defaults);
    expect((await app.inject({method:"GET",url,headers})).json().data.settings).toEqual(settings);
    for (const payload of [{maxRequests:0,maxWallSeconds:90},{maxRequests:257,maxWallSeconds:90},{maxRequests:4.5,maxWallSeconds:90},{maxRequests:16,maxWallSeconds:301}]) {
      expect((await app.inject({method:"PUT",url,headers,payload})).statusCode).toBe(400);
    }
    expect((await app.inject({method:"PUT",url,headers:{...headers,"x-test-remote":"1"},payload:defaults})).statusCode).toBe(403);
    expect(agentBudgetRepository.get(1)).toEqual(settings);
    expect(() => agentBudgetRepository.update(1,{maxRequests:1,maxWallSeconds:0})).toThrow();
  } finally { await app.close(); }
});
