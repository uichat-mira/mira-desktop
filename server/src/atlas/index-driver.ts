import path from "node:path";
import { Worker } from "node:worker_threads";
import { AtlasError, type EmbeddingProvider } from "@ui-chat-mira/atlas";
import type { IndexInput, ToHost, ToIndex } from "./index-channel.js";

declare const __SERVER_BUNDLED__: boolean;

export async function driveIndex(dbPath: string, provider: EmbeddingProvider, signal: AbortSignal): Promise<boolean> {
  const entry = typeof __SERVER_BUNDLED__ !== "undefined" && __SERVER_BUNDLED__
    ? path.join(__dirname, "atlas-index.cjs")
    : new URL("./index-worker.ts", import.meta.url);
  const cancelled = new Int32Array(new SharedArrayBuffer(4));
  const { id, model, dimensions, fingerprint } = provider.descriptor;
  const workerData: IndexInput = { dbPath, descriptor: { id, model, dimensions, fingerprint }, cancelled };
  const worker = new Worker(entry, { workerData, env: {}, execArgv: [] });
  const send = (message: ToIndex) => worker.postMessage(message);
  const stop = new AbortController();
  const gate = AbortSignal.any([signal, stop.signal]);
  const cancel = () => {
    // A port message alone cannot interrupt synchronous SQLite publication.
    Atomics.store(cancelled, 0, 1);
    send({ kind: "cancel" });
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();

  try {
    return await new Promise<boolean>((resolve, reject) => {
      let outcome: Exclude<ToHost, { kind: "embed" }> | undefined;
      worker.on("message", async (message: ToHost) => {
        if (message.kind !== "embed") {
          outcome = message;
          return;
        }
        try {
          gate.throwIfAborted();
          const before = { ...provider.stats };
          const vectors = await provider.embed(message.texts, gate);
          gate.throwIfAborted();
          send({ kind: "vectors", vectors, requests: provider.stats.providerRequests - before.providerRequests,
            sent: provider.stats.textsSent - before.textsSent });
        } catch {
          if (!gate.aborted) send({ kind: "failed" });
        }
      });
      worker.once("error", () => { outcome = { kind: "failed", code: "NATIVE_TASK_FAILED" }; });
      // Wait for exit before allowing rebind, close or a successor driver.
      worker.once("exit", code => {
        if (code === 0 && outcome?.kind === "done") resolve(outcome.ran);
        else reject(new AtlasError(outcome?.kind === "failed" ? outcome.code : "NATIVE_TASK_FAILED",
          "Atlas index worker failed"));
      });
    });
  } finally {
    signal.removeEventListener("abort", cancel);
    stop.abort();
  }
}
