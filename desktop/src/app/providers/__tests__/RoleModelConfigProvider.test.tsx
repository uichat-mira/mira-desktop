// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  broadcastRoleModelConfigChanged,
  RoleModelConfigProvider,
  useRoleModelConfigs,
} from "../RoleModelConfigProvider";

const authState = vi.hoisted(() => ({
  token: null as string | null,
}));
const getAgentLanguageModelBindings=vi.hoisted(()=>vi.fn());
const listLanguageModelProviders=vi.hoisted(()=>vi.fn());
vi.mock("@/shared/api/languageModels",()=>({getAgentLanguageModelBindings,listLanguageModelProviders}));

vi.mock("@/app/providers/AuthProvider", () => ({
  useAuth: () => ({
    session: authState.token ? { token: authState.token } : null,
  }),
}));

function Probe() {
  const state = useRoleModelConfigs();
  return (
    <div>
      <span data-testid="loaded">{String(state.loaded)}</span>
      <span data-testid="loading">{String(state.loading)}</span>
      <span data-testid="count">{state.languageProviders.length}</span>
      <span data-testid="llm">{state.mainModel?.binding.modelId ?? "none"}</span>
      <span data-testid="has-llm">{String(state.hasDefaultLlm)}</span>
    </div>
  );
}

describe("RoleModelConfigProvider", () => {
  beforeEach(() => {
    authState.token = null;
    getAgentLanguageModelBindings.mockReset().mockResolvedValue({main:null,utility:null});
    listLanguageModelProviders.mockReset().mockResolvedValue([{id:"new-provider",name:"New",endpoint:"https://fixture.invalid/v1",protocol:"openai-completions",hasApiKey:true,models:[{id:"new-main",name:"New Main"}]}]);
  });

  it("stays disconnected and does not fetch without a session", () => {
    render(
      <RoleModelConfigProvider>
        <Probe />
      </RoleModelConfigProvider>,
    );

    expect(screen.getByTestId("loaded")).toHaveTextContent("false");
    expect(screen.getByTestId("count")).toHaveTextContent("0");
    expect(getAgentLanguageModelBindings).not.toHaveBeenCalled();
  });

  it("ignores legacy language assignments and derives access only from new main binding", async () => {
    authState.token = "token";

    render(
      <RoleModelConfigProvider>
        <Probe />
      </RoleModelConfigProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("loaded")).toHaveTextContent("true"),
    );
    expect(screen.getByTestId("loading")).toHaveTextContent("false");
    expect(screen.getByTestId("llm")).toHaveTextContent("none");
    expect(screen.getByTestId("has-llm")).toHaveTextContent("false");
  });

  it("refreshes cached assignments after the shared change event", async () => {
    authState.token = "token";
    getAgentLanguageModelBindings.mockResolvedValueOnce({main:null,utility:null}).mockResolvedValueOnce({main:{providerId:"new-provider",modelId:"new-main"},utility:null});
    render(
      <RoleModelConfigProvider>
        <Probe />
      </RoleModelConfigProvider>,
    );
    await waitFor(()=>expect(screen.getByTestId("loaded")).toHaveTextContent("true"));

    act(() => {
      broadcastRoleModelConfigChanged();
    });

    await screen.findByText("new-main");
    expect(screen.getByTestId("has-llm")).toHaveTextContent("true");
    expect(getAgentLanguageModelBindings).toHaveBeenCalledTimes(2);
  });

  it("requires consumers to be inside the provider", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(
      "useRoleModelConfigs must be used within RoleModelConfigProvider",
    );
    errorSpy.mockRestore();
  });
});
