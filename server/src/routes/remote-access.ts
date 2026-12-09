import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { Readable } from "node:stream";
import type { SocksProxyAgent } from "socks-proxy-agent";
import {
  PairingServiceError,
  remoteAccessPairingService,
} from "@/services/remote-access-pairing.service.js";
import {
  RemoteRelayConnectorService,
  resolveCloudRelayConnectorConfig,
  type RelaySocketFactory,
} from "@/services/remote-relay-connector.service.js";
import { tailscaleRemoteAccessService } from "@/services/tailscale-remote-access.service.js";
import { CloudRelayTicketIpcClient } from "@/services/cloud-relay-ticket-ipc.service.js";
import { CloudSessionStateIpcClient } from "@/services/cloud-session-state-ipc.service.js";
import { cloudRemoteAccessMode } from "@/services/cloud-remote-access-mode.service.js";
import { generalSettingsRepository } from "@/db/repositories/general-settings.repository.js";
import { createCloudRelaySocketFactory } from "@/services/cloud-relay-socket-proxy.service.js";
import { CloudHostGrantIpcClient } from "@/services/cloud-host-grant-ipc.service.js";
import { CloudHostGrantRuntime } from "@/services/cloud-host-grant-runtime.service.js";
import {
  cloudLocalRequestAuthority,
} from "@/services/cloud-local-request-authority.service.js";
import { userRepository } from "@/db/index.js";
import { threadService } from "@/services/thread.service.js";
import {
  HostNotificationBindingError,
  hostNotificationIdentityService,
} from "@/services/host-notification-identity.service.js";
import {
  HostNotificationConfigError,
  getConfiguredPushBrokerBaseUrl,
} from "@/services/host-notification-config.js";
import { successEnvelope, errorEnvelope } from "@/routes/schema-helpers.js";
import { success } from "@/utils/index.js";
import {
  badRequest,
  createRouteError,
  forbidden,
  notFound,
  routeHandler,
} from "@/utils/route-errors.js";
import { chatWorkspaceRepository } from "@/db/repositories/chat-workspace.repository.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import {
  REMOTE_DEVICE_SCOPES,
  REMOTE_PAIRING_TRANSPORTS,
} from "@/db/repositories/tailscale-remote-access.repository.js";
import {
  assertRemoteToolAvailable,
  cancelRemoteToolInvocation,
  cancelRemoteToolInvocationsForThread,
  waitForRemoteThreadInvocations,
  executeRemoteToolInvocation,
  listRemoteToolManifests,
  resolveRemoteToolApproval,
  type RemoteToolGatewayStreamEvent,
} from "@/services/remote-tool-gateway.service.js";
import {
  readCloudRemoteThreadContext,
  remoteThreadWorkspaceService,
  remoteThreadExecutionKey,
  resolveCloudRemoteIdentity,
  RemoteThreadWorkspaceError,
  type RemoteThreadIdentity,
} from "@/services/remote-thread-workspace.service.js";
import { stopTerminalSessionsForThread } from "@/tools/terminal-sessions.js";

const looseObjectSchema = {
  type: "object",
  additionalProperties: true,
} as const;

const toRemoteToolSseChunk = (event: RemoteToolGatewayStreamEvent) =>
  `data: ${JSON.stringify(event)}\n\n`;

const remoteWorkspaceSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "id",
    "name",
    "isDefault",
    "status",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    isDefault: { type: "boolean" },
    status: { type: "string", enum: ["active", "archived"] },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

const mapRemoteThreadWorkspaceError = (error: unknown): never => {
  if (error instanceof RemoteThreadWorkspaceError) {
    throw createRouteError({
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
    });
  }
  throw error;
};

const requireCloudRemoteIdentity = (
  request: Parameters<typeof resolveCloudRemoteIdentity>[0],
): RemoteThreadIdentity => {
  if (!request.cloudRemoteCaller) {
    throw forbidden("Official Cloud Host Grant is required");
  }
  const identity = resolveCloudRemoteIdentity(request);
  if (!identity) {
    throw forbidden("Official Cloud Host Grant is required");
  }
  return identity;
};

