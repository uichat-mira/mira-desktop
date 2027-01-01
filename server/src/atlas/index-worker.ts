import { parentPort, workerData } from "node:worker_threads";
import { AtlasError, openAtlas, type EmbeddingProvider } from "@ui-chat-mira/atlas";
import type { IndexInput, ToHost, ToIndex } from "./index-channel.ts";

const port = parentPort!;
const input: IndexInput = workerData;
const controller = new AbortController();
const send = (message: ToHost) => port.postMessage(message);
let pending: { resolve: (values: Float32Array[]) => void; reject: (error: Error) => void } | undefined;
const stats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };

port.on("message", (message: ToIndex) => {
  if (message.kind === "cancel") controller.abort();
  if (!pending) return;
  if (message.kind === "vectors") {
    stats.providerRequests += message.requests;
    stats.textsSent += message.sent;
    pending.resolve(message.vectors);
  } else {
    pending.reject(new AtlasError("EMBEDDING_FAILED", "Atlas embedding request ended"));
  }
  pending = undefined;
});

const provider: EmbeddingProvider = {
  descriptor: input.descriptor,
  stats,
  embed(texts, signal) {
    signal?.throwIfAborted();
    if (pending) throw new AtlasError("CONFLICT", "concurrent Atlas embedding batch");
    return new Promise<Float32Array[]>((resolve, reject) => {
      pending = { resolve, reject };
      send({ kind: "embed", texts });
    });
  },
};

async function drive() {
  const runtime = openAtlas({ dbPath: input.dbPath, provider });
  try {
    const result = await runtime.manager.runNextJob({
      signal: controller.signal,
      publicationCancelled: () => Atomics.load(input.cancelled, 0) !== 0,
    });
    return Boolean(result);
  } finally {
    runtime.close();
  }
}

drive().then(
  ran => send({ kind: "done", ran }),
  error => send({ kind: "failed", code: error instanceof AtlasError ? error.code : "INTERNAL" }),
).finally(() => port.close());
