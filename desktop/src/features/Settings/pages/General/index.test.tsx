// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "@/app/providers/LanguageProvider";
import i18n from "@/shared/i18n";
import { ModalProvider } from "@/shared/ui/Modal";
import General from "./index";

const preferences = vi.hoisted(() => ({
  setColorTheme: vi.fn(),
  setThemeMode: vi.fn(),
}));
const api = vi.hoisted(() => ({
  changePassword: vi.fn(),
  previewCleanup: vi.fn(),
  executeCleanup: vi.fn(),
  getGeneralSettings: vi.fn(),
  updateGeneralSettings: vi.fn(),
}));
vi.mock("@/app/providers/AuthProvider", () => ({
  useAuth: () => ({ session: { user: { username: "alice", role: "admin" } } }),
}));
vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({
    colorTheme: "warm-neutral",
    setColorTheme: preferences.setColorTheme,
    themeMode: "light",
    setThemeMode: preferences.setThemeMode,
    themePresets: [
      { id: "warm-neutral" },
      { id: "knowledge-blue" },
    ],
  }),
}));
vi.mock("@/shared/api", () => ({ changePassword: api.changePassword }));
vi.mock("@/shared/api/thread", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/thread")>(),
  previewCleanup: api.previewCleanup,
  executeCleanup: api.executeCleanup,
}));
vi.mock("@/shared/api/generalSettings", () => ({
  getGeneralSettings: api.getGeneralSettings,
  updateGeneralSettings: api.updateGeneralSettings,
}));
vi.mock("../../components/SettingsPageLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

function renderGeneral() {
  render(
    <LanguageProvider>
      <ModalProvider>
        <General />
      </ModalProvider>
    </LanguageProvider>,
  );
}

const t = (key: string) => i18n.t(key);

async function chooseEnglish(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getAllByRole("combobox")[0]);
  await user.click(await screen.findByRole("option", {
    name: t("settings.general.language.options.en-US"),
  }));
  expect(i18n.language).toBe("en-US");
}

async function openPassword(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", {
    name: t("settings.general.account.changePassword"),
  }));
  expect(screen.getByRole("dialog", {
    name: t("settings.general.password.modalTitle"),
  })).toBeVisible();
}

const emptyProxy = {
  socks5Host: "",
  socks5Port: 0,
  socks5Username: "",
  socks5Password: "",
};

