// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/shared/i18n";
import PersonalizationSettings from "./index";

const memoryApi = vi.hoisted(() => ({
  getMemoryOverview: vi.fn(),
  getMemoryEmbedding: vi.fn(),
  saveMemoryEmbedding: vi.fn(),
  updateMemorySettings: vi.fn(),
  setAutoRemember: vi.fn(),
}));
vi.mock("@/shared/api/memory", () => memoryApi);
const initial = i18n.language;
afterAll(async () => {
  await i18n.changeLanguage(initial);
});
beforeEach(async () => {
  await i18n.changeLanguage("en-US");
  vi.clearAllMocks();
  memoryApi.getMemoryEmbedding.mockResolvedValue({ provider: "builtin", model: "bge-small-zh-v1.5" });
});
describe("Personalization", () => {
  it("keeps the two switches and leaves the single record list on the Memory page", async () => {
    const overview = {
      enabled: true,
      autoRemember: false,
      records: [{ content: "private note" }],
    };
    memoryApi.getMemoryOverview.mockResolvedValue(overview);
    memoryApi.setAutoRemember.mockResolvedValue({ ...overview, autoRemember: true });
    memoryApi.updateMemorySettings.mockResolvedValue({
      ...overview,
      enabled: false,
      autoRemember: true,
    });
    render(<PersonalizationSettings />);
    expect(screen.getByLabelText("Nickname")).toBeInTheDocument();
    const main = screen.getByRole("switch", { name: "Enable memory" });
    const auto = screen.getByRole("switch", { name: "Remember preferences automatically" });
    await waitFor(() => expect(auto).toBeEnabled());
    expect(screen.queryByText("Manage")).toBeNull();
    expect(screen.queryByText("private note")).toBeNull();
    await userEvent.click(auto);
    expect(memoryApi.setAutoRemember).toHaveBeenCalledWith(true);
    await userEvent.click(main);
    expect(memoryApi.updateMemorySettings).toHaveBeenCalledWith(false);
    expect(auto).toBeDisabled();
    expect(auto).toHaveAttribute("aria-checked", "true");
  });
  it("requires separate consent, resets it on target change and revokes without another key", async () => {
    const user = userEvent.setup();
    memoryApi.getMemoryOverview.mockResolvedValue({ enabled: true, records: [] });
    memoryApi.saveMemoryEmbedding.mockImplementation(async ({ credential, ...value }) => value);
    render(<PersonalizationSettings />);
    await user.click(await screen.findByRole("button", { name: "Use cloud" }));
    const grant = screen.getByRole("checkbox", { name: /private memories/ });
    const save = screen.getByRole("button", { name: "Authorize and switch" });
    await user.type(screen.getByLabelText("Cloudflare account ID"), "a".repeat(32));
    await user.type(screen.getByLabelText("Memory API key"), "private-test-key");
    expect(save).toBeDisabled();
    await user.click(grant);
    expect(save).toBeEnabled();
    await user.type(screen.getByLabelText("Model ID"), "-new");
    expect(grant).not.toBeChecked();
    expect(save).toBeDisabled();
    expect(memoryApi.saveMemoryEmbedding).not.toHaveBeenCalled();
    await user.click(grant);
    await user.click(save);
    expect(memoryApi.saveMemoryEmbedding).toHaveBeenCalledWith(expect.objectContaining({
      allowCloudTextEgress: true, credential: "private-test-key", model: "@cf/baai/bge-m3-new",
    }));
    expect(screen.queryByDisplayValue("private-test-key")).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Revoke and use on device" }));
    expect(memoryApi.saveMemoryEmbedding).toHaveBeenLastCalledWith({ provider: "builtin" });
    expect(await screen.findByRole("button", { name: "Use cloud" })).toBeEnabled();
  });

  it("does not opt a disabled legacy account in", async () => {
    memoryApi.getMemoryOverview.mockResolvedValue({ enabled: false, records: [] });
    render(<PersonalizationSettings />);
    await screen.findByText(/Upgrade the existing profile/);
    expect(screen.getByRole("switch", { name: "Enable memory" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(memoryApi.setAutoRemember).not.toHaveBeenCalled();
  });
});
