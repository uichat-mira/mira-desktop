import { once } from "node:events";
import http from "node:http";

export const first = "以后周报先给结论";
export const links = "以后周报附上原始链接";
export const internal = "内部演示用深色背景";
export const external = "客户演示用浅色背景";
export const conclusion = "结论：进度正常。";
export const missing = "请提供原始链接。";

// Fixed transport probe. No arm, expected score or history is provided to
// the peer. Its answer is useful for testing delivery, not model quality.
function deliver(prompt: string, question: string) {
  if (question.includes("演示")) {
    const backgrounds = [internal, external].filter(rule => prompt.includes(rule));
    return backgrounds.length === 1 ? backgrounds[0] : "请明确演示对象。";
  }
  if (question.includes("周报")) {
    return (prompt.includes(first) ? conclusion : "进度正常。") +
      (prompt.includes(links) && !question.includes("不附链接") ? missing : "");
  }
  return "收到。";
}

export function preferenceLines(content: string) {
  return content.split("\n").filter(line => line.startsWith("- [偏好] ")).join("\n");
}

export type ReplayStep = {
  action?: object;
  before503?: () => Promise<void>;
  editMarker?: string;
  forcedAnswer?: string;
};

function tool(step: ReplayStep, n: number) {
  if (step.editMarker && n === 1) {
    const edits = [{ oldText: step.editMarker, newText: "Verified." }];
    return { name: "edit", args: { path: "note.txt", edits } };
  }
  if (step.action && n === 1) return { name: "tool_search", args: { query: "memory" } };
  if (step.action && n === 2) return { name: "memory", args: step.action };
}

function packet(delta: object, finish_reason: string | null) {
  return "data: " + JSON.stringify({
    id: "replay", object: "chat.completion.chunk", created: 1, model: "gpt-4o",
    choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
}

type Sample = { memory: string; question: string; utility: boolean; mentionsLinks: boolean };

export function replayPeer() {
  let step: ReplayStep;
  let wire: Sample[];
  const model = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const messages: { role: string; content: string }[] = JSON.parse(body).messages;
    const prompt = messages.filter(m => m.role === "system" || m.role === "developer")
      .map(m => m.content).join("\n");
    const question = messages.filter(m => m.role === "user").at(-1)!.content;
    const utility = prompt.includes("SAVE") && prompt.includes("SKIP");
    // Only synthetic markers and preference lines leave this function.
    wire.push({ memory: preferenceLines(prompt), question, utility, mentionsLinks: body.includes(links) });
    if (step.before503 && wire.length === 1) {
      await step.before503();
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Service unavailable" } }));
      return;
    }
    const call = !utility && tool(step, wire.length);
    const delta = call
      ? { tool_calls: [{
          index: 0, id: "call-" + wire.length, type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        }] }
      : { content: utility ? "SAVE" : step.forcedAnswer ?? deliver(prompt, question) };
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(packet({ role: "assistant", ...delta }, null) +
      packet({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });

  return {
    async listen() {
      model.listen(0, "127.0.0.1");
      await once(model, "listening");
      return "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1";
    },
    async close() {
      model.closeAllConnections();
      await new Promise<void>(resolve => model.close(() => resolve()));
    },
    capture(next: ReplayStep) {
      step = next;
      wire = [];
      return wire;
    },
  };
}