describe("General settings page", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("zh-CN");
    vi.clearAllMocks();
    api.getGeneralSettings.mockResolvedValue(emptyProxy);
    api.updateGeneralSettings.mockImplementation(async (value) => value);
  });

  it("loads account preferences and forwards language, theme, and mode changes", async () => {
    const user = userEvent.setup();
    renderGeneral();

    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByText("admin")).toBeInTheDocument();
    await waitFor(() => expect(api.getGeneralSettings).toHaveBeenCalled());

    await chooseEnglish(user);
    await user.click(screen.getAllByRole("combobox")[1]);
    await user.click(await screen.findByRole("option", {
      name: t("settings.general.theme.presets.knowledge-blue.label"),
    }));
    await user.click(
      screen.getByRole("switch", {
        name: t("settings.general.darkMode.ariaLabel"),
      }),
    );

    expect(preferences.setColorTheme).toHaveBeenCalledWith("knowledge-blue");
    expect(preferences.setThemeMode).toHaveBeenCalledWith("dark");
  });

  it("validates and saves SOCKS5 proxy settings", async () => {
    const user = userEvent.setup();
    renderGeneral();
    await waitFor(() => expect(api.getGeneralSettings).toHaveBeenCalled());

    await user.type(
      screen.getByLabelText(t("settings.general.proxy.host")),
      "127.0.0.1",
    );
    await user.type(screen.getByLabelText(t("settings.general.proxy.port")), "70000");
    expect(screen.getByText(t("settings.general.proxy.portInvalid"))).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: t("settings.general.proxy.save") }),
    ).toBeDisabled();

    await user.clear(screen.getByLabelText(t("settings.general.proxy.port")));
    await user.type(screen.getByLabelText(t("settings.general.proxy.port")), "1080");
    await user.type(
      screen.getByLabelText(t("settings.general.proxy.username")),
      " proxy-user ",
    );
    await user.click(
      screen.getByRole("button", { name: t("settings.general.proxy.save") }),
    );

    await waitFor(() =>
      expect(api.updateGeneralSettings).toHaveBeenCalledWith({
        socks5Host: "127.0.0.1",
        socks5Port: 1080,
        socks5Username: "proxy-user",
        socks5Password: "",
      }),
    );
    expect(
      await screen.findByText(t("settings.general.proxy.saveSuccess")),
    ).toBeInTheDocument();
  });

  it("keeps unsaved SOCKS5 fields and save eligibility when switching languages", async () => {
    const user = userEvent.setup();
    renderGeneral();
    const field = (name: string) => screen.getByLabelText(t("settings.general.proxy." + name));
    await waitFor(() => expect(field("host")).toBeEnabled());
    await user.type(field("host"), "proxy.test");
    await user.type(field("port"), "1080");
    await user.type(field("username"), "draft-user");
    await user.type(field("password"), "draft-secret");

    await chooseEnglish(user);

    expect(field("host")).toHaveValue("proxy.test");
    expect(field("port")).toHaveValue("1080");
    expect(field("username")).toHaveValue("draft-user");
    expect(field("password")).toHaveValue("draft-secret");
    expect(screen.getByRole("button", { name: t("settings.general.proxy.save") })).toBeEnabled();
    expect(api.getGeneralSettings).toHaveBeenCalledTimes(1);
    expect(api.updateGeneralSettings).not.toHaveBeenCalled();
  });

  it("translates proxy load errors without requesting settings again", async () => {
    const user = userEvent.setup();
    api.getGeneralSettings.mockRejectedValueOnce(new Error("offline"));
    renderGeneral();
    expect(await screen.findByText(t("settings.general.proxy.loadFailed"))).toBeVisible();

    await chooseEnglish(user);

    expect(screen.getByText(t("settings.general.proxy.loadFailed"))).toBeVisible();
    expect(api.getGeneralSettings).toHaveBeenCalledTimes(1);
  });

  it("edits, validates, resets and submits the password inside the provider dialog", async () => {
    const user = userEvent.setup();
    renderGeneral();
    await openPassword(user);
    const current = screen.getByLabelText(t("settings.general.password.current"));
    const next = screen.getByLabelText(t("settings.general.password.next"));
    const confirm = screen.getByLabelText(t("settings.general.password.confirm"));
    const submit = screen.getByRole("button", { name: t("settings.general.password.submit") });
    expect(submit).toBeDisabled();
    await user.type(current, "old-value");
    await user.type(next, "new-value");
    await user.type(confirm, "typo");
    expect(current).toHaveValue("old-value");
    expect(next).toHaveValue("new-value");
    expect(confirm).toHaveValue("typo");
    expect(screen.getByText(t("settings.general.password.mismatch"))).toBeVisible();
    expect(submit).toBeDisabled();

    await user.click(screen.getByRole("button", { name: t("common.actions.reset") }));
    for (const input of [current, next, confirm]) expect(input).toHaveValue("");
    expect(screen.queryByText(t("settings.general.password.mismatch"))).toBeNull();
    expect(api.changePassword).not.toHaveBeenCalled();

    await user.type(current, "old-value");
    await user.type(next, "new-value");
    await user.type(confirm, "new-value");
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(api.changePassword).toHaveBeenCalledTimes(1);
    expect(api.changePassword).toHaveBeenCalledWith({
      currentPassword: "old-value",
      newPassword: "new-value",
    });
    expect(await screen.findByText(t("settings.general.password.success"))).toBeVisible();
    for (const input of [current, next, confirm]) expect(input).toHaveValue("");
    expect(submit).toBeDisabled();
  });

  it("prevents duplicate edits during submission and allows retry after failure", async () => {
    const user = userEvent.setup();
    let fail!: (error: Error) => void;
    api.changePassword.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      fail = reject;
    }));
    renderGeneral();
    await openPassword(user);
    const current = screen.getByLabelText(t("settings.general.password.current"));
    await user.type(current, "old-value");
    await user.type(screen.getByLabelText(t("settings.general.password.next")), "new-value");
    await user.type(screen.getByLabelText(t("settings.general.password.confirm")), "new-value");
    const submit = screen.getByRole("button", { name: t("settings.general.password.submit") });
    await user.click(submit);
    expect(submit).toBeDisabled();
    expect(current).toBeDisabled();
    expect(screen.getByRole("button", { name: t("common.actions.reset") })).toBeDisabled();

    await user.keyboard("{Escape}");
    expect(current).toBeVisible();
    fail(new Error("offline"));
    expect(await screen.findByText(t("settings.general.password.failed"))).toBeVisible();
    expect(current).toHaveValue("old-value");
    expect(submit).toBeEnabled();
    await user.click(submit);
    expect(await screen.findByText(t("settings.general.password.success"))).toBeVisible();
    expect(api.changePassword).toHaveBeenCalledTimes(2);
  });

  it("discards password fields when the dialog closes without submitting", async () => {
    const user = userEvent.setup();
    renderGeneral();
    await openPassword(user);
    const current = screen.getByLabelText(t("settings.general.password.current"));
    await user.type(current, "old-value");
    expect(current).toHaveValue("old-value");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await openPassword(user);
    expect(screen.getByLabelText(t("settings.general.password.current"))).toHaveValue("");
    expect(api.changePassword).not.toHaveBeenCalled();
  });

  it("starts storage management with a preview", async () => {
    const user = userEvent.setup();
    api.previewCleanup.mockImplementation(() => new Promise(() => {}));
    renderGeneral();
    await user.click(
      screen.getByRole("button", { name: t("settings.general.cleanup.action") }),
    );
    expect(screen.getByRole("dialog", { name: t("settings.general.cleanup.label") })).toBeVisible();
    expect(api.previewCleanup).toHaveBeenCalledWith(
      { categories: ["temporary", "expired"], olderThanDays: 30 },
      expect.any(AbortSignal),
    );
    expect(api.executeCleanup).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.executeCleanup).not.toHaveBeenCalled();
  });
});
