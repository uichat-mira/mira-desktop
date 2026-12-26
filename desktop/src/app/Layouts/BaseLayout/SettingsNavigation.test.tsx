// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookOpen } from "lucide-react";
import * as settings from "@/app/routes/settingsRoutes";
import { SettingsWorkspace } from "./SettingsWorkspace";
import { SettingsNavigation } from "./SettingsNavigation";

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();

  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
    }),
  };
});

vi.mock("@/features/Settings/pages/Personas/index", () => ({ default: () => null }));

afterEach(() => vi.restoreAllMocks());

function renderWorkspace() {
  render(
    <MemoryRouter initialEntries={["/settings/agent"]}>
      <Routes>
        <Route path="/settings/*" element={<SettingsWorkspace visible />} />
        <Route path="/chat" element={<div>Chat workspace</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SettingsNavigation", () => {
  it("groups only the eight live settings destinations in reading order", () => {
    renderWorkspace();
    const navigation = within(screen.getByRole("navigation", { name: "app.navigation.settings" }));
    const groups = navigation.getAllByRole("region");
    expect(groups.map((group) => within(group).getByRole("heading").textContent)).toEqual([
      "settings.navigation.preferencesGroup",
      "settings.navigation.intelligenceGroup",
      "settings.navigation.integrationGroup",
    ]);
    expect(groups.map((group) => within(group).getAllByRole("link").map((link) => link.getAttribute("href")))).toEqual([
      ["/settings/general", "/settings/personalization", "/settings/speech"],
      ["/settings/providers", "/settings/agent", "/settings/roles"],
      ["/settings/browser", "/settings/channels"],
    ]);
    expect(navigation.getAllByRole("link")).toHaveLength(8);
    expect(screen.queryByText("UIChat Mira")).not.toBeInTheDocument();
    expect(navigation.getByRole("link", { current: "page" })).toHaveAccessibleName("settings.navigation.agent");
  });

  it("moves the active state and returns directly to chat from the header after switching pages", async () => {
    renderWorkspace();
    const agent = screen.getByRole("link", { name: "settings.navigation.agent" });
    const speech = screen.getByRole("link", { name: "settings.navigation.speech" });
    fireEvent.click(speech);
    expect(speech).toHaveAttribute("aria-current", "page");
    expect(speech).toHaveClass("bg-surface-soft");
    expect(agent).not.toHaveClass("bg-surface-soft");
    fireEvent.click(screen.getByRole("link", { name: "common.actions.backToChat" }));
    expect(await screen.findByText("Chat workspace")).toBeInTheDocument();
  });

  it("keeps a nested destination active and preserves its own query only", () => {
    vi.spyOn(settings, "useSettingsNavigationItems").mockReturnValue([
      { label: "Parent", icon: BookOpen, to: "/settings/parent", group: "preferences", order: 10, match: "prefix", preserveSearch: true },
      { label: "Sibling", icon: BookOpen, to: "/settings/sibling", group: "preferences", order: 20, match: "prefix", preserveSearch: true },
    ]);
    render(
      <MemoryRouter initialEntries={["/settings/parent/detail?item=1"]}>
        <SettingsNavigation />
      </MemoryRouter>,
    );
    const parent = screen.getByRole("link", { name: "Parent" });
    const sibling = screen.getByRole("link", { name: "Sibling" });
    expect(parent).toHaveClass("bg-surface-soft");
    expect(parent).toHaveAttribute("href", "/settings/parent?item=1");
    expect(sibling).not.toHaveClass("bg-surface-soft");
    expect(sibling).toHaveAttribute("href", "/settings/sibling");
  });
});
