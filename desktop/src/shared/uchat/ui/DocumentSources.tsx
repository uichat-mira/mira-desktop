import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DocumentSource } from "@ui-chat-mira/core/durable-events";
import { getAtlasDocumentVersion } from "@/shared/api/atlas";
import { ModalShell } from "@/shared/ui/Modal";

export function DocumentSources({ sources }: { sources: DocumentSource[] }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<DocumentSource>();
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    if (!selected) return;
    let active = true;
    const { documentId, version, startOffset, endOffset } = selected;
    void getAtlasDocumentVersion(documentId, version).then(record => {
      if (!active) return;
      setText(record.documentId === documentId && record.version === version && endOffset <= record.content.length
        ? record.content.slice(startOffset, endOffset) : null);
    }).catch(() => { if (active) setText(null); });
    return () => { active = false; };
  }, [selected]);
  return (
    <div className="flex flex-wrap gap-2 pl-7 text-xs">
      {sources.map((source, index) => (
        <button key={index} type="button" className="text-text-secondary underline hover:text-text-primary"
          onClick={() => { setText(undefined); setSelected(source); }}>
          [{index + 1}] {t("atlas.settings.agent.source", { version: source.version })}
        </button>
      ))}
      {selected && (
        <ModalShell open width={720} onClose={() => setSelected(undefined)}
          title={t("atlas.settings.agent.source", { version: selected.version })}>
          <p className="mb-2 break-all text-xs">{selected.documentId} · {selected.startOffset}–{selected.endOffset}</p>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words font-sans text-sm">
            {text === null ? t("atlas.settings.agent.unavailable") : text ?? "…"}
          </pre>
        </ModalShell>
      )}
    </div>
  );
}
