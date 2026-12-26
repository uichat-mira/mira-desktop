// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SpeechSettingsPage from "./index";
import { getSpeechSettings, getTtsVoices, previewSpeech, saveSpeechSettings, type SpeechSettings } from "@/shared/api/tts";

vi.mock("./AudioInputs", () => ({ default: () => null }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../components/SettingsPageLayout", () => ({ default: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/shared/api/tts", () => ({ getSpeechSettings: vi.fn(), saveSpeechSettings: vi.fn(), getTtsVoices: vi.fn(), previewSpeech: vi.fn() }));

const runtime = vi.hoisted(() => ({ platform: "darwin" }));
vi.mock("@/shared/platform/desktopRuntime", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/platform/desktopRuntime")>(),
  getDesktopRuntime: () => runtime,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("loads a saved voice and clears an unsaved secret when editing the endpoint", async () => {
  const settings = {
    selectedProviderId: "api_provider",
    api: { baseUrl: "https://old.invalid", hasApiKey: true, modelId: "model" },
    providers: [{ providerId: "api_provider", config: { voice: "nova" } }],
  } as SpeechSettings;
  vi.mocked(getSpeechSettings).mockResolvedValue(settings);
  vi.mocked(saveSpeechSettings).mockResolvedValue(settings);
  render(<SpeechSettingsPage />);
  await screen.findByDisplayValue("nova");
  const key = screen.getByPlaceholderText("settings.speech.savedKey");
  fireEvent.change(key, { target: { value: "new secret" } });
  fireEvent.change(screen.getByDisplayValue("https://old.invalid"), { target: { value: "https://new.invalid" } });
  expect(key).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "settings.speech.save" }));
  await waitFor(() => expect(saveSpeechSettings).toHaveBeenCalledExactlyOnceWith("api_provider", {
    api: { baseUrl: "https://new.invalid", modelId: "model", apiKey: undefined },
    config: { voice: "nova" },
  }));
});

it("cancels the pending preview when leaving speech settings", async () => {
  vi.mocked(getSpeechSettings).mockResolvedValue({
    selectedProviderId: "api_provider",
    api: { baseUrl: "https://old.invalid", hasApiKey: true, modelId: "model" },
    providers: [{ providerId: "api_provider", config: { voice: "nova" } }],
  } as SpeechSettings);
  vi.mocked(previewSpeech).mockReturnValueOnce(new Promise(() => {}));
  const { unmount } = render(<SpeechSettingsPage />);
  await screen.findByDisplayValue("nova");
  fireEvent.click(screen.getByRole("button", { name: "settings.speech.preview" }));
  unmount();
  expect(vi.mocked(previewSpeech).mock.calls[0][2].aborted).toBe(true);
  expect(saveSpeechSettings).not.toHaveBeenCalled();
});

it.each(["darwin", "win32"])("previews a system voice and stops playback on %s without saving", async platform => {
  runtime.platform = platform;
  const providerId = platform === "darwin" ? "macos_builtin" : "windows_builtin";
  const id = platform === "darwin" ? "Tingting" : "Microsoft Huihui Desktop";
  vi.mocked(getSpeechSettings).mockResolvedValue({
    selectedProviderId: providerId, api: { baseUrl: "", modelId: "", hasApiKey: false },
    providers: [{ providerId, config: { defaultVoice: id } }],
  } as SpeechSettings);
  vi.mocked(getTtsVoices).mockResolvedValue({ voices: [{ id, label: id, providerId }] });
  vi.mocked(previewSpeech).mockResolvedValue({ audio: "UklGRg==", mimeType: "audio/wav" });
  const play = vi.fn().mockResolvedValue(undefined);
  const pause = vi.fn();
  const revoke = vi.fn();
  vi.stubGlobal("Audio", class { play = play; pause = pause; });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:sample";
    static revokeObjectURL = revoke;
  });
  render(<SpeechSettingsPage />);
  const listen = await screen.findByRole("button", { name: "settings.speech.preview" });
  await waitFor(() => expect(listen).toBeEnabled());
  expect(previewSpeech).not.toHaveBeenCalled();
  expect(screen.queryByText(platform === "darwin" ? "settings.speech.windows" : "settings.speech.mac")).toBeNull();
  fireEvent.click(listen);
  fireEvent.click(await screen.findByRole("button", { name: "settings.speech.stop" }));
  expect(play).toHaveBeenCalledOnce();
  expect(pause).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith("blob:sample");
  expect(saveSpeechSettings).not.toHaveBeenCalled();
  let resolve!: (data: {audio: string; mimeType: string}) => void;
  vi.mocked(previewSpeech).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  fireEvent.click(listen);
  fireEvent.click(await screen.findByRole("button", { name: "settings.speech.generating" }));
  expect(vi.mocked(previewSpeech).mock.calls[1][2].aborted).toBe(true);
  resolve({ audio: "UklGRg==", mimeType: "audio/wav" });
  await Promise.resolve();
  expect(play).toHaveBeenCalledOnce();
});
