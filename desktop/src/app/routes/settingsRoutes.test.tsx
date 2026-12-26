// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import {
  createMemoryRouter,
  matchRoutes,
  MemoryRouter,
  RouterProvider,
  useRoutes,
  useLocation,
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
  it("mounts a separate provider settings page", () => {
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(screen.getByText("settings.navigation.providers:/settings/providers:basic:35:exact:false")).toBeInTheDocument();
    const router = createMemoryRouter([{path: "/settings", children: settingsRoutes}], {initialEntries: ["/settings/providers"]});
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("provider-settings-page")).toBeInTheDocument();
  });
  it("exposes the new Agent execution strength settings route", () => {
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(settingsRoutes.some(route=>route.path==="agent")).toBe(true);
    expect(screen.getByText("settings.navigation.agent:/settings/agent:basic:40:exact:false")).toBeInTheDocument();
  });

  it("retired tools URL opens the single capability workbench without a settings menu item", async () => {
    function TestRoutes() {
      return useRoutes([{path:"/settings",children:settingsRoutes},
        {path:"/extensions/capabilities",element:<div data-testid="capabilities" />}]);
    }
    render(<MemoryRouter initialEntries={["/settings/tools"]}><NavigationProbe /><TestRoutes /></MemoryRouter>);
    expect(await screen.findByTestId("capabilities")).toBeInTheDocument();
    expect(screen.queryByText(/settings.navigation.tools/)).not.toBeInTheDocument();
  });
  it("exposes Reach under integrations as a first-level settings destination", () => {
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(screen.getByText("settings.navigation.browser:/settings/browser:integration:10:exact:false")).toBeInTheDocument();
    expect(screen.getByText("settings.navigation.channels:/settings/channels:integration:15:exact:false")).toBeInTheDocument();
    expect(screen.queryByText(/enterpriseIntegrations/)).not.toBeInTheDocument();
    const router=createMemoryRouter([{path:"/settings",children:settingsRoutes}],{initialEntries:["/settings/browser"]});
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("browser-settings-page")).toBeInTheDocument();
  });
  it("removes Cloud Account from settings routes and navigation", () => {
    expect(settingsRoutes.some((route) => route.path === "account")).toBe(false);
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(screen.queryByText(/settings.navigation.account/)).not.toBeInTheDocument();
  });
  it("redirects the legacy settings MCP URL to the connector list", async () => {
    function TestRoutes() {
      const location = useLocation();
      const routes = useRoutes([
        { path: "/settings", children: settingsRoutes },
        { path: "/extensions/connectors", element: <div data-testid="connector-market" /> },
      ]);
      return <>{routes}<output data-testid="route-location">{location.pathname}{location.search}</output></>;
    }
    render(<MemoryRouter initialEntries={["/settings/mcp"]}><TestRoutes /></MemoryRouter>);
    await screen.findByTestId("connector-market");
    expect(screen.getByTestId("route-location")).toHaveTextContent("/extensions/connectors");
  });
  it("includes mcp route in route objects", () => {
    expect(settingsRoutes.some((route) => route.path === "mcp")).toBe(true);
  });

  it("retires enterprise integrations while keeping channels reachable", () => {
    const routes = [{ path: "/settings", children: settingsRoutes }];
    expect(matchRoutes(routes, "/settings/integrations")).toBeNull();
    expect(matchRoutes(routes, "/settings/channels")).not.toBeNull();
  });

  it("omits the migrated MCP entry from settings navigation", () => {
    render(
      <MemoryRouter>
        <NavigationProbe />
      </MemoryRouter>,
    );

    expect(
      screen.queryByText("settings.navigation.mcp:/settings/mcp:basic:30:exact:false"),
    ).not.toBeInTheDocument();
  });

  it("includes general and personalization in basic settings and mounts personalization", () => {
    render(
      <MemoryRouter>
        <NavigationProbe />
      </MemoryRouter>,
    );

    expect(screen.getByText("settings.navigation.general:/settings/general:basic:10:exact:false")).toBeInTheDocument();
    expect(screen.queryByText(/model-setting/)).not.toBeInTheDocument();
    expect(screen.getByText("settings.navigation.providers:/settings/providers:basic:35:exact:false")).toBeInTheDocument();
    expect(
      screen.getByText(
        "settings.navigation.personalization:/settings/personalization:basic:20:exact:false",
      ),
    ).toBeInTheDocument();

    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          children: settingsRoutes,
        },
      ],
      { initialEntries: ["/settings/personalization"] },
    );

    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("personalization-page")).toBeInTheDocument();
  });

  it("omits the retired micro apps section from settings navigation", () => {
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(screen.queryByText(/microApps|micro-apps/)).not.toBeInTheDocument();
  });

  it.each([
    "", "github", "notion", "app-1", "news-hub", "image-generation-studio",
    "computer-use-studio", "mail-center", "tts-studio",
  ])("does not resolve the retired settings URL for micro-apps/%s", (page) => {
    const routes = [{ path: "/settings", children: settingsRoutes }];
    expect(matchRoutes(routes, `/settings/micro-apps/${page}`)).toBeNull();
  });

  it("mounts voice settings at /settings/speech", () => {
    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          children: settingsRoutes,
        },
      ],
      {
        initialEntries: ["/settings/speech"],
      },
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("speech-page")).toBeInTheDocument();
  });
});
