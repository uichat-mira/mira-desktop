import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Lightbulb, MessageCircleQuestion } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { readNote, type MemberNote, type NativeMember } from "./members";

type Props = {
  member: NativeMember;
  note: MemberNote;
  reply: (draft: string) => void;
};

// Only the selected member reads committed, privately scoped trajectory results.
// No message bodies are added to public stream frames or the main transcript.
export function MemberNoteRow({ member, note, reply }: Props) {
  const { t } = useTranslation();
  const [body, setBody] = useState<string | null>();
  const asking = note.toolId === "ask_parent";
  const Icon = asking ? MessageCircleQuestion : Lightbulb;
  const label = "chat.thread.durableActivity.tool.";
  useEffect(() => {
    const controller = new AbortController();
    readNote(member, note, controller.signal).then(
      value => { if (!controller.signal.aborted) setBody(value); },
      () => { if (!controller.signal.aborted) setBody(null); },
    );
    return () => controller.abort();
  }, [member.id, note.id, note.entryId]);
  return (
    <div className="mb-4" data-team-note={note.toolId}>
      <h3 className="mb-1 flex items-center gap-1.5 text-xs text-text-secondary">
        <Icon size={14} aria-hidden="true" />
        {t(label + (asking ? "askParent" : "notifyParent"))}
      </h3>
      <p>{body ?? t("app.workbench.agentTeam." + (body === null ? "detailError" : "loading"))}</p>
      {asking && body && member.child.status === "completed" && (
        <Button className="mt-2" size="sm" variant="secondary"
          onClick={() => reply(t(label + "replyDraft", { question: body }))}>
          {t(label + "replyToMira")}
        </Button>
      )}
    </div>
  );
}
