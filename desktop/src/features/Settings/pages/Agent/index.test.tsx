// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { test, vi, expect } from "vitest";
import AgentSettings from "./index";
import { getAgentBudgetSettings, updateAgentBudgetSettings } from "@/shared/api/agentBudget";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/api/agentBudget", () => ({getAgentBudgetSettings: vi.fn(), updateAgentBudgetSettings: vi.fn()}));
const defaults = {maxRequests:128};
const limits = {maxRequests:256};
test("loads Host settings, rejects invalid values and saves new budget", async () => {
  vi.mocked(getAgentBudgetSettings).mockResolvedValue({settings:defaults, defaults, limits});
  vi.mocked(updateAgentBudgetSettings).mockImplementation(async settings => ({settings,defaults,limits}));
  render(<AgentSettings />);
  const count = await screen.findByRole("spinbutton",{name:"settings.agent.requests"});
  expect(screen.queryByRole("spinbutton",{name:"settings.agent.seconds"})).not.toBeInTheDocument();
  const save = screen.getByRole("button",{name:"settings.agent.save"});
  expect(count).toHaveValue(128);
  expect(count).toHaveAttribute("min", "1");
  expect(count).toHaveAttribute("max", "256");
  expect(save.closest("section")).toBe(count.closest("section"));
  expect(save.closest("section")?.parentElement).toHaveClass("pt-6");
  expect(save).toBeDisabled();
  fireEvent.change(count,{target:{value:"257"}});
  expect(save).toBeDisabled();
  fireEvent.change(count,{target:{value:"16"}});
  expect(save).not.toBeDisabled();
  fireEvent.click(save);
  await waitFor(()=>expect(updateAgentBudgetSettings).toHaveBeenCalledWith({maxRequests:16}));
  expect(await screen.findByText("settings.agent.saved")).toBeInTheDocument();
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"settings.agent.reset"}));
  expect(count).toHaveValue(128);
  expect(save).not.toBeDisabled();
});

test("shows the load failure and does not expose an editable budget", async () => {
  vi.mocked(getAgentBudgetSettings).mockRejectedValueOnce(new Error("offline"));
  render(<AgentSettings />);
  expect(await screen.findByRole("alert")).toHaveTextContent("settings.agent.loadFailed");
  expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
});

test("keeps the draft on save failure and allows retry", async () => {
  vi.mocked(getAgentBudgetSettings).mockResolvedValue({ settings: defaults, defaults, limits });
  vi.mocked(updateAgentBudgetSettings).mockRejectedValueOnce(new Error("offline"));
  render(<AgentSettings />);
  const count = await screen.findByRole("spinbutton", { name: "settings.agent.requests" });
  fireEvent.change(count, { target: { value: "16" } });
  fireEvent.click(screen.getByRole("button", { name: "settings.agent.save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("settings.agent.saveFailed");
  expect(count).toHaveValue(16);
  expect(screen.getByRole("button", { name: "settings.agent.save" })).toBeEnabled();
});
