import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";

declare const __SERVER_BUNDLED__: boolean;
const entry = typeof __SERVER_BUNDLED__ !== "undefined" && __SERVER_BUNDLED__
  ? path.join(__dirname, "embedding-runtime", "worker.mjs")
  : new URL("./runtime/worker.mjs", import.meta.url);

const BATCH_SIZE = 4;
const BATCH_TIMEOUT_MS = 30_000;

function requestBatch(worker: ChildProcess, input: string[]) {
  return new Promise<Float32Array[]>((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error("Local embedding timed out")), BATCH_TIMEOUT_MS);
    function cleanup() {
      clearTimeout(timer);
      worker.off("message", receive);
      worker.off("error", fail);
      worker.off("exit", exit);
    }
    function receive(values: Float32Array[]) {
      cleanup();
      resolve(values);
    }
    function fail(error: Error) {
      cleanup();
      reject(error);
    }
    function exit() {
      fail(new Error("Local embedding worker exited"));
    }

    worker.once("message", receive);
    worker.once("error", fail);
    worker.once("exit", exit);
    worker.send(input, error => { if (error) fail(error); });
  });
}

// A child returns its complete address space on exit. Worker threads retain
// some WASM allocator pages in the server.
function stop(worker: ChildProcess): Promise<void> {
  if (worker.exitCode !== null || worker.signalCode !== null || !worker.pid) return Promise.resolve();
  return new Promise(resolve => {
    worker.once("exit", () => resolve());
    worker.kill("SIGKILL");
  });
}

// Both consumers share this FIFO. Yield between small batches so an import
// cannot monopolize the model while a user is waiting for a search.
export class LocalInference {
  private worker?: ChildProcess;
  private idle?: NodeJS.Timeout;
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(private readonly idleMs = 60_000) {}

  get running() { return !!this.worker; }

  private start() {
    const worker = fork(entry, [], {
      env: { ELECTRON_RUN_AS_NODE: "1", SystemRoot: process.env.SystemRoot },
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    this.worker = worker;
    worker.once("exit", () => {
      if (this.worker === worker) this.worker = undefined;
    });
    return worker;
  }

  private async runBatch(input: string[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const worker = this.worker ?? this.start();
    worker.ref();
    worker.channel?.ref();
    let result: Float32Array[];
    try {
      result = await requestBatch(worker, input);
    } catch (error) {
      await stop(worker);
      if (this.worker === worker) this.worker = undefined;
      throw error;
    }
    // Drain the reply even on cancellation. The next consumer must never
    // receive a result belonging to the cancelled request.
    signal?.throwIfAborted();
    return result;
  }

  private finishBatch() {
    this.pending--;
    const worker = this.worker;
    if (this.pending || !worker) return;
    worker.unref();
    worker.channel?.unref();
    this.idle = setTimeout(() => {
      if (!this.pending && this.worker === worker) this.tail = stop(worker);
    }, this.idleMs);
    this.idle.unref();
  }

  private enqueue(input: string[], signal?: AbortSignal) {
    clearTimeout(this.idle);
    this.pending++;
    const work = this.tail.then(() => this.runBatch(input, signal));
    const finish = () => this.finishBatch();
    this.tail = work.then(finish, finish);
    return work;
  }

  async embed(input: string[], signal?: AbortSignal) {
    const vectors: Float32Array[] = [];
    for (let offset = 0; offset < input.length; offset += BATCH_SIZE) {
      vectors.push(...await this.enqueue(input.slice(offset, offset + BATCH_SIZE), signal));
    }
    return vectors;
  }
}
