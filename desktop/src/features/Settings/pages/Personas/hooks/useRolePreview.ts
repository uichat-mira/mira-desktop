import { useCallback, useEffect, useRef, useState } from "react";
import {
  closePreviewSession, getPreviewModel, openPreviewSession, sendPreview, stopPreviewSession,
  type TrialDraft, type TrialModel, type TrialReply, type TrialSession,
} from "@/shared/api/rolePreview";
import { ApiError } from "@/shared/lib/request";
import { message } from "@/shared/ui/Message";
import i18n from "@/shared/i18n";

function failure(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "PERSONA_BUDGET_EXCEEDED": return error.errors?.[0]?.source === "context" ? "contextLimit" : "budgetExceeded";
      case "ROLE_PREVIEW_WINDOW_REQUIRED": return "windowRequired";
      case "ROLE_PREVIEW_CONTEXT_SPACE": return "contextSpace";
      case "ROLE_PREVIEW_OUTPUT_BUDGET": return "outputBudget";
      case "ROLE_PREVIEW_UNAVAILABLE": return "unavailable";
      case "ROLE_PREVIEW_TIMEOUT": return "timeout";
      case "ROLE_PREVIEW_CANCELLED": return "cancelled";
      case "ROLE_PREVIEW_LIMIT": return "limit";
      case "ROLE_PREVIEW_CONFLICT": return "conflict";
      case "FORBIDDEN":
      case "UNAUTHORIZED":
      case "ROLE_PREVIEW_EXPIRED": return "expired";
      case "NOT_FOUND":
      case "VALIDATION_ERROR": return "invalid";
    }
  }
  return "failed";
}

type Turn = { question: string; reply: TrialReply; profile: boolean };
type Attempt = { question: string; retry: boolean; deficit?: number; stopping?: boolean; error?: ReturnType<typeof failure> };

function release(id: string) {
  void closePreviewSession(id).catch(() => message.warning(i18n.t("roles:preview.closeFailed")));
}

export function useRolePreview(binding?: TrialDraft["binding"], enabled = true) {
  const [model, setModel] = useState<TrialModel | null>();
  const [reload, setReload] = useState(0);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [attempt, setAttempt] = useState<Attempt>();
  const pending = useRef<{ controller: AbortController; stopping: boolean } | null>(null);
  const session = useRef<TrialSession | null>(null);
  const busy = !!attempt && !attempt.error;
  const blocked = attempt?.error === "expired" || attempt?.error === "limit" || attempt?.error === "conflict";

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    setModel(undefined);
    getPreviewModel(request.signal, binding).then(value => {
      if (!request.signal.aborted) setModel(value);
    }).catch(() => {
      if (!request.signal.aborted) setModel(null);
    });
    return () => request.abort();
  }, [reload, binding, enabled]);

  const dispose = useCallback(() => {
    pending.current?.controller.abort();
    pending.current = null;
    if (session.current) release(session.current.id);
    session.current = null;
  }, []);

  useEffect(() => dispose, [dispose]);

  function clear() {
    dispose();
    setTurns([]);
    setAttempt(undefined);
  }

  async function stop() {
    const request = pending.current;
    if (!request || request.stopping) return;
    const cursor = session.current;
    if (!cursor) {
      request.controller.abort();
      pending.current = null;
      setAttempt(old => old && { ...old, error: "cancelled" });
      return;
    }

    // A transport disconnect destroys the session. Claim the next cursor with
    // Stop instead, and ignore the previous POST even if it completes first.
    request.stopping = true;
    setAttempt(old => old && { ...old, stopping: true });
    try {
      const next = await stopPreviewSession(cursor, request.controller.signal);
      if (pending.current !== request) return;
      if (next.id !== cursor.id || next.revision <= cursor.revision || next.turns !== cursor.turns) {
        throw Error("Unexpected preview cursor");
      }
      session.current = next;
      pending.current = null;
      setAttempt(old => old && { ...old, stopping: false, error: "cancelled" });
    } catch {
      if (pending.current !== request) return;
      dispose();
      setAttempt(old => old && { ...old, stopping: false, error: "conflict" });
    }
  }

  async function ask(draft: TrialDraft, question: string, continuous: boolean, retry = false) {
    if (!model || pending.current || blocked || !question || !draft.name.trim()) return false;
    if (binding) draft = { ...draft, binding };
    const request = { controller: new AbortController(), stopping: false };
    pending.current = request;
    setAttempt({ question, retry });
    if (!continuous) setTurns([]);
    try {
      if (continuous && !session.current) {
        // Opening is local only. Await its handle even after Stop so it can be released.
        const created = await openPreviewSession(draft);
        if (pending.current !== request) {
          release(created.id);
          return false;
        }
        session.current = created;
      }
      const cursor = session.current;
      const reply = await sendPreview({
        ...draft, question,
        ...(cursor && { session: { id: cursor.id, revision: cursor.revision, ...(retry && { retry: true as const }) } }),
      }, request.controller.signal);
      if (pending.current !== request || request.stopping) return false;
      if (continuous) {
        if (!cursor || !reply.session || reply.session.id !== cursor.id ||
            reply.session.revision !== cursor.revision + 1 ||
            reply.session.turns !== cursor.turns + (retry ? 0 : 1)) {
          dispose();
          setAttempt({ question, retry, error: "conflict" });
          return false;
        }
        session.current = reply.session;
      }
      // A failed or cancelled retry leaves the last committed answer intact.
      setTurns(old => [...(retry ? old.slice(0, -1) : old), { question, reply, profile: !!draft.profileRoleId }]);
      setAttempt(undefined);
      setModel({ modelId: reply.modelId, effort: reply.effort });
      return true;
    } catch (error) {
      if (pending.current !== request || request.stopping) return false;
      const reason = failure(error);
      if (reason === "expired" || reason === "conflict" || reason === "limit") dispose();
      // An idle timeout keeps accepted answers readable, but a denied
      // grant must not leave a private projection on screen.
      if (error instanceof ApiError && (error.code === "FORBIDDEN" || error.code === "UNAUTHORIZED" ||
          (reason === "expired" && (draft.preferencesRoleId || draft.profileRoleId)))) setTurns([]);
      if (reason === "unavailable") setModel(null);
      const deficit = error instanceof ApiError ? error.errors?.[0]?.deficit : undefined;
      setAttempt({ question, retry, error: reason,
        ...(Number.isSafeInteger(deficit) && deficit > 0 && { deficit }) });
      return false;
    } finally {
      if (pending.current === request && !request.stopping) pending.current = null;
    }
  }

  return { model, turns, attempt, busy, blocked, clear, stop, ask, reload: () => setReload(n => n + 1) };
}
