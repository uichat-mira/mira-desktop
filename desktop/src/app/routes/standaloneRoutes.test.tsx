// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import {
  MemoryRouter,
  useRoutes,
  useLocation,
  Outlet,
} from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { standaloneRoutes } from "./standaloneRoutes";

vi.mock("@/app/Layouts/StandaloneWorkspace", () => ({
  default: () => <Outlet />,
}));

vi.mock("@/features/MobileAccess/RemoteAccess/index", () => ({
  default: () => <div data-testid="mobile-remote-access" />,
}));
vi.mock("@/features/MobileAccess/CloudAccount/index", () => ({
  default: () => <div data-testid="mobile-cloud-account" />,
}));
vi.mock("@/features/Help/About/index", () => ({
  default: () => <div data-testid="help-about" />,
}));
vi.mock("@/features/Help/Development/pages/Logs/index", () => ({
  default: () => <div data-testid="development-logs">development-logs</div>,
}));
vi.mock("@/features/Help/Development/pages/Database/index", () => ({
  default: () => <div data-testid="development-database" />,
}));
vi.mock("@/features/Help/Development/pages/ClientTests/index", () => ({
  default: () => <div data-testid="development-client-tests" />,
}));
vi.mock("@/features/Help/Development/pages/ServerTests/index", () => ({
  default: () => <div data-testid="development-server-tests" />,
}));
vi.mock("@/features/Extensions/Capabilities/index", () => ({
  default: () => <div data-testid="extensions-capabilities">extensions-capabilities</div>,
}));
vi.mock("@/features/Extensions/Connectors/index", () => ({
  default: () => <div data-testid="extensions-connectors">extensions-connectors</div>,
}));
vi.mock("@/features/Extensions/Skills/index", () => ({
  default: () => <div data-testid="extensions-skills">extensions-skills</div>,
}));
vi.mock("@/features/Atlas/index", () => ({
  default: () => <div data-testid="atlas-workbench">atlas-workbench</div>,
}));

function renderStandaloneRoute(path: string) {
  // These routes have no data loaders. MemoryRouter exercises redirects without
  // mixing Node's Request with jsdom's AbortSignal.
  const router = { state: { location: { pathname: "", search: "" } } };
  function TestRoutes() {
    router.state.location = useLocation();
    return useRoutes(standaloneRoutes);
  }
  render(<MemoryRouter initialEntries={[path]}><TestRoutes /></MemoryRouter>);
  return router;
}

describe("standalone routes", () => {
  it.each([
    ["/mobile-access/cloud-account", "mobile-cloud-account"],
    ["/mobile-access/remote-access", "mobile-remote-access"],
  ])("mounts the canonical mobile access page at %s", async (path, testId) => {
    const router = renderStandaloneRoute(path);
    expect(await screen.findByTestId(testId)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
  });

  it("defaults mobile access to cloud account without retaining separate top-level routes", async () => {
    const router = renderStandaloneRoute("/mobile-access");
    expect(await screen.findByTestId("mobile-cloud-account")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/mobile-access/cloud-account");
    expect(standaloneRoutes.some(route => route.path === "cloud-account" || route.path === "remote-access")).toBe(false);
  });

  it("removes legacy knowledge and evaluation routes while retaining Atlas", async () => {
    expect(standaloneRoutes.some(route => route.path === "knowledge-base" || route.path === "evaluation")).toBe(false);
    renderStandaloneRoute("/atlas");
    expect(await screen.findByTestId("atlas-workbench")).toBeInTheDocument();
  });
  it("does not register the retired dashboard route", () => {
    expect(standaloneRoutes.some((route) => route.path === "dashboard")).toBe(false);
  });

  it("mounts the canonical connectors route", async () => {
    renderStandaloneRoute("/extensions/connectors");
    expect(await screen.findByTestId("extensions-connectors")).toBeInTheDocument();
  });

  it("defaults Help to About without retaining old top-level routes", async () => {
    const router = renderStandaloneRoute("/help");
    expect(await screen.findByTestId("help-about")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/help/about");
    expect(standaloneRoutes.some(route => route.path === "about" || route.path === "development")).toBe(false);
  });

  it("defaults Development to Logs through the route tree", async () => {
    const router = renderStandaloneRoute("/help/development");
    expect(await screen.findByTestId("development-logs")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/help/development/logs");
  });

  it.each(["logs", "database", "client-tests", "server-tests"])("mounts the development %s tab", async (tab) => {
    renderStandaloneRoute("/help/development/" + tab);
    expect(await screen.findByTestId("development-" + tab)).toBeInTheDocument();
  });

  it("switches development tabs via relative routes", async () => {
    const router = renderStandaloneRoute("/help/development/logs");
    const database = screen.getByRole("button", { name: /数据库|Database|settings.development.tabs.database/ });
    fireEvent.click(database);
    expect(await screen.findByTestId("development-database")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/help/development/database");
    expect(database).toHaveClass("bg-surface-primary");
  });

  it("redirects /extensions to the Capabilities surface", async () => {
    const router = renderStandaloneRoute("/extensions");

    expect(await screen.findByTestId("extensions-capabilities")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/extensions/capabilities");
  });

  it("mounts the Capabilities surface at /extensions/capabilities", async () => {
    renderStandaloneRoute("/extensions/capabilities");

    expect(await screen.findByTestId("extensions-capabilities")).toBeInTheDocument();
  });

  it("redirects the old MCP surface to connectors", async () => {
    const router = renderStandaloneRoute("/extensions/mcp");

    expect(await screen.findByTestId("extensions-connectors")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/extensions/connectors");
    expect(router.state.location.search).toBe("?view=installed");
  });

  it("mounts the Skills surface at /extensions/skills", async () => {
    renderStandaloneRoute("/extensions/skills");

    expect(await screen.findByTestId("extensions-skills")).toBeInTheDocument();
  });

  it("mounts the standalone Atlas workbench at /atlas", async () => {
    renderStandaloneRoute("/atlas");

    expect(await screen.findByTestId("atlas-workbench")).toBeInTheDocument();
  });

  it("redirects the legacy tools route to the Capabilities surface", async () => {
    const router = renderStandaloneRoute("/extensions/tools");

    expect(await screen.findByTestId("extensions-capabilities")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/extensions/capabilities");
  });
});
