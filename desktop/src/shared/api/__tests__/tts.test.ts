import { expect, it, vi } from "vitest";
import { get, post, put } from "@/shared/lib/request";
import { createTtsSynthesis, getSpeechSettings, saveSpeechSettings } from "../tts";

vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));

it("saves the selected voice and endpoint together and sends only text for playback", async () => {
  await getSpeechSettings();
  expect(get).toHaveBeenCalledWith("/speech/settings");
  const payload = { config: { voice: "nova" }, api: { baseUrl: "https://example.invalid", modelId: "test" } };
  await saveSpeechSettings("api_provider", payload);
  expect(put).toHaveBeenCalledExactlyOnceWith("/speech/settings/api_provider", payload);
  await createTtsSynthesis({ text: "hello" });
  expect(post).toHaveBeenCalledWith("/speech/syntheses", { text: "hello" }, { timeout: 0 });
});
