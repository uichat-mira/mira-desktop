import { expect, test } from "vitest";
import i18n from "./index";

test.each([
  ["zh-CN", "用户名", "密码"],
  ["en-US", "Username", "Password"],
])("login form labels resolve in %s", (language, username, password) => {
  const t = i18n.getFixedT(language);
  expect(t("auth.login.username")).toBe(username);
  expect(t("auth.login.password")).toBe(password);
});
