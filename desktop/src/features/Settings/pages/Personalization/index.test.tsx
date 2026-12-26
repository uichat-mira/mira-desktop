// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/shared/i18n";
import PersonalizationSettings from "./index";

const memoryApi = vi.hoisted(() => ({
  getMemoryOverview: vi.fn(),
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
