// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatRouteModelConfigRefresher } from "@/app/Layouts/BaseLayout/chatRuntime";
import { RequireAuth } from "@/app/route-guards/RequireAuth";
import { setAgentLanguageModelBinding } from "@/shared/api/languageModels";
import { client } from "@/shared/lib/request";
import { writeSessionToStorage } from "@/shared/lib/sessionStorage";
import { AuthProvider, useAuth } from "../AuthProvider";
import { RoleModelConfigProvider, useRoleModelConfigs } from "../RoleModelConfigProvider";

vi.mock("@/shared/platform/desktopBrowser", () => ({
  revokeDesktopBrowserScope: vi.fn(async () => undefined),
}));

const session = (name: string) => ({
  token: "fixture-" + name,
  user: { id: name === "A" ? 1 : 2, username: name, role: "user" as const },
});
const binding = (owner: string) => ({ providerId: owner, modelId: "main" });
const bindingsUrl = "/language-models/bindings";
const providersUrl = "/language-models/providers?resolved=1";
const originalAdapter = client.defaults.adapter;

afterEach(() => {
  client.defaults.adapter = originalAdapter;
  localStorage.clear();
});

type Read = {
  owner: string;
  url: string;
  settle: (name: string, errorCode?: string) => void;
};

// Exercise the real session, guard, route effect, save event and Axios interceptors.
// Only the transport is controlled, so a cancelled request may still reply late.
async function mount(path = "/settings", strict = false) {
  const reads: Read[] = [];
  client.defaults.adapter = async config => {
    const owner = String(config.headers.Authorization).replace("Bearer fixture-", "");
    const response = (data: unknown) => ({ config, data, status: 200, statusText: "OK", headers: {} });
    const ok = (data: unknown) => response({ success: true, data });
    if (config.url === "/me") return ok({ user: session(owner).user });
    if (config.method === "put" && config.url === bindingsUrl + "/main") return ok(binding(owner));
    const url = config.url;
    if (url !== bindingsUrl && url !== providersUrl) throw new Error("Unexpected URL " + url);
    return new Promise(resolve => {
      reads.push({
        owner, url,
        settle(name, errorCode) {
          if (errorCode) {
            resolve(response({ success: false, code: errorCode, message: name }));
          } else {
            resolve(ok(url === bindingsUrl ? { main: binding(owner) } : [
              { id: owner, models: [{ id: "main", name }] },
            ]));
          }
        },
      });
    });
  };

  let auth!: ReturnType<typeof useAuth>;
  let models!: ReturnType<typeof useRoleModelConfigs>;
  let navigate!: ReturnType<typeof useNavigate>;
  const renders: string[] = [];
  function Probe() {
    auth = useAuth();
    models = useRoleModelConfigs();
    navigate = useNavigate();
    renders.push([auth.session?.user.username, models.mainModel?.name, models.languageProviders[0]?.id].join("/"));
    return null;
  }
  writeSessionToStorage(session("A"));
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <RoleModelConfigProvider>
          <Probe />
          <Routes>
            <Route element={<RequireAuth />}>
              <Route path="*" element={<ChatRouteModelConfigRefresher />} />
            </Route>
            <Route path="/login" element={null} />
          </Routes>
        </RoleModelConfigProvider>
      </AuthProvider>
    </MemoryRouter>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  await waitFor(() => expect(auth.isCheckingSession).toBe(false));

  return {
    reads, renders,
    get models() { return models; },
    get user() { return auth.session?.user.username; },
    login: (name: string) => act(async () => { auth.login(session(name)); }),
    logout: () => act(async () => { auth.logout(); }),
    go: (to: string) => act(async () => { navigate(to); }),
    save: () => act(async () => { await setAgentLanguageModelBinding("main", binding("A")); }),
    finish: (group: number, name: string, code?: string) => act(async () => {
      const pair = reads.slice(group * 2, group * 2 + 2);
      expect(pair.map(read => read.url).sort()).toEqual([bindingsUrl, providersUrl]);
      pair.forEach(read => read.settle(name, code));
    }),
  };
}