const assertDirectRemoteAccessAllowed = () => {
  if (!cloudRemoteAccessMode.isDirectRemoteAccessAllowed()) {
    throw forbidden(
      "Tailscale Direct remote access is unavailable while this Desktop is signed in to Mira Cloud",
    );
  }
};

const mapPairingError = (error: unknown): never => {
  if (error instanceof PairingServiceError) {
    if (error.code === "PAIRING_NOT_FOUND") {
      throw notFound(error.message, { cause: error });
    }
    throw badRequest(error.message, { cause: error });
  }
  throw error;
};

const compareStrings = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;

const resolveOwnedPushSourceScope = (raw: string[], userId: number) => {
  const sourceScope = Array.from(
    new Set(raw.map((value) => value.trim()).filter(Boolean)),
  ).sort(compareStrings);
  if (
    sourceScope.length === 0 ||
    sourceScope.some((sourceId) => !threadRepository.findById(sourceId, userId))
  ) {
    throw forbidden("Push source scope contains an unavailable conversation");
  }
  return sourceScope;
};

const mapPushBindingError = (error: unknown): never => {
  if (error instanceof HostNotificationConfigError) {
    throw createRouteError({
      statusCode: 503,
      code: "PUSH_BROKER_UNAVAILABLE",
      message: error.message,
      cause: error,
    });
  }
  if (error instanceof HostNotificationBindingError) {
    if (
      error.code === "REQUEST_NOT_FOUND" ||
      error.code === "REQUEST_CONSUMED" ||
      error.code === "REQUEST_EXPIRED"
    ) {
      throw badRequest(error.message, { cause: error });
    }
    throw forbidden(error.message, { cause: error });
  }
  throw error;
};

const createRelaySocketFactories = (app: FastifyInstance) => {
  const websocketServer = (
    app as unknown as {
      websocketServer?: {
        options?: {
          WebSocket?: new (
            url: string,
            options?: { agent?: SocksProxyAgent },
          ) => ReturnType<RelaySocketFactory>;
        };
      };
    }
  ).websocketServer;
  const WebSocketCtor = websocketServer?.options?.WebSocket;
  if (!WebSocketCtor) {
    throw new Error(
      "@fastify/websocket did not expose the ws WebSocket runtime required by Mira Relay",
    );
  }

  const direct: RelaySocketFactory = (url) => new WebSocketCtor(url);
  return createCloudRelaySocketFactory(
    direct,
    (url, agent) => new WebSocketCtor(url, { agent }),
    () => generalSettingsRepository.get(),
  );
};

// The native Cloud Host state is authoritative for whether a Grant
// invalidation may reconnect. Export this tiny decision point for regression
// coverage: a sign-out must never cause an unsolicited ticket retry.
export const reconcileCloudRelayOnGrantInvalidation = (
  eligible: boolean,
  connector: Pick<RemoteRelayConnectorService, "restart" | "stop">,
): void => {
  if (eligible) connector.restart();
  else connector.stop();
};

