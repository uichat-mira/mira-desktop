// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AudioInputs from "./AudioInputs";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock("@/shared/platform/desktopRuntime", async original => ({
  ...await original<typeof import("@/shared/platform/desktopRuntime")>(),
  getDesktopRuntime: () => ({ platform: "darwin" }),
}));
vi.mock("@/shared/api/speechInput", () => ({
  loadLocalLanguages: async () => ({ languages: ["zh_CN"] }),
  loadInput: async () => ({ engine: "api", localLanguage: "", baseUrl: "", modelId: "", language: "", deviceId: "" }),
}));

afterEach(() => { vi.unstubAllGlobals(); });

it("tracks hotplug and distinguishes unavailable, blocked and unlabelled inputs without recording", async () => {
  const permission = Object.assign(new EventTarget(), { state: "granted" });
  const enumerateDevices = vi.fn().mockResolvedValue([{ kind: "audiooutput" }]);
  const devices = Object.assign(new EventTarget(), { enumerateDevices, getUserMedia: vi.fn() });
  vi.stubGlobal("navigator", {mediaDevices: devices, permissions: {query: async () => permission}});
  const { unmount } = render(<AudioInputs />);
  await screen.findByText("settings.speech.noInput");
  enumerateDevices.mockResolvedValue([{kind:"audioinput",label:"OrayVirtualAudioDevice",deviceId:"input"}]);
  act(() => { devices.dispatchEvent(new Event("devicechange")); });
  expect(await screen.findByText("settings.speech.default")).toBeTruthy();
  await waitFor(() => expect(screen.queryByText("settings.speech.noInput")).toBeNull());
  permission.state = "denied";
  act(() => { permission.dispatchEvent(new Event("change")); });
  await screen.findByText("settings.speech.denied");
  expect(screen.queryByText("OrayVirtualAudioDevice")).toBeNull();
  permission.state = "prompt";
  enumerateDevices.mockResolvedValue([{kind:"audioinput",label:"",deviceId:""}]);
  act(() => { permission.dispatchEvent(new Event("change")); });
  await screen.findByText("settings.speech.permission");
  expect(devices.getUserMedia).not.toHaveBeenCalled();
  unmount();
  devices.dispatchEvent(new Event("devicechange"));
  await waitFor(() => expect(enumerateDevices).toHaveBeenCalledTimes(3));
});
