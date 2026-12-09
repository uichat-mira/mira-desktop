// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { test, vi, expect } from "vitest";
import AgentSettings from "./index";
import { getAgentBudgetSettings, updateAgentBudgetSettings } from "@/shared/api/agentBudget";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/shared/api/agentBudget", () => ({getAgentBudgetSettings: vi.fn(), updateAgentBudgetSettings: vi.fn()}));
const defaults = {maxRequests:32,maxWallSeconds:300};
const limits = {maxRequests:256,maxWallSeconds:300};
test("loads Host settings, rejects invalid values and saves new budget", async () => {
  vi.mocked(getAgentBudgetSettings).mockResolvedValue({settings:defaults, defaults, limits});
  vi.mocked(updateAgentBudgetSettings).mockImplementation(async settings => ({settings,defaults,limits}));
  render(<AgentSettings />);
  const count = await screen.findByRole("spinbutton",{name:"settings.agent.requests"});
  const duration = screen.getByRole("spinbutton",{name:"settings.agent.seconds"});
  const save = screen.getByRole("button",{name:"settings.agent.save"});
  expect(count).toHaveValue(32);
  expect(duration).toHaveValue(300);
  expect(save).toBeDisabled();
  fireEvent.change(count,{target:{value:"257"}});
  expect(save).toBeDisabled();
  fireEvent.change(count,{target:{value:"16"}});
  fireEvent.change(duration,{target:{value:"90"}});
  expect(save).not.toBeDisabled();
  fireEvent.click(save);
  await waitFor(()=>expect(updateAgentBudgetSettings).toHaveBeenCalledWith({maxRequests:16,maxWallSeconds:90}));
  expect(await screen.findByText("settings.agent.saved")).toBeInTheDocument();
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("button",{name:"settings.agent.reset"}));
  expect(count).toHaveValue(32);
  expect(duration).toHaveValue(300);
  expect(save).not.toBeDisabled();
});
