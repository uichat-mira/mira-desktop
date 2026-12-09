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
    const defaults = {maxRequests:128,maxWallSeconds:1800};
    expect((await app.inject({method:"GET",url,headers})).json().data.settings).toEqual(defaults);
    const settings = {maxRequests:16,maxWallSeconds:90};
    expect((await app.inject({method:"PUT",url,headers,payload:settings})).json().data.settings).toEqual(settings);
    expect(agentBudgetRepository.get(1)).toEqual(settings);
    expect(agentBudgetRepository.get(2)).toEqual(defaults);
    expect((await app.inject({method:"PUT",url,headers:{"x-test-user":"2"},payload:defaults})).json().data.settings).toEqual(defaults);
    expect((await app.inject({method:"GET",url,headers})).json().data.settings).toEqual(settings);
    for (const payload of [{maxRequests:0,maxWallSeconds:90},{maxRequests:257,maxWallSeconds:90},{maxRequests:4.5,maxWallSeconds:90},{maxRequests:16,maxWallSeconds:1801}]) {
      expect((await app.inject({method:"PUT",url,headers,payload})).statusCode).toBe(400);
    }
    expect((await app.inject({method:"PUT",url,headers:{...headers,"x-test-remote":"1"},payload:defaults})).statusCode).toBe(403);
    expect(agentBudgetRepository.get(1)).toEqual(settings);
    expect(() => agentBudgetRepository.update(1,{maxRequests:1,maxWallSeconds:0})).toThrow();
  } finally { await app.close(); }
});


test("legacy 300-second schema upgrades without changing saved account budgets", () => {
  const db=getSqlite();
  db.exec(`CREATE TABLE agent_budget_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    max_requests INTEGER NOT NULL CHECK(max_requests BETWEEN 1 AND 256),
    max_wall_seconds INTEGER NOT NULL CHECK(max_wall_seconds BETWEEN 1 AND 300)
  ); INSERT INTO agent_budget_settings VALUES (1,16,90);`);
  expect(agentBudgetRepository.get(1)).toEqual({maxRequests:16,maxWallSeconds:90});
  expect(agentBudgetRepository.get(2)).toEqual({maxRequests:128,maxWallSeconds:1800});
  expect(agentBudgetRepository.update(2,{maxRequests:128,maxWallSeconds:1800})).toEqual({maxRequests:128,maxWallSeconds:1800});
  expect(agentBudgetRepository.get(1)).toEqual({maxRequests:16,maxWallSeconds:90});
  expect(()=>agentBudgetRepository.update(2,{maxRequests:128,maxWallSeconds:1801})).toThrow();
  db.exec("DELETE FROM users WHERE id=1");
  expect(db.prepare("SELECT count(*) n FROM agent_budget_settings WHERE user_id=1").get()).toEqual({n:0});
});
