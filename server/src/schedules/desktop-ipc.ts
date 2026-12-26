import { verifyScheduleLogin } from "@/db/auth.db";
import type { ScheduleHost } from "./host";

const channel = "mira:schedule:v1";
type Transport = Pick<NodeJS.Process, "on" | "off" | "send" | "connected">;

// Only the managed child can bind a local login. No route or renderer can
// register an owner, a profile, a wake reason or a task receiver.
export function attachScheduleIpc(host: ScheduleHost, pipe: Transport = process) {
  if (!pipe.send || !pipe.connected || (pipe === process && process.env.UI_CHAT_CLOUD_IPC_CHILD !== "1"))
    return;
  let revision = 0;
  let disposed = false;
  let request = 0;
  let probe: { result: Promise<boolean>; finish: (online: boolean) => void } | undefined;
  // Coalesce simultaneous network-bound admissions. There is no idle poll.
  function readOnline() {
    if (disposed) return Promise.resolve(false);
    if (probe) return probe.result;
    let resolve!: (value: boolean) => void;
    const promise = new Promise<boolean>((done) => {
      resolve = done;
    });
    function finish(online: boolean) {
      clearTimeout(timeout);
      probe = undefined;
      resolve(online);
    }
    const timeout = setTimeout(() => finish(false), 3000);
    timeout.unref();
    probe = { result: promise, finish };
    send({ type: "probe", revision, request: ++request });
    return promise;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    probe?.finish(false);
    pipe.off("message", receive);
    pipe.off("disconnect", dispose);
    host.stop();
  }
  function send(message: object) {
    if (disposed) return;
    try {
      pipe.send!({ channel, ...message }, (error: Error | null) => {
        if (error) dispose();
      });
    } catch {
      dispose();
    }
  }
  function receive(value: unknown) {
    if (disposed || !value || typeof value !== "object") return;
    const m = value as Record<string, unknown>;
    if (
      m.channel !== channel ||
      typeof m.online !== "boolean" ||
      typeof m.revision !== "number" ||
      !Number.isSafeInteger(m.revision)
    )
      return;
    if (m.type === "session" && m.revision > revision) {
      probe?.finish(false);
      revision = m.revision;
      const token = m.token;
      // Revoke the previous epoch even on invalid or unverifiable logins.
      let proof;
      if (typeof token === "string" && token.length >= 20 && token.length <= 4096) {
        try {
          proof = verifyScheduleLogin(token);
        } catch {
          // A storage failure must not leave a previous user's timer armed.
          console.warn("[Schedules] Cannot verify local session");
        }
      }
      void host.setSession(proof, m.online);
    } else if (m.revision === revision && m.type === "receipt" && typeof m.id === "string") {
      const target = host.acknowledge(m.id, m.status);
      if (target) send({ type: "open", revision, ...target });
    } else if (m.revision === revision && m.type === "probe" && m.request === request) {
      probe?.finish(m.online);
    } else if (m.revision === revision && (m.type === "resume" || m.type === "network")) {
      void host.setOnline(m.online, m.type);
    }
  }
  host.setDelivery(({ id, event }) => send({ type: "notify", revision, id, event }));
  pipe.on("message", receive);
  pipe.on("disconnect", dispose);
  send({ type: "ready" });
  return {
    dispose,
    readOnline,
    publish(nextAt: number | null | undefined) {
      send({ type: "status", revision, ready: nextAt !== undefined, nextAt: nextAt ?? null });
    },
  };
}
