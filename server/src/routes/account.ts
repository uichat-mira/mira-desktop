import { FastifyPluginAsync } from "fastify";
import { browserSettingsRepository, isBrowserProxy, isBrowserApprovalMode } from "@/db/repositories/browser-settings.repository.js";
import { changeUserPassword, requireAuth, verifyLocalAccountIdentity, verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { successEnvelope, errorEnvelope, userSchema } from "@/routes/schema-helpers.js";
import {
  success,
  handleValidationError,
  INVALID_REQUEST_PAYLOAD_MESSAGE,
} from "@/utils/index.js";
import {
  badRequest,
  routeHandler,
  unauthorized,
} from "@/utils/route-errors.js";

type ChangePasswordBody = {
  currentPassword: string;
  newPassword: string;
};

const accountRoute: FastifyPluginAsync = async (app) => {
  app.get("/account/local-identity", {
    schema: {
      tags: ["Auth"],
      security: [{ bearerAuth: [] }],
      response: {
        200: successEnvelope({
          type: "object", required: ["id", "profileId", "expiresAt"],
          properties: {
            id: { type: "integer", minimum: 1 },
            profileId: { type: "string", format: "uuid" },
            expiresAt: { type: "integer" },
          },
        }),
        401: errorEnvelope,
      },
    },
  }, routeHandler("Failed to verify local account", async (request) => {
    const auth = request.headers.authorization;
    const identity = !request.remoteDevice && !request.cloudRemoteCaller && auth?.startsWith("Bearer ")
      ? verifyLocalAccountIdentity(auth.slice(7))
      : null;
    if (!identity) throw unauthorized("A current local Mira login is required");
    return success(identity);
  }));

  app.get("/account/browser-profile", {
    schema: {
      tags: ["Auth"],
      summary: "Resolve the authenticated local browser profile identity",
      security: [{ bearerAuth: [] }],
      response: {
        200: successEnvelope({
          type: "object",
          required: ["profileId"],
          properties: { profileId: { type: "string", format: "uuid" } },
        }),
        401: errorEnvelope,
      },
    },
  }, routeHandler("Failed to verify browser profile", async (request) => {
    const header = request.headers.authorization;
    const profileId = header?.startsWith("Bearer ")
      ? verifyLocalBrowserProfileToken(header.slice(7))
      : null;
    if (!profileId) throw unauthorized("Local browser profile requires a fresh Mira login");
    return success({ profileId });
  }));

  const proxySchema = { type: "object", required: ["mode"], properties: {
    mode: { enum: ["system", "direct", "http", "socks5"] },
    host: { type: "string", minLength: 1, maxLength: 253 },
    port: { type: "integer", minimum: 1, maximum: 65535 },
  } };
  const settingsSchema = { type: "object", required: ["profileId", "proxy"],
    properties: { profileId: { type: "string", format: "uuid" }, proxy: proxySchema } };
  const profileFromHeader = (header?: string) => {
    const profileId = header?.startsWith("Bearer ") ? verifyLocalBrowserProfileToken(header.slice(7)) : null;
    if (!profileId) throw unauthorized("Local browser settings require a fresh Mira login");
    return profileId;
  };
  app.get("/account/browser-settings", {
    schema: { tags: ["Auth"], security: [{ bearerAuth: [] }], response: { 200: successEnvelope(settingsSchema), 401: errorEnvelope } },
  }, routeHandler("Failed to read browser settings", async request => {
    const profileId = profileFromHeader(request.headers.authorization);
    return success({ profileId, proxy: browserSettingsRepository.get(profileId) });
  }));
  app.put<{ Body: unknown }>("/account/browser-settings", {
    schema: { tags: ["Auth"], security: [{ bearerAuth: [] }], body: proxySchema,
      response: { 200: successEnvelope(settingsSchema), 400: errorEnvelope, 401: errorEnvelope } },
  }, routeHandler("Failed to save browser settings", async request => {
    const profileId = profileFromHeader(request.headers.authorization);
    if (!isBrowserProxy(request.body)) throw badRequest("Invalid browser proxy");
    return success({ profileId, proxy: browserSettingsRepository.update(profileId, request.body) });
  }));

  const approvalSchema = { type:"object", required:["mode"], additionalProperties:false,
    properties:{mode:{type:"string",enum:["auto","confirm","observe"]}} };
  app.get("/account/browser-policy", {
    schema:{tags:["Auth"],security:[{bearerAuth:[]}],response:{200:successEnvelope(approvalSchema),401:errorEnvelope}},
  },routeHandler("Failed to read browser policy",async request=>{
    const profileId=profileFromHeader(request.headers.authorization);
    return success({mode:browserSettingsRepository.getApprovalMode(profileId)});
  }));
  app.put<{Body:{mode:unknown}}>("/account/browser-policy", {
    schema:{tags:["Auth"],security:[{bearerAuth:[]}],body:approvalSchema,response:{200:successEnvelope(approvalSchema),400:errorEnvelope,401:errorEnvelope}},
  },routeHandler("Failed to save browser policy",async request=>{
    const profileId=profileFromHeader(request.headers.authorization);
    if(!isBrowserApprovalMode(request.body.mode))throw badRequest("Invalid browser approval mode");
    return success({mode:browserSettingsRepository.updateApprovalMode(profileId,request.body.mode)});
  }));

  app.post<{ Body: ChangePasswordBody }>(
    "/account/change-password",
    {
      preHandler: requireAuth,
      attachValidation: true,
      schema: {
        tags: ["Auth"],
        summary: "Change current user password",
        operationId: "changePassword",
        description:
          "Validate the current password and update the authenticated user's password.",
        security: [{ bearerAuth: [] }],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["currentPassword", "newPassword"],
          properties: {
            currentPassword: { type: "string", minLength: 1 },
            newPassword: { type: "string", minLength: 6 },
          },
        },
        response: {
          200: successEnvelope({
            type: "object",
            required: ["user"],
            properties: {
              user: userSchema,
            },
          }),
          400: errorEnvelope,
          401: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to change password", async (request, reply) => {
      const validationResponse = handleValidationError(request, reply);
      if (validationResponse) {
        return validationResponse;
      }

      const authUser = request.authUser;
      const payload = request.body;

      if (!authUser) {
        throw unauthorized("Unauthorized");
      }

      if (
        !payload.currentPassword.trim() ||
        !payload.newPassword.trim() ||
        payload.currentPassword === payload.newPassword
      ) {
        throw badRequest(INVALID_REQUEST_PAYLOAD_MESSAGE);
      }

      const result = changeUserPassword(
        authUser.id,
        payload.currentPassword,
        payload.newPassword,
      );

      if (!result.ok) {
        if (result.reason === "INVALID_CURRENT_PASSWORD") {
          throw unauthorized("Current password is incorrect");
        }

        throw badRequest("New password must be different");
      }

      return success({ user: result.user }, "Password updated successfully");
    }),
  );
};

export default accountRoute;
