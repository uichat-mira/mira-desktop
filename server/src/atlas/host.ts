import { driveIndex } from "./index-driver.js";
import path from "node:path";
import {
  AtlasError,
  openAtlas,
  type AtlasRuntime,
  type EmbeddingProvider,
} from "@ui-chat-mira/atlas";

export const atlasDatabasePath = (appDataRoot: string) => {
  if (!path.isAbsolute(appDataRoot)) {
    throw new AtlasError("INVALID_ARGUMENT", "Atlas requires an absolute app data root");
  }
  return path.join(appDataRoot, "atlas", "atlas.sqlite");
};

type HostErrorCode = AtlasError["code"];
type Operation<T> = (runtime: AtlasRuntime) => T | Promise<T>;

const errorCode = (error: unknown): HostErrorCode =>
  error instanceof AtlasError ? error.code : "INTERNAL";

// Only stale intents can be bypassed: Durable has already fenced their publication.
// Provider failure, cancellation and contention require a subsequent explicit wake.
const superseded = new Set<HostErrorCode>([
  "SOURCE_CHANGED", "INDEX_REQUEST_SUPERSEDED", "INDEX_TARGET_SUPERSEDED",
]);

// The synchronous HTTP connection must not spend SQLite's five-second
// writer timeout waiting for publication on another thread.
function openHostRuntime(dbPath: string, provider: EmbeddingProvider | null) {
  const runtime = openAtlas({ dbPath, provider });
  runtime.database.db.exec("PRAGMA busy_timeout=50");
  return runtime;
}

/** Process-local admission to the existing Atlas native driver, not a scheduler.
 * The Manager's persisted queue, receipts and Durable Tasks remain authoritative.
 * No timer, retry loop, task persistence or cross-process lock is owned here.
 */
export class AtlasHost {
  private indexProvider: EmbeddingProvider | null = null;
  private runtime: AtlasRuntime | null = null;
  private accepting = false;
  onUnavailable?: () => void;
  onIndexed?: () => void;
  private initializationFailure: HostErrorCode | null = null;
  private driverFailure: HostErrorCode | null = null;
  private closing = false;
  private closed: Promise<void> | null = null;
  private binding: Promise<void> | null = null;
  private driver: Promise<void> | null = null;
  private requested = false;
  private controller: AbortController | null = null;
  private readonly operations = new Set<Promise<unknown>>();

  constructor(
    readonly dbPath: string,
    private readonly reportDriverError: (code: HostErrorCode) => void,
  ) {
    if (!path.isAbsolute(dbPath)) {
      throw new AtlasError("INVALID_ARGUMENT", "Atlas requires an explicit absolute database path");
    }
  }

  /** Provider is injected by the dedicated configuration owner, never ambient env. */
  start(provider: EmbeddingProvider | null = null): void {
    if (this.closing || this.runtime) {
      throw new AtlasError("CONFLICT", "Atlas host already started or closed");
    }
    try {
      this.runtime = openHostRuntime(this.dbPath, provider);
      this.indexProvider = provider;
      this.initializationFailure = null;
    } catch (error) {
      this.initializationFailure = errorCode(error);
      throw error;
    }
    this.accepting = true;
    // Recover persisted work only. Do not create a new attempt on startup.
    this.wake();
  }

  private requireRuntime(): AtlasRuntime {
    if (!this.accepting || !this.runtime) {
      throw new AtlasError(this.initializationFailure ?? "CONFLICT", "Atlas host is unavailable or changing configuration");
    }
    return this.runtime;
  }

  /** Own the lifetime of asynchronous operations across a runtime rebind/close.
   * Callbacks must not retain the runtime outside this operation. */
  async access<T>(operation: Operation<T>): Promise<T> {
    const runtime = this.requireRuntime();
    const result = Promise.resolve().then(() => operation(runtime));
    this.operations.add(result);
    try {
      return await result;
    } catch (error) {
      if ((error as { errcode?: number } | null)?.errcode === 5) {
        throw new AtlasError("CONFLICT", "Atlas database is busy");
      }
      throw error;
    } finally {
      this.operations.delete(result);
    }
  }

  /** The Manager enqueues in the source transaction. Wake only after success. */
  async mutate<T>(operation: Operation<T>): Promise<T> {
    const result = await this.access(operation);
    this.wake();
    return result;
  }

  /** Process-local admission diagnostic only; job outcomes come from Manager. */
  get lastDriverFailure(): HostErrorCode | null { return this.driverFailure; }

  wake(): void {
    if (!this.accepting || !this.indexProvider || !this.runtime?.store.getIndexTarget()) return;
    this.requested = true;
    if (this.driver) return;
    this.driverFailure = null;
    const runtime = this.runtime;
    const active = this.drain(runtime, this.indexProvider);
    this.driver = active;
    void active.finally(() => {
      if (this.driver === active) this.driver = null;
      // A mutation may have committed while the last run returned null.
      if (this.requested && this.accepting) this.wake();
      else if (this.accepting) this.onIndexed?.();
    }).catch(() => {
      // The driver reports only safe codes; protect the host from logger failures.
    });
  }

