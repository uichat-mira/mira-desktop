import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

type Speaker = "user" | "assistant";
type Bubble = { speaker: Speaker; prefix: string; body: string; separator: string };

// Only the two explicit speaker markers from the prompt contract start a
// bubble. Keep arbitrary leading prose and exact separators outside the edits.
function readExamples(text: string) {
  const bubbles: Bubble[] = [];
  let original = "";
  let start = 0;
  const finish = (end: number) => {
    const last = bubbles.at(-1);
    if (last) last.body = text.slice(start, end);
    else original = text.slice(start, end);
  };
  for (const match of text.matchAll(/(^|\r\n|\n|\r)(\{\{(user|char)\}\}[:：] ?)/g)) {
    finish(match.index);
    bubbles.push({
      speaker: match[3] === "user" ? "user" : "assistant",
      separator: match[1], prefix: match[2], body: "",
    });
    start = match.index + match[0].length;
  }
  finish(text.length);
  return { original, bubbles };
}

interface RoleExamplesProps {
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}

export default function RoleExamples({ value, onChange, children }: RoleExamplesProps) {
  const t = useRoleTranslation();
  const [mode, setMode] = useState<"raw" | "bubbles">("raw");
  const { original, bubbles } = mode === "bubbles" ? readExamples(value) : { original: "", bubbles: [] };

  function update(next: Bubble[]) {
    onChange(original + next.map(({ prefix, body }, index) =>
      bubbles[index].separator + prefix + body,
    ).join(""));
  }

  function move(index: number, offset: number) {
    const next = [...bubbles];
    const other = index + offset;
    [next[index], next[other]] = [next[other], next[index]];
    update(next);
  }

  function add(speaker: Speaker) {
    const newline = value.endsWith("\r") ? "\r\n" : value.match(/\r\n|\n|\r/)?.[0] ?? "\n";
    onChange(value + (value ? newline : "") + (speaker === "user" ? "{{user}}: " : "{{char}}: "));
  }

  return (
    <div className="min-w-0 space-y-3 py-2">
      <SegmentedTabs<"raw" | "bubbles"> size="sm" value={mode} onChange={setMode} items={[
        { value: "raw", label: t("examplesEditor.raw") },
        { value: "bubbles", label: t("examplesEditor.bubbles") },
      ]} />
      {mode === "raw" ? children : (
        <>
          {original && (
            <div className="text-xs text-text-secondary">
              {t("examplesEditor.original")}
              <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6">{original}</p>
            </div>
          )}
          {bubbles.map((bubble, index) => (
            <div key={index} className={"w-[92%] rounded-ui-control px-3 py-2 " +
              (bubble.speaker === "user" ? "ml-auto bg-primary/10" : "bg-surface-secondary")}>
              <div className="flex items-center gap-1 text-xs text-text-secondary">
                <span className="mr-auto">{t("examplesEditor." + bubble.speaker)}</span>
                <IconButton size="sm" ariaLabel={t("examplesEditor.up")} disabled={index === 0}
                  onClick={() => move(index, -1)}><ArrowUp className="size-3.5" /></IconButton>
                <IconButton size="sm" ariaLabel={t("examplesEditor.down")} disabled={index === bubbles.length - 1}
                  onClick={() => move(index, 1)}><ArrowDown className="size-3.5" /></IconButton>
                <IconButton size="sm" ariaLabel={t("examplesEditor.remove")}
                  onClick={() => update(bubbles.filter((_, i) => i !== index))}><Trash2 className="size-3.5" /></IconButton>
              </div>
              <textarea rows={1} aria-label={t("examplesEditor." + bubble.speaker)}
                className="block min-h-7 w-full resize-none bg-transparent text-sm leading-7 text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/20 [field-sizing:content]"
                value={bubble.body} onChange={event => update(bubbles.map((item, i) =>
                  i === index ? { ...item, body: event.currentTarget.value } : item))} />
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => add("user")}>
              <Plus className="size-3.5" />{t("examplesEditor.addUser")}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => add("assistant")}>
              <Plus className="size-3.5" />{t("examplesEditor.addAssistant")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
