/**
 * 认证模块
 */
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import jwt from "jsonwebtoken";
import { getSqlite, userRepository } from "@/db";
import { applySqliteConnectionPragmas } from "@/db/init-utils";
import { errorResponse, ErrorCodes } from "@/utils/index.js";
import { forbidden } from "@/utils/route-errors.js";
import CONFIG from "@/config/index.js";
import {
  CLOUD_INTERNAL_REQUEST_HEADER,
  claimCloudRemoteUser,
} from "@/services/cloud-local-request-authority.service.js";
import {
  getRequiredRemoteScope,
  isRemoteDeviceToken,
  remoteDeviceHasScope,
  verifyRemoteDeviceToken,
} from "@/services/remote-device-auth.service.js";
import { cloudRemoteAccessMode } from "@/services/cloud-remote-access-mode.service.js";

export type AuthenticatedUser = {
  id: number;
  username: string;
  role: "admin" | "user";
};

type AccessTokenPayload = {
  exp?: number;
  sub: string;
  browserProfileId: string;
  username: string;
  role: "admin" | "user";
};

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
  }
}

const DEV_SEED_USERS: Array<{
  username: string;
  password: string;
  role: "admin" | "user";
}> = [
  { username: "Tomz", password: "123456", role: "admin" },
  { username: "Dang", password: "123456", role: "user" },
];

const PASSWORD_HASH_PREFIX = "scrypt";
const SCRYPT_KEY_LENGTH = 64;
const LEGACY_SHA256_HEX_LENGTH = 64;

const hashLegacyPassword = (password: string) =>
  createHash("sha256").update(password).digest("hex");

const hashPassword = (password: string) => {
  const salt = randomBytes(16).toString("hex");
  const derivedKey = scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString("hex");
  return `${PASSWORD_HASH_PREFIX}$${salt}$${derivedKey}`;
};

const isLegacySha256Hash = (value: string) =>
  /^[a-f0-9]{64}$/i.test(value) && value.length === LEGACY_SHA256_HEX_LENGTH;

const isSameHash = (leftHex: string, rightHex: string) => {
  const left = Buffer.from(leftHex, "hex");
  const right = Buffer.from(rightHex, "hex");

  if (left.length !== right.length) {
    return false;
  }

  return timingSafeEqual(left, right);
};

const verifyPassword = (storedHash: string, password: string) => {
  if (storedHash.startsWith(`${PASSWORD_HASH_PREFIX}$`)) {
    const [, salt, derivedKeyHex] = storedHash.split("$");

    if (!salt || !derivedKeyHex) {
      return false;
    }

    const nextDerivedKeyHex = scryptSync(
      password,
      salt,
      SCRYPT_KEY_LENGTH,
    ).toString("hex");
    return isSameHash(derivedKeyHex, nextDerivedKeyHex);
  }

  if (isLegacySha256Hash(storedHash)) {
    return isSameHash(storedHash, hashLegacyPassword(password));
  }

  return false;
};

const maybeUpgradeLegacyPasswordHash = (
  userId: number,
  storedHash: string,
  password: string,
) => {
  if (!isLegacySha256Hash(storedHash)) {
    return;
  }

  userRepository.update(userId, {
    passwordHash: hashPassword(password),
  });
};

const hasUsers = () => {
  const sqlite = getSqlite();
  const row = sqlite.prepare("SELECT COUNT(1) AS count FROM users").get() as
    | { count: number }
    | undefined;
  return (row?.count ?? 0) > 0;
};

