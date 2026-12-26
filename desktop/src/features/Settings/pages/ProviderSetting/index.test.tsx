// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import ProviderSettings from "./index";
import { message } from "@/shared/ui/Message";
import { resolveCatalog, listPiTemplates, testModelVision, listLanguageModelProviders, createLanguageModelProvider, updateLanguageModelProvider, deleteLanguageModelProvider, discoverLanguageModelProviders, testLanguageModelProvider } from "@/shared/api/languageModels";

vi.mock("@/shared/ui/Message", () => ({ message: { success: vi.fn(), error: vi.fn() } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/api/languageModels", () => ({ resolveCatalog: vi.fn(), listPiTemplates: vi.fn(), testModelVision: vi.fn(), listLanguageModelProviders: vi.fn(), createLanguageModelProvider: vi.fn(), updateLanguageModelProvider: vi.fn(), deleteLanguageModelProvider: vi.fn(), discoverLanguageModelProviders: vi.fn(), testLanguageModelProvider: vi.fn() }));
const provider: LanguageModelProvider = { id: "provider-1", name: "Custom API", endpoint: "https://example.test/v1", protocol: "openai-completions", hasApiKey: true, models: [] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(resolveCatalog).mockResolvedValue({});
  vi.mocked(listPiTemplates).mockResolvedValue({"openai-completions":["deepseek/deepseek-flash"],"openai-responses":[],"anthropic-messages":[]});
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
  it.each(["responses", "chat/completions/"])("corrects an official %s URL before discovery", async path => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{ ...provider, protocol: "openai-responses", endpoint: "https://api.openai.com/v1/" + path }]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const form = within(await openExisting(user));
    expect(form.getByRole("button", { name: "settings.providers.discover" })).toBeDisabled();
    const save = form.getByRole("button", { name: "settings.providers.save" });
    expect(save).toBeDisabled();
    await user.click(form.getByRole("button", { name: "settings.providers.fixOpenaiEndpoint" }));
    expect(form.getByLabelText("settings.providers.endpoint")).toHaveValue("https://api.openai.com/v1");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id, expect.objectContaining({ endpoint: "https://api.openai.com/v1" }));
    expect(discoverLanguageModelProviders).not.toHaveBeenCalled();
  });
  it("starts empty and derives the protocol summary from the supported options", async () => {
    render(<ProviderSettings />);
    expect(await screen.findByRole("button", { name: "settings.providers.add" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("button", { name: /modelCount/ })).not.toBeInTheDocument();
    expect(screen.getByText("settings.providers.supportedProtocols · OpenAI (v1) / OpenAI (Responses) / Claude / Cloudflare Workers AI")).toBeInTheDocument();
    expect(listLanguageModelProviders).toHaveBeenCalledOnce();
  });
  it("creates a Workers AI preset using an account ID and the existing chat protocol", async () => {
    const user = userEvent.setup();
    render(<ProviderSettings />);
    await user.click(await screen.findByRole("button", { name: "settings.providers.add" }));
    const form = within(screen.getByRole("dialog"));
    form.getByRole("combobox").focus();
    await user.keyboard("[ArrowDown]");
    await user.click(screen.getByRole("option", { name: "Cloudflare Workers AI" }));
    const submit = form.getByRole("button", { name: "settings.providers.add" });
    await user.type(form.getByLabelText("Account ID"), "abc");
    expect(submit).toBeDisabled();
    await user.type(form.getByLabelText("Account ID"), "0".repeat(29));
    await user.type(form.getByLabelText("API Token"), "fixture-key");
    await user.click(submit);
    expect(createLanguageModelProvider).toHaveBeenCalledWith({
      name: "Cloudflare Workers AI", protocol: "openai-completions", apiKey: "fixture-key",
      endpoint: "https://api.cloudflare.com/client/v4/accounts/abc" + "0".repeat(29) + "/ai/v1", models: [],
    });
  });
  it("recognizes existing Workers AI accounts and merges the local catalog without overwriting custom entries", async () => {
    const id = "a".repeat(32);
    const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + id + "/ai/v1/";
    const manual = { id: "@cf/custom", name: "My model" };
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{ ...provider, endpoint, models: [manual] }]);
    vi.mocked(discoverLanguageModelProviders).mockResolvedValue([{ ...manual, name: "Original" }, { id: "new", name: "New" }]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const form = within(await openExisting(user));
    expect(form.getByLabelText("Account ID")).toHaveValue(id);
    await user.click(form.getByRole("button", { name: "settings.providers.importPiModels" }));
    await user.click(form.getByRole("button", { name: "settings.providers.save" }));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id, {
      name: provider.name, protocol: provider.protocol, endpoint, models: [manual, { id: "new", name: "New" }],
    });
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
  it("tests vision only on demand and preserves Pi capabilities through discovery", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{...provider,models:[{id:"relay",name:"Relay"}]}]);
    vi.mocked(testModelVision).mockResolvedValue({text:"RGBRGB",stopReason:"stop",usage:{input:1,output:1,totalTokens:2}});
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = within(await openExisting(user));
    const button = (name:string) => dialog.getByRole("button",{name:"settings.providers."+name});
    expect(testModelVision).not.toHaveBeenCalled();
    await user.click(button("testVision"));
    expect(testModelVision).toHaveBeenCalledWith(provider.id,"relay");
    await user.click(button("editModel"));
    await user.click(dialog.getByRole("checkbox",{name:"settings.providers.vision"}));
    { const name="reasoning",choice="unsupported";
      dialog.getByRole("combobox",{name:"settings.providers."+name}).focus();
      await user.keyboard("[ArrowDown]");
      await user.click(screen.getByRole("option",{name:"settings.providers."+choice}));
    }
    await user.click(dialog.getByText("settings.providers.advanced"));
    await user.click(button("piTemplate"));
    await user.click(await screen.findByRole("option",{name:"deepseek/deepseek-flash"}));
    await user.click(button("confirmDraft"));
    vi.mocked(discoverLanguageModelProviders).mockResolvedValue([{id:"relay",name:"Other",discovered:{input:["text"]}}]);
    await user.click(button("discover"));
    await user.click(button("save"));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id,expect.objectContaining({
      models:[{id:"relay",name:"Relay",piTemplate:"deepseek/deepseek-flash",input:["text","image"],reasoning:false,discovered:{input:["text"]}}],
    }));
  });
  it("applies a passing probe to the draft only and saves after confirmation",async()=>{
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{...provider,models:[{id:"alias",name:"Relay"}]}]);
    vi.mocked(testModelVision).mockResolvedValue({text:"YRGGRB",stopReason:"stop",usage:{input:1,output:1,totalTokens:2}});
    const user=userEvent.setup();
    render(<ProviderSettings/>);
    const dialog=within(await openExisting(user));
    const button=(name:string)=>dialog.getByRole("button",{name:"settings.providers."+name});
    await user.click(button("testVision"));
    await user.click(button("applyVision"));
    expect(updateLanguageModelProvider).not.toHaveBeenCalled();
    expect(button("testVision")).toBeDisabled();
    expect(button("testModel")).toBeDisabled();
    await user.click(button("save"));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id,expect.objectContaining({models:[{id:"alias",name:"Relay",input:["text","image"]}]}));
  });

  it("expands beside the model, shows inherited values and clears manual overrides",async()=>{
    const info={vision:true,reasoning:true,levels:["low","high"] as ("low"|"high")[],contextWindow:1048576,maxTokens:8192,
      sources:{input:"catalog",reasoning:"catalog",maxTokens:"catalog",contextWindow:"catalog"} as const};
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{...provider,models:[{id:"alias",name:"Relay",reasoning:true,contextWindow:131072,piTemplate:"deepseek/deepseek-flash"}],resolved:{alias:{...info,contextWindow:131072}}}]);
    vi.mocked(resolveCatalog).mockResolvedValue({alias:info});
    const user=userEvent.setup();
    render(<ProviderSettings/>);
    const dialog=within(await openExisting(user));
    const button=(name:string)=>dialog.getByRole("button",{name:"settings.providers."+name});
    expect(dialog.getByText(/128K/)).toBeInTheDocument();
    await user.click(button("editModel"));
    expect(button("editModel")).toHaveAttribute("aria-expanded","true");
    await user.click(button("resetCapabilities"));
    expect(await dialog.findByPlaceholderText("1M")).toBeInTheDocument();
    expect(dialog.getByRole("checkbox",{name:"settings.providers.vision"})).toBeChecked();
    await user.click(button("confirmDraft"));
    await user.click(button("save"));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id,expect.objectContaining({models:[{id:"alias",name:"Relay"}]}));
  });

  it("drops discovered limits in the editor when the endpoint changes", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{ ...provider, models: [
      { id: "relay", name: "Relay", discovered: { contextWindow: 131072 } },
    ] }]);
    vi.mocked(resolveCatalog).mockImplementation(async ({models}) => ({
      relay: { vision: false, reasoning: false, levels: [], contextWindow: models[0].discovered?.contextWindow ?? 8192,
        sources: {input:"unknown", reasoning:"unknown", maxTokens:"unknown", contextWindow:"catalog"} },
    }));
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = within(await openExisting(user));
    await user.click(dialog.getByRole("button", { name: "settings.providers.editModel" }));
    expect(await dialog.findByPlaceholderText("128K")).toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "settings.providers.editModel" }));
    const endpoint = dialog.getByRole("textbox", { name: "settings.providers.endpoint" });
    await user.type(endpoint, "/other");
    expect(endpoint).toHaveValue(provider.endpoint + "/other");
    await user.click(dialog.getByRole("button", { name: "settings.providers.editModel" }));
    expect(await dialog.findByPlaceholderText("8K")).toBeInTheDocument();
  });

  it("validates model limits and persists numeric overrides", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([provider]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = within(await openExisting(user));
    await user.click(dialog.getByRole("button", {name:"settings.providers.addModel"}));
    await user.type(dialog.getByLabelText("settings.providers.modelId"),"relay");
    await user.type(dialog.getByLabelText("settings.providers.contextWindow"),"128K");
    const output = dialog.getByLabelText("settings.providers.maxTokens");
    await user.type(output,"131072");
    const confirm = dialog.getByRole("button",{name:"settings.providers.confirmDraft"});
    expect(confirm).toBeDisabled();
    await user.clear(output);
    await user.type(output,"64k");
    await user.click(confirm);
    await user.click(dialog.getByRole("button",{name:"settings.providers.save"}));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id, expect.objectContaining({
      models:[{id:"relay",name:"relay",contextWindow:131072,maxTokens:65536}],
    }));
  });
  it("requires explicit key replacement or clearing when changing the protocol", async () => {
    vi.mocked(listLanguageModelProviders).mockResolvedValue([provider]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = await openExisting(user);
    within(dialog).getByRole("combobox").focus();
    await user.keyboard("[ArrowDown]");
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["OpenAI (v1)", "OpenAI (Responses)", "Claude", "Cloudflare Workers AI"]);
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

  it("keeps saved models testable on unchanged discovery and flags actual capability changes", async () => {
    const saved = { id: "relay", name: "Custom", discovered: { reasoning: false, contextWindow: 8192 } };
    vi.mocked(listLanguageModelProviders).mockResolvedValue([{ ...provider, models: [saved] }]);
    const found = { id: "relay", name: "Remote" };
    vi.mocked(discoverLanguageModelProviders)
      .mockResolvedValueOnce([found])
      .mockResolvedValueOnce([{ ...found, discovered: { contextWindow: 8192, reasoning: false } }])
      .mockResolvedValueOnce([{ ...found, discovered: { reasoning: true } }])
      .mockResolvedValueOnce([{ ...found, discovered: { reasoning: false } }])
      .mockResolvedValueOnce([{ ...found, discovered: { reasoning: true } }]);
    const user = userEvent.setup();
    render(<ProviderSettings />);
    const dialog = within(await openExisting(user));
    const button = (name: string) => dialog.getByRole("button", { name: "settings.providers." + name });
    for (let i = 0; i < 2; i++) {
      await user.click(button("discover"));
      expect(button("testModel")).toBeEnabled();
      expect(button("testVision")).toBeEnabled();
      expect(dialog.queryByText("settings.providers.draft")).toBeNull();
    }
    await user.click(button("discover"));
    expect(button("testModel")).toBeDisabled();
    expect(button("testVision")).toBeDisabled();
    await user.click(button("discover"));
    expect(button("testModel")).toBeEnabled();
    await user.click(button("discover"));
    await user.click(button("save"));
    expect(updateLanguageModelProvider).toHaveBeenCalledWith(provider.id, expect.objectContaining({
      models: [{ ...saved, discovered: { reasoning: true, contextWindow: 8192 } }],
    }));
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
