import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { sendRouteError } from "@/utils/route-errors.js";

const authMocks = vi.hoisted(() => ({
  authenticateUser: vi.fn(),
  changeUserPassword: vi.fn(),
  createLocalLoginAccessToken: vi.fn(),
  verifyLocalBrowserProfileToken: vi.fn(),
  requireAuth: vi.fn(async (request: { authUser?: unknown }) => {
    request.authUser = { id: 7, username: "alice", role: "user" };
  }),
}));

vi.mock("@/db/auth.db.js", () => authMocks);

import accountRoute from "./account.js";
import loginRoute from "./login.js";
import meRoute from "./me.js";

const createApp = async (...plugins: Array<(app: never) => Promise<void>>) => {
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  for (const plugin of plugins) {
    await app.register(plugin as never);
  }
  return app;
};

describe("authentication routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.createLocalLoginAccessToken.mockReturnValue("signed-token");
  });

  it("issues a token only for valid non-blank credentials", async () => {
    authMocks.authenticateUser.mockReturnValue({
      id: 7,
      username: "alice",
      role: "user",
    });
    const app = await createApp(loginRoute);

    const response = await app.inject({
      method: "POST",
      url: "/login",
      payload: { username: "alice", password: "secret" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data).toMatchObject({
      tokenType: "Bearer",
      token: "signed-token",
      expiresIn: "24h",
      user: { id: 7, username: "alice", role: "user" },
    });
    expect(authMocks.authenticateUser).toHaveBeenCalledWith("alice", "secret");
    expect(authMocks.createLocalLoginAccessToken).toHaveBeenCalledOnce();

    const blank = await app.inject({
      method: "POST",
      url: "/login",
      payload: { username: "   ", password: "secret" },
    });
    expect(blank.statusCode).toBe(400);
    expect(authMocks.authenticateUser).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("returns 401 for rejected credentials without issuing a token", async () => {
    authMocks.authenticateUser.mockReturnValue(null);
    const app = await createApp(loginRoute);
    const response = await app.inject({
      method: "POST",
      url: "/login",
      payload: { username: "alice", password: "wrong" },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ success: false, code: "UNAUTHORIZED" });
    expect(authMocks.createLocalLoginAccessToken).not.toHaveBeenCalled();
    await app.close();
  });

  it("changes only the authenticated user's password and preserves failure reasons", async () => {
    authMocks.changeUserPassword.mockReturnValue({
      ok: true,
      user: { id: 7, username: "alice", role: "user" },
    });
    const app = await createApp(accountRoute, meRoute);

    const me = await app.inject({ method: "GET", url: "/me" });
    expect(me.statusCode).toBe(200);
    expect(me.json().data.user).toEqual({ id: 7, username: "alice", role: "user" });

    const changed = await app.inject({
      method: "POST",
      url: "/account/change-password",
      payload: { currentPassword: "old-pass", newPassword: "new-pass" },
    });
    expect(changed.statusCode).toBe(200);
    expect(authMocks.changeUserPassword).toHaveBeenCalledWith(7, "old-pass", "new-pass");

    const same = await app.inject({
      method: "POST",
      url: "/account/change-password",
      payload: { currentPassword: "same-pass", newPassword: "same-pass" },
    });
    expect(same.statusCode).toBe(400);

    authMocks.changeUserPassword.mockReturnValue({
      ok: false,
      reason: "INVALID_CURRENT_PASSWORD",
    });
    const rejected = await app.inject({
      method: "POST",
      url: "/account/change-password",
      payload: { currentPassword: "wrong", newPassword: "new-pass" },
    });
    expect(rejected.statusCode).toBe(401);
    await app.close();
  });
});

describe("browser profile identity route", () => {
  it("requires a verified local-login bearer and returns only its opaque profile identity", async () => {
    const app = await createApp(accountRoute);
    const id = "12e45678-1234-4123-8123-123456789abc";
    authMocks.verifyLocalBrowserProfileToken.mockImplementation((token) => token === "local-token" ? id : null);
    expect((await app.inject({url: "/account/browser-profile"})).statusCode).toBe(401);
    expect((await app.inject({url: "/account/browser-profile", headers: {authorization: "Bearer remote-token"}})).statusCode).toBe(401);
    const result = await app.inject({url: "/account/browser-profile", headers: {authorization: "Bearer local-token"}});
    expect(result.statusCode).toBe(200);
    expect(result.json().data).toEqual({profileId: id});
    await app.close();
  });
});
