import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
const base = path.join(__dirname, "profile");
if (!base.includes(path.sep + ".test-artifact" + path.sep + "memory-electron-"))
  throw Error("Run the isolated memory smoke runner");
fs.mkdirSync(base);
Object.assign(process.env, {
  MEMORY_SMOKE_DIR: base,
  JWT_SECRET: randomUUID(),
  DATABASE_URL: "file:" + path.join(base, "data.sqlite"),
  UI_CHAT_DATABASE_DIR: base,
  UI_CHAT_LOG_DIR: base,
  UI_CHAT_WORKSPACE_ROOT: base,
  MIRA_MEMORY_EMBED_PORT: "",
});
