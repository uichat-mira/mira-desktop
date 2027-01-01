// Child of registration.test.ts. No tokens, external requests or real accounts.
import assert from "node:assert/strict";
import { writeSync } from "node:fs";
import path from "node:path";
import { getSqlite } from "../../../server/src/db/index.ts";
import { registerObservation } from "../../../server/src/memory/learning/register.ts";
import { memoryService } from "../../../server/src/memory/runtime.ts";
import { bindScheduleSession } from "../../../server/src/schedules/session.ts";

const [id, json] = process.argv.slice(2);
const login = JSON.parse(json);
const directory = process.env.UI_CHAT_DATABASE_DIR!;
assert(directory.split(path.sep).includes(".test-artifact"));
assert.equal(process.env.DATABASE_URL, "file:" + path.join(directory, "application.sqlite"));
const db = getSqlite();
bindScheduleSession(db, { ...login, isCurrent: () => Date.now() < login.expiresAt });
const ticket = JSON.parse(db.prepare("SELECT preference_grant FROM agent_runs WHERE id=?").pluck().get(id) as string);
await registerObservation(login.owner, id, ticket);
assert.equal(memoryService.observations(login.owner, ticket.epoch).length, 1);
writeSync(1, "registered\n");
process.kill(process.pid, "SIGKILL");
