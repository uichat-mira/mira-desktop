import { Worker } from "node:worker_threads";
import path from "node:path";
import { modelFingerprint, type EmbeddingProvider } from "@ui-chat-mira/vector";

declare const __ATLAS_BUNDLED__: boolean;
export const localModel = { id: "builtin", model: "bge-small-zh-v1.5", dimensions: 512 } as const;
const entry = typeof __ATLAS_BUNDLED__ !== "undefined" && __ATLAS_BUNDLED__
  ? path.join(__dirname, "embedding-runtime", "worker.mjs")
  : new URL("../../embedding-runtime/worker.mjs", import.meta.url);

// One FIFO shared by both consumers. Yield between small batches so a large
// Atlas import cannot monopolize the model while a user is waiting.
export class LocalInference {
  private worker?: Worker;
  private idle?: NodeJS.Timeout;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;
  private readonly idleMs: number;
  constructor(idleMs = 60_000) {
    this.idleMs = idleMs;
  }

  get running() { return !!this.worker; }

  private start() {
    const worker = new Worker(entry, { env: {}, execArgv: [] });
    this.worker = worker;
    worker.once("exit", () => {
      if (this.worker === worker) this.worker = undefined;
    });
    return worker;
  }

  private batch(input: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    clearTimeout(this.idle);
    this.pending++;
    const work = this.tail.then(async () => {
      signal?.throwIfAborted();
      const worker = this.worker ?? this.start();
      worker.ref();
      const result = await new Promise<Float32Array[]>((resolve, reject) => {
        const timer = setTimeout(() => fail(new Error("Local embedding timed out")), 30_000);
        const cleanup = () => {
          clearTimeout(timer);
          worker.off("message", receive);
          worker.off("error", fail);
          worker.off("exit", exit);
        };
        const receive = (values: Float32Array[]) => { cleanup(); resolve(values); };
        const fail = (error: Error) => { cleanup(); reject(error); };
        const exit = () => fail(new Error("Local embedding worker exited"));
        worker.once("message", receive);
        worker.once("error", fail);
        worker.once("exit", exit);
        worker.postMessage(input);
      }).catch(async (error) => {
        await worker.terminate();
        throw error;
      });
      signal?.throwIfAborted();
      return result;
    });
    const finish = () => {
      if (--this.pending || !this.worker) return;
      this.worker.unref();
      this.idle = setTimeout(() => {
        const worker = this.worker;
        if (!worker || this.pending) return;
        this.worker = undefined;
        this.tail = worker.terminate().then(() => {});
      }, this.idleMs);
      this.idle.unref();
    };
    this.tail = work.then(finish, finish);
    return work;
  }

  async embed(input: string[], signal?: AbortSignal) {
    const vectors: Float32Array[] = [];
    for (let offset = 0; offset < input.length; offset += 4) {
      vectors.push(...await this.batch(input.slice(offset, offset + 4), signal));
    }
    return vectors;
  }
}

const shared = new LocalInference();

export function builtInProvider(runtime = shared): EmbeddingProvider {
  const stats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  return {
    descriptor: {
      ...localModel,
      fingerprint: modelFingerprint({ ...localModel, endpointIdentity: "onnx-int8-15b717c3/cls-512-v1" }),
    },
    stats,
    embed(input, signal) {
      signal?.throwIfAborted();
      stats.providerRequests++;
      stats.textsSent += input.length;
      return runtime.embed(input, signal);
    },
  };
}
