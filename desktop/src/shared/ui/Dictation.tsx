import { useLayoutEffect, useRef, useState } from "react";
import { Mic, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { type SpeechInput, transcribe } from "@/shared/api/speechInput";
import { Button } from "./Button";
import { message } from "./Message";

type Session = { controller: AbortController; recorder?: MediaRecorder; timer?: number; submit?: boolean };
function release(session: Session) {
  window.clearTimeout(session.timer);
  const recorder = session.recorder;
  if (!recorder) return;
  session.recorder = undefined;
  if (recorder.state !== "inactive") recorder.stop();
  recorder.stream.getTracks().forEach(track => {
    track.onended = null;
    track.stop();
  });
}

export default function Dictation({ settings, onText, test = false }: {
  settings: SpeechInput;
  onText: (text: string) => void;
  test?: boolean;
}) {
  const { t } = useTranslation();
  const active = useRef<Session | null>(null);
  const [phase, setPhase] = useState<"idle" | "opening" | "recording" | "recognizing">("idle");
  function cancel() {
    const session = active.current;
    active.current = null;
    if (session) {
      session.controller.abort();
      release(session);
    }
  }
  useLayoutEffect(() => {
    const dismiss = () => { cancel(); setPhase("idle"); };
    window.addEventListener("pagehide", dismiss);
    return () => { window.removeEventListener("pagehide", dismiss); cancel(); };
  }, []);

  async function start() {
    if (active.current) return;
    const session: Session = { controller: new AbortController() };
    const { signal } = session.controller;
    active.current = session;
    setPhase("opening");
    function fail(reason: string) {
      if (signal.aborted) return;
      cancel();
      setPhase("idle");
      message.error(reason);
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: settings.deviceId ? { deviceId: { exact: settings.deviceId } } : true,
      });
      if (signal.aborted) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      } catch (error) {
        stream.getTracks().forEach(track => track.stop());
        throw error;
      }
      session.recorder = recorder;
      const chunks: Blob[] = [];
      let size = 0;
      stream.getTracks().forEach(track => {
        track.onended = () => fail(t("settings.speech.noInput"));
      });
      recorder.onerror = () => fail(t("settings.speech.inputError"));
      recorder.ondataavailable = event => {
        if (signal.aborted) return;
        size += event.data.size;
        if (size > 25 * 1024 * 1024) return fail(t("settings.speech.tooLong"));
        chunks.push(event.data);
      };
      recorder.onstop = async () => {
        if (signal.aborted) return;
        if (!session.submit || !size) return fail(t("settings.speech.inputError"));
        try {
          const text = await transcribe(new Blob(chunks, { type: "audio/webm" }), settings, signal);
          if (signal.aborted) return;
          onText(text);
          active.current = null;
          setPhase("idle");
        } catch (error) {
          fail(error instanceof Error ? error.message : t("settings.speech.sttError"));
        }
      };
      recorder.start(1000);
      session.timer = window.setTimeout(() => fail(t("settings.speech.tooLong")), 15 * 60 * 1000);
      setPhase("recording");
    } catch (error) {
      const name = error instanceof DOMException || error instanceof Error ? error.name : "";
      fail(t(name === "NotAllowedError" ? "settings.speech.denied" :
        ["NotFoundError", "OverconstrainedError"].includes(name) ? "settings.speech.noInput" : "settings.speech.inputError"));
    }
  }

  const target = settings.engine === "macos" ? t("settings.speech.localNote") : t("settings.speech.target", { url: settings.baseUrl + "/audio/transcriptions" });
  const label = t(test ? "settings.speech.testMic" : "settings.speech.input");
  const style = "rounded-lg p-2 hover:bg-black/5 dark:hover:bg-white/10";
  if (phase === "idle" && test) return (
    <Button size="sm" title={label + " · " + target} onClick={start}><Mic size={16} />{label}</Button>
  );
  if (phase === "idle") return (
    <button type="button" className={style + " inline-flex items-center gap-1"} title={label + " · " + target}
      aria-label={label} onClick={start}><Mic size={16} /></button>
  );
  return <span className="inline-flex items-center gap-1 text-xs" title={target}>
    {phase === "recording" ? <button type="button" className={style + " flex items-center gap-1 text-red-500"}
      onClick={() => {
        const session = active.current;
        if (!session) return;
        session.submit = true;
        setPhase("recognizing");
        release(session);
      }}><Square size={14} />{t("settings.speech.finish")}</button>
      : <span role="status">{t(phase === "opening" ? "settings.speech.opening" : "settings.speech.recognizing")}</span>}
    <button type="button" aria-label={t("settings.speech.cancelInput")} className={style}
      onClick={() => { cancel(); setPhase("idle"); }}><X size={16} /></button>
  </span>;
}