const getBootstrapUsers = () => {
  const configuredAdminUsername = process.env.SEED_ADMIN_USERNAME?.trim();
  const configuredAdminPassword = process.env.SEED_ADMIN_PASSWORD?.trim();
  const configuredUserUsername = process.env.SEED_USER_USERNAME?.trim();
  const configuredUserPassword = process.env.SEED_USER_PASSWORD?.trim();
  const allowDefaultBootstrapUsers =
    process.env.UI_CHAT_ALLOW_DEFAULT_BOOTSTRAP === "1";

  if (configuredAdminUsername && configuredAdminPassword) {
    const bootstrapUsers: Array<{
      username: string;
      password: string;
      role: "admin" | "user";
    }> = [
      {
        username: configuredAdminUsername,
        password: configuredAdminPassword,
        role: "admin",
      },
    ];

    if (configuredUserUsername && configuredUserPassword) {
      bootstrapUsers.push({
        username: configuredUserUsername,
        password: configuredUserPassword,
        role: "user",
      });
    }

    return bootstrapUsers;
  }

  if (allowDefaultBootstrapUsers) {
    console.warn(
      "[Auth] Using packaged desktop bootstrap users because UI_CHAT_ALLOW_DEFAULT_BOOTSTRAP=1.",
    );
    return DEV_SEED_USERS;
  }

  if (process.env.NODE_ENV !== "production") {
    console.warn(
      "[Auth] Using development bootstrap users. Set SEED_ADMIN_USERNAME/SEED_ADMIN_PASSWORD to override.",
    );
    return DEV_SEED_USERS;
  }

  console.warn(
    "[Auth] Users table is empty and no bootstrap credentials were configured. Login will remain unavailable until a user is created.",
  );
  return [];
};

export const initializeAuthDatabase = (): void => {
  try {
    const sqlite = getSqlite();
    applySqliteConnectionPragmas(sqlite);

    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);

    sqlite.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)
    `);

    // A browser profile belongs to an account instance, not a recyclable
    // numeric user ID. A rebuilt database creates a new opaque identity.
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS browser_profile_identities (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        profile_id TEXT NOT NULL UNIQUE
      )
    `);

    if (!hasUsers()) {
      for (const seed of getBootstrapUsers()) {
        userRepository.create({
          username: seed.username,
          passwordHash: hashPassword(seed.password),
          role: seed.role,
          isActive: true,
        });
      }
    }

    console.log("✅ Auth database initialized");
  } catch (err) {
    console.error("❌ Failed to initialize auth database:", err);
    throw err;
  }
};

export const authenticateUser = (
  username: string,
  password: string,
): AuthenticatedUser | null => {
  const user = userRepository.findActiveByUsername(username);

  if (!user) {
    return null;
  }

  if (!verifyPassword(user.passwordHash, password)) {
    return null;
  }

  maybeUpgradeLegacyPasswordHash(user.id, user.passwordHash, password);

  return {
    id: user.id,
    username: user.username,
    role: user.role,
  };
};

export type ChangePasswordResult =
  | { ok: true; user: AuthenticatedUser }
  | {
      ok: false;
      reason:
        | "USER_NOT_FOUND"
        | "INVALID_CURRENT_PASSWORD"
        | "PASSWORD_UNCHANGED";
    };

export const changeUserPassword = (
  userId: number,
  currentPassword: string,
  nextPassword: string,
): ChangePasswordResult => {
  const user = userRepository.findById(userId);

  if (!user || !user.isActive) {
    return { ok: false, reason: "USER_NOT_FOUND" };
  }

  if (!verifyPassword(user.passwordHash, currentPassword)) {
    return { ok: false, reason: "INVALID_CURRENT_PASSWORD" };
  }

  if (verifyPassword(user.passwordHash, nextPassword)) {
    return { ok: false, reason: "PASSWORD_UNCHANGED" };
  }

  const nextPasswordHash = hashPassword(nextPassword);

  userRepository.update(user.id, {
    passwordHash: nextPasswordHash,
  });

  return {
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
    },
  };
};

let hasWarnedAboutJwtFallback = false;

const getJwtSecret = () => {
  const jwtSecret = process.env.JWT_SECRET?.trim();

  if (jwtSecret) {
    return jwtSecret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be set in production");
  }

  if (!hasWarnedAboutJwtFallback) {
    hasWarnedAboutJwtFallback = true;
    console.warn(
      "[Auth] JWT_SECRET is not set. Falling back to a development-only secret.",
    );
  }

  return "uichat-rag-test-dev-secret";
};

// Only password-authenticated local login issues browser-profile authority.
export function createLocalLoginAccessToken(user: AuthenticatedUser): string {
  const sqlite = getSqlite();
  sqlite.prepare("INSERT INTO browser_profile_identities (user_id, profile_id) VALUES (?, ?) ON CONFLICT(user_id) DO NOTHING")
    .run(user.id, randomUUID());
  const identity = sqlite.prepare("SELECT profile_id FROM browser_profile_identities WHERE user_id = ?")
    .get(user.id) as { profile_id: string };
  return jwt.sign(
    { sub: String(user.id), username: user.username, role: user.role, browserProfileId: identity.profile_id },
    getJwtSecret(),
    { expiresIn: CONFIG.JWT_EXPIRES_IN },
  );
}

