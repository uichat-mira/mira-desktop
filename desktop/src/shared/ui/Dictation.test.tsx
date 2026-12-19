// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { transcribe } from "@/shared/api/speechInput";
import Dictation from "./Dictation";
import { message } from "./Message";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./Message", () => ({ message: { error: vi.fn() } }));
vi.mock("@/shared/api/speechInput", () => ({ transcribe: vi.fn() }));
const settings = { engine: "api" as const, localLanguage: "", baseUrl: "https://voice.invalid", modelId: "stt", deviceId: "mic", language: "zh", revision: 1, hasApiKey: false };
const click = (key: string) => fireEvent.click(screen.getByRole("button", { name: "settings.speech." + key }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function setup() {
  const track = { stop: vi.fn(), onended: () => {} };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", class {
    stream = stream;
    state = "inactive";
    onstop = () => {};
    ondataavailable = (_event: { data: Blob }) => {};
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable({ data: new Blob(["audio"]) });
        this.onstop();
      });
    }
  });
  const onText = vi.fn();
  const view = render(<Dictation settings={settings} onText={onText} />);
  return { track, getUserMedia, onText, ...view };
}

it("releases late permission grants and never submits cancelled audio", async () => {
  const { track, getUserMedia } = setup();
  click("input");
  click("cancelInput");
  await act(async () => {});
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: "mic" } } });
  click("input");
  await screen.findByText("settings.speech.finish");
  click("cancelInput");
  await act(async () => {});
  expect(track.stop).toHaveBeenCalledTimes(2);
  expect(transcribe).not.toHaveBeenCalled();
});

it("releases before the response and drops late text after unmount", async () => {
  const { track, onText, unmount } = setup();
  let resolve!: (text: string) => void;
  vi.mocked(transcribe).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  click("input");
  await screen.findByText("settings.speech.finish");
  click("finish");
  await act(async () => {});
  expect(track.stop).toHaveBeenCalledOnce();
  expect(transcribe).toHaveBeenCalledOnce();
  unmount();
  expect(vi.mocked(transcribe).mock.calls[0]![2].aborted).toBe(true);
  await act(async () => { resolve("迟到"); });
  expect(track.stop).toHaveBeenCalledOnce();
  expect(onText).not.toHaveBeenCalled();
});

it("recovers after denial, disconnected input and network failure", async () => {
  const { track, getUserMedia, onText } = setup();
  getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  click("input");
  await act(async () => {});
  expect(message.error).toHaveBeenCalledWith("settings.speech.denied");
  click("input");
  await screen.findByText("settings.speech.finish");
  act(() => track.onended());
  expect(transcribe).not.toHaveBeenCalled();
  vi.mocked(transcribe).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("你好");
  for (let i = 0; i < 2; i++) {
    click("input");
    await screen.findByText("settings.speech.finish");
    click("finish");
    await act(async () => {});
  }
  expect(message.error).toHaveBeenCalledWith("offline");
  expect(onText).toHaveBeenCalledExactlyOnceWith("你好");
});
