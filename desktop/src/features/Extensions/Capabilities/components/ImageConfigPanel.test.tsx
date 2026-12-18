// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { getMicroAppProviderConfig, setImageGenerationEnabled, saveMicroAppProviderConfig } from "@/shared/api/modelSettings";
import ImageConfigPanel from "./ImageConfigPanel";

vi.mock("@/shared/api/modelSettings", () => ({
  getMicroAppProviderConfig: vi.fn(),
  setImageGenerationEnabled: vi.fn(),
  saveMicroAppProviderConfig: vi.fn(),
}));

it("turns generation off immediately without resaving credentials and restores the switch on reopen", async () => {
  let enabled = true;
  vi.mocked(getMicroAppProviderConfig).mockImplementation(async () => ({
    app:"image_generation",kind:"openai-compatible",baseUrl:"https://example.invalid",modelId:"gpt-image-1",apiKey:"fixture",updatedAt:"",enabled,
  }));
  vi.mocked(setImageGenerationEnabled).mockImplementation(async value => {
    enabled = value;
    return {enabled};
  });
  const refresh = vi.fn(async () => {});
  const view = render(<ImageConfigPanel onSaved={refresh} />);
  const toggle = () => screen.getByRole("switch");
  await waitFor(() => expect(toggle()).toHaveAttribute("aria-checked","true"));
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle()).toHaveAttribute("aria-checked","false"));
  expect(setImageGenerationEnabled).toHaveBeenCalledWith(false);
  expect(saveMicroAppProviderConfig).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
  view.unmount();
  render(<ImageConfigPanel onSaved={refresh} />);
  await waitFor(() => expect(toggle()).toBeEnabled());
  expect(toggle()).toHaveAttribute("aria-checked","false");
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle()).toHaveAttribute("aria-checked","true"));
});
