// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { getImageGenerationConfig, setImageGenerationEnabled, saveImageGenerationConfig } from "@/shared/api/tools";
import ImageConfigPanel from "./ImageConfigPanel";

vi.mock("@/shared/api/tools", () => ({
  getImageGenerationConfig: vi.fn(),
  setImageGenerationEnabled: vi.fn(),
  saveImageGenerationConfig: vi.fn(),
}));

it("turns generation off immediately without resaving credentials and restores the switch on reopen", async () => {
  let enabled = true;
  vi.mocked(getImageGenerationConfig).mockImplementation(async () => ({
    baseUrl:"https://example.invalid", modelId:"gpt-image-1", hasApiKey:true, enabled,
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
  expect(saveImageGenerationConfig).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
  view.unmount();
  render(<ImageConfigPanel onSaved={refresh} />);
  await waitFor(() => expect(toggle()).toBeEnabled());
  expect(toggle()).toHaveAttribute("aria-checked","false");
  fireEvent.click(toggle());
  await waitFor(() => expect(toggle()).toHaveAttribute("aria-checked","true"));
});

it("edits a model without reading a secret and requires a new key for a changed endpoint", async () => {
  const config = { baseUrl: "https://example.invalid", modelId: "old", hasApiKey: true, enabled: false };
  vi.mocked(getImageGenerationConfig).mockResolvedValue(config);
  vi.mocked(saveImageGenerationConfig).mockResolvedValue({ ...config, modelId: "new" });
  const view = render(<ImageConfigPanel onSaved={async () => {}} />);
  const model = await view.findByDisplayValue("old");
  const key = view.container.querySelector("input[type=password]")!;
  expect(key).toHaveValue("");
  fireEvent.change(model, { target: { value: "new" } });
  const save = view.container.querySelector("button:not([role=switch])")!;
  fireEvent.click(save);
  await waitFor(() => expect(saveImageGenerationConfig).toHaveBeenCalledWith({
    baseUrl: config.baseUrl, modelId: "new", apiKey: undefined,
  }));
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.change(key, { target: { value: "temporary" } });
  fireEvent.change(view.getByDisplayValue(config.baseUrl), { target: { value: "https://other.invalid" } });
  expect(key).toHaveValue("");
  expect(save).toBeDisabled();
});