const remoteAccessRoute: FastifyPluginAsync = async (app) => {
  const cloudSocketFactory = createRelaySocketFactories(app);
  // Official Mira Cloud is the only Relay transport. It uses Electron's
  // private child IPC, never an HTTP credential API or persisted room token.
  const cloudTicketIpc = new CloudRelayTicketIpcClient();
  const cloudGrantIpc = new CloudHostGrantIpcClient();
  // DSK-018: mirror the native Cloud lifecycle into the local admission gate.
  // The initial projection is "unknown" until the native owner answers.
  const cloudSessionIpc = new CloudSessionStateIpcClient();
  cloudRemoteAccessMode.applyNativeSessionState(cloudSessionIpc.getState());
  const unsubscribeCloudSessionState = cloudSessionIpc.onStateChanged((state) => {
    cloudRemoteAccessMode.applyNativeSessionState(state);
    void tailscaleRemoteAccessService
      .reconcileCloudRemoteAccessMode(state)
      .catch((error: unknown) => {
        console.warn(
          "[RemoteAccess] Failed to reconcile Mira-owned Tailscale exposure with the Cloud login mode:",
          error instanceof Error ? error.message : String(error),
        );
      });
  });
  const cloudGrantRuntime = new CloudHostGrantRuntime(cloudGrantIpc, (id) => {
    const user = userRepository.findById(id);
    if (!user || !user.isActive) return null;
    return { id: user.id, username: user.username,
      role: user.role, isActive: user.isActive };
  });
  const unsubscribeCloudRevoked = cloudGrantIpc.onInvalidated(() => {
    cloudLocalRequestAuthority.clear();
    // Native logout sends both Cloud-ticket unavailability and Grant
    // invalidation. The latter must NOT restart a connector which the former
    // just stopped. Only a still-eligible Host may reacquire a fresh ticket.
    reconcileCloudRelayOnGrantInvalidation(
      cloudTicketIpc.isHostAvailable(), cloudRelayConnectorService,
    );
  });
  const cloudRelayConnectorService = new RemoteRelayConnectorService(
    resolveCloudRelayConnectorConfig,
    cloudSocketFactory,
    fetch,
    undefined,
    Math.random,
    cloudTicketIpc,
    async (frame) => {
      if (!frame.relayProvenance) return null;
      const authorized = await cloudGrantRuntime.authorize(
        frame.relayProvenance, frame.method, frame.path,
      );
      return authorized
        ? cloudLocalRequestAuthority.issue(authorized, frame.method, frame.path)
        : null;
    },
  );

  // Only the native Cloud Account owner may make an official Host eligible.
  // Wait for Backend listen before creating a Cloud socket, including restore
  // races.
  let backendListening = false;
  const unsubscribeCloudAvailability = cloudTicketIpc.onAvailabilityChanged(
    (available) => {
      if (!backendListening) return;
      if (available) cloudRelayConnectorService.start();
      else cloudRelayConnectorService.stop();
    },
  );

  app.addHook("onListen", async () => {
    backendListening = true;
    if (cloudTicketIpc.isHostAvailable()) cloudRelayConnectorService.start();
  });

  app.addHook("onClose", async () => {
    backendListening = false;
    unsubscribeCloudAvailability();
    cloudRelayConnectorService.stop();
    unsubscribeCloudRevoked();
    cloudLocalRequestAuthority.clear();
    cloudGrantRuntime.dispose();
    cloudGrantIpc.dispose();
    cloudTicketIpc.dispose();
    unsubscribeCloudSessionState();
    cloudSessionIpc.dispose();
    cloudRemoteAccessMode.reset();
  });

  app.get(
    "/remote/admin/cloud-relay/status",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Get Cloud Relay transport status (no credentials)",
        operationId: "getCloudRelayTransportStatus",
        response: {
          200: successEnvelope(looseObjectSchema),
          401: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to get Cloud Relay transport status", async (request) => {
      if (!request.authUser) {
        throw forbidden("Desktop authentication is required");
      }
      // Deliberately do not report the Cloud Host room or bearer ticket.
      return success(cloudRelayConnectorService.getSnapshot());
    }),
  );

  app.post(
    "/remote/admin/pairing/challenges",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Create a one-time mobile pairing challenge",
        operationId: "createRemotePairingChallenge",
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          401: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to create remote pairing challenge", async (request) => {
      const user = request.authUser;
      if (!user) {
        throw forbidden("Desktop authentication is required");
      }
      assertDirectRemoteAccessAllowed();

      const tailscale = await tailscaleRemoteAccessService.getSnapshot({
        verifyHealth: true,
      });
      // Cloud login may complete during the asynchronous health check.
      assertDirectRemoteAccessAllowed();
      const directHostUrl =
        tailscale.runtime.state === "ready" && tailscale.runtime.accessUrl
          ? tailscale.runtime.accessUrl
          : null;

      if (!directHostUrl) {
        throw badRequest(
          "Tailscale Direct remote access must be ready before pairing a mobile device",
        );
      }

      try {
        return success(
          remoteAccessPairingService.createChallenge({
            userId: user.id,
            hostUrl: directHostUrl,
          }),
          "Pairing challenge created",
        );
      } catch (error) {
        return mapPairingError(error);
      }
    }),
  );

  app.get<{ Params: { challengeId: string } }>(
    "/remote/admin/pairing/challenges/:challengeId",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Get a pairing challenge for desktop confirmation",
        operationId: "getRemotePairingChallenge",
        params: {
          type: "object",
          required: ["challengeId"],
          properties: { challengeId: { type: "string", minLength: 1 } },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to get remote pairing challenge", async (request) => {
      const user = request.authUser;
      if (!user) {
        throw forbidden("Desktop authentication is required");
      }
      try {
        return success(
          remoteAccessPairingService.getChallengeForUser(
            request.params.challengeId,
            user.id,
          ),
        );
      } catch (error) {
        return mapPairingError(error);
      }
    }),
  );

  app.post<{
    Params: { claimId: string };
    Body: { scopes?: string[] };
  }>(
    "/remote/admin/pairing/claims/:claimId/approve",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Approve a claimed mobile device",
        operationId: "approveRemotePairingClaim",
        params: {
          type: "object",
          required: ["claimId"],
          properties: { claimId: { type: "string", minLength: 1 } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            scopes: {
              type: "array",
              uniqueItems: true,
              items: { type: "string", enum: [...REMOTE_DEVICE_SCOPES] },
            },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to approve remote pairing claim", async (request) => {
      const user = request.authUser;
      if (!user) {
        throw forbidden("Desktop authentication is required");
      }
      assertDirectRemoteAccessAllowed();
      try {
        return success(
          remoteAccessPairingService.approve({
            claimId: request.params.claimId,
            userId: user.id,
            scopes: request.body.scopes,
          }),
          "Remote device approved",
        );
      } catch (error) {
        return mapPairingError(error);
      }
    }),
  );

  app.post<{ Params: { claimId: string } }>(
    "/remote/admin/pairing/claims/:claimId/reject",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Reject a claimed mobile device",
        operationId: "rejectRemotePairingClaim",
        params: {
          type: "object",
          required: ["claimId"],
          properties: { claimId: { type: "string", minLength: 1 } },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to reject remote pairing claim", async (request) => {
      const user = request.authUser;
      if (!user) {
        throw forbidden("Desktop authentication is required");
      }
      assertDirectRemoteAccessAllowed();
      try {
        return success(
          remoteAccessPairingService.reject({
            claimId: request.params.claimId,
            userId: user.id,
          }),
          "Remote device rejected",
        );
      } catch (error) {
        return mapPairingError(error);
      }
    }),
  );

  app.post<{
    Body: {
      challengeId: string;
      code: string;
      deviceName?: string;
      platform?: string;
      transport?: "direct";
      publicKey?: string;
      requestedScopes?: string[];
    };
  }>(
    "/remote/pairing/claim",
    {
      schema: {
        tags: ["Remote Pairing"],
        summary: "Claim a one-time pairing challenge from mobile",
        operationId: "claimRemotePairingChallenge",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["challengeId", "code"],
          properties: {
            challengeId: { type: "string", minLength: 1 },
            code: { type: "string", minLength: 8, maxLength: 16 },
            deviceName: { type: "string", maxLength: 80 },
            platform: { type: "string", maxLength: 40 },
            transport: {
              type: "string",
              enum: [...REMOTE_PAIRING_TRANSPORTS],
            },
            publicKey: { type: "string", maxLength: 4096 },
            requestedScopes: {
              type: "array",
              uniqueItems: true,
              maxItems: 32,
              // Pairing requests are capability proposals, not grants. Accept
              // future scope names here so newer Mobile clients can pair with
              // an older Host; the service keeps only REMOTE_DEVICE_SCOPES.
              items: { type: "string", minLength: 1, maxLength: 128 },
            },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to claim remote pairing challenge", async (request) => {
      assertDirectRemoteAccessAllowed();
      try {
        return success(
          remoteAccessPairingService.claim(request.body),
          "Pairing challenge claimed",
        );
      } catch (error) {
        return mapPairingError(error);
      }
    }),
  );

  app.post<{
    Params: { claimId: string };
    Body: { pollToken: string };
  }>(
    "/remote/pairing/claims/:claimId/poll",
    {
      schema: {
        tags: ["Remote Pairing"],
        summary: "Poll pairing approval and retrieve the credential once",
        operationId: "pollRemotePairingClaim",
        params: {
          type: "object",
          required: ["claimId"],
          properties: { claimId: { type: "string", minLength: 1 } },
        },
        body: {
          type: "object",
          additionalProperties: false,
          required: ["pollToken"],
          properties: { pollToken: { type: "string", minLength: 20 } },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to poll remote pairing claim", async (request) => {
      // Deny before the one-time credential can be read or consumed.
      assertDirectRemoteAccessAllowed();
      try {
        return success(
          remoteAccessPairingService.poll(
            request.params.claimId,
            request.body.pollToken,
          ),
        );
      } catch (error) {
        return mapPairingError(error);
      }
    }),
  );

  app.get(
    "/remote/v1/workspaces",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "List mobile-safe chat workspaces",
        operationId: "listRemoteDeviceWorkspaces",
        response: {
          200: successEnvelope({
            type: "array",
            items: remoteWorkspaceSchema,
          }),
          401: errorEnvelope,
          403: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to list remote device workspaces", async (request) => {
      const user = request.authUser;
      if (!(request.remoteDevice || request.cloudRemoteCaller) || !user) {
        throw forbidden("A paired remote device credential is required");
      }

      const activeWorkspaces = threadService
        .listChatWorkspaces(user.id)
        .map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          isDefault: workspace.isDefault,
          status: workspace.status,
          createdAt: workspace.createdAt,
          updatedAt: workspace.updatedAt,
        }));
      const archivedWorkspaces = chatWorkspaceRepository
        .list({ userId: user.id, status: "archived" })
        .map((workspace) => ({
          id: workspace.id,
          name: workspace.name,
          isDefault: false,
          status: workspace.status,
          createdAt: workspace.createdAt,
          updatedAt: workspace.updatedAt,
        }));

      return success(
        [...activeWorkspaces, ...archivedWorkspaces].sort((left, right) =>
          right.updatedAt.localeCompare(left.updatedAt),
        ),
      );
    }),
  );

  app.get<{ Params: { threadId: string } }>(
    "/remote/v1/threads/:threadId/workspace",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Get the official Cloud MCP thread workspace projection",
        operationId: "getRemoteThreadWorkspace",
        params: {
          type: "object",
          required: ["threadId"],
          properties: {
            threadId: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          403: errorEnvelope,
          404: errorEnvelope,
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to get remote thread workspace", async (request) => {
      if (!request.authUser) {
        throw forbidden("Desktop authentication is required");
      }
      try {
        const identity = requireCloudRemoteIdentity(request);
        return success(
          remoteThreadWorkspaceService.getState({
            threadId: request.params.threadId,
            userId: request.authUser.id,
            identity,
          }),
        );
      } catch (error) {
        mapRemoteThreadWorkspaceError(error);
      }
    }),
  );

  app.post<{ Params: { threadId: string } }>(
    "/remote/v1/threads/:threadId/end",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Explicitly end an official Cloud MCP remote thread",
        operationId: "endRemoteThreadWorkspace",
        params: {
          type: "object",
          required: ["threadId"],
          properties: {
            threadId: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          403: errorEnvelope,
          404: errorEnvelope,
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to end remote thread workspace", async (request) => {
      if (!request.authUser) {
        throw forbidden("Desktop authentication is required");
      }
      try {
        const identity = requireCloudRemoteIdentity(request);
        // Mark ended first so a racing new call is rejected before we tear
        // down the tasks that already belong to this thread.
        const state = remoteThreadWorkspaceService.end({
          threadId: request.params.threadId,
          userId: request.authUser.id,
          identity,
        });
        const executionThreadId = remoteThreadExecutionKey({
          userId: request.authUser.id,
          threadId: request.params.threadId,
          identity,
        });
        const stoppedInvocations = cancelRemoteToolInvocationsForThread(
          request.authUser.id, executionThreadId,
        );
        const stopOwned = () => stopTerminalSessionsForThread({
          userId: request.authUser!.id,
          threadId: executionThreadId,
        });
        const terminal = await stopOwned();
        await waitForRemoteThreadInvocations(request.authUser.id, executionThreadId);
        // An invocation already starting a PTY when end arrived may register it
        // after the first sweep. Drain before a final sweep, not before aborting.
        const lateTerminal = await stopOwned();
        if (terminal.stopped !== terminal.requested || lateTerminal.stopped !== lateTerminal.requested) {
          throw new RemoteThreadWorkspaceError("thread_cleanup_incomplete", "Remote terminal cleanup was not confirmed");
        }
        return success({
          ...state,
          stoppedInvocations,
          stoppedTerminalSessions: terminal.stopped + lateTerminal.stopped,
        });
      } catch (error) {
        mapRemoteThreadWorkspaceError(error);
      }
    }),
  );

  app.get(
    "/remote/v1/tools",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "List mobile-safe remote Agent tools",
        operationId: "listRemoteDeviceTools",
        response: {
          200: successEnvelope({
            type: "array",
            items: looseObjectSchema,
          }),
          401: errorEnvelope,
          403: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to list remote device tools", async (request) => {
      if (!(request.remoteDevice || request.cloudRemoteCaller) || !request.authUser) {
        throw forbidden("A paired remote device credential is required");
      }
      return success(await listRemoteToolManifests());
    }),
  );

  app.post<{
    Body: { toolId: string; args?: Record<string, unknown> };
  }>(
    "/remote/v1/tool-invocations/stream",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Execute one mobile remote tool invocation with SSE",
        operationId: "streamRemoteDeviceToolInvocation",
        body: {
          type: "object",
          required: ["toolId"],
          additionalProperties: false,
          properties: {
            toolId: { type: "string", minLength: 1, maxLength: 512 },
            args: { type: "object", additionalProperties: true },
          },
        },
        response: {
          400: errorEnvelope,
          401: errorEnvelope,
          403: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to stream remote device tool invocation", async (request, reply) => {
      const user = request.authUser;
      if (!(request.remoteDevice || request.cloudRemoteCaller) || !user) {
        throw forbidden("A paired remote device credential is required");
      }

      await assertRemoteToolAvailable(request.body.toolId);

      const routeAbortController = new AbortController();
      const abortOnDisconnect = () => routeAbortController.abort();
      reply.raw.once("close", abortOnDisconnect);

      reply
        .header("Content-Type", "text/event-stream")
        .header("Cache-Control", "no-cache, no-transform")
        .header("Connection", "keep-alive");

      const stream = Readable.from(
        (async function* () {
          const queue: string[] = [];
          let resolvePending: (() => void) | null = null;
          let finished = false;

          const wake = () => {
            resolvePending?.();
            resolvePending = null;
          };

          const runner = executeRemoteToolInvocation({
            toolId: request.body.toolId,
            args: request.body.args,
            userId: user.id,
            signal: routeAbortController.signal,
            onEvent(event) {
              queue.push(toRemoteToolSseChunk(event));
              wake();
            },
          })
            .then((invocation) => {
              queue.push(
                toRemoteToolSseChunk({
                  type: "tool:complete",
                  invocation,
                }),
              );
            })
            .catch(() => {
              queue.push(
                toRemoteToolSseChunk({
                  type: "tool:error",
                  code: "REMOTE_TOOL_REQUEST_FAILED",
                  message: "Remote tool request failed before a final invocation result was available.",
                }),
              );
            })
            .finally(() => {
              finished = true;
              reply.raw.off("close", abortOnDisconnect);
              wake();
            });

          while (!finished || queue.length > 0) {
            while (queue.length > 0) {
              yield queue.shift()!;
            }
            if (!finished) {
              await new Promise<void>((resolve) => {
                resolvePending = resolve;
              });
            }
          }

          await runner;
        })(),
      );

      return reply.send(stream);
    }),
  );

  app.post<{
    Params: { invocationId: string };
    Body: {
      decision: "approved" | "rejected";
      toolId: string;
      args?: Record<string, unknown>;
    };
  }>(
    "/remote/v1/tool-invocations/:invocationId/approval",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Resolve one mobile remote tool approval",
        operationId: "resolveRemoteDeviceToolApproval",
        params: {
          type: "object",
          required: ["invocationId"],
          properties: {
            invocationId: { type: "string", minLength: 1 },
          },
        },
        body: {
          type: "object",
          required: ["decision", "toolId"],
          additionalProperties: false,
          properties: {
            decision: { type: "string", enum: ["approved", "rejected"] },
            toolId: { type: "string", minLength: 1, maxLength: 512 },
            args: { type: "object", additionalProperties: true },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          401: errorEnvelope,
          403: errorEnvelope,
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to resolve remote device tool approval", async (request) => {
      const user = request.authUser;
      if (!(request.remoteDevice || request.cloudRemoteCaller) || !user) {
        throw forbidden("A paired remote device credential is required");
      }
      try {
        const threadContext = request.cloudRemoteCaller
          ? readCloudRemoteThreadContext(request)
          : null;
        return success(
          await resolveRemoteToolApproval({
            invocationId: request.params.invocationId,
            decision: request.body.decision,
            toolId: request.body.toolId,
            args: request.body.args,
            userId: user.id,
            ...(threadContext ? { threadContext } : {}),
          }),
        );
      } catch (error) {
        mapRemoteThreadWorkspaceError(error);
      }
    }),
  );

  app.post<{ Params: { invocationId: string } }>(
    "/remote/v1/tool-invocations/:invocationId/cancel",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Cancel one mobile remote tool invocation",
        operationId: "cancelRemoteDeviceToolInvocation",
        params: {
          type: "object",
          required: ["invocationId"],
          properties: {
            invocationId: { type: "string", minLength: 1 },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          401: errorEnvelope,
          403: errorEnvelope,
          404: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to cancel remote device tool invocation", async (request) => {
      if (!(request.remoteDevice || request.cloudRemoteCaller) || !request.authUser) {
        throw forbidden("A paired remote device credential is required");
      }
      try {
        const context = request.cloudRemoteCaller ? readCloudRemoteThreadContext(request) : null;
        return success(context
          ? cancelRemoteToolInvocation(request.params.invocationId, request.authUser.id, context)
          : cancelRemoteToolInvocation(request.params.invocationId, request.authUser.id));
      } catch (error) {
        mapRemoteThreadWorkspaceError(error);
      }
    }),
  );

  app.post<{
    Body: {
      installationId: string;
      sourceScope: string[];
    };
  }>(
    "/remote/v1/push/binding-descriptor",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Create a one-time Host Push binding descriptor",
        operationId: "createRemotePushBindingDescriptor",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["installationId", "sourceScope"],
          properties: {
            installationId: { type: "string", minLength: 1, maxLength: 160 },
            sourceScope: {
              type: "array",
              minItems: 1,
              maxItems: 64,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 200 },
            },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          401: errorEnvelope,
          403: errorEnvelope,
          500: errorEnvelope,
          503: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to create Push binding descriptor", async (request) => {
      const user = request.authUser;
      if (!request.remoteDevice || !user) {
        throw forbidden("A paired remote device credential is required");
      }

      const sourceScope = resolveOwnedPushSourceScope(
        request.body.sourceScope,
        user.id,
      );

      try {
        return success({
          brokerBaseUrl: getConfiguredPushBrokerBaseUrl(),
          descriptor: hostNotificationIdentityService.createBindingDescriptor({
            installationId: request.body.installationId,
            originRemoteDeviceId: request.remoteDevice.id,
            ownerUserId: user.id,
            sourceScope,
          }),
        });
      } catch (error) {
        mapPushBindingError(error);
      }
    }),
  );

  app.post<{
    Body: {
      bindingNonce: string;
      installationId: string;
      deliveryToken: string;
      sourceScope: string[];
    };
  }>(
    "/remote/v1/push/bindings/accept",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Accept a Broker-issued Push delivery capability",
        operationId: "acceptRemotePushBinding",
        body: {
          type: "object",
          additionalProperties: false,
          required: [
            "bindingNonce",
            "installationId",
            "deliveryToken",
            "sourceScope",
          ],
          properties: {
            bindingNonce: { type: "string", minLength: 1, maxLength: 160 },
            installationId: { type: "string", minLength: 1, maxLength: 160 },
            deliveryToken: { type: "string", minLength: 32, maxLength: 512 },
            sourceScope: {
              type: "array",
              minItems: 1,
              maxItems: 64,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 200 },
            },
          },
        },
        response: {
          200: successEnvelope(looseObjectSchema),
          400: errorEnvelope,
          401: errorEnvelope,
          403: errorEnvelope,
          500: errorEnvelope,
          503: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to accept Push binding", async (request) => {
      const user = request.authUser;
      if (!request.remoteDevice || !user) {
        throw forbidden("A paired remote device credential is required");
      }

      const sourceScope = resolveOwnedPushSourceScope(
        request.body.sourceScope,
        user.id,
      );

      try {
        const binding = hostNotificationIdentityService.acceptApprovedBinding({
          bindingNonce: request.body.bindingNonce,
          installationId: request.body.installationId,
          originRemoteDeviceId: request.remoteDevice.id,
          ownerUserId: user.id,
          deliveryToken: request.body.deliveryToken,
          sourceScope,
        });

        return success({
          installationId: binding.installationId,
          sourceScope: binding.sourceScope,
          status: binding.status,
        });
      } catch (error) {
        mapPushBindingError(error);
      }
    }),
  );

  app.get(
    "/remote/v1/manifest",
    {
      schema: {
        tags: ["Remote Access"],
        summary: "Get the scoped remote-device protocol manifest",
        operationId: "getRemoteDeviceManifest",
        response: {
          200: successEnvelope(looseObjectSchema),
          401: errorEnvelope,
          403: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to get remote device manifest", async (request) => {
      const paired = request.remoteDevice;
      const cloud = request.cloudRemoteCaller;
      if (!paired && !cloud) {
        throw forbidden("Authenticated Remote V1 device required");
      }

      return success({
        protocolVersion: 1,
        device: paired ? {
          id: paired.id, name: paired.name,
          platform: paired.platform, scopes: paired.permissions,
        } : {
          id: cloud!.mobileDeviceId, name: "Mira Cloud Mobile",
          platform: "cloud", scopes: cloud!.scopes,
        },
        routes: {
          workspaces: ["GET /remote/v1/workspaces"],
          threads: [
            "GET /threads",
            "GET /threads/:id",
            "POST /threads",
            "DELETE /threads/:id",
          ],
          ...(cloud
            ? {
                threadWorkspace: [
                  "GET /remote/v1/threads/:threadId/workspace",
                  "POST /remote/v1/threads/:threadId/end",
                ],
              }
            : {}),
          messages: ["GET /threads/:id/messages", "POST /proxy/chat/default"],
          agent: [
            "GET /agent/runs/:runId",
            "GET /agent/runs/:runId/events",
            "POST /agent/runs/:runId/recover",
            "POST /agent/runs/:runId/approve",
            "POST /agent/runs/:runId/reject",
            "POST /agent/runs/:runId/cancel",
          ],
          tools: [
            "GET /remote/v1/tools",
            "POST /remote/v1/tool-invocations/stream",
            "POST /remote/v1/tool-invocations/:invocationId/approval",
            "POST /remote/v1/tool-invocations/:invocationId/cancel",
          ],
          // Standard MCP tool outlet. Remote V1 remains the identity,
          // Thread/Agent, approval and Artifact surface while both tool paths
          // share the same underlying eligibility projection.
          mcp: ["POST /mcp"],
          artifacts: ["GET /threads/:id/media/:mediaId/content"],
          // Push binding still requires a locally paired Remote Device.
          // Cloud Mobile must not discover unsupported bootstrap routes.
          push: paired ? [
            "POST /remote/v1/push/binding-descriptor",
            "POST /remote/v1/push/bindings/accept",
          ] : [],
        },
        reconnect: {
          mode: "canonical-state-replay",
          eventCursor: false,
        },
        serverTime: new Date().toISOString(),
      });
    }),
  );
};

export default remoteAccessRoute;