// Old extension JWTs share the signing key but lack a local login binding.
// Check the active account instance for every local bearer, including shared APIs.
function verifyLocalSession(token: string): AccessTokenPayload | null {
  let decoded: AccessTokenPayload;
  try {
    decoded = jwt.verify(token, getJwtSecret()) as AccessTokenPayload;
  } catch {
    return null;
  }
  const id = Number(decoded.sub);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof decoded.browserProfileId !== "string") return null;
  const row = getSqlite().prepare(`
    SELECT 1 FROM browser_profile_identities p
    JOIN users u ON u.id = p.user_id
    WHERE u.id = ? AND u.is_active = 1 AND u.username = ? AND p.profile_id = ?
  `).get(id, decoded.username, decoded.browserProfileId);
  return row ? decoded : null;
}

// Hand the scheduler an expiring proof, never the bearer. Its host rechecks
// the active account and profile binding on every admission and commit.
export function verifyScheduleLogin(token: string) {
  const session = verifyLocalSession(token);
  if (!session || !Number.isSafeInteger(session.exp)) return;
  const expiresAt = session.exp! * 1000;
  return {
    owner: Number(session.sub),
    profileId: session.browserProfileId,
    expiresAt,
    isCurrent: () => Date.now() < expiresAt,
  };
}

export function verifyLocalAccountIdentity(token: string) {
  const session = verifyLocalSession(token);
  if (!session || !Number.isSafeInteger(session.exp)) return null;
  return { id: Number(session.sub), profileId: session.browserProfileId, expiresAt: session.exp! * 1000 };
}

export function verifyLocalBrowserProfileToken(token: string): string | null {
  return verifyLocalSession(token)?.browserProfileId ?? null;
}

export const verifyAccessToken = (token: string): AuthenticatedUser | null => {
  const session = verifyLocalSession(token);
  return session ? { id: Number(session.sub), username: session.username, role: session.role } : null;
};

export const getAuthUserFromRequest = (
  request: FastifyRequest,
): AuthenticatedUser | null => {
  if (request.authUser) {
    return request.authUser;
  }

  // Native Cloud Gateway carries a one-shot local capability, never a JWT.
  // A malformed supplied header cannot fall back to normal user auth.
  if (request.headers[CLOUD_INTERNAL_REQUEST_HEADER] !== undefined) {
    const cloudUser = claimCloudRemoteUser(request);
    if (!cloudUser) throw forbidden("Invalid internal Cloud request authority");
    return cloudUser;
  }

  const authHeader = request.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }

  const token = authHeader.slice(7);
  const jwtUser = verifyAccessToken(token);
  if (jwtUser) {
    return jwtUser;
  }

  // DSK-018: a paired Direct device credential is admitted only while the
  // native Cloud lifecycle confirms a signed-out Desktop. This single gate
  // covers every Direct business route, cached UI, and deep link; local JWT and
  // official Cloud one-shot capabilities are unaffected.
  if (isRemoteDeviceToken(token) &&
      !cloudRemoteAccessMode.isDirectRemoteAccessAllowed()) {
    throw forbidden(
      "Tailscale Direct remote access is unavailable while this Desktop is signed in to Mira Cloud",
    );
  }

  const remote = verifyRemoteDeviceToken(token);
  if (!remote) {
    return null;
  }

  const requiredScope = getRequiredRemoteScope(request.method, request.url);
  if (!requiredScope || !remoteDeviceHasScope(remote.device, requiredScope)) {
    throw forbidden(
      "Remote device is not permitted to access this Mira route",
    );
  }

  request.remoteDevice = remote.device;
  return remote.user;
};

export const requireAuth: preHandlerAsyncHookHandler = async (
  request: FastifyRequest,
  reply: FastifyReply,
) => {
  const user = getAuthUserFromRequest(request);

  if (!user) {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply
        .code(401)
        .send(errorResponse("Missing auth token", ErrorCodes.UNAUTHORIZED));
    }

    return reply
      .code(401)
      .send(errorResponse("Invalid auth token", ErrorCodes.UNAUTHORIZED));
  }

  request.authUser = user;
};
