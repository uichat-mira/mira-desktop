// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AgentSettings from "./index";
import { getAgentLanguageModelBindings, listLanguageModelProviders, setAgentLanguageModelBinding } from "@/shared/api/languageModels";
import { message } from "@/shared/ui/Message";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/ui/Message", () => ({ message: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../components/SettingsPageLayout", () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/shared/api/agentExecution", () => ({
  getAgentExecutionSettings: vi.fn().mockResolvedValue({ strength: null, effort: { levels: ["low", "medium"], defaultLevel: "low" }, maxTurns: 256, autoCompaction: true }),
  getAgentApprovalSettings: vi.fn().mockResolvedValue({ threshold: "off" }),
  isAgentExecutionStrength: (value: string) => ["low", "medium", "high"].includes(value),
  updateAgentExecutionSettings: vi.fn(),
  setAgentApprovalSettings: vi.fn(),
}));
vi.mock("@/shared/api/languageModels", () => ({
  getAgentLanguageModelBindings: vi.fn(), listLanguageModelProviders: vi.fn(), setAgentLanguageModelBinding: vi.fn(),
}));
const provider = { id: "p1", name: "Provider", endpoint: "https://example.test/v1", protocol: "openai-completions" as const, hasApiKey: true, models: [{ id: "model", name: "Model" }] };
const binding = { providerId: "p1", modelId: "model" };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listLanguageModelProviders).mockResolvedValue([provider]);
  vi.mocked(getAgentLanguageModelBindings).mockResolvedValue({ main: null, utility: null });
  vi.mocked(setAgentLanguageModelBinding).mockImplementation(async (_, next) => next);
});
async function select(name: string, option: string) {
  const user = userEvent.setup();
  const trigger = await screen.findByRole("button", { name });
  trigger.focus();
  await user.keyboard("[ArrowDown]");
  await user.click(await screen.findByRole("option", { name: option }));
}
describe("agent default model settings", () => {
  it("offers only two independent defaults, uses new catalog, and allows explicit sharing", async () => {
    render(<AgentSettings />);
    const main = await screen.findByRole("button", { name: "settings.agentModels.main" });
    const utility = screen.getByRole("button", { name: "settings.agentModels.utility" });
    expect(main).toHaveTextContent("settings.agentModels.unconfigured");
    expect(utility).toHaveTextContent("settings.agentModels.unconfigured");
    await select("settings.agentModels.main", "Model");
    await waitFor(() => expect(main).toHaveTextContent("Provider · Model"));
    expect(utility).toHaveTextContent("settings.agentModels.unconfigured");
    await select("settings.agentModels.utility", "Model");
    await waitFor(() => expect(utility).toHaveTextContent("Provider · Model"));
    expect(setAgentLanguageModelBinding).toHaveBeenNthCalledWith(1, "main", binding);
    expect(setAgentLanguageModelBinding).toHaveBeenNthCalledWith(2, "utility", binding);
    await select("settings.agentModels.main", "settings.agentModels.unconfigured");
    await waitFor(() => expect(main).toHaveTextContent("settings.agentModels.unconfigured"));
    expect(utility).toHaveTextContent("Provider · Model");
    expect(setAgentLanguageModelBinding).toHaveBeenLastCalledWith("main", null);
  });
  it("shows a failed save without silently changing the selection", async () => {
    vi.mocked(setAgentLanguageModelBinding).mockRejectedValueOnce(new Error("Save failed"));
    render(<AgentSettings />);
    const main = await screen.findByRole("button", { name: "settings.agentModels.main" });
    await select("settings.agentModels.main", "Model");
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("Save failed"));
    expect(main).toHaveTextContent("settings.agentModels.unconfigured");
  });
  it("groups duplicate model names by provider and searches model IDs without losing identity", async () => {
    const other = { ...provider, id: "p2", name: "Other", models: [{ id: "vendor/another-id", name: "Model" }] };
    vi.mocked(listLanguageModelProviders).mockResolvedValue([provider, other]);
    render(<AgentSettings />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "settings.agentModels.main" }));
    const search = await screen.findByRole("combobox", { name: "settings.agentModels.search" });
    expect(search).toHaveFocus();
    expect(within(screen.getByRole("group", { name: "Provider" })).getByRole("option", { name: "Model" })).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Other" })).getByRole("option", { name: "Model" })).toBeInTheDocument();
    await user.type(search, "another-id");
    expect(screen.queryByRole("group", { name: "Provider" })).not.toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Other" })).toBeInTheDocument();
    await user.keyboard("[Enter]");
    await waitFor(() => expect(setAgentLanguageModelBinding).toHaveBeenCalledWith("main", { providerId: "p2", modelId: "vendor/another-id" }));
    expect(screen.queryByRole("combobox", { name: "settings.agentModels.search" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "settings.agentModels.main" })).toHaveTextContent("Other · Model");
  });
  it("shows an empty search and Escape closes without changing the configured model", async () => {
    render(<AgentSettings />);
    const user = userEvent.setup();
    const trigger = await screen.findByRole("button", { name: "settings.agentModels.main" });
    await user.click(trigger);
    const search = await screen.findByRole("combobox", { name: "settings.agentModels.search" });
    await user.type(search, "no-such-model");
    expect(screen.getByRole("status")).toHaveTextContent("settings.agentModels.noMatches");
    await user.keyboard("[Enter][Escape]");
    expect(setAgentLanguageModelBinding).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "settings.agentModels.search" })).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

});