  private async drain(runtime: AtlasRuntime, provider: EmbeddingProvider): Promise<void> {
    while (this.accepting && this.requested) {
      this.requested = false;
      const controller = new AbortController();
      this.controller = controller;
      try {
        const result = await driveIndex(this.dbPath, provider, controller.signal);
        // Keep draining actual queued intents, unless the user stopped this run.
        if (result && !controller.signal.aborted && runtime.manager.listJobs("queued").length) this.requested = true;
      } catch (error) {
        const code = errorCode(error);
        if (superseded.has(code) && !controller.signal.aborted) {
          this.requested = true;
        } else {
          // Stop on errors. No automatic retry of failed or user-cancelled work.
          this.requested = false;
          this.driverFailure = code;
          this.reportDriverError(code);
        }
      } finally {
        if (this.controller === controller) this.controller = null;
      }
    }
  }

  /** Wait for the currently admitted driver (including its native close). */
  async idle(): Promise<void> {
    while (this.driver) await this.driver;
  }

  /** Acknowledges admission, never promises completion or retries a failed job. */
  resumeIndex() {
    const runtime = this.requireRuntime();
    if (!runtime.provider) throw new AtlasError("EMBEDDING_NOT_CONFIGURED", "Atlas requires an authorized model");
    if (this.driver) return { requested: false, reason: "already-running" as const };
    if (!runtime.manager.listJobs("queued").length && !runtime.manager.listJobs("dispatched").length) {
      return { requested: false, reason: "no-pending-work" as const };
    }
    this.wake();
    return { requested: true, reason: "admitted" as const };
  }

  /** Only signal a locally owned active run, not a foreign or terminal task.
   * The Manager's subsequent native/business receipt decides its outcome. */
  async cancelIndex() {
    const runtime = this.requireRuntime();
    const controller = this.controller;
    if (!controller || controller.signal.aborted || !runtime.manager.listJobs("dispatched").length) {
      return { cancellationRequested: false };
    }
    this.requested = false;
    controller.abort();
    await this.idle();
    return { cancellationRequested: true };
  }

  /** Configuration owner calls this only after validating its dedicated config.
   * Drain existing admitted operations, then change the provider. Explicit
   * configuration changes request a new target; ordinary recovery never does.
   * Revocation of outbound authorization must be fenced by the config owner
   * before invoking this method (04B.1-B).
   */
  bindProvider(provider: EmbeddingProvider | null, requestIndex: boolean): Promise<void> {
    if (requestIndex && !provider) {
      return Promise.reject(new AtlasError("EMBEDDING_NOT_CONFIGURED", "Cannot request an index without a provider"));
    }
    if (this.closing || this.binding || !this.runtime) {
      return Promise.reject(new AtlasError("CONFLICT", "Atlas host cannot rebind now"));
    }
    this.accepting = false;
    this.onUnavailable?.();
    this.requested = false;
    const change = this.replace(provider, requestIndex);
    this.binding = change;
    void change.finally(() => {
      if (this.binding === change) this.binding = null;
      if (!this.closing && this.runtime) {
        this.accepting = true;
        this.wake();
      }
    }).catch(() => {});
    return change;
  }

  private async replace(provider: EmbeddingProvider | null, requestIndex: boolean) {
    await this.idle();
    await Promise.allSettled([...this.operations]);
    if (this.closing) return;
    const previous = this.runtime!;
    this.runtime = null;
    this.indexProvider = null;
    previous.close();
    let next: AtlasRuntime | null = null;
    try {
      next = openHostRuntime(this.dbPath, provider);
      if (provider && requestIndex) next.manager.requestIndex();
      this.runtime = next;
      this.indexProvider = provider;
      this.initializationFailure = null;
      this.driverFailure = null;
    } catch (error) {
      next?.close();
      // A failed configuration must never reactivate the previous provider.
      // The original failure remains visible to the caller; management-only
      // access is explicit, and uses the same database without resetting it.
      try {
        this.runtime = openHostRuntime(this.dbPath, null);
      } catch (openError) {
        this.initializationFailure = errorCode(openError);
        throw openError;
      }
      throw error;
    }
  }

  close(): Promise<void> {
    if (this.closed) return this.closed;
    this.closing = true;
    this.accepting = false;
    this.onUnavailable?.();
    this.requested = false;
    this.closed = this.finishClose();
    return this.closed;
  }

  private async finishClose(): Promise<void> {
    // Graceful exit waits at a safe boundary. Forced process exit is handled by
    // the original Durable recovery protocol on the next configured startup.
    if (this.binding) await this.binding.catch(() => {});
    await this.idle();
    await Promise.allSettled([...this.operations]);
    this.indexProvider = null;
    this.runtime?.close();
    this.runtime = null;
  }
}
