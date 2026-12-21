import jwt from "jsonwebtoken";
import type { AuthenticatedUser } from "@/db/auth.db.js";

// Reproduce the retired issuer's signed claims without granting a local browser identity.
export function legacyExtensionToken(user: AuthenticatedUser): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("Set an isolated JWT_SECRET for this test");
  return jwt.sign({ sub: String(user.id), username: user.username, role: user.role }, secret, { expiresIn: "24h" });
}
