// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import General from "./index";

const preferences = vi.hoisted(() => ({
  setColorTheme: vi.fn(),
  setLanguage: vi.fn(),
  setThemeMode: vi.fn(),
}));
const api = vi.hoisted(() => ({
  changePassword: vi.fn(),
  previewCleanup: vi.fn(),
  executeCleanup: vi.fn(),
  getGeneralSettings: vi.fn(),
  updateGeneralSettings: vi.fn(),
}));
const modal = vi.hoisted(() => ({ show: vi.fn() }));
const stableT = (key: string, values?: Record<string, unknown>) =>
  values ? `${key}:${JSON.stringify(values)}` : key;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: stableT,
  }),
}));
vi.mock("@/app/providers/AuthProvider", () => ({
  useAuth: () => ({ session: { user: { username: "alice", role: "admin" } } }),
}));
vi.mock("@/app/providers/LanguageProvider", () => ({
  useLanguagePreferences: () => ({
    language: "zh-CN",
    setLanguage: preferences.setLanguage,
    supportedLanguages: ["zh-CN", "en-US"],
  }),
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
vi.mock("@/shared/ui/Modal", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/ui/Modal")>(),
  Modal: modal,
}));
vi.mock("@/shared/ui/Select", () => ({
  Select: ({
    value,
    onChange,
    options,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
  }) => (
    <select value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("../../components/SettingsPageLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

const emptyProxy = {
  socks5Host: "",
  socks5Port: 0,
  socks5Username: "",
  socks5Password: "",
};

describe("General settings page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getGeneralSettings.mockResolvedValue(emptyProxy);
    api.updateGeneralSettings.mockImplementation(async (value) => value);
  });

  it("loads account preferences and forwards language, theme, and mode changes", async () => {
    const user = userEvent.setup();
    render(<General />);

    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByText("admin")).toBeInTheDocument();
    await waitFor(() => expect(api.getGeneralSettings).toHaveBeenCalled());

    const selects = screen.getAllByRole("combobox");
    await user.selectOptions(selects[0], "en-US");
    await user.selectOptions(selects[1], "knowledge-blue");
    await user.click(
      screen.getByRole("switch", {
        name: "settings.general.darkMode.ariaLabel",
      }),
    );

    expect(preferences.setLanguage).toHaveBeenCalledWith("en-US");
    expect(preferences.setColorTheme).toHaveBeenCalledWith("knowledge-blue");
    expect(preferences.setThemeMode).toHaveBeenCalledWith("dark");
  });

  it("validates and saves SOCKS5 proxy settings", async () => {
    const user = userEvent.setup();
    render(<General />);
    await waitFor(() => expect(api.getGeneralSettings).toHaveBeenCalled());

    await user.type(
      screen.getByLabelText("settings.general.proxy.host"),
      "127.0.0.1",
    );
    await user.type(screen.getByLabelText("settings.general.proxy.port"), "70000");
    expect(screen.getByText("settings.general.proxy.portInvalid")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "settings.general.proxy.save" }),
    ).toBeDisabled();

    await user.clear(screen.getByLabelText("settings.general.proxy.port"));
    await user.type(screen.getByLabelText("settings.general.proxy.port"), "1080");
    await user.type(
      screen.getByLabelText("settings.general.proxy.username"),
      " proxy-user ",
    );
    await user.click(
      screen.getByRole("button", { name: "settings.general.proxy.save" }),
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
      await screen.findByText("settings.general.proxy.saveSuccess"),
    ).toBeInTheDocument();
  });

  it("opens the password dialog and starts storage management with a preview", async () => {
    const user = userEvent.setup();
    api.previewCleanup.mockImplementation(() => new Promise(() => {}));
    render(<General />);
    await waitFor(() => expect(api.getGeneralSettings).toHaveBeenCalled());

    await user.click(
      screen.getByRole("button", {
        name: "settings.general.account.changePassword",
      }),
    );
    expect(modal.show).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "settings.general.password.modalTitle",
        width: 520,
      }),
    );

    await user.click(
      screen.getByRole("button", { name: "settings.general.cleanup.action" }),
    );
    expect(screen.getByRole("dialog", { name: "settings.general.cleanup.label" })).toBeVisible();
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
