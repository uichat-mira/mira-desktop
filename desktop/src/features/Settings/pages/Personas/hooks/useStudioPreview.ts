import { useCallback, useRef, useState } from "react";
import type { RoleContent, RoleHistory } from "@/shared/api/roles";
import { ROLE_FIELDS } from "../constants";
import { versionName } from "../utils";

interface PreviewSnapshot extends Pick<RoleContent, "name" | "avatarId" | "prompt"> {
  sequence: number;
  revisionId?: string;
  version?: string;
  enabled: boolean;
}

// Only authored input is pinned. Consent, model bindings and server grants
// are evaluated by the existing preview protocol, never copied from a draft.
export function useStudioPreview(
  draft: RoleContent | undefined,
  history: RoleHistory | undefined,
  edited: boolean,
  enabled: boolean,
) {
  const sequence = useRef(0);
  const [snapshot, setSnapshot] = useState<PreviewSnapshot>();
  const revision = edited || history?.draft ? undefined : history?.currentRevisionId ?? undefined;

  function startPreview(source = draft, revisionId = revision) {
    if (!source || !history) return;
    setSnapshot({
      sequence: ++sequence.current,
      name: source.name,
      avatarId: source.avatarId,
      prompt: { ...source.prompt },
      revisionId,
      version: revisionId ? versionName(history, revisionId) : undefined,
      enabled,
    });
  }

  const previewChanged = !!(snapshot && draft && history && (
    snapshot.revisionId !== revision || snapshot.name !== draft.name ||
    snapshot.avatarId !== draft.avatarId ||
    ROLE_FIELDS.some(field => snapshot.prompt[field] !== draft.prompt[field])
  ));

  const closePreview = useCallback(() => setSnapshot(undefined), []);
  const revokePreview = useCallback(() => setSnapshot(old => old?.enabled ? undefined : old), []);
  return { snapshot, previewChanged, startPreview, closePreview, revokePreview };
}
