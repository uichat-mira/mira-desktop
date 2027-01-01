import { rmSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { runOpenCode } from "./opencode";

let root: string;
beforeEach(() => {
  root = createTimestampedTestArtifactPath("team", "opencode");
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("MIRA_FORGE_OPENCODE_BIN", process.execPath);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function assignment() {
  return {
    userId: 1,
    threadId: "thread",
    id: "job",
    goal: "review",
    mode: "blind" as const,
    acceptanceCriteria: ["compare"],
    material: "frozen text",
    signal: AbortSignal.timeout(6000),
    current: () => true,
  };
}

// Only the external process is a fixture. Use actual spawn, JSONL framing,
// terminal checks, scoped context and cancellation in the production adapter.
function processFixture(script: string) {
  const code = [
    'const id = "ses_"+process.pid;',
    "const send = (type,part={},sessionID=id)=>console.log(JSON.stringify({type,sessionID,part}));",
    'send("step_start",{type:"step-start"});',
    script,
  ].join("\n");
  vi.stubEnv(
    "MIRA_FORGE_OPENCODE_PREFIX_ARGS",
    JSON.stringify(["-e", code, "--"]),
  );
}

const answer = 'send("text",{type:"text",text:"final result"});';
const finish = 'send("step_finish",{type:"step-finish",reason:"stop"});';

test("OpenCode receives the frozen text once with no tools, plugins or nested delegation", async () => {
  processFixture(
    `
 const assert=require("node:assert/strict");
 const args=process.argv.slice(1);
 assert(args.includes("--pure"));
 assert.equal(args[args.indexOf("--agent")+1],"plan");
 assert(!args.includes("--session"));
 assert(args.at(-1).includes("frozen text"));
 assert(args.at(-1).includes("compare"));
 const permissions=JSON.parse(process.env.OPENCODE_PERMISSION);
 assert.equal(permissions["*"],"deny");
 assert.equal(permissions.task,"deny");
 assert(!Object.values(permissions).includes("allow"));
 send("reasoning",{type:"reasoning",text:"private"});
 ` +
      answer +
      finish,
  );
  const onSession = vi.fn();
  await expect(runOpenCode({ ...assignment(), onSession })).resolves.toBe(
    "final result",
  );
  expect(onSession).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/^ses_\d+$/),
  );
});
test.each([
  ["no terminal event", answer],
  [
    "partial terminal",
    answer + 'send("step_finish",{type:"step-finish",reason:"length"});',
  ],
  ["provider error", answer + 'send("error");' + finish],
  [
    "different session",
    answer + 'send("text",{type:"text",text:"foreign"},"other");' + finish,
  ],
  [
    "denied task",
    answer + 'send("tool_use",{type:"tool",tool:"task"});' + finish,
  ],
  ["nonzero exit", answer + finish + "process.exitCode=1;"],
  ["no visible reply", finish],
])("rejects %s", async (_, code) => {
  processFixture(code);
  await expect(runOpenCode(assignment())).rejects.toThrow();
});
test("cancellation waits for the actual CLI process to exit", async () => {
  processFixture("setInterval(()=>{},1000);");
  const cancel = new AbortController();
  let pid: number | undefined;
  const running = runOpenCode({
    ...assignment(),
    signal: cancel.signal,
    onSession(id) {
      pid = Number(id.slice(4));
      cancel.abort();
    },
  });
  await expect(running).rejects.toThrow(/cancelled/);
  expect(pid).toBeGreaterThan(0);
  expect(() => process.kill(pid!, 0)).toThrow();
});
