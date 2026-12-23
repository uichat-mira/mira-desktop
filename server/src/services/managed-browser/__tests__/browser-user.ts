import { createLocalLoginAccessToken, initializeAuthDatabase, verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { userRepository } from "@/db/repositories/index.js";
import { browserSettingsRepository } from "@/db/repositories/browser-settings.repository.js";

export function createConfirmingBrowserUser() {
  initializeAuthDatabase();
  const user = userRepository.create({
    username: "browser-confirm-" + crypto.randomUUID(),
    passwordHash: "fixture",
    role: "user",
    isActive: true,
  });
  const profile = verifyLocalBrowserProfileToken(
    createLocalLoginAccessToken({ id: user.id, username: user.username, role: "user" }),
  );
  if (!profile) throw new Error("Test browser profile was not created");
  browserSettingsRepository.updateApprovalMode(profile, "confirm");
  return user.id;
}
