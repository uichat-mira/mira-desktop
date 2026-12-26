import type { DisconnectReason } from "@ui-chat-mira/pi-channel";
import type { HttpInstance } from "@larksuiteoapi/node-sdk";

export type LarkSdk = typeof import("@larksuiteoapi/node-sdk");
export type LoadLarkSdk = () => Promise<LarkSdk>;

// Lazy by design: disabled or stopped instances never load the platform SDK.
export const loadLarkSdk: LoadLarkSdk = async () => import("@larksuiteoapi/node-sdk");

// SDK diagnostics include raw frames, URLs and authentication material.
// Only normalized codes below may reach host status or reports.
export const silentLogger = {
  error() {}, warn() {}, info() {}, debug() {}, trace() {},
};

export interface LarkClientLike {
  request(options: Record<string, unknown>): Promise<unknown>;
  im: {
    message: {
      reply(options: unknown): Promise<unknown>;
      create(options: unknown): Promise<unknown>;
    };
    messageResource: {
      get(options: unknown): Promise<unknown>;
    };
    image: {
      create(options: unknown): Promise<unknown>;
    };
    file: {
      create(options: unknown): Promise<unknown>;
    };
    messageReaction?: {
      create(options: unknown): Promise<unknown>;
      delete(options: unknown): Promise<unknown>;
    };
  };
}

export interface LarkWsClientLike {
  start(params: { eventDispatcher: unknown }): Promise<void>;
  close(params?: { force?: boolean }): void;
  getConnectionStatus?(): { state: string };
}

export const APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/;
export const OPEN_ID_PATTERN = /^ou_[A-Za-z0-9_]+$/;
export const CHAT_ID_PATTERN = /^oc_[A-Za-z0-9_-]+$/;

export const UNAUTHORIZED_CODES = new Set([514, 10014, 99991661, 99991662, 99991663]);
const FORBIDDEN_CODES = new Set([403, 230006, 230027, 1000040350, 99991672, 99991679]);

// Message-send permission/membership failures and explicit rate limits.
export const SEND_FORBIDDEN_CODES = new Set([
  230002, 230006, 230013, 230018, 230027, 230035, 230038, 230071, 99991672, 99991679,
]);
export const SEND_RETRYABLE_CODES = new Set([230020, 99991400]);
export const RESOURCE_FORBIDDEN_CODES = new Set([
  230002, 230006, 230027, 230035, 230071, 99991672, 99991679,
]);
export const RESOURCE_EXPIRED_CODES = new Set([230011, 234043]);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function errorStatus(error: unknown): number | undefined {
  const status = record(record(error)?.response)?.status ?? record(error)?.status;
  return typeof status === "number" ? status : undefined;
}

export function businessCode(value: unknown): number | undefined {
  const obj = record(value);
  const nested = record(record(obj?.response)?.data);
  if (typeof nested?.code === "number") return nested.code;
  if (typeof obj?.code === "number") return obj.code;
  if (typeof obj?.code === "string" && /^\d+$/.test(obj.code)) return Number(obj.code);
  // TokenManager and WS endpoint discovery surface codes in Error.message.
  const message = typeof obj?.message === "string" ? obj.message : "";
  const match = /code\s*[:=]\s*(\d+)/.exec(message);
  return match ? Number(match[1]) : undefined;
}

export function connectReasonFromCode(code: number | undefined, status?: number): DisconnectReason {
  if (code !== undefined && UNAUTHORIZED_CODES.has(code)) return "unauthorized";
  if (code !== undefined && FORBIDDEN_CODES.has(code)) return "forbidden";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  return "network";
}

export function classifyConnectError(error: unknown): DisconnectReason {
  return connectReasonFromCode(businessCode(error), errorStatus(error));
}

type RequestOptions = Record<string, unknown> & { timeout?: number; signal?: AbortSignal };

// SDK codegen methods drop per-call timeout/signal options. Wrapping the shared
// base httpInstance (without mutating its defaults) bounds token, probe, upload,
// download and message requests and lets probe requests abort on disconnect.
export function createBoundedHttpInstance(base: HttpInstance, timeoutMs: number): HttpInstance {
  const timed = (options?: RequestOptions): RequestOptions => {
    const limit = typeof options?.timeout === "number" && options.timeout > 0
      ? Math.min(timeoutMs, options.timeout) : timeoutMs;
    return {
      ...options,
      timeout: limit,
      signal: options?.signal ?? AbortSignal.timeout(limit),
    };
  };
  const call = (name: keyof HttpInstance, args: unknown[]) =>
    (base[name] as (...params: unknown[]) => unknown).apply(base, args);
  return {
    request: (options?: RequestOptions) => call("request", [timed(options)]),
    get: (url: string, options?: RequestOptions) => call("get", [url, timed(options)]),
    delete: (url: string, options?: RequestOptions) => call("delete", [url, timed(options)]),
    head: (url: string, options?: RequestOptions) => call("head", [url, timed(options)]),
    options: (url: string, options?: RequestOptions) => call("options", [url, timed(options)]),
    post: (url: string, data?: unknown, options?: RequestOptions) => call("post", [url, data, timed(options)]),
    put: (url: string, data?: unknown, options?: RequestOptions) => call("put", [url, data, timed(options)]),
    patch: (url: string, data?: unknown, options?: RequestOptions) => call("patch", [url, data, timed(options)]),
  } as unknown as HttpInstance;
}