describe("desktop model configuration refresh", () => {
  it.each([false, true])("coalesces login and chat reads, then refreshes on re-entry (StrictMode %s)", async strict => {
    const app = await mount("/chat", strict);
    expect(app.reads.map(read => read.url).sort()).toEqual([bindingsUrl, providersUrl]);
    await act(async () => { void app.models.refresh(); void app.models.refresh(); });
    expect(app.reads).toHaveLength(2);
    await app.finish(0, "initial");
    expect(app.models.mainModel?.name).toBe("initial");
    await app.go("/settings");
    await app.go("/chat");
    expect(app.reads).toHaveLength(4);
    await app.finish(1, "returned");
    expect(app.models.mainModel?.name).toBe("returned");
  });

  it("never exposes the previous account, including the first render after a switch", async () => {
    const app = await mount();
    await app.finish(0, "A-first");
    await act(async () => { void app.models.refresh(); });
    await app.login("B");
    expect(app.renders.find(render => render.startsWith("B/"))).toBe("B//");
    expect(app.models).toMatchObject({ loaded: false, loading: true, mainModel: null, languageProviders: [] });
    await app.finish(2, "B-only");
    await app.finish(1, "A-late");
    expect(app.models.mainModel?.name).toBe("B-only");
    expect(app.models.languageProviders.map(p => p.id)).toEqual(["B"]);
    expect(app.models.hasDefaultLlm).toBe(true);
  });

  it("ignores late replies after logout and starts a new lifetime even for the same token", async () => {
    const app = await mount();
    await app.logout();
    await app.finish(0, "late");
    expect(app.models).toMatchObject({
      loaded: false, loading: false, mainModel: null, hasDefaultLlm: false, languageProviders: [], errorMessage: "",
    });
    await app.login("A");
    await app.login("B");
    await app.login("A");
    await app.finish(3, "new A");
    await app.finish(1, "old A");
    await app.finish(2, "old B", "UNAUTHORIZED");
    expect(app.user).toBe("A");
    expect(app.models.mainModel?.name).toBe("new A");
    expect(app.models.errorMessage).toBe("");
  });

  it("cancels an old session's auth failure but preserves current session expiry", async () => {
    const app = await mount();
    await app.login("B");
    await app.finish(0, "expired A", "UNAUTHORIZED");
    expect(app.user).toBe("B");
    expect(app.models.loading).toBe(true);
    await app.finish(1, "expired B", "UNAUTHORIZED");
    expect(app.user).toBeUndefined();
    expect(app.models).toMatchObject({ loading: false, loaded: false, errorMessage: "" });
  });

  it("a save supersedes earlier reads without a stale failure ending the new loading state", async () => {
    const app = await mount();
    await app.save();
    await app.finish(0, "stale", "INTERNAL_ERROR");
    await act(async () => { void app.models.refresh(); });
    expect(app.reads).toHaveLength(4);
    expect(app.models).toMatchObject({ loading: true, loaded: false, errorMessage: "" });
    await app.save();
    await app.finish(2, "latest");
    await app.finish(1, "older");
    expect(app.models.mainModel?.name).toBe("latest");
    expect(app.models).toMatchObject({ loading: false, loaded: true, errorMessage: "" });
  });

  it("surfaces current failures and can retry after the failed read", async () => {
    const app = await mount();
    await app.finish(0, "initial");
    await app.save();
    await app.finish(1, "failed", "INTERNAL_ERROR");
    expect(app.models).toMatchObject({
      loading: false, loaded: true, errorMessage: "failed", mainModel: null, languageProviders: [],
    });
    await act(async () => { void app.models.refresh(); });
    await app.finish(2, "recovered");
    expect(app.models.mainModel?.name).toBe("recovered");
    expect(app.models.errorMessage).toBe("");
  });
});
