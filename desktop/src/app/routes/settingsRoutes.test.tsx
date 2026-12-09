// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import {
  createMemoryRouter,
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
vi.mock("@/features/Settings/pages/ModelSetting", () => ({
  default: () => null,
}));
vi.mock("@/features/Settings/pages/Agent", () => ({ default: () => <div data-testid="agent-settings-page" /> }));
vi.mock("@/features/Settings/pages/Browser", () => ({ default: () => <div data-testid="browser-settings-page" /> }));
vi.mock("@/features/Settings/pages/Personas/index", () => ({
  default: () => null,
}));
vi.mock("@/features/Settings/pages/MicroApps/index", () => ({
  default: () => null,
}));
vi.mock("@/features/Settings/pages/MicroApps/Detail", () => ({
  default: () => null,
}));
vi.mock("@/features/Settings/pages/MicroApps/Notion", () => ({
  default: () => <div data-testid="notion-micro-app-page">notion-micro-app-page</div>,
}));
vi.mock("@/features/Settings/pages/MicroApps/ImageGeneration", () => ({
  default: () => <div data-testid="image-generation-studio-page">image-generation-studio-page</div>,
}));
vi.mock("@/features/Settings/pages/MicroApps/ComputerUse", () => ({
  default: () => <div data-testid="computer-use-debugger-page">computer-use-debugger-page</div>,
}));
vi.mock("@/features/Settings/pages/MicroApps/Tts", () => ({
  default: () => <div data-testid="tts-studio-page">tts-studio-page</div>,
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
  it("exposes Agent as a first-level settings destination", () => {
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(screen.getByText("settings.navigation.agent:/settings/agent:basic:20:exact:false")).toBeInTheDocument();
    const router = createMemoryRouter([{path:"/settings",children:settingsRoutes}], {initialEntries:["/settings/agent"]});
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("agent-settings-page")).toBeInTheDocument();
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
    expect(screen.getByText("settings.navigation.enterpriseIntegrations:/settings/integrations:integration:20:exact:false")).toBeInTheDocument();
    const router=createMemoryRouter([{path:"/settings",children:settingsRoutes}],{initialEntries:["/settings/browser"]});
    render(<RouterProvider router={router} />);
    expect(screen.getByTestId("browser-settings-page")).toBeInTheDocument();
  });
  it("removes Cloud Account from settings routes and navigation", () => {
    expect(settingsRoutes.some((route) => route.path === "account")).toBe(false);
    render(<MemoryRouter><NavigationProbe /></MemoryRouter>);
    expect(screen.queryByText(/settings.navigation.account/)).not.toBeInTheDocument();
  });
  it("redirects the legacy settings MCP URL to the connector marketplace", async () => {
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
    expect(screen.getByTestId("route-location")).toHaveTextContent("/extensions/connectors?view=external");
  });
  it("includes mcp route in route objects", () => {
    expect(settingsRoutes.some((route) => route.path === "mcp")).toBe(true);
  });

  it("includes the enterprise integrations route", () => {
    expect(settingsRoutes.some((route) => route.path === "integrations")).toBe(true);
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

  it("includes personalization below general and mounts its page", () => {
    render(
      <MemoryRouter>
        <NavigationProbe />
      </MemoryRouter>,
    );

    expect(
      screen.getByText(
        "settings.navigation.personalization:/settings/personalization:general:20:exact:false",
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


  it("includes micro apps route in navigation items", () => {
    render(
      <MemoryRouter>
        <NavigationProbe />
      </MemoryRouter>,
    );

    expect(
      screen.getByText("settings.navigation.microApps:/settings/micro-apps:app:15:prefix:false"),
    ).toBeInTheDocument();
  });

  it("marks micro apps navigation as prefix-matched for detail pages", () => {
    render(
      <MemoryRouter>
        <NavigationProbe />
      </MemoryRouter>,
    );

    expect(
      screen.getByText("settings.navigation.microApps:/settings/micro-apps:app:15:prefix:false"),
    ).toBeInTheDocument();
  });

  it("does not include the retired news hub route under the micro apps path", () => {
    const microAppsRoute = settingsRoutes.find((route) => route.path === "micro-apps");
    expect(
      microAppsRoute?.children?.some(
        (route) => route.path === "news-hub",
      ),
    ).toBe(false);
  });



  it("mounts the Notion micro app at /settings/micro-apps/notion", () => {
    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          children: settingsRoutes,
        },
      ],
      {
        initialEntries: ["/settings/micro-apps/notion"],
      },
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("notion-micro-app-page")).toBeInTheDocument();
  });

  it("includes the image generation studio route under the micro apps path", () => {
    const microAppsRoute = settingsRoutes.find((route) => route.path === "micro-apps");
    expect(
      microAppsRoute?.children?.some(
        (route) => route.path === "image-generation-studio",
      ),
    ).toBe(true);
  });

  it("mounts the image generation studio page at /settings/micro-apps/image-generation-studio", () => {
    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          children: settingsRoutes,
        },
      ],
      {
        initialEntries: ["/settings/micro-apps/image-generation-studio"],
      },
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("image-generation-studio-page")).toBeInTheDocument();
  });

  it("includes the computer use route under the micro apps path", () => {
    const microAppsRoute = settingsRoutes.find((route) => route.path === "micro-apps");
    expect(
      microAppsRoute?.children?.some(
        (route) => route.path === "computer-use-studio",
      ),
    ).toBe(true);
  });

  it("mounts the debugger page at /settings/micro-apps/computer-use-studio", () => {
    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          children: settingsRoutes,
        },
      ],
      {
        initialEntries: ["/settings/micro-apps/computer-use-studio"],
      },
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("computer-use-debugger-page")).toBeInTheDocument();
  });

  it("does not include the retired mail center route under the micro apps path", () => {
    const microAppsRoute = settingsRoutes.find((route) => route.path === "micro-apps");
    expect(
      microAppsRoute?.children?.some(
        (route) => route.path === "mail-center",
      ),
    ).toBe(false);
  });


  it("includes the tts studio route under the micro apps path", () => {
    const microAppsRoute = settingsRoutes.find((route) => route.path === "micro-apps");
    expect(
      microAppsRoute?.children?.some(
        (route) => route.path === "tts-studio",
      ),
    ).toBe(true);
  });

  it("mounts the tts studio page at /settings/micro-apps/tts-studio", () => {
    const router = createMemoryRouter(
      [
        {
          path: "/settings",
          children: settingsRoutes,
        },
      ],
      {
        initialEntries: ["/settings/micro-apps/tts-studio"],
      },
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("tts-studio-page")).toBeInTheDocument();
  });
});
