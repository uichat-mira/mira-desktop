// @vitest-environment jsdom
import { setupRouterTests } from "@/test/router";
import { render, screen } from "@testing-library/react";
import {
  createMemoryRouter,
  matchRoutes,
  MemoryRouter,
  RouterProvider,
} from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { settingsRoutes, useSettingsNavigationItems } from "./settingsRoutes";

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();

  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
    }),
  };
});

vi.mock("@/features/Settings/pages/General/index", () => ({
  default: () => null,
}));
vi.mock("@/features/Settings/pages/Personalization/index", () => ({
  default: () => <div data-testid="personalization-page">personalization-page</div>,
}));
vi.mock("@/features/Settings/pages/ProviderSetting", () => ({ default: () => <div data-testid="provider-settings-page" /> }));
vi.mock("@/features/Settings/pages/Browser", () => ({ default: () => <div data-testid="browser-settings-page" /> }));
vi.mock("@/features/Settings/pages/Personas/index", () => ({
  default: () => null,
}));
vi.mock("@/features/Settings/pages/Speech", () => ({
  default: () => <div data-testid="speech-page">speech-page</div>,
}));

setupRouterTests();

const routes = [
  { path: "/settings", children: settingsRoutes },
  { path: "/extensions/capabilities", element: <div data-testid="capabilities" /> },
  { path: "/extensions/connectors", element: <div data-testid="connector-market" /> },
];

function renderSettingsRoute(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

function renderNavigation() {
  render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
}

function NavigationProbe() {
  const items = useSettingsNavigationItems();

  return (
    <ul>
      {items.map((item) => (
        <li key={item.to}>
          {item.label}:{item.to}:{item.group}:{item.order}:{item.match}:{String(item.preserveSearch)}
        </li>
      ))}
    </ul>
  );
}

describe("settings routes", () => {
  it("mounts a separate provider settings page", async () => {
    renderNavigation();
    expect(screen.getByText("settings.navigation.providers:/settings/providers:basic:35:exact:false")).toBeInTheDocument();
    renderSettingsRoute("/settings/providers");
    expect(await screen.findByTestId("provider-settings-page")).toBeInTheDocument();
  });
  it("exposes the new Agent execution strength settings route", () => {
    renderNavigation();
    expect(settingsRoutes.some(route=>route.path==="agent")).toBe(true);
    expect(screen.getByText("settings.navigation.agent:/settings/agent:basic:40:exact:false")).toBeInTheDocument();
  });

  it("retired tools URL opens the single capability workbench without a settings menu item", async () => {
    renderNavigation();
    renderSettingsRoute("/settings/tools");
    expect(await screen.findByTestId("capabilities")).toBeInTheDocument();
    expect(screen.queryByText(/settings.navigation.tools/)).not.toBeInTheDocument();
  });
  it("exposes Reach under integrations as a first-level settings destination", async () => {
    renderNavigation();
    expect(screen.getByText("settings.navigation.browser:/settings/browser:integration:10:exact:false")).toBeInTheDocument();
    expect(screen.getByText("settings.navigation.channels:/settings/channels:integration:15:exact:false")).toBeInTheDocument();
    expect(screen.queryByText(/enterpriseIntegrations/)).not.toBeInTheDocument();
    renderSettingsRoute("/settings/browser");
    expect(await screen.findByTestId("browser-settings-page")).toBeInTheDocument();
  });
  it("removes Cloud Account from settings routes and navigation", () => {
    expect(settingsRoutes.some((route) => route.path === "account")).toBe(false);
    renderNavigation();
    expect(screen.queryByText(/settings.navigation.account/)).not.toBeInTheDocument();
  });
  it("redirects the legacy settings MCP URL to the connector list", async () => {
    const router = renderSettingsRoute("/settings/mcp");
    expect(await screen.findByTestId("connector-market")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/extensions/connectors");
    expect(router.state.location.search).toBe("");
  });
  it("includes mcp route in route objects", () => {
    expect(settingsRoutes.some((route) => route.path === "mcp")).toBe(true);
  });

  it("retires enterprise integrations while keeping channels reachable", () => {
    expect(matchRoutes(routes, "/settings/integrations")).toBeNull();
    expect(matchRoutes(routes, "/settings/channels")).not.toBeNull();
  });

  it("omits the migrated MCP entry from settings navigation", () => {
    renderNavigation();

    expect(
      screen.queryByText("settings.navigation.mcp:/settings/mcp:basic:30:exact:false"),
    ).not.toBeInTheDocument();
  });

  it("includes general and personalization in basic settings and mounts personalization", async () => {
    renderNavigation();

    expect(screen.getByText("settings.navigation.general:/settings/general:basic:10:exact:false")).toBeInTheDocument();
    expect(screen.queryByText(/model-setting/)).not.toBeInTheDocument();
    expect(screen.getByText("settings.navigation.providers:/settings/providers:basic:35:exact:false")).toBeInTheDocument();
    expect(
      screen.getByText(
        "settings.navigation.personalization:/settings/personalization:basic:20:exact:false",
      ),
    ).toBeInTheDocument();

    renderSettingsRoute("/settings/personalization");
    expect(await screen.findByTestId("personalization-page")).toBeInTheDocument();
  });

  it("omits the retired micro apps section from settings navigation", () => {
    renderNavigation();
    expect(screen.queryByText(/microApps|micro-apps/)).not.toBeInTheDocument();
  });

  it.each([
    "", "github", "notion", "app-1", "news-hub", "image-generation-studio",
    "computer-use-studio", "mail-center", "tts-studio",
  ])("does not resolve the retired settings URL for micro-apps/%s", (page) => {
    expect(matchRoutes(routes, `/settings/micro-apps/${page}`)).toBeNull();
  });

  it("mounts voice settings at /settings/speech", async () => {
    renderSettingsRoute("/settings/speech");
    expect(await screen.findByTestId("speech-page")).toBeInTheDocument();
  });
});
