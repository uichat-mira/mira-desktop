import { legacyExtensionToken } from "@/test-support/legacy-extension-token.js";
import Fastify from "fastify";
import accountRoute from "@/routes/account.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { browserSettingsRepository } from "@/db/repositories/browser-settings.repository.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getSqlite, resetDatabaseClients, userRepository } from "@/db/index.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import {
  authenticateUser,
  changeUserPassword,
  createLocalLoginAccessToken,
  verifyLocalBrowserProfileToken,
  verifyLocalAccountIdentity,
  initializeAuthDatabase,
  verifyAccessToken,
} from "./auth.db.js";

const dbPath = createTimestampedTestArtifactPath("db", "p0-auth", ".sqlite");
const originalDatabaseUrl = process.env.DATABASE_URL;
const originalAdminUsername = process.env.SEED_ADMIN_USERNAME;
const originalAdminPassword = process.env.SEED_ADMIN_PASSWORD;

describe("authentication database", () => {
  beforeAll(() => {
    vi.stubEnv("JWT_SECRET", crypto.randomUUID());
    process.env.DATABASE_URL = `file:${dbPath}`;
    process.env.SEED_ADMIN_USERNAME = "p0-admin";
    process.env.SEED_ADMIN_PASSWORD = "initial-secret";
    resetDatabaseClients();
    initializeAuthDatabase();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    resetDatabaseClients();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalAdminUsername === undefined) delete process.env.SEED_ADMIN_USERNAME;
    else process.env.SEED_ADMIN_USERNAME = originalAdminUsername;
    if (originalAdminPassword === undefined) delete process.env.SEED_ADMIN_PASSWORD;
    else process.env.SEED_ADMIN_PASSWORD = originalAdminPassword;
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  it("authenticates only active users with the correct password", () => {
    expect(authenticateUser("p0-admin", "initial-secret")).toMatchObject({
      username: "p0-admin",
      role: "admin",
    });
    expect(authenticateUser("p0-admin", "wrong-secret")).toBeNull();
    expect(authenticateUser("missing", "initial-secret")).toBeNull();

    const user = userRepository.findActiveByUsername("p0-admin");
    userRepository.update(user!.id, { isActive: false });
    expect(authenticateUser("p0-admin", "initial-secret")).toBeNull();
    userRepository.update(user!.id, { isActive: true });
  });

  it("changes passwords without accepting the old, wrong, or unchanged value", () => {
    const user = userRepository.findActiveByUsername("p0-admin")!;
    expect(changeUserPassword(user.id, "wrong-secret", "next-secret")).toEqual({
      ok: false,
      reason: "INVALID_CURRENT_PASSWORD",
    });
    expect(changeUserPassword(user.id, "initial-secret", "initial-secret")).toEqual({
      ok: false,
      reason: "PASSWORD_UNCHANGED",
    });
    expect(changeUserPassword(user.id, "initial-secret", "next-secret")).toMatchObject({
      ok: true,
      user: { id: user.id, username: "p0-admin" },
    });
    expect(authenticateUser("p0-admin", "initial-secret")).toBeNull();
    expect(authenticateUser("p0-admin", "next-secret")).toBeTruthy();
  });

  it("upgrades a valid legacy SHA-256 password hash after login", () => {
    const legacyHash = createHash("sha256").update("legacy-secret").digest("hex");
    const legacy = userRepository.create({
      username: "legacy-user",
      passwordHash: legacyHash,
      role: "user",
      isActive: true,
    });
    expect(authenticateUser("legacy-user", "legacy-secret")).toMatchObject({ id: legacy.id });
    const stored = getSqlite()
      .prepare("SELECT password_hash AS passwordHash FROM users WHERE id = ?")
      .get(legacy.id) as { passwordHash: string };
    expect(stored.passwordHash).toMatch(/^scrypt\$/);
    expect(stored.passwordHash).not.toBe(legacyHash);
  });

  it("round-trips signed access tokens and rejects tampering", () => {
    const user = authenticateUser("p0-admin", "next-secret")!;
    const token = createLocalLoginAccessToken(user);
    expect(verifyAccessToken(legacyExtensionToken(user))).toBeNull();
    expect(verifyAccessToken(token)).toEqual(user);
    expect(verifyAccessToken(`${token}tampered`)).toBeNull();
  });
  it("verifies only local account instances for the native Mira ID owner", async () => {
    const user = authenticateUser("p0-admin", "next-secret")!;
    const token = createLocalLoginAccessToken(user);
    const app = Fastify();
    app.setErrorHandler(sendRouteError);
    await app.register(accountRoute);
    try {
      const read = (bearer: string) => app.inject({
        method: "GET", url: "/account/local-identity",
        headers: { authorization: "Bearer " + bearer },
      });
      const reply = await read(token);
      expect(reply.statusCode).toBe(200);
      expect(reply.json().data).toEqual({
        id: user.id, profileId: verifyLocalBrowserProfileToken(token), expiresAt: expect.any(Number),
      });
      expect(reply.json().data.expiresAt).toBeGreaterThan(Date.now());
      for (const invalid of [legacyExtensionToken(user), token + "tampered", "mira_device_test", "mcs_v1.other.session"]) {
        expect((await read(invalid)).statusCode).toBe(401);
      }
    } finally { await app.close(); }
  });

  it("persists browser proxy per local account and rejects unverified or malformed changes", async () => {
    const user = authenticateUser("p0-admin", "next-secret")!;
    const other = authenticateUser("legacy-user", "legacy-secret")!;
    const token = createLocalLoginAccessToken(user);
    const otherToken = createLocalLoginAccessToken(other);
    const id = verifyLocalBrowserProfileToken(token)!;
    const otherId = verifyLocalBrowserProfileToken(otherToken)!;
    const app = Fastify();
    app.setErrorHandler(sendRouteError);
    await app.register(accountRoute);
    try {
      const request = (bearer: string, payload?: object) => app.inject({
        method: payload ? "PUT" : "GET", url: "/account/browser-settings",
        headers: { authorization: "Bearer " + bearer }, ...(payload ? {payload} : {}),
      });
      expect((await request(legacyExtensionToken(user))).statusCode).toBe(401);
      expect((await request(token)).json().data).toEqual({profileId:id,proxy:{mode:"system"}});
      const proxy = { mode:"socks5", host:"127.0.0.1", port:1080 };
      expect((await request(token,proxy)).json().data).toEqual({profileId:id,proxy});
      expect((await request(otherToken)).json().data).toEqual({profileId:otherId,proxy:{mode:"system"}});
      expect((await request(token,{mode:"http",host:"x;DIRECT",port:80})).statusCode).toBe(400);
      expect((await request(token,{mode:"http",host:"localhost",port:0})).statusCode).toBe(400);
      resetDatabaseClients();
      expect(browserSettingsRepository.get(id)).toEqual(proxy);
      expect(browserSettingsRepository.get(otherId)).toEqual({mode:"system"});
      expect((await request(token,{mode:"direct"})).json().data.proxy).toEqual({mode:"direct"});
      const policy = (bearer:string, mode?:string)=>app.inject({
        method:mode?"PUT":"GET",url:"/account/browser-policy",headers:{authorization:"Bearer "+bearer},...(mode?{payload:{mode}}:{}),
      });
      expect((await policy(token)).json().data).toEqual({mode:"auto"});
      expect((await policy(token,"confirm")).json().data).toEqual({mode:"confirm"});
      expect((await policy(otherToken)).json().data).toEqual({mode:"auto"});
      expect((await policy(legacyExtensionToken(user),"observe")).statusCode).toBe(401);
      expect((await policy(token,"invalid")).statusCode).toBe(400);
      expect(browserSettingsRepository.getApprovalModeForUser(user.id)).toBe("confirm");
      expect(browserSettingsRepository.get(id)).toEqual({mode:"direct"});
      expect((await request(token,{mode:"system"})).json().data.proxy).toEqual({mode:"system"});
      resetDatabaseClients();
      expect(browserSettingsRepository.getApprovalModeForUser(user.id)).toBe("confirm");
      expect((await policy(token,"observe")).json().data).toEqual({mode:"observe"});
      expect(browserSettingsRepository.getApprovalModeForUser(other.id)).toBe("auto");

    } finally { await app.close(); }
  });
  it("binds browser authority to a stable active account instance, never just a numeric user id", () => {
    const user = authenticateUser("p0-admin", "next-secret")!;
    const token = createLocalLoginAccessToken(user);
    const identity = verifyLocalBrowserProfileToken(token);
    expect(identity).toMatch(/^[0-9a-f-]{36}$/);
    expect(verifyLocalBrowserProfileToken(createLocalLoginAccessToken(user))).toBe(identity);
    expect(verifyLocalBrowserProfileToken(legacyExtensionToken(user))).toBeNull();
    expect(verifyLocalBrowserProfileToken(token + "tampered")).toBeNull();
    userRepository.update(user.id, { isActive: false });
    expect(verifyLocalBrowserProfileToken(token)).toBeNull();
    expect(verifyAccessToken(token)).toBeNull();
    userRepository.update(user.id, { isActive: true });
    getSqlite().prepare("DELETE FROM browser_profile_identities WHERE user_id = ?").run(user.id);
    const newToken = createLocalLoginAccessToken(user);
    expect(verifyLocalBrowserProfileToken(newToken)).not.toBe(identity);
    expect(verifyLocalAccountIdentity(token)).toBeNull();
    expect(verifyLocalAccountIdentity(newToken)?.profileId).toBe(verifyLocalBrowserProfileToken(newToken));
    expect(verifyLocalBrowserProfileToken(token)).toBeNull();
    expect(verifyAccessToken(token)).toBeNull();
  });

});
