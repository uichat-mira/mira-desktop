// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import ProviderSettings from "./index";
import { message } from "@/shared/ui/Message";
import { listLanguageModelProviders, createLanguageModelProvider, updateLanguageModelProvider, deleteLanguageModelProvider, discoverLanguageModelProviders, testLanguageModelProvider } from "@/shared/api/languageModels";

vi.mock("@/shared/ui/Message", () => ({ message: { success: vi.fn(), error: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/api/languageModels", () => ({ listLanguageModelProviders: vi.fn(), createLanguageModelProvider: vi.fn(), updateLanguageModelProvider: vi.fn(), deleteLanguageModelProvider: vi.fn(), discoverLanguageModelProviders: vi.fn(), testLanguageModelProvider: vi.fn() }));
const provider: LanguageModelProvider = { id: "provider-1", name: "Custom API", endpoint: "https://example.test/v1", protocol: "openai-completions", hasApiKey: true, models: [] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(listLanguageModelProviders).mockResolvedValue([]);
  vi.mocked(createLanguageModelProvider).mockResolvedValue(provider);
  vi.mocked(updateLanguageModelProvider).mockImplementation(async (id, input) => ({ id, name: input.name, endpoint: input.endpoint, protocol: input.protocol, models: input.models, hasApiKey: input.apiKey === undefined || !!input.apiKey }));
  vi.mocked(deleteLanguageModelProvider).mockResolvedValue({ deleted: true });
  vi.mocked(discoverLanguageModelProviders).mockResolvedValue([{ id: "discovered", name: "Discovered" }]);
  vi.mocked(testLanguageModelProvider).mockResolvedValue({ text: "OK", stopReason: "stop", usage: { input: 5, output: 1, totalTokens: 6 } });
});
async function add(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "settings.providers.add" }));
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByRole("textbox", { name: "settings.providers.name" }), provider.name);
  await user.type(within(dialog).getByRole("textbox", { name: "settings.providers.endpoint" }), provider.endpoint);
  const apiKey = within(dialog).getByLabelText("settings.providers.apiKey");
  expect(apiKey).toHaveAttribute("type", "password");
  await user.type(apiKey, "fixture-key");
  await user.click(within(dialog).getByRole("button", { name: "settings.providers.add" }));
  return await screen.findByRole("dialog", { name: provider.name });
}
async function openExisting(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Custom API/ }));
  return screen.getByRole("dialog");
}
describe("independent language model settings", () => {
  it("starts empty and derives the protocol summary from the supported options", async () => {
    render(<ProviderSettings />);
    expect(await screen.findByRole("button", { name: "settings.providers.add" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("button", { name: /modelCount/ })).not.toBeInTheDocument();
    expect(screen.getByText("settings.providers.supportedProtocols · OpenAI (v1) / OpenAI (Responses) / Claude")).toBeInTheDocument();
    expect(listLanguageModelProviders).toHaveBeenCalledOnce();
  });
  it("creates a connection through the new API and never reloads its plaintext key", async () => {
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = await add(user);
    expect(createLanguageModelProvider).toHaveBeenCalledWith({ name: provider.name, endpoint: provider.endpoint, protocol: provider.protocol, apiKey: "fixture-key", models: [] });
    expect(within(dialog).getByLabelText("settings.providers.apiKey")).toHaveValue("");
    expect(within(dialog).getByLabelText("settings.providers.apiKey")).toHaveAttribute("placeholder", "settings.providers.retainKey");
    expect(screen.queryByDisplayValue("fixture-key")).not.toBeInTheDocument();
    expect(within(dialog).getByText("settings.providers.emptyModels")).toBeInTheDocument();
  });
  it("edits a model in the same dialog and saves through the new API", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([provider]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = await openExisting(user);
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.addModel" }));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.type(within(dialog).getByRole("textbox", { name: "settings.providers.modelId" }), "@cf/meta/model");
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.confirmDraft" }));
    expect(within(dialog).getByText("@cf/meta/model")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.save" }));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id, { name: provider.name, endpoint: provider.endpoint, protocol: provider.protocol, models: [{ id: "@cf/meta/model", name: "@cf/meta/model" }] });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await openExisting(user);
    expect(screen.getByText("@cf/meta/model")).toBeInTheDocument();
  });
  it("requires explicit key replacement or clearing when changing the protocol", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([provider]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = await openExisting(user);
    within(dialog).getByRole("combobox").focus();
    await user.keyboard("[ArrowDown]");
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["OpenAI (v1)", "OpenAI (Responses)", "Claude"]);
    await user.click(screen.getByRole("option", { name: "Claude" }));
    expect(within(dialog).getByRole("button", { name: "settings.providers.save" })).toBeDisabled();
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.clearKey" }));
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.save" }));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id, expect.objectContaining({ protocol: "anthropic-messages", apiKey: "" }));
  });
  it("confirms deletion, and surfaces load failure instead of showing a fake empty state", async () => {
    vi.mocked(listLanguageModelProviders).mockRejectedValueOnce(new Error("load failed")).mockResolvedValue([provider]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("load failed");
    expect(screen.queryByRole("button", { name: "settings.providers.add" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "settings.providers.retry" }));
    const dialog = await openExisting(user);
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.deleteProvider" }));
    expect(deleteLanguageModelProvider).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.deleteProvider" }));
    expect(deleteLanguageModelProvider).toHaveBeenCalledWith(provider.id);
    expect(screen.queryByRole("button", { name: /Custom API/ })).not.toBeInTheDocument();
  });
  it("discovers into the editable catalog and invokes a saved model only on demand", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{ ...provider, models: [{ id: "saved", name: "Saved" }] }]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = await openExisting(user);
    expect(discoverLanguageModelProviders).not.toHaveBeenCalled();
    expect(testLanguageModelProvider).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.discover" }));
    expect(await within(dialog).findByText("Discovered")).toBeInTheDocument();
    expect(within(dialog).getByText("Saved")).toBeInTheDocument();
    const tests = within(dialog).getAllByRole("button", { name: "settings.providers.testModel" });
    expect(tests[1]).toBeDisabled();
    await user.click(tests[0]);
    expect(testLanguageModelProvider).toHaveBeenCalledWith(provider.id, "saved");
    expect(message.success).toHaveBeenCalledWith("saved · settings.providers.testSucceeded · 6 tokens");
    expect(within(dialog).queryByRole("status")).not.toBeInTheDocument();
    expect(updateLanguageModelProvider).not.toHaveBeenCalled();
  });

  it("reports a failed model test through the global Message without adding an inline error", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{ ...provider, models: [{ id: "saved", name: "Saved" }] }]);
    vi.mocked(testLanguageModelProvider).mockRejectedValueOnce(new Error("Model returned no text"));
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = await openExisting(user);
    await user.click(within(dialog).getByRole("button", { name: "settings.providers.testModel" }));
    expect(message.error).toHaveBeenCalledWith("saved · Model returned no text");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(message.success).not.toHaveBeenCalled();
  });

});
