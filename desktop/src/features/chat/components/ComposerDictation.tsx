import { useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { Mic } from "lucide-react";
import { useTranslation } from "react-i18next";
import { loadInput, SPEECH_INPUT_UPDATED, type SpeechInput } from "@/shared/api/speechInput";
import Dictation from "@/shared/ui/Dictation";
import { message } from "@/shared/ui/Message";

// Use the editor's native input path so mention display names keep their underlying markup.
export function insertTranscript(input: HTMLTextAreaElement | null, text: string) {
  if (!input || input.disabled) return;
  // React Mentions clears its selection on blur while the microphone button is focused.
  flushSync(() => {
    input.focus();
    input.ownerDocument.dispatchEvent(new Event("selectionchange"));
  });
  input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
}

export function ComposerDictation({ inputRef }: { inputRef: RefObject<HTMLTextAreaElement> }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<SpeechInput>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let generation = 0;
    async function refresh() {
      const id = ++generation;
      try {
        const value = await loadInput();
        if (id === generation) {
          setFailed(false);
          setSettings(value);
        }
      } catch {
        if (id === generation) {
          setSettings(undefined);
          setFailed(true);
        }
      }
    }
    void refresh();
    window.addEventListener(SPEECH_INPUT_UPDATED, refresh);
    return () => {
      generation++;
      window.removeEventListener(SPEECH_INPUT_UPDATED, refresh);
    };
  }, [retry]);
  if (!settings || (settings.engine === "macos" ? !settings.localLanguage : !settings.baseUrl)) {
    const hint = t(failed ? "settings.speech.sttError" : "settings.speech.setupInput");
    return <button type="button" title={hint} className="p-2 text-text-secondary" onClick={() => {
      message.error(hint);
      setRetry(value => value + 1);
    }}><Mic size={16} /></button>;
  }
  return <Dictation key={settings.revision} settings={settings} onText={text => insertTranscript(inputRef.current, text)} />;
}
