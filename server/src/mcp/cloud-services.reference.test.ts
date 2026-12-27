import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import { attachCloudServices, cloudToolsFor } from "./cloud-services.js";

const load = createRequire(import.meta.url);
const { createCloudServices, CHANNEL } = load("../../../electron/cloud-services.cjs");
const { session, ticket } = load("../../../electron/fixtures/cloud-ticket.cjs");
const version = "2026-07-28";

// Public manifest shapes, synthetic instance IDs, endpoints and account grant revisions.
function service(projectId: string, serviceId: string, scopes: string[], manifestRevision = 1) {
  const resource = `https://${projectId}.example.test/${serviceId}`;
  return {
    appId: "fixture:" + projectId, appName: projectId, projectId, name: serviceId, serviceId,
    resource, scopes, revision: 7, manifestRevision, type: "mcp",
    protocol: { name: "mcp", version, endpoint: resource },
  };
}

it("consumes a mixed V1 catalog through Electron and Pi, isolating failure and retiring stale offers", async () => {
  const mail = service("who-you", "mail", ["whoyou.read"]);
  const news = service("guanlan", "news", ["guanlan.read", "guanlan.write"], 3);
  const devices = { ...service("cloudpiercer", "cloudpiercer", ["cloudpiercer.access"]), targets: ["desktop", "mobile"] };
  const notes = service("notebook", "notes", ["notes.read"]);
  const broken = service("notebook", "index", ["index.read"]);
  const healthy = [mail, news, devices, notes];
  let services = [
    broken, mail, news, devices, notes,
    { ...service("notebook", "mobile", []), targets: ["mobile"] },
    { ...service("notebook", "chat", []), type: "conversation" },
  ];
  const tickets: string[] = [];
  const credentials = new Map<string, string>();
  const requests: string[] = [];
  let catalogs = 0;
  const api = createCloudServices({
    save() {}, notify() {},
    async request(path: string, method: string, body: unknown) {
      if (method === "GET" && path === "/v1/application-services") {
        catalogs++;
        return { services };
      }
      const item = services.find(s =>
        path === `/v1/application-services/${encodeURIComponent(s.appId)}/${s.serviceId}/credential`);
      if (!item || method !== "POST") throw Error("Unexpected issuer request");
      expect(body).toEqual({ resource: item.resource, expectedRevision: item.revision });
      tickets.push(item.serviceId);
      const reply = ticket(item);
      credentials.set(item.resource, "Bearer " + reply.token);
      return reply;
    },
  });
  // Use both production handlers. Only IPC delivery, issuer and MCP peers are simulated.
  const main = new EventEmitter();
  const child = new EventEmitter();
  const detach = api.attach(Object.assign(main, { connected: true, send: (m: object) => child.emit("message", m) }));
  api.setSession(session);
  main.emit("message", { channel: CHANNEL, type: "ready", capability: null });
  expect(api.status().phase).toBe("hidden");
  expect(catalogs).toBe(0);
  const port = Object.assign(child, { connected: true, send: (m: object) => main.emit("message", m) });
  const registry = attachCloudServices(port as unknown as NodeJS.Process, async (url, init) => {
    const { method, id } = JSON.parse(String(init?.body));
    const resource = String(url);
    expect(new Headers(init?.headers).get("authorization")).toBe(credentials.get(resource));
    requests.push(resource + " " + method);
    if (resource === broken.resource) return new Response(null, { status: 503 });
    const result = method === "server/discover" ? { supportedVersions: [version], capabilities: { tools: {} } }
      : method === "tools/list" ? { tools: [{ name: "search", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: resource }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  type Row = { key: string; serviceId: string; state: string; enabled: boolean };
  const rows = (): Row[] => api.status().apps.flatMap((app: { services: Row[] }) => app.services);
  const offers = () => cloudToolsFor(session.localOwnerUserId);
  try {
    await api.refresh();
    expect(catalogs).toBe(1);
    expect(tickets).toEqual([]);
    expect(api.status().apps).toHaveLength(4);
    expect(rows().map(s => s.serviceId).sort()).toEqual(["cloudpiercer", "index", "mail", "news", "notes"]);
    for (const row of rows()) api.change(row.key, "enable");
    await vi.waitFor(() => expect(rows().filter(s => s.state === "ready")).toHaveLength(4));
    expect(rows().find(s => s.serviceId === "index")?.state).toBe("failed");
    expect(tickets).toHaveLength(5);
    expect(offers()).toHaveLength(0);
    for (const row of rows()) if (row.state === "ready") api.change(row.key, "allow");
    expect(offers()).toHaveLength(4);
    const active = offers();
    for (const item of healthy) {
      const tool = active.find(t => t.origin === new URL(item.resource).origin)!;
      const result = await tool.invoke({}, () => {});
      expect(result?.content).toEqual([{ type: "text", text: item.resource }]);
      await tool.check(() => {});
      expect(requests.filter(r => r.startsWith(item.resource + " "))).toEqual(
        ["server/discover", "tools/list", "tools/list", "tools/call"].map(method => item.resource + " " + method));
    }
    expect(requests.filter(r => r.startsWith(broken.resource + " "))).toEqual([broken.resource + " server/discover"]);
    expect(tickets.sort()).toEqual(["cloudpiercer", "index", "mail", "news", "notes"]);
    expect(catalogs).toBe(1 + 2 * healthy.length);

    services = [devices, { ...notes, revision: 8 }, { ...news, manifestRevision: 4 }];
    await api.refresh();
    expect(rows().filter(s => s.enabled).map(s => s.serviceId)).toEqual(["cloudpiercer"]);
    expect(offers().map(t => t.origin)).toEqual([new URL(devices.resource).origin]);
    const before = requests.length;
    const stale = active.filter(t => !t.current());
    expect(stale).toHaveLength(3);
    for (const tool of stale) {
      await expect(tool.invoke({}, () => {})).rejects.toThrow();
    }
    expect(requests).toHaveLength(before);
    expect(tickets).toHaveLength(5);
    api.setSession(null);
    expect(offers()).toHaveLength(0);
  } finally {
    detach();
    registry.dispose();
  }
});
